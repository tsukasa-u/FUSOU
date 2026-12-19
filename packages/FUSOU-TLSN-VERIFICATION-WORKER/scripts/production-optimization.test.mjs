import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { queueArchiveFormat } from "../src/archive-format-policy.ts";
import { readVerificationRequestBody } from "../src/verification-request-body.ts";

const production = {TLSN_ENVIRONMENT:"production", TLSN_DEPLOYMENT_ROLE:"production", TLSN_PRODUCTION_EXECUTION_MODE:"queue"};

test("Production Queue selects an explicit archive format with real auth and no synthetic flags", () => {
  assert.equal(queueArchiveFormat(production, true, "complete"), "identity");
  for (const format of ["gzip", "result-reference", "deflate-raw-result-reference", "brotli-result-reference"]) {
    const env = {...production, TLSN_PRODUCTION_ARCHIVE_FORMAT: format};
    assert.equal(queueArchiveFormat(env,true,"complete"), format);
    assert.equal(queueArchiveFormat(env,true,"sparse"), "gzip");
    assert.throws(() => queueArchiveFormat(env,false,"complete"));
    assert.throws(() => queueArchiveFormat({...env,TLSN_PRODUCTION_EXECUTION_MODE:"direct"},true,"complete"));
  }
  assert.throws(() => queueArchiveFormat({...production,TLSN_PRODUCTION_ARCHIVE_FORMAT:"unknown"},true,"complete"));
  const local = {...production,TLSN_LOCAL_PRODUCTION_QUEUE_TEST_ARCHIVE_FORMAT:"gzip"};
  assert.throws(() => queueArchiveFormat(local,true,"complete"));
  assert.equal(queueArchiveFormat({...local,TLSN_LOCAL_PRODUCTION_QUEUE_TEST_SYNTHETIC_TRUST_ROOT:"true"},true,"complete"),"gzip");
  assert.throws(() => queueArchiveFormat({...local,TLSN_PRODUCTION_ARCHIVE_FORMAT:"gzip"},true,"complete"));
});

function request(body, encoding, extraHeaders = {}) {
  return new Request("https://verification.example/verify/tlsn", {
    method:"POST", body, headers:{...extraHeaders, ...(encoding ? {"Content-Encoding":encoding} : {})},
  });
}

test("identity and gzip transport parse the exact same authenticated JSON", async () => {
  const canonical = JSON.stringify({presentation_base64:"abcdef".repeat(1000), device_proof:{sig:"abc"}});
  const gz = gzipSync(canonical);
  assert.ok(gz.length < canonical.length);
  assert.equal(await readVerificationRequestBody(request(canonical),10000),canonical);
  assert.equal(await readVerificationRequestBody(request(gz,"gzip"),10000),canonical);
});

test("real verification transport rejects unsupported, malformed and oversized compressed bodies", async () => {
  const gz = gzipSync("x".repeat(10000));
  const check = (body,code,status) => assert.rejects(readVerificationRequestBody(body,512), {code,status});
  await check(request(gz,"br"),"unsupported_content_encoding",415);
  await check(request(gz,"gzip, gzip"),"unsupported_content_encoding",415);
  await check(request(gzipSync("short").subarray(0,-2),"gzip"),"invalid_compressed_request",400);
  await check(request(Buffer.from("bad"),"gzip"),"invalid_compressed_request",400);
  await check(request(gz,"gzip"),"decompressed_request_too_large",413);
  await check(request(gz,"gzip",{"Content-Length":"513"}),"compressed_request_too_large",413);
  await check(request(Buffer.alloc(513),"gzip"),"compressed_request_too_large",413);
  await check(request(Buffer.alloc(513)),"request_too_large",413);
  await check(request(Buffer.from([0xc0,0xaf])),"invalid_request",400);
});
