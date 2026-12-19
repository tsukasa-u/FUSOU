import { createHash, createPrivateKey, createPublicKey, randomUUID, sign } from "node:crypto";
import { spawnSync } from "node:child_process";
import { lstat, mkdtemp, open, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  runtimeConfigFreshnessWire, runtimeConfigManifestAudienceSha256, verifyRuntimeConfigDelegation,
} from "../../FUSOU-TLSN-RUNTIME-CONFIG-DOMAIN/src/domain.ts";
import { canonicalJson } from "./production-trust-contract.mjs";
import { FIRST_TESTPLAY_MANIFEST_APPROVAL_AUTHORITY as authority } from "./tlsn-runtime-config-production-registration.mjs";
import { verifyTlsnRuntimeConfigManifestDelegation } from "./tlsn-runtime-config-manifest.mjs";
import { verifyFirstTestplaySigningDelegations } from "./first-testplay-refresh.mjs";

const signerName = "fusou-tlsn-runtime-config-freshness-signer";
const fields = ["manifestDelegation", "releaseDelegation", "freshnessDelegation"];
const bindings = {
  releaseDelegation: "RELEASE_RECORD_SIGNER_DELEGATION_BASE64URL",
  freshnessDelegation: "FRESHNESS_SIGNER_DELEGATION_BASE64URL",
};
const renewalLeadMs = 15 * 60_000;
const digest = (raw) => createHash("sha256").update(raw).digest("base64url");
const bytes = (object) => Buffer.from(canonicalJson(object), "utf8");
const json = async (path) => JSON.parse(await readFile(path, "utf8"));
const script = fileURLToPath(import.meta.url);
const root = fileURLToPath(new URL("../../../", import.meta.url));
const same = (a, b) => a === undefined || b === undefined ? a === b : canonicalJson(a) === canonicalJson(b);

class RenewalError extends Error {}

function requireCondition(ok, message) {
  if (!ok) throw new RenewalError(message);
}

async function privatePath(path, directory = false) {
  const info = await lstat(path);
  requireCondition(info.uid === process.getuid() && (info.mode & 0o077) === 0 &&
    (directory ? info.isDirectory() : info.isFile()) && await realpath(path) === path,
  "Delegation renewal requires owner-only files and directories");
}

async function atomicJson(path, value) {
  const temp = path + "." + randomUUID() + ".partial";
  await writeFile(temp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600, flag: "wx", flush: true });
  await rename(temp, path);
  const parent = await open(dirname(path), "r");
  try { await parent.sync(); } finally { await parent.close(); }
}

function payload(raw) {
  return JSON.parse(Buffer.from(JSON.parse(raw).payload_base64url, "base64url"));
}

function fixedScope(value) {
  const { delegation_id, delegation_generation, previous_delegation_sha256,
    issued_at, not_before, not_after, ...scope } = value;
  return scope;
}

async function readDelegations(configPath) {
  await privatePath(dirname(configPath), true);
  await privatePath(configPath);
  const config = await json(configPath);
  const fromConfig = (field) => resolve(dirname(configPath), config[field]);
  const trustedSigner = await json(fromConfig("trustedSigner"));
  const verify = (field, raw, time) => {
    if (field === "manifestDelegation") return verifyTlsnRuntimeConfigManifestDelegation({
      raw, trustedSigner, approvedConfigurationSha256: config.approvedConfigurationSha256,
      manifestUrl: authority.manifestUrl, nowMs: time, maxClockSkewSeconds: 0,
    });
    return verifyRuntimeConfigDelegation({
      raw, rootSigner: trustedSigner, expectedPurpose: field === "releaseDelegation"
        ? "release-commit-record-v1" : "freshness-response-v1",
      expectedEnvironment: "production", expectedAudience: field === "releaseDelegation"
        ? runtimeConfigFreshnessWire.releaseAudiencePrefix + "production" : audience,
      signerNowMs: time,
    });
  };
  const audience = await runtimeConfigManifestAudienceSha256(authority.manifestUrl);
  const previous = {};
  for (const field of fields) {
    const raw = await readFile(fromConfig(field));
    const value = (await verify(field, raw, Date.parse(payload(raw).not_before))).payload;
    previous[field] = { raw, value };
  }
  const predecessor = digest(bytes(fields.map((field) => digest(previous[field].raw))));
  return { config, fromConfig, trustedSigner, verify, previous,
    output: join(dirname(configPath), "delegation-renewal-" + predecessor) };
}

async function readPrepared(context) {
  await privatePath(context.output, true);
  const prepared = {};
  for (const field of fields) {
    const path = join(context.output, field + ".json");
    await privatePath(path);
    const raw = await readFile(path);
    const value = (await context.verify(field, raw, Date.parse(payload(raw).not_before))).payload;
    const old = context.previous[field];
    requireCondition(same(fixedScope(value), fixedScope(old.value)) &&
      BigInt(value.delegation_generation) === BigInt(old.value.delegation_generation) + 1n &&
      Date.parse(value.not_before) >= Date.parse(old.value.not_before) &&
      (field === "manifestDelegation" || value.previous_delegation_sha256 === digest(old.raw)),
    "Prepared delegation does not continue its approved predecessor");
    prepared[field] = { path, raw, value };
  }
  return prepared;
}

async function prepare(configPath, rootKeyPath) {
  const context = await readDelegations(configPath);
  try { await privatePath(context.output, true); return await readPrepared(context); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  await privatePath(rootKeyPath);
  const key = createPrivateKey(await readFile(rootKeyPath));
  requireCondition(createPublicKey(key).export({ type: "spki", format: "der" }).toString("base64url") ===
    context.trustedSigner.public_key_spki, "Bootstrap signing key differs from approved root");
  const now = Date.now();
  const issued = new Date(now).toISOString();
  const rootId = Buffer.from(context.trustedSigner.key_id, "ascii");
  const length = Buffer.alloc(2);
  length.writeUInt16BE(rootId.length);
  const temporary = await mkdtemp(join(dirname(context.output), ".delegation-prepare-"));
  try {
    for (const field of fields) {
      const old = context.previous[field];
      const value = old.value;
      requireCondition(Date.parse(value.not_before) <= now, "A configured delegation is not yet active");
      const nextPayload = bytes({
        ...value, delegation_generation: (BigInt(value.delegation_generation) + 1n).toString(),
        issued_at: issued, not_before: issued,
        not_after: new Date(now + Math.min(86_400, value.max_validity_seconds) * 1000).toISOString(),
        ...(field !== "manifestDelegation" && { delegation_id: randomUUID(), previous_delegation_sha256: digest(old.raw) }),
      });
      const domain = field === "manifestDelegation"
        ? "FUSOU-TLSN-RUNTIME-CONFIG-MANIFEST-DELEGATION-V1\0"
        : "FUSOU-TLSN-RUNTIME-CONFIG-DELEGATION-V1\0";
      const raw = bytes({
        ...JSON.parse(old.raw), payload_base64url: nextPayload.toString("base64url"),
        signature_base64url: sign(null, Buffer.concat([Buffer.from(domain), length, rootId, nextPayload]), key).toString("base64url"),
      });
      await context.verify(field, raw, now);
      await writeFile(join(temporary, field + ".json"), raw, { mode: 0o600, flag: "wx" });
    }
    await rename(temporary, context.output);
  } finally { await rm(temporary, { recursive: true, force: true }); }
  return readPrepared(context);
}

function apiFor(config, path) {
  const command = spawnSync(join(root, "node_modules/.bin/wrangler"), ["auth", "token", "--config", path, "--json"], {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 20_000,
  });
  requireCondition(command.status === 0, "Dedicated Wrangler authentication is required");
  let token;
  try { token = JSON.parse(command.stdout).token; } catch {}
  requireCondition(typeof token === "string" && token.length >= 20, "Wrangler token unavailable");
  return async (path, method = "GET", body) => {
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${config.account_id}/workers${path}`, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
      redirect: "error", signal: AbortSignal.timeout(35_000),
    });
    const result = await response.json();
    requireCondition(response.ok && result.success, `Dedicated signer operation failed (HTTP ${response.status})`);
    return result.result;
  };
}

export async function activateSigner(api, record, oldBindings, nextBindings) {
  const versions = `/workers/${signerName}/versions`;
  const deployments = `/scripts/${signerName}/deployments`;
  const active = async () => {
    const current = (await api(deployments)).deployments[0];
    requireCondition(current?.versions?.length === 1 && current.versions[0].percentage === 100,
      "Dedicated signer deployment is not a single active version");
    return current;
  };
  const version = (id) => api(versions + "/" + id + "?include=modules");
  const baseline = await version(record.activeVersionId);
  requireCondition(baseline.id === record.activeVersionId && baseline.modules?.length > 0 &&
    Object.entries(oldBindings).every(([name, value]) => same(baseline.env[name], value)),
  "Previous dedicated signer does not match the approved delegations");
  const expectedEnv = { ...baseline.env, ...nextBindings };
  const matches = (candidate) => candidate.id !== baseline.id && same(candidate.env, expectedEnv) &&
    ["modules", "compatibility_date", "compatibility_flags", "exports", "limits", "usage_model", "placement", "containers", "assets"]
      .every((key) => same(candidate[key], baseline[key]));
  let deployed = await active();
  let staged = await version("latest");
  if (staged.id === baseline.id) {
    requireCondition(deployed.id === record.deploymentId && deployed.versions[0].version_id === baseline.id,
      "Signer changed before delegation renewal");
    const created = await api(versions + "/latest", "PATCH", { env: nextBindings });
    staged = await version(created.id);
  }
  requireCondition(matches(staged), "Staged signer differs outside the two approved delegation bindings");
  deployed = await active();
  if (deployed.versions[0].version_id !== staged.id) {
    requireCondition(deployed.id === record.deploymentId && deployed.versions[0].version_id === baseline.id &&
      (await version("latest")).id === staged.id, "Signer changed before activation");
    await api(deployments, "POST", { strategy: "percentage", versions: [{ version_id: staged.id, percentage: 100 }] });
    deployed = await active();
  }
  requireCondition(deployed.versions[0].version_id === staged.id && matches(await version(staged.id)),
    "Renewed signer activation did not read back");
  return { workerName: signerName, previousVersionId: baseline.id, previousDeploymentId: record.deploymentId,
    activeVersionId: staged.id, deploymentId: deployed.id, activeTrafficPercent: 100,
    observedAt: new Date().toISOString(), existingBindingsPreserved: true };
}

async function ensureLocked(configPath) {
  const context = await readDelegations(configPath);
  const now = Date.now();
  requireCondition(fields.every((field) => Date.parse(context.previous[field].value.not_before) <= now),
    "A configured delegation is not yet active");
  if (fields.every((field) => Date.parse(context.previous[field].value.not_after) > now + renewalLeadMs)) {
    await verifyFirstTestplaySigningDelegations(configPath);
    return { state: "DELEGATIONS_CURRENT" };
  }
  const policy = context.config.signingDelegationRenewal;
  requireCondition(policy?.enabled === true, "Automatic delegation renewal is not registered");
  const rootPath = resolve(dirname(configPath), policy.bootstrapRootKey);
  const recordPath = resolve(dirname(configPath), policy.signerDeploymentRecord);
  await privatePath(recordPath);
  const record = await json(recordPath);
  const cfPath = context.fromConfig("cloudflareConfig");
  const cf = await json(cfPath);
  requireCondition(/^[a-f0-9]{32}$/u.test(cf.account_id) && cf.account_id === record.accountId &&
    record.workerName === signerName && record.activeTrafficPercent === 100 &&
    [record.activeVersionId, record.deploymentId].every((id) => /^[a-f0-9-]{36}$/u.test(id)),
  "Dedicated signer renewal registration is invalid");
  const prep = spawnSync("unshare", ["--map-root-user", "--net", "--", process.execPath,
    "--experimental-strip-types", script, "--prepare", configPath, rootPath], {
    env: { PATH: "/usr/bin:/bin", LANG: "C.UTF-8" }, stdio: ["ignore", "pipe", "pipe"], timeout: 30_000,
  });
  requireCondition(prep.status === 0, "Offline delegation preparation failed");
  const next = await readPrepared(context);
  for (const field of fields) await context.verify(field, next[field].raw, Date.now());
  const env = (entries) => Object.fromEntries(Object.entries(bindings).map(([field, name]) =>
    [name, { type: "plain_text", text: entries[field].raw.toString("base64url") }]));
  const active = await activateSigner(apiFor(cf, cfPath), record, env(context.previous), env(next));
  const deploymentRecord = join(context.output, "signer-deployment-record.json");
  await atomicJson(deploymentRecord, { schemaVersion: 1, accountId: cf.account_id, ...active,
    delegationDigests: Object.fromEntries(fields.map((field) => [field, digest(next[field].raw)])) });
  const newConfig = {
    ...context.config,
    ...Object.fromEntries(fields.map((field) => [field, relative(dirname(configPath), next[field].path)])),
    signingDelegationRenewal: { ...policy, signerDeploymentRecord: relative(dirname(configPath), deploymentRecord) },
  };
  requireCondition(same(await json(configPath), context.config), "Runtime Config settings changed during signer renewal");
  await atomicJson(configPath, newConfig);
  await verifyFirstTestplaySigningDelegations(configPath);
  return { state: "DELEGATIONS_RENEWED", signerVersionId: active.activeVersionId,
    generations: Object.fromEntries(fields.map((field) => [field, next[field].value.delegation_generation])) };
}

export async function ensureFirstTestplaySigningDelegations(configPath) {
  const config = await json(configPath);
  if (config.signingDelegationRenewal?.enabled !== true) {
    await verifyFirstTestplaySigningDelegations(configPath);
    return { state: "DELEGATIONS_CURRENT" };
  }
  await privatePath(dirname(configPath), true);
  const result = spawnSync("flock", ["-n", join(dirname(configPath), ".delegation-renewal.lock"),
    process.execPath, "--experimental-strip-types", script, "--ensure-locked", configPath], {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 180_000,
  });
  requireCondition(result.status === 0, "Dedicated signing delegation renewal failed: " +
    (String(result.stderr).trim().startsWith("tlsn: ") ? String(result.stderr).trim().slice(6, 240) : "operation unavailable"));
  try {
    return JSON.parse(result.stdout);
  } catch {
    throw new RenewalError("Dedicated signing delegation renewal returned no valid result");
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [action, path, rootKey] = process.argv.slice(2);
    requireCondition(path && ["--ensure", "--ensure-locked", "--prepare"].includes(action), "Invalid renewal command");
    const configPath = resolve(path);
    if (action === "--prepare") {
      await prepare(configPath, resolve(rootKey));
      console.log(JSON.stringify({ state: "DELEGATIONS_PREPARED_OFFLINE" }));
    } else {
      console.log(JSON.stringify(await (action === "--ensure" ? ensureFirstTestplaySigningDelegations(configPath) : ensureLocked(configPath))));
    }
  } catch (error) {
    console.error("tlsn: " + (error instanceof RenewalError ? error.message : "Delegation verification or renewal I/O failed"));
    process.exitCode = 1;
  }
}
