import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { gunzipSync } from "node:zlib";
import { persistAndVerifyPresentationArchive, persistAndVerifyResultArchive } from "../../FUSOU-TLSN-VERIFICATION-WORKER/src/result_archive.ts";
import { archiveObjectSnapshot, createConsumedArchiveCatalog } from "../../FUSOU-TLSN-VERIFICATION-WORKER/src/archive-catalog.mjs";
import { handleArchiveHttp } from "../../FUSOU-TLSN-VERIFICATION-WORKER/src/archive-http.mjs";
import { decodeArchiveStorage } from "../../FUSOU-TLSN-VERIFICATION-WORKER/src/archive-storage.mjs";
import {
  ARCHIVE_HTTP_PATH,
  archivePolicyBytes,
  verifyArchiveHttpResponse,
} from "../../FUSOU-TLSN-VERIFICATION-WORKER/src/archive-http-contract.mjs";
import { encodeArchiveStorage } from "../../FUSOU-TLSN-VERIFICATION-WORKER/src/archive-storage.mjs";

const sha256Base64Url = (bytes) => createHash("sha256").update(bytes).digest("base64url");
const sha1Hex = (bytes) => createHash("sha1").update(bytes).digest("hex");
const comparisonEndpoint = `https://archive.example.invalid${ARCHIVE_HTTP_PATH}`;
const workflowSha = sha1Hex(Buffer.from("FUSOU local archive-storage comparison workflow"));
const runId = 987654321;
const runAttempt = 1;
const MAX_OBJECT_BYTES = 8 * 1024 * 1024;

function assertConsumedRecord(record, message) {
  if (
    record?.status !== "consumed" ||
    record.session_id !== message.session_id ||
    record.canonical_user_id !== message.canonical_user_id ||
    record.device_id !== message.device_id ||
    record.verification_job_id !== message.job_id ||
    record.binding_id !== message.binding_id ||
    typeof record.verification_attempt_id !== "string" ||
    typeof record.result_object_key !== "string" ||
    typeof record.presentation_id !== "string" ||
    typeof record.result_sha256 !== "string" ||
    !Number.isFinite(Date.parse(record.used_at))
  ) {
    throw new Error("local archive comparison requires the exact consumed Queue record");
  }
}

function buildPolicy({ sourceSha, record, nowMs }) {
  const grant = {
    workflow_sha: workflowSha,
    source_sha: sourceSha,
    run_id: runId,
    run_attempt: runAttempt,
    capture_id: record.binding_id,
    binding_id: record.binding_id,
    verification_attempt_id: record.verification_attempt_id,
    lookup: {
      session_id: record.session_id,
      canonical_user_id: record.canonical_user_id,
      device_id: record.device_id,
      verification_job_id: record.verification_job_id,
    },
    not_before_ms: nowMs - 60_000,
    expires_at_ms: nowMs + 60_000,
    capture_not_before_ms: nowMs - 60_000,
    capture_max_age_ms: 120_000,
  };
  const policy = {
    schema_version: 1,
    scope: "fusou-github-oidc-archive-read-v1",
    repository: "tsukasa-u/FUSOU",
    repository_id: "1",
    repository_owner_id: "1",
    workflow_ref: "tsukasa-u/FUSOU/.github/workflows/tlsn-release-eligibility.yml@refs/heads/main",
    event_name: "workflow_run",
    ref: "refs/heads/main",
    endpoint: comparisonEndpoint,
    audience: comparisonEndpoint,
    clock_skew_seconds: 30,
    max_token_age_seconds: 600,
    max_object_bytes: MAX_OBJECT_BYTES,
    grants: [grant],
  };
  const request = {
    source_sha: sourceSha,
    workflow_sha: workflowSha,
    run_id: runId,
    run_attempt: runAttempt,
    capture_id: record.binding_id,
    session_id: record.session_id,
    job_id: record.verification_job_id,
    verification_attempt_id: record.verification_attempt_id,
    binding_id: record.binding_id,
  };
  return { policy, grant, request };
}

async function getCanonicalBytes(bucket, key, expectedSha256, label) {
  const object = await bucket.get(key);
  if (!object) throw new Error(`local source R2 ${label} is missing`);
  const storedBytes = new Uint8Array(await object.arrayBuffer());
  const { bytes } = await decodeArchiveStorage(storedBytes, object.customMetadata);
  if (await sha256Base64Url(bytes) !== expectedSha256) {
    throw new Error(`local source R2 ${label} digest differs from the consumed record`);
  }
  return bytes;
}

function measureBucketOperations(bucket) {
  const metrics = { put: 0, get: 0, head: 0, list: 0, bytes_read: 0 };
  const measuredBucket = new Proxy(bucket, {
    get(target, property) {
      const method = Reflect.get(target, property, target);
      if (!["put", "get", "head", "list"].includes(property) || typeof method !== "function") {
        return typeof method === "function" ? method.bind(target) : method;
      }
      return async (...args) => {
        metrics[property] += 1;
        const result = await method.apply(target, args);
        if (property !== "get" || !result) return result;
        return new Proxy(result, {
          get(object, key) {
            if (key === "arrayBuffer") {
              return async (...bufferArgs) => {
                const bytes = await object.arrayBuffer(...bufferArgs);
                metrics.bytes_read += bytes.byteLength;
                return bytes;
              };
            }
            const value = Reflect.get(object, key, object);
            return typeof value === "function" ? value.bind(object) : value;
          },
        });
      };
    },
  });
  return { bucket: measuredBucket, metrics };
}

async function archiveVariant({ format, bucket, record, context, keys, presentationBytes, resultBytes, policyContext, sourceSha }) {
  const bucketMeasurement = measureBucketOperations(bucket);
  bucket = bucketMeasurement.bucket;
  const phaseTimings = [];
  const onTiming = (phase, durationMs) => phaseTimings.push({ phase, duration_ms: durationMs });
  const startedAt = performance.now();
  const archiveHttpTransfer = {};
  const presentationSnapshot = await persistAndVerifyPresentationArchive(
    bucket,
    keys.presentation,
    presentationBytes,
    record.presentation_id,
    context,
    { format, onTiming },
  );
  const resultSnapshot = await persistAndVerifyResultArchive(
    bucket,
    keys.result,
    resultBytes,
    record.result_sha256,
    context,
    { format, onTiming },
  );
  if (!presentationSnapshot || !resultSnapshot) {
    throw new Error("local archive comparison failed to produce canonical snapshots");
  }
  const saveAndVerifyMs = performance.now() - startedAt;
  const objectRows = [];
  for (const [role, key] of Object.entries(keys)) {
    const head = await bucket.head(key);
    if (!head || !Number.isSafeInteger(head.size) || head.size <= 0) {
      throw new Error(`local R2 ${role} physical object size is unavailable`);
    }
    objectRows.push({ role, key, size_bytes: head.size, version_id: head.version });
  }
  const listed = await bucket.list({ prefix: `tlsn-verification/${record.verification_attempt_id}/`, limit: 10 });
  if (listed.objects.length !== 2 || objectRows.length !== 2) {
    throw new Error("local archive comparison bucket must contain exactly the Presentation and Result objects");
  }

  const archiveRecord = {
    ...record,
    archive_catalog_created_at: new Date(policyContext.nowMs).toISOString(),
  };
  const catalog = await createConsumedArchiveCatalog(
    archiveRecord,
    [presentationSnapshot, resultSnapshot],
    resultBytes,
  );
  const authority = {
    async getConsumedArchiveCatalog(captureId, lookup) {
      if (
        captureId !== archiveRecord.binding_id ||
        lookup.session_id !== archiveRecord.session_id ||
        lookup.canonical_user_id !== archiveRecord.canonical_user_id ||
        lookup.device_id !== archiveRecord.device_id ||
        lookup.verification_job_id !== archiveRecord.verification_job_id
      ) {
        return null;
      }
      return { record: archiveRecord, archive_catalog: catalog };
    },
  };
  const policyRaw = new TextDecoder().decode(archivePolicyBytes(policyContext.policy));
  const policySha256 = sha256Base64Url(Buffer.from(policyRaw));
  const claims = {
    workflow_sha: policyContext.workflowSha,
    run_id: String(policyContext.runId),
    run_attempt: String(policyContext.runAttempt),
  };
  const restored = {};
  const readbackTimings = {};
  const gzipReadbackTimings = {};
  for (const role of ["presentation", "result"]) {
    const request = { ...policyContext.request, role };
    const responses = {};
    for (const encoding of ["identity", "gzip"]) {
      const r2ReadsBefore = {
        get: bucketMeasurement.metrics.get,
        bytes_read: bucketMeasurement.metrics.bytes_read,
      };
      const started = performance.now();
      const response = await handleArchiveHttp(
        new Request(comparisonEndpoint, {
          method: "POST",
          headers: {
            authorization: "Bearer local-archive-test-token",
            "content-type": "application/json",
            ...(encoding === "gzip" ? { "accept-encoding": "gzip" } : {}),
          },
          body: JSON.stringify(request),
        }),
        { policyRaw, policySha256, authority, bucket },
        {
          now: () => policyContext.nowMs,
          verifyToken: async (token) => {
            if (token !== "local-archive-test-token") throw new Error("local archive test token is invalid");
            return claims;
          },
        },
      );
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(`local Archive HTTP readback failed for ${role}/${encoding}: ${body?.error ?? response.status}`);
      }
      if (
        response.headers.get("cache-control") !== "no-store" ||
        !response.headers.get("vary")?.toLowerCase().includes("accept-encoding") ||
        (encoding === "gzip" && response.headers.get("content-encoding") !== "gzip") ||
        (encoding === "identity" && response.headers.has("content-encoding"))
      ) {
        throw new Error(`local Archive HTTP ${role}/${encoding} response headers violate the negotiated encoding contract`);
      }
      const wireBytes = new Uint8Array(await response.arrayBuffer());
      const rawResponse = encoding === "gzip"
        ? new Uint8Array(gunzipSync(wireBytes, { maxOutputLength: 16 * 1024 * 1024 }))
        : wireBytes;
      const decoded = await verifyArchiveHttpResponse(rawResponse, {
        spec: { policy: policyContext.policy, policy_sha256: policySha256 },
        policy: policyContext.policy,
        request,
        nowMs: policyContext.nowMs,
        expected: {
          max_age_ms: 60_000,
          objects: {
            [role]: {
              ...catalog.objects[role],
              capture_id: archiveRecord.binding_id,
              backend_id: comparisonEndpoint,
            },
          },
        },
      });
    const expectedBytes = role === "presentation" ? presentationBytes : resultBytes;
    if (
      decoded.bytes.byteLength !== expectedBytes.byteLength ||
      !Buffer.from(decoded.bytes).equals(Buffer.from(expectedBytes)) ||
      await sha256Base64Url(decoded.bytes) !== (role === "presentation" ? record.presentation_id : record.result_sha256)
    ) {
      throw new Error(`local Archive HTTP ${role} bytes do not match the fixed canonical object`);
    }
      responses[encoding] = {
        canonical_response_bytes: rawResponse,
        canonical_object_bytes: decoded.bytes,
        wire_bytes: wireBytes.byteLength,
        duration_ms: performance.now() - started,
        sha256: decoded.sha256,
        r2_get_requests: bucketMeasurement.metrics.get - r2ReadsBefore.get,
        r2_bytes_read: bucketMeasurement.metrics.bytes_read - r2ReadsBefore.bytes_read,
      };
    }
    if (!Buffer.from(responses.identity.canonical_response_bytes)
      .equals(Buffer.from(responses.gzip.canonical_response_bytes))) {
      throw new Error(`local Archive HTTP ${role} gzip response does not restore the identity response bytes`);
    }
    restored[role] = {
      byte_length: responses.gzip.canonical_object_bytes.byteLength,
      sha256: responses.gzip.sha256,
    };
    readbackTimings[role] = responses.identity.duration_ms;
    gzipReadbackTimings[role] = responses.gzip.duration_ms;
    archiveHttpTransfer[role] = {
      canonical_response_bytes: responses.identity.canonical_response_bytes.byteLength,
      identity_response_body_bytes: responses.identity.wire_bytes,
      gzip_response_body_bytes: responses.gzip.wire_bytes,
      identity_r2_get_requests: responses.identity.r2_get_requests,
      identity_r2_bytes_read: responses.identity.r2_bytes_read,
      gzip_r2_get_requests: responses.gzip.r2_get_requests,
      gzip_r2_bytes_read: responses.gzip.r2_bytes_read,
      gzip_reduction_percent: Number((
        (responses.identity.wire_bytes - responses.gzip.wire_bytes) /
        responses.identity.wire_bytes * 100
      ).toFixed(2)),
    };
  }

  const generationRequest = { ...policyContext.request, session_id: randomUUID(), role: "presentation" };
  const mismatchedSessionResponse = await handleArchiveHttp(
    new Request(comparisonEndpoint, {
      method: "POST",
      headers: { authorization: "Bearer local-archive-test-token", "content-type": "application/json" },
      body: JSON.stringify(generationRequest),
    }),
    { policyRaw, policySha256, authority, bucket },
    {
      now: () => policyContext.nowMs,
      verifyToken: async () => claims,
    },
  );
  const mismatchBody = await mismatchedSessionResponse.json().catch(() => null);
  if (mismatchedSessionResponse.status !== 403 || mismatchBody?.error !== "ARCHIVE_HTTP_GRANT_MISSING_OR_EXPIRED") {
    throw new Error("Archive HTTP accepted a readback request for a different Session");
  }
  const unacceptableEncodingResponse = await handleArchiveHttp(
    new Request(comparisonEndpoint, {
      method: "POST",
      headers: {
        authorization: "Bearer local-archive-test-token",
        "content-type": "application/json",
        "accept-encoding": "gzip;q=0, identity;q=0",
      },
      body: JSON.stringify({ ...policyContext.request, role: "presentation" }),
    }),
    { policyRaw, policySha256, authority, bucket },
    {
      now: () => policyContext.nowMs,
      verifyToken: async () => claims,
    },
  );
  const unacceptableEncodingBody = await unacceptableEncodingResponse.json().catch(() => null);
  if (
    unacceptableEncodingResponse.status !== 406 ||
    unacceptableEncodingBody?.error !== "ARCHIVE_HTTP_ACCEPT_ENCODING_NOT_SUPPORTED"
  ) {
    throw new Error("Archive HTTP ignored a request that rejects both supported response encodings");
  }

  const totalBytes = objectRows.reduce((total, object) => total + object.size_bytes, 0);
  return {
    format,
    objects: objectRows.map(({ role, size_bytes, version_id }) => ({ role, size_bytes, version_id })),
    object_count: listed.objects.length,
    total_bytes: totalBytes,
    save_and_immediate_readback_ms: saveAndVerifyMs,
    phase_timings: phaseTimings,
    archive_http_readback_ms: readbackTimings,
    r2_operations: bucketMeasurement.metrics,
    restored,
    mismatched_session_rejected: true,
    source_sha: sourceSha,
    archive_http_transfer: archiveHttpTransfer,
    archive_http_readback_ms: readbackTimings,
    archive_http_gzip_readback_ms: gzipReadbackTimings,
  };
}

export async function runLocalArchiveStorageComparison({
  sourceBucket,
  identityBucket,
  gzipBucket,
  deflateRawBucket,
  canonicalResultBytes,
  record,
  message,
  alternatePair = null,
  runtimeBundleBytes,
}) {
  assertConsumedRecord(record, message);
  if (alternatePair) {
    assertConsumedRecord(alternatePair.record, alternatePair.message);
    if (
      alternatePair.record.session_id === record.session_id ||
      alternatePair.record.verification_attempt_id === record.verification_attempt_id
    ) {
      throw new Error("cross-Session archive comparison requires a distinct consumed verification");
    }
  }
  if (!(runtimeBundleBytes instanceof Uint8Array) || runtimeBundleBytes.byteLength === 0) {
    throw new Error("local Worker bundle fingerprint is unavailable");
  }
  const sourceSha = sha1Hex(runtimeBundleBytes);
  const presentationBytes = await getCanonicalBytes(
    sourceBucket,
    message.verification_input_key,
    record.presentation_id,
    "Presentation",
  );
  const resultBytes = canonicalResultBytes instanceof Uint8Array
    ? canonicalResultBytes
    : await getCanonicalBytes(
      sourceBucket,
      record.result_object_key,
      record.result_sha256,
      "Result",
    );
  if (sha256Base64Url(resultBytes) !== record.result_sha256) {
    throw new Error("fixed canonical Result bytes differ from the consumed record");
  }
  const alternatePresentationBytes = alternatePair
    ? await getCanonicalBytes(
      sourceBucket,
      alternatePair.message.verification_input_key,
      alternatePair.record.presentation_id,
      "alternate Session Presentation",
    )
    : null;
  const alternateResultBytes = alternatePair
    ? await getCanonicalBytes(
      sourceBucket,
      alternatePair.record.result_object_key,
      alternatePair.record.result_sha256,
      "alternate Session Result",
    )
    : null;
  if (
    alternatePair &&
    (alternatePair.record.presentation_id === record.presentation_id ||
      alternatePair.record.result_sha256 === record.result_sha256)
  ) {
    throw new Error("cross-Session archive comparison requires distinct canonical evidence bytes");
  }
  const attemptId = record.verification_attempt_id;
  const context = {
    source_sha: sourceSha,
    session_id: record.session_id,
    job_id: record.verification_job_id,
    verification_attempt_id: attemptId,
    binding_id: record.binding_id,
  };
  const keys = {
    presentation: `tlsn-verification/${attemptId}/presentation.bin`,
    result: `tlsn-verification/${attemptId}/result.json`,
  };
  const nowMs = Date.now();
  const { policy, request } = buildPolicy({ sourceSha, record, nowMs });
  const policyContext = {
    policy,
    request,
    nowMs,
    workflowSha,
    runId,
    runAttempt,
  };
  const identity = await archiveVariant({
    format: "identity",
    bucket: identityBucket,
    record,
    context,
    keys,
    presentationBytes,
    resultBytes,
    policyContext,
    sourceSha,
  });
  const gzip = await archiveVariant({
    format: "gzip",
    bucket: gzipBucket,
    record,
    context,
    keys,
    presentationBytes,
    resultBytes,
    policyContext,
    sourceSha,
  });
  const deflateRaw = await archiveVariant({
    format: "deflate-raw",
    bucket: deflateRawBucket,
    record,
    context,
    keys,
    presentationBytes,
    resultBytes,
    policyContext,
    sourceSha,
  });
  if (
    identity.restored.presentation.sha256 !== gzip.restored.presentation.sha256 ||
    identity.restored.result.sha256 !== gzip.restored.result.sha256 ||
    identity.restored.presentation.byte_length !== gzip.restored.presentation.byte_length ||
    identity.restored.result.byte_length !== gzip.restored.result.byte_length ||
    gzip.restored.presentation.sha256 !== deflateRaw.restored.presentation.sha256 ||
    gzip.restored.result.sha256 !== deflateRaw.restored.result.sha256 ||
    gzip.restored.presentation.byte_length !== deflateRaw.restored.presentation.byte_length ||
    gzip.restored.result.byte_length !== deflateRaw.restored.result.byte_length
  ) {
    throw new Error("identity, gzip, and raw-deflate R2 archives restored different canonical evidence");
  }
  if (deflateRaw.total_bytes >= gzip.total_bytes) {
    throw new Error("raw-deflate R2 storage did not reduce the same canonical pair below gzip");
  }

  if (!(await gzipBucket.head(keys.presentation))) {
    throw new Error("compressed Presentation object disappeared before negative test");
  }
  const policyRaw = new TextDecoder().decode(archivePolicyBytes(policy));
  const policySha256 = sha256Base64Url(Buffer.from(policyRaw));
  const archiveAuthority = {
    async getConsumedArchiveCatalog(captureId, lookup) {
      const archiveRecord = { ...record, archive_catalog_created_at: new Date(nowMs).toISOString() };
      if (
        captureId !== archiveRecord.binding_id ||
        lookup.session_id !== archiveRecord.session_id ||
        lookup.canonical_user_id !== archiveRecord.canonical_user_id ||
        lookup.device_id !== archiveRecord.device_id ||
        lookup.verification_job_id !== archiveRecord.verification_job_id
      ) {
        return null;
      }
      const snapshots = [
        archiveObjectSnapshot({ version: (await gzipBucket.head(keys.presentation)).version },
          "presentation", context, keys.presentation, record.presentation_id, presentationBytes.byteLength),
        archiveObjectSnapshot({ version: (await gzipBucket.head(keys.result)).version },
          "result", context, keys.result, record.result_sha256, resultBytes.byteLength),
      ];
      return {
        record: archiveRecord,
        archive_catalog: await createConsumedArchiveCatalog(archiveRecord, snapshots, resultBytes),
      };
    },
  };
  async function rejectReplacement(role, replacementBytes) {
    const key = keys[role];
    const encoded = await encodeArchiveStorage(replacementBytes, "gzip");
    const replacementBucket = {
      async get(requestedKey) {
        const object = await gzipBucket.get(requestedKey);
        if (!object || requestedKey !== key) return object;
        return {
          version: object.version,
          size: encoded.bytes.byteLength,
          customMetadata: { ...(object.customMetadata ?? {}), ...encoded.metadata },
          async arrayBuffer() {
            return encoded.bytes.slice().buffer;
          },
        };
      },
    };
    const response = await handleArchiveHttp(
      new Request(comparisonEndpoint, {
        method: "POST",
        headers: { authorization: "Bearer local-archive-test-token", "content-type": "application/json" },
        body: JSON.stringify({ ...request, role }),
      }),
      { policyRaw, policySha256, authority: archiveAuthority, bucket: replacementBucket },
      {
        now: () => nowMs,
        verifyToken: async () => ({ workflow_sha: workflowSha, run_id: String(runId), run_attempt: String(runAttempt) }),
      },
    );
    const body = await response.json().catch(() => null);
    return response.status === 502 && body?.error === "ARCHIVE_HTTP_READBACK_MISMATCH";
  }

  const validlyDecodedReplacementRejected = await rejectReplacement(
    "presentation",
    new Uint8Array(presentationBytes.byteLength).fill(0x58),
  );
  if (!validlyDecodedReplacementRejected) {
    throw new Error("Archive HTTP accepted validly decoded but noncanonical replacement bytes");
  }
  const otherSessionPresentationRejected = alternatePresentationBytes
    ? await rejectReplacement("presentation", alternatePresentationBytes)
    : null;
  const otherSessionResultRejected = alternateResultBytes
    ? await rejectReplacement("result", alternateResultBytes)
    : null;
  if (alternatePair && (!otherSessionPresentationRejected || !otherSessionResultRejected)) {
    throw new Error("Archive HTTP accepted canonical evidence from a different Session");
  }

  const identityTotal = identity.total_bytes;
  const gzipTotal = gzip.total_bytes;
  const deflateRawSavedBytes = gzip.total_bytes - deflateRaw.total_bytes;
  return {
    presentation: {
      canonical_bytes: presentationBytes.byteLength,
      sha256: record.presentation_id,
      member_id_logged: false,
    },
    result: {
      canonical_bytes: resultBytes.byteLength,
      sha256: record.result_sha256,
      signature_and_receipt_checked_by_client: true,
    },
    identity,
    gzip,
    deflate_raw: deflateRaw,
    deflate_raw_saved_bytes_vs_gzip: deflateRawSavedBytes,
    deflate_raw_reduction_percent_vs_gzip: Number((deflateRawSavedBytes / gzip.total_bytes * 100).toFixed(2)),
    total_saved_bytes: identityTotal - gzipTotal,
    reduction_percent: Number(((identityTotal - gzipTotal) / identityTotal * 100).toFixed(2)),
    same_canonical_pair: true,
    archive_http_later_readback_verified: true,
    validly_decoded_replacement_rejected: true,
    other_session_presentation_rejected: otherSessionPresentationRejected,
    other_session_result_rejected: otherSessionResultRejected,
    mismatched_session_rejected: identity.mismatched_session_rejected && gzip.mismatched_session_rejected,
    unacceptable_archive_encoding_rejected: true,
  };
}
