import { spawnSync } from "node:child_process";
import { createHash, createPrivateKey, createPublicKey, randomBytes, randomUUID, sign, verify } from "node:crypto";
import { link, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  createRuntimeConfigFreshnessRequest,
  runtimeConfigManifestAudienceSha256,
  runtimeConfigFreshnessWire,
  verifyFreshnessManifestBinding,
  verifyRuntimeConfigDelegation,
  verifyRuntimeConfigFreshnessResponse,
  verifyRuntimeConfigManifestEpochPointer,
} from "../../FUSOU-TLSN-RUNTIME-CONFIG-DOMAIN/src/domain.ts";
import { observeApprovedAppWorker } from "./app-worker-deployment-reference.mjs";
import {
  createTlsnRuntimeConfigPublicationObjects,
  prepareTlsnRuntimeConfigManifest,
  tlsnRuntimeConfigApprovedConfigurationSha256,
  verifyTlsnRuntimeConfigManifestDelegation,
  verifyTlsnRuntimeConfigProductionEnvelope,
} from "./tlsn-runtime-config-manifest.mjs";
import { canonicalJson } from "./production-trust-contract.mjs";
import {
  assertSuccessorManifestSigningApproval,
  FIRST_TESTPLAY_MANIFEST_APPROVAL_AUTHORITY as authority,
  manifestSigningApprovalBytes,
  manifestSigningApprovalMessage,
} from "./tlsn-runtime-config-production-registration.mjs";
import {
  prepareTlsnRuntimeConfigReleaseUpdate,
  verifyFreshApprovedWorkerReference,
} from "./tlsn-runtime-config-release.mjs";
import {
  assertApprovedFirstTestplayV2Scope,
  loadFirstTestplayMigrationContext,
  migrationPreflightInputs,
} from "./first-testplay-migration-context.mjs";
import { checkNotaryOperationalPreflight } from "./notary-operational-preflight.mjs";
import { assertTestplayReleaseComposition, verifyConfiguredTestplayRelease, verifyTestplayReleaseComposition, withIdleTestplayRelease } from "./testplay-release-composition.mjs";

const repository = fileURLToPath(new URL("../../../", import.meta.url));
const verificationOrigin = "https://tlsn-verify.fusou.dev/";
const signerService = "fusou-tlsn-runtime-config-freshness-signer";
const releasePath = "/__private/admin/release";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("base64url");
const digestPattern = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/u;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const migrationScope = "fusou-first-testplay-runtime-config-migration-v1";
const json = async (path) => JSON.parse(await readFile(path, "utf8"));
const spki = (key) => createPublicKey(key).export({ type: "spki", format: "der" }).toString("base64url");
const iso = (time) => new Date(time).toISOString();

function decodePayload(envelopeBytes) {
  return JSON.parse(Buffer.from(JSON.parse(envelopeBytes).payload_base64url, "base64url"));
}

export async function verifyFirstTestplaySigningDelegations(configPath, nowMs = Date.now()) {
  const config = await json(configPath);
  const fromConfig = (field) => resolve(dirname(configPath), config[field]);
  const trustedSigner = await json(fromConfig("trustedSigner"));
  const manifest = await readFile(fromConfig("manifestDelegation"));
  try {
    verifyTlsnRuntimeConfigManifestDelegation({
      raw: manifest,
      trustedSigner,
      approvedConfigurationSha256: config.approvedConfigurationSha256,
      manifestUrl: authority.manifestUrl,
      nowMs,
      maxClockSkewSeconds: 0,
    });
  } catch (error) {
    throw new Error(`Manifest signing delegation: ${error.message}`, { cause: error });
  }
  for (const [field, purpose, audience] of [
    ["releaseDelegation", "release-commit-record-v1", `${runtimeConfigFreshnessWire.releaseAudiencePrefix}production`],
    ["freshnessDelegation", "freshness-response-v1", await runtimeConfigManifestAudienceSha256(authority.manifestUrl)],
  ]) {
    try {
      await verifyRuntimeConfigDelegation({
        raw: await readFile(fromConfig(field)), rootSigner: trustedSigner, expectedPurpose: purpose,
        expectedEnvironment: "production", expectedAudience: audience, signerNowMs: nowMs,
      });
    } catch (error) {
      throw new Error(`${purpose} signing delegation: ${error.message}`, { cause: error });
    }
  }
}

async function publicManifestBytes(url = authority.manifestUrl) {
  const response = await fetch(url, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10_000) });
  if (response.status !== 200) throw new Error(`Manifest read returned HTTP ${response.status}`);
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.byteLength;
    if (total > 65_536) throw new Error("Manifest exceeds the APP wire limit");
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

export async function verifyInstalledManifest({ current, raw, trustedSigner, approvedConfigurationSha256 }) {
  if (!/^[1-9][0-9]{0,19}$/u.test(current?.epoch ?? "") ||
      !digestPattern.test(current?.manifestSha256 ?? "") || sha256(raw) !== current.manifestSha256) {
    throw new Error("Published Manifest differs from the recorded installed Release");
  }
  // The exact predecessor is already installed. Use its signed issuance time
  // to revalidate historical material even when its play window has elapsed.
  const checked = await verifyRuntimeConfigManifestEpochPointer({
    raw, trustedSigner, manifestUrl: authority.manifestUrl,
    nowMs: Date.parse(decodePayload(raw).issued_at), maxEnvelopeBytes: 65_536,
  });
  if (checked.envelopeSchemaVersion !== 3 || checked.epoch !== current.epoch ||
      tlsnRuntimeConfigApprovedConfigurationSha256(checked.payload, authority.manifestUrl) !== approvedConfigurationSha256) {
    throw new Error("Installed Manifest is outside the dedicated testplay approval");
  }
  return checked;
}

export function assertInstalledResponse(operationId, httpStatus, result) {
  if (httpStatus !== 200 || result?.operation_id !== operationId || result.status !== "INSTALLED" ||
      result.release_status !== "AVAILABLE" || result.install_status !== "INSTALLED") {
    throw new Error(`Release ${operationId} is unconfirmed (HTTP ${httpStatus}); use --status`);
  }
}

function decodeBase64Url(value, label, maxBytes) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/u.test(value)) {
    throw new Error(`${label} must be canonical base64url`);
  }
  const bytes = Buffer.from(value, "base64url");
  if (bytes.toString("base64url") !== value || bytes.length > maxBytes) {
    throw new Error(`${label} must be canonical base64url`);
  }
  return bytes;
}

function exactKeys(value, expected, label) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).sort().join("\0") !== [...expected].sort().join("\0")) {
    throw new Error(`${label} has an invalid shape`);
  }
}

export function parseMigrationApproval(raw) {
  let record;
  try {
    record = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  } catch {
    throw new Error("Configuration migration approval is not valid UTF-8 JSON");
  }
  if (!Buffer.from(`${canonicalJson(record)}\n`).equals(Buffer.from(raw))) {
    throw new Error("Configuration migration approval must use canonical JSON bytes");
  }
  exactKeys(record, ["schema_version", "scope", "predecessor", "successor", "approval"], "Configuration migration approval");
  exactKeys(record.predecessor, ["epoch", "manifest_sha256", "approved_configuration_sha256"], "Migration predecessor");
  exactKeys(record.successor, ["epoch", "approved_configuration_sha256"], "Migration successor");
  exactKeys(record.approval, ["bytes_base64url", "signature_base64url"], "Migration signature");
  if (record.schema_version !== 1 || record.scope !== migrationScope ||
      !/^[1-9][0-9]{0,19}$/u.test(record.predecessor.epoch ?? "") ||
      !/^[1-9][0-9]{0,19}$/u.test(record.successor.epoch ?? "") ||
      !digestPattern.test(record.predecessor.manifest_sha256 ?? "") ||
      !digestPattern.test(record.predecessor.approved_configuration_sha256 ?? "") ||
      !digestPattern.test(record.successor.approved_configuration_sha256 ?? "")) {
    throw new Error("Configuration migration approval has invalid scope or identities");
  }
  const approvalBytes = decodeBase64Url(record.approval.bytes_base64url, "Migration approval bytes", 4096);
  const signatureBytes = decodeBase64Url(record.approval.signature_base64url, "Migration approval signature", 64);
  if (signatureBytes.length !== 64) throw new Error("Migration approval signature has an invalid length");
  return Object.freeze({
    predecessor: record.predecessor,
    successor: record.successor,
    successorManifestSigningApproval: Object.freeze({ approvalBytes, signatureBytes }),
  });
}

function classifyReleaseResponse(operationId, httpStatus, result) {
  if (result?.operation_id !== operationId) {
    throw new Error(`Release ${operationId} returned a mismatched operation receipt`);
  }
  if (httpStatus === 200 && result.status === "INSTALLED" &&
      result.release_status === "AVAILABLE" && result.install_status === "INSTALLED") return "INSTALLED";
  if (httpStatus === 202 &&
      ["AVAILABLE", "INSTALLING", "INTENT", "R2_WRITE_PENDING", "R2_STAGED", "LEDGER_COMMITTED",
        "R2_READBACK_PENDING", "PENDING", "ADMITTED"].includes(result.status)) return "PENDING";
  if (httpStatus === 404 && result.status === "NOT_FOUND") return "NOT_FOUND";
  if (httpStatus === 503 && result.status === "RESULT_UNKNOWN") return "RESULT_UNKNOWN";
  if (httpStatus === 409 && ["CONFLICT", "QUARANTINED"].includes(result.status)) {
    throw new Error(`Release ${operationId} is ${result.status}; preserve the pending operation and investigate`);
  }
  throw new Error(`Release ${operationId} is unconfirmed (HTTP ${httpStatus}); use --status`);
}

async function requestRelease(dependencies, transport, operationId, request) {
  const response = await dependencies.privateRelease({ ...transport, operationId, request });
  return {
    classification: classifyReleaseResponse(operationId, response.status, response.result),
    response,
  };
}

async function verifySavedOperation(
  savedRaw,
  pending,
  trustedSigner,
  nowMs,
  { historical = false, approvalAuthority = authority } = {},
) {
  const saved = assertSavedRequestIdentity(savedRaw, pending);
  const manifest = decodeBase64Url(saved.manifest_bytes_base64url, "Saved Manifest", 65_536);
  if (sha256(manifest) !== pending.manifestSha256) {
    throw new Error("Saved Manifest differs from its pending record");
  }
  const envelope = JSON.parse(manifest);
  const payload = JSON.parse(Buffer.from(envelope.payload_base64url, "base64url").toString("utf8"));
  const approvedConfigurationSha256 = tlsnRuntimeConfigApprovedConfigurationSha256(payload, authority.manifestUrl);
  if (!/^[1-9][0-9]{0,19}$/u.test(payload.epoch ?? "") ||
      payload.epoch !== pending.epoch ||
      approvedConfigurationSha256 !== pending.approvedConfigurationSha256 ||
      pending.previousEpoch === undefined ||
      BigInt(payload.epoch) !== BigInt(pending.previousEpoch) + 1n ||
      !digestPattern.test(pending.previousManifestSha256 ?? "") ||
      !digestPattern.test(pending.previousApprovedConfigurationSha256 ?? "")) {
    throw new Error("Saved Manifest epoch or configuration differs from its pending record");
  }
  const artifacts = new Map();
  for (const [index, item] of saved.publication_objects.entries()) {
    exactKeys(item, ["key", "body_base64url"], `Saved publication object ${index + 1}`);
    if (typeof item.key !== "string") throw new Error("Saved publication object key is invalid");
    const body = decodeBase64Url(item.body_base64url, "Saved publication object body", 1_048_576);
    if (artifacts.has(item.key)) throw new Error("Saved Release operation has duplicate publication objects");
    artifacts.set(item.key, body);
  }
  const inputNames = [
    ["worker_reference_raw", "worker-reference", payload.source.worker_reference_sha256],
    ["origin_inventory_raw", "origin-inventory", payload.production_authority_pins.origin_inventory_sha256],
    ["target_approval_raw", "target-approval", payload.production_authority_pins.target_approval_artifact_sha256],
    ["security_registry_set_raw", "security-registry-set", payload.production_authority_pins.security_registry_set_sha256],
    ["result_registry_envelope_raw", "result-registry-envelope", payload.result_registry_pins.result_registry_envelope_sha256],
  ];
  const independentInputs = {};
  for (const [name, artifact, digest] of inputNames) {
    const key = `tlsn/runtime-config/v2/artifacts/${artifact}/${digest}`;
    const raw = artifacts.get(key);
    if (!raw) throw new Error(`Saved Release operation is missing ${artifact}`);
    independentInputs[name] = raw;
  }
  const validationTime = historical ? Date.parse(payload.issued_at) : nowMs;
  if (!Number.isSafeInteger(validationTime)) {
    throw new Error("Saved Manifest has no usable historical verification time");
  }
  const policy = {
    now_ms: validationTime,
    manifest_url: authority.manifestUrl,
    last_accepted_epoch: pending.previousEpoch,
    last_accepted_manifest_sha256: pending.previousManifestSha256,
    last_accepted_manifest_authority_generation: pending.previousManifestAuthorityGeneration,
    last_accepted_manifest_authority_delegation_sha256: pending.previousManifestAuthorityDelegationSha256,
    max_lifetime_seconds: 3600,
    max_clock_skew_seconds: 30,
    max_reference_age_seconds: 600,
    max_envelope_bytes: 65_536,
  };
  const verification = verifyTlsnRuntimeConfigProductionEnvelope(manifest, {
    trustedSigner,
    policy,
    independentInputs,
  });
  if (pending.manifestAuthorityDelegationBase64url !== undefined &&
      pending.successorManifestSigningApproval !== undefined) {
    const manifestAuthorityDelegationRaw = decodeBase64Url(
      pending.manifestAuthorityDelegationBase64url,
      "Saved Manifest authority delegation",
      65_536,
    );
    const approval = {
      approvalBytes: decodeBase64Url(
        pending.successorManifestSigningApproval.bytes_base64url,
        "Saved successor Manifest approval bytes",
        4096,
      ),
      signatureBytes: decodeBase64Url(
        pending.successorManifestSigningApproval.signature_base64url,
        "Saved successor Manifest approval signature",
        64,
      ),
    };
    const migrationRaw = pending.migrationApprovalBase64url === undefined
      ? null
      : decodeBase64Url(pending.migrationApprovalBase64url, "Saved migration approval", 16_384);
    if (migrationRaw && pending.migrationApprovalSha256 !== sha256(migrationRaw)) {
      throw new Error("Saved migration approval differs from the pending operation");
    }
    if (migrationRaw) {
      const migration = parseMigrationApproval(migrationRaw);
      if (migration.predecessor.epoch !== pending.previousEpoch ||
          migration.predecessor.manifest_sha256 !== pending.previousManifestSha256 ||
          migration.predecessor.approved_configuration_sha256 !== pending.previousApprovedConfigurationSha256 ||
          migration.successor.epoch !== pending.epoch ||
          migration.successor.approved_configuration_sha256 !== pending.approvedConfigurationSha256 ||
          !migration.successorManifestSigningApproval.approvalBytes.equals(approval.approvalBytes) ||
          !migration.successorManifestSigningApproval.signatureBytes.equals(approval.signatureBytes)) {
        throw new Error("Saved migration approval does not bind the pending Release operation");
      }
    }
    const manifestDelegation = decodePayload(manifestAuthorityDelegationRaw);
    assertSuccessorManifestSigningApproval({
      prepared: { payload },
      trustedSigner,
      manifestAuthorityDelegationRaw,
      policy,
      previousApprovedConfigurationSha256: pending.previousApprovedConfigurationSha256,
      signerProvider: { public_key_spki: manifestDelegation.public_key_spki },
      successorManifestSigningApproval: approval,
    }, approvalAuthority);
  } else if (pending.migrationApprovalSha256 !== undefined) {
    throw new Error("Saved migration operation is missing its independently signed approval");
  }
  const expectedObjects = createTlsnRuntimeConfigPublicationObjects(manifest, {
    trustedSigner,
    policy,
    independentInputs,
  }).slice(0, 5);
  if (expectedObjects.some((expected, index) => {
    const actual = saved.publication_objects[index];
    return expected.key !== actual.key ||
      !Buffer.from(expected.body).equals(decodeBase64Url(actual.body_base64url, "Saved publication object body", 1_048_576));
  })) {
    throw new Error("Saved Release publication objects differ from the verified Manifest inputs");
  }
  return { manifest, verification, policy, independentInputs, saved };
}

function assertSavedRequestIdentity(savedRaw, pending) {
  let saved;
  try { saved = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(savedRaw)); }
  catch { throw new Error("Saved Release operation is not valid UTF-8 JSON"); }
  exactKeys(saved, ["operation_id", "manifest_bytes_base64url", "publication_objects"], "Saved Release operation");
  if (saved.operation_id !== pending.operationId || !Array.isArray(saved.publication_objects) ||
      saved.publication_objects.length !== 5 ||
      (pending.requestSha256 !== undefined && sha256(savedRaw) !== pending.requestSha256)) {
    throw new Error("Saved Release request differs from its pending operation");
  }
  return saved;
}

function wranglerToken(configPath) {
  const result = spawnSync(join(repository, "node_modules/.bin/wrangler"), ["auth", "token", "--config", configPath, "--json"], {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 20_000,
  });
  if (result.status !== 0) throw new Error("Wrangler authentication is required");
  let token;
  try { ({ token } = JSON.parse(result.stdout)); } catch { /* never print credentials or CLI output */ }
  if (typeof token !== "string" || token.length < 20) throw new Error("Wrangler did not return an authenticated token");
  return token;
}

async function privateRelease({ accountId, operationId, capabilityPath, request }) {
  if (!uuidPattern.test(operationId)) throw new Error("Invalid Release operation ID");
  const capability = (await readFile(capabilityPath, "utf8")).trim();
  if (!/^[A-Za-z0-9_-]{43}$/u.test(capability)) throw new Error("Invalid dedicated Release capability file");
  const work = await mkdtemp(join(tmpdir(), "fusou-testplay-refresh-"));
  let bridge;
  try {
    const script = join(work, "bridge.mjs");
    const config = join(work, "wrangler.json");
    const localToken = randomBytes(32).toString("base64url");
    const method = request === undefined ? "GET" : "POST";
    const target = `https://freshness-signer.internal${releasePath}${method === "GET" ? `/${operationId}` : ""}`;
    await writeFile(script, `let forwarded = false;
export default { fetch(request, env) {
  const url = new URL(request.url);
  if (forwarded || url.pathname !== "/" || url.search || request.method !== ${JSON.stringify(method)} ||
      request.headers.get("x-local-operator-token") !== ${JSON.stringify(localToken)}) return new Response(null, { status: 404 });
  forwarded = true;
  return env.SIGNER.fetch(${JSON.stringify(target)}, {
    method: request.method, body: request.body, redirect: "manual",
    headers: { "content-type": "application/json", "x-fusou-release-capability": request.headers.get("x-fusou-release-capability") },
  });
}};\n`, { mode: 0o600 });
    await writeFile(config, JSON.stringify({
      name: "fusou-testplay-refresh-local", main: "bridge.mjs", account_id: accountId,
      compatibility_date: "2026-09-07", workers_dev: false, preview_urls: false,
      services: [{ binding: "SIGNER", service: signerService, remote: true }],
    }), { mode: 0o600 });
    const { unstable_dev } = await import("wrangler");
    bridge = await unstable_dev(script, {
      config, ip: "127.0.0.1", port: 0, inspect: false, persist: false, envFiles: [], logLevel: "error",
      experimental: { showInteractiveDevSession: false, disableExperimentalWarning: true },
    });
    const response = await bridge.fetch("/", {
      method, body: request, redirect: "manual", signal: AbortSignal.timeout(25_000),
      headers: { "x-local-operator-token": localToken, "x-fusou-release-capability": capability },
    });
    let result;
    try { result = await response.json(); }
    catch { throw new Error(`Release ${operationId} returned an invalid response; use --status`); }
    return { status: response.status, result };
  } finally {
    try { if (bridge) await bridge.stop(); }
    finally { await rm(work, { recursive: true, force: true }); }
  }
}

async function atomicJson(path, value, createOnly = false) {
  const temp = `${path}.${randomUUID()}.tmp`;
  await writeFile(temp, JSON.stringify(value) + "\n", { mode: 0o600, flag: "wx", flush: true });
  try {
    if (createOnly) await link(temp, path);
    else await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

async function atomicBytes(path, bytes, createOnly = false) {
  const temp = `${path}.${randomUUID()}.tmp`;
  await writeFile(temp, bytes, { mode: 0o600, flag: "wx", flush: true });
  try {
    if (createOnly) await link(temp, path);
    else await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

async function ensurePrivateDirectory(path, label) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const info = await lstat(path).catch(() => null);
  if (!info?.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077) ||
      await realpath(path).catch(() => null) !== path) {
    throw new Error(`${label} must be a private owner-only directory`);
  }
}

function assertGitExcluded(path) {
  const repositoryRelative = relative(repository, path);
  if (repositoryRelative === ".." || repositoryRelative.startsWith(`..${sep}`)) return;
  const result = spawnSync("git", ["check-ignore", "-q", "--", path], {
    cwd: repository,
    stdio: "ignore",
    timeout: 5_000,
  });
  if (result.error || result.status !== 0) {
    throw new Error("Migration approval output must be in a Git-excluded directory");
  }
}

function migrationApprovalPath(stateDirectory, current, successorDigest) {
  return join(
    stateDirectory,
    "migration-approvals",
    `${current.epoch}-${current.manifestSha256}${successorDigest ? `-${successorDigest}` : ""}.json`,
  );
}

export async function migrationApprovalPathForConfig(configPath) {
  const config = await json(configPath);
  const stateDirectory = resolve(dirname(configPath), config.stateDirectory);
  const current = await json(join(stateDirectory, "current.json"));
  if (!/^[1-9][0-9]{0,19}$/u.test(current.epoch ?? "") ||
      !digestPattern.test(current.manifestSha256 ?? "") ||
      !digestPattern.test(config.approvedConfigurationSha256 ?? "")) {
    throw new Error("Current Release or successor configuration is not suitable for a migration approval");
  }
  const path = migrationApprovalPath(stateDirectory, current, config.approvedConfigurationSha256);
  try {
    await lstat(path);
    return path;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  // Route older approvals to their original file only for the same successor.
  // The signing and publish paths still enforce ownership and verify the signature.
  const legacyPath = migrationApprovalPath(stateDirectory, current);
  try {
    const info = await lstat(legacyPath);
    if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o077)) return path;
    const legacy = parseMigrationApproval(await readFile(legacyPath));
    return legacy.successor.approved_configuration_sha256 === config.approvedConfigurationSha256
      ? legacyPath
      : path;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return path;
  }
}

function preparedMigrationPath(stateDirectory, approvalSha256) {
  return join(stateDirectory, "prepared-migrations", `${approvalSha256}.json`);
}

async function savePreparedMigration(stateDirectory, approvalSha256, bundle, assertExcluded = assertGitExcluded) {
  const directory = join(stateDirectory, "prepared-migrations");
  await ensurePrivateDirectory(directory, "Prepared migration directory");
  const path = preparedMigrationPath(stateDirectory, approvalSha256);
  const bytes = Buffer.from(`${canonicalJson(bundle)}\n`);
  assertExcluded(path);
  try {
    await atomicBytes(path, bytes, true);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    const existing = await readFile(path);
    if (!existing.equals(bytes)) {
      throw new Error("A different prepared migration already uses this approval; preserve it and investigate");
    }
  }
  return path;
}

async function verifyFreshness(raw, trustedSigner) {
  const path = new URL(runtimeConfigFreshnessWire.requestPath, authority.manifestUrl);
  const challenge = await createRuntimeConfigFreshnessRequest({ manifestUrl: authority.manifestUrl, requestNonce: randomBytes(32) });
  const response = await fetch(path, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
    headers: { "content-type": "application/json" }, body: challenge.raw,
  });
  if (response.status !== 200) throw new Error(`Freshness verification returned HTTP ${response.status} after Release install`);
  const checked = await verifyRuntimeConfigFreshnessResponse({
    raw: new Uint8Array(await response.arrayBuffer()), bootstrapSigner: trustedSigner,
    manifestUrl: authority.manifestUrl, request: challenge.request, nowMs: Date.now(),
  });
  await verifyFreshnessManifestBinding(checked, raw);
  return checked.releaseCommit.digest;
}

async function loadProductionWorkerReferenceInputs({ cfg, fromConfig, cloudflare, transport, launchPath }) {
  const cloudflareConfig = fromConfig("cloudflareConfig");
  const operatorDeploymentRaw = await readFile(fromConfig("operatorDeployment"));
  const publicManifestRaw = await readFile(fromConfig("publicVerificationManifest"));
  const publicManifest = JSON.parse(publicManifestRaw);
  const environment = {
    ...cloudflare.vars,
    CLOUDFLARE_ACCOUNT_ID: transport.accountId,
    CLOUDFLARE_API_TOKEN: wranglerToken(cloudflareConfig),
    TLSN_OPERATOR_DEPLOYMENT_APPROVED_SHA256: cfg.operatorDeploymentSha256,
    TLSN_GITHUB_READ_TOKEN: process.env.TLSN_GITHUB_READ_TOKEN,
    TLSN_REPOSITORY: "tsukasa-u/FUSOU",
    TLSN_VERIFY_WORKER_URL: verificationOrigin,
  };
  return {
    environment, publicManifest, operatorDeploymentRaw, publicManifestRaw,
    candidateArtifactArchivePath: cfg.candidateArtifactArchive === undefined
      ? undefined
      : fromConfig("candidateArtifactArchive"),
    verifyReleaseComposition: cfg.releaseComposition && launchPath
      ? () => verifyTestplayReleaseComposition({ recordPath: fromConfig("releaseComposition"), launchPath })
      : undefined,
  };
}

// Read-only, exact active deployment check before creating trial Auth. This
// intentionally does not depend on the current Coordinator operation state.
export async function checkConfiguredTestplayDeployment(configPath, launchPath) {
  const proof = await verifyConfiguredTestplayRelease({ launchPath, runtimeConfigPath: configPath });
  const cfg = await json(configPath);
  const fromConfig = (field) => resolve(dirname(configPath), cfg[field]);
  const cloudflare = await json(fromConfig("cloudflareConfig"));
  const referenceInputs = await loadProductionWorkerReferenceInputs({
    cfg, fromConfig, cloudflare, transport: { accountId: cloudflare.account_id }, launchPath,
  });
  const { approvedRelease } = await observeApprovedAppWorker(referenceInputs);
  assertTestplayReleaseComposition(approvedRelease.context, proof);
}

async function buildProductionCandidate({
  cfg, fromConfig, cloudflare, transport, trustedSigner, current, predecessor,
  nextEpoch, now, mode, launchPath,
}) {
  const referenceInputs = await loadProductionWorkerReferenceInputs({
    cfg,
    fromConfig,
    cloudflare,
    transport,
    launchPath,
  });
  const { approvedRelease: approved, reference, crossRevisionProof } = await observeApprovedAppWorker(referenceInputs);
  const proof = mode !== "--check" && mode !== "--preview" &&
    ["operator-wrangler-v1", "operator-wrangler-v2"].includes(approved.context.deployment_method)
    ? await referenceInputs.verifyReleaseComposition?.()
    : undefined;
  assertRuntimeConfigReleaseScope(mode, approved.context, proof);
  const workerReferenceRaw = Buffer.from(`${JSON.stringify(reference, null, 2)}\n`);
  if (mode === "--preview") {
    return { prepared: prepareTlsnRuntimeConfigManifest({
      workerReferenceRaw, approvedRelease: approved, epoch: nextEpoch,
      issuedAt: iso(now), notBefore: iso(now), expiresAt: iso(now + 30 * 60_000),
    }) };
  }
  const manifestAuthorityDelegationRaw = await readFile(fromConfig("manifestDelegation"));
  const manifestDelegation = decodePayload(manifestAuthorityDelegationRaw);
  const leadTimes = await Promise.all([
    ["releaseDelegation", "release-commit-record-v1", `${runtimeConfigFreshnessWire.releaseAudiencePrefix}production`],
    ["freshnessDelegation", "freshness-response-v1", await runtimeConfigManifestAudienceSha256(authority.manifestUrl)],
  ].map(async ([file, expectedPurpose, expectedAudience]) => {
    const raw = await readFile(fromConfig(file));
    const verified = await verifyRuntimeConfigDelegation({
      raw, rootSigner: trustedSigner, expectedPurpose, expectedEnvironment: "production", expectedAudience, signerNowMs: now,
    });
    return verified.notAfterMs;
  }));
  const expiresAt = Math.min(now + 30 * 60_000, Date.parse(manifestDelegation.not_after), ...leadTimes);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now) throw new Error("The dedicated signing delegation has expired and must be renewed");
  const prepared = prepareTlsnRuntimeConfigManifest({
    workerReferenceRaw, approvedRelease: approved, epoch: nextEpoch,
    issuedAt: iso(now), notBefore: iso(now), expiresAt: iso(expiresAt),
  });
  const approvedConfigurationSha256 = tlsnRuntimeConfigApprovedConfigurationSha256(prepared.payload, authority.manifestUrl);
  if (mode !== "--preview" && approvedConfigurationSha256 !== cfg.approvedConfigurationSha256) {
    throw new Error("Candidate differs from the configured approved configuration");
  }
  const independentInputs = { worker_reference_raw: workerReferenceRaw };
  for (const [name, file] of [
    ["origin_inventory_raw", "origin-inventory.json"], ["target_approval_raw", "target-approval.json"],
    ["security_registry_set_raw", "security-registry-set.json"], ["result_registry_envelope_raw", "result-registry-envelope.json"],
  ]) independentInputs[name] = await readFile(join(fromConfig("artifactsDirectory"), file));
  const policy = {
    now_ms: now, manifest_url: authority.manifestUrl,
    last_accepted_epoch: current.epoch, last_accepted_manifest_sha256: current.manifestSha256,
    last_accepted_manifest_authority_generation: predecessor.manifestAuthorityGeneration,
    last_accepted_manifest_authority_delegation_sha256: predecessor.manifestAuthorityDelegationSha256,
    max_lifetime_seconds: 3600, max_clock_skew_seconds: 30, max_reference_age_seconds: 600, max_envelope_bytes: 65_536,
  };
  verifyTlsnRuntimeConfigManifestDelegation({
    raw: manifestAuthorityDelegationRaw, trustedSigner, payload: prepared.payload,
    manifestUrl: authority.manifestUrl, nowMs: now, maxClockSkewSeconds: 30,
  });
  return {
    prepared, manifestAuthorityDelegationRaw, manifestDelegation, policy, releaseContext: approved.context,
    independentInputs,
    // Re-observe Cloudflare before admission. The immutable CI proof is reused
    // only within this operation and remains checked against the operator record.
    workerReferenceRevalidation: { ...referenceInputs, crossRevisionProof },
    summary: {
      previousEpoch: current.epoch, nextEpoch,
      workerReferenceUntil: iso(Date.parse(reference.observed_at) + 600_000), manifestExpiresAt: iso(expiresAt),
      approvedConfigurationSha256,
    },
  };
}

export function assertRuntimeConfigReleaseScope(mode, releaseContext, proof) {
  if (mode !== "--check" && mode !== "--preview") {
    assertTestplayReleaseComposition(releaseContext, proof);
  }
}

async function createProductionSignerProvider(candidate, fromConfig) {
  const manifestKey = createPrivateKey(await readFile(fromConfig("manifestSignerKey")));
  if (spki(manifestKey) !== candidate.manifestDelegation.public_key_spki) {
    throw new Error("Local Manifest signing key differs from its registered public pin");
  }
  return {
    mode: "production",
    key_id: candidate.manifestDelegation.key_id,
    public_key_spki: spki(manifestKey),
    sign: (bytes) => sign(null, bytes, manifestKey),
  };
}

async function createProductionSuccessorApproval(candidate, predecessor, fromConfig) {
  const approvalKey = createPrivateKey(await readFile(fromConfig("manifestApprovalKey")));
  if (spki(approvalKey) !== authority.publicKeySpki) {
    throw new Error("Local approval key differs from its registered public pin");
  }
  const approvalBytes = manifestSigningApprovalBytes({
    authority,
    prepared: candidate.prepared,
    trustedSigner: candidate.trustedSigner,
    manifestAuthorityDelegationRaw: candidate.manifestAuthorityDelegationRaw,
    predecessor: {
      epoch: predecessor.epoch,
      digest: predecessor.manifestSha256,
      approvedConfigurationSha256: predecessor.approvedConfigurationSha256,
    },
  });
  return {
    approvalBytes,
    signatureBytes: sign(null, manifestSigningApprovalMessage(approvalBytes, true), approvalKey),
  };
}

async function prepareProductionReleaseUpdate(candidate, approval, signerProvider) {
  return prepareTlsnRuntimeConfigReleaseUpdate({
    ...candidate,
    successorManifestSigningApproval: approval,
    signerProvider,
  });
}

function assertMigrationMatches(record, { current, previousApprovedConfigurationSha256, nextEpoch, nextApprovedConfigurationSha256 }) {
  if (record.predecessor.epoch !== current.epoch ||
      record.predecessor.manifest_sha256 !== current.manifestSha256 ||
      record.predecessor.approved_configuration_sha256 !== previousApprovedConfigurationSha256 ||
      record.successor.epoch !== nextEpoch ||
      record.successor.approved_configuration_sha256 !== nextApprovedConfigurationSha256) {
    throw new Error("Migration approval does not bind the exact installed predecessor and next approved configuration");
  }
}

function assertCandidateNotaryScope(candidate, context) {
  const inputs = candidate.prepared.payload.compile_inputs;
  const notary = context.notaryPublicConfig;
  const securityRegistry = JSON.parse(Buffer.from(candidate.independentInputs.security_registry_set_raw).toString("utf8"));
  const fields = [
    ["FUSOU_TLSN_NOTARY_ENDPOINT", "endpoint"],
    ["FUSOU_TLSN_NOTARY_ID", "notary_id"],
    ["FUSOU_TLSN_NOTARY_VERIFYING_KEY", "notary_verifying_key"],
    ["FUSOU_TLSN_SESSION_AUTHORITY_KEY_ID", "session_authority_key_id"],
    ["FUSOU_TLSN_SESSION_AUTHORITY_PUBLIC_KEY", "session_authority_public_key_spki"],
  ];
  if (securityRegistry.notary_key_id !== notary.notary_key_id ||
      fields.some(([input, expected]) => inputs[input] !== notary[expected])) {
    throw new Error("Migration candidate does not match the prepared v2 Notary scope");
  }
}

async function createMigrationApprovalCore(configPath, {
  context,
  dependencies = {},
} = {}) {
  if (!context) throw new Error("Prepared v2 Notary migration context is required");
  dependencies = { ...productionDependencies, ...dependencies };
  assertApprovedFirstTestplayV2Scope(context);
  const config = await json(configPath);
  const fromConfig = (field) => resolve(dirname(configPath), config[field]);
  const stateDirectory = fromConfig("stateDirectory");
  await ensurePrivateDirectory(stateDirectory, "Runtime Config state directory");
  const currentPath = join(stateDirectory, "current.json");
  const pendingPath = join(stateDirectory, "pending.json");
  const pending = await json(pendingPath).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (pending) throw new Error("A Release operation is pending; resolve it before creating a migration approval");
  const current = await json(currentPath);
  if (!uuidPattern.test(current.operationId ?? "") ||
      !/^[1-9][0-9]{0,19}$/u.test(current.epoch ?? "") ||
      !digestPattern.test(current.manifestSha256 ?? "")) {
    throw new Error("Current Release is not a valid installed predecessor");
  }
  const now = dependencies.now();
  const trustedSigner = await json(fromConfig("trustedSigner"));
  const raw = await dependencies.publicManifestBytes(authority.manifestUrl);
  const previousApprovedConfigurationSha256 = tlsnRuntimeConfigApprovedConfigurationSha256(
    decodePayload(raw),
    authority.manifestUrl,
  );
  if (current.approvedConfigurationSha256 !== undefined &&
      current.approvedConfigurationSha256 !== previousApprovedConfigurationSha256) {
    throw new Error("Current Release configuration digest differs from its signed Manifest");
  }
  const predecessor = await verifyInstalledManifest({
    current,
    raw,
    trustedSigner,
    approvedConfigurationSha256: previousApprovedConfigurationSha256,
  });
  const transportConfig = await json(fromConfig("cloudflareConfig"));
  const transport = {
    accountId: transportConfig.account_id,
    capabilityPath: fromConfig("releaseCapability"),
  };
  if (!/^[a-f0-9]{32}$/u.test(transport.accountId ?? "")) {
    throw new Error("Invalid dedicated Cloudflare account");
  }
  const status = await requestRelease(dependencies, transport, current.operationId);
  if (status.classification !== "INSTALLED") {
    throw new Error("The recorded predecessor is not confirmed INSTALLED by its Coordinator");
  }
  const nextEpoch = (BigInt(current.epoch) + 1n).toString();
  const candidate = await (dependencies.buildCandidate ?? buildProductionCandidate)({
    cfg: config,
    fromConfig,
    cloudflare: transportConfig,
    transport,
    trustedSigner,
    current,
    predecessor: {
      ...predecessor,
      manifestSha256: current.manifestSha256,
      approvedConfigurationSha256: previousApprovedConfigurationSha256,
    },
    nextEpoch,
    now,
    mode: "--approve",
    launchPath: context.launchPath,
  });
  candidate.trustedSigner = trustedSigner;
  verifyTlsnRuntimeConfigManifestDelegation({
    raw: candidate.manifestAuthorityDelegationRaw,
    trustedSigner,
    payload: candidate.prepared.payload,
    manifestUrl: authority.manifestUrl,
    nowMs: now,
    maxClockSkewSeconds: 30,
  });
  if (candidate.prepared.payload.epoch !== nextEpoch) {
    throw new Error("Migration candidate epoch is not consecutive with the installed predecessor");
  }
  const nextApprovedConfigurationSha256 = tlsnRuntimeConfigApprovedConfigurationSha256(
    candidate.prepared.payload,
    authority.manifestUrl,
  );
  if (nextApprovedConfigurationSha256 === previousApprovedConfigurationSha256 ||
      config.approvedConfigurationSha256 !== nextApprovedConfigurationSha256) {
    throw new Error("Migration candidate does not match a distinct approved successor configuration");
  }
  assertCandidateNotaryScope(candidate, context);

  const approvalAuthority = dependencies.approvalAuthority ?? authority;
  let approvalKey = dependencies.migrationApprovalKey;
  if (!approvalKey) {
    const keyPath = fromConfig("manifestApprovalKey");
    const keyInfo = await lstat(keyPath).catch(() => null);
    if (!keyInfo?.isFile() || keyInfo.uid !== process.getuid() || (keyInfo.mode & 0o077)) {
      throw new Error("Dedicated migration approval key is missing or not owner-only");
    }
    approvalKey = createPrivateKey(await readFile(keyPath));
  }
  if (spki(approvalKey) !== approvalAuthority.publicKeySpki) {
    throw new Error("Dedicated migration approval key differs from the fixed approval authority");
  }
  const predecessorIdentity = {
    epoch: current.epoch,
    digest: current.manifestSha256,
    approvedConfigurationSha256: previousApprovedConfigurationSha256,
  };
  const approvalBytes = manifestSigningApprovalBytes({
    authority: approvalAuthority,
    prepared: candidate.prepared,
    trustedSigner,
    manifestAuthorityDelegationRaw: candidate.manifestAuthorityDelegationRaw,
    predecessor: predecessorIdentity,
  });
  const signatureBytes = sign(null, manifestSigningApprovalMessage(approvalBytes, true), approvalKey);
  if (!verify(
    null,
    manifestSigningApprovalMessage(approvalBytes, true),
    createPublicKey({ key: Buffer.from(approvalAuthority.publicKeySpki, "base64url"), format: "der", type: "spki" }),
    signatureBytes,
  )) {
    throw new Error("Generated migration approval does not verify against the fixed authority");
  }
  const record = {
    schema_version: 1,
    scope: migrationScope,
    predecessor: {
      epoch: current.epoch,
      manifest_sha256: current.manifestSha256,
      approved_configuration_sha256: previousApprovedConfigurationSha256,
    },
    successor: {
      epoch: nextEpoch,
      approved_configuration_sha256: nextApprovedConfigurationSha256,
    },
    approval: {
      bytes_base64url: approvalBytes.toString("base64url"),
      signature_base64url: signatureBytes.toString("base64url"),
    },
  };
  const approvalRaw = Buffer.from(`${canonicalJson(record)}\n`);
  const parsed = parseMigrationApproval(approvalRaw);
  assertMigrationMatches(parsed, {
    current,
    previousApprovedConfigurationSha256,
    nextEpoch,
    nextApprovedConfigurationSha256,
  });
  assertSuccessorManifestSigningApproval({
    prepared: candidate.prepared,
    trustedSigner,
    manifestAuthorityDelegationRaw: candidate.manifestAuthorityDelegationRaw,
    policy: {
      ...candidate.policy,
      last_accepted_epoch: current.epoch,
      last_accepted_manifest_sha256: current.manifestSha256,
    },
    previousApprovedConfigurationSha256,
    signerProvider: candidate.signerProvider,
    successorManifestSigningApproval: parsed.successorManifestSigningApproval,
  }, approvalAuthority);

  const outputPath = migrationApprovalPath(stateDirectory, current, nextApprovedConfigurationSha256);
  (dependencies.assertGitExcluded ?? assertGitExcluded)(outputPath);
  await ensurePrivateDirectory(dirname(outputPath), "Migration approval output directory");
  try {
    await writeFile(outputPath, approvalRaw, { mode: 0o600, flag: "wx", flush: true });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    const existing = await readFile(outputPath);
    if (!existing.equals(approvalRaw)) {
      throw new Error("A different migration approval already exists for this predecessor; preserve it and investigate");
    }
  }
  const outputInfo = await lstat(outputPath);
  if (!outputInfo.isFile() || outputInfo.uid !== process.getuid() || (outputInfo.mode & 0o077)) {
    throw new Error("Migration approval was not stored as an owner-only file");
  }
  const readback = await readFile(outputPath);
  if (!readback.equals(approvalRaw)) throw new Error("Migration approval readback differs from the signed bytes");
  return {
    state: "MIGRATION_APPROVAL_CREATED",
    approvalSha256: sha256(readback),
    approvalPath: outputPath,
    predecessorEpoch: current.epoch,
    predecessorManifestSha256: current.manifestSha256,
    previousApprovedConfigurationSha256,
    successorEpoch: nextEpoch,
    approvedConfigurationSha256: nextApprovedConfigurationSha256,
  };
}

function ensureCurrentMatchesPending(current, pending) {
  const isPredecessor = current.epoch === pending.previousEpoch &&
    current.manifestSha256 === pending.previousManifestSha256 &&
    (current.approvedConfigurationSha256 === undefined ||
      current.approvedConfigurationSha256 === pending.previousApprovedConfigurationSha256);
  const isSuccessor = current.epoch === pending.epoch &&
    current.manifestSha256 === pending.manifestSha256 &&
    current.approvedConfigurationSha256 === pending.approvedConfigurationSha256;
  if (!isPredecessor && !isSuccessor) {
    throw new Error("Current Release changed outside the saved pending operation");
  }
}

async function inspectPendingOperation({
  mode, outstanding, dir, currentPath, pendingPath, trustedSigner, transport,
  dependencies, now, verifyCandidate, verifyWorkerReference,
}) {
  if (!uuidPattern.test(outstanding.operationId)) throw new Error("Invalid pending operation ID");
  const savedRaw = await readFile(join(dir, `${outstanding.operationId}.json`));
  assertSavedRequestIdentity(savedRaw, outstanding);
  const current = await json(currentPath);
  ensureCurrentMatchesPending(current, outstanding);
  let response = await requestRelease(dependencies, transport, outstanding.operationId);
  if (mode === "--resume" && response.classification === "NOT_FOUND") {
    if (outstanding.migrationApprovalSha256 !== undefined &&
        (!verifyCandidate || !verifyWorkerReference)) {
      throw new Error(`Release ${outstanding.operationId} is NOT_FOUND but migration preflight inputs are unavailable; no request was sent and the pending operation is preserved`);
    }
    let savedInfo;
    try {
      savedInfo = await verifySavedOperation(savedRaw, outstanding, trustedSigner, now, {
        approvalAuthority: dependencies.approvalAuthority ?? authority,
      });
      const reference = JSON.parse(Buffer.from(savedInfo.independentInputs.worker_reference_raw));
      if (reference.release_context?.deployment_method === "operator-wrangler-v2" &&
          (!verifyCandidate || !verifyWorkerReference)) {
        throw new Error("Cross-revision resume requires Notary preflight and release composition revalidation");
      }
      await verifyWorkerReference?.(savedInfo.independentInputs);
      await verifyCandidate?.({
        envelopeRaw: savedInfo.manifest,
        trustedSigner,
        policy: savedInfo.policy,
        independentInputs: savedInfo.independentInputs,
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : "candidate validation failed";
      throw new Error(`Release ${outstanding.operationId} is NOT_FOUND but the saved candidate is no longer eligible; no request was sent and the pending operation is preserved. Resolve the operation state before preparing a replacement. Cause: ${detail}`, { cause: error });
    }
    await requestRelease(dependencies, transport, outstanding.operationId, savedRaw);
    response = await requestRelease(dependencies, transport, outstanding.operationId);
  }
  if (response.classification !== "INSTALLED") {
    return { ...outstanding, state: response.classification };
  }
  const savedInfo = await verifySavedOperation(savedRaw, outstanding, trustedSigner, now, {
    historical: true,
    approvalAuthority: dependencies.approvalAuthority ?? authority,
  });
  const raw = await dependencies.publicManifestBytes(authority.manifestUrl);
  const checked = await verifyInstalledManifest({
    current: outstanding,
    raw,
    trustedSigner,
    approvedConfigurationSha256: outstanding.approvedConfigurationSha256,
  });
  if (sha256(raw) !== outstanding.manifestSha256 ||
      !Buffer.from(raw).equals(savedInfo.manifest) ||
      checked.payload.source.worker_reference_sha256 !== savedInfo.verification.payload.source.worker_reference_sha256) {
    throw new Error("Installed Manifest readback differs from the saved Release operation");
  }
  if (mode === "--status") {
    return { ...outstanding, state: "INSTALLED_READBACK_VERIFIED", observedAt: checked.payload.source.observed_at };
  }
  const installed = {
    epoch: outstanding.epoch,
    manifestSha256: outstanding.manifestSha256,
    operationId: outstanding.operationId,
    approvedConfigurationSha256: outstanding.approvedConfigurationSha256,
  };
  await atomicJson(currentPath, installed);
  await unlink(pendingPath);
  return { ...installed, state: "INSTALLED_NO_FRESHNESS_VERIFIED", observedAt: checked.payload.source.observed_at };
}

async function applyPreparedMigration({
  config,
  configPath,
  stateDirectory,
  current,
  predecessor,
  trustedSigner,
  transport,
  migrationRaw,
  migration,
  now,
  dependencies,
  verifyCandidate,
  verifyWorkerReference,
}) {
  if (!verifyCandidate || !verifyWorkerReference) {
    throw new Error("Migration apply requires Notary preflight and fresh Worker-reference verification");
  }
  const approvalSha256 = sha256(migrationRaw);
  const preparedPath = preparedMigrationPath(stateDirectory, approvalSha256);
  const preparedInfo = await lstat(preparedPath).catch(() => null);
  if (!preparedInfo?.isFile() || preparedInfo.uid !== process.getuid() || (preparedInfo.mode & 0o077)) {
    throw new Error("No private prepared migration bundle exists; run --prepare and preserve the approval");
  }
  const preparedRaw = await readFile(preparedPath);
  let bundle;
  try { bundle = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(preparedRaw)); }
  catch { throw new Error("Prepared migration bundle is not valid UTF-8 JSON"); }
  if (!Buffer.from(`${canonicalJson(bundle)}\n`).equals(preparedRaw)) {
    throw new Error("Prepared migration bundle is not canonical JSON");
  }
  exactKeys(bundle, [
    "schema_version", "scope", "migration_approval_sha256", "predecessor", "successor",
    "manifest_authority_delegation_base64url", "successor_manifest_signing_approval",
    "manifest_bytes_base64url", "publication_objects",
  ], "Prepared migration bundle");
  if (bundle.schema_version !== 1 || bundle.scope !== "fusou-first-testplay-prepared-runtime-config-migration-v1" ||
      bundle.migration_approval_sha256 !== approvalSha256 ||
      bundle.predecessor.epoch !== current.epoch ||
      bundle.predecessor.manifest_sha256 !== current.manifestSha256 ||
      bundle.predecessor.approved_configuration_sha256 !== predecessor.approvedConfigurationSha256 ||
      bundle.successor.epoch !== (BigInt(current.epoch) + 1n).toString() ||
      bundle.successor.approved_configuration_sha256 !== config.approvedConfigurationSha256 ||
      migration.predecessor.epoch !== bundle.predecessor.epoch ||
      migration.predecessor.manifest_sha256 !== bundle.predecessor.manifest_sha256 ||
      migration.predecessor.approved_configuration_sha256 !== bundle.predecessor.approved_configuration_sha256 ||
      migration.successor.epoch !== bundle.successor.epoch ||
      migration.successor.approved_configuration_sha256 !== bundle.successor.approved_configuration_sha256) {
    throw new Error("Prepared migration bundle no longer matches the installed predecessor and signed approval");
  }
  if (!Array.isArray(bundle.publication_objects) || bundle.publication_objects.length !== 5) {
    throw new Error("Prepared migration bundle does not contain the five publication artifacts");
  }
  const operationId = randomUUID();
  const request = {
    operation_id: operationId,
    manifest_bytes_base64url: bundle.manifest_bytes_base64url,
    publication_objects: bundle.publication_objects,
  };
  const requestRaw = Buffer.from(JSON.stringify(request));
  const pending = {
    epoch: bundle.successor.epoch,
    manifestSha256: sha256(decodeBase64Url(bundle.manifest_bytes_base64url, "Prepared Manifest", 65_536)),
    operationId,
    requestSha256: sha256(requestRaw),
    approvedConfigurationSha256: bundle.successor.approved_configuration_sha256,
    previousEpoch: current.epoch,
    previousManifestSha256: current.manifestSha256,
    previousApprovedConfigurationSha256: predecessor.approvedConfigurationSha256,
    previousManifestAuthorityGeneration: predecessor.manifestAuthorityGeneration,
    previousManifestAuthorityDelegationSha256: predecessor.manifestAuthorityDelegationSha256,
    migrationApprovalSha256: approvalSha256,
    migrationApprovalBase64url: Buffer.from(migrationRaw).toString("base64url"),
    manifestAuthorityDelegationBase64url: bundle.manifest_authority_delegation_base64url,
    successorManifestSigningApproval: bundle.successor_manifest_signing_approval,
  };
  let savedInfo;
  try {
    savedInfo = await verifySavedOperation(
      requestRaw,
      pending,
      trustedSigner,
      now,
      { approvalAuthority: dependencies.approvalAuthority ?? authority },
    );
    await verifyWorkerReference(savedInfo.independentInputs);
    await verifyCandidate({
      envelopeRaw: savedInfo.manifest,
      trustedSigner,
      policy: savedInfo.policy,
      independentInputs: savedInfo.independentInputs,
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : "candidate validation failed";
    throw new Error(`Prepared migration is no longer eligible; no Coordinator request was sent. Preserve the bundle, refresh approved references, then run --prepare again. Cause: ${detail}`, { cause: error });
  }
  const latestCurrent = await json(join(stateDirectory, "current.json"));
  ensureCurrentMatchesPending(latestCurrent, pending);
  if (latestCurrent.epoch !== current.epoch || latestCurrent.manifestSha256 !== current.manifestSha256) {
    throw new Error("Installed predecessor changed while the prepared migration was being revalidated");
  }
  await atomicBytes(join(stateDirectory, `${operationId}.json`), requestRaw, true);
  await atomicJson(join(stateDirectory, "pending.json"), pending, true);
  await requestRelease(dependencies, transport, operationId, requestRaw);
  const outcome = await inspectPendingOperation({
    mode: "--resume",
    outstanding: pending,
    dir: stateDirectory,
    currentPath: join(stateDirectory, "current.json"),
    pendingPath: join(stateDirectory, "pending.json"),
    trustedSigner,
    transport,
    dependencies,
    now: dependencies.now(),
    verifyCandidate,
    verifyWorkerReference,
  });
  const envelope = JSON.parse(savedInfo.manifest);
  const payload = JSON.parse(Buffer.from(envelope.payload_base64url, "base64url").toString("utf8"));
  const summary = {
    previousEpoch: current.epoch,
    nextEpoch: pending.epoch,
    manifestSha256: pending.manifestSha256,
    workerReferenceUntil: iso(Date.parse(payload.source.observed_at) + 600_000),
    manifestExpiresAt: payload.expires_at,
    previousApprovedConfigurationSha256: predecessor.approvedConfigurationSha256,
    approvedConfigurationSha256: pending.approvedConfigurationSha256,
  };
  if (outcome.state !== "INSTALLED_NO_FRESHNESS_VERIFIED") return { ...summary, ...outcome };
  const published = await dependencies.publicManifestBytes(authority.manifestUrl);
  const releaseRecordSha256 = await dependencies.verifyFreshness(published, trustedSigner);
  return { ...summary, ...outcome, releaseRecordSha256, state: "INSTALLED_AND_FRESHNESS_VERIFIED" };
}

async function refreshRuntimeConfigCore(configPath, mode, {
  migrationApprovalPath,
  verifyCandidate,
  verifyWorkerReference,
  launchPath,
}, dependencies) {
  process.env.WRANGLER_SEND_METRICS = "false";
  process.env.CLOUDFLARE_CF_FETCH_ENABLED = "false";
  process.env.CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV = "false";
  const cfg = await json(configPath);
  const fromConfig = (field) => resolve(dirname(configPath), cfg[field]);
  const dir = fromConfig("stateDirectory");
  if (migrationApprovalPath) await ensurePrivateDirectory(dir, "Runtime Config state directory");
  const currentPath = join(dir, "current.json");
  const pendingPath = join(dir, "pending.json");
  const readPending = () => json(pendingPath).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  const cloudflare = await json(fromConfig("cloudflareConfig"));
  const trustedSigner = await json(fromConfig("trustedSigner"));
  if (mode !== "--preview" && !digestPattern.test(cfg.approvedConfigurationSha256 ?? "")) {
    throw new Error("Invalid configured approved-configuration digest");
  }
  const transport = { accountId: cloudflare.account_id, capabilityPath: fromConfig("releaseCapability") };
  if (!/^[a-f0-9]{32}$/u.test(transport.accountId ?? "")) throw new Error("Invalid dedicated Cloudflare account");
  const outstanding = await readPending();
  const now = dependencies.now();
  if (outstanding !== null) {
    if (mode !== "--status" && mode !== "--resume") {
      throw new Error(`Release ${outstanding.operationId} is pending. Use --status or --resume before another refresh.`);
    }
    return inspectPendingOperation({
      mode, outstanding, dir, currentPath, pendingPath, trustedSigner, transport, dependencies, now,
      verifyCandidate, verifyWorkerReference,
    });
  }
  if (migrationApprovalPath && !["--prepare", "--apply"].includes(mode)) {
    throw new Error("Migration approval is only valid with --prepare or --apply");
  }
  if (mode === "--resume") throw new Error("No pending Release to resume");
  const current = await json(currentPath);
  if (!uuidPattern.test(current.operationId ?? "")) throw new Error("Current Release has an invalid operation ID");
  const installedRaw = await dependencies.publicManifestBytes(authority.manifestUrl);
  const installedPayload = decodePayload(installedRaw);
  const previousApprovedConfigurationSha256 = tlsnRuntimeConfigApprovedConfigurationSha256(installedPayload, authority.manifestUrl);
  if (current.approvedConfigurationSha256 !== undefined &&
      current.approvedConfigurationSha256 !== previousApprovedConfigurationSha256) {
    throw new Error("Current Release configuration digest differs from its signed Manifest");
  }
  const predecessor = await verifyInstalledManifest({
    current,
    raw: installedRaw,
    trustedSigner,
    approvedConfigurationSha256: previousApprovedConfigurationSha256,
  });
  const predecessorRecord = {
    ...current,
    approvedConfigurationSha256: previousApprovedConfigurationSha256,
  };
  const predecessorObservation = Date.parse(predecessor.payload.source.observed_at);
  const currentStatus = await requestRelease(dependencies, transport, current.operationId);
  if (currentStatus.classification !== "INSTALLED") {
    return { ...current, state: currentStatus.classification };
  }
  if (mode === "--status") {
    return {
      ...predecessorRecord,
      state: "INSTALLED_READBACK_VERIFIED",
      workerReferenceUntil: iso(predecessorObservation + 600_000),
    };
  }

  const isMigration = migrationApprovalPath !== undefined;
  if (isMigration && ["--prepare", "--apply"].includes(mode) && !verifyCandidate) {
    throw new Error("Runtime Config migration requires Notary operational preflight");
  }
  if (!isMigration && mode !== "--preview" && cfg.approvedConfigurationSha256 !== previousApprovedConfigurationSha256) {
    throw new Error("Refresh would change the approved configuration; a signed migration approval is required");
  }
  const nextEpoch = (BigInt(current.epoch) + 1n).toString();
  const migrationPath = isMigration ? resolve(dirname(configPath), migrationApprovalPath) : null;
  let migrationRaw = null;
  let migration = null;
  if (isMigration) {
    const approvalInfo = await lstat(migrationPath).catch(() => null);
    if (!approvalInfo?.isFile() || approvalInfo.uid !== process.getuid() || (approvalInfo.mode & 0o077)) {
      throw new Error("Migration approval must be an owner-only file");
    }
    migrationRaw = await readFile(migrationPath);
    migration = parseMigrationApproval(migrationRaw);
    assertMigrationMatches(migration, {
      current,
      previousApprovedConfigurationSha256,
      nextEpoch,
      nextApprovedConfigurationSha256: migration.successor.approved_configuration_sha256,
    });
    if (migration.successor.approved_configuration_sha256 !== cfg.approvedConfigurationSha256) {
      throw new Error("Migration approval successor differs from the configured approved configuration");
    }
    if (mode === "--apply") {
      return applyPreparedMigration({
        config: cfg,
        stateDirectory: dir,
        current,
        predecessor: {
          ...predecessor,
          manifestSha256: current.manifestSha256,
          approvedConfigurationSha256: previousApprovedConfigurationSha256,
        },
        trustedSigner,
        transport,
        migrationRaw,
        migration,
        now,
        dependencies,
        verifyCandidate,
        verifyWorkerReference,
      });
    }
  }
  const buildCandidate = dependencies.buildCandidate ?? buildProductionCandidate;
  const candidate = await buildCandidate({
    cfg,
    fromConfig,
    cloudflare,
    transport,
    trustedSigner,
    current,
    predecessor: {
      ...predecessor,
      manifestSha256: current.manifestSha256,
      approvedConfigurationSha256: previousApprovedConfigurationSha256,
    },
    nextEpoch,
    now,
    mode,
    launchPath,
  });
  if (candidate.prepared.payload.epoch !== nextEpoch) {
    throw new Error("Candidate epoch is not the next installed epoch");
  }
  const nextApprovedConfigurationSha256 = tlsnRuntimeConfigApprovedConfigurationSha256(candidate.prepared.payload, authority.manifestUrl);
  if (mode === "--preview") {
    return {
      state: "CANDIDATE_PREVIEW_NO_PUBLICATION",
      previousEpoch: current.epoch,
      previousManifestSha256: current.manifestSha256,
      previousApprovedConfigurationSha256,
      nextEpoch,
      source: candidate.prepared.payload.source,
      approvedConfigurationSha256: nextApprovedConfigurationSha256,
    };
  }
  candidate.trustedSigner = trustedSigner;
  verifyTlsnRuntimeConfigManifestDelegation({
    raw: candidate.manifestAuthorityDelegationRaw,
    trustedSigner,
    payload: candidate.prepared.payload,
    manifestUrl: authority.manifestUrl,
    nowMs: now,
    maxClockSkewSeconds: 30,
  });
  if (mode !== "--check" && ["operator-wrangler-v1", "operator-wrangler-v2"].includes(candidate.releaseContext?.deployment_method) && !verifyCandidate) {
    throw new Error("Operator Manifest signing requires Notary operational preflight");
  }
  if (nextApprovedConfigurationSha256 !== cfg.approvedConfigurationSha256) {
    throw new Error("Candidate differs from the configured approved configuration");
  }
  if (isMigration === (nextApprovedConfigurationSha256 === previousApprovedConfigurationSha256)) {
    throw new Error(isMigration
      ? "Configuration migration does not change the approved configuration"
      : "Refresh would change the approved configuration; a signed migration approval is required");
  }
  const summary = {
    previousEpoch: current.epoch,
    nextEpoch,
    workerReferenceUntil: candidate.summary?.workerReferenceUntil,
    manifestExpiresAt: candidate.summary?.manifestExpiresAt,
    previousApprovedConfigurationSha256,
    approvedConfigurationSha256: nextApprovedConfigurationSha256,
  };
  if (mode === "--check") return { ...summary, state: "CHECKED_NO_PUBLICATION" };

  if (migration) {
    assertMigrationMatches(migration, {
      current,
      previousApprovedConfigurationSha256,
      nextEpoch,
      nextApprovedConfigurationSha256,
    });
  }
  const signerProvider = candidate.signerProvider ??
    await (dependencies.createSignerProvider ?? createProductionSignerProvider)(candidate, fromConfig);
  const approval = migration
    ? migration.successorManifestSigningApproval
    : await (dependencies.createSuccessorApproval ?? createProductionSuccessorApproval)(
      candidate,
      { ...predecessorRecord, manifestSha256: current.manifestSha256 },
      fromConfig,
    );
  const candidatePolicy = { ...candidate.policy };
  delete candidatePolicy.last_accepted_approved_configuration_sha256;
  const policy = {
    ...candidatePolicy,
    now_ms: now,
    manifest_url: authority.manifestUrl,
    last_accepted_epoch: current.epoch,
    last_accepted_manifest_sha256: current.manifestSha256,
    max_lifetime_seconds: 3600,
    max_clock_skew_seconds: 30,
    max_reference_age_seconds: 600,
    max_envelope_bytes: 65_536,
  };
  assertSuccessorManifestSigningApproval({
    prepared: candidate.prepared,
    trustedSigner,
    manifestAuthorityDelegationRaw: candidate.manifestAuthorityDelegationRaw,
    policy: {
      ...policy,
    },
    previousApprovedConfigurationSha256,
    signerProvider,
    successorManifestSigningApproval: approval,
  }, dependencies.approvalAuthority ?? authority);
  const update = await (dependencies.prepareReleaseUpdate ?? prepareProductionReleaseUpdate)(
    {
      ...candidate,
      policy,
      trustedSigner,
      previousApprovedConfigurationSha256,
    },
    approval,
    signerProvider,
  );
  const candidateVerification = verifyTlsnRuntimeConfigProductionEnvelope(update.manifest_bytes, {
    trustedSigner,
    policy,
    independentInputs: candidate.independentInputs,
  });
  if (candidateVerification.payload.epoch !== nextEpoch ||
      tlsnRuntimeConfigApprovedConfigurationSha256(candidateVerification.payload, authority.manifestUrl) !== nextApprovedConfigurationSha256) {
    throw new Error("Prepared Release bytes differ from the approved migration candidate");
  }
  const expectedObjects = createTlsnRuntimeConfigPublicationObjects(update.manifest_bytes, {
    trustedSigner,
    policy,
    independentInputs: candidate.independentInputs,
  }).slice(0, 5);
  if (!Array.isArray(update.publication_objects) || update.publication_objects.length !== expectedObjects.length ||
      expectedObjects.some((expected, index) => {
        const actual = update.publication_objects[index];
        return expected.key !== actual?.key || !Buffer.from(expected.body).equals(Buffer.from(actual.body ?? []));
      })) {
    throw new Error("Prepared Release publication objects differ from the verified Manifest inputs");
  }
  await verifyCandidate?.({
    envelopeRaw: update.manifest_bytes,
    trustedSigner,
    policy,
    independentInputs: candidate.independentInputs,
  });
  const manifestSha256 = sha256(update.manifest_bytes);
  if (mode === "--prepare") {
    let preparedBundleSha256;
    if (migration) {
      const bundle = {
        schema_version: 1,
        scope: "fusou-first-testplay-prepared-runtime-config-migration-v1",
        migration_approval_sha256: sha256(migrationRaw),
        predecessor: {
          epoch: current.epoch,
          manifest_sha256: current.manifestSha256,
          approved_configuration_sha256: previousApprovedConfigurationSha256,
        },
        successor: {
          epoch: nextEpoch,
          approved_configuration_sha256: nextApprovedConfigurationSha256,
        },
        manifest_authority_delegation_base64url: Buffer.from(candidate.manifestAuthorityDelegationRaw).toString("base64url"),
        successor_manifest_signing_approval: {
          bytes_base64url: Buffer.from(approval.approvalBytes).toString("base64url"),
          signature_base64url: Buffer.from(approval.signatureBytes).toString("base64url"),
        },
        manifest_bytes_base64url: Buffer.from(update.manifest_bytes).toString("base64url"),
        publication_objects: update.publication_objects.map(({ key, body }) => ({
          key,
          body_base64url: Buffer.from(body).toString("base64url"),
        })),
      };
      const path = await savePreparedMigration(
        dir,
        sha256(migrationRaw),
        bundle,
        dependencies.assertGitExcluded ?? assertGitExcluded,
      );
      preparedBundleSha256 = sha256(await readFile(path));
    }
    return {
      ...summary,
      manifestSha256,
      migrationApprovalSha256: migrationRaw === null ? undefined : sha256(migrationRaw),
      preparedBundleSha256,
      state: "SIGNED_NO_PUBLICATION",
    };
  }

  const operationId = randomUUID();
  const pending = {
    epoch: nextEpoch,
    manifestSha256,
    operationId,
    approvedConfigurationSha256: nextApprovedConfigurationSha256,
    previousEpoch: current.epoch,
    previousManifestSha256: current.manifestSha256,
    previousApprovedConfigurationSha256,
    previousManifestAuthorityGeneration: predecessor.manifestAuthorityGeneration,
    previousManifestAuthorityDelegationSha256: predecessor.manifestAuthorityDelegationSha256,
  };
  const request = {
    operation_id: operationId,
    manifest_bytes_base64url: Buffer.from(update.manifest_bytes).toString("base64url"),
    publication_objects: update.publication_objects.map(({ key, body }) => ({
      key,
      body_base64url: Buffer.from(body).toString("base64url"),
    })),
  };
  const requestRaw = Buffer.from(JSON.stringify(request));
  pending.requestSha256 = sha256(requestRaw);
  pending.manifestAuthorityDelegationBase64url =
    Buffer.from(candidate.manifestAuthorityDelegationRaw).toString("base64url");
  pending.successorManifestSigningApproval = {
    bytes_base64url: Buffer.from(approval.approvalBytes).toString("base64url"),
    signature_base64url: Buffer.from(approval.signatureBytes).toString("base64url"),
  };
  if (migrationRaw !== null) {
    pending.migrationApprovalSha256 = sha256(migrationRaw);
    pending.migrationApprovalBase64url = Buffer.from(migrationRaw).toString("base64url");
  }
  await atomicBytes(join(dir, `${operationId}.json`), requestRaw, true);
  await atomicJson(pendingPath, pending, true);
  const latestCurrent = await json(currentPath);
  if (latestCurrent.manifestSha256 !== current.manifestSha256) {
    throw new Error("A concurrent refresh changed the current Release; pending operation is preserved");
  }
  await requestRelease(dependencies, transport, operationId, requestRaw);
  const outcome = await inspectPendingOperation({
    mode: "--resume",
    outstanding: pending,
    dir,
    currentPath,
    pendingPath,
    trustedSigner,
    transport,
    dependencies,
    now: dependencies.now(),
    verifyCandidate,
    verifyWorkerReference,
  });
  if (outcome.state !== "INSTALLED_NO_FRESHNESS_VERIFIED") return { ...summary, ...outcome };
  const published = await dependencies.publicManifestBytes(authority.manifestUrl);
  const releaseRecordSha256 = await dependencies.verifyFreshness(published, trustedSigner);
  return { ...summary, ...outcome, releaseRecordSha256, state: "INSTALLED_AND_FRESHNESS_VERIFIED" };
}

const productionDependencies = {
  now: () => Date.now(),
  publicManifestBytes,
  privateRelease,
  verifyFreshness,
};

function createNotaryPreflightVerifier(context) {
  return async ({ envelopeRaw, trustedSigner, policy, independentInputs }) => {
    assertApprovedFirstTestplayV2Scope(context);
    return checkNotaryOperationalPreflight({
      envelopeRaw,
      trustedSigner,
      policy,
      independentInputs,
      ...migrationPreflightInputs(context),
    });
  };
}

async function createWorkerReferenceVerifier(configPath, cloudflare, transport, launchPath) {
  const config = await json(configPath);
  const fromConfig = (field) => resolve(dirname(configPath), config[field]);
  return async (independentInputs) => {
    const workerInputs = await loadProductionWorkerReferenceInputs({
      cfg: config,
      fromConfig,
      cloudflare,
      transport,
      launchPath,
    });
    await verifyFreshApprovedWorkerReference(workerInputs, independentInputs);
  };
}

export async function refreshRuntimeConfig(configPath, mode, options = {}) {
  const requiresSelection = ["--prepare", "--apply", "--resume"].includes(mode);
  if (requiresSelection && !options.launchPath && !options.migrationContext?.launchPath) {
    throw new Error("A signed testplay release requires --launch-config");
  }
  const context = options.migrationContext ??
    (options.migrationApprovalPath || (requiresSelection && !options.verifyCandidate)
      ? await loadFirstTestplayMigrationContext({
        launchPath: options.launchPath,
        candidateRuntimeConfigPath: configPath,
      })
      : null);
  if (context && resolve(configPath) !== context.runtimeConfigPath) {
    throw new Error("Migration must use the prepared v2 Runtime Config operator configuration");
  }
  if (context && ["--prepare", "--apply"].includes(mode)) {
    assertApprovedFirstTestplayV2Scope(context);
  }
  const verifyCandidate = options.verifyCandidate ??
    (context ? createNotaryPreflightVerifier(context) : undefined);
  let verifyWorkerReference = options.verifyWorkerReference;
  const launchPath = context?.launchPath ?? options.launchPath;
  const execute = async () => {
    // Check before any signing, publishing or retry of a saved operation, and
    // also when an operator requests a check of the actual selected release.
    if (["--prepare", "--apply", "--resume"].includes(mode) || (mode === "--check" && launchPath)) {
      await verifyConfiguredTestplayRelease({ launchPath, runtimeConfigPath: resolve(configPath) });
    }
    if ((context || mode === "--resume") && !verifyWorkerReference) {
      const config = await json(configPath);
      const fromConfig = (field) => resolve(dirname(configPath), config[field]);
      const cloudflare = await json(fromConfig("cloudflareConfig"));
      verifyWorkerReference = await createWorkerReferenceVerifier(configPath, cloudflare, {
        accountId: cloudflare.account_id,
        capabilityPath: fromConfig("releaseCapability"),
      }, launchPath);
    }
    return refreshRuntimeConfigCore(configPath, mode, {
      ...options,
      verifyCandidate,
      verifyWorkerReference,
      launchPath,
    }, productionDependencies);
  };
  // The normal launcher owns an active run and supplies its verified Notary
  // callback. An operator-driven mutation (including migration/resume) must
  // instead reserve the idle selection against profile creation.
  return context && requiresSelection ? withIdleTestplayRelease(launchPath, execute) : execute();
}

export async function createFirstTestplayMigrationApproval(configPath, options) {
  const launchPath = options?.context?.launchPath;
  if (!launchPath) throw new Error("A signed testplay release requires --launch-config");
  return withIdleTestplayRelease(launchPath, async () => {
    await verifyConfiguredTestplayRelease({ launchPath, runtimeConfigPath: resolve(configPath) });
    return createMigrationApprovalCore(configPath, options);
  });
}

export async function createMigrationApprovalForTest(configPath, options) {
  return createMigrationApprovalCore(configPath, options);
}

export async function refreshRuntimeConfigForTest(configPath, mode, options) {
  const { dependencies = {}, ...coreOptions } = options;
  return refreshRuntimeConfigCore(configPath, mode, {
    ...coreOptions,
    verifyCandidate: coreOptions.verifyCandidate ?? dependencies.verifyCandidate,
    verifyWorkerReference: coreOptions.verifyWorkerReference ?? dependencies.verifyWorkerReference,
  }, {
    ...productionDependencies,
    ...dependencies,
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  const modes = new Set(["--apply", "--check", "--prepare", "--preview", "--status", "--resume"]);
  const selectedModes = args.filter((arg) => modes.has(arg));
  const mode = selectedModes[0] ?? "--check";
  let migrationApprovalPath;
  let launchPath;
  const positional = [];
  let invalid = selectedModes.length > 1;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (modes.has(arg)) continue;
    if (arg === "--migration") {
      if (migrationApprovalPath !== undefined || typeof args[index + 1] !== "string" ||
          args[index + 1].startsWith("--")) invalid = true;
      else migrationApprovalPath = args[++index];
    } else if (arg === "--launch-config" && launchPath === undefined &&
        args[index + 1] && !args[index + 1].startsWith("--")) {
      launchPath = resolve(args[++index]);
    } else if (arg.startsWith("--")) invalid = true;
    else positional.push(arg);
  }
  const path = positional.shift() ?? process.env.FUSOU_TESTPLAY_REFRESH_CONFIG;
  if (!path || positional.length || invalid ||
      (migrationApprovalPath !== undefined && !["--prepare", "--apply"].includes(mode))) {
    console.error("Usage: pnpm tlsn:runtime-config:refresh CONFIG_JSON [--migration APPROVAL_JSON] [--launch-config LAUNCH_JSON] [--check|--preview|--prepare|--apply|--status|--resume]");
    process.exitCode = 2;
  } else {
    try {
      console.log(JSON.stringify(await refreshRuntimeConfig(resolve(path), mode, { migrationApprovalPath, launchPath }), null, 2));
    }
    catch (error) { console.error(error instanceof Error ? error.message : "Refresh failed"); process.exitCode = 1; }
  }
}
