import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { lstat, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConnection, createServer } from "node:net";
import tls from "node:tls";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  isApprovedBrowserHttpsHost,
  assertRuntimeConfigCurrent,
  browserNamespaceFenceRules,
  buildApprovedGameHostsFile,
  createAppProxyBridge,
  createBrowserProxyRelay,
  createHostBrowserHttpsEgressBroker,
  createGameLoopbackRelay,
  createHostGameEgressBroker,
  getAppProxyPortFromPac,
  sendHostBrowserHttpsEgressCommand,
  sendHostGameEgressCommand,
} from "./first-testplay-game-egress.mjs";

const helper = fileURLToPath(new URL("./first-testplay-game-egress.mjs", import.meta.url));

async function listen(server, options) {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options, resolve);
  });
  return server.address().port;
}

async function close(server) {
  if (server?.listening) await new Promise((resolve, reject) =>
    server.close((error) => error ? reject(error) : resolve()));
}

async function freePort() {
  const server = createServer();
  const port = await listen(server, { host: "127.0.0.1", port: 0 });
  await close(server);
  return port;
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

async function connect(host, port) {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host, port });
    socket.once("error", reject);
    socket.once("connect", () => resolve(socket));
  });
}

async function connectPath(pathname) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(pathname);
    socket.once("error", reject);
    socket.once("connect", () => resolve(socket));
  });
}

async function readHeaders(socket) {
  return new Promise((resolve, reject) => {
    let data = Buffer.alloc(0);
    const onData = (chunk) => {
      data = Buffer.concat([data, chunk]);
      const end = data.indexOf("\r\n\r\n");
      if (end < 0) return;
      socket.removeListener("data", onData);
      socket.pause();
      const extra = data.subarray(end + 4);
      if (extra.length) socket.unshift(extra);
      resolve(data.subarray(0, end + 4).toString("utf8"));
    };
    socket.on("data", onData);
    socket.once("error", reject);
  });
}

async function connectThroughProxy(proxyPort, target, hostname, certificate, path = "/probe") {
  const socket = await connect("127.0.0.1", proxyPort);
  socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
  const connectResponse = await readHeaders(socket);
  if (!connectResponse.startsWith("HTTP/1.1 200 ")) {
    socket.destroy();
    return connectResponse;
  }
  socket.resume();
  const secure = tls.connect({
    socket,
    servername: hostname,
    ca: certificate,
    rejectUnauthorized: true,
    ALPNProtocols: ["http/1.1"],
  });
  await new Promise((resolve, reject) => {
    secure.once("secureConnect", resolve);
    secure.once("error", reject);
  });
  const response = new Promise((resolve, reject) => {
    const chunks = [];
    secure.on("data", (chunk) => chunks.push(chunk));
    secure.once("error", reject);
    secure.once("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
  secure.write(`GET ${path} HTTP/1.1\r\nHost: ${target}\r\nConnection: close\r\n\r\n`);
  return response;
}

test("isolated HTTPS routes split approved entrance hosts from the APP Proxy game target", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "fusou-testplay-egress-"));
  let origin;
  let appProxy;
  let broker;
  let browserHttpsBroker;
  let gameRelay;
  let appProxyBridge;
  let browserRelay;
  t.after(async () => {
    await broker?.disable();
    await browserHttpsBroker?.disable();
    await browserRelay?.close();
    await appProxyBridge?.close();
    await gameRelay?.close();
    await broker?.close();
    await browserHttpsBroker?.close();
    await close(appProxy);
    await close(origin);
    await rm(directory, { recursive: true, force: true });
  });
  const keyPath = join(directory, "dummy-key.pem");
  const certPath = join(directory, "dummy-cert.pem");
  const certificateResult = spawnSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes",
    "-keyout", keyPath, "-out", certPath, "-days", "1",
    "-subj", "/CN=tlsn-dummy.test",
    "-addext", "subjectAltName=DNS:tlsn-dummy.test,DNS:www.dmm.com,DNS:play.games.dmm.com,DNS:p.dmm.com,DNS:osapi.dmm.com,DNS:assets.new.dmm.com",
  ], { encoding: "utf8", timeout: 10_000 });
  assert.equal(certificateResult.status, 0, "OpenSSL must create the disposable HTTPS origin identity");
  const [key, certificate] = await Promise.all([readFile(keyPath), readFile(certPath)]);
  assert.equal((await stat(keyPath)).mode & 0o077, 0);

  let originRequests = 0;
  const receivedRequests = [];
  origin = tls.createServer({ key, cert: certificate }, (socket) => {
    let request = "";
    let handled = false;
    socket.on("data", (chunk) => {
      request += chunk.toString("utf8");
      if (handled || !request.includes("\r\n\r\n")) return;
      handled = true;
      receivedRequests.push(request);
      originRequests += 1;
      const requestHost = /^Host:\s*([^\r\n]+)/imu.exec(request)?.[1]?.split(":")[0].toLowerCase();
      const requestPath = /^GET\s+(\S+)/u.exec(request)?.[1];
      if (requestHost === "www.dmm.com") {
        socket.end("HTTP/1.1 302 Found\r\nLocation: https://play.games.dmm.com/landing\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
      } else if (requestHost === "play.games.dmm.com" && requestPath === "/asset.js") {
        socket.end("HTTP/1.1 200 OK\r\nContent-Length: 13\r\nConnection: close\r\n\r\nasset-loaded!");
      } else if (requestHost === "play.games.dmm.com") {
        socket.end("HTTP/1.1 200 OK\r\nContent-Length: 15\r\nConnection: close\r\n\r\nentry-loaded-ok");
      } else {
        socket.end("HTTP/1.1 200 OK\r\nContent-Length: 8\r\nConnection: close\r\n\r\ndummy-ok");
      }
    });
  });
  const originPort = await listen(origin, { host: "127.0.0.1", port: 0 });

  const directoryToken = "a".repeat(64);
  let resolverCalls = 0;
  broker = await createHostGameEgressBroker({
    target: "tlsn-dummy.test",
    socketDirectory: directory,
    token: directoryToken,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    remotePort: originPort,
    allowLoopbackForTest: true,
    resolver: async (hostname, options) => {
      resolverCalls += 1;
      assert.equal(hostname, "tlsn-dummy.test");
      assert.equal(options.all, true);
      return [{ address: "127.0.0.1", family: 4 }];
    },
  });
  const browserHttpsToken = "c".repeat(64);
  const browserHttpsResolutionHosts = [];
  browserHttpsBroker = await createHostBrowserHttpsEgressBroker({
    socketDirectory: directory,
    token: browserHttpsToken,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    remotePort: originPort,
    allowLoopbackForTest: true,
    resolver: async (hostname, options) => {
      browserHttpsResolutionHosts.push(hostname);
      assert.equal(isApprovedBrowserHttpsHost(hostname), true);
      assert.deepEqual(options, { all: true, verbatim: true });
      return [{ address: "127.0.0.1", family: 4 }];
    },
  });

  const proxyPort = await freePort();
  const browserPort = await freePort();
  const expectedConnect = `CONNECT tlsn-dummy.test:${originPort} HTTP/1.1`;
  let appProxyConnections = 0;
  appProxy = createServer((client) => {
    appProxyConnections += 1;
    let pending = Buffer.alloc(0);
    const parseConnect = (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      const end = pending.indexOf("\r\n\r\n");
      if (end < 0) return;
      client.removeListener("data", parseConnect);
      const headers = pending.subarray(0, end + 4).toString("utf8");
      const remainder = pending.subarray(end + 4);
      if (headers.split("\r\n", 1)[0] !== expectedConnect) {
        client.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
        return;
      }
      const upstream = createConnection({ host: "127.0.0.6", port: originPort });
      upstream.once("error", () => client.destroy());
      upstream.once("connect", () => {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (remainder.length) upstream.write(remainder);
        client.pipe(upstream);
        upstream.pipe(client);
      });
    };
    client.on("data", parseConnect);
    client.on("error", () => {});
  });
  await listen(appProxy, { host: "127.0.0.1", port: proxyPort });

  assert.equal(resolverCalls, 0);
  assert.deepEqual(browserHttpsResolutionHosts, []);
  assert.equal(originRequests, 0);
  await assert.rejects(connect("127.0.0.1", browserPort));

  browserRelay = await createBrowserProxyRelay({
    appProxySocket: join(directory, "app-proxy.sock"),
    browserHttpsTunnelSocket: browserHttpsBroker.tunnelPath,
    target: "tlsn-dummy.test",
    targetPort: originPort,
    port: browserPort,
    onDenied: (diagnostic) => assert.deepEqual(Object.keys(diagnostic).sort(), ["host", "reason"]),
  });
  const beforeStart = await connectThroughProxy(
    browserPort, "www.dmm.com:443", "www.dmm.com", certificate,
  );
  assert.match(beforeStart, /HTTP\/1\.1 403 Forbidden/u);
  assert.deepEqual(browserHttpsResolutionHosts, [], "the entrance is not resolved before START");

  await sendHostGameEgressCommand(broker.controlPath, directoryToken, "START");
  assert.equal(resolverCalls, 1);
  assert.equal(originRequests, 0, "START resolves the approved target but does not connect to it");
  await sendHostBrowserHttpsEgressCommand(
    browserHttpsBroker.controlPath, browserHttpsToken, "START",
  );
  assert.deepEqual(browserHttpsResolutionHosts, [], "opening the HTTPS route does not resolve its hosts");
  await assert.rejects(
    sendHostGameEgressCommand(broker.controlPath, directoryToken, "START"),
    /Approved target egress was not enabled/u,
  );

  gameRelay = await createGameLoopbackRelay({ gameSocket: broker.tunnelPath, port: originPort });
  appProxyBridge = await createAppProxyBridge({
    socketPath: join(directory, "app-proxy.sock"),
    proxyPort,
    target: "tlsn-dummy.test",
    targetPort: originPort,
  });
  await browserRelay.close();
  browserRelay = await createBrowserProxyRelay({
    appProxySocket: appProxyBridge.socketPath,
    browserHttpsTunnelSocket: browserHttpsBroker.tunnelPath,
    target: "tlsn-dummy.test",
    targetPort: originPort,
    port: browserPort,
  });
  const background = await connect("127.0.0.1", browserPort);
  const backgroundResponse = readHeaders(background);
  background.write("GET http://other-dummy.test/time HTTP/1.1\r\nHost: other-dummy.test\r\n\r\n");
  assert.match(await backgroundResponse, /HTTP\/1\.1 403 Forbidden/u);
  background.destroy();
  const rejected = await connectThroughProxy(
    browserPort, `other-dummy.test:${originPort}`, "other-dummy.test", certificate,
  );
  assert.match(rejected, /HTTP\/1\.1 403 Forbidden/u);
  const wrongPort = await connectThroughProxy(
    browserPort, "www.dmm.com:8443", "www.dmm.com", certificate,
  );
  assert.match(wrongPort, /HTTP\/1\.1 403 Forbidden/u);
  for (const [authority, hostname] of [
    ["cdnjs.cloudflare.com:8443", "cdnjs.cloudflare.com"],
    ["hermes-play.games.dmm.com:80", "hermes-play.games.dmm.com"],
    ["hermes-play.games.dmm.com.unapproved.test:443", "hermes-play.games.dmm.com.unapproved.test"],
    ["p.dmm.com:80", "p.dmm.com"],
    ["assets.new.dmm.com:8443", "assets.new.dmm.com"],
    ["notdmm.com:443", "notdmm.com"],
    ["dmm.com.other.test:443", "dmm.com.other.test"],
    ["dmm.com:443", "dmm.com"],
  ]) {
    const response = await connectThroughProxy(browserPort, authority, hostname, certificate);
    assert.match(response, /HTTP\/1\.1 403 Forbidden/u);
  }
  assert.equal(appProxyConnections, 0);
  assert.equal(originRequests, 0);
  assert.deepEqual(browserHttpsResolutionHosts, []);

  const entranceResponse = await connectThroughProxy(
    browserPort, "www.dmm.com:443", "www.dmm.com", certificate, "/",
  );
  assert.match(entranceResponse, /HTTP\/1\.1 302 Found/u);
  assert.match(entranceResponse, /Location: https:\/\/play\.games\.dmm\.com\/landing/u);
  assert.equal(appProxyConnections, 0, "entrance HTTPS bypasses the APP Proxy");
  assert.deepEqual(browserHttpsResolutionHosts, ["www.dmm.com"]);
  const landingResponse = await connectThroughProxy(
    browserPort, "play.games.dmm.com:443", "play.games.dmm.com", certificate, "/landing",
  );
  assert.match(landingResponse, /entry-loaded-ok/u);
  const assetResponse = await connectThroughProxy(
    browserPort, "play.games.dmm.com:443", "play.games.dmm.com", certificate, "/asset.js",
  );
  assert.match(assetResponse, /asset-loaded!/u);
  assert.equal(appProxyConnections, 0, "approved entrance and asset traffic bypass APP Proxy/TLSN");
  assert.deepEqual(browserHttpsResolutionHosts, [
    "www.dmm.com", "play.games.dmm.com", "play.games.dmm.com",
  ]);

  for (const host of ["p.dmm.com", "osapi.dmm.com", "assets.new.dmm.com"]) {
    const response = await connectThroughProxy(browserPort, host + ":443", host, certificate);
    assert.match(response, /dummy-ok/u);
  }
  assert.equal(appProxyConnections, 0);
  assert.deepEqual(browserHttpsResolutionHosts.slice(3), ["p.dmm.com", "osapi.dmm.com", "assets.new.dmm.com"]);

  const response = await connectThroughProxy(
    browserPort, `tlsn-dummy.test:${originPort}`, "tlsn-dummy.test", certificate,
  );
  assert.match(response, /HTTP\/1\.1 200 OK/u);
  assert.match(response, /dummy-ok/u);
  assert.equal(originRequests, 7);
  const gameRequest = receivedRequests.find((request) => request.includes("Host: tlsn-dummy.test:"));
  assert.match(gameRequest, /^GET \/probe HTTP\/1\.1\r\n/u);
  const originHeaders = Object.fromEntries(gameRequest.split("\r\n").slice(1)
    .filter(Boolean).map((header) => {
      const separator = header.indexOf(":");
      return [header.slice(0, separator).toLowerCase(), header.slice(separator + 1).trim()];
    }));
  assert.deepEqual(originHeaders, { host: `tlsn-dummy.test:${originPort}`, connection: "close" });
  assert.equal(gameRequest.includes("Cookie:"), false);
  assert.equal(gameRequest.includes("X-TLSN"), false);

  assert.equal(appProxyConnections, 1);
  assert.equal(originRequests, 7);
  assert.equal(resolverCalls, 1);

  await sendHostGameEgressCommand(broker.controlPath, directoryToken, "DISABLE");
  await sendHostBrowserHttpsEgressCommand(
    browserHttpsBroker.controlPath, browserHttpsToken, "DISABLE",
  );
  const afterEnd = await connectThroughProxy(
    browserPort, "www.dmm.com:443", "www.dmm.com", certificate,
  );
  assert.match(afterEnd, /HTTP\/1\.1 403 Forbidden/u);
  await assert.rejects(
    sendHostBrowserHttpsEgressCommand(browserHttpsBroker.controlPath, browserHttpsToken, "START"),
    /Approved browser HTTPS egress was not enabled/u,
  );
  assert.equal(originRequests, 7);
  assert.equal(browserHttpsResolutionHosts.length, 6);
  await browserRelay.close();
  browserRelay = undefined;
  await appProxyBridge.close();
  appProxyBridge = undefined;
  await gameRelay.close();
  gameRelay = undefined;
  await broker.close();
  await browserHttpsBroker.close();
  assert.equal(await lstat(broker.controlPath).then(() => true, () => false), false);
  await assert.rejects(connect("127.0.0.6", originPort));
});

test("browser HTTPS expiry closes the route and permanently rejects a restart", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "fusou-browser-https-expiry-"));
  const token = "d".repeat(64);
  let resolverCalls = 0;
  const broker = await createHostBrowserHttpsEgressBroker({
    socketDirectory: directory,
    token,
    expiresAt: new Date(Date.now() + 1500).toISOString(),
    resolver: async () => {
      resolverCalls += 1;
      return [{ address: "203.0.113.8", family: 4 }];
    },
  });
  t.after(async () => {
    await broker.close();
    await rm(directory, { recursive: true, force: true });
  });
  await sendHostBrowserHttpsEgressCommand(broker.controlPath, token, "START");
  await new Promise((resolve) => setTimeout(resolve, 1600));
  const client = await connectPath(broker.tunnelPath);
  client.write("CONNECT www.dmm.com:443 HTTP/1.1\r\nHost: www.dmm.com:443\r\n\r\n");
  assert.match(await readHeaders(client), /HTTP\/1\.1 403 Forbidden/u);
  client.destroy();
  assert.equal(resolverCalls, 0);
  await assert.rejects(
    sendHostBrowserHttpsEgressCommand(broker.controlPath, token, "START"),
    /Approved browser HTTPS egress was not enabled/u,
  );
  assert.equal(resolverCalls, 0);
});

async function createPendingStart(t, expiryOffsetMs = 60_000) {
  const directory = await mkdtemp(join(tmpdir(), "fusou-egress-race-"));
  const keyPath = join(directory, "origin-key.pem");
  const certPath = join(directory, "origin-cert.pem");
  const certificateResult = spawnSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes",
    "-keyout", keyPath, "-out", certPath, "-days", "1",
    "-subj", "/CN=tlsn-dummy.test",
    "-addext", "subjectAltName=DNS:tlsn-dummy.test",
  ], { encoding: "utf8", timeout: 10_000 });
  assert.equal(certificateResult.status, 0, "OpenSSL must create the disposable HTTPS origin identity");
  const [key, cert] = await Promise.all([readFile(keyPath), readFile(certPath)]);
  let originRequests = 0;
  const origin = tls.createServer({ key, cert }, (socket) => {
    socket.on("data", () => { originRequests += 1; });
  });
  const originPort = await listen(origin, { host: "127.0.0.1", port: 0 });
  const resolverEntered = deferred();
  const resolverResult = deferred();
  let resolverCalls = 0;
  let clock = Date.now();
  const expiresAt = new Date(clock + expiryOffsetMs).toISOString();
  const broker = await createHostGameEgressBroker({
    target: "tlsn-dummy.test",
    socketDirectory: directory,
    token: "b".repeat(64),
    expiresAt,
    remotePort: originPort,
    allowLoopbackForTest: true,
    now: () => clock,
    resolver: async () => {
      resolverCalls += 1;
      resolverEntered.resolve();
      return resolverResult.promise;
    },
  });
  const start = sendHostGameEgressCommand(broker.controlPath, "b".repeat(64), "START");
  await resolverEntered.promise;
  t.after(async () => {
    await broker.close();
    await close(origin);
    await rm(directory, { recursive: true, force: true });
  });
  return {
    broker, directory, origin, originPort, expiresAt, start, resolverResult,
    get clock() { return clock; },
    set clock(value) { clock = value; },
    get originRequests() { return originRequests; },
    get resolverCalls() { return resolverCalls; },
  };
}

test("DISABLE during name resolution permanently rejects the late START result", async (t) => {
  const pending = await createPendingStart(t);
  const startRejected = assert.rejects(pending.start, /Approved target egress was not enabled/u);
  await sendHostGameEgressCommand(pending.broker.controlPath, "b".repeat(64), "DISABLE");
  pending.resolverResult.resolve([{ address: "127.0.0.1", family: 4 }]);
  await startRejected;
  assert.equal(pending.resolverCalls, 1);
  assert.equal(pending.originRequests, 0);
  await assert.rejects(
    sendHostGameEgressCommand(pending.broker.controlPath, "b".repeat(64), "START"),
    /Approved target egress was not enabled/u,
  );
  await pending.broker.close();
  await assert.rejects(lstat(pending.broker.controlPath));
  await assert.rejects(lstat(pending.broker.tunnelPath));
});

test("close during name resolution rejects the late START and removes both listeners", async (t) => {
  const pending = await createPendingStart(t);
  const startRejected = assert.rejects(pending.start);
  await pending.broker.close();
  pending.resolverResult.resolve([{ address: "127.0.0.1", family: 4 }]);
  await startRejected;
  assert.equal(pending.resolverCalls, 1);
  assert.equal(pending.originRequests, 0);
  await assert.rejects(lstat(pending.broker.controlPath));
  await assert.rejects(lstat(pending.broker.tunnelPath));
});

test("expiry during name resolution discards the result without enabling the tunnel", async (t) => {
  const pending = await createPendingStart(t);
  const startRejected = assert.rejects(pending.start, /Approved target egress was not enabled/u);
  pending.clock = Date.parse(pending.expiresAt);
  pending.resolverResult.resolve([{ address: "127.0.0.1", family: 4 }]);
  await startRejected;
  assert.equal(pending.resolverCalls, 1);
  assert.equal(pending.originRequests, 0);
  await pending.broker.close();
  await assert.rejects(lstat(pending.broker.controlPath));
  await assert.rejects(lstat(pending.broker.tunnelPath));
});

test("browser network fence denies direct game loopback and allows only its proxy endpoint", () => {
  const rules = browserNamespaceFenceRules();
  assert.equal((rules.match(/policy drop/gu) ?? []).length, 2);
  assert.match(rules, /oifname "lo" ip daddr 127\.0\.0\.1 tcp dport 19080 accept/u);
  assert.doesNotMatch(rules, /127\.0\.0\.6|default accept|dport 443/u);
});

test("isolated browser network namespace enforces proxy-only egress in the kernel", (t) => {
  const result = spawnSync("/usr/bin/unshare", [
    "--user", "--map-root-user", "--net", "--",
    process.execPath, "--experimental-strip-types", helper, "--browser-fence-probe",
  ], {
    encoding: "utf8",
    timeout: 8_000,
    env: { ...process.env, PATH: "/usr/bin:/bin", LC_ALL: "C" },
  });
  if (result.error?.code === "ENOENT") {
    t.skip("unshare is not installed on this host");
    return;
  }
  if (/unshare: write failed \/proc\/(?:self\/)?(?:uid|gid)_map: Operation not permitted/u.test(result.stderr ?? "")) {
    t.skip("host denies unprivileged user namespace mapping");
    return;
  }
  assert.equal(result.status, 0, result.stderr || "Kernel browser egress fence probe failed");
});

test("runtime validity, target hosts insertion, and APP PAC parsing fail closed", () => {
  const now = Date.now();
  const publication = {
    workerReferenceUntil: new Date(now + 60_000).toISOString(),
    manifestExpiresAt: new Date(now + 120_000).toISOString(),
  };
  assert.doesNotThrow(() => assertRuntimeConfigCurrent(publication, now));
  assert.throws(() => assertRuntimeConfigCurrent({
    ...publication, workerReferenceUntil: new Date(now).toISOString(),
  }, now), /workerReferenceUntil expired/u);
  assert.throws(() => assertRuntimeConfigCurrent({
    ...publication, manifestExpiresAt: new Date(now - 1).toISOString(),
  }, now), /manifestExpiresAt expired/u);
  const staticHosts = [
    "127.0.0.1 localhost",
    "127.0.0.2 tlsn-verify.fusou.dev",
    "127.0.0.3 tlsn-config.fusou.dev",
    "127.0.0.4 yakmlupdjpgsbxfopjja.supabase.co",
    "127.0.0.5 tlsn-web.fusou.dev",
    "",
  ].join("\n");
  assert.equal(
    buildApprovedGameHostsFile(staticHosts, "tlsn-dummy.test"),
    `${staticHosts}127.0.0.6 tlsn-dummy.test\n`,
  );
  assert.throws(() => buildApprovedGameHostsFile(
    `${staticHosts}127.0.0.6 tlsn-dummy.test\n`, "tlsn-dummy.test",
  ), /already present/u);
  assert.equal(getAppProxyPortFromPac(
    'function FindProxyForURL(url, host) { return "PROXY 127.0.0.1:43123"; // [REPLACE ADDR]\n}',
  ), 43123);
  assert.throws(() => getAppProxyPortFromPac("function FindProxyForURL() { return 'DIRECT'; }"),
    /not uniquely identified/u);
});
