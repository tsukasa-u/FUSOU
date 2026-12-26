import { execFile, spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual, X509Certificate } from "node:crypto";
import { closeSync, createReadStream, lstatSync, openSync, readSync } from "node:fs";
import { createInterface } from "node:readline";
import { chmod, cp, lstat, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { createConnection, createServer } from "node:net";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import tls from "node:tls";
import { parse as parseToml } from "smol-toml";

import { parseOriginInventory, parseTargetApproval } from "../src/origin-trust-contract.mjs";
import {
  persistTestplayEvidence,
  verifyPersistedTestplayEvidence,
} from "./first-testplay-evidence.mjs";
import {
  collectTestplayIndependentEvidence,
  verifyTestplayIndependentEvidence,
} from "./first-testplay-independent-evidence.mjs";
import {
  createTestplayDiagnostics, projectBrowserHttpsDenied, projectGameTunnelDiagnostic, summarizeTestplayOriginJournal,
} from "./first-testplay-diagnostics.mjs";
import { checkConfiguredTestplayDeployment, refreshRuntimeConfig } from "./first-testplay-refresh.mjs";
import { ensureFirstTestplaySigningDelegations } from "./first-testplay-delegation-renewal.mjs";
import { checkNotaryOperationalPreflight } from "./notary-operational-preflight.mjs";
import {
  BROWSER_GAME_URL,
  assertRuntimeConfigCurrent,
  buildApprovedGameHostsFile,
  createAppProxyBridge,
  createHostBrowserHttpsEgressBroker,
  createGameLoopbackRelay,
  createHostGameEgressBroker,
  findInstalledChromiumBinary,
  getAppProxyPortFromPac,
  sendHostBrowserHttpsEgressCommand,
  sendHostGameEgressCommand,
  startIsolatedChromium,
} from "./first-testplay-game-egress.mjs";
import {
  createTestplayRunProfile,
  findTestplayRunProfile,
  readTestplayAuthCleanupReceiptForProfile,
  readTestplayRunProfile,
  removeTestplayRunProfile,
  setTestplayRunStage,
  testplayAppConfigSemanticSha256,
  testplayServiceHosts,
} from "./first-testplay-profile.mjs";

const sha256 = (bytes, encoding = "base64url") =>
  createHash("sha256").update(bytes).digest(encoding);
const hexDigest = /^[0-9a-f]{64}$/u;
const base64Digest = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/u;
const allowedEgressHosts = [
  ["127.0.0.1", "localhost"],
  ["127.0.0.2", "tlsn-verify.fusou.dev"],
  ["127.0.0.3", "tlsn-config.fusou.dev"],
  ["127.0.0.4", "yakmlupdjpgsbxfopjja.supabase.co"],
  ["127.0.0.5", "tlsn-web.fusou.dev"],
];
const ISOLATED_EGRESS_PROBE_TIMEOUT_MS = 90_000;
const ISOLATED_CONTROL_STARTUP_TIMEOUT_MS = 120_000;
const cleanupErrorCodes = new Set([
  "cleanup_game_route",
  "cleanup_app_process",
  "cleanup_pac_state_readback",
  "cleanup_browser_process",
  "cleanup_notary_process",
  "cleanup_relay_process",
  "cleanup_control_socket",
  "cleanup_app_run_directory",
  "cleanup_controller",
  "cleanup_application_end",
  "cleanup_game_egress",
  "cleanup_browser_https_egress",
  "cleanup_session_directory",
  "cleanup_service_broker",
  "cleanup_testplay_profile_state",
]);
const inheritedGuiEnvironmentKeys = new Set([
  "CLUTTER_DISABLE_MIPMAPPED_TEXT", "DCONF_PROFILE", "DESKTOP_SESSION", "DISPLAY",
  "EGL_PLATFORM", "GDK_BACKEND", "GDMSESSION", "GIO_LAUNCHED_DESKTOP_FILE",
  "GNOME_DESKTOP_SESSION_ID", "GNOME_SHELL_SESSION_MODE", "GTK_MODULES",
  "HOME", "LANG", "LANGUAGE", "LOGNAME", "PATH", "QT_ACCESSIBILITY",
  "QT_IM_MODULE", "SHELL", "USER", "WAYLAND_DISPLAY", "XAUTHORITY", "XDG_CACHE_HOME",
  "XDG_CONFIG_DIRS", "XDG_CONFIG_HOME", "XDG_CURRENT_DESKTOP", "XDG_DATA_DIRS",
  "XDG_DATA_HOME", "XDG_MENU_PREFIX", "XDG_RUNTIME_DIR", "XDG_SESSION_CLASS",
  "XDG_SESSION_DESKTOP", "XDG_SESSION_ID", "XDG_SESSION_TYPE", "XMODIFIERS",
]);
const defaultLaunchConfig = fileURLToPath(new URL("../../../.tlsn-testplay/launch.json", import.meta.url));
const repositoryRoot = resolve(dirname(defaultLaunchConfig), "..");
const authDeviceCli = fileURLToPath(new URL(
  "../../FUSOU-WEB/scripts/tlsn-testplay-auth-device.mjs",
  import.meta.url,
));

class TestplayCleanupError extends Error {
  constructor(code, cause) {
    if (!cleanupErrorCodes.has(code)) throw new Error("Invalid testplay cleanup diagnostic code");
    super(`Testplay cleanup failed at ${code}`, { cause });
    this.name = "TestplayCleanupError";
    this.code = code;
  }
}

async function cleanupStep(code, operation) {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof TestplayCleanupError) throw error;
    throw new TestplayCleanupError(code, error);
  }
}

function throwCleanupFailures(prefix, failures) {
  if (!failures.length) return;
  const codes = [...new Set(failures.map((error) =>
    cleanupErrorCodes.has(error?.code) ? error.code : "cleanup_controller"))];
  throw new Error(`${prefix}: ${codes.join(", ")}`, { cause: failures[0] });
}

function createSingleFlight(operation) {
  let pending;
  return (...args) => {
    if (pending) return pending;
    const current = Promise.resolve().then(() => operation(...args));
    pending = current;
    current.then(
      () => { if (pending === current) pending = undefined; },
      () => { if (pending === current) pending = undefined; },
    );
    return current;
  };
}

export function createAppShutdownController({
  closeGameRoute,
  stopApp,
  assertPacRestored,
  setPhase = () => {},
  onComplete = () => {},
}) {
  let failure;
  let completed = false;
  const stop = createSingleFlight(async () => {
    if (completed) return { state: "ENDED" };
    if (failure) throw failure;
    setPhase("STOPPING");
    try {
      await cleanupStep("cleanup_game_route", closeGameRoute);
      await cleanupStep("cleanup_app_process", stopApp);
      await cleanupStep("cleanup_pac_state_readback", assertPacRestored);
    } catch (error) {
      failure = error instanceof TestplayCleanupError
        ? error
        : new TestplayCleanupError("cleanup_app_process", error);
      setPhase("STOP_FAILED");
      throw failure;
    }
    completed = true;
    setPhase("ENDED");
    onComplete();
    return { state: "ENDED" };
  });
  return {
    stop,
    get failure() { return failure; },
    get completed() { return completed; },
  };
}

function sha256File(path, encoding = "hex") {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(path);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.once("error", reject);
    stream.once("end", () => resolve(hash.digest(encoding)));
  });
}

async function launcherSourceMetadata() {
  const sourcePath = fileURLToPath(import.meta.url);
  const sourceDirectory = dirname(sourcePath);
  const revision = spawnSync("git", ["-C", sourceDirectory, "rev-parse", "HEAD"], {
    encoding: "utf8",
    timeout: 5_000,
  });
  const status = spawnSync("git", [
    "-C", sourceDirectory, "status", "--porcelain", "--", basename(sourcePath),
  ], {
    encoding: "utf8",
    timeout: 5_000,
  });
  const commitSha = revision.status === 0 && /^[a-f0-9]{40}\s*$/u.test(revision.stdout)
    ? revision.stdout.trim()
    : null;
  return {
    commitSha,
    sourceSha256: await sha256File(sourcePath),
    sourceFileClean: status.status === 0 ? status.stdout.trim() === "" : null,
  };
}

export async function persistExecutionArtifacts(profile, publication, launcher, appSha256, notarySha256) {
  const directory = join(profile, ".testplay-records");
  await mkdir(directory, { mode: 0o700, recursive: true });
  await privateDirectory(directory, "testplay execution artifact directory");
  const observedAt = new Date().toISOString();
  const record = {
    schemaVersion: 1,
    observedAt,
    launcherCommitSha: launcher.commitSha,
    launcherSourceSha256: launcher.sourceSha256,
    launcherSourceFileClean: launcher.sourceFileClean,
    appExecutableSha256: appSha256,
    notaryExecutableSha256: notarySha256,
    runtimeConfigEpoch: publication.epoch,
  };
  const fileName = `${observedAt.replace(/[-:.]/gu, "")}-${process.pid}-${randomBytes(8).toString("hex")}.json`;
  await writeFile(join(directory, fileName), `${JSON.stringify(record, null, 2)}\n`, {
    mode: 0o600,
    flag: "wx",
  });
  console.log(JSON.stringify({
    event: "testplay_execution_artifacts_verified",
    launcherCommitSha: record.launcherCommitSha,
    launcherSourceFileClean: record.launcherSourceFileClean,
    appExecutableSha256: record.appExecutableSha256,
    notaryExecutableSha256: record.notaryExecutableSha256,
    runtimeConfigEpoch: record.runtimeConfigEpoch,
    recordStoredPrivately: true,
  }));
}

function canonicalLaunchConfigFromGit() {
  const result = spawnSync("git", [
    "rev-parse", "--path-format=absolute", "--git-common-dir",
  ], {
    cwd: repositoryRoot,
    encoding: "utf8",
    timeout: 5_000,
  });
  if (result.error || result.status !== 0 || !isAbsolute(result.stdout.trim())) {
    throw new Error(
      "Could not locate the canonical testplay configuration from Git metadata; provide its absolute path",
    );
  }
  const canonical = join(dirname(result.stdout.trim()), ".tlsn-testplay", "launch.json");
  try {
    lstatSync(canonical);
    return canonical;
  } catch (error) {
    if (error.code === "ENOENT") return defaultLaunchConfig;
    throw error;
  }
}

export function resolveTestplayLaunchConfig(path, environmentPath, resolveCanonical = canonicalLaunchConfigFromGit) {
  return resolve(path || environmentPath || resolveCanonical());
}

function pathInput(value, label) {
  if (typeof value !== "string" || !value || value.includes("\0")) {
    throw new Error(`Missing ${label} path`);
  }
  return value;
}

async function file(path, label, { privateFile = false } = {}) {
  const info = await lstat(path).catch(() => null);
  if (!info?.isFile() || (privateFile && ((info.mode & 0o077) || info.uid !== process.getuid()))) {
    throw new Error(`Missing or invalid ${label}`);
  }
  return path;
}

async function readJson(path, label, options) {
  try {
    return JSON.parse(await readFile(await file(path, label, options), "utf8"));
  } catch {
    throw new Error(`Missing or invalid ${label}`);
  }
}

async function verifyDigest(path, digest, encoding, label) {
  const format = encoding === "hex" ? hexDigest : base64Digest;
  if (!format.test(digest ?? "")) throw new Error(`Missing approved ${label} SHA-256`);
  const actual = await sha256File(await file(path, label), encoding);
  if (actual !== digest) {
    throw new Error(`${label} differs from the approved SHA-256`);
  }
  return actual;
}

export async function verifyDedicatedServiceTls({
  caBundlePath,
  caBundleSha256,
  tlsConnect = tls.connect,
  timeoutMs = 10_000,
} = {}) {
  return verifyDedicatedServiceTlsEndpoints({
    services: testplayServiceHosts().slice(1).map(([, host]) => ({ address: host, host })),
    caBundlePath,
    caBundleSha256,
    tlsConnect,
    timeoutMs,
  });
}

export async function verifyDedicatedServiceTlsThroughRelay({
  caBundlePath,
  caBundleSha256,
  tlsConnect = tls.connect,
  timeoutMs = 10_000,
} = {}) {
  return verifyDedicatedServiceTlsEndpoints({
    services: allowedEgressHosts.slice(1).map(([address, host]) => ({ address, host })),
    caBundlePath,
    caBundleSha256,
    tlsConnect,
    timeoutMs,
  });
}

async function verifyDedicatedServiceTlsEndpoints({
  services,
  caBundlePath,
  caBundleSha256,
  tlsConnect,
  timeoutMs,
}) {
  if (typeof tlsConnect !== "function" || !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 1 || !hexDigest.test(caBundleSha256 ?? "") ||
      !Array.isArray(services) || services.length !== 4) {
    throw new Error("Invalid dedicated-service TLS verification input");
  }
  const caBytes = await readFile(await file(
    pathInput(caBundlePath, "approved dedicated-service CA bundle"),
    "approved dedicated-service CA bundle",
  ));
  if (createHash("sha256").update(caBytes).digest("hex") !== caBundleSha256) {
    throw new Error("Approved dedicated-service CA bundle differs from its SHA-256");
  }

  const results = [];
  for (const { address, host } of services) {
    const result = await new Promise((resolve, reject) => {
      const socket = tlsConnect({
        host: address,
        port: 443,
        servername: host,
        ca: caBytes,
        rejectUnauthorized: true,
        minVersion: "TLSv1.2",
      });
      let settled = false;
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        socket.setTimeout(0);
        socket.destroy();
        if (error) reject(error);
        else resolve(value);
      };
      socket.setTimeout(timeoutMs, () =>
        finish(new Error(`Dedicated-service TLS timed out for ${host}`)));
      socket.once("error", (error) => finish(
        new Error(`Dedicated-service TLS failed for ${host} (${error.code ?? "connection error"})`, {
          cause: error,
        }),
      ));
      socket.once("secureConnect", () => {
        const peer = socket.getPeerCertificate(true);
        if (!socket.authorized || !Buffer.isBuffer(peer?.raw)) {
          finish(new Error(`Dedicated-service TLS was not authorized for ${host}`));
          return;
        }
        finish(undefined, {
          host,
          certificateSha256: createHash("sha256").update(peer.raw).digest("hex"),
        });
      });
    });
    results.push(result);
  }
  return results;
}

function canonicalLoopback(config) {
  const port = /^127\.0\.0\.1:([1-9][0-9]{0,4})$/u.exec(config.listen)?.[1];
  if (!port || Number(port) > 65535 || config.public?.endpoint !== config.listen) {
    throw new Error("Notary listen and public endpoint must match on IPv4 loopback");
  }
  return port;
}

async function privateDirectory(path, label) {
  const info = await stat(path).catch(() => null);
  if (!info?.isDirectory() || (info.mode & 0o077) || info.uid !== process.getuid() ||
      await realpath(path) !== path) {
    throw new Error(`Missing or invalid ${label}; use a dedicated 0700 directory without symlinks`);
  }
}

export function assertApprovedTestplayTarget(configuredHost, inputs) {
  const inventoryRaw = Buffer.from(inputs.origin_inventory_raw);
  const approvalRaw = Buffer.from(inputs.target_approval_raw);
  const approval = parseTargetApproval(
    approvalRaw.toString("utf8"), parseOriginInventory(inventoryRaw), sha256(inventoryRaw),
  );
  if (!approval.targets.includes(configuredHost)) {
    throw new Error("The APP Auto Listen host is outside signed Target Approval");
  }
}

export function isTestplayAppConfigSafe(loaded) {
  const target = loaded.app?.connect_kc_server?.kc_server_name;
  return typeof target === "string" && target.length > 0 &&
    loaded.proxy?.tlsn?.enabled === true &&
    loaded.proxy.tlsn.candidate_capture_enabled === true &&
    loaded.proxy.capture_enabled === false &&
    loaded.proxy.allow_save_api_requests === false &&
    loaded.proxy.allow_save_api_responses === false &&
    loaded.proxy.allow_save_resources === false &&
    loaded.proxy.allow_save_main_js_local === false &&
    loaded.proxy.pac?.use_custom_pac === false &&
    loaded.app?.auth?.allow_anonymous_auth_bootstrap === false &&
    loaded.app?.auth?.allow_pending_upload_retry === false &&
    loaded.app?.auth?.deny_auth === false &&
    loaded.app?.autostart?.enable === false &&
    loaded.app?.browser?.url === "about:blank" &&
    loaded.app?.database?.allow_data_to_cloud === false &&
    loaded.app.database.allow_data_to_shared_cloud === false &&
    loaded.app.database.allow_data_to_local === false &&
    loaded.app?.asset_sync?.enable === false &&
    loaded.app.asset_sync.asset_upload_enable === false &&
    loaded.app?.discord?.enable_discord_integration === false &&
    ["quest_tree_sender", "ship_growth_sender", "soku_speed_sender", "remodel_sender"]
      .every((name) => loaded.app?.[name]?.enable === false);
}

function configRows(text) {
  return text.split(/\r?\n/u)
    .map((line) => line.split("#", 1)[0].trim().split(/\s+/u).filter(Boolean))
    .filter((row) => row.length > 0);
}

export function assertStaticEgressConfiguration(hostsText, nsswitchText, resolvText, target) {
  const normalize = (rows) => rows.map((row) => row.join("\0")).sort();
  if (JSON.stringify(normalize(configRows(hostsText))) !==
      JSON.stringify(normalize(allowedEgressHosts)) ||
      allowedEgressHosts.some(([, host]) => host === target)) {
    throw new Error("Isolated hosts file differs from the dedicated service allowlist");
  }
  const hostSources = configRows(nsswitchText).filter(([key]) => key === "hosts:");
  if (hostSources.length !== 1 || hostSources[0].join(" ") !== "hosts: files") {
    throw new Error("Isolated host lookups must use only the static hosts file");
  }
  if (configRows(resolvText).some(([key]) => key === "nameserver")) {
    throw new Error("Isolated resolver must not configure DNS");
  }
}

export function buildTestplayChildEnvironment(source, additions = {}) {
  const env = { PATH: "/usr/bin:/bin" };
  for (const [key, value] of Object.entries(source)) {
    if (inheritedGuiEnvironmentKeys.has(key) || key.startsWith("LC_")) env[key] = value;
  }
  return { ...env, ...additions, PATH: "/usr/bin:/bin" };
}

export function buildTestplayAuthDeviceEnvironment(source) {
  const env = { ...source };
  delete env.SUPABASE_ACCESS_TOKEN;
  delete env.SUPABASE_DB_PASSWORD;
  return env;
}

export function buildIsolatedSystemCommandEnvironment(source) {
  const env = buildTestplayChildEnvironment(source);
  return { ...env, PATH: `${env.PATH}:/usr/sbin:/sbin` };
}

function commandAvailabilityCheck(commands) {
  return `for utility in ${commands.join(" ")}; do command -v "$utility" >/dev/null || { printf 'missing required command: %s\\n' "$utility" >&2; exit 127; }; done`;
}

function buildServiceEnvironment(source, additions = {}) {
  const env = { PATH: "/usr/bin:/bin" };
  if (source.LANG) env.LANG = source.LANG;
  for (const [key, value] of Object.entries(source)) {
    if (key.startsWith("LC_")) env[key] = value;
  }
  return { ...env, ...additions, PATH: "/usr/bin:/bin" };
}

export function testplayInputFingerprint(input) {
  return sha256(JSON.stringify([
    input.launchConfigSha256,
    input.appConfigSha256,
    input.target,
    input.runProfile?.runId,
    input.runProfile?.profileManifestSha256,
    input.network?.networkPolicySha256,
  ]), "hex");
}

export function requireInteractiveTerminal(stdin = process.stdin, stdout = process.stdout) {
  if (!stdin?.isTTY || !stdout?.isTTY) {
    throw new Error("Interactive testplay requires a terminal; no Runtime Config was published");
  }
}

export function assertTestplayHostPrerequisites({
  environment = process.env,
  commandImpl = command,
  requireTerminal = requireInteractiveTerminal,
} = {}) {
  requireTerminal();
  if (!environment.DISPLAY && !environment.WAYLAND_DISPLAY) {
    throw new Error("Run testplay from the dedicated Linux desktop session");
  }
  commandImpl("bash", ["-c", commandAvailabilityCheck([
    "unshare", "ss", "dbus-run-session", "dbus-update-activation-environment", "ps",
    "mount", "findmnt", "ip", "nft", "curl", "openssl", "python3",
  ])], "Linux launcher dependency check", {
    env: buildIsolatedSystemCommandEnvironment(environment),
    includeOutput: true,
  });
}

export function acceptOperatorCommand(actual, expected) {
  if (actual === "END") return false;
  if (actual !== expected) throw new Error(`Operator must explicitly enter ${expected} or END`);
  return true;
}

export async function readActivePacState(path) {
  const info = await lstat(path).catch(() => null);
  if (!info?.isFile() || info.uid !== process.getuid() || (info.mode & 0o077) !== 0) {
    throw new Error("APP PAC apply state is not present as a private isolated-profile file");
  }
  const raw = await readFile(path);
  const entries = new Map(raw.toString("utf8").split(/\r?\n/u)
    .filter(Boolean).map((line) => {
      const separator = line.indexOf("=");
      return separator < 0 ? ["", ""] : [line.slice(0, separator), line.slice(separator + 1)];
    }));
  if (entries.get("version") !== "1" || entries.get("phase") !== "active" ||
      !["gnome", "kde"].includes(entries.get("backend")) ||
      !entries.get("applied_mode") || !entries.get("applied_url")) {
    throw new Error("APP PAC apply state is not verified active");
  }
  return sha256(raw, "hex");
}

export async function assertPacStateAbsent(path) {
  const info = await lstat(path).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (info) throw new Error("Isolated APP PAC recovery state remains after shutdown");
}

export function createRouteStartGuard() {
  let state = "READY";
  let generation = 0;
  return {
    begin() {
      if (state !== "READY") throw new Error("Approved game route is no longer startable");
      state = "STARTING";
      generation += 1;
      return generation;
    },
    isCurrent(attempt) {
      return state === "STARTING" && generation === attempt;
    },
    assertCurrent(attempt) {
      if (!this.isCurrent(attempt)) throw new Error("Approved game route start was cancelled");
    },
    activate(attempt) {
      this.assertCurrent(attempt);
      state = "ACTIVE";
    },
    close() {
      state = "CLOSED";
      generation += 1;
    },
  };
}

export async function acquireCurrentRouteResource(guard, attempt, create) {
  const resource = await create();
  try {
    guard.assertCurrent(attempt);
  } catch (error) {
    await resource.close();
    throw error;
  }
  return resource;
}

export function readOperatorCommand(
  prompt,
  failureSignals = [],
  input = process.stdin,
  output = process.stdout,
) {
  const terminal = createInterface({ input, output, terminal: Boolean(input.isTTY && output.isTTY) });
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      terminal.close();
      if (error) reject(error);
      else resolve(value);
    };
    terminal.once("line", (line) => finish(undefined, line.trim()));
    terminal.once("close", () => finish(new Error("Interactive testplay was cancelled at terminal EOF")));
    terminal.once("SIGINT", () => finish(new Error("Interactive testplay was cancelled")));
    for (const failure of failureSignals) {
      void failure.then((reason) => finish(new Error(reason)));
    }
    terminal.setPrompt(prompt);
    terminal.prompt();
  });
}

function tokenMatches(expected, actual) {
  if (typeof actual !== "string" || actual.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(expected), Buffer.from(actual));
}

async function createIsolatedControlServer(socketPath, token, handler) {
  const server = createServer((socket) => {
    socket.on("error", () => {});
    let pending = "";
    socket.on("data", (chunk) => {
      pending += chunk.toString("utf8");
      if (Buffer.byteLength(pending) > 8192) {
        socket.destroy();
        return;
      }
      const newline = pending.indexOf("\n");
      if (newline < 0) return;
      const line = pending.slice(0, newline);
      pending = "";
      void (async () => {
        let request;
        try {
          request = JSON.parse(line);
        } catch {
          socket.end('{"ok":false,"error":"invalid_request"}\n');
          return;
        }
        if (!tokenMatches(token, request?.token)) {
          socket.end('{"ok":false,"error":"unauthorized"}\n');
          return;
        }
        try {
          const result = await handler(request);
          socket.end(`${JSON.stringify({ ok: true, ...result })}\n`);
        } catch (error) {
          const code = cleanupErrorCodes.has(error?.code) ? error.code : "operation_rejected";
          socket.end(`${JSON.stringify({ ok: false, error: code })}\n`);
        }
      })();
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  await chmod(socketPath, 0o600);
  return {
    server,
    async close() {
      if (server.listening) {
        await new Promise((resolve, reject) => {
          server.close((error) => error ? reject(error) : resolve());
        });
      }
      const info = await lstat(socketPath).catch((error) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      if (info) {
        if (!info.isSocket() || info.uid !== process.getuid() || (info.mode & 0o077) !== 0) {
          throw new Error("Isolated control socket changed ownership or type");
        }
        await rm(socketPath);
      }
    },
  };
}

async function readAppReadiness(appPidFile, appBusFile, appEnvironment, target) {
  const pid = (await readFile(appPidFile, "utf8")).trim();
  const bus = (await readFile(appBusFile, "utf8")).trim();
  const observer = fileURLToPath(new URL("./first-testplay-readiness.py", import.meta.url));
  if (!/^[1-9][0-9]*$/u.test(pid) || !/^unix:[^\r\n]+$/u.test(bus)) {
    throw new Error("Private APP accessibility context is invalid");
  }
  return new Promise((resolve) => {
    execFile("/usr/bin/python3", [observer, pid, ...(target ? ["--prepare", target] : [])], {
      env: { ...appEnvironment, DBUS_SESSION_BUS_ADDRESS: bus },
      timeout: 15_000,
      maxBuffer: 4096,
    }, (error, stdout) => {
      try {
        if (error) throw error;
        const result = JSON.parse(stdout);
        if (["APP_READINESS_READBACK", "APP_READINESS_UNAVAILABLE", "APP_PROXY_START_REQUESTED"].includes(result.state)) {
          resolve(result);
          return;
        }
      } catch {
        // Only bounded, structured output may leave the isolated app bus.
      }
      resolve({ state: "APP_READINESS_UNAVAILABLE", code: "accessibility_helper_failed" });
    });
  });
}

function sendIsolatedControl(socketPath, token, action, details = {}) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    let response = "";
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (error) reject(error);
      else resolve(value);
    };
    socket.setEncoding("utf8");
    socket.setTimeout(30_000, () => finish(new Error("Isolated controller response timed out")));
    socket.once("error", (error) => finish(error));
    socket.once("connect", () => socket.write(`${JSON.stringify({ action, token, ...details })}\n`));
    socket.on("data", (chunk) => {
      response += chunk;
      if (Buffer.byteLength(response) > 8192) {
        finish(new Error("Invalid isolated controller response"));
        return;
      }
      const newline = response.indexOf("\n");
      if (newline < 0) return;
      let value;
      try {
        value = JSON.parse(response.slice(0, newline));
      } catch {
        finish(new Error("Invalid isolated controller response"));
        return;
      }
      if (!value.ok) {
        const code = cleanupErrorCodes.has(value.error) ? value.error : "operation_rejected";
        finish(new Error(`Isolated controller rejected ${action} (${code})`));
        return;
      }
      finish(undefined, value);
    });
  });
}

async function loadLaunchInputs(configPath, {
  requireAuth = true,
  requireNetworkVerified = true,
} = {}) {
  const at = (value, label) => resolve(dirname(configPath), pathInput(value, label));
  const label = configPath === defaultLaunchConfig
    ? ".tlsn-testplay/launch.json (see tlsn-testplay.example.json)"
    : "testplay launch configuration";
  const config = await readJson(configPath, label, { privateFile: true });
  const launchConfigSha256 = sha256(await readFile(configPath), "hex");
  const { notary, app } = config;
  if (config.schemaVersion !== 1 || !notary || !app) throw new Error("Invalid testplay launch configuration");
  const runProfile = await readTestplayRunProfile(configPath, { requireNetworkVerified });
  if (runProfile.launchConfigSha256 !== launchConfigSha256) {
    throw new Error("Testplay profile was generated from a different launch configuration");
  }

  const notaryBinary = at(notary.binary, "Notary binary");
  const notaryConfig = at(notary.config, "Notary private configuration");
  const localNotary = await readJson(notaryConfig, "Notary private configuration", { privateFile: true });
  const port = canonicalLoopback(localNotary);
  const notaryBinarySha256 = await verifyDigest(
    notaryBinary, notary.binarySha256, "hex", "Notary binary",
  );
  if (!isAbsolute(localNotary.origin_trust_anchor_der ?? "") || !isAbsolute(localNotary.ledger_directory ?? "")) {
    throw new Error("Notary anchor and ledger paths must be absolute");
  }
  const originAnchor = { path: localNotary.origin_trust_anchor_der, sha256: notary.anchorSha256 };
  await verifyDigest(originAnchor.path, originAnchor.sha256, "hex", "Notary Web PKI anchor DER");
  const ledger = resolve(localNotary.ledger_directory);
  await privateDirectory(ledger, "initialized Notary ledger");
  for (const name of ["instance.lock", "ledger.json", "ledger.lock"]) {
    await file(join(ledger, name), "initialized Notary ledger state", { privateFile: true });
  }

  const approvalDir = at(notary.approvalDirectory, "Notary approval directory");
  const registration = join(approvalDir, "notary-registration.json");
  await verifyDigest(registration, notary.registrationSha256, "base64url", "Notary registration");
  const trust = await readJson(join(approvalDir, "runtime-config-trust.json"), "independent Runtime Config trust");
  if (!trust.trusted_signer || !trust.policy || Object.hasOwn(trust.policy, "now_ms")) {
    throw new Error("Invalid independently approved Runtime Config trust policy");
  }
  const sessionRegistry = at(notary.sessionRegistry, "Session Authority registry");
  const notaryPublicConfigRaw = command(notaryBinary, ["export-public", notaryConfig], "Notary export-public");

  const appBinary = at(app.binary, "approved APP binary");
  const appBinarySha256 = await verifyDigest(appBinary, app.binarySha256, "hex", "APP binary");
  const bootstrap = JSON.parse(command(appBinary, ["--tlsn-compiled-bootstrap"], "APP Bootstrap report"));
  if (!bootstrap.tlsn_production_feature || !bootstrap.custom_protocol_feature ||
      bootstrap.runtime_config_bootstrap?.manifest_url !== trust.policy.manifest_url ||
      bootstrap.runtime_config_bootstrap?.signer_key_id !== trust.trusted_signer.key_id ||
      bootstrap.runtime_config_bootstrap?.signer_public_key_spki !== trust.trusted_signer.public_key_spki) {
    throw new Error("APP embedded Bootstrap differs from the separately approved Notary trust input");
  }
  const profile = runProfile.profileDirectory;
  const home = join(profile, "home");
  const xdgData = join(profile, "xdg-data");
  const xdgConfig = join(profile, "xdg-config");
  const xdgCache = join(profile, "xdg-cache");
  const xdgState = join(profile, "xdg-state");
  for (const path of [home, xdgData, xdgConfig, xdgCache, xdgState]) {
    await privateDirectory(path, "isolated APP profile subdirectory");
  }
  const dconfProfile = join(xdgConfig, "dconf/profile/fusou");
  await file(dconfProfile, "isolated DConf profile");
  const networkConfig = config.networkIsolation;
  if (!networkConfig || typeof networkConfig !== "object") {
    throw new Error("Missing isolated network configuration");
  }
  if (networkConfig.serviceCaBundleSha256 !== runProfile.manifest.serviceCaBundleSha256) {
    throw new Error("Approved dedicated-service CA bundle changed after profile generation");
  }
  const serviceCaBundle = at(
    networkConfig.serviceCaBundlePath, "approved dedicated-service CA bundle",
  );
  await verifyDigest(
    serviceCaBundle, networkConfig.serviceCaBundleSha256, "hex",
    "approved dedicated-service CA bundle",
  );
  const namespaceDirectory = join(profile, "netns");
  const trustOverlayDirectory = join(profile, "trust-overlay");
  for (const [path, name] of [
    [namespaceDirectory, "isolated network policy directory"],
    [trustOverlayDirectory, "isolated CA overlay directory"],
  ]) {
    if (!path.startsWith(profile + sep) || await realpath(path).catch(() => null) !== path) {
      throw new Error(`${name} must be a real path inside the isolated APP profile`);
    }
  }
  const hostBrokerScript = at(networkConfig.hostBrokerScript, "host-side egress broker");
  const loopbackRelayBinary = at(networkConfig.loopbackRelayBinary, "isolated loopback relay");
  const hostSocketDirectory = join(dirname(hostBrokerScript), "allowed-egress");
  await privateDirectory(hostSocketDirectory, "host-side egress socket directory");
  const relaySocketDirectory = join(namespaceDirectory, "relay-sockets");
  await privateDirectory(relaySocketDirectory, "isolated relay socket mountpoint");
  await verifyDigest(hostBrokerScript, networkConfig.hostBrokerSha256, "hex", "host-side egress broker");
  await verifyDigest(loopbackRelayBinary, networkConfig.loopbackRelaySha256, "hex", "isolated loopback relay");
  const egressProbeScript = join(namespaceDirectory, "run-egress-test.sh");
  const egressCheckScript = join(namespaceDirectory, "check-egress.sh");
  const denyTargetScript = join(namespaceDirectory, "deny-target.py");
  const firewallFile = join(namespaceDirectory, "testplay.nft");
  for (const [pathname, label] of [
    [egressProbeScript, "generated isolated egress probe"],
    [egressCheckScript, "generated isolated egress check"],
    [denyTargetScript, "generated isolated deny target"],
    [firewallFile, "generated isolated firewall policy"],
  ]) {
    await file(pathname, label);
  }
  const trustOverlayCertificates = join(trustOverlayDirectory, "etc-ssl-certs");
  const trustOverlayLocalCertificates = join(trustOverlayDirectory, "usr-local-share-ca-certificates");
  for (const path of [trustOverlayCertificates, trustOverlayLocalCertificates]) {
    const info = await stat(path).catch(() => null);
    if (!info?.isDirectory() || await realpath(path) !== path ||
        !path.startsWith(profile + sep)) {
      throw new Error("Isolated CA overlays must be real directories inside the APP profile");
    }
  }
  const appData = join(xdgData, "fusou");
  const appConfig = join(appData, "user", "configs.toml");
  if (await realpath(appConfig).catch(() => null) !== appConfig) {
    throw new Error("Missing isolated APP configuration or a path contains a symlink");
  }
  const appConfigRaw = await readFile(await file(appConfig, "isolated APP configuration"));
  const loaded = parseToml(appConfigRaw.toString("utf8"));
  const sealedAppConfigSha256 = runProfile.manifest.appConfigSemanticSha256;
  const appConfigSha256 = sealedAppConfigSha256
    ? testplayAppConfigSemanticSha256(loaded)
    : sha256(appConfigRaw, "hex");
  if (appConfigSha256 !== (sealedAppConfigSha256 ?? runProfile.manifest.appConfigSha256)) {
    throw new Error("Isolated APP configuration differs from its generated profile settings");
  }
  const target = loaded.app?.connect_kc_server?.kc_server_name;
  if (!isTestplayAppConfigSafe(loaded)) {
    throw new Error("Isolated APP must use Auto Listen, TLSN capture, dedicated Auth and no upload retry or autostart");
  }
  const hostsFile = join(namespaceDirectory, "etc/hosts");
  const nsswitchFile = join(namespaceDirectory, "etc/nsswitch.conf");
  const resolvFile = join(namespaceDirectory, "etc/resolv.conf");
  assertStaticEgressConfiguration(
    await readFile(await file(hostsFile, "isolated hosts allowlist"), "utf8"),
    await readFile(await file(nsswitchFile, "isolated NSS configuration"), "utf8"),
    await readFile(await file(resolvFile, "isolated resolver configuration"), "utf8"),
    target,
  );
  for (const path of [loaded.proxy.capture_output_path, loaded.proxy.tlsn.artifact_output_path]) {
    if (typeof path !== "string" || !isAbsolute(path) || !resolve(path).startsWith(profile + sep)) {
      throw new Error("APP capture output paths must be inside the isolated profile");
    }
    await privateDirectory(resolve(path), "isolated capture output directory");
  }
  if (requireAuth) {
    const auth = await readJson(
      join(appData, "fusou-auth-session.json"),
      "dedicated APP Auth session",
      { privateFile: true },
    );
    const device = await readJson(
      join(appData, "fusou-auth-device-key.json"),
      "registered APP device key",
      { privateFile: true },
    );
    if (!auth?.access_token || !auth?.refresh_token ||
        !device?.device_id || !device.public_key || !device.secret_key) {
      throw new Error("Prepare a current dedicated Auth session and registered device before launch");
    }
  }
  const limits = {
    FUSOU_TLSN_EXCHANGE_TIMEOUT_MS: app.exchangeTimeoutMs,
    FUSOU_TLSN_CLEANUP_TIMEOUT_MS: app.cleanupTimeoutMs,
    FUSOU_TLSN_MAX_NOTARY_ATTESTATION_BYTES: app.maxNotaryAttestationBytes,
  };
  for (const [key, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value < 1) throw new Error(`Missing approved APP limit ${key}`);
    limits[key] = String(value);
  }
  return {
    runtimeConfig: at(config.runtimeConfig, "Runtime Config refresh"),
    appBinary, appBinarySha256, profile, target, port, notaryBinary, notaryBinarySha256,
    notaryConfig, originAnchor, trust,
    notaryPublicConfigRaw, approvedRegistrationSha256: notary.registrationSha256,
    registrationRaw: await readFile(registration),
    sessionRegistryRaw: await readFile(await file(sessionRegistry, "Session Authority registry")),
    network: {
      hostBrokerScript, hostSocketDirectory, loopbackRelayBinary, namespaceDirectory,
      relaySocketDirectory,
      trustOverlayCertificates, trustOverlayLocalCertificates, egressProbeScript,
      serviceCaBundlePath: serviceCaBundle,
      serviceCaBundleSha256: networkConfig.serviceCaBundleSha256,
      hostsFile, nsswitchFile, resolvFile, firewallFile,
      networkPolicySha256: runProfile.manifest.networkPolicySha256,
    },
    runProfile,
    appData,
    pacStateFile: join(appData, "linux-pac-settings.state"),
    launchConfigSha256,
    appConfigSha256,
    appEnv: {
      ...buildTestplayChildEnvironment(process.env),
      ...limits, HOME: home, DCONF_PROFILE: dconfProfile, XDG_DATA_HOME: xdgData,
      XDG_CONFIG_HOME: xdgConfig, XDG_CACHE_HOME: xdgCache, XDG_STATE_HOME: xdgState,
      XDG_RUNTIME_DIR: join(profile, "runtime"),
      TMPDIR: join(profile, "tmp"),
    },
  };
}

function command(binary, args, label, { input, timeout = 8_000, env, includeOutput = false } = {}) {
  const result = spawnSync(binary, args, {
    input,
    timeout,
    maxBuffer: 65_536,
    env: env ?? buildIsolatedSystemCommandEnvironment(process.env),
  });
  if (result.error || result.status !== 0) {
    const output = includeOutput
      ? [result.error?.message, result.stdout?.toString("utf8"), result.stderr?.toString("utf8")]
        .filter(Boolean).join("\n").trim().split(/\r?\n/u).slice(-8).join("; ").slice(0, 1_500)
      : "";
    throw new Error(`${label} failed${output ? `: ${output}` : ""}`);
  }
  return result.stdout;
}

export function startProcess(binary, args, env, stdio = "inherit") {
  const child = spawn(binary, args, { detached: true, stdio, env });
  const done = new Promise((resolve) => {
    child.once("error", () => resolve({ code: 1 }));
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  return { child, done };
}

function signalGroup(process, signal) {
  const child = process?.child;
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  try {
    globalThis.process.kill(-child.pid, signal);
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}

export async function stopProcess(running, signal, appPidFile, label = "process") {
  if (!running) return;
  const child = running.child;
  if (child.exitCode !== null || child.signalCode !== null) return;
  let pid = "";
  if (appPidFile) {
    try {
      pid = (await readFile(appPidFile, "utf8")).trim();
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  if (pid && /^[1-9][0-9]*$/u.test(pid) &&
      spawnSync("ps", ["-o", "pgid=", "-p", pid], { encoding: "utf8" }).stdout?.trim() === String(child.pid)) {
    try {
      process.kill(Number(pid), signal);
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  } else {
    signalGroup(running, signal);
  }
  const timeout = Symbol("timeout");
  const stopped = await Promise.race([running.done, delay(12_000, timeout, { ref: false })]);
  if (stopped === timeout) throw new Error(`${label} shutdown was not confirmed`);
}

async function runningExecutableSha256(pid) {
  try {
    return await sha256File(`/proc/${pid}/exe`);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ESRCH") return null;
    throw error;
  }
}

function monitorProcessPeakRss(role, pid) {
  let fd;
  try {
    fd = openSync(`/proc/${pid}/status`, "r");
  } catch {
    return () => console.log(JSON.stringify({ event: "testplay_process_peak_rss", role, peakRssBytes: null }));
  }
  const buffer = Buffer.alloc(16_384);
  let peakRssBytes = null;
  function sample() {
    try {
      const bytes = readSync(fd, buffer, 0, buffer.length, 0);
      const peak = /^VmHWM:\s+(\d+) kB$/mu.exec(buffer.toString("utf8", 0, bytes));
      if (peak) peakRssBytes = Math.max(peakRssBytes ?? 0, Number(peak[1]) * 1024);
    } catch {
      // The proc file can become unreadable as the measured process exits.
    }
  }
  sample();
  const timer = setInterval(sample, 250).unref();
  return () => {
    clearInterval(timer);
    sample();
    closeSync(fd);
    console.log(JSON.stringify({ event: "testplay_process_peak_rss", role, peakRssBytes }));
  };
}

export async function waitForRunningExecutable(running, expectedSha256, label, pidFile, onVerifiedPid) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (running.child.exitCode !== null || running.child.signalCode !== null) {
      throw new Error(`${label} stopped before executable verification`);
    }
    let pid = running.child.pid;
    if (pidFile) {
      try {
        const value = (await readFile(pidFile, "utf8")).trim();
        if (/^[1-9][0-9]*$/u.test(value)) pid = Number(value);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    const actual = await runningExecutableSha256(pid);
    if (actual === expectedSha256) {
      onVerifiedPid?.(pid);
      return actual;
    }
    await delay(50);
  }
  throw new Error(`${label} running executable did not match the approved SHA-256`);
}

async function waitForNotary({ child, done }, port) {
  const expectedEndpoint = `127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (await Promise.race([done.then(() => true), delay(100, false)])) {
      throw new Error("Notary stopped before listening; check the approved ledger and bind");
    }
    const output = command("ss", ["-H", "-ltnp", `sport = :${port}`], "Notary listener readback");
    if (output.toString("utf8").split("\n").some((line) =>
      line.trim().split(/\s+/u)[3] === expectedEndpoint && line.includes(`pid=${child.pid},`))) return;
  }
  throw new Error("Notary listener not confirmed for the started process");
}

async function waitForHostBroker(running, directory) {
  const sockets = ["verify", "config", "web", "auth"].map((name) => join(directory, `${name}.sock`));
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (await Promise.race([running.done.then(() => true), delay(100, false)])) {
      throw new Error("Host-side egress broker stopped before creating its socket endpoints");
    }
    const entries = await Promise.all(sockets.map((path) => lstat(path).catch(() => null)));
    if (entries.every((entry) => entry?.isSocket() && entry.uid === process.getuid() &&
        (entry.mode & 0o077) === 0)) return;
  }
  throw new Error("Host-side egress broker sockets were not confirmed");
}

export async function cleanupHostEgressSockets(running, directory) {
  if (!running) return;
  const paths = ["verify.sock", "config.sock", "auth.sock", "web.sock"]
    .map((name) => join(directory, name));
  const entries = await Promise.all(paths.map((path) => lstat(path).catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    })));
  if (!entries.some(Boolean)) return;
  if (running.child.exitCode === null && running.child.signalCode === null) {
    throw new Error("Refusing to remove host egress sockets while the broker is running");
  }
  for (const [index, info] of entries.entries()) {
    if (!info) continue;
    if (!info.isSocket() || info.uid !== process.getuid() || (info.mode & 0o077) !== 0) {
      throw new Error("Refusing to remove an unapproved host egress socket path");
    }
    await rm(paths[index]);
  }
}

async function stopAndCleanHostEgressBroker(stopProcessImpl, running, directory) {
  if (!running) return;
  let stopError;
  try {
    await stopProcessImpl(running, "SIGTERM", undefined, "host service broker");
  } catch (error) {
    stopError = error;
  }
  try {
    await cleanupHostEgressSockets(running, directory);
  } catch (cleanupError) {
    if (stopError) {
      throw new AggregateError(
        [stopError, cleanupError],
        "Host service broker shutdown and socket cleanup failed",
      );
    }
    throw cleanupError;
  }
  if (stopError) throw stopError;
}

export async function createTestplayAppCaMounts(network, sessionDirectory, originAnchor) {
  const originDer = await readFile(await file(originAnchor.path, "approved game origin CA"));
  if (sha256(originDer, "hex") !== originAnchor.sha256) {
    throw new Error("Game origin CA differs from the approved Notary anchor SHA-256");
  }
  const originCa = new X509Certificate(originDer);
  if (!originCa.raw.equals(originDer) || !originCa.ca ||
      !originCa.checkIssued(originCa) || !originCa.verify(originCa.publicKey)) {
    throw new Error("Approved game origin anchor must be a self-signed DER CA certificate");
  }

  const runtimeCa = join(sessionDirectory, "app-ca");
  await mkdir(runtimeCa, { mode: 0o700 });
  const trustedBundle = join(runtimeCa, "certs");
  const localAnchors = join(runtimeCa, "anchors");
  await cp(network.trustOverlayCertificates, trustedBundle, { recursive: true, verbatimSymlinks: true });
  await cp(network.trustOverlayLocalCertificates, localAnchors, { recursive: true, verbatimSymlinks: true });
  const originPem = `${originCa.toString().trim()}\n`;
  // Native TLS loads the bundle, and the APP's CA updater rebuilds it from local anchors.
  const bundle = join(trustedBundle, "ca-certificates.crt");
  await chmod(bundle, 0o600);
  await writeFile(bundle, `\n${originPem}`, { flag: "a" });
  await writeFile(join(localAnchors, "approved-game-origin-ca.crt"), originPem,
    { mode: 0o600, flag: "wx" });
  const config = join(runtimeCa, "ca-certificates.conf");
  const hooks = join(runtimeCa, "hooks");
  // The distro updater must use only the isolated local anchors and run no host hooks.
  await writeFile(config, "# Testplay uses only the isolated local anchors.\n", { mode: 0o600, flag: "wx" });
  await mkdir(hooks, { mode: 0o700 });
  return [
    [trustedBundle, "/etc/ssl/certs"],
    [localAnchors, "/usr/local/share/ca-certificates"],
    [config, "/etc/ca-certificates.conf"],
    [hooks, "/etc/ca-certificates/update.d"],
  ];
}

async function configureIsolatedNamespace(input, appCaMounts) {
  command("mount", ["--make-rprivate", "/"], "Private mount namespace setup");
  command("ip", ["link", "set", "lo", "up"], "Isolated loopback setup");
  const links = command("ip", ["-brief", "link"], "Isolated network interface check")
    .toString("utf8").trim().split("\n").filter(Boolean);
  if (links.length !== 1 || links[0].trim().split(/\s+/u)[0] !== "lo") {
    throw new Error("Isolated network namespace contains an unexpected interface");
  }
  for (const family of ["-4", "-6"]) {
    if (command("ip", [family, "route", "show", "default"], "Isolated default-route check")
      .toString("utf8").trim()) {
      throw new Error("Isolated network namespace must not have a default route");
    }
  }
  for (const [source, target] of appCaMounts ?? [
    [input.network.trustOverlayCertificates, "/etc/ssl/certs"],
    [input.network.trustOverlayLocalCertificates, "/usr/local/share/ca-certificates"],
  ]) {
    command("mount", ["--bind", source, target], "Isolated CA overlay mount");
    const mountedFrom = command("findmnt", ["-n", "-o", "FSROOT", "-T", target],
      "Isolated CA overlay readback").toString("utf8").trim();
    if (resolve(mountedFrom) !== resolve(source)) {
      throw new Error("Isolated CA overlay readback differs from its dedicated source");
    }
  }
  for (const [source, target] of [
    [input.network.hostsFile, "/etc/hosts"],
    [input.network.nsswitchFile, "/etc/nsswitch.conf"],
    [input.network.resolvFile, "/etc/resolv.conf"],
  ]) {
    command("mount", ["--bind", source, target], "Isolated resolver policy mount");
    const mountedFrom = command("findmnt", ["-n", "-o", "FSROOT", "-T", target],
      "Isolated resolver policy readback").toString("utf8").trim();
    if (resolve(mountedFrom) !== resolve(source) ||
        !(await readFile(target)).equals(await readFile(source))) {
      throw new Error("Isolated resolver policy readback differs from its generated source");
    }
  }
  command("mount", ["--bind", input.network.hostSocketDirectory, input.network.relaySocketDirectory],
    "Dedicated service broker socket mount");
  const mountedSockets = command("findmnt", [
    "-n", "-o", "FSROOT", "-T", input.network.relaySocketDirectory,
  ], "Dedicated service broker socket mount readback").toString("utf8").trim();
  if (resolve(mountedSockets) !== resolve(input.network.hostSocketDirectory)) {
    throw new Error("Dedicated service broker socket mount differs from its private source");
  }
  command("nft", ["-f", input.network.firewallFile], "Install isolated testplay egress policy");
  command("/bin/bash", [input.network.egressProbeScript], "Dedicated-service egress and deny test",
    {
      timeout: ISOLATED_EGRESS_PROBE_TIMEOUT_MS,
      includeOutput: true,
      env: buildIsolatedSystemCommandEnvironment(process.env),
    });
  assertStaticEgressConfiguration(
    await readFile("/etc/hosts", "utf8"),
    await readFile("/etc/nsswitch.conf", "utf8"),
    await readFile("/etc/resolv.conf", "utf8"),
    input.target,
  );
}

async function runIsolatedNetworkPreflight(input, configPath, handoffPath, dependencies) {
  const handoff = {
    schemaVersion: 1,
    configPath,
    runId: input.runProfile.runId,
  };
  await writeFile(handoffPath, `${JSON.stringify(handoff)}\n`, {
    mode: 0o600,
    flag: "wx",
  });
  await chmod(handoffPath, 0o600);
  let interrupted = false;
  let notifyInterrupt;
  const interruption = new Promise((resolve) => { notifyInterrupt = resolve; });
  const onSignal = () => {
    interrupted = true;
    notifyInterrupt();
  };
  let running;
  let serviceBroker;
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  try {
    serviceBroker = dependencies.startProcess(process.execPath, [input.network.hostBrokerScript],
      buildServiceEnvironment(dependencies.environment));
    await (dependencies.waitForHostBroker ?? waitForHostBroker)(
      serviceBroker, input.network.hostSocketDirectory,
    );
    running = dependencies.startProcess("unshare", [
      "--map-root-user", "--mount", "--net", "--",
      process.execPath, fileURLToPath(import.meta.url),
      "--isolated-preflight", handoffPath,
    ], buildTestplayChildEnvironment(dependencies.environment));
    const timeout = Symbol("timeout");
    const outcome = await Promise.race([
      running.done,
      interruption.then(() => null),
      delay(ISOLATED_EGRESS_PROBE_TIMEOUT_MS + 15_000, timeout, { ref: false }),
    ]);
    if (interrupted) {
      await dependencies.stopProcess(running, "SIGINT", undefined, "isolated network preflight");
      throw new Error("Isolated network preflight interrupted");
    }
    if (outcome === timeout) {
      await dependencies.stopProcess(running, "SIGTERM", undefined, "isolated network preflight");
      throw new Error("Isolated network preflight timed out");
    }
    if (!outcome || outcome.code !== 0 || outcome.signal) {
      throw new Error("Dedicated-service isolated network preflight failed");
    }
  } finally {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
    await stopAndCleanHostEgressBroker(
      dependencies.stopProcess, serviceBroker, input.network.hostSocketDirectory,
    );
    await rm(handoffPath, { force: true });
  }
}

export async function prepareTestplayIsolation(configPath, testDependencies = {}) {
  if (process.platform !== "linux") {
    throw new Error("The testplay isolation preflight requires same-host Linux");
  }
  const dependencies = {
    findRunProfile: findTestplayRunProfile,
    createRunProfile: createTestplayRunProfile,
    loadInputs: loadLaunchInputs,
    setRunStage: setTestplayRunStage,
    command,
    startProcess,
    stopProcess,
    waitForHostBroker,
    runPreflight: runIsolatedNetworkPreflight,
    verifyDedicatedServices: (network) => verifyDedicatedServiceTls({
      caBundlePath: network.serviceCaBundlePath,
      caBundleSha256: network.serviceCaBundleSha256,
    }),
    environment: process.env,
    ...testDependencies,
  };
  let runProfile = await dependencies.findRunProfile(configPath);
  let createdProfile = false;
  if (!runProfile) {
    runProfile = await dependencies.createRunProfile(configPath);
    createdProfile = true;
  }
  if (runProfile.stage === "running" || runProfile.stage === "recovery_required") {
    throw new Error("Testplay profile is active or requires PAC recovery; isolation preflight is blocked");
  }
  if (runProfile.stage === "ended") {
    throw new Error("The previous testplay profile must be cleaned up before another run");
  }
  try {
    await dependencies.setRunStage(configPath, runProfile.runId, "generated");
    const input = await dependencies.loadInputs(configPath, {
      requireAuth: false,
      requireNetworkVerified: false,
    });
    if (input.runProfile.runId !== runProfile.runId) {
      throw new Error("Testplay profile changed before isolated network preflight");
    }
    dependencies.command("bash", ["-c", commandAvailabilityCheck([
      "unshare", "mount", "findmnt", "ip", "nft", "getent", "awk", "python3",
    ])], "Linux isolated network dependency check", {
      env: buildIsolatedSystemCommandEnvironment(dependencies.environment),
      includeOutput: true,
    });
    const handoffPath = join(runProfile.profileDirectory, "isolation-preflight.json");
    await dependencies.runPreflight(input, configPath, handoffPath, dependencies);
    const verifiedServices = await dependencies.verifyDedicatedServices(input.network);
    await dependencies.setRunStage(configPath, runProfile.runId, "network_verified");
    return {
      runId: runProfile.runId,
      profileManifestSha256: runProfile.profileManifestSha256,
      networkPolicySha256: input.network.networkPolicySha256,
      serviceCaBundleSha256: input.network.serviceCaBundleSha256,
      verifiedServices,
      stage: "network_verified",
    };
  } catch (error) {
    if (createdProfile) {
      try {
        await removeTestplayRunProfile(configPath, runProfile.runId);
      } catch (cleanupError) {
        throw new AggregateError(
          [error, cleanupError],
          `Isolation preflight failed and the new profile could not be safely removed: ${cleanupError.message}`,
        );
      }
    }
    throw error;
  }
}

export async function cleanupTestplayIsolation(configPath) {
  const runProfile = await findTestplayRunProfile(configPath);
  if (!runProfile) return { state: "NO_TESTPLAY_PROFILE" };
  if (runProfile.stage === "running" || runProfile.stage === "recovery_required") {
    throw new Error("Testplay profile is active or requires PAC recovery; cleanup was refused");
  }
  return removeTestplayRunProfile(configPath, runProfile.runId);
}

export function runTestplayAuthDeviceAction(configPath, action, {
  environment = process.env,
  spawnSyncImpl = spawnSync,
} = {}) {
  if (!["--preflight", "--ensure", "--cleanup", "--collect-independent-evidence"].includes(action)) {
    throw new Error("Invalid one-command Auth/device action");
  }
  const result = spawnSyncImpl(process.execPath, [
    "--experimental-strip-types",
    authDeviceCli, action, "--launch-config", configPath,
  ], {
    cwd: repositoryRoot,
    env: buildTestplayAuthDeviceEnvironment(environment),
    encoding: "utf8",
    timeout: 180_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    const outcome = result.error?.code ?? result.signal ?? `exit ${result.status}`;
    const stderrLines = String(result.stderr ?? "").split(/\r?\n/u);
    const diagnostic = ["--preflight", "--collect-independent-evidence"].includes(action)
      ? stderrLines
        .map((line) => line.startsWith("tlsn-testplay-auth-device: ")
          ? line.slice("tlsn-testplay-auth-device: ".length)
          : null)
        .findLast((line) => line !== null)
      : null;
    const safeDiagnostics = new Set([
      "Missing dedicated Supabase management token file reference (FUSOU_TESTPLAY_SUPABASE_ACCESS_TOKEN_FILE)",
      "Dedicated Supabase management token file is missing",
      "Dedicated Supabase management token path must not use symlinks",
      "Dedicated Supabase management token reference must be an absolute regular-file path",
      "dedicated Supabase management token must be an owner-only file",
      "Stored token is not a scoped Supabase access token",
      "Dedicated Supabase API-key read failed for the dedicated Supabase project",
      "Dedicated Supabase API-key read returned invalid metadata",
      "Managed CLI did not expose a server-only service role key",
      "Dedicated Supabase deletion preflight query failed for the dedicated Supabase project",
      "Dedicated Supabase deletion preflight returned invalid query metadata",
      "Dedicated Supabase deletion preflight returned no result row",
      "Dedicated Supabase preparation/cleanup preflight denied",
      "Preserved Complete candidate identity changed before independent observation",
      "Complete candidate owner/device IDs do not match the authenticated APP identity",
      "Authenticated-user readback does not match the candidate Session and Result",
      "Candidate possession proof signature is not canonical Ed25519 data",
      "Device authority did not return a bytea public key",
      "Device authority public key is not exactly 32 Ed25519 bytes",
      "Device authority readback does not match the active candidate owner/device",
      "Device authority public key differs from the APP's registered device key",
      "Testplay device readback failed before an HTTP response",
      "Testplay device readback returned invalid JSON",
      "Replay observation was already attempted; refusing a duplicate request",
      "Replay observation failed; the one-shot attempt is retained and will not be retried",
      "Device authority public key does not verify the candidate's possession proof",
      "Device authority readback did not return exactly one owner/device row",
      "Independent evidence capture has missing or unexpected files",
      "Replay observation response body is not canonical base64url",
      "Replay observation response body bytes or digest do not match",
      "Independent evidence is bound to a different candidate context",
      "Replay observation does not match the Complete candidate's proof and Session",
      "Replay observation is not the matching stored-proof HTTP 409",
      "HTTP 409 is not the expected stored-proof replay rejection",
      "HTTP 409 stored proof does not match this candidate's user/device/session/proof",
      "Complete candidate independent materials are missing",
      "APP Auth session does not belong to the non-anonymous test user",
      "Registered APP device public key is invalid",
      "Dedicated APP Auth session has no valid access token",
    ]);
    const httpFailure = /^(?:Testplay device readback|Auth session readback|Replay observation) failed \(HTTP [1-5][0-9]{2}\)$/u;
    const safeDiagnostic = safeDiagnostics.has(diagnostic) || httpFailure.test(diagnostic) ? diagnostic : null;
    const stages = stderrLines.flatMap((line) => {
      const match = /^testplay-evidence-stage: (candidate_read|(?:authenticated_user|device_identity)_(?:read|validate|save)|replay_observation|manifest_save|material_readback)$/u.exec(line);
      return match ? [match[1]] : [];
    });
    const error = new Error(
      `Testplay Auth/device ${action} failed (${outcome})` + (safeDiagnostic ? `: ${safeDiagnostic}` : ""),
    );
    error.safeDiagnostic = safeDiagnostic;
    if (action === "--collect-independent-evidence") {
      error.evidenceFailure = {
        stage: stages.at(-1) ?? "collection_setup",
        stages,
        diagnostic: safeDiagnostic ?? "unclassified_collection_error",
        exitCode: result.status ?? null,
        timedOut: result.error?.code === "ETIMEDOUT",
      };
    }
    throw error;
  }
  let summary;
  try {
    summary = JSON.parse(result.stdout);
  } catch {
    throw new Error(`Testplay Auth/device ${action} returned an invalid result`);
  }
  const expectedState = action === "--cleanup"
    ? "TESTPLAY_AUTH_DEVICE_CLEANED"
    : action === "--preflight"
      ? "TESTPLAY_MANAGEMENT_PREFLIGHT_PASSED"
      : action === "--collect-independent-evidence"
        ? ["TESTPLAY_INDEPENDENT_EVIDENCE_SAVED", "NO_COMPLETE_CANDIDATES"]
      : "TESTPLAY_AUTH_DEVICE_READY";
  if (Array.isArray(expectedState)
    ? !expectedState.includes(summary.state)
    : summary.state !== expectedState) {
    throw new Error(`Testplay Auth/device ${action} did not confirm ${[].concat(expectedState).join(" or ")}`);
  }
  console.log(JSON.stringify({
    event: "testplay_auth_device_action_verified",
    action,
    state: summary.state,
  }));
  return summary;
}

export async function launchTestplayOneCommand(configPath, testDependencies = {}) {
  const dependencies = {
    async checkSigningDelegations(path) {
      const config = await readJson(path, "testplay launch configuration", { privateFile: true });
      const operatorConfig = resolve(dirname(path), pathInput(config.runtimeConfig, "Runtime Config refresh"));
      try {
        await checkConfiguredTestplayDeployment(operatorConfig, path);
        console.log(JSON.stringify({ event: "testplay_release_composition_verified" }));
        const result = await ensureFirstTestplaySigningDelegations(operatorConfig);
        console.log(JSON.stringify({ event: "testplay_signing_delegations_verified", ...result }));
      } catch (error) {
        throw new Error(`Runtime Config signing preflight failed before preparing trial Auth: ${error.message}`, { cause: error });
      }
    },
    prepareIsolation: prepareTestplayIsolation,
    cleanupIsolation: cleanupTestplayIsolation,
    assertHostPrerequisites: assertTestplayHostPrerequisites,
    runAuthAction: runTestplayAuthDeviceAction,
    launch: launchTestplay,
    readRunProfile: readTestplayRunProfile,
    persistEvidence: persistTestplayEvidence,
    verifyEvidence: verifyPersistedTestplayEvidence,
    collectIndependentEvidence: () =>
      dependencies.runAuthAction(configPath, "--collect-independent-evidence"),
    verifyIndependentEvidence: verifyTestplayIndependentEvidence,
    environment: process.env,
    command,
    requireInteractiveTerminal,
    ...testDependencies,
  };
  const isolation = await dependencies.prepareIsolation(configPath);
  console.log(JSON.stringify({
    event: "testplay_isolation_preflight_verified",
    networkPolicySha256: isolation.networkPolicySha256,
    serviceCaBundleSha256: isolation.serviceCaBundleSha256,
    verifiedServices: isolation.verifiedServices,
  }));
  let diagnostics;
  const summary = {
    commandOutcome: "incomplete",
    pacRecovery: "not_checked",
    authCleanup: "not_checked",
    candidateCount: null,
    evidenceReadback: "not_checked",
    independentEvidence: "not_checked",
    profileCleanup: "not_checked",
    originJournal: { state: "not_checked" },
  };
  if (isolation.runId) {
    try {
      diagnostics = await createTestplayDiagnostics(configPath, isolation.runId);
    } catch (error) {
      try {
        await dependencies.cleanupIsolation(configPath);
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], "Testplay diagnostics setup and profile cleanup failed");
      }
      throw error;
    }
    diagnostics.record("isolation_preflight_verified");
    console.log(`Testplay diagnostics: ${diagnostics.directory}`);
  }
  try {
    const status = await runPreparedTestplay(configPath, dependencies, diagnostics, summary);
    summary.commandOutcome = status === 0 ? "completed" : "interrupted_or_failed";
    return status;
  } catch (error) {
    summary.commandOutcome = "failed";
    throw error;
  } finally {
    if (diagnostics) {
      try {
        await diagnostics.finish(summary);
        console.log(`Testplay summary: ${join(diagnostics.directory, "summary.json")}`);
      } catch {
        console.error(`Testplay diagnostics summary could not be saved: ${diagnostics.directory}`);
      }
    }
  }
}

async function runPreparedTestplay(configPath, dependencies, diagnostics, summary) {
  try {
    dependencies.assertHostPrerequisites({
      environment: dependencies.environment,
      commandImpl: dependencies.command,
      requireTerminal: dependencies.requireInteractiveTerminal,
    });
    await dependencies.checkSigningDelegations(configPath);
    await dependencies.runAuthAction(configPath, "--preflight");
    diagnostics?.record("auth_preflight_verified");
  } catch (error) {
    diagnostics?.record("startup_preflight_failed");
    try {
      await dependencies.cleanupIsolation(configPath);
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        `Testplay management preflight failed (${error.message}) and isolation cleanup was not confirmed (${cleanupError.message})`,
      );
    }
    throw error;
  }
  try {
    await dependencies.runAuthAction(configPath, "--ensure");
    diagnostics?.record("auth_device_ready");
  } catch (error) {
    diagnostics?.record("auth_setup_failed");
    throw error;
  }

  let result;
  let launchError;
  try {
    result = await dependencies.launch(configPath, false, {
      prepareIsolation: async () => {},
      diagnostics,
    });
  } catch (error) {
    diagnostics?.record("runtime_failed");
    launchError = error;
  }
  const cleanupFailures = [];
  try {
    const runProfile = await dependencies.readRunProfile(configPath, {
      requireNetworkVerified: false,
    });
    if (diagnostics && runProfile.runId !== diagnostics.runId) {
      throw new Error("Testplay profile no longer matches this diagnostic run");
    }
    if (runProfile.stage === "running" || runProfile.stage === "recovery_required") {
      summary.pacRecovery = "unconfirmed";
      diagnostics?.record("pac_recovery_unconfirmed");
      throw new Error("Auth/device cleanup is deferred until APP PAC recovery is confirmed");
    }
    if (diagnostics && runProfile.stage === "ended") {
      summary.pacRecovery = "confirmed";
      diagnostics.record("pac_recovery_confirmed");
      summary.originJournal = await summarizeTestplayOriginJournal(runProfile.profileDirectory);
    }
    let preservation;
    try {
      preservation = await dependencies.persistEvidence({
        launchConfigPath: configPath,
        profileDirectory: runProfile.profileDirectory,
        runId: runProfile.runId,
      });
      summary.candidateCount = preservation.candidateCount;
      diagnostics?.record("candidate_preservation_completed", { candidateCount: preservation.candidateCount });
      console.log(JSON.stringify({
        event: "testplay_evidence_preservation",
        runId: runProfile.runId,
        state: preservation.state,
        candidateCount: preservation.candidateCount,
      }));
    } catch (error) {
      diagnostics?.record("candidate_preservation_failed");
      cleanupFailures.push(error);
    }

    if (preservation && preservation.candidateCount > 0) {
      let stage = "collection";
      try {
        const collection = await dependencies.collectIndependentEvidence();
        stage = "material_readback";
        const readback = await dependencies.verifyIndependentEvidence({
          launchConfigPath: configPath,
          runId: runProfile.runId,
        });
        if (collection?.state === "NO_COMPLETE_CANDIDATES" ||
            readback?.state === "NO_COMPLETE_CANDIDATES") {
          summary.independentEvidence = "not_applicable_no_complete_candidate";
        } else {
          summary.independentEvidence = "confirmed";
          summary.independentEvidenceMaterials = readback.materials ?? null;
          diagnostics?.record("independent_evidence_readback_confirmed", {
            materialCount: readback.materialCount,
          });
        }
      } catch (error) {
        summary.independentEvidence = "failed";
        summary.independentEvidenceFailure = error.evidenceFailure ?? {
          stage, diagnostic: "unclassified_evidence_error",
        };
        diagnostics?.record("independent_evidence_failed", summary.independentEvidenceFailure);
        cleanupFailures.push(error);
      }
    } else if (preservation) {
      summary.independentEvidence = "not_applicable_no_candidates";
    }

    let authCleanupConfirmed = false;
    try {
      await dependencies.runAuthAction(configPath, "--cleanup");
      authCleanupConfirmed = true;
      summary.authCleanup = "confirmed";
      diagnostics?.record("auth_cleanup_confirmed");
    } catch (error) {
      summary.authCleanup = "failed";
      diagnostics?.record("auth_cleanup_failed");
      cleanupFailures.push(error);
    }

    const independentGatePassed = preservation?.candidateCount === 0 ||
      summary.independentEvidence === "confirmed" ||
      summary.independentEvidence === "not_applicable_no_complete_candidate";
    if (authCleanupConfirmed && preservation && independentGatePassed) {
      try {
        if (preservation.candidateCount > 0) {
          const beforeRemoval = await dependencies.verifyEvidence({
            launchConfigPath: configPath,
            runId: runProfile.runId,
          });
          if (summary.independentEvidence === "confirmed") {
            await dependencies.verifyIndependentEvidence({
              launchConfigPath: configPath,
              runId: runProfile.runId,
            });
          }
          summary.evidenceReadback = "confirmed_before_profile_removal";
          diagnostics?.record("evidence_readback_before_profile_removal");
          console.log(JSON.stringify({
            event: "testplay_evidence_readback_before_profile_removal",
            runId: beforeRemoval.runId,
            state: beforeRemoval.state,
            candidateCount: beforeRemoval.candidateCount,
            manifestSha256: beforeRemoval.manifestSha256,
          }));
        }
        await dependencies.cleanupIsolation(configPath);
        summary.profileCleanup = "confirmed";
        diagnostics?.record("profile_cleanup_confirmed");
        if (preservation.candidateCount > 0) {
          const readback = await dependencies.verifyEvidence({
            launchConfigPath: configPath,
            runId: runProfile.runId,
          });
          if (summary.independentEvidence === "confirmed") {
            await dependencies.verifyIndependentEvidence({
              launchConfigPath: configPath,
              runId: runProfile.runId,
            });
          }
          summary.evidenceReadback = "confirmed_after_profile_removal";
          diagnostics?.record("evidence_readback_after_profile_removal");
          console.log(JSON.stringify({
            event: "testplay_evidence_readback_after_profile_removal",
            runId: readback.runId,
            state: readback.state,
            candidateCount: readback.candidateCount,
            manifestSha256: readback.manifestSha256,
          }));
        }
      } catch (error) {
        if (summary.profileCleanup === "confirmed") {
          summary.evidenceReadback = "failed";
          diagnostics?.record("evidence_readback_failed");
        } else {
          summary.profileCleanup = "retained_for_recovery";
          diagnostics?.record("profile_retained_for_recovery");
        }
        cleanupFailures.push(error);
      }
    } else if (preservation && (!authCleanupConfirmed || !independentGatePassed)) {
      summary.profileCleanup = "retained_for_recovery";
      diagnostics?.record("profile_retained_for_recovery");
    }
  } catch (error) {
    cleanupFailures.push(error);
  }
  if (launchError || cleanupFailures.length) {
    const failures = [...(launchError ? [launchError] : []), ...cleanupFailures];
    if (launchError && cleanupFailures.length) {
      throw new AggregateError(
        failures,
        `Testplay launch failed (${launchError.message}) and cleanup/preservation was not confirmed (${cleanupFailures[0].message})`,
      );
    }
    if (failures.length === 1) throw failures[0];
    throw new AggregateError(failures, "Testplay cleanup/preservation was not confirmed");
  }
  return result;
}

export async function resumeTestplayEvidenceCleanup(configPath, testDependencies = {}) {
  const dependencies = {
    readRunProfile: readTestplayRunProfile,
    readCleanupReceipt: readTestplayAuthCleanupReceiptForProfile,
    persistEvidence: persistTestplayEvidence,
    cleanupIsolation: cleanupTestplayIsolation,
    verifyEvidence: verifyPersistedTestplayEvidence,
    verifyIndependentEvidence: verifyTestplayIndependentEvidence,
    assertPacStateAbsent,
    ...testDependencies,
  };
  const runProfile = await dependencies.readRunProfile(configPath, {
    requireNetworkVerified: false,
  });
  if (runProfile.stage === "running" || runProfile.stage === "recovery_required") {
    throw new Error("Evidence recovery is blocked until APP PAC recovery is confirmed");
  }
  const receipt = await dependencies.readCleanupReceipt(
    runProfile.profileDirectory,
    runProfile.runId,
  );
  if (!receipt || receipt.runId !== runProfile.runId ||
      receipt.state !== "TESTPLAY_AUTH_DEVICE_CLEANED") {
    throw new Error("Evidence recovery requires the same run's confirmed Auth cleanup receipt");
  }
  await dependencies.assertPacStateAbsent(runProfile.pacStatePath);
  for (const pathname of [
    runProfile.sessionPath,
    runProfile.devicePath,
    runProfile.pendingPath,
    runProfile.statePath,
  ]) {
    const info = await lstat(pathname).catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (info) throw new Error("Evidence recovery is blocked while APP Auth cleanup files remain");
  }
  const preservation = await dependencies.persistEvidence({
    launchConfigPath: configPath,
    profileDirectory: runProfile.profileDirectory,
    runId: runProfile.runId,
  });
  const preRemovalReadback = preservation.candidateCount > 0
    ? await dependencies.verifyEvidence({
      launchConfigPath: configPath,
      runId: runProfile.runId,
      profileDirectory: runProfile.profileDirectory,
    })
    : null;
  const independentPreRemovalReadback = preservation.candidateCount > 0
    ? await dependencies.verifyIndependentEvidence({
      launchConfigPath: configPath,
      runId: runProfile.runId,
    })
    : null;
  await dependencies.cleanupIsolation(configPath);
  const readback = preservation.candidateCount > 0
    ? await dependencies.verifyEvidence({
      launchConfigPath: configPath,
      runId: runProfile.runId,
    })
    : null;
  const independentReadback = preservation.candidateCount > 0
    ? await dependencies.verifyIndependentEvidence({
      launchConfigPath: configPath,
      runId: runProfile.runId,
    })
    : null;
  return {
    state: readback?.state ?? preservation.state,
    runId: runProfile.runId,
    candidateCount: preservation.candidateCount,
    preRemovalReadback,
    readback,
    independentPreRemovalReadback,
    independentReadback,
  };
}

async function launchIsolatedPreflight(handoffPath) {
  const handoff = await readJson(handoffPath, "private isolated preflight handoff", {
    privateFile: true,
  });
  if (handoff?.schemaVersion !== 1 || !isAbsolute(handoff.configPath) ||
      typeof handoff.runId !== "string") {
    throw new Error("Invalid private isolated preflight handoff");
  }
  const input = await loadLaunchInputs(handoff.configPath, {
    requireAuth: false,
    requireNetworkVerified: false,
  });
  if (input.runProfile.runId !== handoff.runId) {
    throw new Error("Isolated preflight profile identity changed");
  }
  await configureIsolatedNamespace(input);
  const relay = startProcess(input.network.loopbackRelayBinary, [],
    buildServiceEnvironment(process.env, {
      FUSOU_TESTPLAY_EGRESS_SOCKET_DIRECTORY: input.network.relaySocketDirectory,
    }));
  try {
    await waitForLoopbackRelay(relay);
    const relayServices = await verifyDedicatedServiceTlsThroughRelay({
      caBundlePath: input.network.serviceCaBundlePath,
      caBundleSha256: input.network.serviceCaBundleSha256,
    });
    console.log(JSON.stringify({
      state: "TESTPLAY_ISOLATION_PREFLIGHT_VERIFIED",
      networkPolicySha256: input.network.networkPolicySha256,
      relayServices,
    }));
    return 0;
  } finally {
    await stopProcess(relay, "SIGTERM", undefined, "preflight loopback relay");
    const listeners = command("ss", ["-H", "-ltnp", "sport = :443"],
      "Preflight loopback relay cleanup readback").toString("utf8")
      .split("\n").filter((line) => line.includes(`pid=${relay.child.pid},`));
    if (listeners.length) throw new Error("Preflight relay listeners remained after shutdown");
  }
}

async function waitForLoopbackRelay(running) {
  const expected = new Set([
    "127.0.0.2:443", "127.0.0.3:443", "127.0.0.4:443", "127.0.0.5:443",
  ]);
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (await Promise.race([running.done.then(() => true), delay(100, false)])) {
      throw new Error("Isolated loopback relay stopped before binding its approved endpoints");
    }
    const lines = command("ss", ["-H", "-ltnp", "sport = :443"], "Loopback relay listener readback")
      .toString("utf8").split("\n").filter(Boolean);
    const listeners = lines.filter((line) => line.includes(`pid=${running.child.pid},`))
      .map((line) => line.trim().split(/\s+/u)[3]);
    if (listeners.some((endpoint) => !expected.has(endpoint))) {
      throw new Error("Isolated loopback relay bound an unexpected endpoint");
    }
    if (listeners.length === expected.size && listeners.every((endpoint) => expected.has(endpoint))) return;
    await delay(100);
  }
  throw new Error("Isolated loopback relay endpoints were not confirmed");
}

async function waitForIsolatedControl(controlPath, running) {
  const deadline = Date.now() + ISOLATED_CONTROL_STARTUP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await Promise.race([running.done.then(() => true), delay(100, false)])) {
      throw new Error("Isolated APP/Notary runtime stopped before the operator control channel was ready");
    }
    const info = await lstat(controlPath).catch(() => null);
    if (info?.isSocket() && info.uid === process.getuid() && (info.mode & 0o077) === 0) return;
  }
  throw new Error("Isolated operator control channel was not confirmed");
}

async function stopController(running, signal) {
  if (!running) return null;
  if (running.child.exitCode !== null || running.child.signalCode !== null) return running.done;
  signalGroup(running, signal);
  const timeout = Symbol("timeout");
  const stopped = await Promise.race([running.done, delay(12_000, timeout, { ref: false })]);
  if (stopped === timeout) {
    throw new TestplayCleanupError("cleanup_controller", new Error("controller shutdown timed out"));
  }
  return stopped;
}

async function waitForControllerExit(running, stop) {
  const timeout = Symbol("timeout");
  let stopped = await Promise.race([
    running.done,
    delay(12_000, timeout, { ref: false }),
  ]);
  if (stopped === timeout) stopped = await stop(running, "SIGINT");
  if (!stopped || stopped.code !== 0 || stopped.signal) {
    throw new TestplayCleanupError(
      "cleanup_controller",
      new Error("isolated runtime exit status was not successful"),
    );
  }
  return stopped;
}

async function launchIsolatedRuntime(handoffPath) {
  const handoff = await readJson(handoffPath, "private isolated testplay handoff", { privateFile: true });
  if (JSON.stringify(handoff).length > 65_536 || handoff.schemaVersion !== 1 ||
      typeof handoff.configPath !== "string" || typeof handoff.sessionDirectory !== "string" ||
      !/^[a-f0-9]{64}$/u.test(handoff.token ?? "") ||
      !/^[a-f0-9]{64}$/u.test(handoff.browserHttpsToken ?? "")) {
    throw new Error("Invalid private isolated testplay handoff");
  }
  await rm(handoffPath);
  const input = await loadLaunchInputs(resolve(handoff.configPath));
  const publication = handoff.publication;
  if (publication?.state !== "INSTALLED_AND_FRESHNESS_VERIFIED" ||
      !isAbsolute(handoff.configPath) || !isAbsolute(handoff.sessionDirectory) ||
      typeof handoff.inputFingerprint !== "string" ||
      !/^[a-f0-9]{64}$/u.test(handoff.inputFingerprint) ||
      !isAbsolute(handoff.gameControlPath ?? "") || !isAbsolute(handoff.gameTunnelPath ?? "") ||
      !isAbsolute(handoff.browserHttpsControlPath ?? "") ||
      !isAbsolute(handoff.browserHttpsTunnelPath ?? "")) {
    throw new Error("No current verified Runtime Config handoff was provided to the isolated runtime");
  }
  assertRuntimeConfigCurrent(publication);
  if (input.target !== handoff.target ||
      testplayInputFingerprint(input) !== handoff.inputFingerprint ||
      resolve(handoff.sessionDirectory) !== handoff.sessionDirectory ||
      !handoff.sessionDirectory.startsWith(input.profile + sep)) {
    throw new Error("Launch configuration or approved target changed before isolated startup");
  }
  await privateDirectory(handoff.sessionDirectory, "isolated testplay session directory");
  const controlPath = join(handoff.sessionDirectory, "controller.sock");
  const gameControlPath = resolve(handoff.gameControlPath);
  const gameTunnelPath = resolve(handoff.gameTunnelPath);
  const browserHttpsControlPath = resolve(handoff.browserHttpsControlPath);
  const browserHttpsTunnelPath = resolve(handoff.browserHttpsTunnelPath);
  if (gameControlPath !== join(handoff.sessionDirectory, "game-control.sock") ||
      gameTunnelPath !== join(handoff.sessionDirectory, "game-tunnel.sock") ||
      browserHttpsControlPath !== join(handoff.sessionDirectory, "browser-https-control.sock") ||
      browserHttpsTunnelPath !== join(handoff.sessionDirectory, "browser-https-tunnel.sock")) {
    throw new Error("Invalid private egress control endpoints");
  }
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    throw new Error("Run testplay from the dedicated Linux desktop session");
  }
  command("bash", ["-c", commandAvailabilityCheck([
    "ss", "dbus-run-session", "dbus-update-activation-environment", "ps", "mount",
    "findmnt", "ip", "nft", "curl", "openssl", "python3",
  ])], "Linux isolated launcher dependency check", {
    env: buildIsolatedSystemCommandEnvironment(process.env),
    includeOutput: true,
  });
  const launcher = await launcherSourceMetadata();

  let relay;
  let notary;
  let reportProverMemory;
  let verifiedAppPid;

  async function recordAppRss(stage) {
    const status = await readFile(`/proc/${verifiedAppPid}/status`, "utf8").catch(() => "");
    const readBytes = (key) => {
      const match = status.split("\n").find((line) => line.startsWith(key + ":"))
        ?.slice(key.length + 1).match(/^\s*(\d+) kB$/u);
      return match ? Number(match[1]) * 1024 : null;
    };
    const totalBytes = readBytes("VmRSS");
    const sample = totalBytes === null ? null : {
      totalBytes,
      anonBytes: readBytes("RssAnon"),
      fileBytes: readBytes("RssFile"),
      shmemBytes: readBytes("RssShmem"),
    };
    console.log(JSON.stringify({
      event: "testplay_stage_rss", stage, outcome: "completed",
      rssStartBytes: totalBytes, rssEndBytes: totalBytes, rssPeakBytes: totalBytes,
      rssBreakdown: { start: sample, peak: sample, end: sample }, sampleIntervalMs: null,
    }));
  }
  let reportNotaryMemory;
  let app;
  let gameRelay;
  let appProxyBridge;
  let browser;
  let control;
  let routeActive = false;
  let hostsMounted = false;
  let appRunDirectory;
  let appPidFile;
  let readyPacDigest;
  let proxyPort;
  let phase = "APP_STARTING";
  let operatorEnded = false;
  let interrupted = false;
  const routeStartGuard = createRouteStartGuard();
  let routeClosed = false;
  let routeCloseInFlight;
  let notifyInterrupt;
  const interruption = new Promise((resolve) => { notifyInterrupt = resolve; });
  const onSignal = () => {
    interrupted = true;
    notifyInterrupt({});
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  const activeHostsPath = join(handoff.sessionDirectory, "hosts.active");
  const appProxySocket = join(handoff.sessionDirectory, "app-proxy.sock");
  let expirationTimer;

  function closeGameRoute() {
    if (routeClosed) return Promise.resolve();
    if (routeCloseInFlight) return routeCloseInFlight;
    const cleanup = (async () => {
      routeStartGuard.close();
      if (phase !== "ENDED" && phase !== "STOPPING") phase = "CLOSED";
      clearTimeout(expirationTimer);
      const failures = [];
      try {
        await sendHostGameEgressCommand(gameControlPath, handoff.token, "DISABLE");
        routeActive = false;
      } catch (error) {
        failures.push(error);
      }
      try {
        await sendHostBrowserHttpsEgressCommand(
          browserHttpsControlPath, handoff.browserHttpsToken, "DISABLE",
        );
      } catch (error) {
        failures.push(error);
      }
      if (browser && browser.child.exitCode === null && browser.child.signalCode === null) {
        try {
          await stopProcess(browser, "SIGTERM");
        } catch (error) {
          failures.push(error);
        }
      }
      if (browser?.configPath) {
        try {
          await rm(browser.configPath, { force: true });
        } catch (error) {
          failures.push(error);
        }
      }
      browser = undefined;
      if (appProxyBridge) {
        try {
          await appProxyBridge.close();
        } catch (error) {
          failures.push(error);
        }
        appProxyBridge = undefined;
      }
      if (gameRelay) {
        try {
          await gameRelay.close();
        } catch (error) {
          failures.push(error);
        }
        gameRelay = undefined;
      }
      if (hostsMounted) {
        try {
          command("umount", ["/etc/hosts"], "Approved game hosts removal");
          hostsMounted = false;
          assertStaticEgressConfiguration(
            await readFile("/etc/hosts", "utf8"),
            await readFile("/etc/nsswitch.conf", "utf8"),
            await readFile("/etc/resolv.conf", "utf8"),
            input.target,
          );
        } catch (error) {
          failures.push(error);
        }
      }
      try {
        await rm(activeHostsPath, { force: true });
      } catch (error) {
        failures.push(error);
      }
      if (failures.length) {
        throw new TestplayCleanupError("cleanup_game_route", failures[0]);
      }
      routeClosed = true;
    })();
    routeCloseInFlight = cleanup;
    cleanup.then(
      () => { if (routeCloseInFlight === cleanup) routeCloseInFlight = undefined; },
      () => { if (routeCloseInFlight === cleanup) routeCloseInFlight = undefined; },
    );
    return cleanup;
  }

  async function assertCurrentStartInputs() {
    assertRuntimeConfigCurrent(publication);
    const current = await loadLaunchInputs(resolve(handoff.configPath));
    if (current.target !== handoff.target ||
        testplayInputFingerprint(current) !== handoff.inputFingerprint) {
      throw new Error("Launch configuration or approved target changed before explicit start");
    }
    if (!readyPacDigest || await readActivePacState(current.pacStateFile) !== readyPacDigest) {
      throw new Error("APP Proxy/PAC readiness changed before explicit start");
    }
    return current;
  }

  async function enableGameRoute() {
    if (phase !== "READY" || routeActive) throw new Error("Explicit game-egress start is not available");
    const attempt = routeStartGuard.begin();
    phase = "STARTING";
    try {
      const current = await assertCurrentStartInputs();
      routeStartGuard.assertCurrent(attempt);
      await sendHostGameEgressCommand(gameControlPath, handoff.token, "START");
      routeStartGuard.assertCurrent(attempt);
      const baseHosts = await readFile(current.network.hostsFile, "utf8");
      routeStartGuard.assertCurrent(attempt);
      const approvedHosts = buildApprovedGameHostsFile(baseHosts, handoff.target);
      await acquireCurrentRouteResource(routeStartGuard, attempt, async () => {
        await writeFile(activeHostsPath, approvedHosts, { mode: 0o600, flag: "wx" });
        return { close: () => rm(activeHostsPath, { force: true }) };
      });
      routeStartGuard.assertCurrent(attempt);
      command("mount", ["--bind", activeHostsPath, "/etc/hosts"], "Approved target hosts activation");
      hostsMounted = true;
      routeStartGuard.assertCurrent(attempt);
      const mountedHosts = await readFile("/etc/hosts", "utf8");
      routeStartGuard.assertCurrent(attempt);
      if (mountedHosts !== approvedHosts) {
        throw new Error("Approved target hosts mount readback failed");
      }
      gameRelay = await acquireCurrentRouteResource(routeStartGuard, attempt,
        () => createGameLoopbackRelay({ gameSocket: gameTunnelPath, port: 443 }));
      routeStartGuard.assertCurrent(attempt);
      const listeners = command("ss", ["-H", "-ltnp", "sport = :443"], "Game relay listener readback")
        .toString("utf8").split("\n").filter(Boolean);
      if (!listeners.some((line) => line.trim().split(/\s+/u)[3] === "127.0.0.6:443" &&
          line.includes(`pid=${process.pid},`))) {
        throw new Error("Approved game loopback relay listener was not confirmed");
      }
      const pac = await readFile(join(current.appData, "pac", "proxy.pac"), "utf8");
      routeStartGuard.assertCurrent(attempt);
      proxyPort = getAppProxyPortFromPac(pac);
      appProxyBridge = await acquireCurrentRouteResource(routeStartGuard, attempt,
        () => createAppProxyBridge({ socketPath: appProxySocket, proxyPort, target: current.target }));
      routeStartGuard.assertCurrent(attempt);
      await sendHostBrowserHttpsEgressCommand(
        browserHttpsControlPath, handoff.browserHttpsToken, "START",
      );
      routeStartGuard.assertCurrent(attempt);
      routeActive = true;
      routeStartGuard.activate(attempt);
      phase = "ACTIVE";
      const expiresAt = Math.min(
        Date.parse(publication.workerReferenceUntil),
        Date.parse(publication.manifestExpiresAt),
      );
      expirationTimer = setTimeout(() => {
        void closeGameRoute().then(() => {
          process.stdout.write("Runtime Config validity ended; the approved game route is closed.\n");
        }).catch(() => {
          interrupted = true;
          notifyInterrupt({});
        });
      }, Math.max(0, expiresAt - Date.now()));
      expirationTimer.unref();
    } catch (error) {
      await closeGameRoute();
      throw error;
    }
  }

  async function launchBrowser(binary) {
    if (phase !== "ACTIVE" || !routeActive || browser) {
      throw new Error("Browser launch is unavailable in the current testplay state");
    }
    const current = await assertCurrentStartInputs();
    if (getAppProxyPortFromPac(await readFile(join(current.appData, "pac", "proxy.pac"), "utf8")) !== proxyPort) {
      throw new Error("APP Proxy listener changed after the explicit start");
    }
    const startedBrowser = await startIsolatedChromium({
      binary,
      appProxySocket,
      browserHttpsTunnelSocket: browserHttpsTunnelPath,
      target: handoff.target,
      runDirectory: handoff.sessionDirectory,
      proxyCaPath: join(current.appData, "ca", "fusou_ca_cert.pem"),
      privateCertutil: join(dirname(handoff.configPath), "tools", "certutil"),
      environment: input.appEnv,
    });
    if (phase !== "ACTIVE" || !routeActive) {
      await stopProcess(startedBrowser, "SIGTERM", undefined, "isolated browser");
      await rm(startedBrowser.configPath, { force: true });
      throw new Error("The approved game route closed during browser launch");
    }
    browser = startedBrowser;
    const exited = await Promise.race([
      startedBrowser.done.then(() => true),
      delay(250, false),
    ]);
    if (exited || phase !== "ACTIVE" || !routeActive) {
      throw new Error("Isolated Chromium did not remain active");
    }
  }

  const applicationShutdown = createAppShutdownController({
    closeGameRoute,
    stopApp: () => {
      reportProverMemory?.();
      reportProverMemory = undefined;
      return stopProcess(app, "SIGINT", appPidFile, "APP in private D-Bus");
    },
    assertPacRestored: () => assertPacStateAbsent(input.pacStateFile),
    setPhase: (nextPhase) => { phase = nextPhase; },
    onComplete: () => { operatorEnded = true; },
  });
  const stopApplication = () => applicationShutdown.stop();

  try {
    await assertPacStateAbsent(input.pacStateFile);
    const appCaMounts = await createTestplayAppCaMounts(
      input.network, handoff.sessionDirectory, input.originAnchor,
    );
    await configureIsolatedNamespace(input, appCaMounts);
    assertRuntimeConfigCurrent(publication);
    const serviceEnv = buildServiceEnvironment(process.env, {
      HOME: input.appEnv.HOME,
      XDG_CONFIG_HOME: input.appEnv.XDG_CONFIG_HOME,
      XDG_DATA_HOME: input.appEnv.XDG_DATA_HOME,
      XDG_CACHE_HOME: input.appEnv.XDG_CACHE_HOME,
      XDG_STATE_HOME: input.appEnv.XDG_STATE_HOME,
    });
    relay = startProcess(input.network.loopbackRelayBinary, [],
      buildServiceEnvironment(serviceEnv, {
        FUSOU_TESTPLAY_EGRESS_SOCKET_DIRECTORY: input.network.relaySocketDirectory,
      }));
    await waitForLoopbackRelay(relay);
    if (interrupted) throw new Error("Testplay launch interrupted before Notary start");
    notary = startProcess(input.notaryBinary, ["serve", input.notaryConfig], {
      ...serviceEnv, MALLOC_TRIM_THRESHOLD_: "4194304",
    });
    await waitForNotary(notary, input.port);
    const notaryExecutableSha256 = await waitForRunningExecutable(
      notary, input.notaryBinarySha256, "Notary", undefined,
      (pid) => { reportNotaryMemory = monitorProcessPeakRss("notary", pid); },
    );
    if (interrupted) throw new Error("Testplay launch interrupted before APP start");
    assertRuntimeConfigCurrent(publication);

    const env = buildTestplayChildEnvironment(process.env, input.appEnv);
    env.PATH = buildIsolatedSystemCommandEnvironment(process.env).PATH;
    delete env.DBUS_SESSION_BUS_ADDRESS;
    console.log("The dedicated-service allowlist is active; Notary and APP share its isolated network namespace.");
    console.log("In the APP select Auto Listen, keep Run Proxy Server on and Open KanColle off, then press Start.");
    appRunDirectory = await mkdtemp(join(input.profile, ".testplay-app-"));
    appPidFile = join(appRunDirectory, "pid");
    const appBusFile = join(appRunDirectory, "bus");
    env.GTK_MODULES = "gail:atk-bridge";
    env.MALLOC_TRIM_THRESHOLD_ = "0";
    env.MALLOC_ARENA_MAX = "2";
    env.FUSOU_TESTPLAY_STAGE_RSS = "1";
    env.FUSOU_TESTPLAY_LOW_MEMORY = "1";
    if (interrupted) return 130;
    app = startProcess("dbus-run-session", ["--", "bash", "-c",
      'set -eu; umask 077; dbus-update-activation-environment HOME XDG_DATA_HOME XDG_CONFIG_HOME XDG_CACHE_HOME XDG_STATE_HOME DCONF_PROFILE; printf "%s\\n" "$DBUS_SESSION_BUS_ADDRESS" > "$2"; printf "%s\\n" "$$" > "$1"; shift 2; exec "$@"',
      "fusou-testplay", appPidFile, appBusFile, input.appBinary], env);
    const appExecutableSha256 = await waitForRunningExecutable(
      app, input.appBinarySha256, "APP", appPidFile,
      (pid) => {
        verifiedAppPid = pid;
        reportProverMemory = monitorProcessPeakRss("prover", pid);
      },
    );
    await persistExecutionArtifacts(
      input.profile, publication, launcher, appExecutableSha256, notaryExecutableSha256,
    );
    control = await createIsolatedControlServer(controlPath, handoff.token, async (request) => {
      if (request.action === "APP" && phase === "APP_STARTING") {
        return readAppReadiness(appPidFile, appBusFile, env, handoff.target);
      }
      if (request.action === "STATUS" && (phase === "APP_STARTING" || phase === "READY")) {
        return readAppReadiness(appPidFile, appBusFile, env);
      }
      if (request.action === "READY") {
        if (phase !== "APP_STARTING") throw new Error("Invalid ready confirmation state");
        const readiness = await readAppReadiness(appPidFile, appBusFile, env);
        if (readiness.state !== "APP_READINESS_READBACK" || readiness.report?.overall?.status !== "ready") {
          return { state: "READY_NOT_CONFIRMED", readiness };
        }
        try {
          readyPacDigest = await readActivePacState(input.pacStateFile);
        } catch {
          return { state: "READY_NOT_CONFIRMED", code: "pac_state_not_confirmed", readiness };
        }
        phase = "READY";
        await recordAppRss("app_ready");
        return { state: "READY_CONFIRMED", readiness };
      }
      if (request.action === "START") {
        await recordAppRss("app_before_start");
        const binary = await findInstalledChromiumBinary().catch((error) => {
          console.error(error.message);
          throw error;
        });
        await enableGameRoute();
        await recordAppRss("app_game_route_ready");
        try {
          await launchBrowser(binary);
          await recordAppRss("app_browser_ready");
          return { state: "BROWSER_ISOLATED" };
        } catch (error) {
          console.error(error.message);
          await closeGameRoute();
          throw error;
        }
      }
      if (request.action === "END") {
        return stopApplication();
      }
      throw new Error("Unsupported isolated testplay action");
    });
    const first = await Promise.race([
      app.done.then((status) => ({ application: status })),
      notary.done.then(() => ({ stopped: "Notary" })),
      relay.done.then(() => ({ stopped: "Isolated loopback relay" })),
      interruption,
    ]);
    if (first.stopped && !interrupted) throw new Error(`${first.stopped} stopped while the APP was running`);
    if (first.application) await assertPacStateAbsent(input.pacStateFile);
    return interrupted ? 130 : (operatorEnded ? 0 : (first.application?.code ?? 1));
  } finally {
    const cleanupFailures = [];
    for (const [code, cleanup] of [
      ["cleanup_game_route", () => closeGameRoute()],
      ["cleanup_browser_process", () => stopProcess(browser, "SIGTERM", undefined, "isolated browser")],
      ["cleanup_application_end", () => stopApplication()],
      ["cleanup_pac_state_readback", () => assertPacStateAbsent(input.pacStateFile)],
      ["cleanup_notary_process", () => {
        reportNotaryMemory?.();
        return stopProcess(notary, "SIGTERM", undefined, "Notary");
      }],
      ["cleanup_relay_process", () => stopProcess(relay, "SIGTERM", undefined, "loopback relay")],
      ...(!applicationShutdown.failure ? [
        ["cleanup_control_socket", () => control?.close()],
        ["cleanup_app_run_directory", () =>
          appRunDirectory && rm(appRunDirectory, { recursive: true })],
      ] : []),
    ]) {
      try {
        await cleanup();
      } catch (error) {
        cleanupFailures.push(error instanceof TestplayCleanupError
          ? error
          : new TestplayCleanupError(code, error));
      }
    }
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
    throwCleanupFailures("Isolated runtime cleanup failed", cleanupFailures);
  }
}

export async function createTestplaySessionDirectory(profile) {
  const directory = await mkdtemp(join(profile, ".testplay-"));
  await chmod(directory, 0o700);
  return directory;
}

export async function launchTestplay(configPath, checkOnly, testDependencies = {}) {
  const dependencies = {
    loadLaunchInputs,
    prepareIsolation: prepareTestplayIsolation,
    setRunStage: setTestplayRunStage,
    requireInteractiveTerminal,
    assertHostPrerequisites: assertTestplayHostPrerequisites,
    command,
    refreshRuntimeConfig,
    checkNotaryOperationalPreflight,
    assertApprovedTestplayTarget,
    buildServiceEnvironment,
    buildTestplayChildEnvironment,
    startProcess,
    waitForHostBroker,
    waitForIsolatedControl,
    readOperatorCommand,
    createHostGameEgressBroker,
    createHostBrowserHttpsEgressBroker,
    sendIsolatedControl,
    readActivePacState,
    assertPacStateAbsent,
    stopController,
    stopProcess,
    environment: process.env,
    ...testDependencies,
  };
  if (process.platform !== "linux") throw new Error("The testplay launcher requires same-host Linux");
  if (testDependencies.prepareIsolation || !testDependencies.loadLaunchInputs) {
    await dependencies.prepareIsolation(configPath);
  }
  const input = await dependencies.loadLaunchInputs(configPath);
  if (dependencies.diagnostics && input.runProfile?.runId !== dependencies.diagnostics.runId) {
    throw new Error("Testplay profile no longer matches this diagnostic run");
  }
  if (!checkOnly) {
    dependencies.assertHostPrerequisites({
      environment: dependencies.environment,
      commandImpl: dependencies.command,
      requireTerminal: dependencies.requireInteractiveTerminal,
    });
  }
  const diagnostics = dependencies.diagnostics;
  let interrupted = false;
  let notifyInterrupt;
  const interruption = new Promise((resolve) => { notifyInterrupt = resolve; });
  const onSignal = () => {
    if (!interrupted) diagnostics?.record("operator_interrupt");
    interrupted = true;
    notifyInterrupt({});
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  let candidateEvidence;
  let publication;
  let sessionDirectory;
  let gameEgress;
  let serviceBroker;
  let isolated;
  let diagnosticsOutput;
  let controlReady = false;
  let isolatedEnded = false;
  let isolatedEndAttempted = false;
  let isolatedEndFailure;
  let preserveRecoveryState = false;
  let runStageManaged = false;
  let readyPacDigest;
  let sessionToken;
  let browserHttpsToken;
  let browserHttpsEgress;

  function recheckCandidate(currentInput) {
    assertRuntimeConfigCurrent(publication);
    if (!candidateEvidence) throw new Error("Runtime Config candidate was not independently checked");
    dependencies.checkNotaryOperationalPreflight({
      ...candidateEvidence,
      policy: { ...input.trust.policy, now_ms: Date.now() },
    });
    dependencies.assertApprovedTestplayTarget(currentInput.target, candidateEvidence.independentInputs);
  }

  async function recheckLaunchInputs(expectedFingerprint, expectedTarget) {
    const currentInput = await dependencies.loadLaunchInputs(configPath);
    if (currentInput.target !== expectedTarget ||
        testplayInputFingerprint(currentInput) !== expectedFingerprint) {
      throw new Error("Launch configuration or approved target changed during testplay preparation");
    }
    recheckCandidate(currentInput);
    return currentInput;
  }

  const controlPath = () => join(sessionDirectory, "controller.sock");
  async function operatorInput(prompt) {
    const failureSignals = [
      interruption.then(() => "Interactive testplay was interrupted"),
    ];
    if (isolated) failureSignals.push(isolated.done.then(() => "Isolated APP/Notary runtime stopped"));
    if (serviceBroker) {
      failureSignals.push(serviceBroker.done.then(() => "Host-side dedicated-service broker stopped"));
    }
    return dependencies.readOperatorCommand(prompt, failureSignals);
  }

  const requestIsolatedEnd = createSingleFlight(async () => {
    isolatedEndAttempted = true;
    try {
      const result = await dependencies.sendIsolatedControl(
        controlPath(), sessionToken, "END",
      );
      isolatedEnded = true;
      return result;
    } catch (error) {
      isolatedEndFailure = error instanceof TestplayCleanupError
        ? error
        : new TestplayCleanupError("cleanup_application_end", error);
      preserveRecoveryState = true;
      throw isolatedEndFailure;
    }
  });

  const verifyCandidate = async ({ envelopeRaw, trustedSigner, policy, independentInputs }) => {
    if (interrupted) throw new Error("Testplay launch interrupted before publication");
    if (trustedSigner.key_id !== input.trust.trusted_signer.key_id ||
        trustedSigner.public_key_spki !== input.trust.trusted_signer.public_key_spki ||
        policy.manifest_url !== input.trust.policy.manifest_url) {
      throw new Error("APP and Notary approvals reference different Runtime Config trust");
    }
    const evidence = {
      envelopeRaw, trustedSigner,
      policy: { ...input.trust.policy, now_ms: Date.now() },
      independentInputs: Object.fromEntries(Object.entries(independentInputs)
        .map(([key, value]) => [key, Buffer.from(value)])),
      registrationRaw: input.registrationRaw,
      approvedRegistrationSha256: input.approvedRegistrationSha256,
      notaryPublicConfigRaw: input.notaryPublicConfigRaw,
      sessionRegistryRaw: input.sessionRegistryRaw,
    };
    dependencies.checkNotaryOperationalPreflight(evidence);
    dependencies.assertApprovedTestplayTarget(input.target, independentInputs);
    candidateEvidence = {
      ...evidence,
      envelopeRaw: Buffer.from(envelopeRaw),
      trustedSigner: structuredClone(trustedSigner),
    };
  };

  try {
    if (!checkOnly) {
      let status = await dependencies.refreshRuntimeConfig(input.runtimeConfig, "--status");
      if (status.state !== "INSTALLED_READBACK_VERIFIED" ||
          typeof status.workerReferenceUntil !== "string") {
        const resumed = await dependencies.refreshRuntimeConfig(
          input.runtimeConfig, "--resume", { verifyCandidate, launchPath: configPath },
        );
        if (resumed.state !== "INSTALLED_NO_FRESHNESS_VERIFIED") {
          throw new Error(
            `Pending Runtime Config operation remains unresolved (${resumed.state ?? "unknown state"})`,
          );
        }
        status = await dependencies.refreshRuntimeConfig(input.runtimeConfig, "--status");
        if (status.state !== "INSTALLED_READBACK_VERIFIED" ||
            typeof status.workerReferenceUntil !== "string") {
          throw new Error("Runtime Config status did not confirm the resumed Release");
        }
      }
      console.log(JSON.stringify({
        event: "testplay_runtime_config_status_verified",
        epoch: status.epoch,
        workerReferenceUntil: status.workerReferenceUntil,
      }));
    }
    publication = await dependencies.refreshRuntimeConfig(
      input.runtimeConfig, checkOnly ? "--prepare" : "--apply",
      { verifyCandidate, launchPath: configPath },
    );
    if (checkOnly) {
      console.log(JSON.stringify({ ...publication, notary: "OFFLINE_PREFLIGHT_VERIFIED" }));
      return 0;
    }
    if (interrupted) return 130;
    if (publication.state !== "INSTALLED_AND_FRESHNESS_VERIFIED") {
      throw new Error("Runtime Config is unavailable at isolated APP launch");
    }
    assertRuntimeConfigCurrent(publication);
    diagnostics?.record("runtime_freshness_verified", {
      gameRouteValidUntil: new Date(Math.min(
        Date.parse(publication.workerReferenceUntil),
        Date.parse(publication.manifestExpiresAt),
      )).toISOString(),
    });
    const inputFingerprint = testplayInputFingerprint(input);
    await recheckLaunchInputs(inputFingerprint, input.target);
    if (input.runProfile?.runId) {
      await dependencies.setRunStage(configPath, input.runProfile.runId, "running");
      runStageManaged = true;
    }
    console.log(`Runtime Config epoch ${publication.epoch} is published and Freshness-verified.`);
    serviceBroker = dependencies.startProcess(process.execPath, [input.network.hostBrokerScript],
      dependencies.buildServiceEnvironment(dependencies.environment));
    await dependencies.waitForHostBroker(serviceBroker, input.network.hostSocketDirectory);
    if (interrupted) return 130;

    sessionDirectory = await createTestplaySessionDirectory(input.profile);
    sessionToken = randomBytes(32).toString("hex");
    const egressUntil = new Date(Math.min(
      Date.parse(publication.workerReferenceUntil),
      Date.parse(publication.manifestExpiresAt),
    )).toISOString();
    gameEgress = await dependencies.createHostGameEgressBroker({
      target: input.target,
      socketDirectory: sessionDirectory,
      token: sessionToken,
      expiresAt: egressUntil,
      onDiagnostic: diagnostics ? (observation) => {
        const projected = projectGameTunnelDiagnostic(observation);
        if (projected) {
          const { event, ...fields } = projected;
          diagnostics.record(event, fields);
        }
      } : undefined,
    });
    browserHttpsToken = randomBytes(32).toString("hex");
    browserHttpsEgress = await dependencies.createHostBrowserHttpsEgressBroker({
      socketDirectory: sessionDirectory,
      token: browserHttpsToken,
      expiresAt: egressUntil,
      onDenied: diagnostics ? (observation) => {
        const projected = projectBrowserHttpsDenied({ event: "testplay_browser_https_denied", ...observation });
        if (projected) {
          const { event, ...fields } = projected;
          diagnostics.record(event, fields);
          console.error(JSON.stringify(projected));
        }
      } : undefined,
    });
    const handoffPath = join(sessionDirectory, "launch-handoff.json");
    await writeFile(handoffPath, JSON.stringify({
      schemaVersion: 1,
      configPath,
      sessionDirectory,
      token: sessionToken,
      target: input.target,
      publication,
      inputFingerprint,
      gameControlPath: gameEgress.controlPath,
      gameTunnelPath: gameEgress.tunnelPath,
      browserHttpsToken,
      browserHttpsControlPath: browserHttpsEgress.controlPath,
      browserHttpsTunnelPath: browserHttpsEgress.tunnelPath,
    }), { mode: 0o600, flag: "wx" });
    const isolatedEnv = dependencies.buildTestplayChildEnvironment(dependencies.environment, input.appEnv);
    isolated = dependencies.startProcess("unshare", [
      "--map-root-user", "--mount", "--net", "--",
      process.execPath, "--experimental-strip-types", fileURLToPath(import.meta.url),
      "--isolated-runtime", handoffPath,
    ], isolatedEnv, diagnostics ? ["ignore", "pipe", "pipe"] : ["ignore", "inherit", "inherit"]);
    diagnosticsOutput = diagnostics?.observeOutput(isolated.child);
    await dependencies.waitForIsolatedControl(controlPath(), isolated);
    controlReady = true;
    console.log("The APP is running with the dedicated service allowlist; game-host DNS and egress remain closed.");
    async function appAction(action, quiet = false) {
      const { ok, ...status } = await dependencies.sendIsolatedControl(
        controlPath(), sessionToken, action,
      );
      diagnostics?.record(action === "APP" ? "app_proxy_start_observation" : "app_readiness_status", status);
      if (!quiet) console.log(JSON.stringify(status));
      return status;
    }
    const prepared = await appAction("APP");
    if (prepared.state === "APP_PROXY_START_REQUESTED") {
      console.log("APP Proxy start requested with Open KanColle off. Waiting up to 30 seconds for readiness...");
      const deadline = Date.now() + 30_000;
      let status;
      do {
        status = await appAction("STATUS", true);
        const overall = status.report?.overall?.status;
        if (overall && !["pending", "not_started"].includes(overall)) break;
        if (interrupted || Date.now() >= deadline) break;
        await delay(Math.min(2000, Math.max(0, deadline - Date.now())));
      } while (!interrupted && Date.now() < deadline);
      console.log(JSON.stringify(status));
    } else {
      console.log("APP startup needs attention. Retry APP, or select Auto Listen, keep Proxy and Open App on, keep Open KanColle off, then press APP Start.");
    }
    async function readOperatorCommand(prompt, beforeReady = false) {
      for (;;) {
        const action = await operatorInput(prompt);
        if (action === "STATUS" || (beforeReady && action === "APP")) {
          await appAction(action);
          continue;
        }
        if (action === "END" || action === (beforeReady ? "READY" : "START")) return action;
        console.log(beforeReady ? "Waiting for APP readiness. Use APP, STATUS, READY or END." : "Use STATUS, START or END.");
      }
    }
    for (;;) {
      const readiness = await readOperatorCommand(
        "Type STATUS to read APP readiness, APP to retry startup, READY after Overall: ready, or END to cancel: ",
        true,
      );
      if (!acceptOperatorCommand(readiness, "READY")) {
        diagnostics?.record("operator_end");
        await requestIsolatedEnd();
        return 0;
      }
      const readyInput = await recheckLaunchInputs(inputFingerprint, input.target);
      const confirmed = await appAction("READY");
      if (confirmed.state === "READY_NOT_CONFIRMED") {
        console.log("APP readiness has not been confirmed. Wait and retry STATUS or READY; the game route remains closed.");
        continue;
      }
      if (confirmed.state !== "READY_CONFIRMED") throw new Error("Unexpected APP readiness confirmation");
      readyPacDigest = await dependencies.readActivePacState(readyInput.pacStateFile);
      break;
    }
    diagnostics?.record("ready_confirmed");
    console.log("Readiness and isolated APP PAC state are confirmed. No game-host route is open yet.");
    const start = await readOperatorCommand(
      "Type START to open the game in isolated Chromium, STATUS to recheck readiness, or END to cancel: ",
    );
    if (!acceptOperatorCommand(start, "START")) {
      diagnostics?.record("operator_end");
      await requestIsolatedEnd();
      return 0;
    }
    await recheckLaunchInputs(inputFingerprint, input.target);
    if (await dependencies.readActivePacState(input.pacStateFile) !== readyPacDigest) {
      throw new Error("APP Proxy/PAC readiness changed before explicit start");
    }
    diagnostics?.record("operator_start");
    const started = await dependencies.sendIsolatedControl(controlPath(), sessionToken, "START");
    if (started.state !== "BROWSER_ISOLATED") {
      throw new Error("Isolated Chromium startup was not confirmed");
    }
    diagnostics?.record("browser_started");
    console.log(`Isolated Chromium opened ${BROWSER_GAME_URL}.`);
    console.log("The approved game server still uses the APP Proxy. Type END to close this run.");
    if (await operatorInput("Type END to close this run: ") !== "END") {
      throw new Error("Expected END");
    }
    diagnostics?.record("operator_end");
    await requestIsolatedEnd();
    await waitForControllerExit(isolated, dependencies.stopController);
    return 0;
  } finally {
    const cleanupFailures = [];
    async function attemptCleanup(code, operation) {
      try {
        await operation();
      } catch (error) {
        preserveRecoveryState = true;
        cleanupFailures.push(error instanceof TestplayCleanupError
          ? error
          : new TestplayCleanupError(code, error));
      }
    }
    await attemptCleanup("cleanup_game_egress", async () => gameEgress?.disable());
    await attemptCleanup("cleanup_browser_https_egress", async () => browserHttpsEgress?.disable());
    if (isolated && !isolatedEnded && !isolatedEndFailure &&
        controlReady && isolated.child.exitCode === null && isolated.child.signalCode === null) {
      await attemptCleanup("cleanup_application_end", requestIsolatedEnd);
    }
    if (isolated && isolatedEnded) {
      await attemptCleanup("cleanup_controller", () =>
        waitForControllerExit(isolated, dependencies.stopController));
    } else if (isolated && !isolatedEndFailure) {
      await attemptCleanup("cleanup_controller", async () => {
        const stopped = await dependencies.stopController(isolated, "SIGINT");
        if (!stopped || stopped.code !== 0 || stopped.signal) {
          throw new Error("isolated runtime exit status was not successful");
        }
      });
    }
    if (isolatedEndFailure) {
      preserveRecoveryState = true;
      if (!cleanupFailures.includes(isolatedEndFailure)) cleanupFailures.push(isolatedEndFailure);
    }
    if (diagnosticsOutput) {
      await Promise.race([diagnosticsOutput, delay(2_000, undefined, { ref: false })]);
    }
    await attemptCleanup("cleanup_game_egress", async () => gameEgress?.close());
    await attemptCleanup("cleanup_browser_https_egress", async () => browserHttpsEgress?.close());
    let pacStateAbsent = false;
    if (runStageManaged) {
      await attemptCleanup("cleanup_pac_state_readback", async () => {
        await dependencies.assertPacStateAbsent(input.pacStateFile);
        pacStateAbsent = true;
      });
    }
    await attemptCleanup("cleanup_service_broker", () =>
      stopAndCleanHostEgressBroker(
        dependencies.stopProcess, serviceBroker, input.network.hostSocketDirectory,
      ));
    if (sessionDirectory && !preserveRecoveryState) {
      await attemptCleanup("cleanup_session_directory", () =>
        rm(sessionDirectory, { recursive: true }));
    }
    if (runStageManaged) {
      const finalStage = pacStateAbsent && !preserveRecoveryState && cleanupFailures.length === 0
        ? "ended"
        : "recovery_required";
      await attemptCleanup("cleanup_testplay_profile_state", () =>
        dependencies.setRunStage(configPath, input.runProfile.runId, finalStage));
    }
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
    if (preserveRecoveryState) {
      console.error("Testplay recovery state was preserved; verify APP PAC restoration before cleanup.");
    }
    throwCleanupFailures("Testplay cleanup failed", cleanupFailures);
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  if (args[0] === "--isolated-runtime") {
    const [, configPath, ...extra] = args;
    try {
      if (!configPath || extra.length) throw new Error("Invalid internal isolated-runtime invocation");
      process.exitCode = await launchIsolatedRuntime(resolve(configPath));
    } catch (error) {
      console.error(`isolated testplay runtime: ${error.message}`);
      process.exitCode = 1;
    }
} else if (args[0] === "--isolated-preflight") {
  const [, handoffPath, ...extra] = args;
  try {
    if (!handoffPath || extra.length) throw new Error("Invalid internal isolated-preflight invocation");
    process.exitCode = await launchIsolatedPreflight(resolve(handoffPath));
  } catch (error) {
    console.error(`isolated testplay preflight: ${error.message}`);
    process.exitCode = 1;
  }
  } else {
  const prepareIsolationOnly = args.at(-1) === "--prepare-isolation";
  if (prepareIsolationOnly) args.pop();
  const cleanupIsolationOnly = args.at(-1) === "--cleanup-isolation";
  if (cleanupIsolationOnly) args.pop();
  const resumeEvidenceOnly = args.at(-1) === "--resume-evidence";
  if (resumeEvidenceOnly) args.pop();
  const checkOnly = args.at(-1) === "--check";
  if (checkOnly) args.pop();
  const [path, ...extra] = args;
  try {
    if ((prepareIsolationOnly && cleanupIsolationOnly) ||
        ((prepareIsolationOnly || cleanupIsolationOnly || resumeEvidenceOnly) && checkOnly) ||
        (resumeEvidenceOnly && (prepareIsolationOnly || cleanupIsolationOnly)) ||
        path?.startsWith("--") || extra.length) {
      throw new Error(
        "Usage: pnpm tlsn:testplay [LAUNCH_CONFIG_JSON] [--prepare-isolation|--cleanup-isolation|--resume-evidence|--check]",
      );
    }
    const configPath = resolveTestplayLaunchConfig(path, process.env.FUSOU_TESTPLAY_LAUNCH_CONFIG);
    if (prepareIsolationOnly) {
      console.log(JSON.stringify(await prepareTestplayIsolation(configPath), null, 2));
      process.exitCode = 0;
    } else if (cleanupIsolationOnly) {
      console.log(JSON.stringify(await cleanupTestplayIsolation(configPath), null, 2));
      process.exitCode = 0;
    } else if (resumeEvidenceOnly) {
      console.log(JSON.stringify(
        await resumeTestplayEvidenceCleanup(configPath),
        null,
        2,
      ));
      process.exitCode = 0;
    } else if (checkOnly) {
      process.exitCode = await launchTestplay(configPath, true);
    } else {
      process.exitCode = await launchTestplayOneCommand(configPath);
    }
  } catch (error) {
    console.error(`tlsn:testplay: ${error.message}`);
    process.exitCode = 1;
  }
}
}
