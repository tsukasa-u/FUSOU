import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConnection, createServer } from "node:net";
import tls from "node:tls";
import { test } from "node:test";

import {
  BROWSER_GAME_URL,
  isApprovedBrowserHttpsHost,
  createAppProxyBridge,
  createGameLoopbackRelay,
  createHostBrowserHttpsEgressBroker,
  createHostGameEgressBroker,
  sendHostBrowserHttpsEgressCommand,
  sendHostGameEgressCommand,
  findInstalledChromiumBinary,
  startIsolatedChromium,
} from "./first-testplay-game-egress.mjs";
import { createTestplayDiagnostics, projectGameTunnelDiagnostic } from "./first-testplay-diagnostics.mjs";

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

function run(binary, args, label) {
  const result = spawnSync(binary, args, { encoding: "utf8", timeout: 15_000 });
  if (result.error || result.status !== 0) {
    throw new Error(`${label} failed: ${result.error?.code ?? result.status}`);
  }
}

async function startXvfb() {
  const child = spawn("/usr/bin/Xvfb", [
    "-displayfd", "1",
    "-screen", "0", "1280x800x24",
    "-nolisten", "tcp",
    "-ac",
  ], { stdio: ["ignore", "pipe", "pipe"] });
  let diagnostics = "";
  let display;
  try {
    display = await new Promise((resolve, reject) => {
      let output = "";
      const timeout = setTimeout(() => reject(new Error("Private Xvfb did not become ready")), 5000);
      child.once("error", (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      child.once("exit", (code) => {
        clearTimeout(timeout);
        reject(new Error(`Private Xvfb exited before readiness (${code}): ${diagnostics}`));
      });
      child.stdout.on("data", (chunk) => {
        output += chunk.toString("utf8");
        const match = /^([0-9]+)\r?\n/u.exec(output);
        if (!match) return;
        clearTimeout(timeout);
        resolve(match[1]);
      });
      child.stderr.on("data", (chunk) => { diagnostics += chunk.toString("utf8").slice(0, 2048); });
    });
  } catch (error) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    throw error;
  }
  return { child, display };
}

async function waitFor(predicate, label) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for isolated Chrome ${label}`);
}

test("real isolated Chrome loads allowlisted HTTPS, blocks other hosts, and proxies the game request", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "fusou-chrome-egress-"));
  const keyPath = join(directory, "server-key.pem");
  const caKeyPath = join(directory, "ca-key.pem");
  const caCertPath = join(directory, "ca-cert.pem");
  const csrPath = join(directory, "server.csr");
  const certPath = join(directory, "server-cert.pem");
  const extensionsPath = join(directory, "server-extensions.cnf");
  const target = "tlsn-selected-game.test";
  const syntheticSecret = "never-store-dummy-game-token";
  const configDirectory = join(directory, ".tlsn-testplay");
  await mkdir(configDirectory, { mode: 0o700 });
  const diagnostics = await createTestplayDiagnostics(
    join(configDirectory, "launch.json"), "00000000-0000-4000-8000-000000000901",
  );
  let diagnosticsOutput;
  const token = "e".repeat(64);
  const browserToken = "f".repeat(64);
  let xvfb;
  let browser;
  let origin;
  let appProxy;
  let gameBroker;
  let browserHttpsBroker;
  let gameRelay;
  let appProxyBridge;
  let originPort;
  const receivedRequests = [];
  const appProxyRequests = [];
  const gameResolutionHosts = [];
  const browserHttpsResolutionHosts = [];

  const cleanup = async () => {
    if (browser?.child && browser.child.exitCode === null && browser.child.signalCode === null) {
      try {
        process.kill(-browser.child.pid, "SIGTERM");
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
      await browser.done;
    }
    await gameBroker?.disable();
    await browserHttpsBroker?.disable();
    await appProxyBridge?.close();
    await gameRelay?.close();
    await gameBroker?.close();
    await browserHttpsBroker?.close();
    await close(appProxy);
    await close(origin);
    await diagnosticsOutput;
    await diagnostics.finish({});
    if (xvfb?.child.exitCode === null && xvfb?.child.signalCode === null) {
      xvfb.child.kill("SIGTERM");
      await new Promise((resolve) => xvfb.child.once("exit", resolve));
    }
    await rm(directory, { recursive: true, force: true });
  };
  t.after(cleanup);

  const loopback = spawnSync("ip", ["-json", "link", "show", "dev", "lo"], { encoding: "utf8" });
  if (loopback.error || loopback.status !== 0) {
    throw new Error("Cannot inspect the local dummy-test loopback interface");
  }
  if (!JSON.parse(loopback.stdout)[0]?.flags?.includes("UP")) {
    throw new Error("Bring up loopback in the sandbox running this test before starting the browser");
  }

  const baseArgs = [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes",
    "-keyout", caKeyPath, "-out", caCertPath, "-days", "1",
    "-subj", "/CN=FUSOU isolated testplay browser CA",
    "-addext", "basicConstraints=critical,CA:TRUE",
    "-addext", "keyUsage=critical,keyCertSign,cRLSign",
  ];
  run("openssl", baseArgs, "OpenSSL test CA creation");
  run("openssl", [
    "req", "-new", "-newkey", "rsa:2048", "-nodes",
    "-keyout", keyPath, "-out", csrPath, "-subj", `/CN=${target}`,
  ], "OpenSSL dummy origin CSR creation");
  await writeFile(extensionsPath, [
    "basicConstraints=critical,CA:FALSE",
    "keyUsage=critical,digitalSignature,keyEncipherment",
    "extendedKeyUsage=serverAuth",
    `subjectAltName=DNS:www.dmm.com,DNS:play.games.dmm.com,DNS:artemis.games.dmm.com,DNS:accounts.dmm.com,DNS:osapi.dmm.com,DNS:p.dmm.com,DNS:assets.new.dmm.com,DNS:media.games.dmm.com,DNS:w00g.kancolle-server.com,DNS:cdnjs.cloudflare.com,DNS:hermes-play.games.dmm.com,DNS:${target}`,
    "",
  ].join("\n"), { mode: 0o600 });
  run("openssl", [
    "x509", "-req", "-in", csrPath,
    "-CA", caCertPath, "-CAkey", caKeyPath, "-CAcreateserial",
    "-out", certPath, "-days", "1", "-extfile", extensionsPath,
  ], "OpenSSL dummy origin certificate signing");
  assert.equal((await stat(caKeyPath)).mode & 0o077, 0);
  assert.equal((await stat(keyPath)).mode & 0o077, 0);

  await chmod(caCertPath, 0o600);

  const [key, cert] = await Promise.all([readFile(keyPath), readFile(certPath)]);
  origin = tls.createServer({ key, cert }, (socket) => {
    let request = "";
    let handled = false;
    socket.on("data", (chunk) => {
      request += chunk.toString("utf8");
      if (handled || !request.includes("\r\n\r\n")) return;
      handled = true;
      const requestHost = /^Host:\s*([^\r\n]+)/imu.exec(request)?.[1]
        ?.replace(/:[0-9]+$/u, "").toLowerCase();
      const [, method, requestPath] = /^(GET|OPTIONS|POST)\s+(\S+)/u.exec(request) ?? [];
      receivedRequests.push({ host: requestHost, path: requestPath, method });
      if (requestHost === "play.games.dmm.com" && requestPath === "/game/kancolle") {
        socket.end("HTTP/1.1 302 Found\r\nLocation: https://www.dmm.com/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
      } else if (requestHost === "www.dmm.com") {
        socket.end("HTTP/1.1 302 Found\r\nLocation: https://play.games.dmm.com/landing\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
      } else if (requestHost === "play.games.dmm.com" && requestPath === "/unapproved") {
        socket.end("HTTP/1.1 302 Found\r\nLocation: https://unapproved.dmm.test/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
      } else if (requestHost === "play.games.dmm.com" && requestPath === "/landing") {
        socket.end("HTTP/1.1 302 Found\r\nLocation: https://artemis.games.dmm.com/authorize\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
      } else if (requestHost === "artemis.games.dmm.com" && requestPath === "/authorize") {
        socket.end("HTTP/1.1 302 Found\r\nLocation: https://accounts.dmm.com/login\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
      } else if (requestHost === "accounts.dmm.com" && requestPath === "/login" && method === "GET") {
        const body = Buffer.from(
          '<form method="post"><input type="hidden" name="fixture" value="synthetic"></form>' +
          "<script>document.forms[0].submit();</script>",
        );
        socket.end(Buffer.concat([
          Buffer.from(`HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n`),
          body,
        ]));
      } else if (requestHost === "accounts.dmm.com" && requestPath === "/login" && method === "POST") {
        socket.end("HTTP/1.1 303 See Other\r\nLocation: https://play.games.dmm.com/authenticated\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
      } else if (requestHost === "play.games.dmm.com" && requestPath === "/authenticated") {
        const gameUrl = JSON.stringify(`https://${target}:${originPort}/game.json`);
        const frameUrl = JSON.stringify(`https://${target}:${originPort}/kcs2/index.php?api_token=${syntheticSecret}`);
        const body = Buffer.from(
          `<!doctype html><iframe src="/unapproved"></iframe><script src="/asset.js"></script>` +
          `<link rel="stylesheet" href="https://w00g.kancolle-server.com/kcscontents/css/import.css">` +
          `<link rel="stylesheet" href="https://cdnjs.cloudflare.com/dummy.css">` +
          `<img src="https://media.games.dmm.com/logo.svg">` +
          `<script src="https://osapi.dmm.com/gadgets/js/rpc.js?c=1"></script>` +
          `<script src="https://p.dmm.com/dummy.js"></script><script src="https://assets.new.dmm.com/dummy.js"></script><script>` +
          `Promise.resolve().then(()=>{if(!window.dummyRpcLoaded||!window.dummyPortalLoaded||!window.dummyNewAssetLoaded)throw Error("rpc");` +
          `const css=getComputedStyle(document.documentElement);` +
          `if(css.getPropertyValue("--dummy-kcs-ready").trim()!=="yes"||css.getPropertyValue("--dummy-cdn-ready").trim()!=="yes")throw Error("css");` +
          `return fetch("https://hermes-play.games.dmm.com/", {method:"POST",headers:{"Content-Type":"application/json"},body:"{}"});})` +
          `.then(r=>{if(!r.ok)throw Error("hermes");return fetch("https://artemis.games.dmm.com/init-game-frame",{headers:{"X-Dummy-Frame":"test"}});})` +
          `.then(r=>{if(!r.ok)throw Error("frame"); return fetch(${gameUrl});})` +
          `.then(r=>r.text()).then(v=>{const frame=document.createElement("iframe");frame.src=${frameUrl};document.body.append(frame);return fetch("/done?value="+encodeURIComponent(v));})` +
          `.catch(()=>fetch("/failed"));</script>`,
        );
        socket.end(Buffer.concat([
          Buffer.from(`HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n`),
          body,
        ]));
      } else if (
        (requestHost === "play.games.dmm.com" && requestPath === "/asset.js") ||
        (requestHost === "osapi.dmm.com" && requestPath === "/gadgets/js/rpc.js?c=1") ||
        (["p.dmm.com", "assets.new.dmm.com"].includes(requestHost) && requestPath === "/dummy.js")
      ) {
        const body = Buffer.from({
          "osapi.dmm.com": "window.dummyRpcLoaded=true;",
          "p.dmm.com": "window.dummyPortalLoaded=true;",
          "assets.new.dmm.com": "window.dummyNewAssetLoaded=true;",
        }[requestHost] ?? "window.assetLoaded=true;");
        socket.end(Buffer.concat([
          Buffer.from(`HTTP/1.1 200 OK\r\nContent-Type: text/javascript\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n`),
          body,
        ]));
      } else if (requestHost === "hermes-play.games.dmm.com" && requestPath === "/") {
        const cors = "Access-Control-Allow-Origin: https://play.games.dmm.com\r\n" +
          "Access-Control-Allow-Methods: POST\r\nAccess-Control-Allow-Headers: Content-Type\r\n";
        socket.end(`HTTP/1.1 204 No Content\r\n${cors}Connection: close\r\n\r\n`);
      } else if (requestHost === "cdnjs.cloudflare.com" && requestPath === "/dummy.css") {
        const body = ":root { --dummy-cdn-ready: yes; }";
        socket.end(`HTTP/1.1 200 OK\r\nContent-Type: text/css\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`);
      } else if (requestHost === "artemis.games.dmm.com" && requestPath === "/init-game-frame") {
        const cors = "Access-Control-Allow-Origin: https://play.games.dmm.com\r\n" +
          "Access-Control-Allow-Methods: GET\r\nAccess-Control-Allow-Headers: X-Dummy-Frame\r\n";
        if (method === "OPTIONS") {
          socket.end(`HTTP/1.1 204 No Content\r\n${cors}Connection: close\r\n\r\n`);
        } else {
          socket.end(`HTTP/1.1 200 OK\r\n${cors}Content-Length: 0\r\nConnection: close\r\n\r\n`);
        }
      } else if (requestHost === "media.games.dmm.com" && requestPath === "/logo.svg") {
        const body = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>');
        socket.end(Buffer.concat([
          Buffer.from(`HTTP/1.1 200 OK\r\nContent-Type: image/svg+xml\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n`),
          body,
        ]));
      } else if (requestHost === "w00g.kancolle-server.com" && requestPath === "/kcscontents/css/import.css") {
        const body = Buffer.from(":root { --dummy-kcs-ready: yes; }");
        socket.end(Buffer.concat([
          Buffer.from(`HTTP/1.1 200 OK\r\nContent-Type: text/css\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n`),
          body,
        ]));
      } else if (requestHost === target && requestPath?.startsWith("/kcs2/index.php?")) {
        const api = JSON.stringify(`/kcsapi/api_get_member/require_info?api_token=${syntheticSecret}&case=`);
        const body = Buffer.from(
          `<!doctype html><script>(async()=>{` +
          `const ctrl=new AbortController();setTimeout(()=>ctrl.abort(),350);` +
          `try {await fetch(${api}+"abort",{method:"POST",body:"private=test",signal:ctrl.signal});} catch {}` +
          `await fetch(${api}+"success",{method:"POST",body:"private=test"});` +
          `try {await fetch(${api}+"disconnect",{method:"POST",body:"private=test"});} catch {}` +
          `})();</script>`,
        );
        socket.end(Buffer.concat([
          Buffer.from(`HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n`),
          body,
        ]));
      } else if (requestHost === target && requestPath?.startsWith("/kcsapi/api_get_member/require_info?")) {
        if (requestPath.endsWith("=success")) {
          socket.end("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nOK");
        } else if (requestPath.endsWith("=disconnect")) {
          socket.destroy();
        }
      } else if (requestHost === target && requestPath === "/game.json") {
        const body = Buffer.from("game-capture-ok");
        socket.end(Buffer.concat([
          Buffer.from(`HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nAccess-Control-Allow-Origin: https://play.games.dmm.com\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n`),
          body,
        ]));
      } else {
        const body = Buffer.from("ok");
        socket.end(Buffer.concat([
          Buffer.from(`HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n`),
          body,
        ]));
      }
    });
  });
  originPort = await listen(origin, { host: "127.0.0.1", port: 0 });

  gameBroker = await createHostGameEgressBroker({
    target,
    socketDirectory: directory,
    token,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    remotePort: originPort,
    allowLoopbackForTest: true,
    onDiagnostic(observation) {
      const { event, ...fields } = projectGameTunnelDiagnostic(observation);
      diagnostics.record(event, fields);
    },
    resolver: async (hostname, options) => {
      gameResolutionHosts.push(hostname);
      assert.equal(hostname, target);
      assert.deepEqual(options, { all: true, verbatim: true });
      return [{ address: "127.0.0.1", family: 4 }];
    },
  });
  browserHttpsBroker = await createHostBrowserHttpsEgressBroker({
    socketDirectory: directory,
    token: browserToken,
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

  const proxyPort = await new Promise((resolve, reject) => {
    appProxy = createServer((client) => {
      let pending = Buffer.alloc(0);
      const parseConnect = (chunk) => {
        pending = Buffer.concat([pending, chunk]);
        const end = pending.indexOf("\r\n\r\n");
        if (end < 0) return;
        client.removeListener("data", parseConnect);
        const header = pending.subarray(0, end + 4).toString("utf8");
        const remainder = pending.subarray(end + 4);
        appProxyRequests.push(header.split("\r\n", 1)[0]);
        if (header.split("\r\n", 1)[0] !== `CONNECT ${target}:${originPort} HTTP/1.1`) {
          client.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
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
    appProxy.once("error", reject);
    appProxy.listen(0, "127.0.0.1", () => resolve(appProxy.address().port));
  });
  gameRelay = await createGameLoopbackRelay({ gameSocket: gameBroker.tunnelPath, port: originPort });
  appProxyBridge = await createAppProxyBridge({
    socketPath: join(directory, "app-proxy.sock"),
    proxyPort,
    target,
    targetPort: originPort,
  });

  assert.deepEqual(gameResolutionHosts, []);
  assert.deepEqual(browserHttpsResolutionHosts, []);
  await sendHostGameEgressCommand(gameBroker.controlPath, token, "START");
  await sendHostBrowserHttpsEgressCommand(
    browserHttpsBroker.controlPath, browserToken, "START",
  );
  assert.deepEqual(gameResolutionHosts, [target]);
  assert.deepEqual(browserHttpsResolutionHosts, []);
  assert.equal(receivedRequests.length, 0);

  xvfb = await startXvfb();
  const environment = {
    DISPLAY: `:${xvfb.display}`,
    LANG: "C.UTF-8",
    LC_ALL: "C",
    PATH: "/usr/bin:/bin",
  };
  browser = await startIsolatedChromium({
    binary: await findInstalledChromiumBinary(),
    appProxySocket: appProxyBridge.socketPath,
    browserHttpsTunnelSocket: browserHttpsBroker.tunnelPath,
    target,
    targetPort: originPort,
    runDirectory: directory,
    proxyCaPath: caCertPath,
    privateCertutil: process.env.FUSOU_TESTPLAY_TEST_CERTUTIL,
    environment,
    stdio: ["ignore", "pipe", "pipe"],
  });
  diagnosticsOutput = diagnostics.observeOutput(browser.child);
  const flowDiagnostics = () => JSON.stringify({
    receivedRequests,
    appProxyRequests,
    gameResolutionHosts,
    browserHttpsResolutionHosts,
  });
  try {
    await waitFor(
      () => receivedRequests.some(({ host, path }) =>
        host === "play.games.dmm.com" && path.startsWith("/done")),
      "to finish the dummy page flow",
    );
  } catch (error) {
    throw new Error(`${error.message}; ${flowDiagnostics()}`, { cause: error });
  }
  await waitFor(
    () => receivedRequests.some(({ host, path }) => host === target && path === "/game.json"),
    "to request the selected dummy game host",
  );

  const entry = new URL(BROWSER_GAME_URL);
  assert.deepEqual(receivedRequests[0], { host: entry.hostname, path: entry.pathname, method: "GET" });
  assert.ok(receivedRequests.some(({ host, path }) => host === "www.dmm.com" && path === "/"));
  assert.ok(receivedRequests.some(({ host, path }) => host === "play.games.dmm.com" && path === "/landing"));
  assert.ok(receivedRequests.some(({ host, path }) => host === "artemis.games.dmm.com" && path === "/authorize"));
  assert.deepEqual(
    receivedRequests.filter(({ host, path }) => host === "accounts.dmm.com" && path === "/login")
      .map(({ method }) => method),
    ["GET", "POST"],
  );
  assert.ok(receivedRequests.some(({ host, path }) => host === "play.games.dmm.com" && path === "/authenticated"));
  assert.ok(receivedRequests.some(({ host, path }) => host === "play.games.dmm.com" && path === "/unapproved"));
  assert.equal(receivedRequests.some(({ host }) => host === "unapproved.dmm.test"), false);
  assert.ok(receivedRequests.some(({ host, path }) => host === "play.games.dmm.com" && path === "/asset.js"));
  assert.ok(receivedRequests.some(({ host, path }) => host === "osapi.dmm.com" && path === "/gadgets/js/rpc.js?c=1"));
  assert.deepEqual(
    receivedRequests.filter(({ host, path }) => host === "artemis.games.dmm.com" && path === "/init-game-frame")
      .map(({ method }) => method),
    ["OPTIONS", "GET"],
  );
  await waitFor(() => receivedRequests.some(({ host, path }) =>
    host === "media.games.dmm.com" && path === "/logo.svg"), "to request the dummy DMM image");
  assert.ok(receivedRequests.some(({ host, path }) =>
    host === "w00g.kancolle-server.com" && path === "/kcscontents/css/import.css"));
  assert.ok(receivedRequests.some(({ host, path }) =>
    host === "cdnjs.cloudflare.com" && path === "/dummy.css"));
  assert.deepEqual(receivedRequests.filter(({ host }) => host === "hermes-play.games.dmm.com")
    .map(({ method }) => method), ["OPTIONS", "POST"]);
  assert.deepEqual(
    [...new Set(browserHttpsResolutionHosts)].sort(),
    ["www.dmm.com", "play.games.dmm.com", "artemis.games.dmm.com", "accounts.dmm.com",
      "osapi.dmm.com", "p.dmm.com", "assets.new.dmm.com", "media.games.dmm.com",
      "hermes-play.games.dmm.com", "cdnjs.cloudflare.com", "w00g.kancolle-server.com"].sort(),
  );
  assert.deepEqual(gameResolutionHosts, [target]);
  const diagnosticsPath = join(diagnostics.directory, "capture-events.jsonl");
  let recorded = [];
  const deadline = Date.now() + 10_000;
  do {
    recorded = (await readFile(diagnosticsPath, "utf8")).trim().split("\n").map(JSON.parse);
    if (recorded.filter((entry) => entry.event === "testplay_browser_request" &&
        entry.route === "require_info" && ["completed", "failed"].includes(entry.phase)).length === 3) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  } while (Date.now() < deadline);

  const browserApi = recorded.filter((entry) => entry.event === "testplay_browser_request" &&
    entry.route === "require_info");
  assert.equal(browserApi.filter((entry) => entry.phase === "started").length, 3, JSON.stringify(browserApi));
  assert.equal(browserApi.filter((entry) => entry.phase === "failed" && entry.cancelled &&
    entry.error === "ERR_ABORTED").length, 1, JSON.stringify(browserApi));
  assert.equal(browserApi.filter((entry) => entry.phase === "response_headers" && entry.status === 200).length, 1);
  assert.equal(browserApi.filter((entry) => entry.phase === "completed").length, 1);
  assert.equal(browserApi.filter((entry) => entry.phase === "failed" && !entry.cancelled).length, 1,
    JSON.stringify(browserApi));
  assert.ok(recorded.some((entry) => entry.event === "testplay_game_tunnel" &&
    entry.layer === "browser_game_relay" && entry.phase === "first_end"));
  assert.ok(recorded.some((entry) => entry.event === "testplay_game_tunnel" &&
    entry.layer === "host_origin_broker" && entry.phase === "first_end" && entry.side === "upstream"));
  assert.ok(recorded.some((entry) => entry.event === "testplay_browser_https_denied" &&
    entry.host === "unapproved.dmm.test" && entry.reason === "host_not_approved"));
  assert.doesNotMatch(JSON.stringify(recorded), /never-store-dummy-game-token|api_token|private=test/u);
  assert.equal(receivedRequests.filter((entry) => entry.host === target &&
    entry.path?.startsWith("/kcsapi/api_get_member/require_info?")).length, 3);
  assert.ok(appProxyRequests.length >= 1);
  assert.ok(appProxyRequests.every((request) => request === `CONNECT ${target}:${originPort} HTTP/1.1`));
});
