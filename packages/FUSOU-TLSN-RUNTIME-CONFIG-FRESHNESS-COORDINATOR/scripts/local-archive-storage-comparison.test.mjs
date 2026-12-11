import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { runLocalArchiveStorageComparison } from "./local-archive-storage-comparison.mjs";
import { encodeArchiveStorage } from "../../FUSOU-TLSN-VERIFICATION-WORKER/src/archive-storage.mjs";

const digest = (bytes) => createHash("sha256").update(bytes).digest("base64url");
const sessionId = "3b57379d-c91a-4f71-8df0-212539d735cb";
const alternateSessionId = "c5255bf0-b824-41f0-81d0-c47222b73742";
const userId = "99c6fc75-e520-45de-af8e-0e571a5fd8ed";
const deviceId = "2f7b02cc-7bdd-45a1-933b-777e4935a64a";
const jobId = "51350921-4906-4dcc-a821-80f3fdc450e1";
const attemptId = "7ef7aef9-1a2c-46c1-8c31-0fd2792bcc82";
const bindingId = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopq";
const alternateJobId = "01d2a7b6-3044-4a14-8fc3-8eddf6f2c815";
const alternateAttemptId = "3692b3c5-2920-463a-b322-d59a631643fc";
const alternateBindingId = "ZYXWVUTSRQPONMLKJIHGFEDCBAabcdefghijklmnopq";

function memoryR2Bucket(initial = []) {
  const objects = new Map(initial);
  let version = 0;
  return {
    async get(key) {
      const object = objects.get(key);
      if (!object) return null;
      return {
        version: object.version,
        size: object.bytes.byteLength,
        customMetadata: object.customMetadata,
        async arrayBuffer() {
          return new Uint8Array(object.bytes).slice().buffer;
        },
      };
    },
    async put(key, bytes, options = {}) {
      version += 1;
      objects.set(key, {
        version: `generation-${version}`,
        bytes: new Uint8Array(bytes),
        customMetadata: options.customMetadata ?? {},
      });
      return { version: `generation-${version}` };
    },
    async head(key) {
      const object = objects.get(key);
      return object ? { version: object.version, size: object.bytes.byteLength } : null;
    },
    async list({ prefix }) {
      return {
        objects: [...objects.entries()]
          .filter(([key]) => key.startsWith(prefix))
          .map(([key, object]) => ({ key, size: object.bytes.byteLength, version: object.version })),
      };
    },
  };
}

test("local archive comparison measures R2 bytes and verifies the later Archive HTTP readback", async () => {
  const presentationBytes = Buffer.from(
    JSON.stringify({
      api_result: 1,
      api_data: { api_basic: { api_member_id: 731204 } },
      repeated: "synthetic field ".repeat(600),
    }),
  );
  const resultBytes = Buffer.from(JSON.stringify({
    verified: true,
    result: { presentation_sha256: digest(presentationBytes), attestation_session_id: sessionId },
    consume_receipt: { type: "attestation-binding-consumed", session_id: sessionId },
  }));
  const alternatePresentationBytes = Buffer.from(JSON.stringify({
    api_result: 1,
    api_data: { api_basic: { api_member_id: 731205 } },
    repeated: "alternate synthetic field ".repeat(600),
  }));
  const alternateResultBytes = Buffer.from(JSON.stringify({
    verified: true,
    result: { presentation_sha256: digest(alternatePresentationBytes), attestation_session_id: alternateSessionId },
    consume_receipt: { type: "attestation-binding-consumed", session_id: alternateSessionId },
  }));
  const storedResult = await encodeArchiveStorage(resultBytes, "gzip");
  const storedAlternateResult = await encodeArchiveStorage(alternateResultBytes, "gzip");
  const inputKey = `tlsn-verification/${jobId}/presentation.bin`;
  const resultKey = `tlsn-verification/${attemptId}/result.json`;
  const alternateInputKey = `tlsn-verification/${alternateJobId}/presentation.bin`;
  const alternateResultKey = `tlsn-verification/${alternateAttemptId}/result.json`;
  const sourceBucket = memoryR2Bucket([
    [inputKey, { version: "source-presentation", bytes: presentationBytes }],
    [resultKey, {
      version: "source-result",
      bytes: storedResult.bytes,
      customMetadata: storedResult.metadata,
    }],
    [alternateInputKey, { version: "alternate-presentation", bytes: alternatePresentationBytes }],
    [alternateResultKey, {
      version: "alternate-result",
      bytes: storedAlternateResult.bytes,
      customMetadata: storedAlternateResult.metadata,
    }],
  ]);
  const record = {
    status: "consumed",
    binding_id: bindingId,
    session_id: sessionId,
    canonical_user_id: userId,
    device_id: deviceId,
    verification_job_id: jobId,
    verification_attempt_id: attemptId,
    presentation_id: digest(presentationBytes),
    result_sha256: digest(resultBytes),
    result_object_key: resultKey,
    used_at: new Date().toISOString(),
  };
  const message = {
    binding_id: bindingId,
    session_id: sessionId,
    canonical_user_id: userId,
    device_id: deviceId,
    job_id: jobId,
    verification_input_key: inputKey,
    deployment_role: "test",
    profile: "complete",
    disclosure_mode: "full",
  };
  const alternateRecord = {
    status: "consumed",
    binding_id: alternateBindingId,
    session_id: alternateSessionId,
    canonical_user_id: userId,
    device_id: deviceId,
    verification_job_id: alternateJobId,
    verification_attempt_id: alternateAttemptId,
    presentation_id: digest(alternatePresentationBytes),
    result_sha256: digest(alternateResultBytes),
    result_object_key: alternateResultKey,
    used_at: new Date().toISOString(),
  };
  const alternateMessage = {
    ...message,
    binding_id: alternateBindingId,
    session_id: alternateSessionId,
    job_id: alternateJobId,
    verification_input_key: alternateInputKey,
  };
  const comparison = await runLocalArchiveStorageComparison({
    sourceBucket,
    identityBucket: memoryR2Bucket(),
    gzipBucket: memoryR2Bucket(),
    deflateRawBucket: memoryR2Bucket(),
    record,
    message,
    alternatePair: { record: alternateRecord, message: alternateMessage },
    runtimeBundleBytes: Buffer.from("synthetic local Worker bundle fingerprint"),
  });

  assert.equal(comparison.same_canonical_pair, true);
  assert.equal(comparison.archive_http_later_readback_verified, true);
  assert.equal(comparison.validly_decoded_replacement_rejected, true);
  assert.equal(comparison.other_session_presentation_rejected, true);
  assert.equal(comparison.other_session_result_rejected, true);
  assert.equal(comparison.mismatched_session_rejected, true);
  assert.equal(comparison.unacceptable_archive_encoding_rejected, true);
  assert.equal(comparison.identity.object_count, 2);
  assert.equal(comparison.gzip.object_count, 2);
  assert.equal(comparison.deflate_raw.object_count, 2);
  assert.equal(comparison.identity.r2_operations.put, 2);
  assert.equal(comparison.gzip.r2_operations.get, 6);
  assert.ok(comparison.gzip.total_bytes < comparison.identity.total_bytes);
  assert.ok(comparison.deflate_raw.total_bytes < comparison.gzip.total_bytes);
  for (const role of ["presentation", "result"]) {
    assert.ok(
      comparison.gzip.archive_http_transfer[role].gzip_response_body_bytes <
      comparison.gzip.archive_http_transfer[role].identity_response_body_bytes,
    );
    assert.ok(comparison.gzip.archive_http_transfer[role].gzip_reduction_percent > 0);
  }
  assert.equal(
    comparison.identity.restored.presentation.sha256,
    comparison.gzip.restored.presentation.sha256,
  );
  assert.equal(comparison.identity.restored.result.sha256, comparison.gzip.restored.result.sha256);
});
