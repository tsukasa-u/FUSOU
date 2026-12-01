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
  assertRuntimeConfigCurrent,
  browserNamespaceFenceRules,
  buildApprovedGameHostsFile,
  createAppProxyBridge,
  createBrowserProxyRelay,
  createGameLoopbackRelay,
  createHostGameEgressBroker,
  getAppProxyPortFromPac,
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

async function connectThroughProxy(proxyPort, target, certificate) {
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
    servername: "tlsn-dummy.test",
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
  secure.write(`GET /probe HTTP/1.1\r\nHost: ${target}\r\nConnection: close\r\n\r\n`);
  return response;
}

test("start gate keeps DNS and origin closed until explicit authorization and relays one raw TLS request", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "fusou-testplay-egress-"));
  let origin;
  let appProxy;
  let broker;
  let gameRelay;
  let appProxyBridge;
  let browserRelay;
  t.after(async () => {
    await broker?.disable();
    await browserRelay?.close();
    await appProxyBridge?.close();
    await gameRelay?.close();
    await broker?.close();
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
    "-addext", "subjectAltName=DNS:tlsn-dummy.test",
  ], { encoding: "utf8", timeout: 10_000 });
  assert.equal(certificateResult.status, 0, "OpenSSL must create the disposable HTTPS origin identity");
  const [key, certificate] = await Promise.all([readFile(keyPath), readFile(certPath)]);
  assert.equal((await stat(keyPath)).mode & 0o077, 0);

  let originRequests = 0;
  let receivedRequest;
  origin = tls.createServer({ key, cert: certificate }, (socket) => {
    let request = "";
    socket.on("data", (chunk) => {
      request += chunk.toString("utf8");
      if (!request.includes("\r\n\r\n") || receivedRequest) return;
      receivedRequest = request;
      originRequests += 1;
      socket.end("HTTP/1.1 200 OK\r\nContent-Length: 8\r\nConnection: close\r\n\r\ndummy-ok");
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

  const proxyPort = await freePort();
  const browserPort = await freePort();
  const expectedConnect = `CONNECT tlsn-dummy.test:${originPort} HTTP/1.1`;
  appProxy = createServer((client) => {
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
  assert.equal(originRequests, 0);
  await assert.rejects(connect("127.0.0.1", browserPort));

  await sendHostGameEgressCommand(broker.controlPath, directoryToken, "START");
  assert.equal(resolverCalls, 1);
  assert.equal(originRequests, 0, "START resolves the approved target but does not connect to it");
  await assert.rejects(
    sendHostGameEgressCommand(broker.controlPath, directoryToken, "START"),
    /Approved target egress was not enabled/u,
  );

  gameRelay = await createGameLoopbackRelay({ gameSocket: broker.tunnelPath, port: originPort });
  appProxyBridge = await createAppProxyBridge({
    socketPath: join(directory, "app-proxy.sock"),
    proxyPort,
  });
  browserRelay = await createBrowserProxyRelay({
    appProxySocket: appProxyBridge.socketPath,
    port: browserPort,
  });
  const response = await connectThroughProxy(
    browserPort, `tlsn-dummy.test:${originPort}`, certificate,
  );
  assert.match(response, /HTTP\/1\.1 200 OK/u);
  assert.match(response, /dummy-ok/u);
  assert.equal(originRequests, 1);
  assert.match(receivedRequest, /^GET \/probe HTTP\/1\.1\r\n/u);
  const originHeaders = Object.fromEntries(receivedRequest.split("\r\n").slice(1)
    .filter(Boolean).map((header) => {
      const separator = header.indexOf(":");
      return [header.slice(0, separator).toLowerCase(), header.slice(separator + 1).trim()];
    }));
  assert.deepEqual(originHeaders, { host: `tlsn-dummy.test:${originPort}`, connection: "close" });
  assert.equal(receivedRequest.includes("Cookie:"), false);
  assert.equal(receivedRequest.includes("X-TLSN"), false);

  const rejected = await connectThroughProxy(
    browserPort, `other-dummy.test:${originPort}`, certificate,
  );
  assert.match(rejected, /HTTP\/1\.1 403 Forbidden/u);
  assert.equal(originRequests, 1);
  assert.equal(resolverCalls, 1);

  await sendHostGameEgressCommand(broker.controlPath, directoryToken, "DISABLE");
  assert.equal(originRequests, 1);
  await browserRelay.close();
  browserRelay = undefined;
  await appProxyBridge.close();
  appProxyBridge = undefined;
  await gameRelay.close();
  gameRelay = undefined;
  await broker.close();
  assert.equal(await lstat(broker.controlPath).then(() => true, () => false), false);
  await assert.rejects(connect("127.0.0.6", originPort));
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
  const result = spawnSync("unshare", [
    "--user", "--map-root-user", "--net", "--",
    process.execPath, "--experimental-strip-types", helper, "--browser-fence-probe",
  ], { encoding: "utf8", timeout: 8_000 });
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
