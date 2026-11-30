import { generateAndSaveSnapshots } from "./snapshot_generator";
/**
 * Archiver Cron Worker for Avro OCF merging
 * - Reads Avro OCF files from Turso buffer tables
 * - Groups by table_name + period_tag + dataset_id
 * - Merges Avro OCF files into single valid OCF (preserves header, concatenates blocks)
 * - Records byte offsets in D1 block_indexes for Range reads
 *
 * Architecture:
 * - Turso: buffer_logs_active + buffer_logs_processing (hot buffer)
 * - D1: archived_files, block_indexes (metadata)
 * - R2: Avro OCF archives (long-term storage)
 */

import {
  mergeAvroOCF,
  mergeAvroOCFWithBoundaries,
  MergeResult,
} from "@fusou/compaction-core";
import { getAvroHeaderLengthFromPrefix } from "@fusou/compaction-core";
import { createTursoClientFromEnv, type BufferLogRecord } from "./db/turso-client";
import {
  claimCompaction, finishCompaction, releaseCompaction, markCompactionPublished,
  MAX_COMPACTION_INPUT_BYTES, type CompactionClaim,
} from "./db/compaction-state";
import { inspectAvroFramesWithHeader } from "./avro-integrity";
import { normalizeTableVersion } from "./version";
import { toArrayBuffer, toUint8Array } from "./utils/binary";

interface Env {
  BATTLE_DATA_BUCKET: R2Bucket;
  BATTLE_INDEX_DB: D1Database;
  WORKFLOW_STATE_KV?: KVNamespace;
  TURSO_DATABASE_URL: string;
  TURSO_AUTH_TOKEN: string;
  INTERNAL_COMPACTION_TOKEN?: string;
  INTERNAL_WEB_URL?: string;
}

const KV_PROCESSING_ACTIVE_KEY = "buffer_processing_active";
const KV_PROCESSING_ACTIVE_TTL_SECONDS = 10 * 60;

// Unified BufferRow interface (used internally in cron.ts)
interface BufferRow {
  id: number;
  dataset_id: string;
  table_name: string;
  period_tag: string;
  table_version: string;
  timestamp: number;
  data: ArrayBuffer; // Already Avro OCF binary
  uploaded_by: string | null;
  trust_tag: string | null;
}

interface DatasetBlock {
  dataset_id: string;
  avroData: Uint8Array;
  recordCount: number;
  sourceFileCount: number;
  codec: string;
  startTimestamp: number;
  endTimestamp: number;
  trust_tag: string | null;
}

interface GroupKey {
  table_version: string;
  table_name: string;
  period_tag: string;
}

interface ArchiveGroup {
  key: GroupKey;
  blocks: DatasetBlock[];
}

interface BlockIndexRow {
  dataset_id: string;
  table_name: string;
  table_version: string;
  period_tag: string;
  compaction_tier: "hourly";
  file_id: number;
  start_byte: number;
  length: number;
  record_count: number;
  start_timestamp: number;
  end_timestamp: number;
  window_start_ms: number;
  window_end_ms: number;
  source_file_count: number;
  trust_tag: string | null;
}

// Convert BufferLogRecord to internal BufferRow format
function convertToBufferRow(record: BufferLogRecord): BufferRow {
  return {
    id: record.id,
    dataset_id: record.dataset_id,
    table_name: record.table_name,
    period_tag: record.period_tag,
    table_version: normalizeTableVersion(record.table_version),
    timestamp: record.timestamp,
    // FIXED: Use proper slice to avoid byteOffset issues when data is a Uint8Array view
    data: toArrayBuffer(record.data),
    uploaded_by: record.uploaded_by,
    trust_tag: record.trust_tag,
  };
}

function resolveTrustTag(tags: Array<string | null | undefined>): string | null {
  if (tags.includes("suspicious")) return "suspicious";
  if (tags.includes("unverified")) return "unverified";
  if (tags.includes("sw_verified")) return "sw_verified";
  if (tags.includes("hw_verified")) return "hw_verified";
  return null;
}

/**
 * Group Avro binaries by table_name + period_tag + dataset_id
 * Each dataset gets one concatenated block in the final file
 */
function groupByDataset(rows: BufferRow[]): ArchiveGroup[] {
  const groupMap = new Map<
    string,
    Map<string, Array<{ row: BufferRow; bytes: Uint8Array; recordCount: number; codec: string }>>
  >();
  const groupRawSchemas = new Map<string, { codec: string; rawSchema: string | undefined; schema: unknown; canonical?: string }>();

  // Group by (table_version::table_name::period_tag) -> dataset_id -> parsed rows[]
  // Single-pass Avro frame & header inspection per row.
  for (const row of rows) {
    const groupKey = `${row.table_version}::${row.table_name}::${row.period_tag}`;
    const bytes = toUint8Array(row.data);
    const frame = inspectAvroFramesWithHeader(bytes);
    const rawSchema = frame.header.metadata["avro.schema"];
    const existing = groupRawSchemas.get(groupKey);
    if (!existing) {
      groupRawSchemas.set(groupKey, { codec: frame.codec, rawSchema, schema: frame.header.schema });
    } else if (existing.codec !== frame.codec) {
      throw new Error(`Incompatible Avro schema/codec in ${groupKey}`);
    } else if (existing.rawSchema !== rawSchema) {
      if (existing.canonical === undefined) {
        existing.canonical = JSON.stringify([existing.codec, existing.schema]);
      }
      const currentCanonical = JSON.stringify([frame.codec, frame.header.schema]);
      if (existing.canonical !== currentCanonical) {
        throw new Error(`Incompatible Avro schema/codec in ${groupKey}`);
      }
    }

    let datasetMap = groupMap.get(groupKey);
    if (!datasetMap) {
      datasetMap = new Map();
      groupMap.set(groupKey, datasetMap);
    }
    let datasetRows = datasetMap.get(row.dataset_id);
    if (!datasetRows) {
      datasetRows = [];
      datasetMap.set(row.dataset_id, datasetRows);
    }
    datasetRows.push({ row, bytes, recordCount: frame.recordCount, codec: frame.codec });
  }

  // Convert to ArchiveGroup[]
  const groups: ArchiveGroup[] = [];
  for (const [groupKey, datasetMap] of groupMap.entries()) {
    const parts = groupKey.split("::");
    if (parts.length !== 3) {
      throw new Error(
        `Internal error: groupKey format invalid: "${groupKey}" (expected "table_version::table_name::period_tag")`,
      );
    }
    const [table_version, table_name, period_tag] = parts;
    if (
      table_version === undefined ||
      table_name === undefined ||
      period_tag === undefined
    ) {
      throw new Error(`Internal error: groupKey parts are missing: "${groupKey}"`);
    }
    const blocks: DatasetBlock[] = [];

    for (const [dataset_id, datasetRows] of datasetMap.entries()) {
      const ocfFiles: Uint8Array[] = new Array(datasetRows.length);
      let totalRecordCount = 0;
      let startTimestamp = Number.POSITIVE_INFINITY;
      let endTimestamp = Number.NEGATIVE_INFINITY;
      const trustTags: Array<string | null> = new Array(datasetRows.length);

      for (let i = 0; i < datasetRows.length; i += 1) {
        const entry = datasetRows[i]!;
        ocfFiles[i] = entry.bytes;
        totalRecordCount += entry.recordCount;
        const ts = entry.row.timestamp;
        if (ts < startTimestamp) startTimestamp = ts;
        if (ts > endTimestamp) endTimestamp = ts;
        trustTags[i] = entry.row.trust_tag;
      }

      if (ocfFiles.length === 0) {
        throw new Error(`No OCF files to merge for dataset ${dataset_id}`);
      }

      let mergedAvro: Uint8Array;
      try {
        mergedAvro = ocfFiles.length === 1 ? ocfFiles[0]! : mergeAvroOCF(ocfFiles);
      } catch (err) {
        console.error(
          `[Archiver] Failed to merge ${ocfFiles.length} OCF files for dataset ${dataset_id} (total ${ocfFiles.reduce((s, o) => s + o.byteLength, 0)}B):`,
          err,
        );
        throw new Error(
          `OCF merge failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      blocks.push({
        dataset_id,
        avroData: mergedAvro,
        recordCount: totalRecordCount,
        sourceFileCount: datasetRows.length,
        codec: datasetRows[0]!.codec,
        startTimestamp,
        endTimestamp,
        trust_tag: resolveTrustTag(trustTags),
      });
    }

    groups.push({
      key: { table_version, table_name, period_tag },
      blocks,
    });
  }

  return groups;
}

const MAX_FILE_SIZE = MAX_COMPACTION_INPUT_BYTES;

function createOutputGroupKey(runTimestampMs: number): string {
  const epochSec = Math.max(0, Math.trunc(Number(runTimestampMs || 0) / 1000));
  // Lightweight deterministic hash for Worker runtime (no sync crypto API required).
  let h = 2166136261;
  const seed = String(runTimestampMs || 0);
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const digest = (h >>> 0).toString(16).padStart(8, "0");
  return `${epochSec}-${digest}`;
}

function generateFilePath(
  tableVersion: string,
  periodTag: string,
  tableName: string,
  fileIndex: number,
  runTimestamp: number,
  runId: string,
): string {
  // Generate file path with index for multi-dataset files
  // and keep tier direct child as epoch-hash folder.
  const indexStr = String(fileIndex).padStart(3, "0");
  const groupKey = `${createOutputGroupKey(runTimestamp)}-${runId}`;
  return `${tableVersion}/${periodTag}/hourly/${groupKey}/${tableName}-${indexStr}.avro`;
}

async function registerArchivedFile(
  db: D1Database,
  filePath: string,
  tableVersion: string,
  fileSize: number,
  compactionTier: "hourly",
  windowStartMs: number,
  windowEndMs: number,
  codec: string = "deflate",
): Promise<number> {
  // Use INSERT OR REPLACE to handle duplicate file_path (idempotent)
  // This allows cron to safely retry without UNIQUE constraint failures
  const now = Date.now();

  // Validate inputs
  if (!filePath || filePath.length === 0) {
    throw new Error("filePath cannot be empty");
  }
  if (fileSize < 0 || !Number.isFinite(fileSize)) {
    throw new Error(`Invalid fileSize: ${fileSize}`);
  }

  // First check if file already exists
  const existing = await db
    .prepare(
      `
    SELECT id FROM archived_files WHERE file_path = ?
  `,
    )
    .bind(filePath)
    .first<{ id: number }>();

  if (existing?.id) {
    // Update file metadata for existing entry (idempotent)
    // CRITICAL: Include table_version in UPDATE to ensure consistency
    await db
      .prepare(
        `
      UPDATE archived_files 
      SET file_size = ?, compression_codec = ?, table_version = ?,
          compaction_tier = ?, window_start_ms = ?, window_end_ms = ?,
          last_modified_at = ?
      WHERE id = ?
    `,
      )
      .bind(
        fileSize,
        codec,
        tableVersion,
        compactionTier,
        windowStartMs,
        windowEndMs,
        now,
        existing.id,
      )
      .run();
    return existing.id;
  }

  // New file: INSERT — capture last_row_id from result meta to avoid a separate
  // SELECT last_insert_rowid() that D1 might route to a read replica (returning 0).
  const insertResult = await db
    .prepare(
      `
    INSERT INTO archived_files (
      file_path, table_version, file_size, compression_codec,
      compaction_tier, window_start_ms, window_end_ms,
      created_at, last_modified_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `,
    )
    .bind(
      filePath,
      tableVersion,
      fileSize,
      codec,
      compactionTier,
      windowStartMs,
      windowEndMs,
      now,
      now,
    )
    .run();

  return insertResult.meta.last_row_id;
}

async function insertBlockIndexes(
  db: D1Database,
  rows: BlockIndexRow[],
): Promise<void> {
  if (!rows.length) return;

  // Delete existing indexes for these file_ids to handle retries
  const fileIds = [...new Set(rows.map((r) => r.file_id))];
  const statements: D1PreparedStatement[] = [];
  if (fileIds.length > 0) {
    const placeholders = fileIds.map(() => "?").join(",");
    statements.push(db
      .prepare(
        `
      DELETE FROM block_indexes WHERE file_id IN (${placeholders})
    `,
      )
      .bind(...fileIds)
    );
  }

  // D1 permits 100 bound parameters per statement, not SQLite's generic 999.
  const CHUNK_SIZE = 6;
  for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
    const chunk = rows.slice(i, i + CHUNK_SIZE);
    const sql = `
      INSERT INTO block_indexes (
        dataset_id, table_name, table_version, period_tag, compaction_tier,
        file_id, start_byte, length, record_count,
        start_timestamp, end_timestamp,
        window_start_ms, window_end_ms, source_file_count,
        trust_tag
      )
      VALUES ${chunk.map(() => "(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").join(",")}
    `;
    const params: (string | number | null)[] = [];
    for (const r of chunk) {
      params.push(
        r.dataset_id,
        r.table_name,
        r.table_version,
        r.period_tag,
        r.compaction_tier,
        r.file_id,
        r.start_byte,
        r.length,
        r.record_count,
        r.start_timestamp,
        r.end_timestamp,
        r.window_start_ms,
        r.window_end_ms,
        r.source_file_count,
        r.trust_tag ?? "unverified",
      );
    }
    statements.push(db
      .prepare(sql)
      .bind(...params));
  }
  await db.batch(statements);
}

export async function handleCron(env: Env): Promise<void> {
  const deadline = Date.now() + 10 * 60 * 1000;
  for (let batches = 0; batches < 50 && Date.now() < deadline; batches++) {
    if (!await handleCronBatch(env)) return;
  }
  console.warn("[Archival] Invocation budget reached; remaining buffer rows will be retried by the next cron");
}

async function handleCronBatch(env: Env): Promise<boolean> {
  const client = createTursoClientFromEnv(env);
  let claim: CompactionClaim | null = null;
  let processingFlagSet = false;

  try {
    claim = await claimCompaction(client);
    if (!claim) return false;
    if (claim.published) {
      await finishCompaction(client, claim);
      return true;
    }
    const runTimestamp = claim.startedAt;

    const fetched = await client.execute({
      sql: `SELECT id, dataset_id, table_name, period_tag, table_version, timestamp, data, uploaded_by, trust_tag
        FROM buffer_logs_processing WHERE id <= ?
        ORDER BY table_version, table_name, period_tag, dataset_id, id`,
      args: [claim.cutoffId],
    });
    const rows: BufferRow[] = fetched.rows.map((row) => {
      const data = row["data"];
      if (!(data instanceof ArrayBuffer) && !(data instanceof Uint8Array)) throw new Error("Nonbinary processing row");
      return convertToBufferRow({
        id: Number(row["id"]), dataset_id: String(row["dataset_id"]),
        table_name: String(row["table_name"]), period_tag: String(row["period_tag"]),
        table_version: String(row["table_version"]), timestamp: Number(row["timestamp"]),
        data, uploaded_by: row["uploaded_by"] == null ? null : String(row["uploaded_by"]),
        trust_tag: row["trust_tag"] == null ? null : String(row["trust_tag"]),
      });
    });

    if (!rows.length) {
      throw new Error("Claimed compaction has no processing rows");
    }

    if (env.WORKFLOW_STATE_KV) {
      await env.WORKFLOW_STATE_KV.put(KV_PROCESSING_ACTIVE_KEY, "1", {
        expirationTtl: KV_PROCESSING_ACTIVE_TTL_SECONDS,
      });
      processingFlagSet = true;
    }

    const groups = groupByDataset(rows);

    let totalFiles = 0;
    let totalBytes = 0;
    let totalDatasets = 0;

    // Process each table_name + period_tag group
    for (const group of groups) {
      if (!group.blocks.length) continue;

      // Chunk blocks into files up to MAX_FILE_SIZE
      // Multiple datasets can be merged into a single file for storage efficiency
      const fileChunks: { blocks: DatasetBlock[]; size: number }[] = [];
      let currentChunk: DatasetBlock[] = [];
      let currentSize = 0;

      for (const block of group.blocks) {
        if (
          currentSize + block.avroData.byteLength > MAX_FILE_SIZE &&
          currentChunk.length > 0
        ) {
          // Start new file chunk
          fileChunks.push({ blocks: currentChunk, size: currentSize });
          currentChunk = [];
          currentSize = 0;
        }
        currentChunk.push(block);
        currentSize += block.avroData.byteLength;
      }

      // Add final chunk
      if (currentChunk.length > 0) {
        fileChunks.push({ blocks: currentChunk, size: currentSize });
      }

      // Process each file chunk
      for (let fileIndex = 0; fileIndex < fileChunks.length; fileIndex++) {
        const chunk = fileChunks[fileIndex];
        if (chunk === undefined) {
          throw new Error(`Missing file chunk at index ${fileIndex}`);
        }
        const filePath = generateFilePath(
          group.key.table_version,
          group.key.period_tag,
          group.key.table_name,
          fileIndex + 1,
          runTimestamp,
          claim.runId,
        );

        // Merge all dataset blocks in this chunk into a single file
        // Use mergeAvroOCFWithBoundaries to get accurate byte offsets for each dataset
        const blocksList: Uint8Array[] = chunk.blocks.map((b) => b.avroData);

        let mergeResult: MergeResult;
        if (blocksList.length === 1) {
          // Single block - calculate header size to get correct data block offset
          // The file IS the singleBlock, so we need to find where data blocks start
          const singleBlock = blocksList[0];
          if (singleBlock === undefined) {
            throw new Error("Single-block merge has no block data");
          }
          const headerSize = getAvroHeaderLengthFromPrefix(singleBlock);
          mergeResult = {
              merged: singleBlock,
              boundaries: [
                {
                  sourceIndex: 0,
                  startByte: headerSize, // FIXED: Data starts after header
                  length: singleBlock.byteLength - headerSize, // FIXED: Only data block portion
                },
              ],
              headerSize: headerSize,
          };
        } else {
          // Multiple blocks - merge with boundary tracking
          try {
            mergeResult = mergeAvroOCFWithBoundaries(blocksList);
          } catch (err) {
            console.error(
              `[Archiver] Failed to merge ${blocksList.length} blocks:`,
              err,
            );
            throw new Error(
              `Block merge failed: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }

        const combined = mergeResult.merged;
        const actualSize = combined.byteLength;

        // Upload to R2
        await env.BATTLE_DATA_BUCKET.put(filePath, combined, {
          httpMetadata: { contentType: "application/octet-stream" },
          customMetadata: {
            "archive-date": new Date().toISOString(),
            "run-timestamp": String(runTimestamp),
            "block-count": String(chunk.blocks.length),
            format: "avro-ocf",
            "table-version": group.key.table_version,
            table: group.key.table_name,
            period: group.key.period_tag,
            "file-index": String(fileIndex + 1),
            "total-files": String(fileChunks.length),
            "trust-tag":
              resolveTrustTag(chunk.blocks.map((b) => b.trust_tag)) ??
              "unverified",
          },
        });

        // Register file in D1
        try {
          let rawMaxTimestamp = Number.NEGATIVE_INFINITY;
          for (const b of chunk.blocks) {
            if (b.endTimestamp > rawMaxTimestamp) rawMaxTimestamp = b.endTimestamp;
          }
          const HOUR_MS = 60 * 60 * 1000;
          const anchorTimestamp =
            Number.isFinite(rawMaxTimestamp) && rawMaxTimestamp > 0
              ? rawMaxTimestamp
              : runTimestamp;
          const chunkWindowStart =
            Math.floor(anchorTimestamp / HOUR_MS) * HOUR_MS;
          const chunkWindowEnd = chunkWindowStart + HOUR_MS - 1;

          const fileId = await registerArchivedFile(
            env.BATTLE_INDEX_DB,
            filePath,
            group.key.table_version,
            actualSize,
            "hourly",
            chunkWindowStart,
            chunkWindowEnd,
            chunk.blocks[0]?.codec ?? "null",
          );

          // FIXED: Create block indexes using accurate boundaries from merge result
          // Each dataset's data is at the exact byte position returned by mergeAvroOCFWithBoundaries
          const blockIndexes: BlockIndexRow[] = [];

          for (let i = 0; i < chunk.blocks.length; i++) {
            const block = chunk.blocks[i];
            const boundary = mergeResult.boundaries[i];
            if (block === undefined || boundary === undefined) {
              throw new Error(`Missing block boundary at index ${i}`);
            }

            blockIndexes.push({
              dataset_id: block.dataset_id,
              table_name: group.key.table_name,
              table_version: group.key.table_version,
              period_tag: group.key.period_tag,
              compaction_tier: "hourly",
              file_id: fileId,
              start_byte: boundary.startByte, // Accurate offset from merge result
              length: boundary.length, // Accurate length from merge result
              record_count: block.recordCount,
              start_timestamp: block.startTimestamp,
              end_timestamp: block.endTimestamp,
              window_start_ms: chunkWindowStart,
              window_end_ms: chunkWindowEnd,
              source_file_count: block.sourceFileCount,
              trust_tag: block.trust_tag,
            });
          }

          await insertBlockIndexes(env.BATTLE_INDEX_DB, blockIndexes);
        } catch (err) {
          throw err;
        }

        totalFiles++;
        totalBytes += actualSize;
        totalDatasets += chunk.blocks.length;
      }
      // Release merged archive buffers for this group immediately to bound Worker peak RAM.
      group.blocks.length = 0;
    }
    groups.length = 0;

    // Summary log
    console.log(
      `[Archival] ${totalFiles} files, ${totalDatasets} datasets, ${(totalBytes / 1024).toFixed(1)}KB archived from ${rows.length} buffer rows`,
    );

    // ── Pre-generate R2 Snapshots for Battles Dashboard (Overview / Drops / Sorties) ──
    const snapResult = await generateAndSaveSnapshots(env, rows);
      console.log(
        `[Archival] Pre-generated snapshots: ${snapResult.sortiesSaved} sorties saved, updated periods: [${snapResult.snapshotsUpdated.join(", ")}]`,
      );
    await triggerDetailSnapshotPreGeneration(env);

    await markCompactionPublished(client, claim);
    await finishCompaction(client, claim);
    return true;
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    console.error("[Archival Error]", errorMsg);
    throw error;
  } finally {
    if (claim) await releaseCompaction(client, claim);

    if (processingFlagSet && env.WORKFLOW_STATE_KV) {
      try {
        await env.WORKFLOW_STATE_KV.delete(KV_PROCESSING_ACTIVE_KEY);
      } catch (error) {
        console.warn(
          "[Archival] Failed to clear processing KV flag:",
          error instanceof Error ? error.message : String(error),
        );
      }
    }
  }
}

async function triggerDetailSnapshotPreGeneration(env: Env): Promise<void> {
  const token = env.INTERNAL_COMPACTION_TOKEN;
  if (!token) {
    console.log("[Archival] INTERNAL_COMPACTION_TOKEN not configured, skipping detail pre-generation call.");
    return;
  }
  const baseUrl = (env.INTERNAL_WEB_URL || "https://fusou.dev").replace(/\/$/, "");
  const targetUrl = `${baseUrl}/api/battle-data/internal/rebuild-detail-snapshots`;
  try {
    console.log(`[Archival] Triggering detail snapshot pre-generation at ${targetUrl}...`);
    const resp = await fetch(targetUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
    });
    if (!resp.ok) {
      console.warn(`[Archival] Detail snapshot pre-generation HTTP ${resp.status}: ${await resp.text()}`);
    } else {
      const data = await resp.json();
      console.log("[Archival] Detail snapshot pre-generation succeeded:", data);
    }
  } catch (err) {
    console.warn("[Archival] Failed to trigger detail snapshot pre-generation:", err);
  }
}
