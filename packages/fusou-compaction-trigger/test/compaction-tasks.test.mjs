import test from "node:test";
import assert from "node:assert/strict";
import {
  CopyObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  HeadObjectCommand,
} from "@aws-sdk/client-s3";
import { encodeZigzagLong, decodeAvroOcfToJson } from "@fusou/compaction-core";
import {
  buildDetailSnapshotRebuildUrl,
  buildWindow,
  triggerSnapshotRebuild,
} from "../dist/trigger/compaction-tasks.js";
import {
  createR2AvroBlockFetcher,
  mapWithConcurrency,
  moveConsumedSourceObjectsWithClient,
} from "../dist/index.js";

test("buildWindow - hourly calculates correct 1-hour window", () => {
  const now = Date.parse("2026-09-17T03:45:00Z");
  const window = buildWindow("hourly", now);
  assert.equal(window.end, Date.parse("2026-09-17T03:00:00Z"));
  assert.equal(window.start, Date.parse("2026-09-17T02:00:00Z"));
  assert.equal(window.end - window.start, 3_600_000);
});

test("buildWindow - daily calculates correct 1-day UTC window", () => {
  const now = Date.parse("2026-09-17T00:20:00Z");
  const window = buildWindow("daily", now);
  assert.equal(window.end, Date.parse("2026-09-17T00:00:00Z"));
  assert.equal(window.start, Date.parse("2026-09-16T00:00:00Z"));
  assert.equal(window.end - window.start, 86_400_000);
});

test("buildWindow - weekly calculates Monday-aligned 1-week window", () => {
  // Monday 00:40 UTC (standard cron trigger time)
  const mondayRun = Date.parse("2026-09-14T00:40:00Z");
  const window = buildWindow("weekly", mondayRun);
  assert.equal(window.end, Date.parse("2026-09-14T00:00:00Z"));
  assert.equal(window.start, Date.parse("2026-09-07T00:00:00Z"));
  assert.equal(window.end - window.start, 7 * 86_400_000);

  // Wednesday mid-week
  const wednesday = Date.parse("2026-09-16T15:30:00Z");
  const wedWindow = buildWindow("weekly", wednesday);
  assert.equal(wedWindow.end, Date.parse("2026-09-14T00:00:00Z"));
  assert.equal(wedWindow.start, Date.parse("2026-09-07T00:00:00Z"));

  // Sunday 23:59 UTC (just before Monday boundary)
  const sundayNight = Date.parse("2026-09-13T23:59:59.999Z");
  const sunWindow = buildWindow("weekly", sundayNight);
  assert.equal(sunWindow.end, Date.parse("2026-09-07T00:00:00Z"));
  assert.equal(sunWindow.start, Date.parse("2026-08-31T00:00:00Z"));
});

test("buildDetailSnapshotRebuildUrl normalizes /api suffix", () => {
  assert.equal(
    buildDetailSnapshotRebuildUrl("https://fusou.dev/api"),
    "https://fusou.dev/api/battle-data/internal/rebuild-detail-snapshots",
  );
  assert.equal(
    buildDetailSnapshotRebuildUrl("https://fusou.dev/api/"),
    "https://fusou.dev/api/battle-data/internal/rebuild-detail-snapshots",
  );
  assert.equal(
    buildDetailSnapshotRebuildUrl("https://fusou.dev"),
    "https://fusou.dev/api/battle-data/internal/rebuild-detail-snapshots",
  );
});

test("triggerSnapshotRebuild posts period_tag to internal HTTP endpoint", async () => {
  const originalBase = process.env.INTERNAL_COMPACTION_BASE_URL;
  const originalToken = process.env.INTERNAL_COMPACTION_TOKEN;
  const originalFetch = globalThis.fetch;

  const calls = [];
  process.env.INTERNAL_COMPACTION_BASE_URL = "https://example.invalid/api";
  process.env.INTERNAL_COMPACTION_TOKEN = "secret-token";
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ success: true }), { status: 200 });
  };

  try {
    await triggerSnapshotRebuild("2026-09-10");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://example.invalid/api/battle-data/internal/rebuild-detail-snapshots");
    assert.equal(calls[0].init.method, "POST");
    assert.equal(calls[0].init.headers.Authorization, "Bearer secret-token");
    assert.equal(calls[0].init.body, JSON.stringify({ period_tag: "2026-09-10" }));
  } finally {
    globalThis.fetch = originalFetch;
    if (originalBase === undefined) delete process.env.INTERNAL_COMPACTION_BASE_URL;
    else process.env.INTERNAL_COMPACTION_BASE_URL = originalBase;
    if (originalToken === undefined) delete process.env.INTERNAL_COMPACTION_TOKEN;
    else process.env.INTERNAL_COMPACTION_TOKEN = originalToken;
  }
});

function concatBytes(...parts) {
  const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

function makeTestOcf(schema, marker, blocks) {
  const encStr = (s) => {
    const b = new TextEncoder().encode(s);
    return concatBytes(encodeZigzagLong(b.byteLength), b);
  };
  const header = concatBytes(
    Uint8Array.of(0x4f, 0x62, 0x6a, 0x01),
    encodeZigzagLong(2),
    encStr("avro.schema"),
    encStr(JSON.stringify(schema)),
    encStr("avro.codec"),
    encStr("null"),
    encodeZigzagLong(0),
    Uint8Array.from(marker),
  );
  const blockBytes = [];
  const offsets = [];
  let cursor = header.byteLength;
  for (const raw of blocks) {
    const frame = concatBytes(
      encodeZigzagLong(1),
      encodeZigzagLong(raw.byteLength),
      raw,
      Uint8Array.from(marker),
    );
    offsets.push({ start: cursor, length: frame.byteLength });
    blockBytes.push(frame);
    cursor += frame.byteLength;
  }
  return { ocf: concatBytes(header, ...blockBytes), headerLength: header.byteLength, offsets };
}

test("mapWithConcurrency preserves result order and respects concurrency limit", async () => {
  let active = 0;
  let maxActive = 0;
  const items = [10, 20, 30, 40, 50, 60];
  const results = await mapWithConcurrency(items, 2, async (item, idx) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((r) => setTimeout(r, (items.length - idx) * 2));
    active -= 1;
    return item * 2;
  });
  assert.deepEqual(results, [20, 40, 60, 80, 100, 120]);
  assert.ok(maxActive <= 2);
});

test("createR2AvroBlockFetcher caches OCF header per file and expands >16KiB headers", async () => {
  const hugeSchema = {
    type: "record",
    name: "Big",
    doc: "x".repeat(20_000),
    fields: [{ name: "v", type: "int" }],
  };
  const { ocf, offsets } = makeTestOcf(hugeSchema, Array(16).fill(4), [
    encodeZigzagLong(42),
    encodeZigzagLong(99),
  ]);

  const rangeCalls = [];
  const fetcher = createR2AvroBlockFetcher(async (key, start, endInclusive) => {
    rangeCalls.push({ key, start, endInclusive });
    return ocf.slice(start, endInclusive + 1);
  });

  const [slice1, slice2] = await Promise.all([
    fetcher("0.5.0/p/hourly/a/battle.avro", offsets[0].start, offsets[0].length),
    fetcher("0.5.0/p/hourly/a/battle.avro", offsets[1].start, offsets[1].length),
  ]);

  assert.deepEqual(decodeAvroOcfToJson(slice1), [{ v: 42 }]);
  assert.deepEqual(decodeAvroOcfToJson(slice2), [{ v: 99 }]);

  // Header probe should have been deduplicated across both concurrent calls:
  // 16KiB probe + expanded probe (2 header reads total) + 2 block reads = 4 reads total
  const headerReads = rangeCalls.filter((c) => c.start === 0);
  const blockReads = rangeCalls.filter((c) => c.start > 0);
  assert.equal(headerReads.length, 2);
  assert.equal(blockReads.length, 2);
});

test("moveConsumedSourceObjectsWithClient copies in parallel and batch-deletes sources", async () => {
  const existing = new Set(["a/1.avro", "a/2.avro", "compacted/a/3.avro"]);
  const commands = [];
  const mockClient = {
    async send(cmd) {
      commands.push(cmd);
      if (cmd instanceof HeadObjectCommand) {
        if (!existing.has(cmd.input.Key)) throw new Error("NotFound");
        return {};
      }
      if (cmd instanceof CopyObjectCommand) {
        existing.add(cmd.input.Key);
        return { CopyObjectResult: { ETag: "\"etag\"" } };
      }
      if (cmd instanceof DeleteObjectsCommand) {
        for (const obj of cmd.input.Delete.Objects) {
          existing.delete(obj.Key);
        }
        return { Errors: [] };
      }
      if (cmd instanceof DeleteObjectCommand) {
        existing.delete(cmd.input.Key);
        return {};
      }
      throw new Error(`Unexpected command: ${cmd.constructor.name}`);
    },
  };

  await moveConsumedSourceObjectsWithClient(mockClient, "test-bucket", [
    "a/1.avro",
    "a/2.avro",
    "a/3.avro",
  ]);

  assert.equal(existing.has("a/1.avro"), false);
  assert.equal(existing.has("a/2.avro"), false);
  assert.equal(existing.has("compacted/a/1.avro"), true);
  assert.equal(existing.has("compacted/a/2.avro"), true);
  assert.equal(existing.has("compacted/a/3.avro"), true);
  assert.equal(
    commands.filter((c) => c instanceof DeleteObjectsCommand).length,
    1,
  );
  assert.equal(
    commands.filter((c) => c instanceof DeleteObjectCommand).length,
    0,
  );
});
