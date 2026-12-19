import assert from "node:assert/strict";
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign,
  timingSafeEqual,
  verify,
} from "node:crypto";
import { appendFileSync, writeFileSync } from "node:fs";
import { chmod, mkdir, readFile, readdir, unlink, writeFile } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import { execFile, spawn, spawnSync } from "node:child_process";
import { dirname, join, relative, resolve, sep } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { tlsnDeviceProofSigningBytes } from "../../FUSOU-TLSN-VERIFICATION-WORKER/src/device-proof-framing.ts";
import {
  assertSignedResultRegistryEnvelope,
  createSignedResultRegistryEnvelope,
} from "../../FUSOU-TLSN-VERIFICATION-WORKER/scripts/result-registry-envelope.mjs";
import { readAndValidateTestplayBuiltConfig } from "../../FUSOU-WEB/scripts/tlsn-testplay-build-profile.mjs";
import {
  assertAlpha15NotaryVerifyingKey,
  canonicalJson,
  PROFILE_CONTRACT_SPEC,
  productionSecurityRegistrySetPayload,
  sha256Base64Url,
} from "../../FUSOU-TLSN-VERIFICATION-WORKER/src/origin-trust-contract.mjs";
import {
  attestationConsumeReceiptSigningBytes,
  attestationSessionContextGrantSigningBytes,
} from "../../FUSOU-TLSN-VERIFICATION-WORKER/src/attestation_receipts.ts";
import {
  attach_verifier_result_signature,
  derive_verifier_result_signing_bytes,
  initSync as initVerifierWasm,
} from "../../FUSOU-TLSN-VERIFICATION-WORKER/src/wasm/fusou_tlsn_verifier.js";
import {
  ARCHIVE_HTTP_PATH,
  ARCHIVE_WORKFLOW_REF,
  GITHUB_OIDC_ISSUER,
  archivePolicyBytes,
  archiveReadRequest,
  verifyArchiveHttpResponse,
  verifyArchiveHttpResultRangeReferenceResponse,
} from "../../FUSOU-TLSN-VERIFICATION-WORKER/src/archive-http-contract.mjs";
import { handleArchiveHttp } from "../../FUSOU-TLSN-VERIFICATION-WORKER/src/archive-http.mjs";
import {
  createArchiveOidcVerifier,
  GITHUB_OIDC_JWKS,
} from "../../FUSOU-TLSN-VERIFICATION-WORKER/src/archive-oidc.mjs";
import {
  assertConsumedArchiveCatalog,
  assertConsumedArchiveCatalogMetadata,
} from "../../FUSOU-TLSN-VERIFICATION-WORKER/src/archive-catalog.mjs";
import {
  decodeArchiveStorage,
  encodeArchiveStorage,
} from "../../FUSOU-TLSN-VERIFICATION-WORKER/src/archive-storage.mjs";
import {
  encodeResultRangeReferenceStorage,
  restoreResultRangeReference as restoreArchivedResultRangeReference,
} from "../../FUSOU-TLSN-VERIFICATION-WORKER/src/archive-result-reference.mjs";
import { resolvePinnedProductionTargets } from "../../FUSOU-TLSN-VERIFICATION-WORKER/src/production-result-contract.mjs";
import { serializeTargetApprovalRecord } from "../../FUSOU-TLSN-VERIFICATION-WORKER/scripts/target-approval-contract.mjs";
import { profilesForServerIdentity } from "../../FUSOU-TLSN-VERIFICATION-WORKER/scripts/profile-canonical-contract.mjs";
import { verificationQueueMessageSchema } from "../../FUSOU-TLSN-VERIFICATION-WORKER/src/verification_jobs.ts";
import { runLocalArchiveStorageComparison } from "./local-archive-storage-comparison.mjs";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const coordinatorRoot = resolve(scriptDirectory, "..");
const repositoryRoot = resolve(coordinatorRoot, "../..");
const workerRoot = resolve(coordinatorRoot, "../FUSOU-TLSN-VERIFICATION-WORKER");
const proxyRoot = resolve(coordinatorRoot, "../FUSOU-PROXY/proxy-https");
const workerName = "fusou-tlsn-local-production-queue";
const queueName = "fusou-tlsn-local-production-queue";
const dispatcherName = "fusou-tlsn-local-production-queue-dispatch";
const serverIdentity = "capture.fusou.internal";
const notaryId = "fusou-production-notary";
const notaryKeyId = "alpha15-k256-v1";
const archiveEndpoint = `https://archive.fusou.test${ARCHIVE_HTTP_PATH}`;
const archiveObjectLimit = 8 * 1024 * 1024;

function runDirectory() {
  const value = process.env.FUSOU_LOCAL_TEST_RUN_DIR;
  if (!value) throw new Error("FUSOU_LOCAL_TEST_RUN_DIR is required");
  return resolve(value);
}

function presentationFilePath(run) {
  const configured = process.env.FUSOU_LOCAL_PRESENTATION_FILE;
  const path = configured
    ? resolve(run, configured)
    : join(run, "production-local-ca-presentation.bin");
  const relativePath = relative(run, path);
  if (
    !relativePath ||
    relativePath === ".." ||
    relativePath.startsWith(`..${sep}`)
  ) {
    throw new Error("FUSOU_LOCAL_PRESENTATION_FILE must identify a file inside the private run directory");
  }
  return path;
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("base64url");
}

function signArchiveOidcToken({ privateKey, keyId, policy, runId, runAttempt, workflowSha, overrides = {} }) {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const header = encode({ alg: "RS256", kid: keyId, typ: "JWT" });
  const payload = encode({
    iss: GITHUB_OIDC_ISSUER,
    aud: policy.audience,
    sub: `repo:${policy.repository}:workflow_run`,
    repository: policy.repository,
    repository_id: policy.repository_id,
    repository_owner: policy.repository.split("/")[0],
    repository_owner_id: policy.repository_owner_id,
    workflow_ref: policy.workflow_ref,
    workflow_sha: workflowSha,
    event_name: policy.event_name,
    ref: policy.ref,
    run_id: String(runId),
    run_attempt: String(runAttempt),
    iat: nowSeconds - 1,
    exp: nowSeconds + 300,
    ...overrides,
  });
  const signingInput = `${header}.${payload}`;
  return `${signingInput}.${sign("RSA-SHA256", Buffer.from(signingInput), privateKey).toString("base64url")}`;
}

const safeQueueObservationFields = {
  "local-production-queue-handler": ["attempts", "delivery", "event", "job_id"],
  "local-production-queue-wasm-call-failure": [
    "diagnostic_code",
    "event",
    "exception_kind",
    "job_id",
    "wasm_call",
  ],
  "local-production-queue-verification-failure": [
    "event",
    "failure_code",
    "job_id",
    "stage",
  ],
};

function hasExactFields(value, expectedFields) {
  return value !== null &&
    typeof value === "object" &&
    Object.keys(value).sort().join("\0") === expectedFields.join("\0");
}

function isSafeQueueObservationEvent(event) {
  const expectedFields = safeQueueObservationFields[event?.event];
  if (!expectedFields || !hasExactFields(event, expectedFields)) return false;
  if (event.event === "local-production-queue-handler") {
    return ["actual_queue", "controlled_dispatch"].includes(event.delivery) &&
      typeof event.job_id === "string" &&
      Number.isInteger(event.attempts) &&
      event.attempts >= 1;
  }
  if (event.event === "local-production-queue-wasm-call-failure") {
    return [
      "inspect_alpha15_server_identity",
      "result_generation_verification",
    ].includes(event.wasm_call) &&
      ["wasm_string", "javascript_error", "other_value"].includes(event.exception_kind) &&
      ["certificate_path_invalid", "server_name_invalid", "unknown"].includes(event.diagnostic_code) &&
      typeof event.job_id === "string";
  }
  return event.event === "local-production-queue-verification-failure" &&
    event.stage === "wasm_verification" &&
    event.failure_code === "verifier_failed" &&
    typeof event.job_id === "string";
}

function startQueueObservationLogCapture(run) {
  const logPath = join(run, "production-worker.log");
  writeFileSync(logPath, "", { mode: 0o600 });
  let pending = "";
  const originalStdoutWrite = process.stdout.write;
  const originalStderrWrite = process.stderr.write;

  const captureLine = (line) => {
    const start = line.indexOf('{"event":"local-production-queue-');
    if (start < 0) return;
    let event;
    try {
      event = JSON.parse(line.slice(start));
    } catch {
      return;
    }
    if (!isSafeQueueObservationEvent(event)) return;
    appendFileSync(logPath, `${JSON.stringify(event)}\n`, { mode: 0o600 });
  };

  const capture = (chunk) => {
    pending += typeof chunk === "string"
      ? chunk
      : Buffer.from(chunk).toString("utf8");
    let lineEnd;
    while ((lineEnd = pending.indexOf("\n")) >= 0) {
      captureLine(pending.slice(0, lineEnd).replace(/\r$/, ""));
      pending = pending.slice(lineEnd + 1);
    }
  };

  process.stdout.write = function (...args) {
    capture(args[0]);
    return Reflect.apply(originalStdoutWrite, this, args);
  };
  process.stderr.write = function (...args) {
    capture(args[0]);
    return Reflect.apply(originalStderrWrite, this, args);
  };

  return () => {
    if (pending) captureLine(pending);
    pending = "";
    process.stdout.write = originalStdoutWrite;
    process.stderr.write = originalStderrWrite;
  };
}

function classifyWasmException(error) {
  let exceptionKind = "other_value";
  let message;
  if (typeof error === "string") {
    exceptionKind = "wasm_string";
    message = error;
  } else if (error instanceof Error) {
    exceptionKind = "javascript_error";
    message = error.message;
  }
  let diagnosticCode = "unknown";
  if (typeof message === "string") {
    if (message.endsWith("failed to verify certificate path to provided trust anchors")) {
      diagnosticCode = "certificate_path_invalid";
    } else if (message.endsWith("failed to verify certificate is valid for provided server name")) {
      diagnosticCode = "server_name_invalid";
    }
  }
  return { exception_kind: exceptionKind, diagnostic_code: diagnosticCode };
}

function replaceSourceExactlyOnce(source, marker, replacement, description) {
  const first = source.indexOf(marker);
  if (first < 0 || source.indexOf(marker, first + marker.length) >= 0) {
    throw new Error(`Worker observation seam is not unique: ${description}`);
  }
  return source.slice(0, first) + replacement + source.slice(first + marker.length);
}

async function testWasmExceptionClassification() {
  const pathError =
    "alpha.15 Presentation verification failed: server certificate verification failed: server certificate verification failed: failed to verify certificate path to provided trust anchors";
  const nameError =
    "alpha.15 Presentation verification failed: server certificate verification failed: server certificate verification failed: failed to verify certificate is valid for provided server name";
  const cases = [
    [
      "wasm string with InvalidPath diagnostic",
      pathError,
      { exception_kind: "wasm_string", diagnostic_code: "certificate_path_invalid" },
    ],
    [
      "JavaScript Error with InvalidPath diagnostic",
      new Error(pathError),
      { exception_kind: "javascript_error", diagnostic_code: "certificate_path_invalid" },
    ],
    [
      "different certificate validation diagnostic",
      nameError,
      { exception_kind: "wasm_string", diagnostic_code: "server_name_invalid" },
    ],
    [
      "generic certificate wording",
      "certificate identity validation failed",
      { exception_kind: "wasm_string", diagnostic_code: "unknown" },
    ],
    [
      "unknown non-Error value",
      Object.create(null),
      { exception_kind: "other_value", diagnostic_code: "unknown" },
    ],
  ];
  for (const [label, input, expected] of cases) {
    assert.deepEqual(classifyWasmException(input), expected, label);
  }
  process.stdout.write(JSON.stringify({ wasm_exception_classification_cases: cases.length, passed: true }) + "\n");
}

function parseEnvFile(raw) {
  const entries = {};
  for (const line of raw.split(/\r?\n/)) {
    if (!line || line.startsWith("#")) continue;
    const equals = line.indexOf("=");
    if (equals <= 0) throw new Error("private environment file is malformed");
    entries[line.slice(0, equals)] = line.slice(equals + 1).replace(/^["']|["']$/g, "");
  }
  return entries;
}

function envText(entries) {
  return `${Object.entries(entries).map(([key, value]) => `${key}=${value}`).join("\n")}\n`;
}

async function writePrivateFile(path, contents) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, contents, { mode: 0o600 });
  await chmod(path, 0o600);
}

async function writeJsonPrivate(path, value) {
  await writePrivateFile(path, `${JSON.stringify(value)}\n`);
}

async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

function generateEd25519Key() {
  const pair = generateKeyPairSync("ed25519");
  return {
    privateKeyPkcs8: pair.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64url"),
    publicKeySpki: pair.publicKey.export({ format: "der", type: "spki" }).toString("base64url"),
  };
}

function authorityRegistry(scope, keyId, publicKeySpki, notBefore) {
  return JSON.stringify({
    schema_version: 1,
    scope,
    keys: [{
      key_id: keyId,
      public_key_spki: publicKeySpki,
      status: "ACTIVE",
      not_before: notBefore,
      not_after: null,
    }],
  });
}

function safeCommand(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} failed with ${result.status ?? result.signal ?? "unknown status"}`);
  }
  return result;
}

function cargoEnvironment(directory) {
  const env = {};
  for (const key of [
    "HOME",
    "PATH",
    "TMP",
    "TEMP",
    "TMPDIR",
    "RUSTUP_HOME",
    "CARGO_HOME",
    "DBUS_SESSION_BUS_ADDRESS",
    "XDG_RUNTIME_DIR",
    "FUSOU_TEST_ORIGIN_RESPONSE_INPUT",
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  env.CARGO_TARGET_DIR = join(directory, "proxy-cargo-target");
  return env;
}

async function configure() {
  const run = runDirectory();
  const configPath = join(run, "local-test-config.json");
  const config = await readJson(configPath);
  const supabaseUrl = new URL(config.supabase_url);
  const databaseUrl = new URL(config.database_url);
  if (
    !["127.0.0.1", "localhost"].includes(supabaseUrl.hostname) ||
    !["127.0.0.1", "localhost"].includes(databaseUrl.hostname) ||
    config.worker_url !== "http://127.0.0.1:8787" ||
    config.web_url !== "http://127.0.0.1:8788"
  ) {
    throw new Error("local Auth, WEB, Worker, and database endpoints must remain on loopback");
  }

  const credentialsDirectory = join(run, "tlsn-credentials");
  const originRoot = await readFile(join(credentialsDirectory, "origin-root.der"));
  const notaryKey = await readFile(join(run, "notary-key.bin"));
  if (originRoot.length === 0 || notaryKey.length === 0) {
    throw new Error("the existing Rust fixture CA and Notary key must be prepared first");
  }
  const notaryPublicKey = notaryKey.toString("base64url");
  assertAlpha15NotaryVerifyingKey(notaryPublicKey, "local normal Notary public key");

  const targets = Array.from({ length: 20 }, (_, index) => ({
    server_index: index + 1,
    server_identity: index === 0
      ? serverIdentity
      : `queue-origin-${String(index + 1).padStart(2, "0")}.fusou.internal`,
    port: 443,
  }));
  const inventoryRaw = JSON.stringify({
    schema_version: 1,
    source: "packages/configs/configs.toml:[app.connect_kc_server.server_list]",
    targets,
  }, null, 2);
  const originInventorySha256 = sha256(Buffer.from(inventoryRaw));
  const approvalRaw = serializeTargetApprovalRecord({
    schema_version: 1,
    authority_model: "FUSOU_DEPLOYMENT_OPERATOR",
    environment: "production",
    status: "APPROVED",
    inventory_sha256: originInventorySha256,
    targets: [serverIdentity],
    approved_at: new Date().toISOString(),
  });
  const targetApprovalArtifactSha256 = sha256(Buffer.from(approvalRaw));
  const pinnedTargets = await resolvePinnedProductionTargets({
    inventoryRaw,
    approvalRaw,
    inventoryPin: originInventorySha256,
    approvalPin: targetApprovalArtifactSha256,
  });
  assert.deepEqual(pinnedTargets.targets, [serverIdentity]);

  const resultSigner = generateEd25519Key();
  const resultRegistryRoot = generateEd25519Key();
  const sessionAuthority = generateEd25519Key();
  const bindingAuthority = generateEd25519Key();
  const executionReceiptKey = generateEd25519Key();
  const notBefore = new Date(Date.now() - 60_000).toISOString();
  const resultSignerKeyId = "result-signing-v1";
  const resultRegistryRootKeyId = "result-registry-root-v1";
  const sessionAuthorityKeyId = "session-authority-v1";
  const bindingAuthorityKeyId = "binding-authority-v1";
  const resultRegistry = {
    schema_version: 1,
    scope: "tlsn-result-signing-key-registry",
    keys: [{
      key_id: resultSignerKeyId,
      public_key_spki: resultSigner.publicKeySpki,
      status: "ACTIVE",
      not_before: notBefore,
      not_after: null,
    }],
  };
  const resultRegistryRaw = JSON.stringify(resultRegistry);
  const resultRegistryEnvelope = createSignedResultRegistryEnvelope({
    registry: resultRegistry,
    registryRaw: resultRegistryRaw,
    rootKeyId: resultRegistryRootKeyId,
    rootPublicKeySpki: resultRegistryRoot.publicKeySpki,
    rootPrivateKeyPkcs8: resultRegistryRoot.privateKeyPkcs8,
  });
  assertSignedResultRegistryEnvelope(resultRegistryEnvelope, {
    registry: resultRegistry,
    registryRaw: resultRegistryRaw,
    trustedRootKeyId: resultRegistryRootKeyId,
    trustedRootPublicKeySpki: resultRegistryRoot.publicKeySpki,
  });

  const notaryRegistryRaw = canonicalJson({ [notaryKeyId]: notaryPublicKey });
  const profilePolicySha256 = sha256(Buffer.from(canonicalJson(PROFILE_CONTRACT_SPEC)));
  const securityRegistrySetRaw = canonicalJson(productionSecurityRegistrySetPayload({
    notaryId,
    notaryKeyId,
    notaryRegistryRaw,
    originInventorySha256,
    targetApprovalArtifactSha256,
    profilePolicySha256,
  }));
  const securityRegistrySetSha256 = sha256(Buffer.from(securityRegistrySetRaw));
  const profile = profilesForServerIdentity(serverIdentity);
  const gitResult = safeCommand("git", ["rev-parse", "HEAD"], { cwd: repositoryRoot });
  const commitSha = gitResult.stdout.trim();
  if (!/^[0-9a-f]{40}$/i.test(commitSha)) throw new Error("current source commit SHA is invalid");

  const workerEnvironment = {
    TLSN_ENVIRONMENT: "production",
    TLSN_DEPLOYMENT_ROLE: "production",
    TLSN_PRODUCTION_EXECUTION_MODE: "queue",
    TLSN_PRODUCTION_QUEUE_EXECUTION_KEY_ID: "local-queue-execution-signing-v1",
    TLSN_PRODUCTION_QUEUE_EXECUTION_PUBLIC_KEY_SPKI: executionReceiptKey.publicKeySpki,
    TLSN_PRODUCTION_QUEUE_EXECUTION_PRIVATE_KEY_PKCS8: executionReceiptKey.privateKeyPkcs8,
    TLSN_PRODUCTION_DEPLOYMENT_ID: `queue-${randomUUID()}`,
    TLSN_PRODUCTION_WORKER_NAME: "fusou-production-queue-worker",
    TLSN_GIT_COMMIT_SHA: commitSha,
    TLSN_PRODUCTION_NOTARY_ID: notaryId,
    TLSN_CANDIDATE_VERIFIER_KEY_ID: "alpha15-verifier-v1",
    TLSN_CANDIDATE_NOTARY_KEY_ID: notaryKeyId,
    TLSN_PRODUCTION_NOTARY_REGISTRY: notaryRegistryRaw,
    TLSN_PRODUCTION_RESULT_SIGNING_PRIVATE_KEY_PKCS8: resultSigner.privateKeyPkcs8,
    TLSN_PRODUCTION_RESULT_PUBLIC_KEY_SPKI: resultSigner.publicKeySpki,
    TLSN_PRODUCTION_RESULT_SIGNER_KEY_ID: resultSignerKeyId,
    TLSN_PRODUCTION_RESULT_SIGNING_KEY_REGISTRY: resultRegistryRaw,
    TLSN_PRODUCTION_RESULT_SIGNING_KEY_REGISTRY_ENVELOPE: JSON.stringify(resultRegistryEnvelope),
    TLSN_PRODUCTION_RESULT_REGISTRY_ROOT_KEY_ID: resultRegistryRootKeyId,
    TLSN_PRODUCTION_RESULT_REGISTRY_ROOT_PUBLIC_KEY_SPKI: resultRegistryRoot.publicKeySpki,
    TLSN_PRODUCTION_SESSION_AUTHORITY_SIGNING_PRIVATE_KEY_PKCS8: sessionAuthority.privateKeyPkcs8,
    TLSN_PRODUCTION_SESSION_AUTHORITY_PUBLIC_KEY_SPKI: sessionAuthority.publicKeySpki,
    TLSN_PRODUCTION_SESSION_AUTHORITY_KEY_ID: sessionAuthorityKeyId,
    TLSN_PRODUCTION_SESSION_AUTHORITY_KEY_REGISTRY: authorityRegistry(
      "tlsn-session-authority-key-registry",
      sessionAuthorityKeyId,
      sessionAuthority.publicKeySpki,
      notBefore,
    ),
    TLSN_PRODUCTION_BINDING_AUTHORITY_SIGNING_PRIVATE_KEY_PKCS8: bindingAuthority.privateKeyPkcs8,
    TLSN_PRODUCTION_BINDING_AUTHORITY_PUBLIC_KEY_SPKI: bindingAuthority.publicKeySpki,
    TLSN_PRODUCTION_BINDING_AUTHORITY_KEY_ID: bindingAuthorityKeyId,
    TLSN_PRODUCTION_BINDING_AUTHORITY_KEY_REGISTRY: authorityRegistry(
      "tlsn-binding-authority-key-registry",
      bindingAuthorityKeyId,
      bindingAuthority.publicKeySpki,
      notBefore,
    ),
    TLSN_BINDING_TTL_SECONDS: "1800",
    TLSN_CANDIDATE_DEVICE_AUTH_ALLOWED_HOSTS: "tlsn-web.fusou.test",
    TLSN_CANDIDATE_SUPABASE_ALLOWED_HOSTS: "supabase.fusou.test",
    TLSN_CANDIDATE_SUPABASE_URL: "https://supabase.fusou.test/",
    TLSN_CANDIDATE_SUPABASE_PUBLISHABLE_KEY: config.supabase_publishable_key,
    TLSN_CANDIDATE_DEVICE_AUTH_URL: "https://tlsn-web.fusou.test/api/auth/anonymous-sync/v2/device-proof",
    TLSN_CANDIDATE_DEVICE_POSSESSION_AUTH_URL: "https://tlsn-web.fusou.test/api/auth/anonymous-sync/v2/tlsn-device-proof",
    TLSN_PRODUCTION_ORIGIN_INVENTORY_SHA256: originInventorySha256,
    TLSN_PRODUCTION_TARGET_APPROVAL_ARTIFACT_SHA256: targetApprovalArtifactSha256,
    TLSN_SECURITY_REGISTRY_SET_SHA256: securityRegistrySetSha256,
  };

  const inputsDirectory = join(run, "production-inputs");
  await writePrivateFile(join(inputsDirectory, "origin-inventory.json.txt"), inventoryRaw);
  await writePrivateFile(join(inputsDirectory, "target-approval.json.txt"), approvalRaw);
  await writePrivateFile(join(run, "worker.env"), envText(workerEnvironment));

  Object.assign(config, {
    session_authority_key_id: sessionAuthorityKeyId,
    session_authority_public_key_spki: sessionAuthority.publicKeySpki,
    binding_authority_key_id: bindingAuthorityKeyId,
    binding_authority_public_key_spki: bindingAuthority.publicKeySpki,
    result_signer_key_id: resultSignerKeyId,
    result_public_key_spki: resultSigner.publicKeySpki,
    result_registry_root_key_id: resultRegistryRootKeyId,
    result_registry_root_public_key_spki: resultRegistryRoot.publicKeySpki,
    result_registry_envelope: resultRegistryEnvelope,
    notary_key_id: notaryKeyId,
    notary_key_sha256: sha256(notaryKey),
    server_identity: serverIdentity,
    profile_id: profile.complete.profile.id,
    profile_sha256: profile.complete.sha256,
  });
  await writeJsonPrivate(configPath, config);
  await writeJsonPrivate(join(run, "production-trust-summary.json"), {
    schema_version: 1,
    environment: "production",
    deployment_role: "production",
    execution_mode: "queue",
    origin_inventory_sha256: originInventorySha256,
    target_approval_artifact_sha256: targetApprovalArtifactSha256,
    security_registry_set_sha256: securityRegistrySetSha256,
    profile_policy_sha256: profilePolicySha256,
    notary_registry_sha256: sha256(Buffer.from(notaryRegistryRaw)),
    approved_target_identities: pinnedTargets.targets,
    inventory_target_count: targets.length,
    origin_identity: serverIdentity,
    notary_id: notaryId,
    notary_key_id: notaryKeyId,
    production_trust_root_bound: false,
    source_commit_sha: commitSha,
  });
  await createServiceCertificate(run);
  process.stdout.write(JSON.stringify({
    configured: true,
    environment: "production",
    deployment_role: "production",
    execution_mode: "queue",
    target_count: targets.length,
    approved_target_count: pinnedTargets.targets.length,
    origin_identity: serverIdentity,
    origin_inventory_sha256: originInventorySha256,
    target_approval_artifact_sha256: targetApprovalArtifactSha256,
    security_registry_set_sha256: securityRegistrySetSha256,
    result_registry_envelope_verified: true,
    production_trust_root_bound: false,
  }) + "\n");
}

async function configureArchiveReadback(sessionId, archiveFormat = "gzip", existingJobId, existingAttemptId) {
  if (!["identity", "gzip", "result-reference", "deflate-raw-result-reference", "brotli-result-reference"].includes(archiveFormat)) {
    throw new Error("local archive format must be identity, gzip, result-reference, deflate-raw-result-reference, or brotli-result-reference");
  }
  if ((existingJobId === undefined) !== (existingAttemptId === undefined) ||
      existingJobId !== undefined && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(existingJobId) ||
      existingAttemptId !== undefined && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(existingAttemptId)) {
    throw new Error("saved archive Queue job and attempt identifiers must be supplied together as UUIDs");
  }
  const run = runDirectory();
  const config = await readJson(join(run, "local-test-config.json"));
  const session = await requireSession(config, sessionId, { allowExpired: existingJobId !== undefined });
  const identity = await requireIdentity(config);
  const workerEnvPath = join(run, "worker.env");
  const workerEnvironment = parseEnvFile(await readFile(workerEnvPath, "utf8"));
  const expectedVerifierKeyId = workerEnvironment.TLSN_CANDIDATE_VERIFIER_KEY_ID;
  const expectedNotaryKeyId = workerEnvironment.TLSN_CANDIDATE_NOTARY_KEY_ID;
  const root = await readFile(join(run, "tlsn-credentials", "origin-root.der"));
  const sourceSha = workerEnvironment.TLSN_GIT_COMMIT_SHA;
  if (
    !/^[0-9a-f]{40}$/.test(sourceSha ?? "") ||
    !/^[A-Za-z0-9._-]{1,64}$/.test(expectedVerifierKeyId ?? "") ||
    !/^[A-Za-z0-9._-]{1,64}$/.test(expectedNotaryKeyId ?? "") ||
    root.length === 0
  ) {
    throw new Error("local archive readback requires the pinned Production source and synthetic origin root");
  }
  if (
    session.canonical_user_id !== identity.user_id ||
    session.device_id !== identity.device_id
  ) {
    throw new Error("the Session subject does not match the local identity");
  }

  const nowMs = Date.now();
  const runId = nowMs;
  const runAttempt = 1;
  const workflowSha = sourceSha;
  const jobId = existingJobId ?? randomUUID();
  const verificationAttemptId = existingAttemptId ?? randomUUID();
  const bindingId = sha256(Buffer.from(session.binding));
  const grant = {
    workflow_sha: workflowSha,
    source_sha: sourceSha,
    run_id: runId,
    run_attempt: runAttempt,
    capture_id: bindingId,
    binding_id: bindingId,
    verification_attempt_id: verificationAttemptId,
    lookup: {
      session_id: session.session_id,
      canonical_user_id: identity.user_id,
      device_id: identity.device_id,
      verification_job_id: jobId,
    },
    not_before_ms: nowMs - 60_000,
    expires_at_ms: nowMs + 24 * 60 * 60 * 1000,
    capture_not_before_ms: nowMs - (existingJobId === undefined ? 60_000 : 24 * 60 * 60 * 1000),
    capture_max_age_ms: 24 * 60 * 60 * 1000,
  };
  const policy = {
    schema_version: 1,
    scope: "fusou-github-oidc-archive-read-v1",
    repository: "tsukasa-u/FUSOU",
    repository_id: "1",
    repository_owner_id: "1",
    workflow_ref: ARCHIVE_WORKFLOW_REF,
    event_name: "workflow_run",
    ref: "refs/heads/main",
    endpoint: archiveEndpoint,
    audience: archiveEndpoint,
    clock_skew_seconds: 30,
    max_token_age_seconds: 600,
    max_object_bytes: archiveObjectLimit,
    grants: [grant],
  };
  const policyRaw = new TextDecoder().decode(archivePolicyBytes(policy));
  const policySha256 = sha256(Buffer.from(policyRaw));
  const keyId = "fusou-local-archive-oidc-v1";
  const keyPair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const publicJwk = {
    ...keyPair.publicKey.export({ format: "jwk" }),
    alg: "RS256",
    kid: keyId,
    use: "sig",
  };
  workerEnvironment.TLSN_TRUST_ROOT_CERTIFICATE_DER = root.toString("base64url");
  workerEnvironment.TLSN_LOCAL_PRODUCTION_QUEUE_TEST_SYNTHETIC_TRUST_ROOT = "true";
  workerEnvironment.TLSN_LOCAL_PRODUCTION_QUEUE_TEST_JOB_ID = jobId;
  workerEnvironment.TLSN_LOCAL_PRODUCTION_QUEUE_TEST_ATTEMPT_ID = verificationAttemptId;
  delete workerEnvironment.TLSN_LOCAL_PRODUCTION_QUEUE_TEST_ARCHIVE_FORMAT;
  workerEnvironment.TLSN_PRODUCTION_ARCHIVE_FORMAT = archiveFormat;
  workerEnvironment.TLSN_ARCHIVE_TRANSPORT_POLICY = policyRaw;
  workerEnvironment.TLSN_ARCHIVE_TRANSPORT_POLICY_SHA256 = policySha256;
  await writePrivateFile(workerEnvPath, envText(workerEnvironment));
  await writePrivateFile(
    join(run, "archive-oidc-private-key.pk8"),
    keyPair.privateKey.export({ format: "der", type: "pkcs8" }),
  );
  await writePrivateFile(join(run, "archive-oidc-jwks.json"), JSON.stringify({ keys: [publicJwk] }));
  await writeJsonPrivate(join(run, "archive-readback-test-config.json"), {
    schema_version: 1,
    archive_format: archiveFormat,
    endpoint: archiveEndpoint,
    policy,
    policy_sha256: policySha256,
    oidc_key_id: keyId,
    workflow_sha: workflowSha,
    source_sha: sourceSha,
    run_id: runId,
    run_attempt: runAttempt,
    job_id: jobId,
    verification_attempt_id: verificationAttemptId,
    verifier_key_id: expectedVerifierKeyId,
    notary_key_id: expectedNotaryKeyId,
    session_id: session.session_id,
    canonical_user_id: identity.user_id,
    device_id: identity.device_id,
    binding_id: bindingId,
    allow_expired_session_for_readback: existingJobId !== undefined,
  });
  process.stdout.write(JSON.stringify({
    archive_readback_test_configured: true,
    archive_format: archiveFormat,
    synthetic_origin_trust_root: true,
    oidc_signature_verification: "RS256",
    policy_sha256: policySha256,
    queue_job_id_preallocated: true,
    verification_attempt_id_preallocated: true,
  }) + "\n");
}

async function createServiceCertificate(run) {
  const keyPath = join(run, "service-relay.key");
  const certificatePath = join(run, "service-relay.crt");
  safeCommand("openssl", [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "2",
    "-keyout",
    keyPath,
    "-out",
    certificatePath,
    "-subj",
    "/CN=supabase.fusou.test",
    "-addext",
    "basicConstraints=critical,CA:TRUE",
    "-addext",
    "subjectAltName=DNS:supabase.fusou.test,DNS:tlsn-web.fusou.test,DNS:archive.fusou.test",
    "-addext",
    "keyUsage=critical,digitalSignature,keyEncipherment,keyCertSign,cRLSign",
    "-addext",
    "extendedKeyUsage=serverAuth",
  ], { stdio: "ignore" });
  await chmod(keyPath, 0o600);
  await chmod(certificatePath, 0o600);
}

async function buildNotary() {
  const run = runDirectory();
  const env = cargoEnvironment(run);
  safeCommand("cargo", [
    "build",
    "--locked",
    "--release",
    "--manifest-path",
    join(proxyRoot, "Cargo.toml"),
    "--features",
    "operational-notary",
    "--bin",
    "fusou-notary",
  ], { cwd: proxyRoot, env, stdio: "inherit", timeout: 15 * 60 * 1000 });
  const binary = join(env.CARGO_TARGET_DIR, "release", "fusou-notary");
  process.stdout.write(JSON.stringify({
    normal_operational_notary: true,
    fault_injection_features: false,
    binary,
    sha256: sha256(await readFile(binary)),
  }) + "\n");
}

async function cargoFixtureTest(run, name, extraEnvironment = {}) {
  const env = {
    ...cargoEnvironment(run),
    ...extraEnvironment,
  };
  safeCommand("cargo", [
    "test",
    "--locked",
    "--manifest-path",
    join(proxyRoot, "Cargo.toml"),
    "--features",
    "operational-notary,local-test-notary-fault-injection",
    "--test",
    "local_notary_interop",
    name,
    "--",
    "--exact",
  ], {
    cwd: proxyRoot,
    env,
    stdio: "inherit",
    timeout: 15 * 60 * 1000,
  });
}

async function prepareFixtureCredentials() {
  const run = runDirectory();
  const credentialsDirectory = join(run, "tlsn-credentials");
  const notaryKeyPath = join(run, "notary-key.bin");
  await mkdir(credentialsDirectory, { recursive: true, mode: 0o700 });
  const fixtureEnvironment = {
    FUSOU_TEST_TLSN_CREDENTIALS_DIR: credentialsDirectory,
    FUSOU_TEST_ORIGIN_IDENTITY: serverIdentity,
  };
  await cargoFixtureTest(run, "operational::prepare_worker_session_fixture_credentials", fixtureEnvironment);
  await cargoFixtureTest(run, "operational::export_worker_session_fixture_notary_key", {
    ...fixtureEnvironment,
    FUSOU_TEST_NOTARY_KEY_OUTPUT: notaryKeyPath,
  });
  const root = await readFile(join(credentialsDirectory, "origin-root.der"));
  const notaryKey = await readFile(notaryKeyPath);
  if (!root.length || !notaryKey.length) throw new Error("Rust TLSN fixture credentials were not created");
  process.stdout.write(JSON.stringify({
    credentials_prepared: true,
    origin_identity: serverIdentity,
    origin_root_sha256: sha256(root),
    notary_verifying_key_sha256: sha256(notaryKey),
  }) + "\n");
}

async function prepareFixture(sessionId) {
  const run = runDirectory();
  const originResponseInput = process.env.FUSOU_TEST_ORIGIN_RESPONSE_INPUT
    ? resolve(run, process.env.FUSOU_TEST_ORIGIN_RESPONSE_INPUT)
    : undefined;
  if (originResponseInput) {
    const relativePath = relative(run, originResponseInput);
    if (
      !relativePath ||
      relativePath === ".." ||
      relativePath.startsWith(`..${sep}`)
    ) {
      throw new Error("FUSOU_TEST_ORIGIN_RESPONSE_INPUT must identify a file inside the private run directory");
    }
  }
  const mallocTrimThreshold = process.env.FUSOU_TEST_MALLOC_TRIM_THRESHOLD ?? "0";
  if (!/^(0|[1-9]\d*)$/.test(mallocTrimThreshold) ||
      !Number.isSafeInteger(Number(mallocTrimThreshold))) {
    throw new Error("FUSOU_TEST_MALLOC_TRIM_THRESHOLD must be a non-negative safe integer");
  }
  const config = await readJson(join(run, "local-test-config.json"));
  const credentialsDirectory = join(run, "tlsn-credentials");
  const notaryKeyPath = join(run, "notary-key.bin");
  await readFile(join(credentialsDirectory, "origin-root.der"));
  await readFile(notaryKeyPath);
  let sessionInput;
  if (sessionId) {
    await requireSession(config, sessionId);
    sessionInput = join(config.sessions_directory, `${sessionId}.json`);
  } else {
    const sessionFiles = (await readdir(config.sessions_directory))
      .filter((name) => name.endsWith(".json"));
    if (sessionFiles.length !== 1) {
      throw new Error("specify the fresh Worker Session ID when multiple sessions are present");
    }
    sessionInput = join(config.sessions_directory, sessionFiles[0]);
  }
  const session = await readJson(sessionInput);
  const presentationPath = presentationFilePath(run);
  const fixtureDirectory = join(dirname(presentationPath), "fixture");
  await mkdir(dirname(presentationPath), { recursive: true, mode: 0o700 });
  await mkdir(fixtureDirectory, { recursive: true, mode: 0o700 });
  const operationalBinary = join(cargoEnvironment(run).CARGO_TARGET_DIR, "release", "fusou-notary");
  const environment = {
    ...cargoEnvironment(run),
    FUSOU_OPERATIONAL_NOTARY_BIN: operationalBinary,
    FUSOU_TEST_TLSN_CREDENTIALS_DIR: credentialsDirectory,
    FUSOU_TEST_SESSION_INPUT: sessionInput,
    FUSOU_TEST_SESSION_AUTHORITY_KEY_ID: config.session_authority_key_id,
    FUSOU_TEST_SESSION_AUTHORITY_PUBLIC_KEY_SPKI: config.session_authority_public_key_spki,
    FUSOU_TEST_NOTARY_KEY_OUTPUT: notaryKeyPath,
    FUSOU_TEST_NOTARY_ID: notaryId,
    FUSOU_TEST_NOTARY_KEY_ID: notaryKeyId,
    FUSOU_TEST_NOTARY_ENVIRONMENT: "production",
    FUSOU_TEST_NOTARY_MEMORY_CAP_BYTES: "200000000",
    FUSOU_TEST_TLSN_EXCHANGE_TIMEOUT_MS: "120000",
    FUSOU_MPC_HASH_COMMIT_BATCH_SIZE: "1",
    FUSOU_MPC_MEMORY_MEASUREMENT: "1",
    MALLOC_TRIM_THRESHOLD_: mallocTrimThreshold,
    FUSOU_TEST_ORIGIN_IDENTITY: serverIdentity,
    FUSOU_TEST_PRESENTATION_OUTPUT: presentationPath,
    FUSOU_TEST_PRESENTATION_METADATA_OUTPUT: join(fixtureDirectory, "metadata.json"),
    FUSOU_TEST_NOTARY_LOAD_METADATA_OUTPUT: join(fixtureDirectory, "notary-load-metadata.json"),
    FUSOU_TEST_ORIGIN_REQUEST_OUTPUT: join(fixtureDirectory, "origin-request.bin"),
    FUSOU_TEST_ORIGIN_RESPONSE_OUTPUT: join(fixtureDirectory, "origin-response.bin"),
  };
  if (originResponseInput) {
    environment.FUSOU_TEST_ORIGIN_RESPONSE_INPUT = originResponseInput;
  }
  safeCommand("cargo", [
    "test",
    "--locked",
    "--release",
    "--manifest-path",
    join(proxyRoot, "Cargo.toml"),
    "--features",
    "operational-notary,local-test-notary-fault-injection",
    "--test",
    "local_notary_interop",
    "operational::worker_session_grant_produces_independently_verified_complete_presentation",
    "--",
    "--exact",
  ], { cwd: proxyRoot, env: environment, stdio: "inherit", timeout: 15 * 60 * 1000 });
  const metadata = await readJson(join(fixtureDirectory, "metadata.json"));
  const presentation = await readFile(presentationPath);
  if (
    metadata.independent_verification !== "PASS" ||
    metadata.session_id !== session.session_id ||
    metadata.device_id !== session.device_id ||
    metadata.binding !== session.binding ||
    metadata.server_identity !== serverIdentity ||
    metadata.notary_id !== notaryId ||
    metadata.environment !== "production" ||
    metadata.presentation_bytes !== presentation.length ||
    metadata.presentation_sha256 !== sha256(presentation)
  ) {
    throw new Error("the Rust fixture did not independently verify the fresh Production Session Presentation");
  }
  process.stdout.write(JSON.stringify({
    fixture: "normal-operational-notary",
    test: "worker_session_grant_produces_independently_verified_complete_presentation",
    session_id: metadata.session_id,
    server_identity: metadata.server_identity,
    notary_id: metadata.notary_id,
    environment: metadata.environment,
    presentation_bytes: presentation.length,
    presentation_sha256: metadata.presentation_sha256,
    transcript_commit_chunk_bytes: 4096,
    malloc_trim_threshold_bytes: Number(mallocTrimThreshold),
    independent_verification: metadata.independent_verification,
    result_path: presentationPath,
  }) + "\n");
}

async function inspectPresentationWithProductionWasm() {
  const run = runDirectory();
  const config = await readJson(join(run, "local-test-config.json"));
  const presentationPath = presentationFilePath(run);
  const presentationBefore = await readFile(presentationPath);
  const notaryKey = await readFile(join(run, "notary-key.bin"));
  if (sha256(notaryKey) !== config.notary_key_sha256) {
    throw new Error("the local Presentation Notary key does not match the configured pin");
  }
  const wasmDirectory = join(workerRoot, "src/wasm");
  const wasmBytes = await readFile(join(wasmDirectory, "fusou_tlsn_verifier_bg.wasm"));
  const wasmApi = await import(pathToFileURL(join(wasmDirectory, "fusou_tlsn_verifier.js")).href);
  if (typeof wasmApi.default !== "function" || typeof wasmApi.inspect_alpha15_server_identity !== "function") {
    throw new Error("the generated Worker WASM does not expose the Production identity inspection API");
  }
  await wasmApi.default(wasmBytes);
  let result = "accepted";
  let classification = null;
  try {
    wasmApi.inspect_alpha15_server_identity(
      new Uint8Array(presentationBefore),
      new Uint8Array(notaryKey),
    );
  } catch (error) {
    result = "rejected";
    classification = classifyWasmException(error);
  }
  const presentationAfter = await readFile(presentationPath);
  const presentationSha256 = sha256(presentationBefore);
  if (
    presentationBefore.length !== presentationAfter.length ||
    presentationSha256 !== sha256(presentationAfter)
  ) {
    throw new Error("the Presentation bytes changed during Production WASM inspection");
  }
  process.stdout.write(JSON.stringify({
    wasm_call: "inspect_alpha15_server_identity",
    result,
    exception_kind: classification?.exception_kind ?? null,
    diagnostic_code: classification?.diagnostic_code ?? null,
    production_default_trust_store: true,
    custom_trust_root_supplied: false,
    notary_key_sha256: sha256(notaryKey),
    presentation_bytes: presentationBefore.length,
    presentation_sha256_before: presentationSha256,
    presentation_sha256_after: sha256(presentationAfter),
    wasm_sha256: sha256(wasmBytes),
  }) + "\n");
}

async function startServiceRelay(run, supabaseOrigin, serviceCertificate) {
  const destinations = {
    "supabase.fusou.test": new URL(supabaseOrigin),
    "tlsn-web.fusou.test": new URL("http://127.0.0.1:8788"),
  };
  const server = https.createServer({
    key: await readFile(join(run, "service-relay.key")),
    cert: serviceCertificate,
  }, (incoming, outgoing) => {
    const hostname = String(incoming.headers.host ?? "").split(":")[0].toLowerCase();
    const destination = destinations[hostname];
    if (!destination) {
      outgoing.writeHead(421).end();
      return;
    }
    const headers = { ...incoming.headers };
    delete headers.host;
    const proxy = http.request({
      hostname: destination.hostname,
      port: Number(destination.port || 80),
      path: incoming.url,
      method: incoming.method,
      headers,
    }, (response) => {
      outgoing.writeHead(response.statusCode ?? 502, response.headers);
      response.pipe(outgoing);
    });
    proxy.once("error", () => {
      if (!outgoing.headersSent) outgoing.writeHead(502);
      outgoing.end();
    });
    incoming.pipe(proxy);
  });
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(9443, "127.0.0.1", resolveListen);
  });
  return server;
}

function outboundOverVerifiedTls(request, allowedOrigins, serviceCertificate) {
  const url = new URL(request.url);
  if (!allowedOrigins.has(url.origin)) {
    console.warn(JSON.stringify({
      event: "local-production-outbound-blocked",
      host: url.hostname,
      path: url.pathname,
    }));
    return Promise.resolve(new Response("local Production outbound request blocked", { status: 502 }));
  }
  return new Promise(async (resolveResponse, rejectResponse) => {
    try {
      const body = request.method === "GET" || request.method === "HEAD"
        ? undefined
        : Buffer.from(await request.arrayBuffer());
      const headers = Object.fromEntries(request.headers.entries());
      delete headers.host;
      const upstream = https.request({
        hostname: "127.0.0.1",
        port: 9443,
        path: `${url.pathname}${url.search}`,
        method: request.method,
        headers: { ...headers, host: url.hostname },
        ca: serviceCertificate,
        servername: url.hostname,
        rejectUnauthorized: true,
      }, (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.once("end", () => {
          const bytes = Buffer.concat(chunks);
          const responseHeaders = new Headers();
          for (const [name, value] of Object.entries(response.headers)) {
            if (value !== undefined) responseHeaders.set(name, Array.isArray(value) ? value.join(", ") : value);
          }
          const status = response.statusCode ?? 502;
          console.log(JSON.stringify({
            event: "local-production-outbound",
            host: url.hostname,
            path: url.pathname,
            status,
            tls_verified: true,
          }));
          resolveResponse(new Response(status === 204 || status === 304 ? null : bytes, {
            status,
            headers: responseHeaders,
          }));
        });
      });
      upstream.once("error", (error) => {
        console.error(JSON.stringify({
          event: "local-production-outbound-error",
          host: url.hostname,
          path: url.pathname,
          code: error.code ?? "connection_error",
        }));
        rejectResponse(error);
      });
      if (body?.length) upstream.write(body);
      upstream.end();
    } catch (error) {
      rejectResponse(error);
    }
  });
}

function createQueueBarrier() {
  const held = new Set();
  const waiters = new Map();
  return {
    fetch(input, init) {
      const request = input instanceof Request ? input : new Request(input, init);
      const url = new URL(request.url);
      const jobId = url.searchParams.get("job_id");
      if (!jobId) return new Response("job_id is required", { status: 400 });
      if (request.method === "POST" && url.pathname === "/hold") {
        if (held.has(jobId)) return new Response("already held", { status: 409 });
        held.add(jobId);
        return new Promise((resolveResponse) => {
          const timeout = setTimeout(() => {
            held.delete(jobId);
            waiters.delete(jobId);
            resolveResponse(new Response("barrier timed out", { status: 504 }));
          }, 20_000);
          waiters.set(jobId, (response) => {
            clearTimeout(timeout);
            held.delete(jobId);
            resolveResponse(response);
          });
        });
      }
      if (request.method === "GET" && url.pathname === "/status") {
        return Response.json({ held: held.has(jobId) });
      }
      if (request.method === "POST" && url.pathname === "/release") {
        const release = waiters.get(jobId);
        if (!release) return Response.json({ released: false }, { status: 404 });
        waiters.delete(jobId);
        release(new Response("released", { status: 200 }));
        return Response.json({ released: true });
      }
      return new Response("not found", { status: 404 });
    },
  };
}

async function buildWorkerBundle(run) {
  const runtimeRoot = join(run, "production-queue-runtime");
  await mkdir(runtimeRoot, { recursive: true, mode: 0o700 });
  const bundlePath = join(runtimeRoot, "worker.mjs");
  const dispatcherSourcePath = join(runtimeRoot, "dispatcher-entry.mjs");
  const dispatcherPath = join(runtimeRoot, "dispatcher.mjs");
  const inventoryRaw = await readFile(join(run, "production-inputs", "origin-inventory.json.txt"), "utf8");
  const approvalRaw = await readFile(join(run, "production-inputs", "target-approval.json.txt"), "utf8");
  const dispatchToken = randomBytes(32).toString("base64url");
  await writePrivateFile(dispatcherSourcePath, [
    'import worker from "./worker.mjs";',
    "export default {",
    "  async fetch(request, env, ctx) {",
    '    if (request.headers.get("authorization") !== `Bearer ${env.TLSN_LOCAL_PRODUCTION_DISPATCH_TOKEN}`) {',
    '      return new Response("unauthorized", { status: 401 });',
    "    }",
    "    const input = await request.json();",
    '    if (!input.message || typeof input.message !== "object" || input.attempts !== 1) {',
    '      return Response.json({ error: "invalid delivery" }, { status: 400 });',
    "    }",
    '    let disposition = "unobserved";',
    "    let retryDelaySeconds = null;",
    "    const message = {",
    "      body: input.message,",
    "      id: crypto.randomUUID(),",
    "      timestamp: new Date(),",
    "      attempts: 1,",
    '      ack() { disposition = "ack"; },',
    '      retry(options = {}) { disposition = "retry"; retryDelaySeconds = options.delaySeconds ?? null; },',
    "    };",
    '    if (typeof worker.queue !== "function") throw new Error("Worker queue handler is unavailable");',
    `    await worker.queue({ queue: ${JSON.stringify(queueName)}, messages: [message] }, env, ctx);`,
    "    return Response.json({ disposition, retry_delay_seconds: retryDelaySeconds });",
    "  },",
    "};",
    "",
  ].join("\n"));
  let patchedIndexSource;
  const patchWorkerSource = async (path) => {
    let source = await readFile(path, "utf8");
    source = replaceSourceExactlyOnce(
      source,
      'import { handleArchiveHttp } from "./archive-http.mjs";',
      'import { handleArchiveHttp } from "./archive-http.mjs";\nimport { createArchiveOidcVerifier, GITHUB_OIDC_JWKS } from "./archive-oidc.mjs";',
      "local isolated Archive OIDC verifier",
    );
    source = replaceSourceExactlyOnce(
      source,
      `    return await handleArchiveHttp(c.req.raw, {
      policyRaw: c.env.TLSN_ARCHIVE_TRANSPORT_POLICY,
      policySha256: c.env.TLSN_ARCHIVE_TRANSPORT_POLICY_SHA256,
      authority: new DurableObjectBindingAuthority(c.env.TLSN_BINDINGS),
      bucket: c.env.TLSN_PRESENTATIONS,
      restoreResultReference: (input) => restoreCatalogResultReference(c.env, input),
    });`,
      `    const archiveMetrics = {
      get_requests: 0,
      bytes_read: 0,
      get_duration_ms: 0,
      array_buffer_duration_ms: 0,
    };
    const measuredArchiveBucket = {
      async get(key, options) {
        archiveMetrics.get_requests += 1;
        const getStartedAt = performance.now();
        const object = await c.env.TLSN_PRESENTATIONS.get(key, options);
        archiveMetrics.get_duration_ms += performance.now() - getStartedAt;
        if (!object) return null;
        return new Proxy(object, {
          get(target, property) {
            if (property === "arrayBuffer") {
              return async (...args) => {
                const readStartedAt = performance.now();
                const bytes = await target.arrayBuffer(...args);
                archiveMetrics.bytes_read += bytes.byteLength;
                archiveMetrics.array_buffer_duration_ms += performance.now() - readStartedAt;
                return bytes;
              };
            }
            const value = Reflect.get(target, property, target);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
      },
    };
    const archiveResponse = await handleArchiveHttp(c.req.raw, {
      policyRaw: c.env.TLSN_ARCHIVE_TRANSPORT_POLICY,
      policySha256: c.env.TLSN_ARCHIVE_TRANSPORT_POLICY_SHA256,
      authority: new DurableObjectBindingAuthority(c.env.TLSN_BINDINGS),
      bucket: measuredArchiveBucket,
      restoreResultReference: (input) => restoreCatalogResultReference(c.env, input),
    });
    const archiveHeaders = new Headers(archiveResponse.headers);
    archiveHeaders.set("x-fusou-local-r2-get-requests", String(archiveMetrics.get_requests));
    archiveHeaders.set("x-fusou-local-r2-bytes-read", String(archiveMetrics.bytes_read));
    archiveHeaders.set("x-fusou-local-r2-get-duration-ms", String(archiveMetrics.get_duration_ms));
    archiveHeaders.set("x-fusou-local-r2-array-buffer-duration-ms", String(archiveMetrics.array_buffer_duration_ms));
    return new Response(archiveResponse.body, {
      status: archiveResponse.status,
      statusText: archiveResponse.statusText,
      headers: archiveHeaders,
      encodeBody: "manual",
    });`,
      "actual Worker Archive R2 operation measurement",
    );
    source = replaceSourceExactlyOnce(
      source,
      `      restoreResultReference: (input) => restoreCatalogResultReference(c.env, input),
    });`,
      `      restoreResultReference: (input) => restoreCatalogResultReference(c.env, input),
    }, c.env.TLSN_LOCAL_PRODUCTION_QUEUE_TEST_ARCHIVE_OIDC_JWKS === undefined ? undefined : {
      verifyToken: createArchiveOidcVerifier({
        fetchKeys: async (url) => {
          if (url !== GITHUB_OIDC_JWKS) throw new Error("local Archive OIDC verifier rejected an unpinned JWKS URL");
          return new Response(c.env.TLSN_LOCAL_PRODUCTION_QUEUE_TEST_ARCHIVE_OIDC_JWKS, {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        },
      }),
    });`,
      "local isolated Archive OIDC JWKS source",
    );
    source = replaceSourceExactlyOnce(
      source,
      "const trustRootCertificateDer = production ? undefined : env.TLSN_TRUST_ROOT_CERTIFICATE_DER;",
      `const syntheticTrustRootEnabled =
    env.TLSN_LOCAL_PRODUCTION_QUEUE_TEST_SYNTHETIC_TRUST_ROOT === "true";
  const trustRootCertificateDer =
    production && !syntheticTrustRootEnabled ? undefined : env.TLSN_TRUST_ROOT_CERTIFICATE_DER;`,
      "local synthetic Production trust root decoding",
    );
    source = replaceSourceExactlyOnce(
      source,
      "env.TLSN_TRUST_ROOT_CERTIFICATE_DER !== undefined ||",
      '(env.TLSN_TRUST_ROOT_CERTIFICATE_DER !== undefined &&\n        env.TLSN_LOCAL_PRODUCTION_QUEUE_TEST_SYNTHETIC_TRUST_ROOT !== "true") ||',
      "local synthetic Production trust fixture",
    );
    const productionIdentityBlock = `  if (config.productionInventoryMode) {
    if (config.trustRootCertificateDerBytes) {
      throw new Error("Production inventory verification cannot use a synthetic Origin trust root");
    }
    const observedIdentity = inspect_alpha15_server_identity(
      presentationBytes,
      config.notaryKeyBytes,
    );
    serverIdentity = resolveApprovedProductionIdentity(
      observedIdentity,
      originInventory,
      config.approvedTargetIdentities ?? [],
    );
    profileSha256Bytes = await canonicalProfileSha256(profile, serverIdentity);
    profileSha256 = encodeBase64Url(profileSha256Bytes);
  }`;
    source = replaceSourceExactlyOnce(
      source,
      productionIdentityBlock,
      `  if (config.productionInventoryMode) {
    if (config.trustRootCertificateDerBytes) {
      if (config.approvedTargetIdentities?.length !== 1) {
        throw new Error("the local synthetic trust fixture requires one pinned target");
      }
      serverIdentity = config.approvedTargetIdentities[0];
    } else {
      const observedIdentity = inspect_alpha15_server_identity(
        presentationBytes,
        config.notaryKeyBytes,
      );
      serverIdentity = resolveApprovedProductionIdentity(
        observedIdentity,
        originInventory,
        config.approvedTargetIdentities ?? [],
      );
    }
    profileSha256Bytes = await canonicalProfileSha256(profile, serverIdentity);
    profileSha256 = encodeBase64Url(profileSha256Bytes);
  }`,
      "local synthetic Production identity selection",
    );
    const syntheticVerifierCondition = "config.trustRootCertificateDerBytes && !config.productionInventoryMode";
    if (source.split(syntheticVerifierCondition).length !== 3) {
      throw new Error("local synthetic trust verifier seam is ambiguous");
    }
    source = source.replaceAll(syntheticVerifierCondition, "config.trustRootCertificateDerBytes");
    source = replaceSourceExactlyOnce(
      source,
      "const verificationAttemptId = callback.verification_attempt_id ?? crypto.randomUUID();",
      `const verificationAttemptId = callback.verification_attempt_id ??
    (c.env.TLSN_LOCAL_PRODUCTION_QUEUE_TEST_SYNTHETIC_TRUST_ROOT === "true"
      ? c.env.TLSN_LOCAL_PRODUCTION_QUEUE_TEST_ATTEMPT_ID ?? crypto.randomUUID()
      : crypto.randomUUID());`,
      "preallocated local verification attempt",
    );
    source = replaceSourceExactlyOnce(
      source,
      "const jobId = crypto.randomUUID();",
      `const jobId = c.env.TLSN_LOCAL_PRODUCTION_QUEUE_TEST_SYNTHETIC_TRUST_ROOT === "true"
      ? c.env.TLSN_LOCAL_PRODUCTION_QUEUE_TEST_JOB_ID ?? crypto.randomUUID()
      : crypto.randomUUID();`,
      "preallocated local Queue job",
    );
    const deliveryMarker = 'benchmarkRecord(env, queueMessage.job_id, "queue_handler_entered");';
    if (source.split(deliveryMarker).length !== 2) throw new Error("Worker queue observation seam is ambiguous");
    source = source.replace(deliveryMarker, `${deliveryMarker}
    if (env.TLSN_LOCAL_PRODUCTION_QUEUE_TEST_OBSERVATIONS === "true") {
      console.info(JSON.stringify({
        event: "local-production-queue-handler",
        delivery: env.TLSN_LOCAL_PRODUCTION_QUEUE_TEST_DELIVERY_MODE ?? "unknown",
        job_id: queueMessage.job_id,
        attempts: message.attempts,
      }));
    }`);
    const barrierMarker = "  await delayTestCompletion(c.env);";
    if (source.split(barrierMarker).length !== 2) throw new Error("Worker lease synchronization seam is ambiguous");
    source = source.replace(barrierMarker, `${barrierMarker}
  if (
    c.env.TLSN_ENVIRONMENT === "production" &&
    c.env.TLSN_DEPLOYMENT_ROLE === "production" &&
    c.env.TLSN_LOCAL_PRODUCTION_QUEUE_BARRIER_ENABLED === "true"
  ) {
      try {
        const barrierResponse = await fetch(
          new Request(\`https://queue-barrier.invalid/hold?job_id=\${encodeURIComponent(callback.job_id)}\`, { method: "POST" }),
        );
        if (!barrierResponse.ok) throw new Error("local Production queue lease barrier failed");
      } catch (error) {
        await releaseVerificationLease();
        throw error;
      }
  }`);
    const verifierFunctionMarker = "async function verifyPresentationToPreparedResult(";
    const classifierDeclaration = classifyWasmException.toString().replace(
      "function classifyWasmException",
      "function classifyLocalProductionQueueWasmException",
    );
    if (classifierDeclaration === classifyWasmException.toString()) {
      throw new Error("local WASM diagnostic classifier could not be injected");
    }
    source = replaceSourceExactlyOnce(
      source,
      verifierFunctionMarker,
      `${classifierDeclaration}

function observeLocalProductionQueueWasmCall<T>(
  wasmCall: "inspect_alpha15_server_identity" | "result_generation_verification",
  operation: () => T,
  onFailure?: (wasmCall: string, error: unknown) => void,
): T {
  try {
    return operation();
  } catch (error) {
    onFailure?.(wasmCall, error);
    throw error;
  }
}

${verifierFunctionMarker}`,
      "WASM call observer",
    );
    source = replaceSourceExactlyOnce(
      source,
      `  deviceChallengeBytes: Uint8Array,
): Promise<{`,
      `  deviceChallengeBytes: Uint8Array,
  onLocalWasmFailure?: (wasmCall: string, error: unknown) => void,
): Promise<{`,
      "WASM failure observer parameter",
    );
    source = replaceSourceExactlyOnce(
      source,
      `    } else {
      const observedIdentity = inspect_alpha15_server_identity(
        presentationBytes,
        config.notaryKeyBytes,
      );
      serverIdentity = resolveApprovedProductionIdentity(
        observedIdentity,
        originInventory,
        config.approvedTargetIdentities ?? [],
      );
    }`,
      `    } else {
      const observedIdentity = observeLocalProductionQueueWasmCall(
        "inspect_alpha15_server_identity",
        () => inspect_alpha15_server_identity(presentationBytes, config.notaryKeyBytes),
        onLocalWasmFailure,
      );
      serverIdentity = resolveApprovedProductionIdentity(
        observedIdentity,
        originInventory,
        config.approvedTargetIdentities ?? [],
      );
    }`,
      "Production identity inspection call",
    );
    const preparedJsonMarker = `  const preparedJson = profile === "sparse"\n`;
    const preparedResultMarker =
      "  const prepared = preparedResultSchema.parse(JSON.parse(preparedJson) as unknown);";
    const preparedJsonStart = source.indexOf(preparedJsonMarker);
    const preparedResultStart = source.indexOf(preparedResultMarker, preparedJsonStart);
    if (
      preparedJsonStart < 0 ||
      source.indexOf(preparedJsonMarker, preparedJsonStart + preparedJsonMarker.length) >= 0 ||
      preparedResultStart < 0
    ) {
      throw new Error("Worker result-generation WASM observation seam is ambiguous");
    }
    const expressionStart = preparedJsonStart + "  const preparedJson = ".length;
    const preparedExpression = source.slice(expressionStart, preparedResultStart).trimEnd();
    if (!preparedExpression.endsWith(";")) {
      throw new Error("Worker result-generation WASM expression is incomplete");
    }
    const preparedExpressionBody = preparedExpression.slice(0, -1).trimEnd();
    source = source.slice(0, preparedJsonStart) +
      `  const preparedJson = observeLocalProductionQueueWasmCall(
    "result_generation_verification",
    () => ${preparedExpressionBody},
    onLocalWasmFailure,
  );
` +
      source.slice(preparedResultStart);
    const verificationCallMarker = `      decodeBase64Url(completionRecord.tlsn_device_challenge, 32),
    );`;
    source = replaceSourceExactlyOnce(
      source,
      verificationCallMarker,
      `      decodeBase64Url(completionRecord.tlsn_device_challenge, 32),
      (wasmCall, error) => {
        console.info(JSON.stringify({
          event: "local-production-queue-wasm-call-failure",
          job_id: callback.job_id,
          wasm_call: wasmCall,
          ...classifyLocalProductionQueueWasmException(error),
        }));
      },
    );`,
      "queue verification call observer",
    );
    const failureMarker = `    await finalizeAttemptFailure(attemptFailureCode);
    return c.json({ error: "verification_failed" }, 422);`;
    if (source.split(failureMarker).length !== 2) throw new Error("Worker verification failure observation seam is ambiguous");
    source = source.replace(failureMarker, `    if (
      c.env.TLSN_ENVIRONMENT === "production" &&
      c.env.TLSN_DEPLOYMENT_ROLE === "production" &&
      c.env.TLSN_LOCAL_PRODUCTION_QUEUE_TEST_OBSERVATIONS === "true"
    ) {
      console.info(JSON.stringify({
        event: "local-production-queue-verification-failure",
        job_id: callback.job_id,
        stage: completionStage,
        failure_code: attemptFailureCode,
      }));
    }
${failureMarker}`);
    patchedIndexSource = source;
    return source;
  };

  await build({
    entryPoints: [join(workerRoot, "src/index.ts")],
    outfile: bundlePath,
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    external: ["cloudflare:workers", "./wasm/fusou_tlsn_verifier_bg.wasm"],
    loader: { ".txt": "text" },
    logLevel: "silent",
    plugins: [{
      name: "temporary-production-queue-trust-inputs",
      setup(builder) {
        builder.onResolve({ filter: /tlsn-origin-inventory\.json\.txt$/ }, () => ({
          path: "origin-inventory",
          namespace: "production-trust-fixture",
        }));
        builder.onResolve({ filter: /tlsn-target-approval\.json\.txt$/ }, () => ({
          path: "target-approval",
          namespace: "production-trust-fixture",
        }));
        builder.onLoad({ filter: /.*/, namespace: "production-trust-fixture" }, (args) => ({
          contents: args.path === "origin-inventory" ? inventoryRaw : approvalRaw,
          loader: "text",
        }));
        builder.onLoad({ filter: /\/src\/index\.ts$/ }, async (args) => ({
          contents: await patchWorkerSource(args.path),
          resolveDir: dirname(args.path),
          loader: "ts",
        }));
      },
    }],
  });
  await build({
    entryPoints: [dispatcherSourcePath],
    outfile: dispatcherPath,
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    external: ["cloudflare:workers", "./wasm/fusou_tlsn_verifier_bg.wasm"],
    logLevel: "silent",
  });
  const wasmPath = join(workerRoot, "src/wasm/fusou_tlsn_verifier_bg.wasm");
  const wasmModule = {
    type: "CompiledWasm",
    path: "wasm/fusou_tlsn_verifier_bg.wasm",
    contents: await readFile(wasmPath),
  };
  const workerModules = [
    { type: "ESModule", path: bundlePath, contents: await readFile(bundlePath, "utf8") },
    wasmModule,
  ];
  const dispatcherModules = [
    { type: "ESModule", path: dispatcherPath, contents: await readFile(dispatcherPath, "utf8") },
    wasmModule,
  ];
  return {
    runtimeRoot,
    workerModules,
    dispatcherModules,
    dispatchToken,
    workerSourcePatched: typeof patchedIndexSource === "string",
    wasmSha256: sha256(await readFile(wasmPath)),
  };
}

async function startRuntime(
  run,
  serviceCertificate,
  {
    httpsListener = false,
    adminToken: suppliedAdminToken,
    queueBarrier: suppliedQueueBarrier,
  } = {},
) {
  const config = await readJson(join(run, "local-test-config.json"));
  const workerEnvironment = parseEnvFile(await readFile(join(run, "worker.env"), "utf8"));
  const trustSummary = await readJson(join(run, "production-trust-summary.json"));
  const syntheticTrustRootEnabled =
    workerEnvironment.TLSN_LOCAL_PRODUCTION_QUEUE_TEST_SYNTHETIC_TRUST_ROOT === "true";
  if (
    workerEnvironment.TLSN_ENVIRONMENT !== "production" ||
    workerEnvironment.TLSN_DEPLOYMENT_ROLE !== "production" ||
    workerEnvironment.TLSN_PRODUCTION_EXECUTION_MODE !== "queue" ||
    syntheticTrustRootEnabled !== (workerEnvironment.TLSN_TRUST_ROOT_CERTIFICATE_DER !== undefined) ||
    workerEnvironment.TLSN_CANDIDATE_SERVER_IDENTITY !== undefined ||
    !["127.0.0.1", "localhost"].includes(new URL(config.worker_url).hostname)
  ) {
    throw new Error("local Production runtime must use the Queue role and the explicitly scoped trust fixture");
  }
  const workerUrl = new URL(config.worker_url);
  const workerPort = Number(workerUrl.port);
  const supabaseUrl = new URL(config.supabase_url);
  const archiveJwksRaw = await readFile(join(run, "archive-oidc-jwks.json"), "utf8").catch((error) => {
    if (error?.code === "ENOENT") return undefined;
    throw error;
  });
  const allowedOrigins = new Set([
    "https://supabase.fusou.test",
    "https://tlsn-web.fusou.test",
  ]);
  if (!["127.0.0.1", "localhost"].includes(supabaseUrl.hostname)) {
    throw new Error("Worker outbound Supabase relay must use the loopback Supabase project");
  }
  const bundle = await buildWorkerBundle(run);
  const configuredStateDirectory = process.env.FUSOU_LOCAL_TEST_QUEUE_STATE_DIRECTORY;
  const stateDirectory = configuredStateDirectory === undefined
    ? bundle.runtimeRoot
    : resolve(run, configuredStateDirectory);
  const relativeStateDirectory = relative(run, stateDirectory);
  if (
    !relativeStateDirectory ||
    relativeStateDirectory === ".." ||
    relativeStateDirectory.startsWith(`..${sep}`)
  ) {
    throw new Error("local Queue persistence directory must remain inside the private run directory");
  }
  await mkdir(stateDirectory, { recursive: true, mode: 0o700 });
  const bindings = {
    ...workerEnvironment,
    CF_VERSION_METADATA: { id: randomUUID(), tag: "local-queue", timestamp: new Date().toISOString() },
    TLSN_LOCAL_PRODUCTION_QUEUE_TEST_OBSERVATIONS: "true",
    TLSN_LOCAL_PRODUCTION_QUEUE_TEST_DELIVERY_MODE: "actual_queue",
    ...(archiveJwksRaw === undefined
      ? {}
      : { TLSN_LOCAL_PRODUCTION_QUEUE_TEST_ARCHIVE_OIDC_JWKS: archiveJwksRaw }),
    TLSN_LOCAL_PRODUCTION_QUEUE_BARRIER_ENABLED:
      process.env.FUSOU_LOCAL_PRODUCTION_QUEUE_LEASE_BARRIER === "true" ? "true" : "false",
  };
  const queueBarrier = suppliedQueueBarrier ?? createQueueBarrier();
  const adminToken = suppliedAdminToken ?? randomBytes(32).toString("base64url");
  const outboundService = (request) => {
    const url = new URL(request.url);
    if (url.href === GITHUB_OIDC_JWKS) {
      const response = archiveJwksRaw
        ? new Response(archiveJwksRaw, { status: 200, headers: { "content-type": "application/json" } })
        : new Response("local OIDC JWKS is not configured", { status: 503 });
      console.error(JSON.stringify({
        event: "local-production-oidc-jwks",
        configured: archiveJwksRaw !== undefined,
        status: response.status,
      }));
      return response;
    }
    if (url.hostname === "queue-barrier.invalid") {
      return fetch("http://127.0.0.1:19004/barrier/hold", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ job_id: url.searchParams.get("job_id") }),
      });
    }
    return outboundOverVerifiedTls(request, allowedOrigins, serviceCertificate);
  };
  const workerOptions = {
    name: workerName,
    rootPath: bundle.runtimeRoot,
    modules: bundle.workerModules,
    modulesRoot: bundle.runtimeRoot,
    compatibilityDate: "2026-09-07",
    compatibilityFlags: ["nodejs_compat"],
    bindings,
    unsafeEphemeralDurableObjects: false,
    durableObjects: {
      TLSN_BINDINGS: {
        className: "TlsnBindingAuthorityDurableObject",
        scriptName: workerName,
        unsafeUniqueKey: "fusou-tlsn-local-production-queue-v1",
        useSQLite: true,
      },
    },
    r2Buckets: {
      TLSN_PRESENTATIONS: "fusou-tlsn-local-production-queue-r2",
      TLSN_LOCAL_ARCHIVE_IDENTITY_COMPARISON: "fusou-tlsn-local-production-queue-archive-identity",
      TLSN_LOCAL_ARCHIVE_GZIP_COMPARISON: "fusou-tlsn-local-production-queue-archive-gzip",
      TLSN_LOCAL_ARCHIVE_DEFLATE_RAW_COMPARISON: "fusou-tlsn-local-production-queue-archive-deflate-raw",
    },
    queueProducers: { TLSN_VERIFICATION_QUEUE: queueName },
    queueConsumers: {
      [queueName]: {
        maxBatchSize: 10,
        maxBatchTimeout: 30,
        maxRetries: 3,
      },
    },
    serviceBindings: {
      TLSN_LOCAL_PRODUCTION_QUEUE_DISPATCHER: { name: dispatcherName },
    },
    outboundService,
  };
  const dispatcherOptions = {
    name: dispatcherName,
    rootPath: bundle.runtimeRoot,
    modules: bundle.dispatcherModules,
    modulesRoot: bundle.runtimeRoot,
    compatibilityDate: "2026-09-07",
    compatibilityFlags: ["nodejs_compat"],
    bindings: {
      ...bindings,
      TLSN_LOCAL_PRODUCTION_DISPATCH_TOKEN: bundle.dispatchToken,
      TLSN_LOCAL_PRODUCTION_QUEUE_TEST_DELIVERY_MODE: "controlled_dispatch",
    },
    durableObjects: {
      TLSN_BINDINGS: {
        className: "TlsnBindingAuthorityDurableObject",
        scriptName: workerName,
      },
    },
    r2Buckets: { TLSN_PRESENTATIONS: "fusou-tlsn-local-production-queue-r2" },
    outboundService,
  };
  const options = convertV4MiniflareOptions({
    rootPath: bundle.runtimeRoot,
    host: "127.0.0.1",
    port: workerPort,
    resourcePersistencePath: join(stateDirectory, "persistent"),
    isolatedResourcePersistencePath: join(stateDirectory, "isolated"),
    resourceTmpPath: join(stateDirectory, "resource-tmp"),
    telemetry: { enabled: false },
    ...(httpsListener
      ? {
        httpsKey: await readFile(join(run, "service-relay.key"), "utf8"),
        httpsCert: serviceCertificate.toString("utf8"),
      }
      : {}),
    workers: [workerOptions, dispatcherOptions],
  });
  const miniflare = new Miniflare(options);
  await miniflare.ready;
  const bindingsForAdmin = await miniflare.getBindings(workerName);
  if (
    !bindingsForAdmin.TLSN_VERIFICATION_QUEUE ||
    !bindingsForAdmin.TLSN_LOCAL_PRODUCTION_QUEUE_DISPATCHER
  ) {
    await miniflare.dispose();
    throw new Error("Miniflare did not create the Production Queue or test synchronization binding");
  }
  const queue = await miniflare.getQueueProducer("TLSN_VERIFICATION_QUEUE", workerName);
  const namespace = await miniflare.getDurableObjectNamespace("TLSN_BINDINGS", workerName);
  const bucket = await miniflare.getR2Bucket("TLSN_PRESENTATIONS", workerName);
  const identityArchiveBucket = await miniflare.getR2Bucket(
    "TLSN_LOCAL_ARCHIVE_IDENTITY_COMPARISON",
    workerName,
  );
  const gzipArchiveBucket = await miniflare.getR2Bucket(
    "TLSN_LOCAL_ARCHIVE_GZIP_COMPARISON",
    workerName,
  );
  const deflateRawArchiveBucket = await miniflare.getR2Bucket(
    "TLSN_LOCAL_ARCHIVE_DEFLATE_RAW_COMPARISON",
    workerName,
  );
  return {
    config,
    trustSummary,
    miniflare,
    queue,
    namespace,
    bucket,
    identityArchiveBucket,
    gzipArchiveBucket,
    deflateRawArchiveBucket,
    runtimeBundleBytes: Buffer.from(bundle.workerModules[0].contents, "utf8"),
    dispatcher: bindingsForAdmin.TLSN_LOCAL_PRODUCTION_QUEUE_DISPATCHER,
    barrier: queueBarrier,
    adminToken,
    dispatchToken: bundle.dispatchToken,
    wasmSha256: bundle.wasmSha256,
    serviceCertificate,
    archiveHttpsReady: httpsListener,
  };
}

async function readRequestBody(request, maximumBytes = 64 * 1024) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > maximumBytes) throw new Error("local harness request exceeded its body limit");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function secureEqual(left, right) {
  const actual = Buffer.from(left ?? "");
  const expected = Buffer.from(right ?? "");
  return actual.length === expected.length && actual.length > 0 && timingSafeEqual(actual, expected);
}

async function r2Objects(bucket) {
  const listing = await bucket.list({ prefix: "tlsn-verification/", limit: 1000 });
  const objects = [];
  for (const entry of listing.objects) {
    const object = await bucket.get(entry.key);
    if (!object) continue;
    const bytes = Buffer.from(await object.arrayBuffer());
    objects.push({
      key: entry.key,
      size: bytes.length,
      sha256: sha256(bytes),
    });
  }
  return objects.sort((left, right) => left.key.localeCompare(right.key));
}

async function inspectJob(runtime, input) {
  const stub = runtime.namespace.getByName(input.binding_id);
  const response = await stub.fetch("https://binding.internal/job", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      session_id: input.session_id,
      canonical_user_id: input.canonical_user_id,
      device_id: input.device_id,
      verification_job_id: input.job_id,
      now: Date.now(),
    }),
  });
  const authorityBody = await response.json();
  if (!response.ok || authorityBody?.ok !== true) throw new Error("Production Binding Authority lookup failed");
  const record = authorityBody.record;
  return {
    job_id: input.job_id,
    status: record.status,
    verification_failure_code: record.verification_failure_code ?? null,
    verification_attempt_id: record.verification_attempt_id ?? null,
    verification_lease_expires_at: record.verification_lease_expires_at ?? null,
    presentation_id: record.presentation_id ?? null,
    verification_input_key: record.verification_input_key ?? null,
    verification_result_key: record.verification_result_key ?? null,
    result_sha256: record.result_sha256 ?? null,
    result_object_key: record.result_object_key ?? null,
    objects: await r2Objects(runtime.bucket),
  };
}

function expectArchiveHttpRejection(response, status, code) {
  if (response.status !== status) {
    throw new Error(`archive HTTP negative case returned unexpected status ${response.status}`);
  }
  return response.arrayBuffer().then((bodyBuffer) => {
    let bodyBytes = new Uint8Array(bodyBuffer);
    const contentEncoding = response.headers.get("content-encoding")?.trim().toLowerCase();
    if (contentEncoding === "gzip") {
      bodyBytes = new Uint8Array(gunzipSync(bodyBytes, { maxOutputLength: 64 * 1024 }));
    } else if (contentEncoding !== null && contentEncoding !== undefined && contentEncoding !== "identity") {
      throw new Error(`archive HTTP negative case used an unsupported content encoding: ${contentEncoding}`);
    }
    let body;
    try {
      body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bodyBytes));
    } catch {
      throw new Error(`archive HTTP negative case returned a malformed response (${JSON.stringify({
        content_type: response.headers.get("content-type"),
        content_encoding: response.headers.get("content-encoding"),
        content_length: response.headers.get("content-length"),
        body_bytes: bodyBytes.byteLength,
        body_prefix_hex: Buffer.from(bodyBytes.subarray(0, 8)).toString("hex"),
      })})`);
    }
    if (body?.error !== code) throw new Error("archive HTTP negative case returned an unexpected error code");
  });
}

async function dispatchArchiveRequest(token, body, context, acceptEncoding) {
  const init = {
    method: "POST",
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      "Content-Type": "application/json",
      ...(acceptEncoding ? { "Accept-Encoding": acceptEncoding } : {}),
    },
    body: JSON.stringify(body),
  };
  if (context.miniflare) {
    try {
      return await context.miniflare.dispatchFetch(context.endpoint, init);
    } catch (error) {
      const cause = error instanceof Error && error.cause instanceof Error
        ? error.cause
        : undefined;
      const causeCode = cause && "code" in cause && typeof cause.code === "string"
        ? `, code ${cause.code}`
        : "";
      const detail = error instanceof Error
        ? `${error.name}: ${error.message}${cause ? `; cause ${cause.name}${causeCode}` : ""}`
        : "non-Error thrown";
      throw new Error(`local Miniflare Archive HTTP dispatch failed (${detail})`);
    }
  }
  const request = new Request(context.endpoint, init);
  return handleArchiveHttp(request, context, { verifyToken: context.verifyToken });
}

async function dispatchRawArchiveHttpRequest(token, body, context, acceptEncoding) {
  const endpoint = new URL(context.endpoint);
  let handlerError;
  const server = http.createServer((incoming, outgoing) => {
    void (async () => {
      if (incoming.method !== "POST" || incoming.url !== endpoint.pathname) {
        outgoing.writeHead(404, { "content-length": "0", connection: "close" }).end();
        return;
      }
      const requestHeaders = new Headers();
      for (const name of ["authorization", "content-type", "accept-encoding"]) {
        const value = incoming.headers[name];
        if (typeof value === "string") requestHeaders.set(name, value);
      }
      const requestBody = await readRequestBody(incoming, 4096);
      const handlerRequest = new Request(context.endpoint, {
        method: "POST",
        headers: requestHeaders,
        body: requestBody,
      });
      const response = await handleArchiveHttp(handlerRequest, context, {
        verifyToken: context.verifyToken,
      });
      const responseBody = Buffer.from(await response.arrayBuffer());
      const responseHeaders = new Headers(response.headers);
      responseHeaders.set("content-length", String(responseBody.byteLength));
      responseHeaders.set("connection", "close");
      outgoing.writeHead(response.status, Object.fromEntries(responseHeaders));
      outgoing.end(responseBody);
    })().catch((error) => {
      handlerError = error;
      if (!outgoing.headersSent) {
        outgoing.writeHead(500, { "content-length": "0", connection: "close" });
      }
      outgoing.end();
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("local Archive HTTP loopback did not bind a TCP port");
    }
    const requestBody = Buffer.from(JSON.stringify(body));
    const response = await new Promise((resolve, reject) => {
      const request = http.request({
        host: "127.0.0.1",
        port: address.port,
        path: endpoint.pathname,
        method: "POST",
        agent: false,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          "Content-Type": "application/json",
          ...(acceptEncoding ? { "Accept-Encoding": acceptEncoding } : {}),
          "Content-Length": requestBody.byteLength,
        },
      }, (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
        response.once("error", reject);
        response.once("end", () => {
          const headers = new Headers();
          for (const [name, value] of Object.entries(response.headers)) {
            if (typeof value === "string") headers.set(name, value);
            else if (Array.isArray(value)) headers.set(name, value.join(", "));
          }
          resolve(new Response(Buffer.concat(chunks), {
            status: response.statusCode ?? 500,
            headers,
          }));
        });
      });
      request.once("error", reject);
      request.end(requestBody);
    });
    if (handlerError) {
      throw new Error(`local raw Archive HTTP handler failed (${handlerError instanceof Error ? handlerError.message : "unknown error"})`);
    }
    return response;
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

async function dispatchWorkerArchiveHttpRequest(token, body, context) {
  const endpoint = new URL(context.endpoint);
  const requestBody = Buffer.from(JSON.stringify(body));
  const startedAt = performance.now();
  const raw = await new Promise((resolve, reject) => {
    const request = https.request({
      hostname: "127.0.0.1",
      port: context.listenerPort,
      servername: endpoint.hostname,
      path: `${endpoint.pathname}${endpoint.search}`,
      method: "POST",
      agent: context.agent,
      rejectUnauthorized: true,
      headers: {
        Host: endpoint.host,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        "Content-Type": "application/json",
        "Accept-Encoding": "gzip",
        "Content-Length": requestBody.byteLength,
      },
    }, (response) => {
      const chunks = [];
      let receivedBytes = 0;
      response.on("data", (chunk) => {
        receivedBytes += chunk.byteLength;
        if (receivedBytes > 16 * 1024 * 1024) {
          response.destroy(new Error("Archive HTTP response exceeds the local measurement limit"));
          return;
        }
        chunks.push(Buffer.from(chunk));
      });
      response.once("error", reject);
      response.once("end", () => {
        const headers = new Headers();
        for (const [name, value] of Object.entries(response.headers)) {
          if (typeof value === "string") headers.set(name, value);
          else if (Array.isArray(value)) headers.set(name, value.join(", "));
        }
        const wireBody = Buffer.concat(chunks);
        const contentLength = headers.get("content-length");
        if (
          contentLength !== null &&
          (!/^(0|[1-9]\d*)$/.test(contentLength) ||
            Number(contentLength) !== wireBody.byteLength)
        ) {
          reject(new Error("raw Worker Archive HTTP body length differs from Content-Length"));
          return;
        }
        resolve({
          status: response.statusCode ?? 500,
          headers,
          wireBody,
          duration_ms: performance.now() - startedAt,
          socket_reused: request.reusedSocket,
        });
      });
    });
    request.once("error", reject);
    request.end(requestBody);
  });
  return raw;
}

function archiveListenerR2Metrics(response) {
  const integerHeader = (name) => {
    const value = response.headers.get(name);
    if (value === null || !/^(0|[1-9]\d*)$/.test(value) || !Number.isSafeInteger(Number(value))) {
      throw new Error(`actual Worker Archive HTTP response omitted valid ${name}`);
    }
    return Number(value);
  };
  const durationHeader = (name) => {
    const value = response.headers.get(name);
    if (value === null || !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value) || !Number.isFinite(Number(value))) {
      throw new Error(`actual Worker Archive HTTP response omitted valid ${name}`);
    }
    return Number(value);
  };
  return {
    get_requests: integerHeader("x-fusou-local-r2-get-requests"),
    bytes_read: integerHeader("x-fusou-local-r2-bytes-read"),
    get_duration_ms: durationHeader("x-fusou-local-r2-get-duration-ms"),
    array_buffer_duration_ms: durationHeader("x-fusou-local-r2-array-buffer-duration-ms"),
  };
}

function assertHeldPresentationMatchesCatalog(held, expectedCatalog, expectedSessionId) {
  if (
    !held ||
    !(held.bytes instanceof Uint8Array) ||
    !held.catalog ||
    held.catalog.session_id !== expectedSessionId ||
    expectedCatalog.session_id !== expectedSessionId ||
    canonicalJson(held.catalog) !== canonicalJson(expectedCatalog)
  ) {
    throw new Error("held Presentation Session, catalog generation, or object metadata differs");
  }
  const presentation = expectedCatalog.objects?.presentation;
  if (
    !presentation ||
    held.bytes.byteLength !== presentation.byte_length ||
    sha256(held.bytes) !== presentation.sha256
  ) {
    throw new Error("held Presentation bytes differ from the catalog-fixed digest or length");
  }
}

function verifyHeldPresentationMismatchRejections(held, expectedCatalog, expectedSessionId) {
  const otherSession = {
    ...held,
    catalog: { ...held.catalog, session_id: randomUUID() },
  };
  const otherGenerationCatalog = JSON.parse(JSON.stringify(held.catalog));
  otherGenerationCatalog.objects.presentation.version_id += "-other-generation";
  const otherGeneration = { ...held, catalog: otherGenerationCatalog };
  const otherDigestCatalog = JSON.parse(JSON.stringify(held.catalog));
  const currentDigest = otherDigestCatalog.objects.presentation.sha256;
  otherDigestCatalog.objects.presentation.sha256 =
    `${currentDigest.startsWith("A") ? "B" : "A"}${currentDigest.slice(1)}`;
  const otherDigest = { ...held, catalog: otherDigestCatalog };
  const changedBytes = Buffer.from(held.bytes);
  changedBytes[0] ^= 0x01;
  const variants = {
    different_session: otherSession,
    different_generation: otherGeneration,
    different_digest: otherDigest,
    changed_presentation_bytes: { ...held, bytes: changedBytes },
  };
  const rejected = {};
  for (const [name, candidate] of Object.entries(variants)) {
    try {
      assertHeldPresentationMatchesCatalog(candidate, expectedCatalog, expectedSessionId);
      rejected[name] = false;
    } catch {
      rejected[name] = true;
    }
  }
  if (Object.values(rejected).some((value) => value !== true)) {
    throw new Error("held Presentation mismatch checks accepted an unrelated Session, generation, digest, or byte sequence");
  }
  return rejected;
}

async function measureArchiveHttpListener({
  run,
  runtime,
  archiveConfig,
  archiveContext,
  expected,
  catalog,
  catalogRecord,
  token,
  wrongAudienceToken,
  originalPresentation,
  originalResult,
  resultVerificationConfig,
  session,
  identity,
  trust,
  usageCondition = "both",
  trialCount = 3,
  fixtureProfile = "unspecified",
}) {
  const usageConditions = new Set([
    "both",
    "result-with-held-presentation",
    "result-without-presentation",
  ]);
  if (!usageConditions.has(usageCondition)) {
    throw new Error("Archive HTTP usage condition is unsupported");
  }
  if (!Number.isSafeInteger(trialCount) || trialCount < 1 || trialCount > 10) {
    throw new Error("Archive HTTP trial count must be between 1 and 10");
  }
  if (!["repeated", "structured", "lower-compressibility", "unspecified"].includes(fixtureProfile)) {
    throw new Error("Archive HTTP fixture profile is unsupported");
  }
  if (!runtime.archiveHttpsReady || !runtime.serviceCertificate) {
    throw new Error("actual Worker Archive HTTP listener is not running with the local TLS certificate");
  }
  const endpoint = new URL(archiveConfig.endpoint);
  const listenerPort = Number(new URL(runtime.config.worker_url).port);
  if (
    endpoint.protocol !== "https:" ||
    endpoint.hostname !== "archive.fusou.test" ||
    !Number.isSafeInteger(listenerPort) ||
    listenerPort < 1
  ) {
    throw new Error("actual Worker Archive HTTP listener does not match the pinned local endpoint");
  }
  const artifactWasmSha256 = sha256(await readFile(
    join(workerRoot, "src/wasm/fusou_tlsn_verifier_bg.wasm"),
  ));
  if (
    runtime.wasmSha256 !== artifactWasmSha256 ||
    runtime.trustSummary.source_commit_sha !== catalog.source_sha
  ) {
    throw new Error("actual Worker WASM or source commit differs from the artifact and DO catalog pins");
  }
  const makeAgent = () => new https.Agent({
    keepAlive: true,
    maxSockets: 1,
    ca: runtime.serviceCertificate,
    rejectUnauthorized: true,
  });
  const probeAgent = makeAgent();
  const probeContext = { endpoint: archiveConfig.endpoint, listenerPort, agent: probeAgent };
  const probeRequest = archiveReadRequest(archiveContext, expected, "presentation");
  const probeRejections = {};
  const verifyRejection = async (name, rawResponse, status, code) => {
    const response = new Response(rawResponse.wireBody, {
      status: rawResponse.status,
      headers: rawResponse.headers,
    });
    await expectArchiveHttpRejection(response, status, code);
    const r2 = archiveListenerR2Metrics(rawResponse);
    if (r2.get_requests !== 0 || r2.bytes_read !== 0) {
      throw new Error(`rejected actual Worker Archive HTTP request ${name} accessed R2`);
    }
    probeRejections[name] = {
      status,
      error: code,
      response_body_bytes: rawResponse.wireBody.byteLength,
      r2_get_requests: r2.get_requests,
      r2_bytes_read: r2.bytes_read,
      evidence_returned: false,
    };
  };
  try {
    await verifyRejection(
      "missing-token",
      await dispatchWorkerArchiveHttpRequest(undefined, probeRequest, probeContext),
      401,
      "ARCHIVE_OIDC_TOKEN_MISSING",
    );
    await verifyRejection(
      "wrong-audience",
      await dispatchWorkerArchiveHttpRequest(wrongAudienceToken, probeRequest, probeContext),
      401,
      "ARCHIVE_OIDC_VERIFICATION_FAILED",
    );
    const invalidRequest = {
      ...archiveReadRequest(archiveContext, expected, "result", "range-reference"),
      result_representation: "unsupported",
    };
    await verifyRejection(
      "unsupported-result-representation",
      await dispatchWorkerArchiveHttpRequest(token, invalidRequest, probeContext),
      400,
      "ARCHIVE_HTTP_REQUEST_INVALID",
    );
  } finally {
    probeAgent.destroy();
  }

  const trialOrder = Array.from({ length: trialCount }, (_, index) =>
    index % 2 === 0
      ? ["canonical-gzip", "result-reference-gzip"]
      : ["result-reference-gzip", "canonical-gzip"],
  );
  const agents = {
    "canonical-gzip": makeAgent(),
    "result-reference-gzip": makeAgent(),
  };
  const methodSamples = {
    "canonical-gzip": [],
    "result-reference-gzip": [],
  };
  let representativePresentationWireBody;
  const requestRecord = (role, representation, read) => {
    const { response, expandedBody, r2, timings } = read;
    const contentLengthHeader = response.headers.get("content-length");
    const contentLengthBytes = contentLengthHeader === null ? null : Number(contentLengthHeader);
    const contentLengthMatches = contentLengthBytes === null
      ? null
      : contentLengthBytes === response.wireBody.byteLength;
    return {
      role,
      representation,
      status: contentLengthMatches === false ? "FAIL" : "PASS",
      http_status: response.status,
      content_encoding: response.headers.get("content-encoding"),
      content_length_bytes: contentLengthBytes,
      content_length_matches: contentLengthMatches,
      wire_body_bytes: response.wireBody.byteLength,
      expanded_response_body_bytes: expandedBody.byteLength,
      r2_get_requests: r2.get_requests,
      r2_physical_bytes_read: r2.bytes_read,
      r2_get_duration_ms: r2.get_duration_ms,
      r2_array_buffer_duration_ms: r2.array_buffer_duration_ms,
      http_request_ms: timings.http_request_ms,
      gzip_expansion_ms: timings.gzip_expansion_ms,
      response_contract_ms: timings.response_contract_ms,
      socket_reused: response.socket_reused,
    };
  };
  const assertResponseHeaders = (response) => {
    if (
      response.status !== 200 ||
      response.headers.get("content-encoding") !== "gzip" ||
      response.headers.get("cache-control") !== "no-store" ||
      !response.headers.get("vary")?.toLowerCase().includes("accept-encoding")
    ) {
      throw new Error("actual Worker Archive HTTP response violated the gzip/no-store contract");
    }
  };
  const readCanonical = async (role, request, requestMethod, r2Reads, agentOverride) => {
    const httpStartedAt = performance.now();
    const response = await dispatchWorkerArchiveHttpRequest(token, request, {
      endpoint: archiveConfig.endpoint,
      listenerPort,
      agent: agentOverride ?? agents[requestMethod],
    });
    const httpRequestMs = performance.now() - httpStartedAt;
    assertResponseHeaders(response);
    if (role === "presentation") {
      representativePresentationWireBody ??= Buffer.from(response.wireBody);
    }
    const r2 = archiveListenerR2Metrics(response);
    r2Reads.push(r2);
    const expansionStartedAt = performance.now();
    const expandedBody = gunzipSync(response.wireBody, {
      maxOutputLength: 16 * 1024 * 1024,
    });
    const gzipExpansionMs = performance.now() - expansionStartedAt;
    const verifyStartedAt = performance.now();
    const restored = await verifyArchiveHttpResponse(expandedBody, {
      spec: { policy: archiveConfig.policy, policy_sha256: archiveConfig.policy_sha256 },
      policy: archiveConfig.policy,
      request,
      expected,
      nowMs: Date.now(),
    });
    if (canonicalJson(restored.catalog) !== canonicalJson(catalog)) {
      throw new Error(`actual Worker ${role} response changed the authorized Durable Object catalog`);
    }
    const responseContractMs = performance.now() - verifyStartedAt;
    return {
      response,
      expandedBody,
      restoredBytes: Buffer.isBuffer(restored.bytes) ? restored.bytes : Buffer.from(restored.bytes),
      catalog: restored.catalog,
      r2,
      timings: {
        http_request_ms: httpRequestMs,
        gzip_expansion_ms: gzipExpansionMs,
        response_contract_ms: responseContractMs,
      },
    };
  };
  const readResultReference = async (request, r2Reads) => {
    const httpStartedAt = performance.now();
    const response = await dispatchWorkerArchiveHttpRequest(token, request, {
      endpoint: archiveConfig.endpoint,
      listenerPort,
      agent: agents["result-reference-gzip"],
    });
    const httpRequestMs = performance.now() - httpStartedAt;
    assertResponseHeaders(response);
    const r2 = archiveListenerR2Metrics(response);
    r2Reads.push(r2);
    const expansionStartedAt = performance.now();
    const expandedBody = gunzipSync(response.wireBody, {
      maxOutputLength: 16 * 1024 * 1024,
    });
    const gzipExpansionMs = performance.now() - expansionStartedAt;
    const verifyStartedAt = performance.now();
    const restored = await verifyArchiveHttpResultRangeReferenceResponse(expandedBody, {
      spec: { policy: archiveConfig.policy, policy_sha256: archiveConfig.policy_sha256 },
      policy: archiveConfig.policy,
      request,
      expected,
      nowMs: Date.now(),
    });
    if (canonicalJson(restored.catalog) !== canonicalJson(catalog)) {
      throw new Error("actual Worker Result-reference response changed the authorized Durable Object catalog");
    }
    const responseContractMs = performance.now() - verifyStartedAt;
    return {
      response,
      expandedBody,
      referenceBytes: restored.referenceBytes,
      catalog: restored.catalog,
      r2,
      timings: {
        http_request_ms: httpRequestMs,
        gzip_expansion_ms: gzipExpansionMs,
        response_contract_ms: responseContractMs,
      },
    };
  };
  let heldPresentation;
  let heldPresentationPreparation;
  if (usageCondition === "result-with-held-presentation") {
    const preparationStartedAt = performance.now();
    const preparationR2Reads = [];
    const preparationAgent = makeAgent();
    try {
      const request = archiveReadRequest(archiveContext, expected, "presentation");
      const read = await readCanonical(
        "presentation",
        request,
        "canonical-gzip",
        preparationR2Reads,
        preparationAgent,
      );
      heldPresentation = { bytes: read.restoredBytes, catalog: read.catalog };
      assertHeldPresentationMatchesCatalog(heldPresentation, catalog, session.session_id);
      if (!heldPresentation.bytes.equals(Buffer.from(originalPresentation))) {
        throw new Error("preloaded Presentation differs from the original catalog-fixed bytes");
      }
      const presentationPath = join(run, `archive-held-presentation-${catalog.objects.presentation.sha256}.bin`);
      await writePrivateFile(presentationPath, heldPresentation.bytes);
      const cliStartedAt = performance.now();
      const independent = await runIndependentRequireInfoCli(
        presentationPath,
        run,
        resultVerificationConfig,
        session,
        identity,
        trust,
      );
      const cliDurationMs = performance.now() - cliStartedAt;
      if (independent.presentationSha256 !== catalog.objects.presentation.sha256) {
        throw new Error("preloaded Presentation did not pass the independent CLI digest check");
      }
      heldPresentation.path = presentationPath;
      heldPresentationPreparation = {
        status: "PASS",
        excluded_from_trial_timing: true,
        setup_duration_ms: performance.now() - preparationStartedAt,
        independent_cli_ms: cliDurationMs,
        request: requestRecord("presentation", "canonical-gzip", read),
        session_generation_digest_binding: "VERIFIED",
        mismatches_rejected: verifyHeldPresentationMismatchRejections(
          heldPresentation,
          catalog,
          session.session_id,
        ),
      };
    } finally {
      preparationAgent.destroy();
    }
  }
  let executionOrder = 0;
  const runSample = async (method, trialIndex) => {
    let startedAt;
    const startTiming = () => {
      if (startedAt === undefined) startedAt = performance.now();
    };
    const r2Reads = [];
    const requests = [];
    let activeStage = "result_http";
    let pendingRequestRole;
    let presentation;
    let presentationPath;
    let temporaryPresentationPath = false;
    let presentationRead;
    let resultRead;
    let resultReference;
    let resultBytes;
    let resultRetrievalMs = 0;
    let presentationFileWriteMs = 0;
    let independentCliMs = 0;
    let resultReferenceRestoreMs = 0;
    let signatureReceiptSessionVerifyMs = 0;
    let status = "PASS";
    const currentExecutionOrder = executionOrder++;
    const recordRequest = (role, representation, read) => {
      const record = requestRecord(role, representation, read);
      requests.push(record);
      pendingRequestRole = undefined;
      if (record.content_length_matches === false) {
        throw new Error(`${role} Content-Length did not match the received raw HTTP body`);
      }
      return record;
    };
    const writeTrialPresentation = async (bytes) => {
      const writeStartedAt = performance.now();
      presentationPath = join(
        run,
        `archive-readback-${usageCondition}-${method}-${trialIndex + 1}-${currentExecutionOrder}.bin`,
      );
      await writePrivateFile(presentationPath, bytes);
      temporaryPresentationPath = true;
      presentationFileWriteMs = performance.now() - writeStartedAt;
    };
    const presentationRequest = archiveReadRequest(archiveContext, expected, "presentation");
    const resultRequest = method === "canonical-gzip"
      ? archiveReadRequest(archiveContext, expected, "result")
      : archiveReadRequest(archiveContext, expected, "result", "range-reference");
    let independent;
    try {
      if (usageCondition === "both") {
        activeStage = "presentation_http";
        pendingRequestRole = "presentation";
        startTiming();
        presentationRead = await readCanonical(
          "presentation",
          presentationRequest,
          method,
          r2Reads,
        );
        recordRequest("presentation", "canonical-gzip", presentationRead);
        presentation = presentationRead.restoredBytes;
        assertHeldPresentationMatchesCatalog(
          { bytes: presentation, catalog: presentationRead.catalog },
          catalog,
          session.session_id,
        );
        if (!presentation.equals(Buffer.from(originalPresentation))) {
          throw new Error("actual Worker Presentation readback differs from the exact original bytes");
        }
        activeStage = "presentation_file_write";
        await writeTrialPresentation(presentation);
      } else if (usageCondition === "result-with-held-presentation") {
        assertHeldPresentationMatchesCatalog(heldPresentation, catalog, session.session_id);
        presentation = heldPresentation.bytes;
        presentationPath = heldPresentation.path;
      }

      activeStage = "result_http";
      pendingRequestRole = "result";
      startTiming();
      const resultStartedAt = performance.now();
      const resultPromise = method === "canonical-gzip"
        ? readCanonical("result", resultRequest, method, r2Reads)
        : readResultReference(resultRequest, r2Reads);
      const timedResultPromise = resultPromise.then((read) => {
        resultRetrievalMs = performance.now() - resultStartedAt;
        return read;
      });
      const resultOutcomePromise = timedResultPromise.then(
        (read) => ({ ok: true, read }),
        (error) => ({ ok: false, error }),
      );
      if (usageCondition === "result-without-presentation") {
        const resultOutcome = await resultOutcomePromise;
        if (!resultOutcome.ok) {
          activeStage = "result_http";
          throw resultOutcome.error;
        }
        if (method === "canonical-gzip") {
          resultRead = resultOutcome.read;
          recordRequest("result", "canonical-gzip", resultRead);
          resultBytes = resultRead.restoredBytes;
        } else {
          resultReference = resultOutcome.read;
          recordRequest("result", "range-reference-gzip", resultReference);
        }
      } else {
        activeStage = "result_http_and_independent_cli";
        const cliStartedAt = performance.now();
        const cliPromise = runIndependentRequireInfoCli(
          presentationPath,
          run,
          resultVerificationConfig,
          session,
          identity,
          trust,
        ).then((value) => {
          independentCliMs = performance.now() - cliStartedAt;
          return value;
        });
        const cliOutcomePromise = cliPromise.then(
          (value) => ({ ok: true, value }),
          (error) => ({ ok: false, error }),
        );
        const [resultOutcome, cliOutcome] = await Promise.all([
          resultOutcomePromise,
          cliOutcomePromise,
        ]);
        if (resultOutcome.ok) {
          activeStage = "result_http";
          if (method === "canonical-gzip") {
            resultRead = resultOutcome.read;
            recordRequest("result", "canonical-gzip", resultRead);
            resultBytes = resultRead.restoredBytes;
          } else {
            resultReference = resultOutcome.read;
            recordRequest("result", "range-reference-gzip", resultReference);
          }
        }
        if (cliOutcome.ok) independent = cliOutcome.value;
        if (!resultOutcome.ok) {
          activeStage = "result_http";
          throw resultOutcome.error;
        }
        if (!cliOutcome.ok) {
          activeStage = "independent_cli";
          throw cliOutcome.error;
        }
      }

      if (usageCondition === "result-without-presentation") {
        activeStage = "presentation_http";
        pendingRequestRole = "presentation";
        presentationRead = await readCanonical(
          "presentation",
          presentationRequest,
          method,
          r2Reads,
        );
        recordRequest("presentation", "canonical-gzip", presentationRead);
        presentation = presentationRead.restoredBytes;
        assertHeldPresentationMatchesCatalog(
          { bytes: presentation, catalog: presentationRead.catalog },
          catalog,
          session.session_id,
        );
        if (!presentation.equals(Buffer.from(originalPresentation))) {
          throw new Error("actual Worker Presentation readback differs from the exact original bytes");
        }
      }
      if (!presentationPath) {
        activeStage = "presentation_file_write";
        await writeTrialPresentation(presentation);
      }
      if (usageCondition === "result-without-presentation") {
        activeStage = "independent_cli";
        const cliStartedAt = performance.now();
        independent = await runIndependentRequireInfoCli(
          presentationPath,
          run,
          resultVerificationConfig,
          session,
          identity,
          trust,
        );
        independentCliMs = performance.now() - cliStartedAt;
      }

      activeStage = "result_reference_restore";
      if (method === "result-reference-gzip") {
        const restoreStartedAt = performance.now();
        resultBytes = Buffer.from(await restoreArchivedResultRangeReference({
          referenceBytes: resultReference.referenceBytes,
          presentationBytes: presentation,
          unsignedResultCanonicalJson: independent.unsignedResultCanonicalJson,
          expectedPresentationSha256: catalog.objects.presentation.sha256,
          expectedResultSha256: catalog.objects.result.sha256,
          expectedResultByteLength: catalog.objects.result.byte_length,
          attachResultSignature: (unsignedJson, signatureBytes) =>
            attach_verifier_result_signature(unsignedJson, signatureBytes),
        }));
        resultReferenceRestoreMs = performance.now() - restoreStartedAt;
      }

      activeStage = "signature_receipt_session_verification";
      const verificationStartedAt = performance.now();
      if (
        presentation.byteLength !== catalog.objects.presentation.byte_length ||
        sha256(presentation) !== catalog.objects.presentation.sha256 ||
        !presentation.equals(Buffer.from(originalPresentation)) ||
        resultBytes.byteLength !== catalog.objects.result.byte_length ||
        sha256(resultBytes) !== catalog.objects.result.sha256 ||
        !resultBytes.equals(Buffer.from(originalResult))
      ) {
        throw new Error("Archive HTTP readback did not match both exact catalog-fixed canonical byte sequences");
      }
      const verifiedMemberId = verifyArchivedResult(
        resultBytes,
        presentation,
        resultVerificationConfig,
        session,
        identity,
        catalogRecord,
      );
      if (verifiedMemberId !== independent.memberId) {
        throw new Error("Archive HTTP Result and independent CLI verification returned different member IDs");
      }
      signatureReceiptSessionVerifyMs = performance.now() - verificationStartedAt;
    } catch (error) {
      status = "FAIL";
      if (pendingRequestRole) {
        requests.push({
          role: pendingRequestRole,
          representation: pendingRequestRole === "presentation" ? "canonical-gzip" : method,
          status: "FAILED",
          measurements_available: false,
        });
      }
      console.error(JSON.stringify({
        event: "archive-readback-trial-failed",
        fixture_profile: fixtureProfile,
        usage_condition: usageCondition,
        method,
        trial: trialIndex + 1,
        stage: activeStage,
        error_name: error instanceof Error ? error.name : "UnknownError",
      }));
    } finally {
      if (temporaryPresentationPath && presentationPath) {
        await unlink(presentationPath).catch((error) => {
          if (error?.code !== "ENOENT") throw error;
        });
      }
    }
    const successfulRequests = requests.filter((request) => request.status === "PASS");
    const sumObserved = (field) => requests.length > 0 && successfulRequests.length === requests.length
      ? successfulRequests.reduce((total, request) => total + request[field], 0)
      : null;
    const durationMs = startedAt === undefined ? null : performance.now() - startedAt;
    return {
      fixture_profile: fixtureProfile,
      usage_condition: usageCondition,
      method,
      trial: trialIndex + 1,
      execution_order: currentExecutionOrder + 1,
      phase: trialIndex === 0 ? "initial" : "warmed",
      connection_reuse_condition: "one keep-alive HTTPS agent per method, maxSockets=1, methods interleaved",
      worker_restarted_before_trial: false,
      independent_cli_overlapped_result_request: usageCondition !== "result-without-presentation",
      status,
      failure_stage: status === "PASS" ? null : activeStage,
      result_response_retrieval_ms: resultRetrievalMs,
      presentation_file_write_ms: presentationFileWriteMs,
      independent_cli_ms: independentCliMs,
      result_reference_restore_ms: resultReferenceRestoreMs,
      signature_receipt_session_verify_ms: signatureReceiptSessionVerifyMs,
      total_duration_ms: durationMs,
      requests,
      request_order: requests.map((request) => request.role),
      objects_not_requested: usageCondition === "result-with-held-presentation"
        ? { presentation: "verified catalog-bound Presentation was retained before each trial" }
        : {},
      total: {
        http_requests: requests.length,
        wire_body_bytes: sumObserved("wire_body_bytes"),
        expanded_response_body_bytes: sumObserved("expanded_response_body_bytes"),
        r2_get_requests: sumObserved("r2_get_requests"),
        r2_physical_bytes_read: sumObserved("r2_physical_bytes_read"),
        r2_get_duration_ms: sumObserved("r2_get_duration_ms"),
        r2_array_buffer_duration_ms: sumObserved("r2_array_buffer_duration_ms"),
      },
      presentation_object_byte_length: catalog.objects.presentation.byte_length,
      presentation_object_sha256: catalog.objects.presentation.sha256,
      signed_result_byte_length: catalog.objects.result.byte_length,
      signed_result_sha256: catalog.objects.result.sha256,
      exact_presentation_and_signed_result_bytes: status === "PASS",
      signature_consume_receipt_session_binding: status === "PASS" ? "VERIFIED" : "NOT_VERIFIED",
      independent_cli: independent ? "VERIFIED" : "NOT_VERIFIED",
      cli_invocations: independent ? 1 : 0,
      member_id_matches: status === "PASS",
    };
  };
  try {
    for (let trialIndex = 0; trialIndex < trialOrder.length; trialIndex += 1) {
      for (const method of trialOrder[trialIndex]) {
        methodSamples[method].push(await runSample(method, trialIndex));
      }
    }
    if (!representativePresentationWireBody) {
      throw new Error("actual Worker Archive HTTP measurement did not capture a Presentation body");
    }
    const firstSuccess = [
      ...methodSamples["canonical-gzip"],
      ...methodSamples["result-reference-gzip"],
    ].find((sample) => sample.status === "PASS");
    const presentationExpandedBytes =
      firstSuccess?.requests.find((request) => request.role === "presentation")?.expanded_response_body_bytes ??
      heldPresentationPreparation?.request.expanded_response_body_bytes;
    if (!presentationExpandedBytes) {
      throw new Error("no verified Presentation response was available for bounded gzip negative checks");
    }
    let truncatedGzipRejected = false;
    let corruptGzipRejected = false;
    let expansionLimitRejected = false;
    try {
      gunzipSync(representativePresentationWireBody.subarray(0, -1), {
        maxOutputLength: 16 * 1024 * 1024,
      });
    } catch {
      truncatedGzipRejected = true;
    }
    try {
      const corrupt = Buffer.from(representativePresentationWireBody);
      corrupt[corrupt.length - 1] ^= 1;
      gunzipSync(corrupt, { maxOutputLength: 16 * 1024 * 1024 });
    } catch {
      corruptGzipRejected = true;
    }
    try {
      gunzipSync(representativePresentationWireBody, {
        maxOutputLength: presentationExpandedBytes - 1,
      });
    } catch {
      expansionLimitRejected = true;
    }
    if (!truncatedGzipRejected || !corruptGzipRejected || !expansionLimitRejected) {
      throw new Error("bounded client-side Archive HTTP gzip reader accepted a malformed or oversized body");
    }
    const summarize = (samples) => {
      const median = (values) => {
        if (values.length === 0) return null;
        const sorted = [...values].sort((left, right) => left - right);
        const middle = Math.floor(sorted.length / 2);
        return sorted.length % 2 === 0
          ? (sorted[middle - 1] + sorted[middle]) / 2
          : sorted[middle];
      };
      const successful = samples.filter((sample) => sample.status === "PASS");
      const warmed = successful.filter((sample) => sample.phase === "warmed");
      const summarizeRequests = (role) => {
        const attemptedRecords = samples.flatMap((sample) =>
          sample.requests.filter((request) => request.role === role),
        );
        const records = attemptedRecords.filter((request) => request.status === "PASS");
        return {
          attempt_count: attemptedRecords.length,
          request_count: records.length,
          failed_request_count: attemptedRecords.length - records.length,
          initial_wire_body_bytes: records.find((request) => request.role === role)?.wire_body_bytes ?? null,
          warmed_wire_body_bytes_median: median(records.slice(1).map((request) => request.wire_body_bytes)),
          max_wire_body_bytes: records.length
            ? Math.max(...records.map((request) => request.wire_body_bytes))
            : null,
          initial_expanded_response_body_bytes:
            records.find((request) => request.role === role)?.expanded_response_body_bytes ?? null,
          content_length_matches_all: attemptedRecords.length > 0 &&
            attemptedRecords.every((request) =>
              request.status !== "FAILED" && request.content_length_matches !== false,
            ),
          median_http_request_ms: median(records.map((request) => request.http_request_ms)),
          max_http_request_ms: records.length
            ? Math.max(...records.map((request) => request.http_request_ms))
            : null,
          r2_get_requests_total: records.reduce((total, request) => total + request.r2_get_requests, 0),
          r2_physical_bytes_read_total: records.reduce(
            (total, request) => total + request.r2_physical_bytes_read,
            0,
          ),
        };
      };
      const initial = samples.find((sample) => sample.trial === 1);
      return {
        samples: samples.length,
        success_count: successful.length,
        failure_count: samples.length - successful.length,
        initial_total_ms: initial?.total_duration_ms ?? null,
        warmed_total_median_ms: median(warmed.map((sample) => sample.total_duration_ms)),
        warmed_total_max_ms: samples.some((sample) => sample.phase === "warmed")
          ? Math.max(...samples
            .filter((sample) => sample.phase === "warmed")
            .map((sample) => sample.total_duration_ms))
          : null,
        all_trial_max_ms: samples.length
          ? Math.max(...samples.map((sample) => sample.total_duration_ms))
          : null,
        initial_result_response_retrieval_ms:
          initial?.result_response_retrieval_ms ?? null,
        warmed_result_response_retrieval_median_ms: median(
          warmed.map((sample) => sample.result_response_retrieval_ms),
        ),
        max_result_response_retrieval_ms: samples.length
          ? Math.max(...samples.map((sample) => sample.result_response_retrieval_ms))
          : null,
        presentation_request: summarizeRequests("presentation"),
        result_request: summarizeRequests("result"),
        initial_total: initial?.total ?? null,
        warmed_total_r2_get_requests_median: median(
          warmed.map((sample) => sample.total.r2_get_requests),
        ),
        warmed_total_r2_physical_bytes_read_median: median(
          warmed.map((sample) => sample.total.r2_physical_bytes_read),
        ),
        all_trials_verified: successful.length === trialCount && samples.every((sample) =>
          sample.status === "PASS" &&
          sample.exact_presentation_and_signed_result_bytes &&
          sample.signature_consume_receipt_session_binding === "VERIFIED" &&
          sample.independent_cli === "VERIFIED" &&
          sample.cli_invocations === 1
        ),
      };
    };
    return {
      execution: "raw HTTPS requests to the actual Miniflare Worker listener; certificate chain, SNI, and Host verified",
      fixture_profile: fixtureProfile,
      usage_condition: usageCondition,
      worker_wasm_sha256: runtime.wasmSha256,
      catalog_source_sha: catalog.source_sha,
      expected_trials_per_method: trialCount,
      request_order: trialOrder,
      measurement_strategy: usageCondition === "result-without-presentation"
        ? "result-then-presentation-then-independent-cli"
        : "result-http-and-independent-cli-overlap",
      measurement_window: usageCondition === "both"
        ? "before Presentation HTTP request through Result restoration, exact-byte, signature/receipt/Session checks and one independent CLI completion; the Result request and CLI overlap after Presentation acquisition"
        : usageCondition === "result-with-held-presentation"
          ? "before Result HTTP request through Result restoration, exact-byte, signature/receipt/Session checks and one independent CLI completion; the Result request and CLI overlap; verified Presentation preload is reported separately"
          : "before Result HTTP request through required Presentation HTTP retrieval, Result restoration, exact-byte, signature/receipt/Session checks and one independent CLI completion",
      r2_metrics_source: "test-only headers added by the actual Worker route around its bound R2 operations",
      transport: "gzip entity-body bytes measured before client decompression; each present Content-Length is checked against raw received bytes",
      connection_condition: "separate persistent HTTPS agent per method; all methods interleaved; no Worker restart between trials",
      worker_cold_start: "NOT_MEASURED",
      setup_operations_excluded_from_trials: {
        catalog_and_authorization_setup: true,
        held_presentation_preload: heldPresentationPreparation ?? "not_applicable",
        test_only_head_list_and_inspection_gets: "excluded from request-level Worker R2 metrics",
      },
      cli_invocations_per_successful_trial: 1,
      by_method: {
        canonical_gzip: summarize(methodSamples["canonical-gzip"]),
        result_reference_gzip: summarize(methodSamples["result-reference-gzip"]),
      },
      trials: [
        ...methodSamples["canonical-gzip"],
        ...methodSamples["result-reference-gzip"],
      ].sort((left, right) => left.execution_order - right.execution_order),
      negatives: {
        actual_listener_rejections: probeRejections,
        truncated_gzip_rejected: truncatedGzipRejected,
        corrupted_gzip_rejected: corruptGzipRejected,
        decompression_limit_rejected: expansionLimitRejected,
      },
    };
  } finally {
    for (const agent of Object.values(agents)) agent.destroy();
    if (heldPresentation?.path) {
      await unlink(heldPresentation.path).catch((error) => {
        if (error?.code !== "ENOENT") throw error;
      });
    }
  }
}

function measureArchiveBucketReads(bucket) {
  const metrics = { get_requests: 0, bytes_read: 0 };
  return {
    metrics,
    bucket: {
      async get(key, options) {
        metrics.get_requests += 1;
        const object = await bucket.get(key, options);
        if (!object) return null;
        return new Proxy(object, {
          get(target, property) {
            if (property === "arrayBuffer") {
              return async (...args) => {
                const bytes = await target.arrayBuffer(...args);
                metrics.bytes_read += bytes.byteLength;
                return bytes;
              };
            }
            const value = Reflect.get(target, property, target);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
      },
    },
  };
}

function resultRangeDisclosureSummary(canonicalResultJson) {
  const result = JSON.parse(canonicalResultJson);
  const fields = {};
  for (const field of ["revealed_request_ranges", "revealed_response_ranges"]) {
    const ranges = result[field];
    if (!Array.isArray(ranges)) {
      throw new Error("Presentation-derived Result is missing a disclosed-range array");
    }
    let decodedBytes = 0;
    let base64Bytes = 0;
    for (const range of ranges) {
      if (
        typeof range?.bytes !== "string" ||
        !/^[A-Za-z0-9_-]*$/.test(range.bytes) ||
        typeof range.length !== "string" ||
        !/^(0|[1-9][0-9]*)$/.test(range.length)
      ) {
        throw new Error("Presentation-derived Result contains an invalid disclosed range");
      }
      const bytes = Buffer.from(range.bytes, "base64url");
      if (!Number.isSafeInteger(Number(range.length)) || bytes.byteLength !== Number(range.length)) {
        throw new Error("Presentation-derived Result range length does not match its bytes");
      }
      decodedBytes += bytes.byteLength;
      base64Bytes += Buffer.byteLength(range.bytes, "ascii");
    }
    fields[field] = {
      range_count: ranges.length,
      decoded_bytes: decodedBytes,
      base64_bytes: base64Bytes,
      json_bytes: Buffer.byteLength(JSON.stringify(ranges)),
    };
  }
  return {
    fields,
    total_range_count: Object.values(fields).reduce((sum, item) => sum + item.range_count, 0),
    total_decoded_bytes: Object.values(fields).reduce((sum, item) => sum + item.decoded_bytes, 0),
    total_base64_bytes: Object.values(fields).reduce((sum, item) => sum + item.base64_bytes, 0),
    total_json_bytes: Object.values(fields).reduce((sum, item) => sum + item.json_bytes, 0),
  };
}

function verifyArchivedResult(resultBytes, presentationBytes, config, session, identity, record) {
  const raw = new TextDecoder("utf-8", { fatal: true }).decode(resultBytes);
  const envelope = JSON.parse(raw);
  const signedResult = envelope?.result;
  if (
    envelope?.verified !== true ||
    envelope.signature_algorithm !== "Ed25519" ||
    envelope.signer_key_id !== config.result_signer_key_id ||
    !signedResult ||
    typeof signedResult !== "object" ||
    Array.isArray(signedResult)
  ) {
    throw new Error("restored Result envelope is invalid");
  }
  const resultSignature = signedResult.signature;
  if (typeof resultSignature !== "string" || !/^[A-Za-z0-9_-]{86}$/.test(resultSignature)) {
    throw new Error("restored Result signature encoding is invalid");
  }
  const resultSigningBytes = derive_verifier_result_signing_bytes(JSON.stringify(signedResult));
  const publicKey = requirePublicKey(config.result_public_key_spki);
  if (!verify(null, Buffer.from(resultSigningBytes), publicKey, Buffer.from(resultSignature, "base64url"))) {
    throw new Error("restored Result signature did not verify");
  }
  const presentationDigest = sha256(presentationBytes);
  const resultBindingChecks = {
    presentation_digest: signedResult.presentation_sha256 === presentationDigest,
    session_id: signedResult.attestation_session_id === session.session_id,
    canonical_user_id: signedResult.canonical_user_id === identity.user_id,
    device_id: signedResult.device_id === identity.device_id,
    device_challenge: signedResult.device_challenge === session.device_challenge,
    binding_value: signedResult.binding_value === session.binding,
    verifier_key_id: signedResult.verifier_key_id === config.verifier_key_id,
    notary_key_id: signedResult.notary_key_id === config.notary_key_id,
    binding_nonce: signedResult.binding_nonce === envelope.consume_receipt?.nonce,
    record_presentation_digest: record.presentation_id === presentationDigest,
    record_result_digest: record.result_sha256 === sha256(resultBytes),
  };
  const resultBindingMismatches = Object.keys(resultBindingChecks).filter(
    (field) => !resultBindingChecks[field],
  );
  if (resultBindingMismatches.length) {
    throw new Error(
      `restored Result does not match the consumed Session or Presentation (${resultBindingMismatches.join(",")})`,
    );
  }

  const receipt = envelope.consume_receipt;
  if (
    receipt?.type !== "attestation-binding-consumed" ||
    receipt.signature_algorithm !== "Ed25519" ||
    receipt.signer_key_id !== config.binding_authority_key_id ||
    receipt.session_id !== session.session_id ||
    receipt.canonical_user_id !== identity.user_id ||
    receipt.device_id !== identity.device_id ||
    receipt.nonce !== record.nonce ||
    receipt.binding_value !== session.binding ||
    receipt.presentation_id !== presentationDigest ||
    receipt.used_at !== record.used_at ||
    envelope.device_replay_digest_hex !== record.device_replay_digest_hex ||
    typeof receipt.signature !== "string"
  ) {
    throw new Error("restored consume receipt does not match the consumed Session");
  }
  const receiptBytes = attestationConsumeReceiptSigningBytes({
    signerKeyId: receipt.signer_key_id,
    sessionId: receipt.session_id,
    canonicalUserId: receipt.canonical_user_id,
    deviceId: receipt.device_id,
    nonce: receipt.nonce,
    bindingValue: receipt.binding_value,
    presentationId: receipt.presentation_id,
    usedAt: receipt.used_at,
  });
  const authorityPublicKey = requirePublicKey(config.binding_authority_public_key_spki);
  if (!verify(null, Buffer.from(receiptBytes), authorityPublicKey, Buffer.from(receipt.signature, "base64url"))) {
    throw new Error("restored consume receipt signature did not verify");
  }
  return signedResult.verified_member_id;
}

function requirePublicKey(spkiBase64Url) {
  if (typeof spkiBase64Url !== "string" || !/^[A-Za-z0-9_-]+$/.test(spkiBase64Url)) {
    throw new Error("local verification public key is invalid");
  }
  return createPublicKey({ key: Buffer.from(spkiBase64Url, "base64url"), format: "der", type: "spki" });
}

async function runIndependentRequireInfoCli(presentationPath, run, config, session, identity, trust) {
  if (
    typeof trust.origin_inventory_sha256 !== "string" ||
    typeof trust.target_approval_artifact_sha256 !== "string"
  ) {
    throw new Error("independent require_info CLI requires the pinned Production trust digests");
  }
  const args = [
    "run",
    "--quiet",
    "--locked",
    "--release",
    "--manifest-path",
    join(coordinatorRoot, "../FUSOU-TLSN-VERIFIER/Cargo.toml"),
    "--bin",
    "verify_tlsn_require_info",
    "--",
    "--presentation",
    presentationPath,
    "--server-identity",
    config.server_identity,
    "--profile-sha256",
    config.profile_sha256,
    "--verifier-key-id",
    config.verifier_key_id,
    "--notary-key-id",
    config.notary_key_id,
    "--canonical-user-id",
    identity.user_id,
    "--canonical-device-id",
    identity.device_id,
    "--device-challenge",
    session.device_challenge,
    "--notary-key-base64url",
    Buffer.from(await readFile(join(run, "notary-key.bin"))).toString("base64url"),
    "--origin-inventory-sha256",
    trust.origin_inventory_sha256,
    "--target-approval-artifact-sha256",
    trust.target_approval_artifact_sha256,
    "--trust-anchor-der",
    join(run, "tlsn-credentials", "origin-root.der"),
    "--session-authority-key-id",
    config.session_authority_key_id,
    "--session-authority-public-key-spki-base64url",
    config.session_authority_public_key_spki,
    "--expected-session-id",
    session.session_id,
  ];
  const stdout = await new Promise((resolve, reject) => {
    execFile("cargo", args, {
      cwd: coordinatorRoot,
      env: cargoEnvironment(run),
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
      timeout: 15 * 60 * 1000,
    }, (error, output) => {
      if (error) {
        reject(new Error(
          `independent require_info CLI failed with status ${error.code ?? "unavailable"}`,
          { cause: error },
        ));
        return;
      }
      resolve(output);
    });
  });
  if (!stdout) {
    throw new Error("independent require_info CLI returned an empty response");
  }
  let output;
  try {
    output = JSON.parse(stdout);
  } catch {
    throw new Error("independent require_info CLI returned malformed JSON");
  }
  if (
    output.status !== "VERIFIED" ||
    output.verification !== "REAL_ALPHA15_FUSOU_REQUIRE_INFO" ||
    output.attestation_session_id !== session.session_id ||
    output.binding_value !== session.binding ||
    output.server_identity !== config.server_identity ||
    typeof output.verified_member_id !== "string" ||
    typeof output.unsigned_result_canonical_json !== "string"
  ) {
    throw new Error("independent require_info CLI verified the wrong Session or response");
  }
  let canonicalUnsignedResult;
  try {
    canonicalUnsignedResult = JSON.parse(output.unsigned_result_canonical_json);
    assert.deepStrictEqual(canonicalUnsignedResult, output.unsigned_result);
  } catch {
    throw new Error("independent require_info CLI returned inconsistent canonical Result bytes");
  }
  return {
    memberId: output.verified_member_id,
    presentationSha256: output.unsigned_result?.presentation_sha256,
    unsignedResultCanonicalJson: output.unsigned_result_canonical_json,
  };
}

async function performArchiveReadback(
  run,
  runtime,
  sessionId,
  {
    usageCondition = "both",
    trialCount = 3,
    fixtureProfile = "unspecified",
  } = {},
) {
  if (!["both", "result-with-held-presentation", "result-without-presentation"].includes(usageCondition)) {
    throw new Error("archive-readback usage condition is unsupported");
  }
  if (!Number.isSafeInteger(trialCount) || trialCount < 1 || trialCount > 10) {
    throw new Error("archive-readback trial count must be between 1 and 10");
  }
  if (!["repeated", "structured", "lower-compressibility", "unspecified"].includes(fixtureProfile)) {
    throw new Error("archive-readback fixture profile is unsupported");
  }
  const localConfig = await readJson(join(run, "local-test-config.json"));
  const archiveConfig = await readJson(join(run, "archive-readback-test-config.json"));
  const identity = await requireIdentity(localConfig);
  const session = await requireSession(localConfig, sessionId, {
    allowExpired: archiveConfig.allow_expired_session_for_readback === true,
  });
  if (
    session.session_id !== archiveConfig.session_id ||
    session.device_id !== archiveConfig.device_id ||
    session.canonical_user_id !== identity.user_id ||
    identity.user_id !== archiveConfig.canonical_user_id ||
    sha256(Buffer.from(session.binding)) !== archiveConfig.binding_id
  ) {
    throw new Error("archive readback Session does not match the explicitly configured grant");
  }
  if (
    !/^[A-Za-z0-9._-]{1,64}$/.test(archiveConfig.verifier_key_id ?? "") ||
    !/^[A-Za-z0-9._-]{1,64}$/.test(archiveConfig.notary_key_id ?? "")
  ) {
    throw new Error("archive readback trusted verifier and Notary key identifiers are missing");
  }
  const resultVerificationConfig = {
    ...localConfig,
    verifier_key_id: archiveConfig.verifier_key_id,
    notary_key_id: archiveConfig.notary_key_id,
  };
  const trust = await readJson(join(run, "production-trust-summary.json"));
  const authority = runtime.namespace.getByName(archiveConfig.binding_id);
  const consumedLookup = {
    session_id: session.session_id,
    canonical_user_id: identity.user_id,
    device_id: identity.device_id,
    verification_job_id: archiveConfig.job_id,
    now: Date.now(),
  };
  const catalogResponse = await authority.getConsumedArchiveCatalog(consumedLookup);
  if (!catalogResponse?.ok || !catalogResponse.result?.archive_catalog) {
    throw new Error("Production Durable Object has not committed a consumed archive catalog");
  }
  const catalogRecord = catalogResponse.result.record;
  const catalog = catalogResponse.result.archive_catalog;
  await assertConsumedArchiveCatalogMetadata(
    catalog,
    catalogRecord,
    catalogResponse.result.verifier_execution_receipt_bytes,
  );
  const consumedResponse = await authority.getConsumedVerificationResult({
    ...consumedLookup,
  });
  if (!consumedResponse?.ok || !consumedResponse.result?.bytes) {
    throw new Error("Production Durable Object has not retained the canonical Result oracle");
  }
  const consumed = { ...catalogResponse.result, bytes: consumedResponse.result.bytes };
  if (
    catalog.capture_id !== archiveConfig.binding_id ||
    catalog.session_id !== session.session_id ||
    catalog.job_id !== archiveConfig.job_id ||
    catalog.verification_attempt_id !== archiveConfig.verification_attempt_id ||
    catalog.source_sha !== archiveConfig.source_sha
  ) {
    throw new Error("Durable Object catalog does not match the configured Session grant");
  }

  const archiveContext = {
    source_sha: archiveConfig.source_sha,
    workflow_sha: archiveConfig.workflow_sha,
    run_id: archiveConfig.run_id,
    run_attempt: archiveConfig.run_attempt,
  };
  const expected = {
    max_age_ms: 24 * 60 * 60 * 1000,
    capture_id: catalog.capture_id,
    session_id: catalog.session_id,
    objects: Object.fromEntries(["presentation", "result"].map((role) => {
      const object = catalog.objects[role];
      return [role, {
        ...object,
        capture_id: catalog.capture_id,
        backend_id: archiveConfig.endpoint,
      }];
    })),
  };
  const privateKey = createPrivateKey({
    key: await readFile(join(run, "archive-oidc-private-key.pk8")),
    format: "der",
    type: "pkcs8",
  });
  const token = signArchiveOidcToken({
    privateKey,
    keyId: archiveConfig.oidc_key_id,
    policy: archiveConfig.policy,
    runId: archiveConfig.run_id,
    runAttempt: archiveConfig.run_attempt,
    workflowSha: archiveConfig.workflow_sha,
  });
  const archiveJwksRaw = await readFile(join(run, "archive-oidc-jwks.json"), "utf8");
  const archiveDispatchContext = {
    endpoint: archiveConfig.endpoint,
    miniflare: runtime.miniflare,
  };
  try {
    const restoreWasmBytes = await readFile(join(workerRoot, "src/wasm/fusou_tlsn_verifier_bg.wasm"));
    initVerifierWasm({ module: new WebAssembly.Module(restoreWasmBytes) });
  } catch (error) {
    throw new Error(`archive Result reference verifier WASM initialization failed (${error instanceof Error ? error.message : `${typeof error} thrown`})`);
  }
  const archiveBucketReads = measureArchiveBucketReads(runtime.bucket);
  const archiveHandlerContext = {
    endpoint: archiveConfig.endpoint,
    policyRaw: new TextDecoder().decode(archivePolicyBytes(archiveConfig.policy)),
    policySha256: archiveConfig.policy_sha256,
    authority: {
      getConsumedArchiveCatalog: async (captureId, lookup) => {
        const response = await runtime.namespace.getByName(captureId).getConsumedArchiveCatalog({
          ...lookup,
          now: Date.now(),
        });
        return response?.ok ? response.result : undefined;
      },
    },
    bucket: archiveBucketReads.bucket,
    restoreResultReference: async (input) => {
      if (
        input.record.session_id !== session.session_id ||
        input.record.canonical_user_id !== identity.user_id ||
        input.record.device_id !== identity.device_id
      ) {
        throw new Error("archive Result reference belongs to a different consumed Session");
      }
      const restorePresentationPath = join(run, "archive-result-reference-presentation.bin");
      await writePrivateFile(restorePresentationPath, input.presentationBytes);
      const independent = await runIndependentRequireInfoCli(
        restorePresentationPath,
        run,
        resultVerificationConfig,
        session,
        identity,
        trust,
      );
      return await restoreArchivedResultRangeReference({
        referenceBytes: input.referenceBytes,
        presentationBytes: input.presentationBytes,
        unsignedResultCanonicalJson: independent.unsignedResultCanonicalJson,
        expectedPresentationSha256: input.presentationSha256,
        expectedResultSha256: input.resultSha256,
        expectedResultByteLength: input.resultByteLength,
        attachResultSignature: (unsignedJson, signatureBytes) =>
          attach_verifier_result_signature(unsignedJson, signatureBytes),
      });
    },
    verifyToken: createArchiveOidcVerifier({
      fetchKeys: async (url) => {
        const requestedUrl = url instanceof URL ? url.href : String(url);
        if (requestedUrl !== GITHUB_OIDC_JWKS) {
          throw new Error("Archive OIDC verifier requested an unpinned JWKS URL");
        }
        return new Response(archiveJwksRaw, {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    }),
  };
  const artifacts = {};
  const archiveHttpMetrics = {};
  const originalPresentation = await readFile(presentationFilePath(run));
  for (const role of ["presentation", "result"]) {
    const request = archiveReadRequest(archiveContext, expected, role);
    const identityStartedAt = performance.now();
    const identityReadsBefore = { ...archiveBucketReads.metrics };
    const identityResponse = await dispatchRawArchiveHttpRequest(
      token,
      request,
      archiveHandlerContext,
      undefined,
    );
    if (!identityResponse.ok) {
      let errorCode;
      try {
        errorCode = (await identityResponse.json())?.error;
      } catch {
        errorCode = undefined;
      }
      throw new Error(
        `authorized ${role} identity archive readback failed with status ${identityResponse.status}${typeof errorCode === "string" ? ` (${errorCode})` : ""}`,
      );
    }
    if (
      identityResponse.headers.get("cache-control") !== "no-store" ||
      !identityResponse.headers.get("vary")?.toLowerCase().includes("accept-encoding") ||
      identityResponse.headers.has("content-encoding")
    ) {
      throw new Error(`authorized ${role} identity Archive HTTP headers violate the compatibility contract`);
    }
    const identityBody = new Uint8Array(await identityResponse.arrayBuffer());
    const identityContentLength = Number(identityResponse.headers.get("content-length"));
    if (identityContentLength !== identityBody.byteLength) {
      throw new Error(`authorized ${role} identity Archive HTTP body length differs from its transmitted Content-Length`);
    }
    const identityR2Reads = {
      get_requests: archiveBucketReads.metrics.get_requests - identityReadsBefore.get_requests,
      bytes_read: archiveBucketReads.metrics.bytes_read - identityReadsBefore.bytes_read,
    };
    const identityRestored = await verifyArchiveHttpResponse(identityBody, {
      spec: { policy: archiveConfig.policy, policy_sha256: archiveConfig.policy_sha256 },
      policy: archiveConfig.policy,
      request,
      expected,
      nowMs: Date.now(),
    });
    const gzipStartedAt = performance.now();
    const gzipReadsBefore = { ...archiveBucketReads.metrics };
    const gzipResponse = await dispatchRawArchiveHttpRequest(
      token,
      request,
      archiveHandlerContext,
      "gzip",
    );
    if (!gzipResponse.ok) {
      let errorCode;
      try {
        errorCode = (await gzipResponse.json())?.error;
      } catch {
        errorCode = undefined;
      }
      throw new Error(
        `authorized ${role} gzip archive readback failed with status ${gzipResponse.status}${typeof errorCode === "string" ? ` (${errorCode})` : ""}`,
      );
    }
    const gzipHeaders = {
      cache_control: gzipResponse.headers.get("cache-control"),
      vary: gzipResponse.headers.get("vary"),
      content_encoding: gzipResponse.headers.get("content-encoding"),
    };
    if (
      gzipHeaders.cache_control !== "no-store" ||
      !gzipHeaders.vary?.toLowerCase().includes("accept-encoding") ||
      gzipHeaders.content_encoding !== "gzip"
    ) {
      throw new Error(
        `authorized ${role} gzip Archive HTTP headers violate the negotiated encoding contract: ${JSON.stringify(gzipHeaders)}`,
      );
    }
    const gzipWireBody = new Uint8Array(await gzipResponse.arrayBuffer());
    if (Number(gzipResponse.headers.get("content-length")) !== gzipWireBody.byteLength) {
      throw new Error(`authorized ${role} gzip Archive HTTP body length differs from its transmitted Content-Length`);
    }
    const gzipR2Reads = {
      get_requests: archiveBucketReads.metrics.get_requests - gzipReadsBefore.get_requests,
      bytes_read: archiveBucketReads.metrics.bytes_read - gzipReadsBefore.bytes_read,
    };
    const gzipBody = new Uint8Array(gunzipSync(gzipWireBody, { maxOutputLength: 16 * 1024 * 1024 }));
    const restored = await verifyArchiveHttpResponse(gzipBody, {
      spec: { policy: archiveConfig.policy, policy_sha256: archiveConfig.policy_sha256 },
      policy: archiveConfig.policy,
      request,
      expected,
      nowMs: Date.now(),
    });
    if (!Buffer.from(identityRestored.bytes).equals(Buffer.from(restored.bytes))) {
      throw new Error(`authorized ${role} gzip Archive HTTP changed the restored canonical object`);
    }
    const authoritative = role === "presentation" ? originalPresentation : consumed.bytes;
    if (
      restored.bytes.byteLength !== catalog.objects[role].byte_length ||
      sha256(restored.bytes) !== catalog.objects[role].sha256 ||
      !Buffer.from(restored.bytes).equals(Buffer.from(authoritative))
    ) {
      throw new Error(`R2 ${role} readback did not match the authoritative catalog bytes`);
    }
    artifacts[role] = restored.bytes;
    const identityResponseBytes = identityBody.byteLength;
    archiveHttpMetrics[role] = {
      identity_response_body_bytes: identityResponseBytes,
      identity_content_length_bytes: identityContentLength,
      gzip_response_body_bytes: gzipWireBody.byteLength,
      gzip_content_length_bytes: Number(gzipResponse.headers.get("content-length")),
      gzip_measurement: "raw-loopback-http-entity-body",
      expanded_response_body_bytes: gzipBody.byteLength,
      identity_r2_get_requests: identityR2Reads.get_requests,
      identity_r2_bytes_read: identityR2Reads.bytes_read,
      gzip_r2_get_requests: gzipR2Reads.get_requests,
      gzip_r2_bytes_read: gzipR2Reads.bytes_read,
      gzip_reduction_percent: Number((
        (identityResponseBytes - gzipWireBody.byteLength) / identityResponseBytes * 100
      ).toFixed(2)),
      identity_duration_ms: performance.now() - identityStartedAt,
      gzip_duration_ms: performance.now() - gzipStartedAt,
    };
  }

  const request = archiveReadRequest(archiveContext, expected, "presentation");
  const missingToken = await dispatchArchiveRequest(undefined, request, archiveDispatchContext);
  await expectArchiveHttpRejection(missingToken, 401, "ARCHIVE_OIDC_TOKEN_MISSING");
  const wrongAudienceToken = signArchiveOidcToken({
    privateKey,
    keyId: archiveConfig.oidc_key_id,
    policy: archiveConfig.policy,
    runId: archiveConfig.run_id,
    runAttempt: archiveConfig.run_attempt,
    workflowSha: archiveConfig.workflow_sha,
    overrides: { aud: "https://wrong-audience.fusou.test" },
  });
  await expectArchiveHttpRejection(
    await dispatchArchiveRequest(wrongAudienceToken, request, archiveDispatchContext),
    401,
    "ARCHIVE_OIDC_VERIFICATION_FAILED",
  );
  const otherKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const wrongSignatureToken = signArchiveOidcToken({
    privateKey: otherKey.privateKey,
    keyId: archiveConfig.oidc_key_id,
    policy: archiveConfig.policy,
    runId: archiveConfig.run_id,
    runAttempt: archiveConfig.run_attempt,
    workflowSha: archiveConfig.workflow_sha,
  });
  await expectArchiveHttpRejection(
    await dispatchArchiveRequest(wrongSignatureToken, request, archiveDispatchContext),
    401,
    "ARCHIVE_OIDC_VERIFICATION_FAILED",
  );
  const wrongRunToken = signArchiveOidcToken({
    privateKey,
    keyId: archiveConfig.oidc_key_id,
    policy: archiveConfig.policy,
    runId: archiveConfig.run_id + 1,
    runAttempt: archiveConfig.run_attempt,
    workflowSha: archiveConfig.workflow_sha,
  });
  await expectArchiveHttpRejection(
    await dispatchArchiveRequest(wrongRunToken, request, archiveDispatchContext),
    403,
    "ARCHIVE_OIDC_EXECUTION_MISMATCH",
  );
  const outOfGrantRequest = { ...request, capture_id: sha256(Buffer.from("out-of-grant")) };
  outOfGrantRequest.binding_id = outOfGrantRequest.capture_id;
  await expectArchiveHttpRejection(
    await dispatchArchiveRequest(token, outOfGrantRequest, archiveDispatchContext),
    403,
    "ARCHIVE_HTTP_GRANT_MISSING_OR_EXPIRED",
  );
  const generationMismatchContext = {
    ...archiveHandlerContext,
    bucket: {
      get: async (key) => {
        const object = await runtime.bucket.get(key);
        if (!object) return object;
        return {
          version: `${object.version}-unexpected-generation`,
          size: object.size,
          customMetadata: object.customMetadata,
          arrayBuffer: async () => object.arrayBuffer(),
        };
      },
    },
  };
  await expectArchiveHttpRejection(
    await dispatchArchiveRequest(token, request, generationMismatchContext),
    502,
    "ARCHIVE_HTTP_READBACK_MISMATCH",
  );
  const tamperedStorageContext = {
    ...archiveHandlerContext,
    bucket: {
      get: async (key) => {
        const object = await runtime.bucket.get(key);
        if (!object) return object;
        const alteredPresentation = Buffer.from(originalPresentation);
        alteredPresentation[0] ^= 0x01;
        const tamperedGzip = gzipSync(alteredPresentation, { level: 9 });
        const customMetadata = {
          ...object.customMetadata,
          fusou_storage_byte_length: String(tamperedGzip.byteLength),
          fusou_storage_sha256: sha256(tamperedGzip),
        };
        return {
          version: object.version,
          size: tamperedGzip.byteLength,
          customMetadata,
          arrayBuffer: async () => tamperedGzip.buffer.slice(
            tamperedGzip.byteOffset,
            tamperedGzip.byteOffset + tamperedGzip.byteLength,
          ),
        };
      },
    },
  };
  await expectArchiveHttpRejection(
    await dispatchArchiveRequest(token, request, tamperedStorageContext),
    502,
    "ARCHIVE_HTTP_READBACK_MISMATCH",
  );

  const presentationPath = join(run, "archive-readback-presentation.bin");
  await writePrivateFile(presentationPath, artifacts.presentation);
  let wasmBytes;
  try {
    wasmBytes = await readFile(join(workerRoot, "src/wasm/fusou_tlsn_verifier_bg.wasm"));
    initVerifierWasm({ module: new WebAssembly.Module(wasmBytes) });
  } catch (error) {
    throw new Error(`archive Result verifier WASM initialization failed (${error instanceof Error ? error.message : `${typeof error} thrown`})`);
  }
  let independent;
  const independentCliStartedAt = performance.now();
  try {
    independent = await runIndependentRequireInfoCli(
      presentationPath,
      run,
      resultVerificationConfig,
      session,
      identity,
      trust,
    );
  } catch (error) {
    throw new Error(`archive independent CLI failed (${error instanceof Error ? error.message : `${typeof error} thrown`})`);
  }
  const independentCliDurationMs = performance.now() - independentCliStartedAt;
  const resultEnvelope = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(artifacts.result));
  const signedResult = resultEnvelope.result;
  const recoveredUnsignedResult = JSON.parse(independent.unsignedResultCanonicalJson);
  const expectedUnsignedResult = { ...signedResult };
  const recoveredUnsignedResultWithoutSignature = { ...recoveredUnsignedResult };
  delete expectedUnsignedResult.signature;
  delete recoveredUnsignedResultWithoutSignature.signature;
  try {
    assert.deepStrictEqual(recoveredUnsignedResultWithoutSignature, expectedUnsignedResult);
  } catch {
    const expectedFields = Object.keys(expectedUnsignedResult).sort();
    const recoveredFields = Object.keys(recoveredUnsignedResultWithoutSignature).sort();
    const mismatchedFields = expectedFields.filter((field) =>
      Object.hasOwn(recoveredUnsignedResultWithoutSignature, field) &&
      JSON.stringify(recoveredUnsignedResultWithoutSignature[field]) !== JSON.stringify(expectedUnsignedResult[field])
    );
    throw new Error(`Presentation-derived Result fields differ from the signed archive (${JSON.stringify({
      missing_fields: expectedFields.filter((field) => !Object.hasOwn(recoveredUnsignedResultWithoutSignature, field)),
      extra_fields: recoveredFields.filter((field) => !Object.hasOwn(expectedUnsignedResult, field)),
      mismatched_fields: mismatchedFields,
    })})`);
  }
  const resultRangeDisclosure = resultRangeDisclosureSummary(independent.unsignedResultCanonicalJson);
  let reconstructedSignedResultJson;
  try {
    reconstructedSignedResultJson = attach_verifier_result_signature(
      independent.unsignedResultCanonicalJson,
      Buffer.from(signedResult.signature, "base64url"),
    );
  } catch {
    throw new Error("Presentation-derived Result could not be signed with the archived signature");
  }
  if (!Buffer.from(reconstructedSignedResultJson).equals(Buffer.from(JSON.stringify(signedResult)))) {
    throw new Error("Presentation-derived signed Result did not restore its exact canonical bytes");
  }
  const reconstructedEnvelopeBytes = Buffer.from(JSON.stringify({
    ...resultEnvelope,
    result: JSON.parse(reconstructedSignedResultJson),
  }));
  if (!reconstructedEnvelopeBytes.equals(Buffer.from(artifacts.result))) {
    throw new Error("Presentation-derived signed Result did not restore the exact Result envelope bytes");
  }
  let restoredMemberId;
  try {
    restoredMemberId = verifyArchivedResult(
      reconstructedEnvelopeBytes,
      artifacts.presentation,
      resultVerificationConfig,
      session,
      identity,
      consumed.record,
    );
  } catch (error) {
    throw new Error(`archive Result and consume receipt verification failed (${error instanceof Error ? error.message : `${typeof error} thrown`})`);
  }
  if (independent.memberId !== restoredMemberId) {
    throw new Error("independent CLI member ID differs from the signed restored Result");
  }
  const referenceRequest = archiveReadRequest(archiveContext, expected, "result", "range-reference");
  const deniedReferenceReadsBefore = { ...archiveBucketReads.metrics };
  await expectArchiveHttpRejection(
    await dispatchArchiveRequest(wrongAudienceToken, referenceRequest, archiveDispatchContext),
    401,
    "ARCHIVE_OIDC_VERIFICATION_FAILED",
  );
  const invalidReferenceRequest = { ...referenceRequest, result_representation: "unsupported" };
  await expectArchiveHttpRejection(
    await dispatchArchiveRequest(token, invalidReferenceRequest, archiveDispatchContext),
    400,
    "ARCHIVE_HTTP_REQUEST_INVALID",
  );
  if (
    archiveBucketReads.metrics.get_requests !== deniedReferenceReadsBefore.get_requests ||
    archiveBucketReads.metrics.bytes_read !== deniedReferenceReadsBefore.bytes_read
  ) {
    throw new Error("rejected Result-reference Archive HTTP requests accessed R2");
  }
  const gzipOnlyResult = await encodeArchiveStorage(consumed.bytes, "gzip");
  const unavailableReferenceContext = {
    ...archiveHandlerContext,
    bucket: {
      get: async (key) => {
        const object = await runtime.bucket.get(key);
        if (!object || key !== catalog.objects.result.object_key) return object;
        return {
          version: object.version,
          size: gzipOnlyResult.bytes.byteLength,
          customMetadata: { ...object.customMetadata, ...gzipOnlyResult.metadata },
          arrayBuffer: async () => gzipOnlyResult.bytes.buffer.slice(
            gzipOnlyResult.bytes.byteOffset,
            gzipOnlyResult.bytes.byteOffset + gzipOnlyResult.bytes.byteLength,
          ),
        };
      },
    },
  };
  const unavailableReferenceResponse = await dispatchArchiveRequest(
    token,
    referenceRequest,
    unavailableReferenceContext,
  );
  const unavailableReferenceBody = await unavailableReferenceResponse.clone().json();
  if (
    Object.keys(unavailableReferenceBody).length !== 1 ||
    unavailableReferenceBody.error !== "ARCHIVE_HTTP_RESULT_REFERENCE_NOT_AVAILABLE"
  ) {
    throw new Error("unavailable Result-reference response exposed data beyond its error");
  }
  await expectArchiveHttpRejection(
    unavailableReferenceResponse,
    406,
    "ARCHIVE_HTTP_RESULT_REFERENCE_NOT_AVAILABLE",
  );
  const referenceTransportMetrics = {};
  let referenceBytes;
  for (const encoding of [undefined, "gzip"]) {
    const startedAt = performance.now();
    const readsBefore = { ...archiveBucketReads.metrics };
    const response = await dispatchRawArchiveHttpRequest(
      token,
      referenceRequest,
      archiveHandlerContext,
      encoding,
    );
    if (!response.ok) {
      let errorCode;
      try {
        errorCode = (await response.json())?.error;
      } catch {
        errorCode = undefined;
      }
      throw new Error(
        `authorized Result range-reference readback failed with status ${response.status}${typeof errorCode === "string" ? ` (${errorCode})` : ""}`,
      );
    }
    const contentEncoding = response.headers.get("content-encoding");
    if (
      response.headers.get("cache-control") !== "no-store" ||
      !response.headers.get("vary")?.toLowerCase().includes("accept-encoding") ||
      (encoding === "gzip" ? contentEncoding !== "gzip" : contentEncoding !== null)
    ) {
      throw new Error("Result range-reference Archive HTTP headers violate the negotiated encoding contract");
    }
    const wireBody = new Uint8Array(await response.arrayBuffer());
    if (Number(response.headers.get("content-length")) !== wireBody.byteLength) {
      throw new Error("Result range-reference Archive HTTP body length differs from Content-Length");
    }
    const responseBody = encoding === "gzip"
      ? new Uint8Array(gunzipSync(wireBody, { maxOutputLength: 16 * 1024 * 1024 }))
      : wireBody;
    const restoredReference = await verifyArchiveHttpResultRangeReferenceResponse(responseBody, {
      spec: { policy: archiveConfig.policy, policy_sha256: archiveConfig.policy_sha256 },
      policy: archiveConfig.policy,
      request: referenceRequest,
      expected,
      nowMs: Date.now(),
    });
    if (canonicalJson(restoredReference.catalog) !== canonicalJson(catalog)) {
      throw new Error("Result range-reference response changed the authorized Durable Object catalog");
    }
    if (referenceBytes && !Buffer.from(referenceBytes).equals(Buffer.from(restoredReference.referenceBytes))) {
      throw new Error("identity and gzip Result range-reference responses differ");
    }
    referenceBytes = restoredReference.referenceBytes;
    referenceTransportMetrics[encoding ?? "identity"] = {
      wire_body_bytes: wireBody.byteLength,
      content_length_bytes: Number(response.headers.get("content-length")),
      expanded_response_body_bytes: responseBody.byteLength,
      r2_get_requests: archiveBucketReads.metrics.get_requests - readsBefore.get_requests,
      r2_bytes_read: archiveBucketReads.metrics.bytes_read - readsBefore.bytes_read,
      duration_ms: performance.now() - startedAt,
    };
  }
  const referenceRestoreStartedAt = performance.now();
  const rangeReferenceRestoredResult = await restoreArchivedResultRangeReference({
    referenceBytes,
    presentationBytes: artifacts.presentation,
    unsignedResultCanonicalJson: independent.unsignedResultCanonicalJson,
    expectedPresentationSha256: catalog.objects.presentation.sha256,
    expectedResultSha256: catalog.objects.result.sha256,
    expectedResultByteLength: catalog.objects.result.byte_length,
    attachResultSignature: (unsignedJson, signatureBytes) =>
      attach_verifier_result_signature(unsignedJson, signatureBytes),
  });
  if (!Buffer.from(rangeReferenceRestoredResult).equals(Buffer.from(artifacts.result))) {
    throw new Error("Archive HTTP Result range reference did not restore the exact signed Result");
  }
  const rangeReferenceMemberId = verifyArchivedResult(
    rangeReferenceRestoredResult,
    artifacts.presentation,
    resultVerificationConfig,
    session,
    identity,
    consumed.record,
  );
  if (rangeReferenceMemberId !== restoredMemberId) {
    throw new Error("Result range-reference reconstruction changed the verified member ID");
  }
  const canonicalPair = {
    gzip_response_body_bytes:
      archiveHttpMetrics.presentation.gzip_response_body_bytes +
      archiveHttpMetrics.result.gzip_response_body_bytes,
    r2_get_requests:
      archiveHttpMetrics.presentation.gzip_r2_get_requests +
      archiveHttpMetrics.result.gzip_r2_get_requests,
    r2_bytes_read:
      archiveHttpMetrics.presentation.gzip_r2_bytes_read +
      archiveHttpMetrics.result.gzip_r2_bytes_read,
  };
  const referencePair = {
    gzip_response_body_bytes:
      archiveHttpMetrics.presentation.gzip_response_body_bytes +
      referenceTransportMetrics.gzip.wire_body_bytes,
    r2_get_requests:
      archiveHttpMetrics.presentation.gzip_r2_get_requests +
      referenceTransportMetrics.gzip.r2_get_requests,
    r2_bytes_read:
      archiveHttpMetrics.presentation.gzip_r2_bytes_read +
      referenceTransportMetrics.gzip.r2_bytes_read,
  };
  const clientRestoreMs = performance.now() - referenceRestoreStartedAt;
  const referencePairOptimization = {
    canonical_pair: canonicalPair,
    result_range_reference_pair: referencePair,
    gzip_http_bytes_saved: canonicalPair.gzip_response_body_bytes - referencePair.gzip_response_body_bytes,
    gzip_http_reduction_percent: Number((
      (canonicalPair.gzip_response_body_bytes - referencePair.gzip_response_body_bytes) /
      canonicalPair.gzip_response_body_bytes * 100
    ).toFixed(2)),
    r2_gets_saved: canonicalPair.r2_get_requests - referencePair.r2_get_requests,
    r2_read_bytes_saved: canonicalPair.r2_bytes_read - referencePair.r2_bytes_read,
    canonical_result_gzip_readback_ms: archiveHttpMetrics.result.gzip_duration_ms,
    result_reference_gzip_response_ms: referenceTransportMetrics.gzip.duration_ms,
    client_independent_cli_ms: independentCliDurationMs,
    client_restore_ms: clientRestoreMs,
    result_reference_client_total_ms:
      referenceTransportMetrics.gzip.duration_ms +
      independentCliDurationMs +
      clientRestoreMs,
    exact_result_bytes: true,
    result_signature_and_receipt_reverified: true,
  };
  const archiveWorkerListenerComparison = await measureArchiveHttpListener({
    run,
    runtime,
    archiveConfig,
    archiveContext,
    expected,
    catalog,
    catalogRecord,
    token,
    wrongAudienceToken,
    originalPresentation,
    originalResult: consumed.bytes,
    resultVerificationConfig,
    session,
    identity,
    trust,
    usageCondition,
    trialCount,
    fixtureProfile,
  });
  const presentationObject = await runtime.bucket.get(catalog.objects.presentation.object_key);
  const resultObject = await runtime.bucket.get(catalog.objects.result.object_key);
  const archiveFormat = archiveConfig.archive_format ?? "gzip";
  const usesResultReference = archiveFormat === "result-reference" ||
    archiveFormat === "deflate-raw-result-reference" ||
    archiveFormat === "brotli-result-reference";
  const expectedStorageFormats = archiveFormat === "result-reference"
    ? ["gzip-v1", "result-range-reference-gzip-v1"]
    : archiveFormat === "deflate-raw-result-reference"
      ? ["deflate-raw-v1", "result-range-reference-gzip-v1"]
      : archiveFormat === "brotli-result-reference"
        ? ["brotli-v1", "result-range-reference-gzip-v1"]
      : archiveFormat === "gzip"
        ? ["gzip-v1", "gzip-v1"]
        : ["identity-v1", "identity-v1"];
  if (
    presentationObject?.customMetadata?.fusou_storage_format !== expectedStorageFormats[0] ||
    resultObject?.customMetadata?.fusou_storage_format !== expectedStorageFormats[1]
  ) {
    throw new Error("local Production Queue archive storage formats differ from the selected test profile");
  }
  const observations = {
    archive_readback: "PASS",
    usage_condition: usageCondition,
    fixture_profile: fixtureProfile,
    measurement_trial_count_per_method: trialCount,
    catalog_source: "Production Durable Object commitVerifiedResult",
    archive_http_execution: "raw verified HTTPS request to the actual Miniflare Worker listener; direct-handler diagnostics are separate",
    oidc: "RS256, pinned synthetic JWKS, normal verifier and claims checks",
    synthetic_origin_trust_root: "explicit local-only harness seam",
    presentation_sha256: sha256(artifacts.presentation),
    presentation_bytes: artifacts.presentation.byteLength,
    result_sha256: sha256(artifacts.result),
    result_bytes: artifacts.result.byteLength,
    catalog_sha256: sha256(Buffer.from(canonicalJson(catalog))),
    result_signature: "VERIFIED",
    consume_receipt: "VERIFIED",
    independent_cli: "VERIFIED",
    result_range_disclosure: resultRangeDisclosure,
    result_restore_from_presentation: {
      unsigned_fields_exact: true,
      signed_result_bytes_exact: true,
      result_envelope_bytes_exact: true,
      signature_and_receipt_reverified: true,
    },
    session_binding: "VERIFIED",
    archive_storage_format: archiveFormat,
    result_reference_from_catalog_presentation: usesResultReference ? "VERIFIED" : "NOT_SELECTED",
    result_archive_http_ms: archiveHttpMetrics.result.gzip_duration_ms,
    result_archive_http_response_bytes: archiveHttpMetrics.result.gzip_response_body_bytes,
    archive_http_transfer: archiveHttpMetrics,
    archive_http_worker_listener_comparison: archiveWorkerListenerComparison,
    archive_http_result_range_reference: {
      transport: referenceTransportMetrics,
      pair_optimization: referencePairOptimization,
      canonical_result_restored_and_verified: true,
    },
    archive_http_r2_readback: {
      get_requests: Object.values(archiveHttpMetrics).reduce(
        (total, metrics) => total + metrics.identity_r2_get_requests + metrics.gzip_r2_get_requests,
        0,
      ),
      bytes_read: Object.values(archiveHttpMetrics).reduce(
        (total, metrics) => total + metrics.identity_r2_bytes_read + metrics.gzip_r2_bytes_read,
        0,
      ),
    },
    result_reference_archive_gets: archiveHttpMetrics.result.identity_r2_get_requests,
    oidc_negative_cases: 5,
    archive_negative_cases: 5,
  };
  return observations;
}

async function performArchiveStorageComparison(run, runtime, sessionId) {
  const normalArchiveReadback = await performArchiveReadback(run, runtime, sessionId);
  const config = await readJson(join(run, "local-test-config.json"));
  const archiveConfig = await readJson(join(run, "archive-readback-test-config.json"));
  const identity = await requireIdentity(config);
  const session = await requireSession(config, sessionId);
  const { job, session: jobSession, trust } = await loadJobInputs(run);
  if (
    session.session_id !== archiveConfig.session_id ||
    session.canonical_user_id !== identity.user_id ||
    session.device_id !== identity.device_id ||
    job.session_id !== session.session_id ||
    archiveConfig.job_id !== job.job_id ||
    sha256(Buffer.from(session.binding)) !== archiveConfig.binding_id
  ) {
    throw new Error("archive comparison inputs do not match the consumed test Session and Queue job");
  }
  const authority = runtime.namespace.getByName(archiveConfig.binding_id);
  const consumedResponse = await authority.getConsumedVerificationResult({
    session_id: session.session_id,
    canonical_user_id: identity.user_id,
    device_id: identity.device_id,
    verification_job_id: archiveConfig.job_id,
    now: Date.now(),
  });
  if (!consumedResponse?.ok || !consumedResponse.result?.archive_catalog) {
    throw new Error("Production Durable Object has not committed the archive comparison capture");
  }
  const consumed = consumedResponse.result;
  await assertConsumedArchiveCatalog(
    consumed.archive_catalog,
    consumed.record,
    consumed.bytes,
    consumed.verifier_execution_receipt_bytes,
  );
  const parsedMessage = verificationQueueMessageSchema.safeParse(
    queueMessage(job, jobSession, trust, consumed.record),
  );
  if (!parsedMessage.success) {
    throw new Error("consumed Production Queue record does not reconstruct a valid comparison message");
  }
  const comparisonMessage = {
    ...parsedMessage.data,
    verification_input_key: consumed.archive_catalog.objects.presentation.object_key,
  };
  const comparison = await runLocalArchiveStorageComparison({
    sourceBucket: runtime.bucket,
    identityBucket: runtime.identityArchiveBucket,
    gzipBucket: runtime.gzipArchiveBucket,
    deflateRawBucket: runtime.deflateRawArchiveBucket,
    canonicalResultBytes: consumed.bytes,
    record: consumed.record,
    message: comparisonMessage,
    runtimeBundleBytes: runtime.runtimeBundleBytes,
  });
  const presentationHead = await runtime.bucket.head(consumed.archive_catalog.objects.presentation.object_key);
  const resultHead = await runtime.bucket.head(consumed.record.result_object_key);
  if (!presentationHead || !resultHead) {
    throw new Error("actual Queue archive objects are missing from the source R2 bucket");
  }
  const usesResultReference = archiveConfig.archive_format === "result-reference" ||
    archiveConfig.archive_format === "deflate-raw-result-reference" ||
    archiveConfig.archive_format === "brotli-result-reference";
  const resultReference = usesResultReference
    ? {
      format: `${presentationHead.customMetadata?.fusou_storage_format}+${resultHead.customMetadata?.fusou_storage_format}`,
      objects: [
        { role: "presentation", size_bytes: presentationHead.size },
        { role: "result-reference", size_bytes: resultHead.size },
      ],
      object_count: 2,
      total_bytes: presentationHead.size + resultHead.size,
      result_archive_http_ms: normalArchiveReadback.result_archive_http_ms,
      result_archive_http_response_bytes: normalArchiveReadback.result_archive_http_response_bytes,
      additional_result_readback_gets: Math.max(
        0,
        normalArchiveReadback.archive_http_transfer.result.identity_r2_get_requests - 1,
      ),
      r2_gets_for_result_readback: normalArchiveReadback.archive_http_transfer.result.identity_r2_get_requests,
      r2_bytes_read_for_result_readback: normalArchiveReadback.archive_http_transfer.result.identity_r2_bytes_read,
    }
    : undefined;
  return {
    ...comparison,
    ...(resultReference ? { result_reference: resultReference } : {}),
    archive_http_later_readback_verified: normalArchiveReadback.archive_readback === "PASS",
    normal_archive_http_transfer: normalArchiveReadback.archive_http_transfer,
    normal_archive_http_r2_readback: normalArchiveReadback.archive_http_r2_readback,
    compact_result_reference_candidate: await measureResultRangeReferenceCandidate({
      run,
      runtime,
      config,
      archiveConfig,
      session,
      identity,
      trust,
      record: consumed.record,
      presentationObjectKey: consumed.archive_catalog.objects.presentation.object_key,
      resultObjectKey: consumed.record.result_object_key,
      canonicalResultBytes: consumed.bytes,
      existingGzipBytes: comparison.gzip.total_bytes,
    }),
    comparison_storage: "isolated Miniflare R2 buckets; canonical inputs read from the consumed Production capture",
  };
}

async function measureResultRangeReferenceCandidate({
  run,
  runtime,
  config,
  archiveConfig,
  session,
  identity,
  trust,
  record,
  presentationObjectKey,
  resultObjectKey,
  canonicalResultBytes,
  existingGzipBytes,
}) {
  const bucket = runtime.gzipArchiveBucket;
  const deflateRawBucket = runtime.deflateRawArchiveBucket;
  const rssBefore = process.memoryUsage().rss;
  const candidatePrefix = `tlsn-result-range-reference/${archiveConfig.verification_attempt_id}/${randomUUID()}`;
  const presentationKey = `${candidatePrefix}/presentation.bin`;
  const resultReferenceKey = `${candidatePrefix}/result.reference`;
  const presentationSource = await runtime.bucket.get(presentationObjectKey);
  const resultSource = await runtime.bucket.get(resultObjectKey);
  if (!presentationSource || !resultSource) {
    throw new Error("consumed Production capture is missing a canonical archive object");
  }
  const [storedPresentation, storedResult] = await Promise.all([
    presentationSource.arrayBuffer(),
    resultSource.arrayBuffer(),
  ]);
  const { bytes: presentationBytes } = await decodeArchiveStorage(
    new Uint8Array(storedPresentation),
    presentationSource.customMetadata,
  );
  const { bytes: decodedResultBytes } = await decodeArchiveStorage(
    new Uint8Array(storedResult),
    resultSource.customMetadata,
  );
  const resultBytes = canonicalResultBytes instanceof Uint8Array
    ? canonicalResultBytes
    : decodedResultBytes;
  if (
    sha256(presentationBytes) !== record.presentation_id ||
    sha256(resultBytes) !== record.result_sha256
  ) {
    throw new Error("compact Result candidate source differs from the consumed Production capture");
  }

  const candidateStartedAt = performance.now();
  const referenceBuildStartedAt = performance.now();
  const encodedReference = await encodeResultRangeReferenceStorage(resultBytes, record.presentation_id);
  const reference = encodedReference.reference;
  const referenceBytes = Buffer.from(encodedReference.reference_bytes);
  const referenceEncodeAndGzipMs = performance.now() - referenceBuildStartedAt;

  const presentationEncodeStartedAt = performance.now();
  const encodedPresentation = await encodeArchiveStorage(presentationBytes, "gzip");
  const presentationEncodeMs = performance.now() - presentationEncodeStartedAt;
  const putStartedAt = performance.now();
  await bucket.put(presentationKey, encodedPresentation.bytes, {
    httpMetadata: { contentType: "application/octet-stream" },
    customMetadata: {
      fusou_archive_candidate_format: "gzip-presentation-v1",
      fusou_canonical_byte_length: String(presentationBytes.byteLength),
      fusou_canonical_sha256: record.presentation_id,
      ...encodedPresentation.metadata,
    },
  });
  await bucket.put(resultReferenceKey, encodedReference.bytes, {
    httpMetadata: { contentType: "application/octet-stream" },
    customMetadata: {
      fusou_archive_candidate_format: "result-range-reference-v1",
      fusou_canonical_result_byte_length: String(resultBytes.byteLength),
      fusou_canonical_result_sha256: record.result_sha256,
      fusou_presentation_sha256: record.presentation_id,
      ...encodedReference.metadata,
    },
  });
  const putMs = performance.now() - putStartedAt;

  const readStartedAt = performance.now();
  const [presentationObject, resultReferenceObject] = await Promise.all([
    bucket.get(presentationKey),
    bucket.get(resultReferenceKey),
  ]);
  if (!presentationObject || !resultReferenceObject) {
    throw new Error("compact Result candidate R2 readback is missing an object");
  }
  const [presentationStoredBytes, resultReferenceStoredBytes] = await Promise.all([
    presentationObject.arrayBuffer(),
    resultReferenceObject.arrayBuffer(),
  ]);
  const presentationDecoded = await decodeArchiveStorage(
    new Uint8Array(presentationStoredBytes),
    presentationObject.customMetadata,
  );
  const referenceDecoded = await decodeArchiveStorage(
    new Uint8Array(resultReferenceStoredBytes),
    resultReferenceObject.customMetadata,
  );
  if (
    presentationDecoded.format !== "gzip" ||
    referenceDecoded.format !== "result-reference" ||
    !Buffer.from(presentationDecoded.bytes).equals(Buffer.from(presentationBytes)) ||
    presentationObject.customMetadata.fusou_canonical_sha256 !== record.presentation_id ||
    resultReferenceObject.customMetadata.fusou_storage_format !== "result-range-reference-gzip-v1" ||
    resultReferenceObject.customMetadata.fusou_archive_candidate_format !== "result-range-reference-v1" ||
    resultReferenceObject.customMetadata.fusou_canonical_result_sha256 !== record.result_sha256 ||
    resultReferenceObject.customMetadata.fusou_presentation_sha256 !== record.presentation_id
  ) {
    throw new Error("compact Result candidate R2 bytes or format metadata are inconsistent");
  }
  const readDecodeMs = performance.now() - readStartedAt;

  const presentationPath = join(run, "archive-readback-presentation.bin");
  await writePrivateFile(presentationPath, presentationDecoded.bytes);
  const wasmBytes = await readFile(join(workerRoot, "src/wasm/fusou_tlsn_verifier_bg.wasm"));
  initVerifierWasm({ module: new WebAssembly.Module(wasmBytes) });
  const resultVerificationConfig = {
    ...config,
    verifier_key_id: archiveConfig.verifier_key_id,
    notary_key_id: archiveConfig.notary_key_id,
  };
  const independentStartedAt = performance.now();
  const independent = await runIndependentRequireInfoCli(
    presentationPath,
    run,
    resultVerificationConfig,
    session,
    identity,
    trust,
  );
  const independentVerifyMs = performance.now() - independentStartedAt;

  const restoreStartedAt = performance.now();
  const restoredResultBytes = await restoreArchivedResultRangeReference({
    referenceBytes: referenceDecoded.bytes,
    presentationBytes: presentationDecoded.bytes,
    unsignedResultCanonicalJson: independent.unsignedResultCanonicalJson,
    expectedPresentationSha256: record.presentation_id,
    expectedResultSha256: record.result_sha256,
    expectedResultByteLength: resultBytes.byteLength,
    attachResultSignature: (unsignedJson, signatureBytes) =>
      attach_verifier_result_signature(unsignedJson, signatureBytes),
  });
  const memberId = verifyArchivedResult(
    restoredResultBytes,
    presentationDecoded.bytes,
    resultVerificationConfig,
    session,
    identity,
    record,
  );
  if (
    !Buffer.from(restoredResultBytes).equals(Buffer.from(resultBytes)) ||
    memberId !== independent.memberId
  ) {
    throw new Error("compact Result candidate did not restore the exact signed Session Result");
  }
  const restoreVerifyMs = performance.now() - restoreStartedAt;

  const differentSessionPresentationSha256 = sha256(
    Buffer.from("different synthetic Session Presentation"),
  );
  await assert.rejects(restoreArchivedResultRangeReference({
    referenceBytes: referenceDecoded.bytes,
    presentationBytes: presentationDecoded.bytes,
    unsignedResultCanonicalJson: independent.unsignedResultCanonicalJson,
    expectedPresentationSha256: differentSessionPresentationSha256,
    expectedResultSha256: record.result_sha256,
    expectedResultByteLength: resultBytes.byteLength,
    attachResultSignature: (unsignedJson, signatureBytes) =>
      attach_verifier_result_signature(unsignedJson, signatureBytes),
  }), /catalog-pinned evidence/);
  const tamperedReference = JSON.parse(new TextDecoder().decode(referenceDecoded.bytes));
  tamperedReference.envelope.result.signature =
    `${tamperedReference.envelope.result.signature[0] === "A" ? "B" : "A"}${tamperedReference.envelope.result.signature.slice(1)}`;
  await assert.rejects(restoreArchivedResultRangeReference({
    referenceBytes: Buffer.from(JSON.stringify(tamperedReference)),
    presentationBytes: presentationDecoded.bytes,
    unsignedResultCanonicalJson: independent.unsignedResultCanonicalJson,
    expectedPresentationSha256: record.presentation_id,
    expectedResultSha256: record.result_sha256,
    expectedResultByteLength: resultBytes.byteLength,
    attachResultSignature: (unsignedJson, signatureBytes) =>
      attach_verifier_result_signature(unsignedJson, signatureBytes),
  }), /did not restore the exact signed Result bytes/);
  const truncatedReference = new Uint8Array(resultReferenceStoredBytes).slice(0, -8);
  await assert.rejects(
    decodeArchiveStorage(truncatedReference, {
      ...resultReferenceObject.customMetadata,
      fusou_storage_byte_length: String(truncatedReference.byteLength),
      fusou_storage_sha256: sha256(truncatedReference),
    }),
  );

  const deflateRawPrefix = `${candidatePrefix}/deflate-raw`;
  const deflateRawPresentationKey = `${deflateRawPrefix}/presentation.bin`;
  const deflateRawResultReferenceKey = `${deflateRawPrefix}/result.reference`;
  const deflateRawPresentationEncodeStartedAt = performance.now();
  const deflateRawPresentation = await encodeArchiveStorage(presentationBytes, "deflate-raw");
  const deflateRawPresentationEncodeMs = performance.now() - deflateRawPresentationEncodeStartedAt;
  const deflateRawPutStartedAt = performance.now();
  await deflateRawBucket.put(deflateRawPresentationKey, deflateRawPresentation.bytes, {
    httpMetadata: { contentType: "application/octet-stream" },
    customMetadata: {
      fusou_archive_candidate_format: "deflate-raw-presentation-v1",
      fusou_canonical_byte_length: String(presentationBytes.byteLength),
      fusou_canonical_sha256: record.presentation_id,
      ...deflateRawPresentation.metadata,
    },
  });
  await deflateRawBucket.put(deflateRawResultReferenceKey, encodedReference.bytes, {
    httpMetadata: { contentType: "application/octet-stream" },
    customMetadata: {
      fusou_archive_candidate_format: "result-range-reference-v1",
      fusou_canonical_result_byte_length: String(resultBytes.byteLength),
      fusou_canonical_result_sha256: record.result_sha256,
      fusou_presentation_sha256: record.presentation_id,
      ...encodedReference.metadata,
    },
  });
  const deflateRawPutMs = performance.now() - deflateRawPutStartedAt;
  const deflateRawReadStartedAt = performance.now();
  const [deflateRawPresentationObject, deflateRawResultReferenceObject] = await Promise.all([
    deflateRawBucket.get(deflateRawPresentationKey),
    deflateRawBucket.get(deflateRawResultReferenceKey),
  ]);
  if (!deflateRawPresentationObject || !deflateRawResultReferenceObject) {
    throw new Error("raw-deflate Result-reference candidate R2 readback is missing an object");
  }
  const [deflateRawPresentationStoredBytes, deflateRawReferenceStoredBytes] = await Promise.all([
    deflateRawPresentationObject.arrayBuffer(),
    deflateRawResultReferenceObject.arrayBuffer(),
  ]);
  const deflateRawPresentationDecoded = await decodeArchiveStorage(
    new Uint8Array(deflateRawPresentationStoredBytes),
    deflateRawPresentationObject.customMetadata,
  );
  const deflateRawReferenceDecoded = await decodeArchiveStorage(
    new Uint8Array(deflateRawReferenceStoredBytes),
    deflateRawResultReferenceObject.customMetadata,
  );
  if (
    deflateRawPresentationDecoded.format !== "deflate-raw" ||
    deflateRawReferenceDecoded.format !== "result-reference" ||
    !Buffer.from(deflateRawPresentationDecoded.bytes).equals(Buffer.from(presentationBytes)) ||
    !Buffer.from(deflateRawReferenceDecoded.bytes).equals(Buffer.from(referenceBytes)) ||
    deflateRawPresentationObject.customMetadata.fusou_canonical_sha256 !== record.presentation_id ||
    deflateRawResultReferenceObject.customMetadata.fusou_canonical_result_sha256 !== record.result_sha256 ||
    deflateRawResultReferenceObject.customMetadata.fusou_presentation_sha256 !== record.presentation_id
  ) {
    throw new Error("raw-deflate Result-reference candidate R2 bytes or metadata are inconsistent");
  }
  const deflateRawReadDecodeMs = performance.now() - deflateRawReadStartedAt;

  const deflateRawPresentationPath = join(run, "archive-readback-presentation-deflate-raw.bin");
  await writePrivateFile(deflateRawPresentationPath, deflateRawPresentationDecoded.bytes);
  const deflateRawIndependentStartedAt = performance.now();
  const deflateRawIndependent = await runIndependentRequireInfoCli(
    deflateRawPresentationPath,
    run,
    resultVerificationConfig,
    session,
    identity,
    trust,
  );
  const deflateRawIndependentVerifyMs = performance.now() - deflateRawIndependentStartedAt;
  const deflateRawRestoreStartedAt = performance.now();
  const deflateRawRestoredResultBytes = await restoreArchivedResultRangeReference({
    referenceBytes: deflateRawReferenceDecoded.bytes,
    presentationBytes: deflateRawPresentationDecoded.bytes,
    unsignedResultCanonicalJson: deflateRawIndependent.unsignedResultCanonicalJson,
    expectedPresentationSha256: record.presentation_id,
    expectedResultSha256: record.result_sha256,
    expectedResultByteLength: resultBytes.byteLength,
    attachResultSignature: (unsignedJson, signatureBytes) =>
      attach_verifier_result_signature(unsignedJson, signatureBytes),
  });
  const deflateRawMemberId = verifyArchivedResult(
    deflateRawRestoredResultBytes,
    deflateRawPresentationDecoded.bytes,
    resultVerificationConfig,
    session,
    identity,
    record,
  );
  if (
    !Buffer.from(deflateRawRestoredResultBytes).equals(Buffer.from(resultBytes)) ||
    deflateRawMemberId !== independent.memberId
  ) {
    throw new Error("raw-deflate Result-reference did not restore the exact signed Session Result");
  }
  const deflateRawRestoreVerifyMs = performance.now() - deflateRawRestoreStartedAt;

  const [presentationHead, resultReferenceHead] = await Promise.all([
    bucket.head(presentationKey),
    bucket.head(resultReferenceKey),
  ]);
  const objects = await bucket.list({ prefix: `${candidatePrefix}/`, limit: 10 });
  const [deflateRawPresentationHead, deflateRawResultReferenceHead] = await Promise.all([
    deflateRawBucket.head(deflateRawPresentationKey),
    deflateRawBucket.head(deflateRawResultReferenceKey),
  ]);
  const deflateRawObjects = await deflateRawBucket.list({ prefix: `${candidatePrefix}/`, limit: 10 });
  if (
    !presentationHead ||
    !resultReferenceHead ||
    objects.objects.length !== 2 ||
    !deflateRawPresentationHead ||
    !deflateRawResultReferenceHead ||
    deflateRawObjects.objects.length !== 2
  ) {
    throw new Error("compact Result candidate physical R2 inventory is incomplete");
  }
  const gzipReferenceTotalBytes = presentationHead.size + resultReferenceHead.size;
  const deflateRawReferenceTotalBytes = deflateRawPresentationHead.size + deflateRawResultReferenceHead.size;
  if (deflateRawReferenceTotalBytes >= gzipReferenceTotalBytes) {
    throw new Error("raw-deflate Presentation plus Result-reference did not reduce R2 bytes below gzip");
  }
  const rssAfter = process.memoryUsage().rss;
  const gzipReference = {
    objects: [
      { role: "presentation", size_bytes: presentationHead.size },
      { role: "result-range-reference", size_bytes: resultReferenceHead.size },
    ],
    object_count: objects.objects.length,
    total_bytes: gzipReferenceTotalBytes,
    r2_operations: { put: 2, get: 2, head: 2, list: 1 },
  };
  const deflateRawReference = {
    objects: [
      { role: "presentation", size_bytes: deflateRawPresentationHead.size },
      { role: "result-range-reference", size_bytes: deflateRawResultReferenceHead.size },
    ],
    object_count: deflateRawObjects.objects.length,
    total_bytes: deflateRawReferenceTotalBytes,
    r2_operations: { put: 2, get: 2, head: 2, list: 1 },
  };
  const savedBytesVsGzipReference = gzipReferenceTotalBytes - deflateRawReferenceTotalBytes;
  return {
    status: "LOCAL_R2_COMPARISON_COPY",
    same_canonical_pair: true,
    presentation_canonical_bytes: presentationBytes.byteLength,
    result_canonical_bytes: resultBytes.byteLength,
    result_reference_payload_bytes: referenceBytes.byteLength,
    disclosed_range_bytes_replaced: reference.omitted_ranges.decoded_bytes,
    disclosed_range_json_bytes_replaced: reference.omitted_ranges.json_bytes,
    gzip_reference: gzipReference,
    deflate_raw_reference: deflateRawReference,
    objects: deflateRawReference.objects,
    object_count: deflateRawReference.object_count,
    total_bytes: deflateRawReference.total_bytes,
    existing_gzip_total_bytes: gzipReferenceTotalBytes,
    saved_bytes_vs_gzip: savedBytesVsGzipReference,
    reduction_percent_vs_gzip: Number((savedBytesVsGzipReference / gzipReferenceTotalBytes * 100).toFixed(2)),
    previous_full_result_gzip_total_bytes: existingGzipBytes,
    r2_operations: deflateRawReference.r2_operations,
    timings_ms: {
      presentation_gzip: presentationEncodeMs,
      presentation_deflate_raw: deflateRawPresentationEncodeMs,
      result_reference_build_and_gzip: referenceEncodeAndGzipMs,
      r2_put: putMs,
      r2_get_and_decode: readDecodeMs,
      independent_cli_verify: independentVerifyMs,
      restore_signature_receipt_and_session: restoreVerifyMs,
      deflate_raw_r2_put: deflateRawPutMs,
      deflate_raw_r2_get_and_decode: deflateRawReadDecodeMs,
      deflate_raw_independent_cli_verify: deflateRawIndependentVerifyMs,
      deflate_raw_restore_signature_receipt_and_session: deflateRawRestoreVerifyMs,
      total: performance.now() - candidateStartedAt,
    },
    admin_process_rss_sample_bytes: {
      before: rssBefore,
      after: rssAfter,
      peak: "NOT_MEASURED",
    },
    restored_result: "EXACT_BYTES_SIGNATURE_CONSUME_RECEIPT_AND_SESSION_VERIFIED",
    independent_cli: "VERIFIED",
    different_session_presentation_digest_rejected: true,
    changed_result_signature_rejected: true,
    truncated_gzip_rejected: true,
    normal_archive_http_support: "VERIFIED",
  };
}

async function startAdminServer(run, runtime, token, enableArchiveHttps) {
  await writePrivateFile(join(run, "production-queue-admin-token"), `${token}\n`);
  const server = http.createServer((request, response) => {
    void (async () => {
      if (request.method === "GET" && request.url === "/health") {
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ ok: true, worker: workerName, queue: queueName }));
        return;
      }
      if (!secureEqual(request.headers.authorization?.replace(/^Bearer /, ""), token)) {
        response.writeHead(401).end();
        return;
      }
      const body = JSON.parse(await readRequestBody(request));
      if (request.method === "POST" && request.url === "/barrier/hold") {
        const barrierResponse = await runtime.barrier.fetch(
          `https://queue-barrier.invalid/hold?job_id=${encodeURIComponent(body.job_id)}`,
          { method: "POST" },
        );
        response.writeHead(barrierResponse.status, { "Content-Type": "text/plain" });
        response.end(await barrierResponse.text());
        return;
      }
      if (request.method === "POST" && request.url === "/dispatch") {
        if (!body.message || typeof body.message !== "object" || Array.isArray(body.message)) {
          response.writeHead(400).end();
          return;
        }
        const dispatched = await runtime.dispatcher.fetch("http://queue-dispatcher/dispatch", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${runtime.dispatchToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ message: body.message, attempts: 1 }),
        });
        response.writeHead(dispatched.status, { "Content-Type": "application/json" });
        response.end(await dispatched.text());
        return;
      }
      if (request.method === "POST" && request.url === "/inspect") {
        const snapshot = await inspectJob(runtime, body);
        const metrics = await runtime.queue.metrics();
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ ...snapshot, queue_backlog_count: metrics.backlogCount }));
        return;
      }
      if (request.method === "POST" && request.url === "/archive-readback") {
        await enableArchiveHttps();
        const result = await performArchiveReadback(run, runtime, body.session_id, {
          usageCondition: body.usage_condition ?? "both",
          trialCount: body.trial_count ?? 3,
          fixtureProfile: body.fixture_profile ?? "unspecified",
        });
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify(result));
        return;
      }
      if (request.method === "POST" && request.url === "/archive-storage-comparison") {
        const result = await performArchiveStorageComparison(run, runtime, body.session_id);
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify(result));
        return;
      }
      if (request.method === "POST" && request.url === "/barrier/status") {
        const barrierResponse = await runtime.barrier.fetch(
          `https://queue-barrier.invalid/status?job_id=${encodeURIComponent(body.job_id)}`,
        );
        response.writeHead(barrierResponse.status, { "Content-Type": "application/json" });
        response.end(await barrierResponse.text());
        return;
      }
      if (request.method === "POST" && request.url === "/barrier/release") {
        const barrierResponse = await runtime.barrier.fetch(
          `https://queue-barrier.invalid/release?job_id=${encodeURIComponent(body.job_id)}`,
          { method: "POST" },
        );
        response.writeHead(barrierResponse.status, { "Content-Type": "application/json" });
        response.end(await barrierResponse.text());
        return;
      }
      response.writeHead(404).end();
    })().catch((error) => {
      const message = error instanceof Error ? error.message : "unknown";
      console.error(JSON.stringify({
        event: "local-production-queue-admin-error",
        error: message,
      }));
      if (response.headersSent) {
        response.end();
        return;
      }
      response.writeHead(500, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ error: message }));
    });
  });
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(19004, "127.0.0.1", resolveListen);
  });
  return { server, token };
}

async function serve() {
  const run = runDirectory();
  const serviceCertificate = await readFile(join(run, "service-relay.crt"));
  const config = await readJson(join(run, "local-test-config.json"));
  const serviceRelay = await startServiceRelay(run, config.supabase_url, serviceCertificate);
  const stopObservationLogCapture = startQueueObservationLogCapture(run);
  let runtime;
  let admin;
  try {
    runtime = await startRuntime(run, serviceCertificate);
    const enableArchiveHttps = async () => {
      if (runtime.archiveHttpsReady) return;
      const previousRuntime = runtime;
      await previousRuntime.miniflare.dispose();
      const httpsRuntime = await startRuntime(run, serviceCertificate, {
        httpsListener: true,
        adminToken: previousRuntime.adminToken,
        queueBarrier: previousRuntime.barrier,
      });
      Object.assign(runtime, httpsRuntime);
      process.stdout.write(JSON.stringify({
        event: "local-production-queue-worker-restarted",
        listener: "verified-https",
        archive_endpoint: archiveEndpoint,
        wasm_sha256: runtime.wasmSha256,
      }) + "\n");
    };
    admin = await startAdminServer(run, runtime, runtime.adminToken, enableArchiveHttps);
    process.stdout.write(JSON.stringify({
      event: "local-production-queue-worker-ready",
      worker_url: runtime.config.worker_url,
      admin_url: "http://127.0.0.1:19004",
      execution_mode: "queue",
      outbound_origins: "loopback-only-over-verified-local-tls",
      wasm_sha256: runtime.wasmSha256,
    }) + "\n");
    await new Promise((resolveClose) => {
      let closing = false;
      const close = async () => {
        if (closing) return;
        closing = true;
        if (admin) await new Promise((resolveServer) => admin.server.close(resolveServer));
        serviceRelay.close();
        await runtime.miniflare.dispose();
        stopObservationLogCapture();
        resolveClose();
      };
      process.once("SIGINT", close);
      process.once("SIGTERM", close);
    });
  } catch (error) {
    serviceRelay.close();
    if (runtime) await runtime.miniflare.dispose();
    stopObservationLogCapture();
    throw error;
  }
}

async function serveWeb() {
  const run = runDirectory();
  const webRoot = resolve(coordinatorRoot, "../FUSOU-WEB");
  const webEnvironment = parseEnvFile(await readFile(join(run, "web.env"), "utf8"));
  if (!webEnvironment.SUPABASE_URL || !webEnvironment.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error("the task-owned WEB environment is incomplete");
  }
  webEnvironment.PUBLIC_SITE_URL = "https://tlsn-web.fusou.test";
  const webEnvironmentFile = join(run, "web-local-production.env");
  await writePrivateFile(webEnvironmentFile, envText(webEnvironment));
  const generatedConfig = readAndValidateTestplayBuiltConfig();
  const serverDirectory = resolve(webRoot, "dist-tlsn-testplay/server");
  const localConfig = {
    ...generatedConfig,
    main: resolve(serverDirectory, generatedConfig.main),
    assets: {
      ...generatedConfig.assets,
      directory: resolve(serverDirectory, generatedConfig.assets.directory),
    },
    workers_dev: true,
    vars: {
      ...generatedConfig.vars,
      PUBLIC_SITE_URL: webEnvironment.PUBLIC_SITE_URL,
    },
  };
  delete localConfig.routes;
  const localConfigPath = join(run, "wrangler.local-production-queue.json");
  await writePrivateFile(localConfigPath, `${JSON.stringify(localConfig)}\n`);
  const wranglerCwd = join(run, "wrangler-cwd");
  const persistPath = join(run, "web-wrangler-persist");
  await mkdir(wranglerCwd, { recursive: true, mode: 0o700 });
  await mkdir(persistPath, { recursive: true, mode: 0o700 });
  const safeEnvironment = {};
  for (const key of ["HOME", "PATH", "TMP", "TEMP", "TMPDIR", "PNPM_HOME", "COREPACK_HOME"]) {
    if (process.env[key]) safeEnvironment[key] = process.env[key];
  }
  Object.assign(safeEnvironment, {
    CI: "true",
    NO_COLOR: "1",
    WRANGLER_SEND_METRICS: "false",
    CLOUDFLARE_CF_FETCH_ENABLED: "false",
  });
  const args = [
    "exec",
    "wrangler",
    "dev",
    "--config",
    localConfigPath,
    "--cwd",
    wranglerCwd,
    "--env-file",
    webEnvironmentFile,
    "--local",
    "--ip",
    "127.0.0.1",
    "--port",
    "8788",
    "--persist-to",
    persistPath,
    "--log-level",
    "warn",
    "--show-interactive-dev-session=false",
  ];
  const child = spawn("pnpm", args, { cwd: webRoot, env: safeEnvironment, stdio: "inherit" });
  process.stdout.write(JSON.stringify({
    event: "local-isolated-web-starting",
    listen: "127.0.0.1:8788",
    wrangler_config: localConfigPath,
    private_env_file: webEnvironmentFile,
    dotenv_search_directory: wranglerCwd,
    remote_bindings: false,
    cloudflare_cf_fetch_enabled:
      safeEnvironment.CLOUDFLARE_CF_FETCH_ENABLED !== "false",
  }) + "\n");
  await new Promise((resolveExit, rejectExit) => {
    let shuttingDown = false;
    const stop = () => {
      if (shuttingDown) return;
      shuttingDown = true;
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    child.once("error", rejectExit);
    child.once("exit", (code, signal) => {
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
      if (shuttingDown || code === 0) resolveExit();
      else rejectExit(new Error(`local WEB exited with ${code ?? signal ?? "unknown status"}`));
    });
  });
}

async function requireIdentity(config) {
  const identity = await readJson(process.env.FUSOU_LOCAL_DEVICE_IDENTITY ?? config.identity_file);
  if (!identity?.access_token || !identity?.device_private_key_pkcs8) {
    throw new Error("a signed-in local Auth user and registered device are required");
  }
  return identity;
}

async function requireSession(config, sessionId, { allowExpired = false } = {}) {
  if (!/^[0-9a-f-]{36}$/i.test(sessionId ?? "")) throw new Error("a fresh Worker Session ID is required");
  const session = await readJson(join(config.sessions_directory, `${sessionId}.json`));
  const expiresAt = Date.parse(session.expires_at);
  if (!Number.isFinite(expiresAt) || (!allowExpired && expiresAt <= Date.now())) {
    throw new Error("Worker Session has expired or has an invalid expiry");
  }
  return session;
}

async function prepareNotaryLoadSessions(primarySessionId) {
  const run = runDirectory();
  const config = await readJson(join(run, "local-test-config.json"));
  const primarySession = await requireSession(config, primarySessionId);
  const outputDirectory = dirname(presentationFilePath(run));
  const poolDirectory = join(outputDirectory, "notary-load-sessions");
  await mkdir(poolDirectory, { recursive: true, mode: 0o700 });
  await chmod(poolDirectory, 0o700);
  if ((await readdir(poolDirectory)).length !== 0) {
    throw new Error("Notary load Session pool must be empty; use a fresh private output directory");
  }

  const workerEnvironment = parseEnvFile(await readFile(join(run, "worker.env"), "utf8"));
  const privateKeyPkcs8 = workerEnvironment.TLSN_PRODUCTION_SESSION_AUTHORITY_SIGNING_PRIVATE_KEY_PKCS8;
  if (typeof privateKeyPkcs8 !== "string" || !privateKeyPkcs8) {
    throw new Error("local Session Authority signing key is unavailable");
  }
  const privateKey = createPrivateKey({
    key: Buffer.from(privateKeyPkcs8, "base64url"),
    format: "der",
    type: "pkcs8",
  });
  const publicKeySpki = createPublicKey(privateKey)
    .export({ format: "der", type: "spki" })
    .toString("base64url");
  if (publicKeySpki !== config.session_authority_public_key_spki) {
    throw new Error("local Session Authority private key does not match the pinned public key");
  }

  const bindingPrefix = Buffer.from("FUSOU-ATTESTATION-BINDING-V1\0");
  const commitmentPrefix = Buffer.from("FUSOU-SESSION-DEVICE-COMMITMENT-V1\0");
  const deviceIdBytes = Buffer.from(primarySession.device_id, "utf8");
  const deviceIdSha256 = createHash("sha256")
    .update(Buffer.concat([commitmentPrefix, deviceIdBytes]))
    .digest();
  const sessionIds = new Set([primarySession.session_id]);
  const deviceChallenges = new Set();
  const now = Date.now();
  for (let sequence = 2; sequence <= 10; sequence += 1) {
    const sessionId = randomUUID();
    const sessionBytes = Buffer.from(sessionId.replaceAll("-", ""), "hex");
    const bindingNonce = randomBytes(32);
    const binding = Buffer.concat([
      bindingPrefix,
      Buffer.from([0, sessionBytes.length]),
      sessionBytes,
      Buffer.from([0, bindingNonce.length]),
      bindingNonce,
    ]).toString("base64url");
    const deviceChallenge = randomBytes(32);
    const challengeEncoded = deviceChallenge.toString("base64url");
    if (sessionIds.has(sessionId) || deviceChallenges.has(challengeEncoded)) {
      throw new Error("generated duplicate Notary load Session or device challenge");
    }
    sessionIds.add(sessionId);
    deviceChallenges.add(challengeEncoded);
    const issuedAtMs = now + sequence;
    const expiresAtMs = issuedAtMs + 30 * 60 * 1000;
    const signingBytes = attestationSessionContextGrantSigningBytes({
      signerKeyId: config.session_authority_key_id,
      sessionId,
      bindingValue: binding,
      deviceIdSha256,
      deviceChallenge,
      issuedAtMs,
      expiresAtMs,
    });
    const signature = sign(null, Buffer.from(signingBytes), privateKey);
    const sessionContextGrant = Buffer.concat([Buffer.from(signingBytes), signature])
      .toString("base64url");
    await writeJsonPrivate(join(poolDirectory, `load-session-${String(sequence).padStart(2, "0")}.json`), {
      schema_version: 1,
      session_id: sessionId,
      device_id: primarySession.device_id,
      binding,
      device_challenge: challengeEncoded,
      session_context_grant: sessionContextGrant,
      source: "worker-session-authority-signed-test-load-grant",
      issued_at_ms: issuedAtMs,
      expires_at_ms: expiresAtMs,
    });
  }
  process.stdout.write(JSON.stringify({
    primary_session_distinct: true,
    load_grants_written: 9,
    unique_session_ids: sessionIds.size === 10,
    unique_device_challenges: deviceChallenges.size === 9,
    session_authority_public_key_matches: true,
    source: "worker-session-authority-signed-test-load-grant",
  }) + "\n");
}

async function issueSession() {
  const run = runDirectory();
  const config = await readJson(join(run, "local-test-config.json"));
  for (const endpoint of [config.web_url, config.worker_url]) {
    const url = new URL(endpoint);
    if (url.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(url.hostname)) {
      throw new Error("local Session issuance must use loopback WEB and Worker endpoints");
    }
  }
  const identity = await requireIdentity(config);
  const challengeUrl = new URL("/api/auth/anonymous-sync/v2/challenge", config.web_url);
  challengeUrl.searchParams.set("device_id", identity.device_id);
  const challengeResponse = await fetch(challengeUrl, { redirect: "manual" });
  if (!challengeResponse.ok || challengeResponse.status >= 300) {
    throw new Error(`local device challenge request returned HTTP ${challengeResponse.status}`);
  }
  const challenge = await challengeResponse.json();
  const challengeExpiresAtMilliseconds =
    typeof challenge?.expires_at === "number" && Number.isSafeInteger(challenge.expires_at)
      ? challenge.expires_at * 1000
      : Number.NaN;
  if (
    typeof challenge?.nonce !== "string" ||
    !/^[a-f0-9]{64}$/.test(challenge.nonce) ||
    !Number.isSafeInteger(challengeExpiresAtMilliseconds) ||
    challengeExpiresAtMilliseconds <= Date.now()
  ) {
    throw new Error("local device challenge response is invalid or expired");
  }
  const privateKey = createPrivateKey({
    key: Buffer.from(identity.device_private_key_pkcs8, "base64url"),
    format: "der",
    type: "pkcs8",
  });
  const response = await fetch(`${config.worker_url}/attestation/session`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${identity.access_token}`,
      apikey: config.supabase_anon_key,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      device_id: identity.device_id,
      nonce: challenge.nonce,
      sig: sign(null, Buffer.from(challenge.nonce, "utf8"), privateKey).toString("base64"),
    }),
    redirect: "manual",
  });
  const session = await response.json();
  const sessionExpiresAt = Date.parse(session?.expires_at);
  const sessionChecks = {
    session_id: typeof session?.session_id === "string" && /^[0-9a-f-]{36}$/i.test(session.session_id),
    device_id_matches: session?.device_id === identity.device_id,
    binding_challenge: typeof session?.challenge === "string",
    binding: typeof session?.binding === "string",
    device_challenge: typeof session?.device_challenge === "string",
    expires_at: Number.isFinite(sessionExpiresAt) && sessionExpiresAt > Date.now(),
    receipt: Boolean(session?.session_receipt),
    context_grant: Boolean(session?.session_context_grant),
  };
  if (
    response.status !== 201 ||
    Object.values(sessionChecks).some((valid) => !valid)
  ) {
    const responseKeys = session && typeof session === "object" ? Object.keys(session) : [];
    throw new Error(`Worker Session issuance failed validation: ${JSON.stringify({
      status: response.status,
      error: typeof session?.error === "string" ? session.error : undefined,
      response_keys: responseKeys,
      checks: sessionChecks,
    })}`);
  }
  const sessionsDirectory = resolve(config.sessions_directory);
  await mkdir(sessionsDirectory, { recursive: true, mode: 0o700 });
  const sessionPath = join(sessionsDirectory, `${session.session_id}.json`);
  await writeJsonPrivate(sessionPath, {
    ...session,
    canonical_user_id: identity.user_id,
    device_auth_nonce: challenge.nonce,
  });
  process.stdout.write(JSON.stringify({
    issued: true,
    session_id: session.session_id,
    expires_at: session.expires_at,
    session_file: sessionPath,
  }) + "\n");
}

async function submitPresentation(sessionId) {
  const run = runDirectory();
  const config = await readJson(join(run, "local-test-config.json"));
  const identity = await requireIdentity(config);
  const session = await requireSession(config, sessionId);
  const presentationPath = presentationFilePath(run);
  const presentation = await readFile(presentationPath);
  if (!presentation.length) throw new Error("Complete Presentation is empty");
  const challenge = Buffer.from(session.device_challenge, "base64url");
  const privateKey = createPrivateKey({
    key: Buffer.from(identity.device_private_key_pkcs8, "base64url"),
    format: "der",
    type: "pkcs8",
  });
  const possessionBytes = tlsnDeviceProofSigningBytes({
    device_id: identity.device_id,
    session_id: session.session_id,
    binding_value: session.binding,
  }, challenge);
  const deviceProof = {
    challenge: session.device_challenge,
    sig: sign(null, Buffer.from(possessionBytes), privateKey).toString("base64"),
  };
  const response = await fetch(`${config.worker_url}/verify/tlsn`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${identity.access_token}`,
      apikey: config.supabase_anon_key,
      "Content-Type": "application/json",
      "X-FUSOU-TLSN-Response-Mode": "async",
    },
    body: JSON.stringify({
      presentation_base64: presentation.toString("base64url"),
      session_id: session.session_id,
      binding: session.binding,
      device_id: identity.device_id,
      device_proof: deviceProof,
    }),
    redirect: "manual",
  });
  const body = await response.json();
  if (response.status !== 202 || body?.status !== "queued" || typeof body.job_id !== "string") {
    throw new Error(`/verify/tlsn returned HTTP ${response.status}${body?.error ? ` (${body.error})` : ""}`);
  }
  const bindingId = sha256(Buffer.from(session.binding));
  await writeJsonPrivate(join(run, "production-queue-job.json"), {
    schema_version: 1,
    job_id: body.job_id,
    session_id: session.session_id,
    canonical_user_id: identity.user_id,
    device_id: identity.device_id,
    binding_id: bindingId,
    presentation_sha256: sha256(presentation),
    presentation_bytes: presentation.length,
    session_file: join(config.sessions_directory, `${session.session_id}.json`),
  });
  process.stdout.write(JSON.stringify({
    http_status: response.status,
    status: body.status,
    job_id: body.job_id,
    presentation_bytes: presentation.length,
    presentation_sha256: sha256(presentation),
    same_session_as_fixture: true,
  }) + "\n");
}

async function adminRequest(run, path, body) {
  const token = (await readFile(join(run, "production-queue-admin-token"), "utf8")).trim();
  const response = await fetch(`http://127.0.0.1:19004${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    redirect: "manual",
  });
  const responseBody = await response.text();
  let result;
  try {
    result = JSON.parse(responseBody);
  } catch {
    throw new Error(`local Production Queue admin returned invalid JSON with HTTP ${response.status}`);
  }
  if (!response.ok) {
    throw new Error(
      `local Production Queue admin returned HTTP ${response.status}${typeof result?.error === "string" ? ` (${result.error})` : ""}`,
    );
  }
  return result;
}

async function loadJobInputs(run) {
  const config = await readJson(join(run, "local-test-config.json"));
  const job = await readJson(join(run, "production-queue-job.json"));
  const session = await readJson(job.session_file);
  const trust = await readJson(join(run, "production-trust-summary.json"));
  return { config, job, session, trust };
}

function queueMessage(job, session, trust, record) {
  return {
    job_id: job.job_id,
    binding_id: job.binding_id,
    session_id: job.session_id,
    canonical_user_id: job.canonical_user_id,
    device_id: job.device_id,
    device_challenge: session.device_challenge,
    verification_input_source: "r2",
    verification_input_key: record.verification_input_key,
    verification_result_key: record.verification_result_key,
    origin_policy: "inventory",
    deployment_role: "production",
    origin_inventory_sha256: trust.origin_inventory_sha256,
    target_approval_artifact_sha256: trust.target_approval_artifact_sha256,
    security_registry_set_sha256: trust.security_registry_set_sha256,
    profile: "complete",
    disclosure_mode: "full",
    message_type: "tlsn-verification-v1",
    presentation_id: record.presentation_id,
  };
}

async function inspectFromAdmin(run, job) {
  return adminRequest(run, "/inspect", job);
}

function comparableState(snapshot) {
  return JSON.stringify({
    status: snapshot.status,
    verification_failure_code: snapshot.verification_failure_code,
    verification_attempt_id: snapshot.verification_attempt_id,
    verification_lease_expires_at: snapshot.verification_lease_expires_at,
    presentation_id: snapshot.presentation_id,
    verification_input_key: snapshot.verification_input_key,
    verification_result_key: snapshot.verification_result_key,
    result_sha256: snapshot.result_sha256,
    result_object_key: snapshot.result_object_key,
    objects: snapshot.objects,
  });
}

async function dispatchMessage(run, message, allowedDispositions = ["ack"]) {
  const response = await adminRequest(run, "/dispatch", { message });
  if (!allowedDispositions.includes(response.disposition)) {
    throw new Error(`Queue delivery returned unexpected disposition: ${response.disposition}`);
  }
  return response;
}

function mismatchedMessages(message) {
  const wrongDigest = sha256(Buffer.from(randomUUID()));
  const otherJob = randomUUID();
  const otherBinding = sha256(Buffer.from(randomUUID()));
  const otherPathJob = randomUUID();
  const roleMismatch = { ...message };
  delete roleMismatch.origin_inventory_sha256;
  delete roleMismatch.target_approval_artifact_sha256;
  roleMismatch.deployment_role = "canary";
  roleMismatch.origin_policy = "fixed";
  const wrongSchemaOrigin = { ...message, origin_policy: "fixed" };
  return [
    ["deployment-role", roleMismatch],
    ["origin-policy", wrongSchemaOrigin],
    ["origin-inventory-digest", { ...message, origin_inventory_sha256: wrongDigest }],
    ["target-approval-digest", { ...message, target_approval_artifact_sha256: wrongDigest }],
    ["security-registry-set-digest", { ...message, security_registry_set_sha256: wrongDigest }],
    ["binding-id", { ...message, binding_id: otherBinding }],
    ["session-id", { ...message, session_id: randomUUID() }],
    ["owner-id", { ...message, canonical_user_id: randomUUID() }],
    ["device-id", { ...message, device_id: randomUUID() }],
    ["device-challenge", { ...message, device_challenge: wrongDigest }],
    ["device-challenge-alt", { ...message, device_challenge: sha256(Buffer.from(randomUUID())) }],
    ["verification-attempt-id", { ...message, verification_attempt_id: randomUUID() }],
    ["job-id", {
      ...message,
      job_id: otherJob,
      verification_input_key: `tlsn-verification/${otherJob}/presentation.bin`,
      verification_result_key: `tlsn-verification/${otherJob}/result.json`,
    }],
    ["presentation-id", { ...message, presentation_id: wrongDigest }],
    ["input-key", {
      ...message,
      verification_input_key: `tlsn-verification/${otherPathJob}/presentation.bin`,
    }],
    ["result-key", {
      ...message,
      verification_result_key: `tlsn-verification/${otherPathJob}/result.json`,
    }],
  ];
}

async function runMismatches(jobId, phase) {
  if (!["processing", "lease"].includes(phase)) {
    throw new Error("mismatch phase must be processing or lease");
  }
  const run = runDirectory();
  const { job, session, trust } = await loadJobInputs(run);
  if (job.job_id !== jobId) throw new Error("job ID does not match the saved fresh Session");

  if (phase === "lease") {
    const deadline = Date.now() + 120_000;
    while (Date.now() < deadline) {
      const barrier = await adminRequest(run, "/barrier/status", { job_id: jobId });
      if (barrier.held === true) break;
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
    }
    const held = await adminRequest(run, "/barrier/status", { job_id: jobId });
    if (held.held !== true) throw new Error("actual Queue consumer did not reach the lease synchronization point");
  }

  let baseline = await inspectFromAdmin(run, job);
  if (phase === "processing") {
    if (
      baseline.status !== "processing" ||
      typeof baseline.queue_backlog_count !== "number" ||
      baseline.queue_backlog_count < 1
    ) {
      throw new Error("the real queue delivery was not held while the DO job was processing");
    }
  } else if (
    baseline.status !== "verifying" ||
    !baseline.verification_lease_expires_at ||
    Date.parse(baseline.verification_lease_expires_at) <= Date.now()
  ) {
    throw new Error("the real Queue consumer did not hold an active verification lease");
  }
  const message = queueMessage(job, session, trust, baseline);
  const validMessage = verificationQueueMessageSchema.safeParse(message);
  if (!validMessage.success) throw new Error("reconstructed Queue message does not satisfy the existing schema");
  const mismatchCases = mismatchedMessages(message);
  const casesForPhase = phase === "lease"
    ? mismatchCases.filter(([name]) => name === "job-id")
    : mismatchCases;
  const results = [];
  try {
    for (const [name, invalidMessage] of casesForPhase) {
      const delivery = await dispatchMessage(run, invalidMessage);
      const after = await inspectFromAdmin(run, job);
      if (comparableState(after) !== comparableState(baseline)) {
        throw new Error(`mismatched ${name} delivery changed the legitimate DO job or R2 objects`);
      }
      results.push({ mismatch: name, delivery: delivery.disposition, unchanged: true });
      baseline = after;
    }
  } finally {
    if (phase === "lease") await releaseBarrier(jobId);
  }
  process.stdout.write(JSON.stringify({
    phase,
    job_id: jobId,
    legitimate_job_status: baseline.status,
    active_lease_preserved: phase === "lease",
    mismatches: results,
    all_state_unchanged: results.every((result) => result.unchanged),
  }) + "\n");
}

async function health() {
  const run = runDirectory();
  const config = await readJson(join(run, "local-test-config.json"));
  const trust = await readJson(join(run, "production-trust-summary.json"));
  const response = await fetch(`${config.worker_url}/health`, { redirect: "manual" });
  const body = await response.json();
  if (
    response.status !== 200 ||
    body.ok !== true ||
    body.execution_mode !== "queue" ||
    body.execution_binding_configured !== true ||
    body.security_identity?.trust_contract_valid !== true ||
    body.origin_inventory_sha256 !== trust.origin_inventory_sha256 ||
    body.target_approval_artifact_sha256 !== trust.target_approval_artifact_sha256 ||
    body.security_registry_set_sha256 !== trust.security_registry_set_sha256
  ) {
    throw new Error("Production health did not validate the explicit Queue binding and pinned local trust contract");
  }
  process.stdout.write(JSON.stringify({
    http_status: response.status,
    ok: body.ok,
    execution_mode: body.execution_mode,
    execution_binding_configured: body.execution_binding_configured,
    trust_contract_valid: body.security_identity.trust_contract_valid,
    origin_inventory_sha256: body.origin_inventory_sha256,
    target_approval_artifact_sha256: body.target_approval_artifact_sha256,
    security_registry_set_sha256: body.security_registry_set_sha256,
    production_trust_root_bound: false,
  }) + "\n");
}

async function callbackProbe() {
  const run = runDirectory();
  const config = await readJson(join(run, "local-test-config.json"));
  const response = await fetch(`${config.worker_url}/internal/tlsn/verification-complete`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
    redirect: "manual",
  });
  const body = await response.json();
  if (response.status !== 404 || body?.error !== "not_found") {
    throw new Error("Queue-mode Worker did not reject the external completion callback route");
  }
  process.stdout.write(JSON.stringify({
    http_status: response.status,
    error: body.error,
    queue_mode_external_callback_rejected: true,
  }) + "\n");
}

async function status(jobId) {
  const run = runDirectory();
  const { config, job, session } = await loadJobInputs(run);
  if (job.job_id !== jobId) throw new Error("job ID does not match the saved Queue job");
  const identity = await requireIdentity(config);
  const deadline = Date.now() + 120_000;
  let response;
  let body;
  let responseBytes;
  let terminalOutcome;
  while (Date.now() < deadline) {
    response = await fetch(`${config.worker_url}/verify/tlsn/status`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${identity.access_token}`,
        apikey: config.supabase_anon_key,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        job_id: job.job_id,
        session_id: job.session_id,
        binding_id: job.binding_id,
        canonical_user_id: job.canonical_user_id,
        device_id: job.device_id,
        profile: "complete",
      }),
      redirect: "manual",
    });
    responseBytes = Buffer.from(await response.arrayBuffer());
    try {
      body = JSON.parse(responseBytes.toString("utf8"));
    } catch {
      body = null;
    }
    if (response.status === 200) {
      if (body?.verified === false && body?.status === "not_verified") {
        terminalOutcome = "not_verified";
        break;
      }
      if (
        body?.verified === true &&
        typeof body?.result?.signature === "string" &&
        typeof body?.result?.verified_member_id === "string"
      ) {
        terminalOutcome = "verified";
        break;
      }
      throw new Error("status endpoint returned an unexpected terminal body");
    }
    if (response.status !== 202) throw new Error(`status endpoint returned unexpected HTTP ${response.status}`);
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
  }
  if (response?.status !== 200 || !terminalOutcome) {
    throw new Error("Production Worker did not report a terminal verification status");
  }
  const snapshot = await inspectFromAdmin(run, job);
  if (terminalOutcome === "not_verified") {
    const successArchives = snapshot.objects.filter((object) => {
      const match = /^tlsn-verification\/([^/]+)\/(.+)$/.exec(object.key);
      return match !== null && match[1] === job.job_id && match[2] !== "presentation.bin";
    });
    if (snapshot.status !== "failed" || snapshot.result_sha256 !== null || successArchives.length > 0) {
      throw new Error("Production verification failure created a Result or success archive");
    }
    await writeJsonPrivate(join(run, "production-queue-outcome.json"), {
      job_id: jobId,
      status_http_status: response.status,
      verified: false,
      status: "not_verified",
      verification_failure_code: snapshot.verification_failure_code,
      result_sha256: snapshot.result_sha256,
      objects: snapshot.objects.map(({ key, size, sha256: digest }) => ({ key, size, sha256: digest })),
    });
    process.stdout.write(JSON.stringify({
      status_http_status: response.status,
      verified: false,
      status: "not_verified",
      verification_failure_code: snapshot.verification_failure_code,
      result_committed: false,
      success_archive_object_count: successArchives.length,
      queue_backlog_count: snapshot.queue_backlog_count,
      r2_objects: snapshot.objects,
      session_matches: session.session_id === job.session_id,
    }) + "\n");
    return;
  }
  const resultSha256 = sha256(responseBytes);
  if (
    snapshot.status !== "consumed" ||
    snapshot.result_sha256 !== resultSha256 ||
    !snapshot.result_object_key ||
    snapshot.queue_backlog_count !== 0
  ) {
    throw new Error("Production Worker result, DO status, or Queue completion did not agree");
  }
  await writeJsonPrivate(join(run, "production-queue-outcome.json"), {
    job_id: jobId,
    status_http_status: response.status,
    verified: true,
    status: "verified",
    result_sha256: resultSha256,
    result_bytes: responseBytes.byteLength,
    result_object_key: snapshot.result_object_key,
    objects: snapshot.objects.map(({ key, size, sha256: digest }) => ({ key, size, sha256: digest })),
  });
  process.stdout.write(JSON.stringify({
    status_http_status: response.status,
    verified: true,
    status: "verified",
    result_committed: true,
    result_sha256: resultSha256,
    result_bytes: responseBytes.byteLength,
    result_object_key: snapshot.result_object_key,
    queue_backlog_count: snapshot.queue_backlog_count,
    r2_objects: snapshot.objects,
    session_matches: session.session_id === job.session_id,
  }) + "\n");
}

async function verifyQueueRedelivery(jobId) {
  const run = runDirectory();
  const { job, session, trust } = await loadJobInputs(run);
  if (job.job_id !== jobId) throw new Error("job ID does not match the saved Queue job");
  const before = await inspectFromAdmin(run, job);
  if (
    before.status !== "consumed" ||
    !before.result_sha256 ||
    !before.result_object_key ||
    before.queue_backlog_count !== 0
  ) {
    throw new Error("Queue redelivery requires a terminal consumed job");
  }
  const validMessage = verificationQueueMessageSchema.safeParse(queueMessage(job, session, trust, before));
  if (!validMessage.success) throw new Error("saved Queue job does not reconstruct a valid redelivery message");
  const beforeArchive = await adminRequest(run, "/archive-readback", { session_id: session.session_id });
  if (beforeArchive.archive_readback !== "PASS") throw new Error("pre-redelivery archive readback failed");
  const delivery = await dispatchMessage(run, validMessage.data, ["ack", "confirm_result"]);
  const after = await inspectFromAdmin(run, job);
  if (comparableState(after) !== comparableState(before) || after.queue_backlog_count !== 0) {
    throw new Error("Queue redelivery changed the consumed DO result or R2 objects");
  }
  const afterArchive = await adminRequest(run, "/archive-readback", { session_id: session.session_id });
  if (
    afterArchive.archive_readback !== "PASS" ||
    afterArchive.catalog_sha256 !== beforeArchive.catalog_sha256 ||
    afterArchive.presentation_sha256 !== beforeArchive.presentation_sha256 ||
    afterArchive.result_sha256 !== beforeArchive.result_sha256
  ) {
    throw new Error("Queue redelivery changed the committed archive catalog or its canonical bytes");
  }
  process.stdout.write(JSON.stringify({
    redelivery_disposition: delivery.disposition,
    consumed_status_unchanged: true,
    queue_backlog_count: after.queue_backlog_count,
    r2_object_count_before: before.objects.length,
    r2_object_count_after: after.objects.length,
    catalog_sha256: afterArchive.catalog_sha256,
    result_sha256: afterArchive.result_sha256,
    result_signature: afterArchive.result_signature,
    consume_receipt: afterArchive.consume_receipt,
    independent_cli: afterArchive.independent_cli,
  }) + "\n");
}

async function verifyLogs(jobId) {
  const run = runDirectory();
  const raw = await readFile(join(run, "production-worker.log"), "utf8");
  const observations = [];
  let unsafeObservationFound = false;
  for (const line of raw.split(/\r?\n/)) {
    const start = line.indexOf('{"event":"local-production-queue-');
    if (start < 0) continue;
    try {
      const event = JSON.parse(line.slice(start));
      if (!isSafeQueueObservationEvent(event)) {
        unsafeObservationFound = true;
        continue;
      }
      observations.push(event);
    } catch {
      unsafeObservationFound = true;
    }
  }
  const jobObservations = observations.filter((entry) => entry.job_id === jobId);
  const handlerObservations = observations.filter((entry) =>
    entry.event === "local-production-queue-handler"
  );
  const actualDeliveries = jobObservations.filter((entry) =>
    entry.event === "local-production-queue-handler" &&
    entry.delivery === "actual_queue"
  );
  const controlledDeliveries = handlerObservations.filter((entry) =>
    entry.job_id === jobId &&
    entry.delivery === "controlled_dispatch"
  );
  const failure = jobObservations.find((entry) =>
    entry.event === "local-production-queue-verification-failure"
  );
  const wasmCallFailures = jobObservations.filter((entry) =>
    entry.event === "local-production-queue-wasm-call-failure"
  );
  const wasmCallFailure = wasmCallFailures[0];
  if (
    unsafeObservationFound ||
    actualDeliveries.length < 1 ||
    controlledDeliveries.length < 13 ||
    failure?.stage !== "wasm_verification" ||
    !hasExactFields(
      failure,
      safeQueueObservationFields["local-production-queue-verification-failure"],
    ) ||
    wasmCallFailures.length !== 1 ||
    ![
      "inspect_alpha15_server_identity",
      "result_generation_verification",
    ].includes(wasmCallFailure?.wasm_call) ||
    !["wasm_string", "javascript_error", "other_value"].includes(wasmCallFailure?.exception_kind) ||
    !["certificate_path_invalid", "server_name_invalid", "unknown"].includes(wasmCallFailure?.diagnostic_code) ||
    !hasExactFields(
      wasmCallFailure,
      safeQueueObservationFields["local-production-queue-wasm-call-failure"],
    )
  ) {
    throw new Error("Worker log does not prove actual Queue delivery and a safely classified WASM call failure");
  }
  process.stdout.write(JSON.stringify({
    job_id: jobId,
    actual_queue_deliveries: actualDeliveries.length,
    controlled_queue_handler_deliveries: controlledDeliveries.length,
    failure_stage: failure.stage,
    failure_code: failure.failure_code,
    wasm_call: wasmCallFailure.wasm_call,
    exception_kind: wasmCallFailure.exception_kind,
    diagnostic_code: wasmCallFailure.diagnostic_code,
    wasm_stage_reached: true,
  }) + "\n");
}

async function releaseBarrier(jobId) {
  const run = runDirectory();
  const result = await adminRequest(run, "/barrier/release", { job_id: jobId });
  if (result.released !== true) throw new Error("Production Queue lease barrier was not held");
  process.stdout.write(JSON.stringify({ job_id: jobId, barrier_released: true }) + "\n");
}

async function archiveReadback(
  sessionId,
  usageCondition = "both",
  fixtureProfile = "unspecified",
  sampleCountArgument = "6",
  outputPathArgument,
) {
  const run = runDirectory();
  if (!["both", "result-with-held-presentation", "result-without-presentation"].includes(usageCondition)) {
    throw new Error("archive-readback usage condition is unsupported");
  }
  if (!["repeated", "structured", "lower-compressibility", "unspecified"].includes(fixtureProfile)) {
    throw new Error("archive-readback fixture profile is unsupported");
  }
  const trialCount = Number(sampleCountArgument);
  if (!Number.isSafeInteger(trialCount) || trialCount < 1 || trialCount > 10) {
    throw new Error("archive-readback sample count must be between 1 and 10");
  }
  if (
    (usageCondition !== "both" || fixtureProfile !== "unspecified") &&
    !outputPathArgument
  ) {
    throw new Error("profiled archive-readback measurements require a persistent output JSON path");
  }
  let inputFixture;
  if (fixtureProfile !== "unspecified") {
    const manifest = await readJson(join(run, "responses/manifest.json"));
    const fixture = Array.isArray(manifest)
      ? manifest.find((entry) => entry.profile === fixtureProfile)
      : undefined;
    if (
      !fixture ||
      typeof fixture.wire_sha256 !== "string" ||
      !Number.isSafeInteger(fixture.wire_bytes) ||
      !Number.isSafeInteger(fixture.wire_gzip_bytes)
    ) {
      throw new Error("synthetic response manifest does not identify the selected fixture profile");
    }
    inputFixture = Object.fromEntries([
      "profile",
      "wire_bytes",
      "wire_delta_bytes",
      "wire_sha256",
      "wire_gzip_bytes",
      "json_bytes",
      "json_gzip_bytes",
      "chunk_count",
      "item_count",
      "transfer_encoding",
      "content_encoding",
    ].map((key) => [key, fixture[key]]));
  }
  let outputPath;
  if (outputPathArgument) {
    outputPath = resolve(outputPathArgument);
    const outputRelativeToRun = relative(resolve(run), outputPath);
    if (
      outputRelativeToRun === "" ||
      (!outputRelativeToRun.startsWith(`..${sep}`) &&
        outputRelativeToRun !== ".." &&
        !outputRelativeToRun.startsWith(sep))
    ) {
      throw new Error("archive-readback measurement JSON must be outside the private run directory");
    }
    try {
      await readFile(outputPath);
      throw new Error("archive-readback measurement JSON path already exists; refusing to overwrite it");
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
  let result;
  try {
    result = await adminRequest(run, "/archive-readback", {
      session_id: sessionId,
      usage_condition: usageCondition,
      fixture_profile: fixtureProfile,
      trial_count: trialCount,
    });
  } catch (error) {
    if (outputPath) {
      await writeJsonPrivate(outputPath, {
        schema_version: 1,
        status: "FAILED",
        fixture_profile: fixtureProfile,
        usage_condition: usageCondition,
        trial_count_per_method: trialCount,
        input_fixture: inputFixture ?? null,
        failure: {
          stage: "archive-readback-request",
          error_name: error instanceof Error ? error.name : "UnknownError",
        },
      });
    }
    throw error;
  }
  const comparison = result.archive_http_worker_listener_comparison;
  const methodsVerified =
    comparison?.by_method?.canonical_gzip?.all_trials_verified === true &&
    comparison?.by_method?.result_reference_gzip?.all_trials_verified === true;
  if (outputPath) {
    const measurementArtifact = {
      schema_version: 1,
      status: methodsVerified && result.archive_readback === "PASS" ? "PASS" : "FAILED",
      recorded_at_utc: new Date().toISOString(),
      fixture_profile: fixtureProfile,
      usage_condition: usageCondition,
      trial_count_per_method: trialCount,
      input_fixture: inputFixture ?? null,
      candidate_source_sha: comparison?.catalog_source_sha ?? null,
      worker_wasm_sha256: comparison?.worker_wasm_sha256 ?? null,
      result,
    };
    await writeJsonPrivate(outputPath, measurementArtifact);
  }
  if (
    result.archive_readback !== "PASS" ||
    result.independent_cli !== "VERIFIED" ||
    !methodsVerified
  ) {
    throw new Error("local Production Queue archive readback did not complete independent verification");
  }
  process.stdout.write(JSON.stringify({
    ...result,
    measurement_json_path: outputPathArgument ? resolve(outputPathArgument) : null,
  }) + "\n");
}

async function archiveStorageComparison(sessionId) {
  const run = runDirectory();
  const result = await adminRequest(run, "/archive-storage-comparison", { session_id: sessionId });
  if (
    result.same_canonical_pair !== true ||
    result.archive_http_later_readback_verified !== true ||
    !(result.gzip.total_bytes < result.identity.total_bytes) ||
    !(result.deflate_raw.total_bytes < result.gzip.total_bytes) ||
    (result.result_reference &&
      !(result.result_reference.total_bytes < result.gzip.total_bytes)) ||
    !(result.compact_result_reference_candidate.deflate_raw_reference.total_bytes <
      result.compact_result_reference_candidate.gzip_reference.total_bytes)
  ) {
    throw new Error("same-evidence local R2 storage comparison did not verify both canonical forms");
  }
  process.stdout.write(JSON.stringify(result) + "\n");
}

const [
  command,
  firstArgument,
  secondArgument,
  thirdArgument,
  fourthArgument,
  fifthArgument,
] = process.argv.slice(2);
try {
  if (command === "configure") {
    await configure();
  } else if (command === "configure-archive-readback" && firstArgument) {
    await configureArchiveReadback(firstArgument, secondArgument, thirdArgument, fourthArgument);
  } else if (command === "build-notary") {
    await buildNotary();
  } else if (command === "prepare-notary-load-sessions" && firstArgument) {
    await prepareNotaryLoadSessions(firstArgument);
  } else if (command === "issue-session") {
    await issueSession();
  } else if (command === "prepare-fixture-credentials") {
    await prepareFixtureCredentials();
  } else if (command === "prepare-fixture") {
    await prepareFixture(firstArgument);
  } else if (command === "inspect-wasm") {
    await inspectPresentationWithProductionWasm();
  } else if (command === "diagnostic-tests") {
    await testWasmExceptionClassification();
  } else if (command === "serve-web") {
    await serveWeb();
  } else if (command === "serve") {
    await serve();
  } else if (command === "health") {
    await health();
  } else if (command === "callback-probe") {
    await callbackProbe();
  } else if (command === "submit" && firstArgument) {
    await submitPresentation(firstArgument);
  } else if (command === "mismatches" && firstArgument && secondArgument) {
    await runMismatches(firstArgument, secondArgument);
  } else if (command === "status" && firstArgument) {
    await status(firstArgument);
  } else if (command === "redeliver" && firstArgument) {
    await verifyQueueRedelivery(firstArgument);
  } else if (command === "verify-logs" && firstArgument) {
    await verifyLogs(firstArgument);
  } else if (command === "release" && firstArgument) {
    await releaseBarrier(firstArgument);
  } else if (command === "archive-readback" && firstArgument) {
    await archiveReadback(firstArgument, secondArgument, thirdArgument, fourthArgument, fifthArgument);
  } else if (command === "archive-storage-comparison" && firstArgument) {
    await archiveStorageComparison(firstArgument);
  } else {
    console.error("Usage: local-production-queue-test.mjs <prepare-fixture-credentials|configure|configure-archive-readback SESSION_ID [format [JOB_ID ATTEMPT_ID]]|build-notary|prepare-notary-load-sessions SESSION_ID|issue-session|prepare-fixture [SESSION_ID]|inspect-wasm|diagnostic-tests|serve-web|serve|health|callback-probe|submit SESSION_ID|mismatches JOB_ID processing|mismatches JOB_ID lease|status JOB_ID|redeliver JOB_ID|verify-logs JOB_ID|release JOB_ID|archive-readback SESSION_ID [both|result-with-held-presentation|result-without-presentation [repeated|structured|lower-compressibility [TRIAL_COUNT [OUTPUT_JSON_PATH]]]]|archive-storage-comparison SESSION_ID>");
    process.exitCode = 2;
  }
} catch (error) {
  console.error(JSON.stringify({
    command: command ?? null,
    error: error instanceof Error ? `${error.name}: ${error.message}` : "unknown",
  }));
  process.exitCode = 1;
}
