import { createHash, randomUUID } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { statSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  CopyObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  S3Client,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { mergeAvroOCF, mergeAvroOCFWithBoundaries, deduplicateAvroOcf, parseOcfHeader } from "@fusou/compaction-core";
import { InternalCompactionClient } from "./internal-api.js";
import {
  CompactionJobInputSchema,
  type CompactionJobInput,
  type RegisterOutputBlock,
  type SourceBlock,
} from "./types.js";

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required env: ${name}`);
  return value;
}

function groupByDataset(blocks: SourceBlock[]): Map<string, SourceBlock[]> {
  const map = new Map<string, SourceBlock[]>();
  for (const block of blocks) {
    if (!map.has(block.dataset_id)) map.set(block.dataset_id, []);
    map.get(block.dataset_id)!.push(block);
  }
  return map;
}

function consumedSourceArchivePrefix(): string {
  const raw = String(process.env["COMPACTION_CONSUMED_SOURCE_PREFIX"] ?? "compacted").trim();
  return raw.replace(/^\/+|\/+$/g, "") || "compacted";
}

function buildCompactedSourcePath(sourcePath: string): string {
  const normalized = sourcePath.replace(/^\/+/, "");
  return `${consumedSourceArchivePrefix()}/${normalized}`;
}

function normalizeOutputGroupKey(raw: unknown): string | null {
  const value = String(raw ?? "").trim();
  if (!value) return null;
  if (!/^[a-zA-Z0-9_-]+$/.test(value)) return null;
  return value;
}

function buildOutputFilePath(input: CompactionJobInput): string {
  // Prefer an explicit output group key so multiple table outputs can share
  // the same epoch-hash folder. Fallback keeps compatibility with legacy paths.
  const groupKey = normalizeOutputGroupKey(input.output_group_key) ?? createHash("sha256")
    .update(input.run_key)
    .digest("hex")
    .slice(0, 16);
  return `${input.table_version}/${input.period_tag}/${input.tier}/${groupKey}/${input.table_name}-001.avro`;
}

const R2_FETCH_CONCURRENCY = 8;
const R2_ARCHIVE_CONCURRENCY = 8;
const DATASET_CONCURRENCY = 4;
const DELETE_BATCH_SIZE = 1000;
const INITIAL_HEADER_PROBE_BYTES = 16 * 1024;
const SECONDARY_HEADER_PROBE_BYTES = 64 * 1024;

let cachedS3ClientKey: string | null = null;
let cachedS3Client: S3Client | null = null;

function getR2Config(): {
  bucket: string;
  endpoint: string;
  accessKeyId: string;
  secretAccessKey: string;
} {
  return {
    bucket: requiredEnv("R2_BUCKET"),
    endpoint: requiredEnv("R2_S3_ENDPOINT"),
    accessKeyId: requiredEnv("R2_ACCESS_KEY_ID"),
    secretAccessKey: requiredEnv("R2_SECRET_ACCESS_KEY"),
  };
}

function getSharedS3Client(): { client: S3Client; bucket: string } {
  const { bucket, endpoint, accessKeyId, secretAccessKey } = getR2Config();
  const key = `${endpoint}\0${accessKeyId}\0${secretAccessKey}`;
  if (!cachedS3Client || cachedS3ClientKey !== key) {
    cachedS3Client = new S3Client({
      region: "auto",
      endpoint,
      forcePathStyle: true,
      credentials: { accessKeyId, secretAccessKey },
    });
    cachedS3ClientKey = key;
  }
  return { client: cachedS3Client, bucket };
}

function hasDirectR2Credentials(): boolean {
  if (process.env["COMPACTION_DIRECT_R2_READ"] === "0") return false;
  const endpoint = process.env["R2_S3_ENDPOINT"]?.trim() ?? "";
  return Boolean(
    process.env["R2_BUCKET"] &&
    /^https?:\/\//i.test(endpoint) &&
    process.env["R2_ACCESS_KEY_ID"] &&
    process.env["R2_SECRET_ACCESS_KEY"],
  );
}

export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const limit = Math.max(1, Math.min(concurrency, items.length));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  await Promise.all(
    Array.from({ length: limit }, async () => {
      while (true) {
        const index = nextIndex;
        nextIndex += 1;
        if (index >= items.length) break;
        results[index] = await worker(items[index]!, index);
      }
    }),
  );

  return results;
}

function encodeCopySource(bucket: string, key: string): string {
  const encodedKey = key
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `${bucket}/${encodedKey}`;
}

export type R2RangeReader = (
  key: string,
  start: number,
  endInclusive: number,
) => Promise<Uint8Array>;

export function createR2AvroBlockFetcher(readRange: R2RangeReader) {
  const headerCache = new Map<string, Promise<Uint8Array>>();

  const getHeaderBytes = (filePath: string, maxPrefixLength: number): Promise<Uint8Array> => {
    const cached = headerCache.get(filePath);
    if (cached) return cached;

    const promise = (async () => {
      const probeLengths: number[] = [];
      const first = Math.min(INITIAL_HEADER_PROBE_BYTES, maxPrefixLength);
      if (first > 0) probeLengths.push(first);
      if (maxPrefixLength > INITIAL_HEADER_PROBE_BYTES) {
        const second = Math.min(SECONDARY_HEADER_PROBE_BYTES, maxPrefixLength);
        if (second > first) probeLengths.push(second);
      }
      if (maxPrefixLength > SECONDARY_HEADER_PROBE_BYTES) {
        probeLengths.push(maxPrefixLength);
      }

      let lastError: unknown;
      for (let i = 0; i < probeLengths.length; i += 1) {
        const probeLength = probeLengths[i]!;
        const probeBytes = await readRange(filePath, 0, probeLength - 1);
        try {
          const header = parseOcfHeader(probeBytes);
          return probeBytes.slice(0, header.bodyOffset);
        } catch (error) {
          lastError = error;
          const isInvalidMagic =
            error instanceof Error && /magic bytes are invalid/i.test(error.message);
          if (isInvalidMagic || i === probeLengths.length - 1) {
            throw error;
          }
        }
      }
      throw lastError instanceof Error
        ? lastError
        : new Error(`Failed to read Avro header for ${filePath}`);
    })();

    headerCache.set(filePath, promise);
    promise.catch(() => {
      if (headerCache.get(filePath) === promise) {
        headerCache.delete(filePath);
      }
    });
    return promise;
  };

  return async (
    filePath: string,
    startByte: number,
    length: number,
  ): Promise<Uint8Array> => {
    if (length <= 0) {
      throw new Error(`Invalid block length ${length} for ${filePath}`);
    }
    const endInclusive = startByte + length - 1;
    if (startByte === 0) {
      return await readRange(filePath, 0, endInclusive);
    }

    const [headerBytes, dataBytes] = await Promise.all([
      getHeaderBytes(filePath, startByte),
      readRange(filePath, startByte, endInclusive),
    ]);
    const combined = new Uint8Array(headerBytes.byteLength + dataBytes.byteLength);
    combined.set(headerBytes, 0);
    combined.set(dataBytes, headerBytes.byteLength);
    return combined;
  };
}

function createDirectR2RangeReader(client: S3Client, bucket: string): R2RangeReader {
  return async (key: string, start: number, endInclusive: number): Promise<Uint8Array> => {
    const res = await client.send(
      new GetObjectCommand({
        Bucket: bucket,
        Key: key,
        Range: `bytes=${start}-${endInclusive}`,
      }),
    );
    if (!res.Body) {
      throw new Error(`R2 object body missing for ${key} (bytes=${start}-${endInclusive})`);
    }
    return await res.Body.transformToByteArray();
  };
}

async function uploadToR2(
  data: Uint8Array,
  key: string,
  meta: Pick<CompactionJobInput, "tier" | "source_tier">,
): Promise<void> {
  const { client, bucket } = getSharedS3Client();

  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: data,
      ContentType: "application/avro",
      Metadata: {
          "compaction-tier": String(meta.tier),
          "source-tier": String(meta.source_tier),
      },
    }),
  );
}

export async function moveConsumedSourceObjectsWithClient(
  client: Pick<S3Client, "send">,
  bucket: string,
  sourcePaths: string[],
): Promise<void> {
  if (sourcePaths.length === 0) return;

  let movedCount = 0;
  const failedPaths: string[] = [];
  const deletableSourcePaths: string[] = [];

  await mapWithConcurrency(sourcePaths, R2_ARCHIVE_CONCURRENCY, async (sourcePath) => {
    const targetPath = buildCompactedSourcePath(sourcePath);
    try {
      const [sourceExists, targetExists] = await Promise.all([
        client
          .send(new HeadObjectCommand({ Bucket: bucket, Key: sourcePath }))
          .then(() => true)
          .catch(() => false),
        client
          .send(new HeadObjectCommand({ Bucket: bucket, Key: targetPath }))
          .then(() => true)
          .catch(() => false),
      ]);

      if (!sourceExists && !targetExists) {
        throw new Error(`source and archived source objects are both missing: ${sourcePath}`);
      }

      if (!targetExists) {
        const copyRes = await client.send(
          new CopyObjectCommand({
            Bucket: bucket,
            CopySource: encodeCopySource(bucket, sourcePath),
            Key: targetPath,
            MetadataDirective: "COPY",
          }),
        );
        if (!copyRes.CopyObjectResult?.ETag) {
          await client.send(new HeadObjectCommand({ Bucket: bucket, Key: targetPath }));
        }
      }

      if (sourceExists) {
        deletableSourcePaths.push(sourcePath);
      } else {
        movedCount += 1;
      }
    } catch (error) {
      failedPaths.push(sourcePath);
      console.warn(
        `[compactor] failed to move consumed source object to compacted route: ${sourcePath} -> ${targetPath}`,
        error,
      );
    }
  });

  let supportsBatchDelete = false;
  try {
    supportsBatchDelete = typeof DeleteObjectsCommand === "function";
  } catch {
    supportsBatchDelete = false;
  }

  for (let offset = 0; offset < deletableSourcePaths.length; offset += DELETE_BATCH_SIZE) {
    const batch = deletableSourcePaths.slice(offset, offset + DELETE_BATCH_SIZE);
    const deleteIndividually = async () => {
      await mapWithConcurrency(batch, R2_ARCHIVE_CONCURRENCY, async (sourcePath) => {
        try {
          await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: sourcePath }));
          movedCount += 1;
        } catch (error) {
          failedPaths.push(sourcePath);
          console.warn(
            `[compactor] failed to delete consumed source object ${sourcePath}`,
            error,
          );
        }
      });
    };

    if (!supportsBatchDelete) {
      await deleteIndividually();
      continue;
    }

    try {
      const deleteRes = await client.send(
        new DeleteObjectsCommand({
          Bucket: bucket,
          Delete: {
            Objects: batch.map((Key) => ({ Key })),
            Quiet: true,
          },
        }),
      );
      const batchErrors = new Set<string>();
      for (const err of deleteRes.Errors ?? []) {
        const keyLabel = err.Key ?? "(unknown-key)";
        batchErrors.add(keyLabel);
        failedPaths.push(keyLabel);
        console.warn(
          `[compactor] batch delete failed for consumed source object ${keyLabel}: ${err.Code ?? ""} ${err.Message ?? ""}`,
        );
      }
      movedCount += Math.max(0, batch.length - batchErrors.size);
    } catch (batchError) {
      console.warn(
        `[compactor] DeleteObjects batch failed (${batch.length} keys), falling back to individual deletes`,
        batchError,
      );
      await deleteIndividually();
    }
  }

  if (failedPaths.length > 0) {
    console.warn(
      `[compactor] moved ${movedCount}/${sourcePaths.length} consumed source objects; ${failedPaths.length} remained at source path`,
    );
    throw new Error(`Failed to archive ${failedPaths.length} consumed source object(s): ${failedPaths.join(", ")}`);
  } else {
    console.info(
      `[compactor] moved ${movedCount} consumed source objects into '${consumedSourceArchivePrefix()}/' route`,
    );
  }
}

async function moveConsumedSourceObjects(sourcePaths: string[]): Promise<void> {
  if (sourcePaths.length === 0) return;
  const { client, bucket } = getSharedS3Client();
  await moveConsumedSourceObjectsWithClient(client, bucket, sourcePaths);
}

export async function runCompactionJob(input: CompactionJobInput): Promise<void> {
  const baseUrl = requiredEnv("INTERNAL_COMPACTION_BASE_URL").replace(/\/$/, "");
  const token = requiredEnv("INTERNAL_COMPACTION_TOKEN");
  const client = new InternalCompactionClient({ baseUrl, token });
  const outputKey = buildOutputFilePath(input);
  const lockToken = randomUUID();

  try {
    const lock = await client.acquireOutputLock({
      file_path: outputKey,
      lock_token: lockToken,
      table_version: input.table_version,
      compaction_tier: input.tier,
      source_tier: input.source_tier,
      window_start_ms: input.window_start_ms,
      window_end_ms: input.window_end_ms,
      run_key: input.run_key,
      lock_ttl_ms: 6 * 60 * 60_000,
    });

    if (!lock.acquired) {
      throw new Error(`Output lock is already held for ${outputKey}`);
    }

    const sourceBlocks = await client.listSourceBlocks(input);
    if (sourceBlocks.length === 0) {
      console.info(`[compactor] skipped empty source group: ${input.run_key}`);
      return;
    }

    const groupedEntries = [...groupByDataset(sourceBlocks).entries()];
    const fetchBlockOcf = hasDirectR2Credentials()
      ? (() => {
          const { client: s3, bucket } = getSharedS3Client();
          return createR2AvroBlockFetcher(createDirectR2RangeReader(s3, bucket));
        })()
      : (filePath: string, startByte: number, length: number) =>
          client.fetchBlockOcf(filePath, startByte, length);

    const datasetResults = await mapWithConcurrency(
      groupedEntries,
      DATASET_CONCURRENCY,
      async ([datasetId, datasetBlocks]) => {
        const ocfSlices = await mapWithConcurrency(
          datasetBlocks,
          R2_FETCH_CONCURRENCY,
          (block) => fetchBlockOcf(block.file_path, block.start_byte, block.length),
        );

        let mergedDataset: Uint8Array;
        try {
          mergedDataset = mergeAvroOCF(ocfSlices);
        } catch (error) {
          const sliceSummary = datasetBlocks.map((block) => ({
            file_id: block.file_id,
            file_path: block.file_path,
            start_byte: block.start_byte,
            length: block.length,
            record_count: block.record_count,
          }));
          throw new Error(
            `[compactor] failed to merge dataset OCF slices for dataset_id=${datasetId} table=${input.table_name} period=${input.period_tag} version=${input.table_version} source_tier=${input.source_tier}: ${error instanceof Error ? error.message : String(error)} | slices=${JSON.stringify(sliceSummary)}`,
          );
        }
        let expandedBytes = 0;
        const maxExpandedBytes = 64 * 1024 * 1024;
        const dedup = deduplicateAvroOcf(mergedDataset, input.table_name, {
          inflate: (payload) => {
            const remaining = maxExpandedBytes - expandedBytes;
            if (remaining <= 0) throw new Error("Dataset exceeds the 64 MiB deflate expansion limit");
            const decoded = inflateRawSync(payload, { maxOutputLength: remaining });
            expandedBytes += decoded.byteLength;
            return decoded;
          },
          deflate: (payload) => deflateRawSync(payload),
        });
        if (dedup.duplicateCount > 0) {
          console.warn(
            `[compactor] deduplicated ${dedup.duplicateCount} records in dataset ${datasetId} (${input.table_name})`,
          );
        }
        const firstBlock = datasetBlocks[0];
        if (firstBlock === undefined) {
          throw new Error(`Missing source block for dataset_id=${datasetId}`);
        }

        let startTimestamp = Number.POSITIVE_INFINITY;
        let endTimestamp = Number.NEGATIVE_INFINITY;
        const fileIds = new Set<number>();
        for (const b of datasetBlocks) {
          const s = Number(b.start_timestamp || 0);
          const e = Number(b.end_timestamp || 0);
          if (s < startTimestamp) startTimestamp = s;
          if (e > endTimestamp) endTimestamp = e;
          fileIds.add(b.file_id);
        }

        return {
          ocf: dedup.deduplicatedOcf,
          meta: {
            dataset_id: datasetId,
            table_name: firstBlock.table_name,
            period_tag: firstBlock.period_tag,
            record_count: dedup.uniqueCount,
            start_timestamp: startTimestamp,
            end_timestamp: endTimestamp,
            source_file_count: fileIds.size,
          },
        };
      },
    );

    const datasetMergedOcf = datasetResults.map((entry) => entry.ocf);
    const datasetMetas = datasetResults.map((entry) => entry.meta);

    const merged = mergeAvroOCFWithBoundaries(datasetMergedOcf);
    // Release per-dataset intermediate OCF buffers before uploading the merged output
    datasetMergedOcf.length = 0;
    datasetResults.length = 0;

    const finalMergedBytes = merged.merged;
    const outputCodec = parseOcfHeader(finalMergedBytes.subarray(0, merged.headerSize)).codec ?? "null";
    const outputByteLength = finalMergedBytes.byteLength;

    await uploadToR2(finalMergedBytes, outputKey, {
      tier: input.tier,
      source_tier: input.source_tier,
    });

    const visibleFromWeb = await client.verifyOutputVisible(outputKey);
    if (!visibleFromWeb) {
      throw new Error(
        `Uploaded object is not visible from FUSOU-WEB bucket binding: ${outputKey}. Check R2_BUCKET/R2 credentials.`,
      );
    }

    const registerBlocks: RegisterOutputBlock[] = merged.boundaries.map((boundary, i) => {
      const meta = datasetMetas[i];
      if (meta === undefined) {
        throw new Error(`Missing dataset metadata for boundary index ${i}`);
      }
      return {
        dataset_id: meta.dataset_id,
        table_name: meta.table_name,
        period_tag: meta.period_tag,
        start_byte: boundary.startByte,
        length: boundary.length,
        record_count: meta.record_count,
        start_timestamp: meta.start_timestamp,
        end_timestamp: meta.end_timestamp,
        source_file_count: meta.source_file_count,
      };
    });

    const sourceFileIds = [...new Set(sourceBlocks.map((block) => Number(block.file_id)).filter((id) => Number.isFinite(id) && id > 0))];
    const sourceObjects = [
      ...new Map(
        sourceBlocks
          .map((block) => ({
            file_id: Number(block.file_id),
            file_path: String(block.file_path || ""),
            archived_path: buildCompactedSourcePath(String(block.file_path || "")),
          }))
          .filter((source) => Number.isFinite(source.file_id) && source.file_id > 0 && source.file_path.length > 0)
          .map((source) => [source.file_id, source] as const),
      ).values(),
    ];

    await client.registerOutput({
      file_path: outputKey,
      lock_token: lockToken,
      table_version: input.table_version,
      compaction_tier: input.tier,
      source_tier: input.source_tier,
      window_start_ms: input.window_start_ms,
      window_end_ms: input.window_end_ms,
      file_size: outputByteLength,
      compression_codec: outputCodec,
      blocks: registerBlocks,
      source_objects: sourceObjects,
    });

    const sourcePaths = [...new Set(sourceBlocks.map((block) => String(block.file_path || "")).filter(Boolean))];
    if (sourceFileIds.length > 0 && sourcePaths.length > 0) {
      await moveConsumedSourceObjects(sourcePaths);
      await client.cleanupConsumedSources({
        output_file_path: outputKey,
        source_file_ids: sourceFileIds,
        source_tier: input.source_tier,
        table_name: input.table_name,
        period_tag: input.period_tag,
        table_version: input.table_version,
        window_start_ms: input.window_start_ms,
        window_end_ms: input.window_end_ms,
        source_objects: sourceObjects,
      });
    }

  } catch (error) {
    throw error;
  } finally {
    try {
      await client.releaseOutputLock({
        file_path: outputKey,
        lock_token: lockToken,
      });
    } catch (error) {
      console.warn(`[compactor] failed to release output lock: ${outputKey}`, error);
    }
  }
}

function parseJobFromEnv(): CompactionJobInput {
  const raw = requiredEnv("COMPACTION_JOB_JSON");
  return CompactionJobInputSchema.parse(JSON.parse(raw) as unknown);
}

function isCliEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  const entryPath = resolve(entry);
  if (import.meta.url === pathToFileURL(entryPath).href) return true;
  const entryStat = statSync(entryPath, { bigint: true, throwIfNoEntry: false });
  if (!entryStat?.isFile()) return false;
  const moduleStat = statSync(fileURLToPath(import.meta.url), { bigint: true });
  return entryStat.ino !== 0n && entryStat.ino === moduleStat.ino && entryStat.dev === moduleStat.dev;
}

if (isCliEntrypoint()) {
  runCompactionJob(parseJobFromEnv()).catch((error) => {
    console.error("Compaction job failed", error);
    process.exit(1);
  });
}
