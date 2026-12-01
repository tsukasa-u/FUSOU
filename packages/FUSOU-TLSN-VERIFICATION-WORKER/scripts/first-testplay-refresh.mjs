import { spawnSync } from "node:child_process";
import { createHash, createPrivateKey, createPublicKey, randomBytes, randomUUID, sign } from "node:crypto";
import { link, mkdtemp, readFile, rename, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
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
import { acquireAppWorkerReference, approvedProductionRelease } from "./app-worker-deployment-reference.mjs";
import { prepareTlsnRuntimeConfigManifest, tlsnRuntimeConfigApprovedConfigurationSha256, verifyTlsnRuntimeConfigManifestDelegation } from "./tlsn-runtime-config-manifest.mjs";
import {
  FIRST_TESTPLAY_MANIFEST_APPROVAL_AUTHORITY as authority,
  manifestSigningApprovalBytes,
  manifestSigningApprovalMessage,
} from "./tlsn-runtime-config-production-registration.mjs";
import { prepareTlsnRuntimeConfigReleaseUpdate } from "./tlsn-runtime-config-release.mjs";

const repository = fileURLToPath(new URL("../../../", import.meta.url));
const verificationOrigin = "https://tlsn-verify.fusou.dev/";
const signerService = "fusou-tlsn-runtime-config-freshness-signer";
const releasePath = "/__private/admin/release";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("base64url");
const digestPattern = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/u;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const json = async (path) => JSON.parse(await readFile(path, "utf8"));
const spki = (key) => createPublicKey(key).export({ type: "spki", format: "der" }).toString("base64url");
const iso = (time) => new Date(time).toISOString();

function decodePayload(envelopeBytes) {
  return JSON.parse(Buffer.from(JSON.parse(envelopeBytes).payload_base64url, "base64url"));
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
    assertInstalledResponse(operationId, response.status, await response.json());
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

export async function refreshRuntimeConfig(configPath, mode, { verifyCandidate } = {}) {
  process.env.WRANGLER_SEND_METRICS = "false";
  process.env.CLOUDFLARE_CF_FETCH_ENABLED = "false";
  process.env.CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV = "false";
  const cfg = await json(configPath);
  const fromConfig = (field) => resolve(dirname(configPath), cfg[field]);
  const dir = fromConfig("stateDirectory");
  const currentPath = join(dir, "current.json");
  const pendingPath = join(dir, "pending.json");
  const readPending = () => json(pendingPath).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  const cloudflareConfig = fromConfig("cloudflareConfig");
  const cloudflare = await json(cloudflareConfig);
  const trustedSigner = await json(fromConfig("trustedSigner"));
  const publicChecks = { trustedSigner, approvedConfigurationSha256: cfg.approvedConfigurationSha256 };
  const transport = { accountId: cloudflare.account_id, capabilityPath: fromConfig("releaseCapability") };
  if (!/^[a-f0-9]{32}$/u.test(transport.accountId ?? "")) throw new Error("Invalid dedicated Cloudflare account");
  const outstanding = await readPending();
  if (outstanding !== null && (mode === "--status" || mode === "--resume")) {
    if (mode === "--resume") {
      if (!uuidPattern.test(outstanding.operationId)) throw new Error("Invalid pending operation ID");
      const saved = await json(join(dir, `${outstanding.operationId}.json`));
      const manifest = Buffer.from(saved.manifest_bytes_base64url, "base64url");
      if (saved.operation_id !== outstanding.operationId || sha256(manifest) !== outstanding.manifestSha256) {
        throw new Error("Saved Release differs from its pending record");
      }
      await verifyRuntimeConfigManifestEpochPointer({
        raw: manifest, trustedSigner, manifestUrl: authority.manifestUrl, nowMs: Date.now(),
      });
      await privateRelease({ ...transport, operationId: outstanding.operationId, request: JSON.stringify(saved) });
    }
    await privateRelease({ ...transport, operationId: outstanding.operationId });
    const raw = await publicManifestBytes();
    const checked = await verifyInstalledManifest({ ...publicChecks, current: outstanding, raw });
    await atomicJson(currentPath, outstanding);
    await unlink(pendingPath);
    return { ...outstanding, state: "INSTALLED", observedAt: checked.payload.source.observed_at };
  }
  if (mode === "--resume") throw new Error("No pending Release to resume");
  if (outstanding !== null) throw new Error(`Release ${outstanding.operationId} is pending. Use --status before another refresh.`);
  const current = await json(currentPath);
  const predecessor = await verifyInstalledManifest({ ...publicChecks, current, raw: await publicManifestBytes() });
  const predecessorObservation = Date.parse(predecessor.payload.source.observed_at);
  await privateRelease({ ...transport, operationId: current.operationId });
  if (mode === "--status") {
    return { ...current, state: "INSTALLED", workerReferenceUntil: iso(predecessorObservation + 600_000) };
  }

  const operatorDeploymentRaw = await readFile(fromConfig("operatorDeployment"));
  const publicManifestRaw = await readFile(fromConfig("publicVerificationManifest"));
  const publicManifest = JSON.parse(publicManifestRaw);
  const environment = {
    ...cloudflare.vars,
    CLOUDFLARE_ACCOUNT_ID: transport.accountId,
    CLOUDFLARE_API_TOKEN: wranglerToken(cloudflareConfig),
    TLSN_OPERATOR_DEPLOYMENT_APPROVED_SHA256: cfg.operatorDeploymentSha256,
    TLSN_REPOSITORY: "tsukasa-u/FUSOU",
    TLSN_VERIFY_WORKER_URL: verificationOrigin,
  };
  const referenceInputs = { environment, publicManifest, operatorDeploymentRaw, publicManifestRaw };
  const approved = approvedProductionRelease(environment, undefined, publicManifest, referenceInputs);
  if (approved.context.git_commit_sha !== authority.sourceSha) throw new Error("Verification Worker source differs from the approved testplay release");
  const reference = await acquireAppWorkerReference(referenceInputs);
  const now = Date.now();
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
  const workerReferenceRaw = Buffer.from(`${JSON.stringify(reference, null, 2)}\n`);
  const nextEpoch = (BigInt(current.epoch) + 1n).toString();
  const prepared = prepareTlsnRuntimeConfigManifest({
    workerReferenceRaw, approvedRelease: approved, epoch: nextEpoch,
    issuedAt: iso(now), notBefore: iso(now), expiresAt: iso(expiresAt),
  });
  if (tlsnRuntimeConfigApprovedConfigurationSha256(prepared.payload, authority.manifestUrl) !== cfg.approvedConfigurationSha256) {
    throw new Error("Refresh would change the approved configuration");
  }
  verifyTlsnRuntimeConfigManifestDelegation({
    raw: manifestAuthorityDelegationRaw, trustedSigner, payload: prepared.payload,
    manifestUrl: authority.manifestUrl, nowMs: now, maxClockSkewSeconds: 30,
  });
  const summary = {
    previousEpoch: current.epoch, nextEpoch,
    workerReferenceUntil: iso(Date.parse(reference.observed_at) + 600_000), manifestExpiresAt: iso(expiresAt),
  };
  if (mode === "--check") return { ...summary, state: "CHECKED_NO_PUBLICATION" };

  const [approvalKey, manifestKey] = await Promise.all(["manifestApprovalKey", "manifestSignerKey"].map(async (key) =>
    createPrivateKey(await readFile(fromConfig(key)))));
  if (spki(approvalKey) !== authority.publicKeySpki || spki(manifestKey) !== manifestDelegation.public_key_spki) {
    throw new Error("Local signing keys differ from their registered public pins");
  }
  const approvalBytes = manifestSigningApprovalBytes({
    authority, prepared, trustedSigner, manifestAuthorityDelegationRaw,
    predecessor: { epoch: current.epoch, digest: current.manifestSha256 },
  });
  const independentInputs = { worker_reference_raw: workerReferenceRaw };
  for (const [name, file] of [
    ["origin_inventory_raw", "origin-inventory.json"], ["target_approval_raw", "target-approval.json"],
    ["security_registry_set_raw", "security-registry-set.json"], ["result_registry_envelope_raw", "result-registry-envelope.json"],
  ]) independentInputs[name] = await readFile(join(fromConfig("artifactsDirectory"), file));
  const policy = {
    now_ms: Date.now(), manifest_url: authority.manifestUrl,
    last_accepted_epoch: current.epoch, last_accepted_manifest_sha256: current.manifestSha256,
    last_accepted_manifest_authority_generation: predecessor.manifestAuthorityGeneration,
    last_accepted_manifest_authority_delegation_sha256: predecessor.manifestAuthorityDelegationSha256,
    max_lifetime_seconds: 3600, max_clock_skew_seconds: 30, max_reference_age_seconds: 600, max_envelope_bytes: 65_536,
  };
  const update = await prepareTlsnRuntimeConfigReleaseUpdate({
    prepared, trustedSigner, manifestAuthorityDelegationRaw, policy, independentInputs,
    workerReferenceRevalidation: referenceInputs,
    successorManifestSigningApproval: { approvalBytes, signatureBytes: sign(null, manifestSigningApprovalMessage(approvalBytes, true), approvalKey) },
    signerProvider: { mode: "production", key_id: manifestDelegation.key_id, public_key_spki: spki(manifestKey), sign: (bytes) => sign(null, bytes, manifestKey) },
  });
  await verifyCandidate?.({ envelopeRaw: update.manifest_bytes, trustedSigner, policy, independentInputs });
  if (mode === "--prepare") return {
    ...summary, manifestSha256: sha256(update.manifest_bytes), state: "SIGNED_NO_PUBLICATION",
  };
  const operationId = randomUUID();
  const pending = { epoch: nextEpoch, manifestSha256: sha256(update.manifest_bytes), operationId };
  const request = {
    operation_id: operationId, manifest_bytes_base64url: update.manifest_bytes.toString("base64url"),
    publication_objects: update.publication_objects.map(({ key, body }) => ({ key, body_base64url: body.toString("base64url") })),
  };
  await atomicJson(join(dir, `${operationId}.json`), request, true);
  await atomicJson(pendingPath, pending, true);
  if ((await json(currentPath)).manifestSha256 !== current.manifestSha256) {
    await unlink(pendingPath);
    throw new Error("A concurrent refresh changed the current Release; rerun the command");
  }
  await privateRelease({ ...transport, operationId, request: JSON.stringify(request) });
  await privateRelease({ ...transport, operationId });
  const published = await publicManifestBytes();
  await verifyInstalledManifest({ ...publicChecks, current: pending, raw: published });
  await atomicJson(currentPath, pending);
  await unlink(pendingPath);
  const releaseRecordSha256 = await verifyFreshness(published, trustedSigner);
  return { ...summary, ...pending, releaseRecordSha256, state: "INSTALLED_AND_FRESHNESS_VERIFIED" };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  const mode = args.at(-1)?.startsWith("--") ? args.pop() : "--check";
  const [path = process.env.FUSOU_TESTPLAY_REFRESH_CONFIG, ...extra] = args;
  if (!path || extra.length || !["--apply", "--check", "--prepare", "--status", "--resume"].includes(mode)) {
    console.error("Usage: pnpm tlsn:runtime-config:refresh CONFIG_JSON [--check|--prepare|--apply|--status|--resume]");
    process.exitCode = 2;
  } else {
    try { console.log(JSON.stringify(await refreshRuntimeConfig(resolve(path), mode), null, 2)); }
    catch (error) { console.error(error instanceof Error ? error.message : "Refresh failed"); process.exitCode = 1; }
  }
}
