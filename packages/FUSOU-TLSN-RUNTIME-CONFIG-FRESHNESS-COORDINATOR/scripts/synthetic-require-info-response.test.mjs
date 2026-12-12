import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import {
  buildSyntheticRequireInfoResponse,
  SYNTHETIC_MEMBER_ID,
  SYNTHETIC_RESPONSE_CHUNKS,
  SYNTHETIC_RESPONSE_PROFILES,
  SYNTHETIC_RESPONSE_TARGET_BYTES,
} from "./synthetic-require-info-response.mjs";

function decodeChunkedResponse(wire, contentEncoding = "identity") {
  const headerEnd = wire.indexOf(Buffer.from("\r\n\r\n"));
  assert.notEqual(headerEnd, -1);
  const headers = wire.subarray(0, headerEnd).toString("ascii");
  assert.match(headers, /^HTTP\/1\.1 200 OK\r\n/m);
  assert.match(headers, /^Transfer-Encoding: chunked\r\n/m);
  assert.doesNotMatch(headers, /^Content-Length:/im);
  if (contentEncoding === "gzip") {
    assert.match(headers, /^Content-Encoding: gzip\r?$/im);
  } else {
    assert.doesNotMatch(headers, /^Content-Encoding:/im);
  }

  const chunks = [];
  let offset = headerEnd + 4;
  for (let index = 0; index < SYNTHETIC_RESPONSE_CHUNKS; index += 1) {
    const lineEnd = wire.indexOf(Buffer.from("\r\n"), offset);
    assert.notEqual(lineEnd, -1);
    const length = Number.parseInt(wire.subarray(offset, lineEnd).toString("ascii"), 16);
    assert.ok(Number.isSafeInteger(length) && length > 0);
    offset = lineEnd + 2;
    chunks.push(wire.subarray(offset, offset + length));
    offset += length;
    assert.deepEqual(wire.subarray(offset, offset + 2), Buffer.from("\r\n"));
    offset += 2;
  }
  assert.deepEqual(wire.subarray(offset), Buffer.from("0\r\n\r\n"));
  return Buffer.concat(chunks);
}

test("synthetic response profiles preserve require_info JSON and chunked framing", () => {
  const results = SYNTHETIC_RESPONSE_PROFILES.map((profile) => {
    const { wire, metrics } = buildSyntheticRequireInfoResponse(profile);
    const jsonBytes = decodeChunkedResponse(wire);
    assert.ok(Math.abs(metrics.wire_bytes - SYNTHETIC_RESPONSE_TARGET_BYTES) < 200);
    assert.equal(metrics.chunk_count, SYNTHETIC_RESPONSE_CHUNKS);
    assert.equal(metrics.content_encoding, "identity");
    assert.equal(metrics.transfer_encoding, "chunked");
    const jsonText = jsonBytes.toString("utf8");
    assert.ok(jsonText.startsWith("svdata="));
    const response = JSON.parse(jsonText.slice("svdata=".length));
    assert.equal(response.api_result, 1);
    assert.equal(response.api_data.api_basic.api_member_id, SYNTHETIC_MEMBER_ID);
    assert.equal(response.api_data.api_items.length, metrics.item_count);
    assert.deepEqual(Object.keys(response.api_data.api_items[0]), [
      "api_id",
      "api_slot",
      "api_count",
      "api_level",
      "api_type",
      "api_name",
    ]);
    return metrics;
  });
  assert.ok(results[0].wire_gzip_bytes < results[1].wire_gzip_bytes);
  assert.ok(results[1].wire_gzip_bytes < results[2].wire_gzip_bytes);
});

test("gzip origin profiles preserve the same svdata JSON and chunk count", () => {
  for (const profile of ["structured", "lower-compressibility"]) {
    const identity = buildSyntheticRequireInfoResponse(profile);
    const gzip = buildSyntheticRequireInfoResponse(
      profile,
      SYNTHETIC_RESPONSE_TARGET_BYTES,
      { contentEncoding: "gzip" },
    );
    const identityBody = decodeChunkedResponse(identity.wire);
    const gzipBody = gunzipSync(decodeChunkedResponse(gzip.wire, "gzip"), {
      maxOutputLength: SYNTHETIC_RESPONSE_TARGET_BYTES,
    });

    assert.deepEqual(gzipBody, identityBody);
    assert.equal(gzip.metrics.content_encoding, "gzip");
    assert.equal(gzip.metrics.transfer_encoding, "chunked");
    assert.equal(gzip.metrics.chunk_count, SYNTHETIC_RESPONSE_CHUNKS);
    assert.equal(gzip.metrics.uncompressed_wire_bytes, identity.wire.length);
    assert.ok(gzip.wire.length < identity.wire.length);
    assert.equal(
      JSON.parse(gzipBody.toString("utf8").slice("svdata=".length))
        .api_data.api_basic.api_member_id,
      SYNTHETIC_MEMBER_ID,
    );
  }
});
