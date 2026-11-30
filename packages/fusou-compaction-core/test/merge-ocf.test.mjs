import assert from "node:assert/strict";
import test from "node:test";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import {
  mergeAvroOCF,
  mergeAvroOCFWithBoundaries,
  decodeAvroOcfToJson,
  decodeAvroOcfToJsonAsync,
  deduplicateAvroOcf,
  encodeZigzagLong,
  validateAvroOcfStrict,
  AvroOcfError,
} from "../dist/index.js";
import { parseOcfHeader } from "../dist/avro.js";

function encodeLong(value) {
  let encoded = value >= 0 ? value * 2 : -value * 2 - 1;
  const bytes = [];
  while (encoded > 0x7f) {
    bytes.push((encoded & 0x7f) | 0x80);
    encoded = Math.floor(encoded / 128);
  }
  bytes.push(encoded);
  return Uint8Array.from(bytes);
}

function encodeBytes(value) {
  const bytes = new TextEncoder().encode(value);
  return Uint8Array.from([...encodeLong(bytes.length), ...bytes]);
}

function createOcf(schema, marker, codec = "null") {
  const metadata = [
    ["avro.schema", JSON.stringify(schema)],
    ["avro.codec", codec],
  ];
  const header = [
    0x4f,
    0x62,
    0x6a,
    0x01,
    ...encodeLong(metadata.length),
    ...metadata.flatMap(([key, value]) => [
      ...encodeBytes(key),
      ...encodeBytes(value),
    ]),
    ...encodeLong(0),
    ...marker,
  ];
  return Uint8Array.from(header);
}

test("mergeAvroOCFWithBoundaries merges headers with compatible schemas", () => {
  const schema = { type: "record", name: "Test", fields: [] };
  const first = createOcf(schema, Array(16).fill(1));
  const second = createOcf(schema, Array(16).fill(2));

  const result = mergeAvroOCFWithBoundaries([first, second]);

  assert.equal(result.headerSize, parseOcfHeader(first).bodyOffset);
  assert.deepEqual(result.boundaries, [
    { sourceIndex: 0, startByte: result.headerSize, length: 0 },
    { sourceIndex: 1, startByte: result.headerSize, length: 0 },
  ]);
  assert.deepEqual(result.merged, first);
});

test("mergeAvroOCFWithBoundaries rejects incompatible schemas", () => {
  const first = createOcf(
    { type: "record", name: "First", fields: [] },
    Array(16).fill(1),
  );
  const second = createOcf(
    { type: "record", name: "Second", fields: [] },
    Array(16).fill(2),
  );

  assert.throws(
    () => mergeAvroOCFWithBoundaries([first, second]),
    /incompatible Avro schemas/,
  );
});

function concatBytes(...parts) {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function encodeStringField(str) {
  const bytes = new TextEncoder().encode(str);
  return concatBytes(encodeZigzagLong(bytes.byteLength), bytes);
}

function encodeDoubleField(num) {
  const buf = new ArrayBuffer(8);
  new DataView(buf).setFloat64(0, num, true);
  return new Uint8Array(buf);
}

function encodeFloatField(num) {
  const buf = new ArrayBuffer(4);
  new DataView(buf).setFloat32(0, num, true);
  return new Uint8Array(buf);
}

function createOcfWithBlocks(schema, marker, blocks, codec = "null") {
  const header = createOcf(schema, marker, codec);
  const markerBytes = Uint8Array.from(marker);
  const encodedBlocks = blocks.map(({ count, rawPayload }) => {
    const payload = codec === "deflate" ? deflateRawSync(rawPayload) : rawPayload;
    return concatBytes(
      encodeZigzagLong(count),
      encodeZigzagLong(payload.byteLength),
      payload,
      markerBytes,
    );
  });
  return concatBytes(header, ...encodedBlocks);
}

test("decodes 1-to-8 byte zigzag longs, floats, doubles, and strings accurately", async () => {
  const schema = {
    type: "record",
    name: "Numbers",
    fields: [
      { name: "v", type: "long" },
      { name: "f", type: "float" },
      { name: "d", type: "double" },
      { name: "s", type: "string" },
    ],
  };
  const testValues = [
    0,
    1,
    -1,
    63,
    -64,
    64,
    -65,
    8191,
    -8192,
    8192,
    -8193,
    1048575,
    -1048576,
    134217727,
    -134217728,
    134217728,
    -134217729,
    2147483647,
    -2147483648,
    1099511627776,
    -1099511627776,
    Number.MAX_SAFE_INTEGER,
    Number.MIN_SAFE_INTEGER,
  ];
  const recordPayloads = testValues.map((v, idx) =>
    concatBytes(
      encodeZigzagLong(v),
      encodeFloatField(idx + 0.5),
      encodeDoubleField(v * 0.25),
      encodeStringField(`row-${idx}-日本語`),
    ),
  );
  const ocf = createOcfWithBlocks(schema, Array(16).fill(7), [
    { count: testValues.length, rawPayload: concatBytes(...recordPayloads) },
  ]);

  const decoded = decodeAvroOcfToJson(ocf);
  assert.equal(decoded.length, testValues.length);
  for (let i = 0; i < testValues.length; i += 1) {
    assert.equal(decoded[i].v, testValues[i]);
    assert.equal(decoded[i].f, i + 0.5);
    assert.equal(decoded[i].d, testValues[i] * 0.25);
    assert.equal(decoded[i].s, `row-${i}-日本語`);
  }

  const strict = await validateAvroOcfStrict(ocf);
  assert.equal(strict.valid, true);
  assert.equal(strict.recordCount, testValues.length);
});

test("mergeAvroOCF consolidates multiple null-codec sources in a single pass", () => {
  const schema = {
    type: "record",
    name: "BattleRow",
    fields: [
      { name: "uuid", type: "string" },
      { name: "index", type: "int" },
    ],
  };
  const encodeRow = (uuid, index) =>
    concatBytes(encodeStringField(uuid), encodeZigzagLong(index));

  const first = createOcfWithBlocks(schema, Array(16).fill(1), [
    { count: 2, rawPayload: concatBytes(encodeRow("a", 0), encodeRow("a", 1)) },
    { count: 1, rawPayload: encodeRow("a", 2) },
  ]);
  const second = createOcfWithBlocks(schema, Array(16).fill(2), [
    { count: 2, rawPayload: concatBytes(encodeRow("b", 0), encodeRow("b", 1)) },
  ]);
  const empty = createOcf(schema, Array(16).fill(3));

  const merged = mergeAvroOCF([first, empty, second]);
  const unReblocked = mergeAvroOCF([first, empty, second], { reblock: false });
  assert.ok(merged.byteLength < unReblocked.byteLength);

  const decoded = decodeAvroOcfToJson(merged);
  assert.deepEqual(decoded, [
    { uuid: "a", index: 0 },
    { uuid: "a", index: 1 },
    { uuid: "a", index: 2 },
    { uuid: "b", index: 0 },
    { uuid: "b", index: 1 },
  ]);
});

test("deduplicateAvroOcf chunks large unique record sets into bounded blocks", () => {
  const schema = {
    type: "record",
    name: "BattleRow",
    fields: [
      { name: "uuid", type: "string" },
      { name: "index", type: "int" },
    ],
  };
  const encodeRow = (uuid, index) =>
    concatBytes(encodeStringField(uuid), encodeZigzagLong(index));

  const uniqueRows = 4500;
  const rows = [];
  for (let i = 0; i < uniqueRows; i += 1) {
    rows.push(encodeRow(`u-${i}`, i));
  }
  // Add 10 duplicates to force rewrite
  for (let i = 0; i < 10; i += 1) {
    rows.push(encodeRow(`u-${i}`, i));
  }

  const ocf = createOcfWithBlocks(
    schema,
    Array(16).fill(9),
    [{ count: rows.length, rawPayload: concatBytes(...rows) }],
    "deflate",
  );
  const res = deduplicateAvroOcf(ocf, "battle", {
    inflate: (buf) => inflateRawSync(buf),
    deflate: (buf) => deflateRawSync(buf),
  });
  assert.equal(res.originalCount, uniqueRows + 10);
  assert.equal(res.uniqueCount, uniqueRows);
  assert.equal(res.duplicateCount, 10);

  return decodeAvroOcfToJsonAsync(res.deduplicatedOcf).then((decoded) => {
    assert.equal(decoded.length, uniqueRows);
    assert.deepEqual(decoded[0], { uuid: "u-0", index: 0 });
    assert.deepEqual(decoded[uniqueRows - 1], {
      uuid: `u-${uniqueRows - 1}`,
      index: uniqueRows - 1,
    });
  });
});

test("decodeAvroOcfToJsonAsync enforces maxDecodedBytes and rejects corrupt deflate cleanly", async () => {
  const schema = {
    type: "record",
    name: "Msg",
    fields: [{ name: "text", type: "string" }],
  };
  const payload = encodeStringField("x".repeat(4096));
  const ocf = createOcfWithBlocks(
    schema,
    Array(16).fill(5),
    [{ count: 1, rawPayload: payload }],
    "deflate",
  );

  await assert.rejects(
    () => decodeAvroOcfToJsonAsync(ocf, { maxDecodedBytes: 128 }),
    (err) => err instanceof AvroOcfError && err.code === "OUT_OF_MEMORY_GUARD",
  );

  const header = createOcf(schema, Array(16).fill(5), "deflate");
  const corruptPayload = Uint8Array.of(0xff, 0xff, 0x00, 0x01, 0x02);
  const corruptOcf = concatBytes(
    header,
    encodeZigzagLong(1),
    encodeZigzagLong(corruptPayload.byteLength),
    corruptPayload,
    Uint8Array.from(Array(16).fill(5)),
  );
  await assert.rejects(() => decodeAvroOcfToJsonAsync(corruptOcf));
});
