import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createAuthorityCatalogReadback, createConsumedArchiveCatalog, archiveObjectSnapshot } from "../src/archive-catalog.mjs";
import { archiveCustomMetadata, createR2ArchiveReadbackBackend } from "../src/archive-readback.mjs";
import {
  ArchiveResultReferenceError,
  assertResultRangeReferenceCatalogBinding,
  encodeResultRangeReferenceStorage,
  restoreResultRangeReference,
} from "../src/archive-result-reference.mjs";
import { persistAndVerifyPresentationArchive } from "../src/result_archive.ts";
import {
  ArchiveStorageError,
  archiveStorageSha256,
  decodeArchiveStorage,
  encodeArchiveStorage,
} from "../src/archive-storage.mjs";

const sourceSha = createHash("sha1").update("archive-storage-test-source").digest("hex");
const bindingId = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopq";
const sessionId = "3b57379d-c91a-4f71-8df0-212539d735cb";
const jobId = "51350921-4906-4dcc-a821-80f3fdc450e1";
const attemptId = "7ef7aef9-1a2c-46c1-8c31-0fd2792bcc82";
const context = {
  source_sha: sourceSha,
  binding_id: bindingId,
  session_id: sessionId,
  job_id: jobId,
  verification_attempt_id: attemptId,
};
const sha256Base64Url = (bytes) => createHash("sha256").update(bytes).digest("base64url");

function fakeR2Bucket(objects) {
  return {
    async get(key) {
      const object = objects.get(key);
      if (!object) return null;
      return {
        version: object.version,
        size: object.bytes.byteLength,
        customMetadata: object.customMetadata,
        async arrayBuffer() {
          return object.bytes.slice().buffer;
        },
      };
    },
  };
}

async function archiveCatalogFixture(storageFormat) {
  const presentation = new TextEncoder().encode(JSON.stringify({
    api_result: 1,
    api_data: { api_basic: { api_member_id: 731204 } },
    extra: "synthetic repeated field ".repeat(120),
  }));
  const result = new TextEncoder().encode(JSON.stringify({
    verified: true,
    result: { presentation_sha256: sha256Base64Url(presentation), attestation_session_id: sessionId },
    consume_receipt: { type: "attestation-binding-consumed", session_id: sessionId },
  }));
  const presentationObject = await encodeArchiveStorage(presentation, storageFormat);
  const resultObject = await encodeArchiveStorage(result, storageFormat);
  const keys = {
    presentation: `tlsn-verification/${attemptId}/presentation.bin`,
    result: `tlsn-verification/${attemptId}/result.json`,
  };
  const objects = new Map([
    [keys.presentation, { version: `presentation-${storageFormat}`, bytes: presentationObject.bytes,
      customMetadata: { fusou_role: "presentation", fusou_source_sha: sourceSha, fusou_session_id: sessionId,
        fusou_job_id: jobId, fusou_verification_attempt_id: attemptId, fusou_binding_id: bindingId,
        ...presentationObject.metadata } }],
    [keys.result, { version: `result-${storageFormat}`, bytes: resultObject.bytes,
      customMetadata: { fusou_role: "result", fusou_source_sha: sourceSha, fusou_session_id: sessionId,
        fusou_job_id: jobId, fusou_verification_attempt_id: attemptId, fusou_binding_id: bindingId,
        ...resultObject.metadata } }],
  ]);
  const record = {
    status: "consumed",
    binding_id: bindingId,
    session_id: sessionId,
    canonical_user_id: "99c6fc75-e520-45de-af8e-0e571a5fd8ed",
    device_id: "2f7b02cc-7bdd-45a1-933b-777e4935a64a",
    verification_job_id: jobId,
    verification_attempt_id: attemptId,
    presentation_id: sha256Base64Url(presentation),
    result_sha256: sha256Base64Url(result),
    result_object_key: keys.result,
    used_at: new Date().toISOString(),
    archive_catalog_created_at: new Date().toISOString(),
  };
  const snapshots = [
    archiveObjectSnapshot({ version: objects.get(keys.presentation).version }, "presentation", context,
      keys.presentation, record.presentation_id, presentation.byteLength),
    archiveObjectSnapshot({ version: objects.get(keys.result).version }, "result", context,
      keys.result, record.result_sha256, result.byteLength),
  ];
  const catalog = await createConsumedArchiveCatalog(record, snapshots, result);
  return { presentation, result, record, catalog, keys, objects };
}

test("identity, gzip, raw-deflate, and Brotli archive objects read back as the catalog's canonical bytes", async () => {
  for (const format of ["identity", "gzip", "deflate-raw", "brotli"]) {
    const fixture = await archiveCatalogFixture(format);
    const bucket = fakeR2Bucket(fixture.objects);
    const authority = {
      async getConsumedArchiveCatalog(captureId, lookup) {
        assert.equal(captureId, bindingId);
        assert.equal(lookup.session_id, sessionId);
        return { record: fixture.record, archive_catalog: fixture.catalog };
      },
    };
    const backend = await createAuthorityCatalogReadback({
      authority,
      captureId: bindingId,
      sourceSha,
      lookup: {
        session_id: sessionId,
        canonical_user_id: fixture.record.canonical_user_id,
        device_id: fixture.record.device_id,
        verification_job_id: jobId,
      },
      bucket,
      backendId: "local-r2-test",
    });
    for (const role of ["presentation", "result"]) {
      const object = await backend.get({ role, object_key: fixture.keys[role] });
      assert.deepEqual(object.bytes, role === "presentation" ? fixture.presentation : fixture.result);
      assert.equal(object.sha256, role === "presentation" ? fixture.record.presentation_id : fixture.record.result_sha256);
    }
  }
});

test("raw-deflate saves physical bytes over gzip and restores the exact canonical object", async () => {
  const canonical = new TextEncoder().encode(JSON.stringify({
    api_result: 1,
    api_data: { api_basic: { api_member_id: 731204 } },
    repeated: "synthetic repeated payload ".repeat(1200),
  }));
  const gzip = await encodeArchiveStorage(canonical, "gzip");
  const deflateRaw = await encodeArchiveStorage(canonical, "deflate-raw");

  assert.equal(deflateRaw.metadata.fusou_storage_format, "deflate-raw-v1");
  assert.ok(deflateRaw.bytes.byteLength < gzip.bytes.byteLength);
  assert.deepEqual((await decodeArchiveStorage(deflateRaw.bytes, deflateRaw.metadata)).bytes, canonical);
});

test("Brotli archive storage round-trips and rejects corruption, truncation, and expansion overflow", async () => {
  const canonical = new TextEncoder().encode(JSON.stringify({
    api_result: 1,
    api_data: { api_basic: { api_member_id: 731204 } },
    objects: Array.from({ length: 1800 }, (_, index) => ({
      api_id: index % 17,
      api_value: `synthetic-value-${index % 31}`,
    })),
  }));
  const encoded = await encodeArchiveStorage(canonical, "brotli");

  assert.equal(encoded.metadata.fusou_storage_format, "brotli-v1");
  assert.deepEqual((await decodeArchiveStorage(encoded.bytes, encoded.metadata)).bytes, canonical);
  await assert.rejects(decodeArchiveStorage(encoded.bytes, encoded.metadata, canonical.byteLength - 1), ArchiveStorageError);

  const corrupted = encoded.bytes.slice();
  corrupted[corrupted.byteLength - 1] ^= 0x01;
  await assert.rejects(decodeArchiveStorage(corrupted, encoded.metadata), ArchiveStorageError);
  await assert.rejects(decodeArchiveStorage(encoded.bytes.slice(0, -4), {
    ...encoded.metadata,
    fusou_storage_byte_length: String(encoded.bytes.byteLength - 4),
    fusou_storage_sha256: await archiveStorageSha256(encoded.bytes.slice(0, -4)),
  }), ArchiveStorageError);
});

function resultReferenceFixture() {
  const signatureBytes = new Uint8Array(64).fill(0x31);
  const unsignedResult = {
    version: 2,
    profile_id: "require_info_complete_v2",
    attestation_session_id: sessionId,
    canonical_user_id: "99c6fc75-e520-45de-af8e-0e571a5fd8ed",
    device_id: "2f7b02cc-7bdd-45a1-933b-777e4935a64a",
    device_challenge: "a".repeat(43),
    binding_nonce: "synthetic-binding-nonce",
    binding_value: "synthetic-binding-value",
    presentation_sha256: "b".repeat(43),
    verified_member_id: 731204,
    revealed_request_ranges: [
      { start: "12", length: "3", bytes: Buffer.from("req").toString("base64url") },
      { start: "20", length: "2", bytes: Buffer.from("st").toString("base64url") },
    ],
    revealed_response_ranges: [
      { start: "101", length: "4", bytes: Buffer.from("resp").toString("base64url") },
    ],
  };
  const unsignedResultCanonicalJson = JSON.stringify(unsignedResult);
  const attachResultSignature = (unsignedJson, signature) => JSON.stringify({
    ...JSON.parse(unsignedJson),
    signature: Buffer.from(signature).toString("base64url"),
  });
  const signedResult = JSON.parse(attachResultSignature(unsignedResultCanonicalJson, signatureBytes));
  const envelope = {
    verified: true,
    result: signedResult,
    signer_key_id: "local-result-key-v1",
    signature_algorithm: "Ed25519",
    consume_receipt: { type: "attestation-binding-consumed", session_id: sessionId },
    device_replay_digest_hex: "c".repeat(64),
  };
  return {
    signatureBytes,
    unsignedResultCanonicalJson,
    attachResultSignature,
    resultBytes: new TextEncoder().encode(JSON.stringify(envelope)),
  };
}

test("gzip Result range references restore the exact Result and reject range-manifest tampering", async () => {
  const fixture = resultReferenceFixture();
  const presentation = new TextEncoder().encode("catalog-pinned synthetic Presentation");
  const presentationSha256 = sha256Base64Url(presentation);
  const encoded = await encodeResultRangeReferenceStorage(fixture.resultBytes, presentationSha256);
  const decoded = await decodeArchiveStorage(encoded.bytes, encoded.metadata);
  assert.equal(decoded.format, "result-reference");
  const resultSha256 = sha256Base64Url(fixture.resultBytes);
  assert.doesNotThrow(() => assertResultRangeReferenceCatalogBinding(decoded.bytes, {
    presentationSha256,
    resultSha256,
    resultByteLength: fixture.resultBytes.byteLength,
  }));
  assert.throws(() => assertResultRangeReferenceCatalogBinding(decoded.bytes, {
    presentationSha256: sha256Base64Url(new TextEncoder().encode("another Presentation")),
    resultSha256,
    resultByteLength: fixture.resultBytes.byteLength,
  }), ArchiveResultReferenceError);
  assert.throws(() => assertResultRangeReferenceCatalogBinding(decoded.bytes, {
    presentationSha256,
    resultSha256: sha256Base64Url(new TextEncoder().encode("another Result")),
    resultByteLength: fixture.resultBytes.byteLength,
  }), ArchiveResultReferenceError);
  assert.throws(() => assertResultRangeReferenceCatalogBinding(decoded.bytes, {
    presentationSha256,
    resultSha256,
    resultByteLength: fixture.resultBytes.byteLength + 1,
  }), ArchiveResultReferenceError);
  const restored = await restoreResultRangeReference({
    referenceBytes: decoded.bytes,
    presentationBytes: presentation,
    unsignedResultCanonicalJson: fixture.unsignedResultCanonicalJson,
    expectedPresentationSha256: presentationSha256,
    expectedResultSha256: resultSha256,
    expectedResultByteLength: fixture.resultBytes.byteLength,
    attachResultSignature: fixture.attachResultSignature,
  });
  assert.deepEqual(restored, fixture.resultBytes);

  const reference = JSON.parse(new TextDecoder().decode(decoded.bytes));
  const mutations = [
    (value) => { value.range_manifest.revealed_response_ranges[0].start = "102"; },
    (value) => { value.range_manifest.revealed_response_ranges[0].length = "5"; },
    (value) => { value.range_manifest.revealed_request_ranges.reverse(); },
    (value) => { value.range_manifest.revealed_request_ranges.pop(); },
  ];
  for (const mutate of mutations) {
    const changed = structuredClone(reference);
    mutate(changed);
    await assert.rejects(restoreResultRangeReference({
      referenceBytes: new TextEncoder().encode(JSON.stringify(changed)),
      presentationBytes: presentation,
      unsignedResultCanonicalJson: fixture.unsignedResultCanonicalJson,
      expectedPresentationSha256: presentationSha256,
      expectedResultSha256: resultSha256,
      expectedResultByteLength: fixture.resultBytes.byteLength,
      attachResultSignature: fixture.attachResultSignature,
    }), /range reference fields differ/);
  }
  await assert.rejects(restoreResultRangeReference({
    referenceBytes: decoded.bytes,
    presentationBytes: new TextEncoder().encode("another Presentation"),
    unsignedResultCanonicalJson: fixture.unsignedResultCanonicalJson,
    expectedPresentationSha256: presentationSha256,
    expectedResultSha256: resultSha256,
    expectedResultByteLength: fixture.resultBytes.byteLength,
    attachResultSignature: fixture.attachResultSignature,
  }), /catalog-pinned evidence/);
});

test("catalog readback restores a reference from the catalog-pinned Presentation without a DO Result payload", async () => {
  const referenceFixture = resultReferenceFixture();
  const presentation = new TextEncoder().encode("catalog-pinned synthetic Presentation");
  const presentationSha256 = sha256Base64Url(presentation);
  const presentationKey = `tlsn-verification/${attemptId}/presentation.bin`;
  const resultKey = `tlsn-verification/${attemptId}/result.json`;
  const encodedPresentation = await encodeArchiveStorage(presentation, "gzip");
  const encodedResult = await encodeResultRangeReferenceStorage(referenceFixture.resultBytes, presentationSha256);
  const objects = new Map([
    [presentationKey, {
      version: "presentation-reference-generation",
      bytes: encodedPresentation.bytes,
      customMetadata: {
        ...archiveCustomMetadata("presentation", context),
        ...encodedPresentation.metadata,
      },
    }],
    [resultKey, {
      version: "result-reference-generation",
      bytes: encodedResult.bytes,
      customMetadata: {
        ...archiveCustomMetadata("result", context),
        ...encodedResult.metadata,
      },
    }],
  ]);
  const record = {
    status: "consumed",
    binding_id: bindingId,
    session_id: sessionId,
    canonical_user_id: "99c6fc75-e520-45de-af8e-0e571a5fd8ed",
    device_id: "2f7b02cc-7bdd-45a1-933b-777e4935a64a",
    verification_job_id: jobId,
    verification_attempt_id: attemptId,
    verification_profile: "complete",
    presentation_id: presentationSha256,
    result_sha256: sha256Base64Url(referenceFixture.resultBytes),
    result_object_key: resultKey,
    used_at: new Date().toISOString(),
    archive_catalog_created_at: new Date().toISOString(),
  };
  const snapshots = [
    archiveObjectSnapshot({ version: objects.get(presentationKey).version }, "presentation", context,
      presentationKey, record.presentation_id, presentation.byteLength),
    archiveObjectSnapshot({ version: objects.get(resultKey).version }, "result", context,
      resultKey, record.result_sha256, referenceFixture.resultBytes.byteLength),
  ];
  const catalog = await createConsumedArchiveCatalog(record, snapshots, referenceFixture.resultBytes);
  let resultR2Gets = 0;
  const bucket = {
    async get(key) {
      const object = objects.get(key);
      if (key === resultKey) resultR2Gets += 1;
      if (!object) return null;
      return {
        version: object.version,
        size: object.bytes.byteLength,
        customMetadata: object.customMetadata,
        async arrayBuffer() {
          return object.bytes.slice().buffer;
        },
      };
    },
  };
  const authority = {
    async getConsumedArchiveCatalog(captureId, lookup) {
      assert.equal(captureId, bindingId);
      assert.equal(lookup.verification_job_id, jobId);
      const response = { record, archive_catalog: catalog };
      assert.equal(Object.hasOwn(response, "bytes"), false);
      return response;
    },
  };
  const backend = await createAuthorityCatalogReadback({
    authority,
    captureId: bindingId,
    sourceSha,
    lookup: {
      session_id: sessionId,
      canonical_user_id: record.canonical_user_id,
      device_id: record.device_id,
      verification_job_id: jobId,
    },
    bucket,
    backendId: "local-r2-test",
    restoreResultReference: (input) => restoreResultRangeReference({
      referenceBytes: input.referenceBytes,
      presentationBytes: input.presentationBytes,
      unsignedResultCanonicalJson: referenceFixture.unsignedResultCanonicalJson,
      expectedPresentationSha256: input.presentationSha256,
      expectedResultSha256: input.resultSha256,
      expectedResultByteLength: input.resultByteLength,
      attachResultSignature: referenceFixture.attachResultSignature,
    }),
  });
  const restored = await backend.get({ role: "result", object_key: resultKey });
  assert.deepEqual(restored.bytes, referenceFixture.resultBytes);
  assert.equal(restored.storage_format, "result-reference");
  assert.equal(restored.sha256, record.result_sha256);
  assert.equal(resultR2Gets, 1);
});

test("legacy unmarked identity archives remain readable", async () => {
  const bytes = new TextEncoder().encode("legacy raw R2 bytes");
  const decoded = await decodeArchiveStorage(bytes, { fusou_role: "presentation" });
  assert.equal(decoded.format, "identity");
  assert.deepEqual(decoded.bytes, bytes);
});

test("gzip and raw-deflate corruption, truncation, unknown formats, and expansion overflow are rejected", async () => {
  const canonical = new TextEncoder().encode("x".repeat(2048));
  for (const format of ["gzip", "deflate-raw"]) {
    const encoded = await encodeArchiveStorage(canonical, format);
    const corrupted = encoded.bytes.slice();
    corrupted[corrupted.length - 1] ^= 0x01;
    await assert.rejects(decodeArchiveStorage(corrupted, encoded.metadata), ArchiveStorageError);
    await assert.rejects(decodeArchiveStorage(encoded.bytes.slice(0, -4), encoded.metadata), ArchiveStorageError);
    await assert.rejects(decodeArchiveStorage(encoded.bytes, {
      ...encoded.metadata,
      fusou_storage_format: "br-v1",
    }), ArchiveStorageError);
    await assert.rejects(decodeArchiveStorage(encoded.bytes, {
      fusou_storage_format: `${format}-v1`,
      fusou_storage_byte_length: encoded.metadata.fusou_storage_byte_length,
    }), ArchiveStorageError);
    await assert.rejects(decodeArchiveStorage(encoded.bytes, encoded.metadata, 128), ArchiveStorageError);
  }
});

test("validly decoded replacement bytes do not satisfy the canonical catalog digest", async () => {
  const original = new TextEncoder().encode("canonical Presentation bytes");
  const replacement = new TextEncoder().encode("substitute Presentation bytes");
  const encodedReplacement = await encodeArchiveStorage(replacement, "gzip");
  const decoded = await decodeArchiveStorage(encodedReplacement.bytes, encodedReplacement.metadata);
  assert.deepEqual(decoded.bytes, replacement);
  assert.notEqual(await sha256Base64Url(decoded.bytes), await sha256Base64Url(original));
});

test("archive verification does not delete a different R2 generation", async () => {
  const canonical = new TextEncoder().encode("canonical archive generation");
  let deleteCalls = 0;
  const bucket = {
    async put() {
      return { version: "generation-written" };
    },
    async get() {
      return {
        version: "generation-replaced",
        size: canonical.byteLength,
        customMetadata: {},
        async arrayBuffer() {
          return canonical.slice().buffer;
        },
      };
    },
    async delete() {
      deleteCalls += 1;
    },
  };
  await assert.rejects(
    persistAndVerifyPresentationArchive(
      bucket,
      `tlsn-verification/${attemptId}/presentation.bin`,
      canonical,
      sha256Base64Url(canonical),
      context,
    ),
    /different generation/,
  );
  assert.equal(deleteCalls, 0);
});
