import { createHash, randomUUID } from "node:crypto";
import {
  chmod, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rename, rm, writeFile,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parse, stringify } from "smol-toml";

import { parseOriginInventory, parseTargetApproval } from "../src/origin-trust-contract.mjs";
import { verifyPersistedTestplayEvidence } from "./first-testplay-evidence.mjs";
import { canonicalJson } from "./production-trust-contract.mjs";
import { withTestplayReleaseLock } from "./testplay-release-composition.mjs";

const SCRIPT_DIRECTORY = dirname(fileURLToPath(import.meta.url));
const REPOSITORY_ROOT = resolve(SCRIPT_DIRECTORY, "../../..");
const CONFIGS_DIRECTORY = join(REPOSITORY_ROOT, "packages/configs");
const CONFIG_TEMPLATE = join(CONFIGS_DIRECTORY, "configs.toml");
const INVENTORY_PATH = join(CONFIGS_DIRECTORY, "tlsn-origin-inventory.json");
const TARGET_APPROVAL_PATH = join(CONFIGS_DIRECTORY, "tlsn-target-approval.json");
const RUN_STATE_DIRECTORY_NAME = ".runtime";
const RUN_RECORD_NAME = "active-run.json";
const PROFILE_MANIFEST_NAME = "testplay-profile.json";
const AUTH_CLEANUP_RECEIPT_NAME = "auth-cleanup-confirmed.json";
const APP_CONFIG_PATH = "xdg-data/fusou/user/configs.toml";
// The isolated controller receives a profile-local TMPDIR after the host creates the profile.
const TESTPLAY_TEMP_ROOT = "/tmp";
const SERVICE_HOSTS = Object.freeze([
  ["127.0.0.1", "localhost"],
  ["127.0.0.2", "tlsn-verify.fusou.dev"],
  ["127.0.0.3", "tlsn-config.fusou.dev"],
  ["127.0.0.4", "yakmlupdjpgsbxfopjja.supabase.co"],
  ["127.0.0.5", "tlsn-web.fusou.dev"],
]);
const SERVICE_HOST_NAMES = new Set(SERVICE_HOSTS.map(([, host]) => host));
const RUN_STAGES = new Set([
  "generated", "network_verified", "running", "ended", "recovery_required",
]);
const PEM_CERTIFICATE = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/gu;
const PRIVATE_KEY_MARKER = /-----BEGIN [^-]*PRIVATE KEY-----/u;
const HOST_CA_DIRECTORIES = [
  "/etc/ssl",
  "/etc/pki",
  "/usr/share/ca-certificates",
  "/usr/local/share/ca-certificates",
];

const sha256 = (value) => createHash("sha256").update(value).digest("hex");

function assertSupportedAppConfigValues(value) {
  if (Array.isArray(value)) {
    value.forEach(assertSupportedAppConfigValues);
  } else if (value && Object.getPrototypeOf(value) === Object.prototype) {
    Object.values(value).forEach(assertSupportedAppConfigValues);
  } else if (typeof value !== "string" && typeof value !== "boolean" && !Number.isFinite(value)) {
    throw new Error("Isolated APP config contains an unsupported TOML value");
  }
}

// The APP may rewrite TOML formatting while preserving the launch settings.
export function testplayAppConfigSemanticSha256(config) {
  assertSupportedAppConfigValues(config);
  return sha256(canonicalJson(config));
}


function assertSafeLaunchPath(launchConfigPath) {
  const launchPath = resolve(launchConfigPath);
  if (basename(launchPath) !== "launch.json" ||
      basename(dirname(launchPath)) !== ".tlsn-testplay") {
    throw new Error("The testplay profile requires the original .tlsn-testplay/launch.json");
  }
  return launchPath;
}

async function privateFile(pathname, label) {
  const info = await lstat(pathname).catch(() => null);
  if (!info?.isFile() || info.isSymbolicLink() ||
      (info.mode & 0o077) !== 0 || info.uid !== process.getuid()) {
    throw new Error(`Missing or invalid private ${label}`);
  }
  return info;
}

async function privateDirectory(pathname, label) {
  const info = await lstat(pathname).catch(() => null);
  if (!info?.isDirectory() || info.isSymbolicLink() ||
      (info.mode & 0o077) !== 0 || info.uid !== process.getuid() ||
      await realpath(pathname) !== pathname) {
    throw new Error(`Missing or invalid private ${label}`);
  }
}

async function ensurePrivateDirectory(pathname, label) {
  await mkdir(pathname, { mode: 0o700, recursive: true });
  await chmod(pathname, 0o700);
  await privateDirectory(pathname, label);
}

async function readLaunchConfig(launchConfigPath) {
  const launchPath = assertSafeLaunchPath(launchConfigPath);
  await privateFile(launchPath, "testplay launch config");
  const raw = await readFile(launchPath);
  let config;
  try {
    config = JSON.parse(raw.toString("utf8"));
  } catch {
    throw new Error("Invalid testplay launch configuration");
  }
  if (config.schemaVersion !== 1 || !config.app || !config.networkIsolation) {
    throw new Error("Invalid testplay launch configuration");
  }
  return {
    launchPath,
    config,
    launchConfigSha256: sha256(raw),
  };
}

function resolveConfiguredPath(launchPath, value, label) {
  if (typeof value !== "string" || !value || value.includes("\0")) {
    throw new Error(`Missing ${label} path`);
  }
  return resolve(dirname(launchPath), value);
}

async function readApprovedServiceCaBundle(launchPath, networkConfig) {
  const caBundlePath = resolveConfiguredPath(
    launchPath, networkConfig.serviceCaBundlePath, "approved dedicated-service CA bundle",
  );
  const approvedSha256 = networkConfig.serviceCaBundleSha256;
  if (!/^[a-f0-9]{64}$/u.test(approvedSha256 ?? "")) {
    throw new Error("Missing approved dedicated-service CA bundle SHA-256");
  }
  const resolved = resolve(caBundlePath);
  const actualPath = await realpath(caBundlePath).catch(() => null);
  if (!actualPath || HOST_CA_DIRECTORIES.some((root) =>
    resolved === root || resolved.startsWith(`${root}${sep}`) ||
    actualPath === root || actualPath.startsWith(`${root}${sep}`))) {
    throw new Error("The host CA store cannot be used as the approved dedicated-service bundle");
  }
  const info = await lstat(caBundlePath).catch(() => null);
  if (!info?.isFile() || info.isSymbolicLink() || (info.mode & 0o022) !== 0) {
    throw new Error("Missing or invalid approved dedicated-service CA bundle");
  }
  const raw = await readFile(caBundlePath);
  if (sha256(raw) !== approvedSha256) {
    throw new Error("Approved dedicated-service CA bundle differs from its SHA-256");
  }
  const text = raw.toString("utf8");
  if (PRIVATE_KEY_MARKER.test(text)) {
    throw new Error("Dedicated-service CA bundle must not contain private keys");
  }
  const certificates = [...text.matchAll(PEM_CERTIFICATE)].map(([certificate]) => certificate);
  const remainder = text.replace(PEM_CERTIFICATE, "").trim();
  if (!certificates.length || remainder) {
    throw new Error("Approved dedicated-service CA bundle must contain PEM certificates only");
  }
  return { path: caBundlePath, raw, sha256: approvedSha256, certificates };
}

function selectApprovedTarget(config, inventoryRaw, approvalRaw, targetHostname) {
  const inventory = parseOriginInventory(inventoryRaw.toString("utf8"));
  const approval = parseTargetApproval(
    approvalRaw.toString("utf8"),
    inventory,
    createHash("sha256").update(inventoryRaw).digest("base64url"),
  );
  const serverList = config.app?.connect_kc_server?.server_list;
  if (!serverList || typeof serverList !== "object") {
    throw new Error("Canonical APP config has no server list for Auto Listen");
  }
  const configuredHosts = Object.values(serverList);
  const isApproved = (host) => typeof host === "string" && approval.targets.includes(host);
  if (targetHostname !== undefined) {
    if (!isApproved(targetHostname) || !configuredHosts.includes(targetHostname)) {
      throw new Error("Testplay app.targetHostname must match a canonical APP server approved for HTTPS on port 443");
    }
    return targetHostname;
  }
  const selected = config.app.connect_kc_server.kc_server_name;
  if (isApproved(selected) && configuredHosts.includes(selected)) {
    return selected;
  }
  const target = configuredHosts.find(isApproved);
  if (!target) {
    throw new Error("Canonical APP server list has no entry in the approved Target Approval");
  }
  return target;
}

function rewriteDedicatedUrls(value) {
  if (typeof value === "string") {
    if (!/^https?:\/\//u.test(value)) return value;
    let url;
    try {
      url = new URL(value);
    } catch {
      throw new Error("Canonical APP config contains an invalid URL");
    }
    if (url.hostname === "fusou.dev") url.hostname = "tlsn-web.fusou.dev";
    if (url.hostname !== "127.0.0.1" && !SERVICE_HOST_NAMES.has(url.hostname)) {
      throw new Error("Canonical APP config contains a non-dedicated network endpoint");
    }
    return url.toString();
  }
  if (Array.isArray(value)) return value.map(rewriteDedicatedUrls);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, child]) =>
      [key, rewriteDedicatedUrls(child)]));
  }
  return value;
}

function buildIsolatedAppConfig(templateText, profilePath, inventoryRaw, approvalRaw, targetHostname) {
  const config = parse(templateText);
  const target = selectApprovedTarget(config, inventoryRaw, approvalRaw, targetHostname);
  const appData = join(profilePath, "xdg-data/fusou");
  const captureDirectory = join(profilePath, "captures");
  const artifactDirectory = join(profilePath, "tlsn-artifacts");
  const certificateDirectory = join(appData, "certificates");

  // Signed TLSN candidates use their own writer. The raw recorder buffers every
  // client-facing connection until close and has no role in END verification.
  config.proxy.capture_enabled = false;
  config.proxy.capture_output_path = captureDirectory;
  config.proxy.save_file_location = captureDirectory;
  config.proxy.allow_save_api_requests = false;
  config.proxy.allow_save_api_responses = false;
  config.proxy.allow_save_resources = false;
  config.proxy.allow_save_main_js_local = false;
  config.proxy.tlsn.enabled = true;
  config.proxy.tlsn.candidate_capture_enabled = true;
  config.proxy.tlsn.artifact_output_path = artifactDirectory;
  config.proxy.certificates.use_generated_certs = true;
  config.proxy.certificates.cert_file = join(certificateDirectory, "proxy-ca.crt");
  config.proxy.certificates.key_file = join(certificateDirectory, "proxy-ca.key");
  config.proxy.pac.use_custom_pac = false;

  config.app.connect_kc_server.kc_server_name = target;
  config.app.browser.url = "about:blank";
  config.app.browser.external_screenshot_directory = join(profilePath, "screenshots");
  config.app.autostart.enable = false;
  config.app.auth.deny_auth = false;
  config.app.auth.allow_anonymous_auth_bootstrap = false;
  config.app.auth.allow_pending_upload_retry = false;
  config.app.database.allow_data_to_cloud = false;
  config.app.database.allow_data_to_shared_cloud = false;
  config.app.database.allow_data_to_local = false;
  config.app.asset_sync.enable = false;
  config.app.asset_sync.asset_upload_enable = false;
  for (const section of [
    "quest_tree_sender", "ship_growth_sender", "soku_speed_sender", "remodel_sender",
  ]) {
    if (config.app[section]) config.app[section].enable = false;
  }

  const isolated = rewriteDedicatedUrls(config);
  const serialized = `${stringify(isolated).trimEnd()}\n`;
  const parsed = parse(serialized);
  if (parsed.app.connect_kc_server.kc_server_name !== target ||
      parsed.app.browser.url !== "about:blank" ||
      parsed.app.autostart.enable !== false ||
      parsed.proxy.capture_enabled !== false ||
      parsed.proxy.tlsn.enabled !== true ||
      parsed.proxy.tlsn.candidate_capture_enabled !== true ||
      parsed.app.auth.deny_auth !== false ||
      parsed.app.auth.allow_anonymous_auth_bootstrap !== false ||
      parsed.app.auth.allow_pending_upload_retry !== false) {
    throw new Error("Generated APP config does not satisfy the isolated testplay profile");
  }
  return { text: serialized, target };
}

export function buildTestplayNetworkFiles() {
  const hosts = `${SERVICE_HOSTS.map(([address, host]) => `${address} ${host}`).join("\n")}\n`;
  const nsswitch = [
    "passwd: files",
    "group: files",
    "shadow: files",
    "hosts: files",
    "networks: files",
    "protocols: db files",
    "services: db files",
    "ethers: db files",
    "rpc: db files",
    "",
  ].join("\n");
  const resolv = "# Dedicated testplay uses static hosts only; DNS is disabled.\n";
  const firewall = [
    "table inet fusou_testplay {",
    "  chain input {",
    "    type filter hook input priority -300; policy drop;",
    "    iifname \"lo\" accept",
    "  }",
    "  chain output {",
    "    type filter hook output priority -300; policy drop;",
    "    oifname \"lo\" ip daddr { 127.0.0.1, 127.0.0.2, 127.0.0.3, 127.0.0.4, 127.0.0.5, 127.0.0.6 } accept",
    "  }",
    "}",
    "",
  ].join("\n");
  const egressCheck = [
    "#!/bin/sh",
    "set -eu",
    "test \"$(ip -brief link | awk 'NF { n++ } END { print n+0 }')\" = 1",
    "test -z \"$(ip -4 route show default)\"",
    "test -z \"$(ip -6 route show default)\"",
    "if getent hosts fusou-testplay-deny.invalid >/dev/null 2>&1; then",
    "  printf '%s\\n' 'unexpected dummy-name resolution' >&2",
    "  exit 1",
    "fi",
    "nft list table inet fusou_testplay >/dev/null",
    "python3 \"$(dirname -- \"$0\")/deny-target.py\"",
    "",
  ].join("\n");
  const egressProbe = [
    "#!/bin/sh",
    "set -eu",
    "SCRIPT_DIR=$(CDPATH= cd -- \"$(dirname -- \"$0\")\" && pwd)",
    "exec /bin/sh \"$SCRIPT_DIR/check-egress.sh\"",
    "",
  ].join("\n");
  const denyTarget = [
    "import socket",
    "",
    "listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)",
    "listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)",
    "listener.bind((\"127.0.0.7\", 18080))",
    "listener.listen(1)",
    "client = socket.socket(socket.AF_INET, socket.SOCK_STREAM)",
    "client.settimeout(1.0)",
    "try:",
    "    client.connect((\"127.0.0.7\", 18080))",
    "except TimeoutError:",
    "    pass",
    "else:",
    "    raise SystemExit(\"dummy destination unexpectedly accepted a connection\")",
    "finally:",
    "    client.close()",
    "    listener.close()",
    "",
  ].join("\n");
  return {
    "netns/etc/hosts": hosts,
    "netns/etc/nsswitch.conf": nsswitch,
    "netns/etc/resolv.conf": resolv,
    "netns/testplay.nft": firewall,
    "netns/check-egress.sh": egressCheck,
    "netns/run-egress-test.sh": egressProbe,
    "netns/deny-target.py": denyTarget,
  };
}

async function writePrivate(pathname, contents, mode = 0o600) {
  await writeFile(pathname, contents, { mode, flag: "wx" });
  await chmod(pathname, mode);
}

async function hashFiles(profilePath, files) {
  return Object.fromEntries(await Promise.all(Object.keys(files).map(async (relativePath) => {
    const bytes = await readFile(join(profilePath, relativePath));
    return [relativePath, sha256(bytes)];
  })));
}

async function collectCaSymlinks(profilePath, directories) {
  const links = {};
  for (const directory of directories) {
    const relativeDirectory = relative(profilePath, directory);
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (!entry.isSymbolicLink()) continue;
      const relativePath = join(relativeDirectory, entry.name);
      links[relativePath] = await readlink(join(directory, entry.name));
    }
  }
  return links;
}

async function atomicJson(pathname, value) {
  const temporary = `${pathname}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writePrivate(temporary, `${JSON.stringify(value, null, 2)}\n`);
    await rename(temporary, pathname);
    await chmod(pathname, 0o600);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

function statePaths(launchPath) {
  const directory = join(dirname(launchPath), RUN_STATE_DIRECTORY_NAME);
  return { directory, recordPath: join(directory, RUN_RECORD_NAME) };
}

async function readRunRecord(launchPath, { optional = false } = {}) {
  const { directory, recordPath } = statePaths(launchPath);
  const info = await lstat(recordPath).catch((error) => {
    if (optional && error.code === "ENOENT") return null;
    throw error;
  });
  if (!info) return null;
  if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o077) !== 0 ||
      info.uid !== process.getuid()) {
    throw new Error("Testplay active-run record is not a private regular file");
  }
  await privateDirectory(directory, "testplay run-state directory");
  let record;
  try {
    record = JSON.parse(await readFile(recordPath, "utf8"));
  } catch {
    throw new Error("Testplay active-run record is invalid");
  }
  const config = await readLaunchConfig(launchPath);
  if (record.schemaVersion !== 1 || record.launchConfigSha256 !== config.launchConfigSha256 ||
      !/^[0-9a-f-]{36}$/u.test(record.runId ?? "") ||
      !RUN_STAGES.has(record.stage) || !isAbsolute(record.profileDirectory ?? "")) {
    throw new Error("Testplay active-run record does not match the current launch config");
  }
  const profilePath = resolve(record.profileDirectory);
  if (dirname(profilePath) !== TESTPLAY_TEMP_ROOT || !basename(profilePath).startsWith("fusou-tp-")) {
    throw new Error("Testplay run profile is outside its short-lived private temp root");
  }
  await privateDirectory(profilePath, "isolated APP profile");
  const manifestPath = join(profilePath, PROFILE_MANIFEST_NAME);
  await privateFile(manifestPath, "testplay profile manifest");
  const manifestRaw = await readFile(manifestPath);
  if (sha256(manifestRaw) !== record.profileManifestSha256) {
    throw new Error("Testplay profile manifest differs from its active-run record");
  }
  const manifest = JSON.parse(manifestRaw.toString("utf8"));
  if (manifest.schemaVersion !== 1 || manifest.runId !== record.runId ||
      manifest.launchConfigSha256 !== config.launchConfigSha256 ||
      manifest.policyVersion !== 1 || !/^[a-f0-9]{64}$/u.test(manifest.networkPolicySha256 ?? "") ||
      !/^[a-f0-9]{64}$/u.test(manifest.serviceCaBundleSha256 ?? "") ||
      (manifest.appConfigSemanticSha256 !== undefined &&
        !/^[a-f0-9]{64}$/u.test(manifest.appConfigSemanticSha256)) ||
      !manifest.immutableFiles || typeof manifest.immutableFiles !== "object" ||
      Array.isArray(manifest.immutableFiles) ||
      !manifest.immutableSymlinks || typeof manifest.immutableSymlinks !== "object" ||
      Array.isArray(manifest.immutableSymlinks)) {
    throw new Error("Testplay profile manifest is invalid");
  }
  for (const [relativePath, digest] of Object.entries(manifest.immutableFiles ?? {})) {
    if (typeof relativePath !== "string" || relativePath.startsWith("/") ||
        relativePath.split(sep).includes("..") || !/^[a-f0-9]{64}$/u.test(digest)) {
      throw new Error("Testplay profile manifest contains an invalid generated file entry");
    }
    const pathname = join(profilePath, relativePath);
    const fileInfo = await lstat(pathname).catch(() => null);
    if (!fileInfo?.isFile() || fileInfo.isSymbolicLink() ||
        (fileInfo.mode & 0o077) !== 0 || fileInfo.uid !== process.getuid()) {
      throw new Error("Generated testplay isolation input changed after profile creation");
    }
    const bytes = await readFile(pathname);
    if (sha256(bytes) === digest) continue;
    if (relativePath !== APP_CONFIG_PATH || !manifest.appConfigSemanticSha256 ||
        testplayAppConfigSemanticSha256(parse(bytes.toString("utf8"))) !== manifest.appConfigSemanticSha256) {
      throw new Error("Generated testplay isolation input changed after profile creation");
    }
  }
  for (const [relativePath, target] of Object.entries(manifest.immutableSymlinks ?? {})) {
    if (typeof relativePath !== "string" || relativePath.startsWith("/") ||
        relativePath.split(sep).includes("..") || typeof target !== "string" ||
        basename(target) !== target) {
      throw new Error("Testplay profile manifest contains an invalid generated symlink entry");
    }
    const pathname = join(profilePath, relativePath);
    const linkInfo = await lstat(pathname).catch(() => null);
    if (!linkInfo?.isSymbolicLink() || linkInfo.uid !== process.getuid() ||
        await readlink(pathname) !== target) {
      throw new Error("Generated testplay CA index changed after profile creation");
    }
  }
  const expectedNetworkPolicySha256 = sha256(Buffer.from(JSON.stringify(
    Object.fromEntries(Object.entries(manifest.immutableFiles)
      .filter(([pathname]) => pathname.startsWith("netns/"))),
  )));
  if (expectedNetworkPolicySha256 !== manifest.networkPolicySha256) {
    throw new Error("Generated testplay network policy digest is inconsistent");
  }
  return {
    ...record,
    launchPath,
    profileDirectory: profilePath,
    manifest,
    profileManifestSha256: record.profileManifestSha256,
    appData: join(profilePath, "xdg-data/fusou"),
    sessionPath: join(profilePath, "xdg-data/fusou/fusou-auth-session.json"),
    devicePath: join(profilePath, "xdg-data/fusou/fusou-auth-device-key.json"),
    pacStatePath: join(profilePath, "xdg-data/fusou/linux-pac-settings.state"),
    pendingPath: join(profilePath, ".tlsn-testplay-auth-device.pending.json"),
    statePath: join(profilePath, ".tlsn-testplay-auth-device.state.json"),
    authCleanupReceiptPath: join(
      profilePath, ".testplay-records", AUTH_CLEANUP_RECEIPT_NAME,
    ),
    stateDirectory: directory,
    activeRunPath: recordPath,
  };
}

export async function createTestplayRunProfile(launchConfigPath) {
  return withTestplayReleaseLock(resolve(launchConfigPath), () => createTestplayRunProfileLocked(launchConfigPath));
}

async function createTestplayRunProfileLocked(launchConfigPath) {
  const { launchPath, config, launchConfigSha256 } = await readLaunchConfig(launchConfigPath);
  const state = statePaths(launchPath);
  const current = await readRunRecord(launchPath, { optional: true });
  if (current) {
    throw new Error("A testplay profile already exists; resume it or clean it up before creating another");
  }
  const caBundle = await readApprovedServiceCaBundle(launchPath, config.networkIsolation);
  await ensurePrivateDirectory(state.directory, "testplay run-state directory");
  const [templateText, inventoryRaw, approvalRaw] = await Promise.all([
    readFile(CONFIG_TEMPLATE, "utf8"),
    readFile(INVENTORY_PATH),
    readFile(TARGET_APPROVAL_PATH),
  ]);
  const runId = randomUUID();
  const profilePath = await mkdtemp(join(TESTPLAY_TEMP_ROOT, "fusou-tp-"));
  let claimedActiveRun = false;
  try {
    await chmod(profilePath, 0o700);
    await privateDirectory(profilePath, "isolated APP profile");
    if (Buffer.byteLength(profilePath) > 48) {
      throw new Error("Generated testplay profile path is too long for private Unix sockets");
    }
    const directories = [
      "home/Documents", "tmp", "runtime", "xdg-config/dconf/profile", "xdg-data/fusou/user",
      "xdg-data/fusou/certificates", "xdg-cache", "xdg-state", "captures",
      "tlsn-artifacts", "screenshots", "netns/etc", "trust-overlay/etc-ssl-certs",
      "netns/relay-sockets", "trust-overlay/usr-local-share-ca-certificates",
      ".testplay-records",
    ];
    for (const directory of directories) {
      await ensurePrivateDirectory(join(profilePath, directory), "isolated APP profile subdirectory");
    }

    const appConfig = buildIsolatedAppConfig(
      templateText, profilePath, inventoryRaw, approvalRaw, config.app.targetHostname,
    );
    const appConfigPath = join(profilePath, APP_CONFIG_PATH);
    await writePrivate(appConfigPath, appConfig.text);
    await writePrivate(
      join(profilePath, "xdg-config/dconf/profile/fusou"),
      "user-db:user\nsystem-db:local\n",
    );

    await writePrivate(
      join(profilePath, "xdg-config/user-dirs.dirs"),
      'XDG_DOCUMENTS_DIR="$HOME/Documents"\n',
    );

    const networkFiles = buildTestplayNetworkFiles();
    for (const [relativePath, contents] of Object.entries(networkFiles)) {
      const pathname = join(profilePath, relativePath);
      await ensurePrivateDirectory(dirname(pathname), "generated network-policy directory");
      await writePrivate(pathname, contents, relativePath.endsWith(".sh") || relativePath.endsWith(".py")
        ? 0o700 : 0o600);
    }

    const caDirectory = join(profilePath, "trust-overlay/etc-ssl-certs");
    const localCaDirectory = join(profilePath, "trust-overlay/usr-local-share-ca-certificates");
    const bundlePath = join(caDirectory, "ca-certificates.crt");
    await writePrivate(bundlePath, caBundle.raw, 0o400);
    const localCertificatePaths = [];
    for (const [index, certificate] of caBundle.certificates.entries()) {
      const name = `approved-service-ca-${String(index + 1).padStart(3, "0")}.crt`;
      const localPath = join(localCaDirectory, name);
      await writePrivate(localPath, `${certificate.trim()}\n`, 0o400);
      localCertificatePaths.push(localPath);
    }
    for (const directory of [caDirectory, localCaDirectory]) {
      const result = spawnSync("openssl", ["rehash", directory], {
        encoding: "utf8",
        timeout: 10_000,
        env: { PATH: "/usr/bin:/bin" },
      });
      if (result.error || result.status !== 0) {
        throw new Error("Could not index the generated private CA overlay");
      }
    }

    const immutableRelativePaths = [
      APP_CONFIG_PATH,
      "xdg-config/dconf/profile/fusou",
      "xdg-config/user-dirs.dirs",
      ...Object.keys(networkFiles),
      "trust-overlay/etc-ssl-certs/ca-certificates.crt",
      ...localCertificatePaths.map((pathname) => relative(profilePath, pathname)),
    ];
    const immutableFiles = await hashFiles(
      profilePath,
      Object.fromEntries(immutableRelativePaths.map((pathname) => [pathname, true])),
    );
    const immutableSymlinks = await collectCaSymlinks(
      profilePath,
      [caDirectory, localCaDirectory],
    );
    const appConfigSha256 = immutableFiles[APP_CONFIG_PATH];
    const appConfigSemanticSha256 = testplayAppConfigSemanticSha256(parse(appConfig.text));
    const networkPolicySha256 = sha256(Buffer.from(JSON.stringify(
      Object.fromEntries(Object.entries(immutableFiles)
        .filter(([pathname]) => pathname.startsWith("netns/"))),
    )));
    const manifest = {
      schemaVersion: 1,
      policyVersion: 1,
      runId,
      createdAt: new Date().toISOString(),
      launchConfigSha256,
      serviceCaBundlePath: caBundle.path,
      serviceCaBundleSha256: caBundle.sha256,
      appConfigSha256,
      appConfigSemanticSha256,
      targetSha256: sha256(Buffer.from(appConfig.target)),
      networkPolicySha256,
      immutableFiles,
      immutableSymlinks,
    };
    const manifestRaw = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
    await writePrivate(join(profilePath, PROFILE_MANIFEST_NAME), manifestRaw);
    const record = {
      schemaVersion: 1,
      runId,
      createdAt: manifest.createdAt,
      launchConfigSha256,
      profileDirectory: profilePath,
      profileManifestSha256: sha256(manifestRaw),
      stage: "generated",
    };
    try {
      await writePrivate(state.recordPath, `${JSON.stringify(record, null, 2)}\n`);
      claimedActiveRun = true;
    } catch (error) {
      if (error.code === "EEXIST") {
        throw new Error("Another testplay run claimed the active profile; no second run was created");
      }
      throw error;
    }
    return await readRunRecord(launchPath);
  } catch (error) {
    if (claimedActiveRun) {
      const current = await readRunRecord(launchPath, { optional: true }).catch(() => null);
      if (current?.runId === runId) {
        await rm(state.recordPath, { force: true });
      }
    }
    await rm(profilePath, { recursive: true, force: true });
    throw error;
  }
}

export async function readTestplayRunProfile(launchConfigPath, options = {}) {
  const { launchPath } = await readLaunchConfig(launchConfigPath);
  const run = await readRunRecord(launchPath, { optional: true });
  if (!run) throw new Error("No generated testplay profile; run the isolation preflight first");
  if (options.requireNetworkVerified !== false && run.stage !== "network_verified" &&
      run.stage !== "running" && run.stage !== "ended") {
    throw new Error("Testplay profile has not passed the isolated network preflight");
  }
  return run;
}

export async function findTestplayRunProfile(launchConfigPath) {
  const { launchPath } = await readLaunchConfig(launchConfigPath);
  return readRunRecord(launchPath, { optional: true });
}

export async function setTestplayRunStage(launchConfigPath, runId, stage) {
  if (!RUN_STAGES.has(stage)) throw new Error("Invalid testplay run stage");
  const run = await readTestplayRunProfile(launchConfigPath, { requireNetworkVerified: false });
  if (run.runId !== runId) throw new Error("Testplay run identity changed before stage update");
  const record = {
    schemaVersion: 1,
    runId: run.runId,
    createdAt: run.createdAt,
    launchConfigSha256: run.launchConfigSha256,
    profileDirectory: run.profileDirectory,
    profileManifestSha256: run.profileManifestSha256,
    stage,
  };
  await atomicJson(run.activeRunPath, record);
  return { ...run, stage };
}

export async function readTestplayAuthCleanupReceiptForProfile(profileDirectory, runId) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(runId ?? "")) {
    throw new Error("Testplay Auth cleanup receipt run ID is invalid");
  }
  const directory = join(resolve(profileDirectory), ".testplay-records");
  const pathname = join(directory, AUTH_CLEANUP_RECEIPT_NAME);
  const info = await lstat(pathname).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!info) return null;
  await privateDirectory(directory, "testplay execution artifact directory");
  await privateFile(pathname, "testplay Auth cleanup receipt");
  let receipt;
  try {
    receipt = JSON.parse(await readFile(pathname, "utf8"));
  } catch {
    throw new Error("Testplay Auth cleanup receipt is invalid");
  }
  if (receipt.schemaVersion !== 1 || receipt.runId !== runId ||
      receipt.state !== "TESTPLAY_AUTH_DEVICE_CLEANED" ||
      typeof receipt.confirmedAt !== "string" ||
      !Number.isFinite(Date.parse(receipt.confirmedAt))) {
    throw new Error("Testplay Auth cleanup receipt does not match this run");
  }
  return receipt;
}

export async function writeTestplayAuthCleanupReceiptForProfile(profileDirectory, runId) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(runId ?? "")) {
    throw new Error("Testplay Auth cleanup receipt run ID is invalid");
  }
  const profilePath = resolve(profileDirectory);
  await privateDirectory(profilePath, "isolated APP profile");
  const directory = join(profilePath, ".testplay-records");
  try {
    await mkdir(directory, { mode: 0o700 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  await privateDirectory(directory, "testplay execution artifact directory");
  const existing = await readTestplayAuthCleanupReceiptForProfile(profilePath, runId);
  if (existing) return existing;
  const receipt = {
    schemaVersion: 1,
    runId,
    state: "TESTPLAY_AUTH_DEVICE_CLEANED",
    confirmedAt: new Date().toISOString(),
  };
  await atomicJson(join(directory, AUTH_CLEANUP_RECEIPT_NAME), receipt);
  return readTestplayAuthCleanupReceiptForProfile(profilePath, runId);
}

export async function removeTestplayRunProfile(launchConfigPath, runId) {
  const run = await readTestplayRunProfile(launchConfigPath, { requireNetworkVerified: false });
  if (run.runId !== runId) throw new Error("Refusing to remove a different testplay run");
  if (run.stage === "running" || run.stage === "recovery_required") {
    throw new Error("Testplay run is active or requires PAC recovery; profile was preserved");
  }
  for (const pathname of [
    run.pacStatePath,
    run.sessionPath,
    run.devicePath,
    run.pendingPath,
    run.statePath,
  ]) {
    const info = await lstat(pathname).catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (info) {
      throw new Error("Testplay profile still contains PAC or Auth recovery state");
    }
  }
  await verifyPersistedTestplayEvidence({
    launchConfigPath: run.launchPath,
    runId: run.runId,
    profileDirectory: run.profileDirectory,
    allowEmptySource: true,
  });
  const entries = await readdir(run.profileDirectory);
  if (entries.some((entry) => entry.startsWith(".testplay-") &&
    entry !== ".testplay-records")) {
    throw new Error("Testplay profile still contains a live session directory");
  }
  await rm(run.profileDirectory, { recursive: true });
  await rm(run.activeRunPath);
  return { state: "TESTPLAY_PROFILE_REMOVED", runId: run.runId };
}

export function testplayServiceHosts() {
  return SERVICE_HOSTS.map((entry) => [...entry]);
}
