import { spawn, spawnSync } from "node:child_process";
import { timingSafeEqual } from "node:crypto";
import { createConnection, createServer, isIP } from "node:net";
import { lookup as dnsLookup } from "node:dns/promises";
import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, rm, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { domainToASCII, fileURLToPath, pathToFileURL } from "node:url";

export const GAME_LOOPBACK_ADDRESS = "127.0.0.6";
export const BROWSER_PROXY_ADDRESS = "127.0.0.1";
export const BROWSER_PROXY_PORT = 19080;

const SOCKET_MODE = 0o600;
const MAX_CONTROL_LINE_BYTES = 8192;
const allowedBrowserNames = new Set(["chrome", "chromium", "chromium-browser", "google-chrome"]);

function assertHostname(hostname) {
  if (typeof hostname !== "string" || hostname.length > 253 ||
      hostname !== hostname.toLowerCase() || hostname.endsWith(".") ||
      isIP(hostname) !== 0 || domainToASCII(hostname) !== hostname ||
      hostname.split(".").some((label) =>
        !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(label))) {
    throw new Error("Approved target must be a canonical DNS hostname");
  }
}

function isPublicAddress(address) {
  const family = isIP(address);
  if (family === 4) {
    const [a, b] = address.split(".").map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19 || b === 51)) ||
      (a === 203 && b === 0));
  }
  if (family === 6) {
    const normalized = address.toLowerCase();
    return normalized.startsWith("2") || normalized.startsWith("3");
  }
  return false;
}

function assertPrivateSocketDirectory(directory) {
  if (!isAbsolute(directory) || Buffer.byteLength(directory) > 85) {
    throw new Error("Invalid private egress socket directory");
  }
}

function listen(server, options) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
}

function closeServer(server) {
  if (!server?.listening) return Promise.resolve();
  return new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
}

async function removeOwnedSocket(path) {
  const info = await lstat(path).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!info) return;
  if (!info.isSocket() || info.uid !== process.getuid() || (info.mode & 0o077) !== 0) {
    throw new Error("Egress socket changed ownership or type");
  }
  await unlink(path);
}

function addSocketPair(client, upstream, active) {
  active.add(client);
  active.add(upstream);
  const dispose = () => {
    active.delete(client);
    active.delete(upstream);
    client.destroy();
    upstream.destroy();
  };
  client.once("error", dispose);
  upstream.once("error", dispose);
  client.once("close", dispose);
  upstream.once("close", dispose);
  client.pipe(upstream);
  upstream.pipe(client);
}

function parseLine(socket, onLine) {
  let pending = "";
  socket.setEncoding("utf8");
  socket.on("error", () => {});
  socket.on("data", (chunk) => {
    pending += chunk;
    if (Buffer.byteLength(pending) > MAX_CONTROL_LINE_BYTES) {
      socket.destroy();
      return;
    }
    const newline = pending.indexOf("\n");
    if (newline < 0) return;
    const line = pending.slice(0, newline);
    pending = "";
    void onLine(line);
  });
}

function tokenMatches(expected, actual) {
  if (typeof actual !== "string" || actual.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(expected), Buffer.from(actual));
}

export async function createHostGameEgressBroker({
  target,
  socketDirectory,
  token,
  expiresAt,
  resolver = dnsLookup,
  remotePort = 443,
  allowLoopbackForTest = false,
  now = () => Date.now(),
}) {
  assertHostname(target);
  assertPrivateSocketDirectory(socketDirectory);
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/u.test(token) ||
      !Number.isSafeInteger(remotePort) || remotePort < 1 || remotePort > 65535 ||
      typeof now !== "function" ||
      !Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= now()) {
    throw new Error("Invalid one-session egress authorization");
  }

  const controlPath = join(socketDirectory, "game-control.sock");
  const tunnelPath = join(socketDirectory, "game-tunnel.sock");
  const active = new Set();
  const controlSockets = new Set();
  const pendingStartSockets = new Set();
  let addresses = [];
  let enabled = false;
  let started = false;
  let disabled = false;
  let disposed = false;
  let startGeneration = 0;
  const isExpired = () => Date.parse(expiresAt) <= now();

  const disable = (preserveSocket) => {
    if (!disabled) {
      disabled = true;
      startGeneration += 1;
    }
    enabled = false;
    addresses = [];
    for (const socket of pendingStartSockets) {
      pendingStartSockets.delete(socket);
      if (socket !== preserveSocket) socket.end('{"ok":false,"error":"closed"}\n');
    }
    for (const socket of [...active]) socket.destroy();
    active.clear();
  };

  const controlServer = createServer((socket) => {
    controlSockets.add(socket);
    socket.once("close", () => controlSockets.delete(socket));
    parseLine(socket, async (line) => {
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
      if (request.action === "DISABLE") {
        disable(socket);
        socket.end('{"ok":true,"state":"closed"}\n');
        return;
      }
      if (request.action !== "START" || started || disabled || disposed) {
        socket.end('{"ok":false,"error":"invalid_state"}\n');
        return;
      }
      started = true;
      const requestGeneration = startGeneration;
      const startIsCurrent = () => !disabled && !disposed &&
        startGeneration === requestGeneration && !isExpired();
      pendingStartSockets.add(socket);
      try {
        if (!startIsCurrent()) throw new Error("expired or cancelled");
        const resolved = await resolver(target, { all: true, verbatim: true });
        if (!startIsCurrent()) {
          disable(socket);
          socket.end('{"ok":false,"error":"closed"}\n');
          return;
        }
        const unique = [...new Map(resolved.map(({ address, family }) => {
          const testLoopback = allowLoopbackForTest &&
            (address.startsWith("127.") || address === "::1");
          if (isIP(address) !== family || (!testLoopback && !isPublicAddress(address))) {
            throw new Error("unsafe address");
          }
          return [address, { address, family }];
        })).values()];
        if (unique.length === 0) throw new Error("empty resolution");
        if (!startIsCurrent()) {
          disable(socket);
          socket.end('{"ok":false,"error":"closed"}\n');
          return;
        }
        addresses = unique.map(({ address }) => address);
        enabled = true;
        socket.end('{"ok":true,"state":"enabled"}\n');
      } catch {
        disable(socket);
        socket.end('{"ok":false,"error":"target_resolution_rejected"}\n');
      } finally {
        pendingStartSockets.delete(socket);
      }
    });
  });
  const tunnelServer = createServer((client) => {
    if (!enabled || disabled || disposed || isExpired()) {
      client.destroy();
      return;
    }
    const address = addresses[Math.floor(Math.random() * addresses.length)];
    const upstream = createConnection({ host: address, port: remotePort });
    addSocketPair(client, upstream, active);
    upstream.once("connect", () => {
      if (!enabled || disabled || disposed || isExpired()) {
        disable();
      }
    });
  });
  await listen(controlServer, controlPath);
  await chmod(controlPath, SOCKET_MODE);
  await listen(tunnelServer, tunnelPath);
  await chmod(tunnelPath, SOCKET_MODE);
  const expiryTimer = setTimeout(disable, Math.max(0, Date.parse(expiresAt) - now()));
  expiryTimer.unref();

  return {
    controlPath,
    tunnelPath,
    disable,
    async close() {
      if (disposed) return;
      disposed = true;
      clearTimeout(expiryTimer);
      disable();
      for (const socket of controlSockets) socket.destroy();
      await Promise.all([closeServer(controlServer), closeServer(tunnelServer)]);
      await Promise.all([removeOwnedSocket(controlPath), removeOwnedSocket(tunnelPath)]);
    },
  };
}

export async function sendHostGameEgressCommand(controlPath, token, action) {
  if (!["START", "DISABLE"].includes(action)) throw new Error("Invalid egress control action");
  return new Promise((resolve, reject) => {
    const socket = createConnection(controlPath);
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
    socket.setTimeout(30_000, () => finish(new Error("Egress control response timed out")));
    socket.once("error", (error) => finish(error));
    socket.once("connect", () => socket.write(`${JSON.stringify({ action, token })}\n`));
    socket.on("data", (chunk) => {
      response += chunk;
      if (Buffer.byteLength(response) > MAX_CONTROL_LINE_BYTES) {
        finish(new Error("Invalid egress control response"));
        return;
      }
      const newline = response.indexOf("\n");
      if (newline < 0) return;
      let value;
      try {
        value = JSON.parse(response.slice(0, newline));
      } catch {
        finish(new Error("Invalid egress control response"));
        return;
      }
      if (!value.ok) {
        finish(new Error("Approved target egress was not enabled"));
        return;
      }
      finish(undefined, value);
    });
  });
}

export async function createGameLoopbackRelay({ gameSocket, port = 443 }) {
  if (!isAbsolute(gameSocket) || !Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error("Invalid isolated game relay endpoint");
  }
  const active = new Set();
  const server = createServer((client) => {
    const upstream = createConnection(gameSocket);
    addSocketPair(client, upstream, active);
  });
  await listen(server, { host: GAME_LOOPBACK_ADDRESS, port, exclusive: true });
  return {
    server,
    async close() {
      for (const socket of [...active]) socket.destroy();
      active.clear();
      await closeServer(server);
    },
  };
}

export async function createAppProxyBridge({ socketPath, proxyPort }) {
  if (!isAbsolute(socketPath) || !Number.isSafeInteger(proxyPort) ||
      proxyPort < 1 || proxyPort > 65535) {
    throw new Error("Invalid APP Proxy bridge endpoint");
  }
  const active = new Set();
  const server = createServer((client) => {
    const upstream = createConnection({ host: "127.0.0.1", port: proxyPort });
    addSocketPair(client, upstream, active);
  });
  await listen(server, socketPath);
  await chmod(socketPath, SOCKET_MODE);
  return {
    socketPath,
    async close() {
      for (const socket of [...active]) socket.destroy();
      active.clear();
      await closeServer(server);
      await removeOwnedSocket(socketPath);
    },
  };
}

export async function createBrowserProxyRelay({ appProxySocket, port = BROWSER_PROXY_PORT }) {
  if (!isAbsolute(appProxySocket) || !Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error("Invalid browser proxy bridge endpoint");
  }
  const active = new Set();
  const server = createServer((client) => {
    const upstream = createConnection(appProxySocket);
    addSocketPair(client, upstream, active);
  });
  await listen(server, { host: BROWSER_PROXY_ADDRESS, port, exclusive: true });
  return {
    server,
    async close() {
      for (const socket of [...active]) socket.destroy();
      active.clear();
      await closeServer(server);
    },
  };
}

export function browserNamespaceFenceRules(port = BROWSER_PROXY_PORT) {
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error("Invalid browser proxy port");
  }
  return [
    "table inet fusou_testplay_browser {",
    "  chain input {",
    "    type filter hook input priority -300; policy drop;",
    "    iifname \"lo\" accept",
    "  }",
    "  chain output {",
    "    type filter hook output priority -300; policy drop;",
    "    oifname \"lo\" ct state established,related accept",
    `    oifname "lo" ip daddr 127.0.0.1 tcp dport ${port} accept`,
    `    oifname "lo" ip saddr 127.0.0.1 tcp sport ${port} accept`,
    "  }",
    "}",
    "",
  ].join("\n");
}

export function assertRuntimeConfigCurrent(publication, now = Date.now()) {
  for (const field of ["workerReferenceUntil", "manifestExpiresAt"]) {
    const expiresAt = Date.parse(publication?.[field]);
    if (!Number.isFinite(expiresAt) || expiresAt <= now) {
      throw new Error(`Runtime Config ${field} expired before explicit testplay start`);
    }
  }
}

export function buildApprovedGameHostsFile(baseHosts, target) {
  assertHostname(target);
  const targetRows = baseHosts.split(/\r?\n/u)
    .map((line) => line.split("#", 1)[0].trim().split(/\s+/u))
    .filter((row) => row.length > 0)
    .filter(([, ...hosts]) => hosts.includes(target));
  if (targetRows.length) throw new Error("Approved target is already present in the static service hosts file");
  const base = baseHosts.endsWith("\n") ? baseHosts : `${baseHosts}\n`;
  return `${base}${GAME_LOOPBACK_ADDRESS} ${target}\n`;
}

export function getAppProxyPortFromPac(contents) {
  const matches = [...contents.matchAll(
    /return\s+"PROXY 127\.0\.0\.1:([1-9][0-9]{0,4})";\s*\/\/\s*\[REPLACE ADDR\]/gu,
  )];
  if (matches.length !== 1 || Number(matches[0][1]) > 65535) {
    throw new Error("APP Proxy listener was not uniquely identified by its isolated PAC file");
  }
  return Number(matches[0][1]);
}

export async function validateChromiumBinary(binary) {
  if (typeof binary !== "string" || !isAbsolute(binary) || binary.includes("\0")) {
    throw new Error("BROWSER requires an absolute Chromium executable path");
  }
  const resolved = await realpath(binary).catch(() => null);
  const info = resolved && await stat(resolved).catch(() => null);
  if (!resolved || !info?.isFile() || (info.mode & 0o111) === 0 ||
      !allowedBrowserNames.has(basename(resolved).toLowerCase())) {
    throw new Error("BROWSER executable must be an installed Chromium binary");
  }
  return resolved;
}

function runCommand(binary, args, input, label) {
  const result = spawnSync(binary, args, { input, encoding: "utf8", timeout: 10_000 });
  if (result.error || result.status !== 0) {
    const detail = result.error?.code || result.stderr.trim().slice(0, 512);
    throw new Error(`${label} failed${detail ? `: ${detail}` : ""}`);
  }
  return result.stdout.trim();
}

async function setupBrowserNetworkFence(rulesPath) {
  if (!isAbsolute(rulesPath)) throw new Error("Missing private browser firewall rules path");
  runCommand("ip", ["link", "set", "lo", "up"], undefined, "Browser loopback setup");
  const links = runCommand("ip", ["-brief", "link"], undefined, "Browser network interface check")
    .split("\n").filter(Boolean);
  if (links.length !== 1 || links[0].trim().split(/\s+/u)[0] !== "lo") {
    throw new Error("Browser network namespace contains an unexpected interface");
  }
  for (const family of ["-4", "-6"]) {
    if (runCommand("ip", [family, "route", "show", "default"], undefined, "Browser default-route check")) {
      throw new Error("Browser network namespace must not have a default route");
    }
  }
  await writeFile(rulesPath, browserNamespaceFenceRules(), { mode: 0o600, flag: "wx" });
  try {
    runCommand("nft", ["-f", rulesPath], undefined, "Browser proxy-only firewall setup");
  } finally {
    await rm(rulesPath, { force: true });
  }
  const rules = runCommand("nft", ["list", "table", "inet", "fusou_testplay_browser"],
    undefined, "Browser firewall readback");
  if (!rules.includes("policy drop") ||
      !rules.includes(`ip daddr 127.0.0.1 tcp dport ${BROWSER_PROXY_PORT} accept`)) {
    throw new Error("Browser proxy-only firewall readback failed");
  }
}

async function runBrowserNamespace(configPath) {
  const configInfo = await lstat(configPath).catch(() => null);
  if (!configInfo?.isFile() || configInfo.uid !== process.getuid() ||
      (configInfo.mode & 0o077) !== 0) {
    throw new Error("Invalid private browser launch configuration");
  }
  const config = JSON.parse(await readFile(configPath, "utf8"));
  const binary = await validateChromiumBinary(config.binary);
  if (!isAbsolute(config.appProxySocket) || !isAbsolute(config.profileDirectory) ||
      !isAbsolute(config.runDirectory) || !isAbsolute(config.readyFile) ||
      !config.profileDirectory.startsWith(`${config.runDirectory}/`) ||
      !config.readyFile.startsWith(`${config.runDirectory}/`) ||
      await realpath(config.runDirectory) !== config.runDirectory) {
    throw new Error("Invalid isolated browser profile");
  }
  const profileInfo = await stat(config.profileDirectory).catch(() => null);
  if (!profileInfo?.isDirectory() || (profileInfo.mode & 0o077) !== 0 ||
      profileInfo.uid !== process.getuid()) {
    throw new Error("Invalid isolated browser profile");
  }

  await setupBrowserNetworkFence(join(config.runDirectory, "browser.nft"));

  const relay = await createBrowserProxyRelay({
    appProxySocket: config.appProxySocket,
    port: BROWSER_PROXY_PORT,
  });
  let browser;
  try {
    browser = spawn(binary, [
      `--proxy-server=http://127.0.0.1:${BROWSER_PROXY_PORT}`,
      "--proxy-bypass-list=<-loopback>",
      `--user-data-dir=${config.profileDirectory}`,
      "--disable-background-networking",
      "--disable-sync",
      "--no-first-run",
      "--no-default-browser-check",
      "--homepage=about:blank",
      "about:blank",
    ], { env: config.environment, stdio: ["ignore", "inherit", "inherit"] });
    await new Promise((resolve, reject) => {
      browser.once("error", reject);
      browser.once("spawn", resolve);
    });
    await writeFile(config.readyFile, "ready\n", { mode: 0o600, flag: "wx" });
    const status = await new Promise((resolve, reject) => {
      browser.once("error", reject);
      browser.once("exit", (code, signal) => resolve({ code, signal }));
    });
    if (status.code !== 0) throw new Error("Isolated browser exited unsuccessfully");
  } finally {
    if (browser && browser.exitCode === null && browser.signalCode === null) {
      browser.kill("SIGTERM");
    }
    await relay.close();
    runCommand("nft", ["delete", "table", "inet", "fusou_testplay_browser"],
      undefined, "Browser firewall cleanup");
    await rm(configPath, { force: true });
    await rm(config.readyFile, { force: true });
  }
}

export async function runBrowserNetworkFenceProbe() {
  const directory = await mkdtemp(join(tmpdir(), "fusou-browser-fence-"));
  const targetServer = createServer((socket) => socket.end());
  const proxyServer = createServer((socket) => socket.end());
  let fenceInstalled = false;
  try {
    await setupBrowserNetworkFence(join(directory, "browser.nft"));
    fenceInstalled = true;
    await listen(targetServer, { host: GAME_LOOPBACK_ADDRESS, port: 443, exclusive: true });
    await listen(proxyServer, { host: BROWSER_PROXY_ADDRESS, port: BROWSER_PROXY_PORT, exclusive: true });
    await new Promise((resolve, reject) => {
      const socket = createConnection({ host: BROWSER_PROXY_ADDRESS, port: BROWSER_PROXY_PORT });
      socket.setTimeout(1500, () => {
        socket.destroy();
        reject(new Error("Browser proxy loopback was not reachable"));
      });
      socket.once("error", reject);
      socket.once("connect", () => {
        socket.destroy();
        resolve();
      });
    });
    const bypassResult = await new Promise((resolve, reject) => {
      const socket = createConnection({ host: GAME_LOOPBACK_ADDRESS, port: 443 });
      const timeout = setTimeout(() => {
        socket.destroy();
        resolve("blocked");
      }, 300);
      socket.once("connect", () => {
        clearTimeout(timeout);
        socket.destroy();
        resolve("connected");
      });
      socket.once("error", (error) => {
        clearTimeout(timeout);
        resolve(error.code === "ECONNREFUSED" ? "refused" : "error");
      });
      socket.setTimeout(1000, () => {
        clearTimeout(timeout);
        socket.destroy();
        reject(new Error("Browser direct-target probe timed out unexpectedly"));
      });
    });
    if (bypassResult !== "blocked") {
      throw new Error("Browser direct target was not blocked by the proxy-only firewall");
    }
  } finally {
    await Promise.all([closeServer(targetServer), closeServer(proxyServer)]);
    if (fenceInstalled) {
      runCommand("nft", ["delete", "table", "inet", "fusou_testplay_browser"],
        undefined, "Browser firewall probe cleanup");
    }
    await rm(directory, { recursive: true, force: true });
  }
}

export async function startIsolatedChromium({ binary, appProxySocket, runDirectory, environment }) {
  const resolvedBinary = await validateChromiumBinary(binary);
  const profileDirectory = join(runDirectory, "browser-profile");
  await mkdir(profileDirectory, { mode: 0o700 });
  await chmod(profileDirectory, 0o700);
  const configPath = join(runDirectory, "browser.json");
  const readyFile = join(runDirectory, "browser.ready");
  await writeFile(configPath, JSON.stringify({
    binary: resolvedBinary,
    appProxySocket,
    runDirectory,
    profileDirectory,
    readyFile,
    environment,
  }), { mode: 0o600, flag: "wx" });
  const helper = fileURLToPath(import.meta.url);
  const child = spawn("unshare", [
    "--net", "--", process.execPath, "--experimental-strip-types",
    helper, "--browser-runtime", configPath,
  ], { env: environment, stdio: ["ignore", "inherit", "inherit"], detached: true });
  const done = new Promise((resolve) => {
    child.once("error", () => resolve({ code: 1 }));
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const ready = await lstat(readyFile).catch(() => null);
    if (ready?.isFile() && ready.uid === process.getuid() && (ready.mode & 0o077) === 0) {
      return { child, done, configPath, readyFile };
    }
    const status = await Promise.race([done.then((value) => ({ value })), new Promise((resolve) =>
      setTimeout(() => resolve(null), 100))]);
    if (status) {
      await rm(configPath, { force: true });
      throw new Error("Isolated browser failed before its proxy-only network was ready");
    }
  }
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
  await done;
  await rm(configPath, { force: true });
  throw new Error("Isolated browser proxy-only network was not confirmed");
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url &&
    process.argv[2] === "--browser-runtime") {
  try {
    const configPath = process.argv[3];
    if (!configPath || process.argv.length !== 4) throw new Error("Invalid browser runtime invocation");
    await runBrowserNamespace(configPath);
  } catch (error) {
    console.error(`isolated browser runtime: ${error.message}`);
    process.exitCode = 1;
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url &&
    process.argv[2] === "--browser-fence-probe") {
  try {
    if (process.argv.length !== 3) throw new Error("Invalid browser fence probe invocation");
    await runBrowserNetworkFenceProbe();
  } catch (error) {
    console.error(`isolated browser fence probe: ${error.message}`);
    process.exitCode = 1;
  }
}
