import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { createConnection, createServer } from "node:net";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse as parseToml } from "smol-toml";

import { parseOriginInventory, parseTargetApproval } from "../src/origin-trust-contract.mjs";
import { refreshRuntimeConfig } from "./first-testplay-refresh.mjs";
import { checkNotaryOperationalPreflight } from "./notary-operational-preflight.mjs";
import {
  assertRuntimeConfigCurrent,
  buildApprovedGameHostsFile,
  createAppProxyBridge,
  createGameLoopbackRelay,
  createHostGameEgressBroker,
  getAppProxyPortFromPac,
  sendHostGameEgressCommand,
  startIsolatedChromium,
} from "./first-testplay-game-egress.mjs";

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
  "cleanup_session_directory",
  "cleanup_service_broker",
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
  await mkdir(directory, { mode: 0o700 });
  await chmod(directory, 0o700);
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

export function resolveTestplayLaunchConfig(path, environmentPath) {
  return resolve(path || environmentPath || defaultLaunchConfig);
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
    loaded.proxy.capture_enabled === true &&
    loaded.app?.auth?.allow_anonymous_auth_bootstrap === false &&
    loaded.app?.auth?.allow_pending_upload_retry === false &&
    loaded.app?.auth?.deny_auth === false &&
    loaded.app?.autostart?.enable === false;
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
  ]), "hex");
}

export function requireInteractiveTerminal(stdin = process.stdin, stdout = process.stdout) {
  if (!stdin?.isTTY || !stdout?.isTTY) {
    throw new Error("Interactive testplay requires a terminal; no Runtime Config was published");
  }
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

async function loadLaunchInputs(configPath) {
  const at = (value, label) => resolve(dirname(configPath), pathInput(value, label));
  const label = configPath === defaultLaunchConfig
    ? ".tlsn-testplay/launch.json (see tlsn-testplay.example.json)"
    : "testplay launch configuration";
  const config = await readJson(configPath, label, { privateFile: true });
  const launchConfigSha256 = sha256(await readFile(configPath), "hex");
  const { notary, app } = config;
  if (config.schemaVersion !== 1 || !notary || !app) throw new Error("Invalid testplay launch configuration");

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
  await verifyDigest(localNotary.origin_trust_anchor_der, notary.anchorSha256, "hex", "Notary Web PKI anchor DER");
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
  const profile = at(app.profileDirectory, "isolated APP profile");
  if (profile === homedir()) throw new Error("Use a dedicated APP profile outside the normal APP data");
  await privateDirectory(profile, "isolated APP profile");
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
  const namespaceDirectory = at(networkConfig.namespaceDirectory, "isolated network policy directory");
  const trustOverlayDirectory = at(networkConfig.trustOverlayDirectory, "isolated CA overlay directory");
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
  await verifyDigest(hostBrokerScript, networkConfig.hostBrokerSha256, "hex", "host-side egress broker");
  await verifyDigest(loopbackRelayBinary, networkConfig.loopbackRelaySha256, "hex", "isolated loopback relay");
  const egressProbeScript = join(namespaceDirectory, "run-egress-test.sh");
  const egressCheckScript = join(namespaceDirectory, "check-egress.sh");
  const denyTargetScript = join(namespaceDirectory, "deny-target.py");
  await verifyDigest(egressProbeScript, networkConfig.egressProbeSha256, "hex", "isolated egress probe");
  await verifyDigest(egressCheckScript, networkConfig.egressCheckSha256, "hex", "isolated egress check");
  await verifyDigest(denyTargetScript, networkConfig.denyTargetSha256, "hex", "isolated deny target");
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
  const auth = await readJson(join(appData, "fusou-auth-session.json"), "dedicated APP Auth session", { privateFile: true });
  const device = await readJson(join(appData, "fusou-auth-device-key.json"), "registered APP device key", { privateFile: true });
  if (!auth?.access_token || !auth?.refresh_token ||
      !device?.device_id || !device.public_key || !device.secret_key) {
    throw new Error("Prepare a current dedicated Auth session and registered device before launch");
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
    notaryConfig, trust,
    notaryPublicConfigRaw, approvedRegistrationSha256: notary.registrationSha256,
    registrationRaw: await readFile(registration),
    sessionRegistryRaw: await readFile(await file(sessionRegistry, "Session Authority registry")),
    network: {
      hostBrokerScript, hostSocketDirectory, loopbackRelayBinary, namespaceDirectory,
      trustOverlayCertificates, trustOverlayLocalCertificates, egressProbeScript,
      hostsFile, nsswitchFile, resolvFile,
    },
    appData,
    pacStateFile: join(appData, "linux-pac-settings.state"),
    launchConfigSha256,
    appConfigSha256: sha256(appConfigRaw, "hex"),
    appEnv: {
      ...buildTestplayChildEnvironment(process.env),
      ...limits, HOME: home, DCONF_PROFILE: dconfProfile, XDG_DATA_HOME: xdgData,
      XDG_CONFIG_HOME: xdgConfig, XDG_CACHE_HOME: xdgCache, XDG_STATE_HOME: xdgState,
    },
  };
}

function command(binary, args, label, { input, timeout = 8_000, env, includeOutput = false } = {}) {
  const result = spawnSync(binary, args, { input, timeout, maxBuffer: 65_536, env });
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

export async function waitForRunningExecutable(running, expectedSha256, label, pidFile) {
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
    if (actual === expectedSha256) return actual;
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

async function configureIsolatedNamespace(input) {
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
  for (const [source, target] of [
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

async function waitForLoopbackRelay(running) {
  const endpoints = ["127.0.0.2:443", "127.0.0.3:443", "127.0.0.4:443", "127.0.0.5:443"];
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (await Promise.race([running.done.then(() => true), delay(100, false)])) {
      throw new Error("Isolated loopback relay stopped before binding its approved endpoints");
    }
    const lines = command("ss", ["-H", "-ltnp", "sport = :443"], "Loopback relay listener readback")
      .toString("utf8").split("\n").filter(Boolean);
    const listeners = new Set(lines.filter((line) => line.includes(`pid=${running.child.pid},`))
      .map((line) => line.trim().split(/\s+/u)[3]));
    if (endpoints.every((endpoint) => listeners.has(endpoint))) return;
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
      !/^[a-f0-9]{64}$/u.test(handoff.token ?? "")) {
    throw new Error("Invalid private isolated testplay handoff");
  }
  await rm(handoffPath);
  const input = await loadLaunchInputs(resolve(handoff.configPath));
  const publication = handoff.publication;
  if (publication?.state !== "INSTALLED_AND_FRESHNESS_VERIFIED" ||
      !isAbsolute(handoff.configPath) || !isAbsolute(handoff.sessionDirectory) ||
      typeof handoff.inputFingerprint !== "string" ||
      !/^[a-f0-9]{64}$/u.test(handoff.inputFingerprint) ||
      !isAbsolute(handoff.gameControlPath ?? "") || !isAbsolute(handoff.gameTunnelPath ?? "")) {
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
  if (gameControlPath !== join(handoff.sessionDirectory, "game-control.sock") ||
      gameTunnelPath !== join(handoff.sessionDirectory, "game-tunnel.sock")) {
    throw new Error("Invalid private game-egress control endpoints");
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
        () => createAppProxyBridge({ socketPath: appProxySocket, proxyPort }));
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
    if (browser && (browser.child.exitCode !== null || browser.child.signalCode !== null)) {
      await rm(browser.configPath, { force: true });
      browser = undefined;
    }
    if (phase !== "ACTIVE" || !routeActive || browser) {
      throw new Error("Manual browser launch is unavailable in the current testplay state");
    }
    const current = await assertCurrentStartInputs();
    if (getAppProxyPortFromPac(await readFile(join(current.appData, "pac", "proxy.pac"), "utf8")) !== proxyPort) {
      throw new Error("APP Proxy listener changed after the explicit start");
    }
    browser = await startIsolatedChromium({
      binary,
      appProxySocket,
      runDirectory: handoff.sessionDirectory,
      environment: input.appEnv,
    });
    const first = await Promise.race([
      browser.done.then((status) => ({ status })),
      delay(250, null).then(() => ({ running: true })),
    ]);
    if (first.status) {
      const browserConfigPath = browser.configPath;
      browser = undefined;
      await rm(browserConfigPath, { force: true });
      if (first.status.code !== 0) throw new Error("Manual isolated browser failed to start");
    }
  }

  const applicationShutdown = createAppShutdownController({
    closeGameRoute,
    stopApp: () => stopProcess(app, "SIGINT", appPidFile, "APP in private D-Bus"),
    assertPacRestored: () => assertPacStateAbsent(input.pacStateFile),
    setPhase: (nextPhase) => { phase = nextPhase; },
    onComplete: () => { operatorEnded = true; },
  });
  const stopApplication = () => applicationShutdown.stop();

  try {
    await assertPacStateAbsent(input.pacStateFile);
    await configureIsolatedNamespace(input);
    assertRuntimeConfigCurrent(publication);
    const serviceEnv = buildServiceEnvironment(process.env, {
      HOME: input.appEnv.HOME,
      XDG_CONFIG_HOME: input.appEnv.XDG_CONFIG_HOME,
      XDG_DATA_HOME: input.appEnv.XDG_DATA_HOME,
      XDG_CACHE_HOME: input.appEnv.XDG_CACHE_HOME,
      XDG_STATE_HOME: input.appEnv.XDG_STATE_HOME,
    });
    relay = startProcess(input.network.loopbackRelayBinary, [],
      serviceEnv);
    await waitForLoopbackRelay(relay);
    if (interrupted) throw new Error("Testplay launch interrupted before Notary start");
    notary = startProcess(input.notaryBinary, ["serve", input.notaryConfig], serviceEnv);
    await waitForNotary(notary, input.port);
    const notaryExecutableSha256 = await waitForRunningExecutable(
      notary, input.notaryBinarySha256, "Notary", undefined,
    );
    if (interrupted) throw new Error("Testplay launch interrupted before APP start");
    assertRuntimeConfigCurrent(publication);

    const env = buildTestplayChildEnvironment(process.env, input.appEnv);
    delete env.DBUS_SESSION_BUS_ADDRESS;
    console.log("The dedicated-service allowlist is active; Notary and APP share its isolated network namespace.");
    console.log("In the APP select Auto Listen, keep Run Proxy Server on and Open KanColle off, then press Start.");
    appRunDirectory = await mkdtemp(join(input.profile, ".testplay-app-"));
    appPidFile = join(appRunDirectory, "pid");
    if (interrupted) return 130;
    app = startProcess("dbus-run-session", ["--", "bash", "-c",
      'set -eu; umask 077; dbus-update-activation-environment HOME XDG_DATA_HOME XDG_CONFIG_HOME XDG_CACHE_HOME XDG_STATE_HOME DCONF_PROFILE; printf "%s\\n" "$$" > "$1"; shift; exec "$@"',
      "fusou-testplay", appPidFile, input.appBinary], env);
    const appExecutableSha256 = await waitForRunningExecutable(
      app, input.appBinarySha256, "APP", appPidFile,
    );
    await persistExecutionArtifacts(
      input.profile, publication, launcher, appExecutableSha256, notaryExecutableSha256,
    );
    control = await createIsolatedControlServer(controlPath, handoff.token, async (request) => {
      if (request.action === "READY") {
        if (phase !== "APP_STARTING") throw new Error("Invalid ready confirmation state");
        readyPacDigest = await readActivePacState(input.pacStateFile);
        phase = "READY";
        return { state: "READY_CONFIRMED" };
      }
      if (request.action === "START") {
        await enableGameRoute();
        return { state: "ACTIVE" };
      }
      if (request.action === "BROWSER") {
        await launchBrowser(request.binary);
        return { state: "BROWSER_ISOLATED" };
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
      ["cleanup_notary_process", () => stopProcess(notary, "SIGTERM", undefined, "Notary")],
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
    requireInteractiveTerminal,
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
    sendIsolatedControl,
    readActivePacState,
    assertPacStateAbsent,
    stopController,
    stopProcess,
    environment: process.env,
    ...testDependencies,
  };
  if (process.platform !== "linux") throw new Error("The testplay launcher requires same-host Linux");
  const input = await dependencies.loadLaunchInputs(configPath);
  if (!checkOnly) {
    dependencies.requireInteractiveTerminal();
    if (!dependencies.environment.DISPLAY && !dependencies.environment.WAYLAND_DISPLAY) {
      throw new Error("Run testplay from the dedicated Linux desktop session");
    }
    dependencies.command("bash", ["-c", commandAvailabilityCheck([
      "unshare", "ss", "dbus-run-session", "dbus-update-activation-environment", "ps",
      "mount", "findmnt", "ip", "nft", "curl", "openssl", "python3",
    ])], "Linux launcher dependency check", {
      env: buildIsolatedSystemCommandEnvironment(dependencies.environment),
      includeOutput: true,
    });
  }
  let interrupted = false;
  let notifyInterrupt;
  const interruption = new Promise((resolve) => { notifyInterrupt = resolve; });
  const onSignal = () => {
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
  let controlReady = false;
  let isolatedEnded = false;
  let isolatedEndAttempted = false;
  let isolatedEndFailure;
  let preserveRecoveryState = false;
  let readyPacDigest;
  let sessionToken;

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

  try {
    publication = await dependencies.refreshRuntimeConfig(
      input.runtimeConfig, checkOnly ? "--prepare" : "--apply",
      { async verifyCandidate({ envelopeRaw, trustedSigner, policy, independentInputs }) {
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
      } },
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
    const inputFingerprint = testplayInputFingerprint(input);
    await recheckLaunchInputs(inputFingerprint, input.target);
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
    }), { mode: 0o600, flag: "wx" });
    const isolatedEnv = dependencies.buildTestplayChildEnvironment(dependencies.environment, input.appEnv);
    isolated = dependencies.startProcess("unshare", [
      "--map-root-user", "--mount", "--net", "--",
      process.execPath, "--experimental-strip-types", fileURLToPath(import.meta.url),
      "--isolated-runtime", handoffPath,
    ], isolatedEnv, ["ignore", "inherit", "inherit"]);
    await dependencies.waitForIsolatedControl(controlPath(), isolated);
    controlReady = true;
    console.log("The APP is running with the dedicated service allowlist; game-host DNS and egress remain closed.");
    console.log("In the APP select Auto Listen, keep Run Proxy Server on and Open KanColle off, press Start,");
    console.log("then read TLSN readiness and visually confirm `Overall: ready`. This is operator-confirmed, not auto-read.");
    const readiness = await operatorInput("Type READY only after `Overall: ready` is visible, or END to cancel: ");
    if (!acceptOperatorCommand(readiness, "READY")) {
      await requestIsolatedEnd();
      return 0;
    }
    const readyInput = await recheckLaunchInputs(inputFingerprint, input.target);
    readyPacDigest = await dependencies.readActivePacState(readyInput.pacStateFile);
    await dependencies.sendIsolatedControl(controlPath(), sessionToken, "READY");
    console.log("Readiness and isolated APP PAC state are confirmed. No game-host route is open yet.");
    const start = await operatorInput("Type START to authorize the approved host, or END to cancel: ");
    if (!acceptOperatorCommand(start, "START")) {
      await requestIsolatedEnd();
      return 0;
    }
    await recheckLaunchInputs(inputFingerprint, input.target);
    if (await dependencies.readActivePacState(input.pacStateFile) !== readyPacDigest) {
      throw new Error("APP Proxy/PAC readiness changed before explicit start");
    }
    await dependencies.sendIsolatedControl(controlPath(), sessionToken, "START");
    console.log("The approved target route is open only through the APP Proxy. No browser or URL was opened.");
    console.log("Type `BROWSER /absolute/path/to/chromium` to launch a proxy-only isolated browser,");
    console.log("then navigate manually; type END to close the route and shut down the APP.");
    for (;;) {
      const commandLine = await operatorInput("BROWSER /absolute/path/to/chromium or END: ");
      if (commandLine === "END") {
        await requestIsolatedEnd();
        break;
      }
      const browserCommand = /^BROWSER\s+(.+)$/u.exec(commandLine);
      if (!browserCommand) throw new Error("Expected BROWSER <absolute Chromium path> or END");
      await recheckLaunchInputs(inputFingerprint, input.target);
      await dependencies.sendIsolatedControl(controlPath(), sessionToken, "BROWSER", { binary: browserCommand[1].trim() });
      console.log("Isolated Chromium is ready on the APP Proxy only; no site was opened automatically.");
    }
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
    await attemptCleanup("cleanup_game_egress", async () => gameEgress?.close());
    if (sessionDirectory) {
      await attemptCleanup("cleanup_pac_state_readback", () =>
        dependencies.assertPacStateAbsent(input.pacStateFile));
    }
    await attemptCleanup("cleanup_service_broker", () =>
      dependencies.stopProcess(serviceBroker, "SIGTERM", undefined, "host service broker"));
    if (sessionDirectory && !preserveRecoveryState) {
      await attemptCleanup("cleanup_session_directory", () =>
        rm(sessionDirectory, { recursive: true }));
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
  } else {
  const checkOnly = args.at(-1) === "--check";
  if (checkOnly) args.pop();
  const [path, ...extra] = args;
  try {
    if (path?.startsWith("--") || extra.length) {
      throw new Error("Usage: pnpm tlsn:testplay [LAUNCH_CONFIG_JSON] [--check]");
    }
    const configPath = resolveTestplayLaunchConfig(path, process.env.FUSOU_TESTPLAY_LAUNCH_CONFIG);
    process.exitCode = await launchTestplay(configPath, checkOnly);
  } catch (error) {
    console.error(`tlsn:testplay: ${error.message}`);
    process.exitCode = 1;
  }
}
}
