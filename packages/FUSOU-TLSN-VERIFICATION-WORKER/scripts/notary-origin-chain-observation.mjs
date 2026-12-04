import { execFileSync, spawnSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { Resolver } from "node:dns/promises";
import { mkdir, lstat, readFile, realpath, writeFile } from "node:fs/promises";
import { isIPv4 } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseToml } from "smol-toml";
import { assertApprovedTestplayTarget, resolveTestplayLaunchConfig } from "./first-testplay-launch.mjs";
import { verifyInstalledManifest } from "./first-testplay-refresh.mjs";
import { readTestplayRunProfile } from "./first-testplay-profile.mjs";

const localDirectory = fileURLToPath(new URL("../../../.tlsn-testplay", import.meta.url));
const openssl = "/usr/bin/openssl";
const systemTrust = "/etc/ssl/certs/ca-certificates.crt";
const json = async (path) => JSON.parse(await readFile(path, "utf8"));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("base64url");

function approvedArtifact(record, kind, digest) {
  const key = `tlsn/runtime-config/v2/artifacts/${kind}/${digest}`;
  const entries = record.publication_objects.filter((object) => object.key === key);
  if (entries.length !== 1) throw new Error(`Recorded Release is missing an exact ${kind} artifact`);
  const raw = Buffer.from(entries[0].body_base64url, "base64url");
  if (sha256(raw) !== digest) throw new Error(`Recorded ${kind} artifact digest mismatch`);
  return raw;
}

async function offlineTarget() {
  const launchPath = resolveTestplayLaunchConfig();
  const launch = await json(launchPath);
  const fromLaunch = (path) => resolve(dirname(launchPath), path);
  const refreshPath = fromLaunch(launch.runtimeConfig);
  const refresh = await json(refreshPath);
  const fromRefresh = (path) => resolve(dirname(refreshPath), path);
  const approval = fromLaunch(launch.notary.approvalDirectory);
  const { trusted_signer: trustedSigner, policy } = await json(join(approval, "runtime-config-trust.json"));
  const pinned = await json(fromRefresh(refresh.trustedSigner));
  if (trustedSigner.scope !== pinned.scope || trustedSigner.key_id !== pinned.key_id ||
      trustedSigner.public_key_spki !== pinned.public_key_spki) {
    throw new Error("Runtime Config trust differs from the independent Bootstrap pin");
  }
  const state = fromRefresh(refresh.stateDirectory);
  const current = await json(join(state, "current.json"));
  if (!/^[a-f0-9-]{36}$/u.test(current.operationId)) throw new Error("Invalid installed Release operation ID");
  const record = await json(join(state, `${current.operationId}.json`));
  if (record.operation_id !== current.operationId) throw new Error("Stored Release operation mismatch");
  const verified = await verifyInstalledManifest({
    current, raw: Buffer.from(record.manifest_bytes_base64url, "base64url"),
    trustedSigner, approvedConfigurationSha256: refresh.approvedConfigurationSha256,
  });
  if (current.epoch !== policy.last_accepted_epoch ||
      current.manifestSha256 !== policy.last_accepted_manifest_sha256 ||
      verified.manifestAuthorityGeneration !== policy.last_accepted_manifest_authority_generation ||
      verified.manifestAuthorityDelegationSha256 !== policy.last_accepted_manifest_authority_delegation_sha256) {
    throw new Error("Stored signed Manifest differs from the previously accepted APP high-water record");
  }
  const pins = verified.payload.production_authority_pins;
  const runProfile = await readTestplayRunProfile(launchPath);
  const configPath = join(runProfile.appData, "user/configs.toml");
  let config;
  try {
    config = parseToml(await readFile(configPath, "utf8"));
  } catch {
    throw new Error("Could not read the isolated APP configuration");
  }
  const hostname = config.app?.connect_kc_server?.kc_server_name;
  assertApprovedTestplayTarget(hostname, {
    origin_inventory_raw: approvedArtifact(record, "origin-inventory", pins.origin_inventory_sha256),
    target_approval_raw: approvedArtifact(record, "target-approval", pins.target_approval_artifact_sha256),
  });
  return { hostname, epoch: current.epoch, manifestSha256: current.manifestSha256 };
}

async function observe(target, name) {
  const info = await lstat(localDirectory);
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077) ||
      await realpath(localDirectory) !== localDirectory) {
    throw new Error("Expected a private repository-local .tlsn-testplay directory");
  }
  const trustBytes = await readFile(systemTrust);
  execFileSync(openssl, ["version"], { timeout: 2_000, stdio: "ignore" });
  const output = join(localDirectory, name);
  await mkdir(output, { mode: 0o700 });
  const summary = {
    capturedAt: new Date().toISOString(), epoch: target.epoch,
    manifestSha256: target.manifestSha256, hostnameSha256: sha256(target.hostname),
    caBundleSha256: sha256(trustBytes), dnsLookupAttempts: 0, tlsConnectionAttempts: 0,
    peerCertificates: 0, systemTrustVerified: false,
  };
  const save = () => writeFile(join(output, "observation.json"), JSON.stringify(summary, null, 2) + "\n", { mode: 0o600 });
  summary.dnsLookupAttempts = 1;
  await save();
  const resolver = new Resolver({ timeout: 5_000, tries: 1 });
  let addresses;
  try {
    addresses = await resolver.resolve4(target.hostname);
  } catch {
    throw new Error("Authorized IPv4 lookup failed; no TLS connection was attempted");
  }
  const [address] = addresses;
  if (!isIPv4(address ?? "")) throw new Error("No IPv4 address; no TLS connection was attempted");
  summary.tlsConnectionAttempts = 1;
  await save();
  // Connect to one resolved address and never forward any stdin/application bytes.
  const result = spawnSync(openssl, [
    "s_client", "-4", "-connect", `${address}:443`, "-servername", target.hostname,
    "-verify_hostname", target.hostname, "-verify_return_error", "-verifyCAfile", systemTrust,
    "-no-CAfile", "-no-CApath", "-no-CAstore", "-showcerts", "-nocommands", "-no_ign_eof",
  ], { input: "", encoding: "utf8", timeout: 12_000, maxBuffer: 512 * 1024, env: { LC_ALL: "C" } });
  const certificates = (result.stdout ?? "").match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/gu) ?? [];
  summary.peerCertificates = certificates.length;
  summary.systemTrustVerified = !result.error && result.status === 0 &&
    /Verify return code: 0 \(ok\)/u.test(result.stdout ?? "") && certificates.length > 0;
  await save();
  if (certificates.length > 0) {
    await writeFile(join(output, "peer-chain.pem"), certificates.join("\n") + "\n", { flag: "wx", mode: 0o600 });
  }
  if (!summary.systemTrustVerified) throw new Error("TLS certificate observation did not verify; no retry was attempted");
  const issuers = certificates.map((pem) => new X509Certificate(pem).issuer);
  console.log(JSON.stringify({ directory: output, ...summary, issuers }, null, 2));
}

try {
  const [mode, name, ...extra] = process.argv.slice(2);
  const check = mode === "--check" && name === undefined;
  const once = mode === "--once" && /^notary-chain-[A-Za-z0-9_-]{1,64}$/u.test(name ?? "");
  if (extra.length || (!check && !once)) {
    throw new Error("Usage: pnpm tlsn:notary:observe-chain --check | --once notary-chain-RECORD");
  }
  const target = await offlineTarget();
  if (check) console.log(`Approved APP target matched the recorded epoch ${target.epoch} offline`);
  else await observe(target, name);
} catch (error) {
  console.error(`tlsn:notary:observe-chain: ${error.message}`);
  process.exitCode = 1;
}
