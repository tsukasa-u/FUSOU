import { describe, expect, it, vi } from "vitest";
import { decodeAvroOcfToJson, encodeZigzagLong } from "@fusou/compaction-core";
import { fetchR2AvroBlockStream } from "../r2-avro-block";

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function encodeString(value: string): Uint8Array {
  const bytes = new TextEncoder().encode(value);
  return concatBytes(encodeZigzagLong(bytes.byteLength), bytes);
}

function makeOcfFixture(schema: Record<string, unknown>, payloads: Uint8Array[]) {
  const marker = Uint8Array.from(Array(16).fill(0xab));
  const header = concatBytes(
    Uint8Array.of(0x4f, 0x62, 0x6a, 0x01),
    encodeZigzagLong(2),
    encodeString("avro.schema"),
    encodeString(JSON.stringify(schema)),
    encodeString("avro.codec"),
    encodeString("null"),
    encodeZigzagLong(0),
    marker,
  );
  const blocks: Uint8Array[] = [];
  const offsets: Array<{ start: number; length: number }> = [];
  let cursor = header.byteLength;
  for (const payload of payloads) {
    const frame = concatBytes(
      encodeZigzagLong(1),
      encodeZigzagLong(payload.byteLength),
      payload,
      marker,
    );
    offsets.push({ start: cursor, length: frame.byteLength });
    blocks.push(frame);
    cursor += frame.byteLength;
  }
  return {
    full: concatBytes(header, ...blocks),
    headerLength: header.byteLength,
    offsets,
  };
}

function makeMockR2Body(slice: Uint8Array, onCancel?: () => void) {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(slice);
      controller.close();
    },
    cancel() {
      onCancel?.();
    },
  });
  return {
    body: stream,
    size: slice.byteLength,
    range: { offset: 0, length: slice.byteLength },
    arrayBuffer: async () =>
      slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength),
  };
}

describe("fetchR2AvroBlockStream", () => {
  it("fetches only a bounded 16KiB header probe instead of [0..startByte] and streams valid OCF", async () => {
    const schema = {
      type: "record",
      name: "Item",
      fields: [{ name: "v", type: "int" }],
    };
    // Pad the first block to > 32 KiB so startByte of block #2 >> 16 KiB
    const padSchema = {
      type: "record",
      name: "Item",
      fields: [{ name: "s", type: "string" }],
    };
    const { full, headerLength, offsets } = makeOcfFixture(padSchema, [
      encodeString("a".repeat(40_000)),
      encodeString("target-block"),
    ]);
    void schema;

    const requestedRanges: Array<{ offset: number; length: number }> = [];
    const bucket = {
      get: vi.fn(async (_key: string, opts?: { range?: { offset: number; length: number } }) => {
        const range = opts?.range;
        if (!range) throw new Error("expected range");
        requestedRanges.push(range);
        const slice = full.slice(range.offset, range.offset + range.length);
        return makeMockR2Body(slice);
      }),
    } as unknown as R2Bucket;

    const target = offsets[1]!;
    expect(target.start).toBeGreaterThan(32 * 1024);

    const res = await fetchR2AvroBlockStream(bucket, "test.avro", target.start, target.length);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    // Must request 16 KiB header probe (NOT target.start = 40+ KiB) + target block in parallel
    expect(requestedRanges).toEqual([
      { offset: 0, length: 16 * 1024 },
      { offset: target.start, length: target.length },
    ]);
    expect(res.contentLength).toBe(headerLength + target.length);

    const streamed = new Uint8Array(await new Response(res.stream).arrayBuffer());
    expect(streamed.byteLength).toBe(headerLength + target.length);
    expect(decodeAvroOcfToJson(streamed)).toEqual([{ s: "target-block" }]);
  });

  it("expands probe cleanly when Avro schema header exceeds 16KiB", async () => {
    const hugeSchema = {
      type: "record",
      name: "HugeSchema",
      doc: "x".repeat(20_000),
      fields: [{ name: "v", type: "int" }],
    };
    const { full, headerLength, offsets } = makeOcfFixture(hugeSchema, [
      encodeZigzagLong(777),
    ]);

    const requestedRanges: Array<{ offset: number; length: number }> = [];
    const bucket = {
      get: vi.fn(async (_key: string, opts?: { range?: { offset: number; length: number } }) => {
        const range = opts?.range;
        if (!range) throw new Error("expected range");
        requestedRanges.push(range);
        return makeMockR2Body(full.slice(range.offset, range.offset + range.length));
      }),
    } as unknown as R2Bucket;

    const target = offsets[0]!;
    expect(headerLength).toBeGreaterThan(16 * 1024);

    const res = await fetchR2AvroBlockStream(bucket, "huge.avro", target.start, target.length);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(requestedRanges[0]).toEqual({ offset: 0, length: 16 * 1024 });
    expect(requestedRanges[2]).toEqual({ offset: 0, length: target.start });
    const streamed = new Uint8Array(await new Response(res.stream).arrayBuffer());
    expect(decodeAvroOcfToJson(streamed)).toEqual([{ v: 777 }]);
  });

  it("cancels prefix stream cleanly when data block range is missing", async () => {
    const cancelSpy = vi.fn();
    const bucket = {
      get: vi.fn(async (_key: string, opts?: { range?: { offset: number; length: number } }) => {
        if (opts?.range?.offset === 0) {
          return makeMockR2Body(Uint8Array.of(1, 2, 3, 4), cancelSpy);
        }
        return null;
      }),
    } as unknown as R2Bucket;

    const res = await fetchR2AvroBlockStream(bucket, "missing.avro", 1024, 64);
    expect(res).toEqual({ ok: false, reason: "data_not_found" });
    expect(cancelSpy).toHaveBeenCalledTimes(1);
  });
});
