import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { createConnection, createServer } from "node:net";
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable, Writable } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import tls from "node:tls";
import { createBrowserRequestObserver } from "./first-testplay-browser-diagnostics.mjs";
import {
  acquireCurrentRouteResource,
  acceptOperatorCommand,
  assertApprovedTestplayTarget,
  assertPacStateAbsent,
  assertStaticEgressConfiguration,
  buildIsolatedSystemCommandEnvironment,
  buildTestplayAuthDeviceEnvironment,
  buildTestplayChildEnvironment,
  createAppShutdownController,
  cleanupHostEgressSockets,
  createRouteStartGuard,
  createTestplayAppCaMounts,
  createTestplaySessionDirectory,
  launchTestplayOneCommand,
  isTestplayAppConfigSafe,
  launchTestplay,
  persistExecutionArtifacts,
  readActivePacState,
  readOperatorCommand,
  requireInteractiveTerminal,
  resumeTestplayEvidenceCleanup,
  resolveTestplayLaunchConfig,
  runTestplayAuthDeviceAction,
  startProcess,
  stopProcess,
  testplayInputFingerprint,
  waitForRunningExecutable,
} from "./first-testplay-launch.mjs";
import {
  createAppProxyBridge,
  createBrowserProxyRelay,
  createHostBrowserHttpsEgressBroker,
  createGameLoopbackRelay,
  createHostGameEgressBroker,
  sendHostBrowserHttpsEgressCommand,
  sendHostGameEgressCommand,
} from "./first-testplay-game-egress.mjs";

const launcher = fileURLToPath(new URL("./first-testplay-launch.mjs", import.meta.url));
const execute = (...args) => spawnSync(process.execPath, ["--experimental-strip-types", launcher, ...args], {
  encoding: "utf8",
  timeout: 5_000,
});

test("host egress socket cleanup waits until its broker has exited", async () => {
  const root = await mkdtemp(join(tmpdir(), "fusou-host-egress-cleanup-"));
  const path = join(root, "verify.sock");
  const server = createServer();
  try {
    await new Promise((resolveListen, rejectListen) => {
      server.once("error", rejectListen);
      server.listen(path, resolveListen);
    });
    await chmod(path, 0o600);
    const running = { child: { exitCode: null, signalCode: null } };
    await assert.rejects(cleanupHostEgressSockets(running, root), /while the broker is running/u);
    await new Promise((resolveClose, rejectClose) => {
      server.close((error) => error ? rejectClose(error) : resolveClose());
    });
    running.child.exitCode = 0;
    await cleanupHostEgressSockets(running, root);
    await assert.rejects(lstat(path), { code: "ENOENT" });
  } finally {
    if (server.listening) {
      await new Promise((resolveClose) => server.close(resolveClose));
    }
    await rm(root, { recursive: true, force: true });
  }
});

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

async function hashFile(pathname) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(pathname)) hash.update(chunk);
  return hash.digest("hex");
}

async function listen(server, options) {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options, resolve);
  });
  return server.address().port;
}

async function closeServer(server) {
  if (server?.listening) await new Promise((resolve, reject) =>
    server.close((error) => error ? reject(error) : resolve()));
}

async function freePort() {
  const server = createServer();
  const port = await listen(server, { host: "127.0.0.1", port: 0 });
  await closeServer(server);
  return port;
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

async function connectThroughProxy(proxyPort, target, hostname, certificate) {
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
  secure.write(`GET /probe HTTP/1.1\r\nHost: ${target}\r\nConnection: close\r\n\r\n`);
  return response;
}

test("unknown arguments exit with usage before loading inputs", () => {
  const result = execute("--unknown");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Usage: pnpm tlsn:testplay/);
});

test("the canonical configuration is the default and explicit configuration overrides the environment", () => {
  const checkoutConfig = fileURLToPath(new URL("../../../.tlsn-testplay/launch.json", import.meta.url));
  assert.equal(
    resolveTestplayLaunchConfig(undefined, undefined, () => checkoutConfig),
    checkoutConfig,
  );
  assert.equal(resolveTestplayLaunchConfig(undefined, "/private/profile.json"), "/private/profile.json");
  assert.equal(resolveTestplayLaunchConfig("/explicit/profile.json", "/private/profile.json"), "/explicit/profile.json");
  assert.equal(
    resolveTestplayLaunchConfig(undefined, undefined, () => "/canonical/.tlsn-testplay/launch.json"),
    "/canonical/.tlsn-testplay/launch.json",
  );
});

test("the management credential is not inherited by Auth helpers, APP, or Notary", () => {
  const source = {
    PATH: "/usr/bin:/bin",
    SUPABASE_ACCESS_TOKEN: "synthetic-management-token",
    SUPABASE_DB_PASSWORD: "synthetic-database-password",
    FUSOU_TESTPLAY_SUPABASE_ACCESS_TOKEN_FILE: "/managed/supabase/access-token",
  };
  const authEnvironment = buildTestplayAuthDeviceEnvironment(source);
  assert.equal(authEnvironment.SUPABASE_ACCESS_TOKEN, undefined);
  assert.equal(authEnvironment.SUPABASE_DB_PASSWORD, undefined);
  assert.equal(
    authEnvironment.FUSOU_TESTPLAY_SUPABASE_ACCESS_TOKEN_FILE,
    "/managed/supabase/access-token",
  );
  const isolatedEnvironment = buildTestplayChildEnvironment(source);
  assert.equal(isolatedEnvironment.SUPABASE_ACCESS_TOKEN, undefined);
  assert.equal(isolatedEnvironment.SUPABASE_DB_PASSWORD, undefined);
  assert.equal(isolatedEnvironment.FUSOU_TESTPLAY_SUPABASE_ACCESS_TOKEN_FILE, undefined);

  let helperArguments;
  let helperEnvironment;
  runTestplayAuthDeviceAction("/canonical/.tlsn-testplay/launch.json", "--ensure", {
    environment: source,
    spawnSyncImpl(_binary, args, options) {
      helperArguments = args;
      helperEnvironment = options.env;
      return {
        status: 0,
        stdout: JSON.stringify({ state: "TESTPLAY_AUTH_DEVICE_READY" }),
      };
    },
  });
  assert.equal(helperArguments[0], "--experimental-strip-types");
  assert.equal(helperArguments[2], "--ensure");
  assert.equal(helperEnvironment.SUPABASE_ACCESS_TOKEN, undefined);
  assert.equal(helperEnvironment.SUPABASE_DB_PASSWORD, undefined);
  assert.equal(
    helperEnvironment.FUSOU_TESTPLAY_SUPABASE_ACCESS_TOKEN_FILE,
    "/managed/supabase/access-token",
  );
});

test("management preflight reports its safe blocker without forwarding untrusted stderr", () => {
  const secret = "synthetic-secret-must-not-be-forwarded";
  assert.throws(
    () => runTestplayAuthDeviceAction("/canonical/.tlsn-testplay/launch.json", "--preflight", {
      environment: {},
      spawnSyncImpl() {
        return {
          status: 1,
          stderr: [
            "tlsn-testplay-auth-device: Missing dedicated Supabase management token file reference (FUSOU_TESTPLAY_SUPABASE_ACCESS_TOKEN_FILE)",
            `untrusted detail ${secret}`,
          ].join("\n"),
        };
      },
    }),
    (error) => {
      assert.match(error.message, /Missing dedicated Supabase management token file reference/u);
      assert.doesNotMatch(error.message, new RegExp(secret, "u"));
      return true;
    },
  );
});

test("independent evidence failures report a bounded diagnostic and omit untrusted stderr", () => {
  const label = "Preserved Complete candidate identity changed before independent observation";
  for (const detail of [label, "Testplay device readback failed (HTTP 403)", "Replay observation failed (HTTP 503)",
    "synthetic-secret-diagnostic", "Testplay device readback failed (HTTP 403) synthetic-secret-diagnostic"]) {
    assert.throws(() => runTestplayAuthDeviceAction("/canonical/.tlsn-testplay/launch.json",
      "--collect-independent-evidence", {
        environment: {},
        spawnSyncImpl: () => ({ status: 1, stderr: "tlsn-testplay-auth-device: " + detail }),
      }), (error) => {
        assert.equal(error.safeDiagnostic, detail.includes("synthetic-secret") ? null : detail);
        assert.doesNotMatch(error.message, /synthetic-secret-diagnostic/u);
        if (detail === label) assert.ok(error.message.includes(label));
        return true;
      });
  }
});

test("one-command testplay preserves candidates after END/PAC and before profile removal", async () => {
  const configPath = "/canonical/.tlsn-testplay/launch.json";
  const actions = [];
  const result = await launchTestplayOneCommand(configPath, {
    async checkSigningDelegations() { actions.push("delegations"); },
    async prepareIsolation(path) {
      assert.equal(path, configPath);
      actions.push("isolation");
      return {
        networkPolicySha256: "a".repeat(64),
        serviceCaBundleSha256: "b".repeat(64),
        verifiedServices: [],
      };
    },
    assertHostPrerequisites() { actions.push("host-ready"); },
    async runAuthAction(path, action) {
      assert.equal(path, configPath);
      actions.push(action);
    },
    async launch(path, checkOnly, dependencies) {
      assert.equal(path, configPath);
      assert.equal(checkOnly, false);
      assert.equal(typeof dependencies.prepareIsolation, "function");
      actions.push("launch-ended-pac-restored");
      return 0;
    },
    async readRunProfile(path, options) {
      assert.equal(path, configPath);
      assert.deepEqual(options, { requireNetworkVerified: false });
      actions.push("read-shutdown-state");
      return {
        stage: "ended",
        runId: "00000000-0000-4000-8000-000000000601",
        profileDirectory: "/tmp/fusou-tp-test",
      };
    },
    async persistEvidence({ runId }) {
      assert.equal(runId, "00000000-0000-4000-8000-000000000601");
      actions.push("preserve-evidence");
      return { state: "NO_CANDIDATE_ARTIFACTS", candidateCount: 0 };
    },
    async cleanupIsolation(path) {
      assert.equal(path, configPath);
      actions.push("remove-profile");
    },
  });
  assert.equal(result, 0);
  assert.deepEqual(actions, [
    "isolation", "host-ready", "delegations", "--preflight", "--ensure",
    "launch-ended-pac-restored", "read-shutdown-state", "preserve-evidence",
    "--cleanup", "remove-profile",
  ]);
});

test("one-command testplay collects and reads independent materials before Auth cleanup", async () => {
  const actions = [];
  await launchTestplayOneCommand("/canonical/.tlsn-testplay/launch.json", {
    async prepareIsolation() { return {}; },
    assertHostPrerequisites() {},
    async checkSigningDelegations() {},
    async runAuthAction(_path, action) { actions.push(action); },
    async launch() { actions.push("END-PAC-confirmed"); return 0; },
    async readRunProfile() {
      return {
        stage: "ended",
        runId: "00000000-0000-4000-8000-000000000608",
        profileDirectory: "/tmp/fusou-tp-independent",
      };
    },
    async persistEvidence() {
      actions.push("preserve-candidate");
      return { state: "TESTPLAY_EVIDENCE_PRESERVED_UNVERIFIED", candidateCount: 1 };
    },
    async collectIndependentEvidence() {
      actions.push("collect-independent");
      return { state: "TESTPLAY_INDEPENDENT_EVIDENCE_SAVED" };
    },
    async verifyIndependentEvidence() {
      actions.push("verify-independent");
      return {
        state: "TESTPLAY_INDEPENDENT_EVIDENCE_READBACK_VERIFIED",
        materialCount: 3,
      };
    },
    async verifyEvidence() { actions.push("verify-candidate"); return { runId: "run", state: "verified" }; },
    async cleanupIsolation() { actions.push("remove-profile"); },
  });
  assert.ok(actions.indexOf("END-PAC-confirmed") < actions.indexOf("preserve-candidate"));
  assert.ok(actions.indexOf("preserve-candidate") < actions.indexOf("collect-independent"));
  assert.ok(actions.indexOf("collect-independent") < actions.indexOf("verify-independent"));
  assert.ok(actions.indexOf("verify-independent") < actions.indexOf("--cleanup"));
  assert.ok(actions.indexOf("--cleanup") < actions.indexOf("remove-profile"));
  assert.equal(actions.filter((action) => action === "verify-independent").length, 3);
});

test("independent collection failure still cleans Auth and retains the profile", async () => {
  const actions = [];
  await assert.rejects(launchTestplayOneCommand(
    "/canonical/.tlsn-testplay/launch.json",
    {
      async prepareIsolation() { return {}; },
      assertHostPrerequisites() {},
      async checkSigningDelegations() {},
      async runAuthAction(_path, action) { actions.push(action); },
      async launch() { actions.push("END-PAC-confirmed"); return 0; },
      async readRunProfile() {
        return {
          stage: "ended",
          runId: "00000000-0000-4000-8000-000000000609",
          profileDirectory: "/tmp/fusou-tp-independent-retained",
        };
      },
      async persistEvidence() {
        actions.push("preserve-candidate");
        return { state: "TESTPLAY_EVIDENCE_PRESERVED_UNVERIFIED", candidateCount: 1 };
      },
      async collectIndependentEvidence() {
        actions.push("collect-independent");
        throw new Error("synthetic replay observation unavailable");
      },
      async cleanupIsolation() { actions.push("remove-profile"); },
    },
  ), /synthetic replay observation unavailable/u);
  assert.ok(actions.indexOf("preserve-candidate") < actions.indexOf("collect-independent"));
  assert.ok(actions.indexOf("collect-independent") < actions.indexOf("--cleanup"));
  assert.equal(actions.includes("remove-profile"), false);
});

test("browser diagnostics distinguish request IDs across frames and keep only safe failure fields", () => {
  const hostname = "chosen-game.test";
  const secret = "synthetic-credential";
  const events = [];
  const observe = createBrowserRequestObserver({
    target: hostname, targetPort: 443, report: (entry) => events.push(entry),
  });
  const requestId = "same-chrome-id";
  const request = {
    url: `https://${hostname}/kcsapi/api_get_member/require_info?api_token=${secret}`,
    method: "POST",
    headers: { Authorization: secret },
    postData: secret,
  };
  const requestEvent = (sessionId, value) => ({
    method: "Network.requestWillBeSent", sessionId,
    params: { requestId, request: value, timestamp: 11, wallTime: Date.now() / 1000 },
  });
  observe(requestEvent("ignored-frame", { ...request, url: `https://other-game.test/?a=${secret}` }));
  observe(requestEvent("frame-a", request));
  observe(requestEvent("frame-b", request));
  observe({
    method: "Network.loadingFailed", sessionId: "frame-a", params: {
      requestId, timestamp: 19, canceled: true, errorText: "net::ERR_ABORTED",
    },
  });
  observe({
    method: "Network.loadingFailed", sessionId: "frame-b", params: {
      requestId, timestamp: 12, canceled: false, errorText: secret, blockedReason: "csp",
      corsErrorStatus: { failedParameter: secret },
    },
  });
  assert.deepEqual(events.map(({ browserRequest, phase, error, cancelled, elapsedMs, blocked, cors }) =>
    [browserRequest, phase, error, cancelled, elapsedMs, blocked, cors]), [
    [1, "started", undefined, undefined, undefined, undefined, undefined],
    [2, "started", undefined, undefined, undefined, undefined, undefined],
    [1, "failed", "ERR_ABORTED", true, 8000, undefined, undefined],
    [2, "failed", "other", false, 1000, "csp", true],
  ]);
  assert.doesNotMatch(JSON.stringify(events), /synthetic-credential|api_token|chosen-game|same-chrome-id/u);
});

test("one-command diagnostics survive profile deletion even when the capture has no candidate", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "fusou-diagnostics-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const configDirectory = join(root, ".tlsn-testplay");
  await mkdir(configDirectory, { mode: 0o700 });
  const profileDirectory = join(root, "profile");
  const appData = join(profileDirectory, "xdg-data", "fusou");
  await mkdir(appData, { recursive: true, mode: 0o700 });
  const runId = "00000000-0000-4000-8000-000000000604";
  const configPath = join(configDirectory, "launch.json");
  const attemptId = "a".repeat(64);
  const secret = "synthetic-token-never-copy";
  const runtimePrefix = "2026-12-06T06:56:51.650950+09:00  INFO proxy:process_connect:serve_stream:proxy:handle_request: ";
  const ctx = ` version: HTTP/1.1, uri: https://demo.invalid/path?api_token=${secret}`;
  const journal = [
    { schema_version: 1, event: "send_intent", attempt_id: attemptId, request_sha256: "b".repeat(64), target: "demo.invalid" },
    { schema_version: 1, event: "outcome", attempt_id: attemptId, outcome: "response_received" },
  ].map((line) => JSON.stringify(line) + "\n").join("");
  await writeFile(join(appData, "tlsn-origin-send-journal.jsonl"), journal, { mode: 0o600 });

  const status = await launchTestplayOneCommand(configPath, {
    async prepareIsolation() { return { runId }; },
    assertHostPrerequisites() {},
    async checkSigningDelegations() {},
    async runAuthAction() {},
    async launch(_path, _checkOnly, { diagnostics }) {
      const child = { stdout: new PassThrough(), stderr: new PassThrough() };
      const drained = diagnostics.observeOutput(child);
      const request = runtimePrefix + "proxy_https::proxy_server_https: " +
        "method: POST, uri: /kcsapi/api_get_member/require_info, content_type: application/x-www-form-urlencoded";
      child.stdout.write(request.slice(0, 37));
      child.stdout.write(request.slice(37) + ctx + "\n");
      child.stdout.write(runtimePrefix +
        "proxy_https::experimental_tlsn: TLSN proof pipeline completed, connection_id: 1" + ctx + "\n");
      const stamp = "2026-12-06T06:56:51.650950+09:00  INFO ";
      const stage = (name, outcome, elapsed) =>
        `${stamp}fusou_tlsn_capture: TLSN capture stage, exchange_sequence: 7, capture_stage: "${name}", capture_outcome: "${outcome}", elapsed_ms: ${elapsed}${ctx}\n`;
      child.stdout.write(stage("notary_admission", "completed", 11));
      child.stdout.write(stage("game_tls_handshake", "started", 0));
      const sdkStage = (message) => stamp + "proxy:process_connect:serve_stream:proxy:handle_request:capture_exchange: " +
        `fusou_tlsn_capture: ${message}${ctx} exchange_sequence: 7\n`;
      child.stdout.write(sdkStage("TLSN MPC handshake completed"));
      child.stdout.write(stage("game_response_read", "started", 0));
      child.stdout.write(sdkStage("TLSN first origin application record deferred"));
      child.stdout.write(sdkStage("TLSN origin TCP read reached EOF"));
      child.stdout.write(sdkStage("TLSN deferred response decryption started"));
      child.stdout.write(sdkStage("TLSN deferred response decryption completed"));
      child.stdout.write(stage("http_first_plaintext", "completed", 37));
      child.stdout.write(stage("http_headers_complete", "completed", 38));
      child.stdout.write(stage("game_response_read", "interrupted", 120_000));
      child.stdout.write(stage("token_url", "completed", 0));
      child.stdout.write(runtimePrefix + "proxy_https::proxy_server_https: " +
        "Experimental TLSN capture failed after origin outcome became ambiguous; no origin retry was attempted, " +
        "error: TLSN absolute exchange deadline exceeded; no upstream retry" + ctx + "\n");
      child.stdout.write(request + ctx + "\n");
      child.stdout.write(runtimePrefix + "proxy_https::experimental_tlsn: " +
        "TLSN capture unavailable while a prior capture is active; using ordinary proxy, connection_id: 1" +
        ctx + "\n");
      child.stdout.write(runtimePrefix +
        "proxy_https::proxy_server_https: status: 200 OK, uri: /kcsapi/api_get_member/require_info, content_type: text/plain" +
        ctx + "\n");
      child.stdout.write("Runtime Config validity ended; the approved game route is closed.\n");
      child.stdout.write(JSON.stringify({
        event: "testplay_browser_observer", state: "ready",
      }) + "\n");
      child.stdout.write(JSON.stringify({
        event: "testplay_browser_request", route: "require_info", phase: "started",
        browserRequest: 1, url: `https://demo.invalid/?api_token=${secret}`,
      }) + "\n");
      child.stdout.write(JSON.stringify({
        event: "testplay_browser_request", route: "require_info", phase: "failed",
        browserRequest: 1, elapsedMs: 8000, error: "ERR_ABORTED", cancelled: true, body: secret,
      }) + "\n");
      child.stdout.write(JSON.stringify({
        event: "testplay_game_tunnel", layer: "browser_game_relay", tunnelSequence: 1,
        phase: "first_end", elapsedMs: 8001, side: "client", signal: "end",
        address: secret,
      }) + "\n");
      child.stderr.end(`untrusted token: ${secret}\n`);
      child.stdout.write(runtimePrefix +
        "proxy_https::experimental_tlsn: TLSN capture finished after origin response, connection_id: 1, capture_execution_state: worker_verification_failed" + ctx + "\n");
      child.stdout.write(runtimePrefix +
        'proxy_https::real_tlsn: TLSN Worker POST completed, request_body_bytes: 12345, request_encoding: "gzip", response_status: 202' + ctx + "\n");
      child.stdout.write(runtimePrefix +
        'proxy_https::real_tlsn: TLSN Worker POST completed, request_body_bytes: 67890, request_encoding: "identity", response_status: 200\n');
      child.stdout.write(JSON.stringify({
        event: "testplay_process_peak_rss", role: "prover", peakRssBytes: 450560, secret,
      }) + "\n");
      child.stdout.write(JSON.stringify({
        event: "testplay_process_peak_rss", role: "notary", peakRssBytes: 237568, secret,
      }) + "\n");
      for (const stage of ["app_ready", "app_before_start", "app_game_route_ready", "app_browser_ready", "before_exchange", "mpc_allocated", "mpc_key_exchange_prepared", "mpc_ghash_prepared",
    "mpc_vm_prepared", "mpc_vm_flushed", "mpc_configuration",
        "prover_stream_allocated", "transcript_proof", "worker_post", "candidate_save"]) {
        child.stdout.write(JSON.stringify({
          event: "testplay_stage_rss", stage, outcome: "completed",
          rssStartBytes: 4096, rssEndBytes: 8192, rssPeakBytes: 12288,
          rssBreakdown: {
            start: { totalBytes: 4096, anonBytes: 0, fileBytes: 4096, shmemBytes: 0 },
            peak: { totalBytes: 12288, anonBytes: 8192, fileBytes: 4096, shmemBytes: 0, captureRecorderCapacityBytes: 2048, secret },
            end: { totalBytes: 8192, anonBytes: 4096, fileBytes: 4096, shmemBytes: 0 },
          },
          sampleIntervalMs: stage === "app_ready" ? null : 25, secret,
        }) + "\n");
      }
      child.stdout.write('{"event":"testplay_stage_rss","stage":"invalid"}\n');
      child.stdout.end('{"event":"testplay_browser_observer","state":"pipe_closed"}');
      await drained;
      return 0;
    },
    async readRunProfile() { return { stage: "ended", runId, profileDirectory }; },
    async persistEvidence() { return { state: "NO_CANDIDATE_ARTIFACTS", candidateCount: 0 }; },
    async cleanupIsolation() { await rm(profileDirectory, { recursive: true }); },
  });
  assert.equal(status, 0);
  await assert.rejects(lstat(profileDirectory), { code: "ENOENT" });
  const directory = join(configDirectory, "diagnostics", runId);
  const eventsPath = join(directory, "capture-events.jsonl");
  const summaryPath = join(directory, "summary.json");
  for (const file of [eventsPath, summaryPath]) assert.equal((await stat(file)).mode & 0o777, 0o600);
  const [eventsRaw, summaryRaw] = await Promise.all([readFile(eventsPath, "utf8"), readFile(summaryPath, "utf8")]);
  for (const string of [secret, attemptId, "demo.invalid", "api_token"]) {
    assert.ok(!(eventsRaw + summaryRaw).includes(string));
  }
  const events = eventsRaw.trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(events.filter(({ event }) => event === "require_info_post_observed").length, 2);
  assert.equal(events.find(({ event }) => event === "require_info_response_observed")?.status, 200);
  const summary = JSON.parse(summaryRaw);
  assert.deepEqual(summary.processPeakRssBytes, { prover: 450560, notary: 237568 });
  assert.deepEqual(summary.workerVerificationPosts.map(({ at, ...post }) => post), [
    { bodyBytes: 12345, encoding: "gzip", status: 202 },
    { bodyBytes: 67890, encoding: "identity", status: 200 },
  ]);
  assert.deepEqual(summary.stageRss.map(({ stage }) => stage), [
    "app_ready", "app_before_start", "app_game_route_ready", "app_browser_ready",
    "before_exchange", "mpc_allocated", "mpc_key_exchange_prepared", "mpc_ghash_prepared",
    "mpc_vm_prepared", "mpc_vm_flushed", "mpc_configuration", "prover_stream_allocated", "transcript_proof",
    "worker_post", "candidate_save",
  ]);
  assert.ok(summary.stageRss.every(({ rssPeakBytes, rssBreakdown }) =>
    rssPeakBytes === 12288 && rssBreakdown.peak.anonBytes === 8192 &&
    rssBreakdown.peak.fileBytes === 4096 && rssBreakdown.peak.captureRecorderCapacityBytes === 2048));
  assert.equal(summary.streamState, "drained");
  assert.equal(summary.logState, "complete");
  assert.equal(summary.lastCaptureState, "worker_verification_failed");
  assert.deepEqual(summary.transportExchanges, [{
    exchangeSequence: 7,
    stages: {
      notary_admission: { outcome: "completed", at: "2026-12-06T06:56:51.650950+09:00", elapsedMs: 11 },
      game_tls_handshake: { outcome: "completed", at: "2026-12-06T06:56:51.650950+09:00" },
      first_encrypted_response_deferred: { outcome: "completed", at: "2026-12-06T06:56:51.650950+09:00" },
      origin_tcp_read_eof: { outcome: "completed", at: "2026-12-06T06:56:51.650950+09:00" },
      deferred_response_decryption: { outcome: "completed", at: "2026-12-06T06:56:51.650950+09:00" },
      http_first_plaintext: { outcome: "completed", at: "2026-12-06T06:56:51.650950+09:00", elapsedMs: 37 },
      http_headers_complete: { outcome: "completed", at: "2026-12-06T06:56:51.650950+09:00", elapsedMs: 38 },
      game_response_read: { outcome: "interrupted", at: "2026-12-06T06:56:51.650950+09:00", elapsedMs: 120_000 },
    },
  }]);
  assert.equal(summary.counts.capture_transport_stage, 11);
  assert.equal(summary.lastFailureReason, "exchange_deadline");
  assert.equal(summary.counts.game_route_expired, 1);
  assert.equal(summary.counts.capture_busy, 1);
  assert.deepEqual(summary.browserObserverStates, ["ready", "pipe_closed"]);
  assert.equal(summary.browserRequests[0].error, "ERR_ABORTED");
  assert.equal(summary.browserRequests[0].elapsedMs, 8000);
  assert.equal(summary.tunnelEnds[0].side, "client");
  assert.equal(summary.tunnelEnds[0].signal, "end");
  assert.equal(summary.candidateCount, 0);
  assert.equal(summary.authCleanup, "confirmed");
  assert.equal(summary.pacRecovery, "confirmed");
  assert.equal(summary.profileCleanup, "confirmed");
  assert.deepEqual(summary.originJournal, {
    state: "observed", intentCount: 1,
    outcomes: { send_started: 0, not_sent: 0, unknown: 0, response_received: 1 },
  });
});

test("one-command diagnostics retain a partial timeline when PAC recovery is required", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "fusou-diagnostics-interrupted-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, ".tlsn-testplay");
  await mkdir(directory, { mode: 0o700 });
  const runId = "00000000-0000-4000-8000-000000000605";
  await assert.rejects(launchTestplayOneCommand(join(directory, "launch.json"), {
    async prepareIsolation() { return { runId }; },
    assertHostPrerequisites() {},
    async checkSigningDelegations() {},
    async runAuthAction(_path, action) { assert.notEqual(action, "--cleanup"); },
    async launch() { throw new Error("simulated failure"); },
    async readRunProfile() { return { stage: "recovery_required", runId }; },
    async cleanupIsolation() { assert.fail("must preserve isolation for PAC recovery"); },
  }), /deferred until APP PAC recovery is confirmed/u);
  const summary = JSON.parse(await readFile(join(directory, "diagnostics", runId, "summary.json"), "utf8"));
  assert.equal(summary.commandOutcome, "failed");
  assert.equal(summary.pacRecovery, "unconfirmed");
  assert.equal(summary.candidateCount, null);
  assert.equal(summary.profileCleanup, "not_checked");
  assert.equal(summary.counts.runtime_failed, 1);
});

test("one-command cleanup still deletes Auth after evidence saving fails and retains the profile", async () => {
  const actions = [];
  await assert.rejects(
    launchTestplayOneCommand("/canonical/.tlsn-testplay/launch.json", {
      async checkSigningDelegations() {},
      async prepareIsolation() {
        return { networkPolicySha256: "a".repeat(64), serviceCaBundleSha256: "b".repeat(64) };
      },
      assertHostPrerequisites() {},
      async runAuthAction(_path, action) { actions.push(action); },
      async launch() { actions.push("END-PAC-confirmed"); return 0; },
      async readRunProfile() {
        return {
          stage: "ended",
          runId: "00000000-0000-4000-8000-000000000602",
          profileDirectory: "/tmp/fusou-tp-retained",
        };
      },
      async persistEvidence() {
        actions.push("save-failed");
        throw new Error("evidence destination write failed");
      },
      async cleanupIsolation() { actions.push("profile-removed"); },
    }),
    /evidence destination write failed/u,
  );
  assert.ok(actions.indexOf("END-PAC-confirmed") < actions.indexOf("save-failed"));
  assert.ok(actions.indexOf("save-failed") < actions.indexOf("--cleanup"));
  assert.equal(actions.includes("profile-removed"), false);
});

test("same-run evidence recovery requires Auth cleanup and PAC confirmation", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "tlsn-testplay-evidence-resume-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runId = "00000000-0000-4000-8000-000000000603";
  const actions = [];
  const result = await resumeTestplayEvidenceCleanup("/canonical/.tlsn-testplay/launch.json", {
    async readRunProfile() {
      return {
        stage: "ended",
        runId,
        profileDirectory: join(root, "profile"),
        pacStatePath: join(root, "pac-state"),
        sessionPath: join(root, "session"),
        devicePath: join(root, "device"),
        pendingPath: join(root, "pending"),
        statePath: join(root, "state"),
      };
    },
    async readCleanupReceipt(profileDirectory, selectedRunId) {
      assert.equal(profileDirectory, join(root, "profile"));
      assert.equal(selectedRunId, runId);
      actions.push("auth-cleanup-receipt");
      return { state: "TESTPLAY_AUTH_DEVICE_CLEANED", runId };
    },
    async assertPacStateAbsent(path) {
      assert.equal(path, join(root, "pac-state"));
      actions.push("pac-absent");
    },
    async persistEvidence(input) {
      assert.equal(input.runId, runId);
      actions.push("save-evidence");
      return { state: "TESTPLAY_EVIDENCE_PRESERVED_UNVERIFIED", candidateCount: 1 };
    },
    async cleanupIsolation() { actions.push("remove-profile"); },
    async verifyEvidence(input) {
      assert.equal(input.runId, runId);
      if (actions.includes("remove-profile")) {
        assert.equal(input.profileDirectory, undefined);
        actions.push("readback-after-profile-removal");
      } else {
        assert.equal(input.profileDirectory, join(root, "profile"));
        actions.push("readback-before-profile-removal");
      }
      return {
        state: "TESTPLAY_EVIDENCE_READBACK_VERIFIED",
        runId,
        candidateCount: 1,
      };
    },
    async verifyIndependentEvidence() {
      actions.push(actions.includes("remove-profile")
        ? "independent-readback-after-profile-removal"
        : "independent-readback-before-profile-removal");
      return {
        state: "TESTPLAY_INDEPENDENT_EVIDENCE_READBACK_VERIFIED",
        runId,
        candidateCount: 1,
        materialCount: 3,
      };
    },
  });
  assert.equal(result.state, "TESTPLAY_EVIDENCE_READBACK_VERIFIED");
  assert.equal(result.preRemovalReadback.state, "TESTPLAY_EVIDENCE_READBACK_VERIFIED");
  assert.equal(result.readback.state, "TESTPLAY_EVIDENCE_READBACK_VERIFIED");
  assert.equal(result.independentReadback.state, "TESTPLAY_INDEPENDENT_EVIDENCE_READBACK_VERIFIED");
  assert.deepEqual(actions, [
    "auth-cleanup-receipt", "pac-absent", "save-evidence",
    "readback-before-profile-removal", "independent-readback-before-profile-removal",
    "remove-profile", "readback-after-profile-removal", "independent-readback-after-profile-removal",
  ]);
});

test("evidence recovery retains the profile when pre-removal readback fails", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "tlsn-testplay-evidence-readback-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runId = "00000000-0000-4000-8000-000000000604";
  const actions = [];
  await assert.rejects(
    resumeTestplayEvidenceCleanup("/canonical/.tlsn-testplay/launch.json", {
      async readRunProfile() {
        return {
          stage: "ended",
          runId,
          profileDirectory: join(root, "profile"),
          pacStatePath: join(root, "pac-state"),
          sessionPath: join(root, "session"),
          devicePath: join(root, "device"),
          pendingPath: join(root, "pending"),
          statePath: join(root, "state"),
        };
      },
      async readCleanupReceipt(_profileDirectory, selectedRunId) {
        assert.equal(selectedRunId, runId);
        actions.push("auth-cleanup-receipt");
        return { state: "TESTPLAY_AUTH_DEVICE_CLEANED", runId };
      },
      async assertPacStateAbsent() { actions.push("pac-absent"); },
      async persistEvidence() {
        actions.push("save-evidence");
        return { state: "TESTPLAY_EVIDENCE_PRESERVED_UNVERIFIED", candidateCount: 1 };
      },
      async verifyEvidence() {
        actions.push("readback-failed");
        throw new Error("saved evidence pre-removal readback failed");
      },
      async cleanupIsolation() { actions.push("remove-profile"); },
    }),
    /saved evidence pre-removal readback failed/u,
  );
  assert.deepEqual(actions, [
    "auth-cleanup-receipt", "pac-absent", "save-evidence", "readback-failed",
  ]);
});

test("one-command testplay does not prepare Auth when isolation fails or PAC recovery is pending", async () => {
  let authCalls = 0;
  await assert.rejects(
    launchTestplayOneCommand("/canonical/.tlsn-testplay/launch.json", {
      async checkSigningDelegations() {},
      async prepareIsolation() { throw new Error("CA digest mismatch"); },
      async runAuthAction() { authCalls += 1; },
    }),
    /CA digest mismatch/u,
  );
  assert.equal(authCalls, 0);

  const actions = [];
  await assert.rejects(
    launchTestplayOneCommand("/canonical/.tlsn-testplay/launch.json", {
      async checkSigningDelegations() {},
      async prepareIsolation() {
        return { networkPolicySha256: "a".repeat(64), serviceCaBundleSha256: "b".repeat(64) };
      },
      assertHostPrerequisites() {},
      async runAuthAction(_path, action) { actions.push(action); },
      async launch() { throw new Error("runtime stopped"); },
      async readRunProfile() { return { stage: "recovery_required" }; },
    }),
    /deferred until APP PAC recovery is confirmed/u,
  );
  assert.deepEqual(actions, ["--preflight", "--ensure"]);
});

test("one-command testplay checks signing authority before Auth and releases the unused profile", async () => {
  const configPath = "/canonical/.tlsn-testplay/launch.json";
  let cleaned = false;
  await assert.rejects(launchTestplayOneCommand(configPath, {
    async prepareIsolation() { return {}; },
    assertHostPrerequisites() {},
    async cleanupIsolation(path) { assert.equal(path, configPath); cleaned = true; },
    async checkSigningDelegations(path) {
      assert.equal(path, configPath);
      throw new Error("Expired signing delegation");
    },
    async runAuthAction() { assert.fail("Expired authority must not use trial Auth"); },
  }), /Expired signing delegation/u);
  assert.ok(cleaned);
});

test("one-command testplay rejects a missing release composition before trial Auth", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "fusou-missing-composition-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const launchPath = join(root, "launch.json");
  await writeFile(launchPath, JSON.stringify({ schemaVersion: 1, runtimeConfig: "runtime.json" }), { mode: 0o600 });
  await writeFile(join(root, "runtime.json"), "{}", { mode: 0o600 });
  let cleaned = false;
  await assert.rejects(launchTestplayOneCommand(launchPath, {
    async prepareIsolation() { return {}; },
    assertHostPrerequisites() {},
    async cleanupIsolation() { cleaned = true; },
    async runAuthAction() { assert.fail("Unsigned release must not use trial Auth"); },
  }), /requires a signed release composition/u);
  assert.ok(cleaned);
});

test("one-command testplay removes an unused profile when management preflight fails", async () => {
  const actions = [];
  await assert.rejects(
    launchTestplayOneCommand("/canonical/.tlsn-testplay/launch.json", {
      async checkSigningDelegations() {},
      async prepareIsolation() {
        return { networkPolicySha256: "a".repeat(64), serviceCaBundleSha256: "b".repeat(64) };
      },
      assertHostPrerequisites() {},
      async runAuthAction(_path, action) {
        actions.push(action);
        throw new Error("management token unavailable");
      },
      async cleanupIsolation(path) {
        assert.equal(path, "/canonical/.tlsn-testplay/launch.json");
        actions.push("cleanup-isolation");
      },
      async launch() {
        assert.fail("APP startup must not run after management preflight fails");
      },
    }),
    /management token unavailable/u,
  );
  assert.deepEqual(actions, ["--preflight", "cleanup-isolation"]);
});

test("the testplay gate uses the shared APP autostart setting", () => {
  const config = {
    app: {
      connect_kc_server: { kc_server_name: "configured-target" },
      auth: {
        allow_anonymous_auth_bootstrap: false,
        allow_pending_upload_retry: false,
        deny_auth: false,
      },
      autostart: { enable: false },
      browser: { url: "about:blank" },
      database: {
        allow_data_to_cloud: false,
        allow_data_to_shared_cloud: false,
        allow_data_to_local: false,
      },
      asset_sync: { enable: false, asset_upload_enable: false },
      discord: { enable_discord_integration: false },
      quest_tree_sender: { enable: false },
      ship_growth_sender: { enable: false },
      soku_speed_sender: { enable: false },
      remodel_sender: { enable: false },
    },
    proxy: {
      tlsn: { enabled: true, candidate_capture_enabled: true },
      capture_enabled: false,
      allow_save_api_requests: false,
      allow_save_api_responses: false,
      allow_save_resources: false,
      allow_save_main_js_local: false,
      pac: { use_custom_pac: false },
    },
  };
  assert.equal(isTestplayAppConfigSafe(config), true);
  assert.equal(isTestplayAppConfigSafe({
    ...config,
    proxy: { ...config.proxy, capture_enabled: true },
  }), false);
  assert.equal(isTestplayAppConfigSafe({
    ...config,
    proxy: { ...config.proxy, tlsn: { ...config.proxy.tlsn, candidate_capture_enabled: false } },
  }), false);
  assert.equal(
    isTestplayAppConfigSafe({ ...config, app: { ...config.app, autostart: { enable: true } } }),
    false,
  );
});

test("the start authorization is interactive, exact, and fails closed on EOF or cancellation", async () => {
  assert.throws(() => requireInteractiveTerminal({ isTTY: false }, { isTTY: true }), /no Runtime Config was published/u);
  assert.equal(acceptOperatorCommand("READY", "READY"), true);
  assert.equal(acceptOperatorCommand("END", "START"), false);
  assert.throws(() => acceptOperatorCommand("anything else", "START"), /START or END/u);
  const output = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
  await assert.rejects(
    readOperatorCommand("READY or END: ", [], Readable.from([]), output),
    /terminal EOF/u,
  );
  assert.equal(
    await readOperatorCommand("READY or END: ", [], Readable.from(["END\n"]), output),
    "END",
  );
});

test("a route resource returned after cancellation is closed instead of being retained", async () => {
  const guard = createRouteStartGuard();
  const attempt = guard.begin();
  const pendingResource = deferred();
  let closeCount = 0;
  const creation = acquireCurrentRouteResource(guard, attempt, () => pendingResource.promise);
  guard.close();
  pendingResource.resolve({ close: async () => { closeCount += 1; } });
  await assert.rejects(creation, /start was cancelled/u);
  assert.equal(closeCount, 1);
  assert.throws(() => guard.begin(), /no longer startable/u);
});

test("private APP trust includes the approved game origin CA before and after trust updates", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "fusou-app-ca-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const certificates = join(root, "sealed-bundle");
  const localAnchors = join(root, "sealed-anchors");
  await mkdir(certificates);
  await mkdir(localAnchors);
  const openssl = (...args) => {
    const result = spawnSync("/usr/bin/openssl", args, { encoding: "utf8", timeout: 10_000 });
    assert.equal(result.status, 0, result.stderr);
  };
  const createCa = (name, path) => openssl(
    "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes",
    "-subj", `/CN=${name}`, "-addext", "basicConstraints=critical,CA:TRUE",
    "-days", "1", "-keyout", join(root, `${name}.key`), "-out", path,
  );
  const serviceBundlePath = join(certificates, "ca-certificates.crt");
  const serviceAnchorPath = join(localAnchors, "approved-service.crt");
  const originPemPath = join(root, "game-origin.pem");
  const originDerPath = join(root, "game-origin.der");
  createCa("service-ca", serviceAnchorPath);
  createCa("game-origin-ca", originPemPath);
  openssl("x509", "-in", originPemPath, "-outform", "DER", "-out", originDerPath);
  const hostname = "approved-game.invalid";
  const serverCsr = join(root, "game-server.csr");
  const serverPemPath = join(root, "game-server.pem");
  const extensions = join(root, "game-server.ext");
  openssl("req", "-new", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes",
    "-subj", `/CN=${hostname}`, "-keyout", join(root, "game-server.key"), "-out", serverCsr);
  await writeFile(extensions, `subjectAltName=DNS:${hostname}\nextendedKeyUsage=serverAuth\n`);
  openssl("x509", "-req", "-in", serverCsr, "-CA", originPemPath,
    "-CAkey", join(root, "game-origin-ca.key"), "-CAcreateserial", "-days", "1",
    "-extfile", extensions, "-out", serverPemPath);
  const servicePem = await readFile(serviceAnchorPath, "utf8");
  const originPem = await readFile(originPemPath, "utf8");
  await writeFile(serviceBundlePath, servicePem, { mode: 0o400 });
  assert.notEqual(spawnSync("/usr/bin/openssl", [
    "verify", "-verify_hostname", hostname, "-CAfile", serviceBundlePath, serverPemPath,
  ]).status, 0);

  const network = {
    trustOverlayCertificates: certificates,
    trustOverlayLocalCertificates: localAnchors,
  };
  await assert.rejects(createTestplayAppCaMounts(network, root, {
    path: originDerPath, sha256: "0".repeat(64),
  }), /differs from the approved Notary anchor SHA-256/u);
  const mounts = await createTestplayAppCaMounts(network, root, {
    path: originDerPath, sha256: await hashFile(originDerPath),
  });
  assert.deepEqual(mounts.map(([, target]) => target), [
    "/etc/ssl/certs", "/usr/local/share/ca-certificates",
    "/etc/ca-certificates.conf", "/etc/ca-certificates/update.d",
  ]);
  for (const [source] of mounts) assert.ok(source.startsWith(join(root, "app-ca") + "/"));
  const [[bundle], [anchors], [config], [hooks]] = mounts;
  const runtimeBundle = join(bundle, "ca-certificates.crt");
  openssl("verify", "-CAfile", runtimeBundle, serviceAnchorPath);
  openssl("verify", "-verify_hostname", hostname, "-CAfile", runtimeBundle, serverPemPath);
  assert.equal(await readFile(join(anchors, "approved-service.crt"), "utf8"), servicePem);
  assert.equal(await readFile(join(anchors, "approved-game-origin-ca.crt"), "utf8"), originPem);
  assert.match(await readFile(config, "utf8"), /^#[^\n]+\n$/u);
  assert.deepEqual(await readdir(hooks), []);
  const rebuild = spawnSync("/usr/sbin/update-ca-certificates", [
    "--fresh", "--certsconf", config, "--certsdir", certificates,
    "--localcertsdir", anchors, "--etccertsdir", bundle, "--hooksdir", hooks,
  ], { encoding: "utf8", timeout: 10_000 });
  assert.equal(rebuild.status, 0, rebuild.stderr);
  openssl("verify", "-CAfile", runtimeBundle, serviceAnchorPath);
  openssl("verify", "-verify_hostname", hostname, "-CAfile", runtimeBundle, serverPemPath);
  assert.equal(await readFile(serviceBundlePath, "utf8"), servicePem);
});

test("runtime executable hashes and the private execution record are verified", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "fusou-execution-record-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const running = startProcess(
    process.execPath,
    ["-e", "setInterval(() => {}, 1000)"],
    { HOME: root, PATH: process.env.PATH ?? "/usr/bin:/bin" },
    "ignore",
  );
  const originalLog = console.log;
  const log = [];
  console.log = (...values) => log.push(values.join(" "));
  try {
    const expectedSha256 = await hashFile(process.execPath);
    const actualSha256 = await waitForRunningExecutable(
      running, expectedSha256, "test child", undefined,
    );
    assert.equal(actualSha256, expectedSha256);

    const recordsDirectory = join(root, ".testplay-records");
    await mkdir(recordsDirectory, { mode: 0o755 });
    await assert.rejects(
      persistExecutionArtifacts(root, { epoch: "14" }, {}, actualSha256, actualSha256),
      /execution artifact directory/u,
    );
    await chmod(recordsDirectory, 0o700);
    await persistExecutionArtifacts(root, { epoch: "14" }, {
      commitSha: "1".repeat(40),
      sourceSha256: "2".repeat(64),
      sourceFileClean: true,
    }, actualSha256, actualSha256);

    const [recordName] = await readdir(recordsDirectory);
    const recordPath = join(recordsDirectory, recordName);
    const record = JSON.parse(await readFile(recordPath, "utf8"));
    assert.equal((await stat(recordsDirectory)).mode & 0o777, 0o700);
    assert.equal((await stat(recordPath)).mode & 0o777, 0o600);
    assert.equal(record.launcherCommitSha, "1".repeat(40));
    assert.equal(record.launcherSourceSha256, "2".repeat(64));
    assert.equal(record.launcherSourceFileClean, true);
    assert.equal(record.appExecutableSha256, expectedSha256);
    assert.equal(record.notaryExecutableSha256, expectedSha256);
    assert.equal(record.runtimeConfigEpoch, "14");
    assert.equal(JSON.parse(log[0]).event, "testplay_execution_artifacts_verified");
    assert.equal(JSON.parse(log[0]).appExecutableSha256, expectedSha256);
  } finally {
    console.log = originalLog;
    await stopProcess(running, "SIGTERM", undefined, "test executable");
  }
});

test("PAC readiness requires a private active transaction and cleanup removes its state", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "fusou-pac-state-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const statePath = join(root, "linux-pac-settings.state");
  await writeFile(statePath, [
    "version=1", "backend=gnome", "phase=active",
    "applied_mode=J2F1dG8=", "applied_url=J2h0dHA6Ly9sb2NhbGhvc3Q6NDcwMDAvcHJveHkucGFjJw==", "",
  ].join("\n"), { mode: 0o600 });
  assert.match(await readActivePacState(statePath), /^[a-f0-9]{64}$/u);
  await assert.rejects(assertPacStateAbsent(statePath), /recovery state remains/u);
  await rm(statePath);
  await assertPacStateAbsent(statePath);
});

test("END and an overlapping interruption share one deterministic APP shutdown", async () => {
  const routeGate = deferred();
  const calls = { route: 0, app: 0, pac: 0, completed: 0 };
  let phase;
  const shutdown = createAppShutdownController({
    async closeGameRoute() {
      calls.route += 1;
      await routeGate.promise;
    },
    async stopApp() {
      calls.app += 1;
    },
    async assertPacRestored() {
      calls.pac += 1;
    },
    setPhase(value) { phase = value; },
    onComplete() { calls.completed += 1; },
  });

  const endRequest = shutdown.stop();
  const interruptCleanup = shutdown.stop();
  assert.strictEqual(endRequest, interruptCleanup);
  await Promise.resolve();
  assert.equal(calls.route, 1);
  assert.equal(calls.app, 0);
  routeGate.resolve();
  assert.deepEqual(await Promise.all([endRequest, interruptCleanup]), [
    { state: "ENDED" },
    { state: "ENDED" },
  ]);
  assert.deepEqual(calls, { route: 1, app: 1, pac: 1, completed: 1 });
  assert.equal(phase, "ENDED");
  assert.equal(shutdown.completed, true);
});

test("PAC restoration failure has a fixed diagnostic and cannot report END success", async () => {
  const calls = { route: 0, app: 0, pac: 0, completed: 0 };
  let phase;
  const shutdown = createAppShutdownController({
    async closeGameRoute() { calls.route += 1; },
    async stopApp() { calls.app += 1; },
    async assertPacRestored() {
      calls.pac += 1;
      throw new Error("synthetic PAC state remains");
    },
    setPhase(value) { phase = value; },
    onComplete() { calls.completed += 1; },
  });
  await assert.rejects(shutdown.stop(), (error) => {
    assert.equal(error.code, "cleanup_pac_state_readback");
    assert.equal(error.message, "Testplay cleanup failed at cleanup_pac_state_readback");
    assert.equal(error.cause.message, "synthetic PAC state remains");
    return true;
  });
  assert.equal(shutdown.completed, false);
  assert.equal(shutdown.failure.code, "cleanup_pac_state_readback");
  assert.equal(phase, "STOP_FAILED");
  assert.deepEqual(calls, { route: 1, app: 1, pac: 1, completed: 0 });
  await assert.rejects(shutdown.stop(), (error) =>
    error.code === "cleanup_pac_state_readback");
  assert.deepEqual(calls, { route: 1, app: 1, pac: 1, completed: 0 });
});

test("APP SIGINT restores PAC while its private D-Bus is live and waits for bus teardown", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "fusou-private-dbus-end-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const pacStateFile = join(root, "linux-pac-settings.state");
  const appScript = join(root, "fake-app.mjs");
  const appPidFile = join(root, "app.pid");
  const readyFile = join(root, "app.ready");
  const busAddressFile = join(root, "bus.address");
  const resultFile = join(root, "cleanup.result");
  await writeFile(pacStateFile, "active\n", { mode: 0o600 });
  await writeFile(appScript, [
    'import { spawnSync } from "node:child_process";',
    'import { unlinkSync, writeFileSync } from "node:fs";',
    "const [pacStateFile, readyFile, busAddressFile, resultFile] = process.argv.slice(2);",
    'process.on("SIGINT", () => {',
    '  const result = spawnSync("/usr/bin/dbus-update-activation-environment", ["HOME"], { timeout: 5000 });',
    '  writeFileSync(busAddressFile, process.env.DBUS_SESSION_BUS_ADDRESS ?? "");',
    '  if (result.error || result.status !== 0) { writeFileSync(resultFile, "private-bus-unavailable"); process.exit(71); }',
    '  unlinkSync(pacStateFile);',
    '  writeFileSync(resultFile, "pac-restored-with-private-bus");',
    "  process.exit(0);",
    "});",
    "setInterval(() => {}, 1000);",
    'writeFileSync(readyFile, "ready");',
    "",
  ].join("\n"), { mode: 0o600 });

  const wrapper = [
    "set -eu",
    "umask 077",
    "dbus-update-activation-environment HOME",
    'printf "%s\\n" "$$" > "$1"',
    "shift",
    'exec "$@"',
  ].join("; ");
  const environment = buildTestplayChildEnvironment(
    { HOME: root, LANG: "C.UTF-8" },
    { TMPDIR: root },
  );
  const running = startProcess("/usr/bin/dbus-run-session", [
    "--", "bash", "-c", wrapper, "testplay-dbus", appPidFile,
    process.execPath, appScript, pacStateFile, readyFile, busAddressFile, resultFile,
  ], environment);

  let ready = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      await readFile(readyFile);
      ready = true;
      break;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      if (running.child.exitCode !== null || running.child.signalCode !== null) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  assert.equal(ready, true, "fake APP should install its shutdown handler under dbus-run-session");

  const appPid = (await readFile(appPidFile, "utf8")).trim();
  const appProcessGroup = spawnSync("ps", ["-o", "pgid=", "-p", appPid], { encoding: "utf8" }).stdout.trim();
  await stopProcess(running, "SIGINT", appPidFile, "test APP in private D-Bus");
  assert.equal(running.child.exitCode, 0);
  assert.equal(
    await readFile(resultFile, "utf8").catch(() => "cleanup result missing"),
    "pac-restored-with-private-bus",
    `APP PID ${appPid}, process group ${appProcessGroup}, D-Bus launcher PID ${running.child.pid}`,
  );
  await assertPacStateAbsent(pacStateFile);
  const address = await readFile(busAddressFile, "utf8");
  const busSocket = /(?:^|,)unix:path=([^,]+)/u.exec(address)?.[1];
  assert.ok(busSocket, "private D-Bus should expose a filesystem socket in the disposable TMPDIR");
  // dbus-run-session can exit before the independently scheduled daemon unlinks its socket.
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    const pending = await lstat(busSocket).catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!pending) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  await assert.rejects(lstat(busSocket), { code: "ENOENT" });
});

test("the isolated static resolver contains only the dedicated services and cannot use DNS", () => {
  const hosts = [
    "127.0.0.1 localhost",
    "127.0.0.2 tlsn-verify.fusou.dev",
    "127.0.0.3 tlsn-config.fusou.dev",
    "127.0.0.4 yakmlupdjpgsbxfopjja.supabase.co",
    "127.0.0.5 tlsn-web.fusou.dev",
  ].join("\n");
  assert.doesNotThrow(() => assertStaticEgressConfiguration(
    hosts, "hosts: files\n", "# resolver intentionally has no nameserver\n", "selected-game.example",
  ));
  assert.throws(() => assertStaticEgressConfiguration(
    `${hosts}\n127.0.0.6 selected-game.example`,
    "hosts: files\n", "", "selected-game.example",
  ), /dedicated service allowlist/);
  assert.throws(() => assertStaticEgressConfiguration(
    hosts, "hosts: files dns\n", "", "selected-game.example",
  ), /only the static hosts file/);
  assert.throws(() => assertStaticEgressConfiguration(
    hosts, "hosts: files\n", "nameserver 192.0.2.53\n", "selected-game.example",
  ), /must not configure DNS/);
});

test("start-time fingerprint covers the complete APP and launch configurations", () => {
  const base = {
    launchConfigSha256: "a".repeat(64),
    appConfigSha256: "b".repeat(64),
    target: "approved.example",
    runProfile: { runId: "run-1", profileManifestSha256: "c".repeat(64) },
    network: { networkPolicySha256: "d".repeat(64) },
  };
  assert.notEqual(testplayInputFingerprint(base), testplayInputFingerprint({
    ...base, appConfigSha256: "c".repeat(64),
  }));
  assert.notEqual(testplayInputFingerprint(base), testplayInputFingerprint({
    ...base, target: "other.example",
  }));
  assert.notEqual(testplayInputFingerprint(base), testplayInputFingerprint({
    ...base, network: { networkPolicySha256: "e".repeat(64) },
  }));
});

test("isolated child environment preserves GUI inputs but excludes management credentials and proxies", () => {
  const env = buildTestplayChildEnvironment({
    DISPLAY: ":0",
    XAUTHORITY: "/private/xauthority",
    HTTP_PROXY: "http://proxy.invalid",
    CLOUDFLARE_API_TOKEN: "synthetic-only",
    FUSOU_RELEASE_CAPABILITY: "synthetic-only",
  }, { HOME: "/isolated/home", DCONF_PROFILE: "/isolated/dconf" });
  assert.equal(env.DISPLAY, ":0");
  assert.equal(env.XAUTHORITY, "/private/xauthority");
  assert.equal(env.HOME, "/isolated/home");
  assert.equal(env.DCONF_PROFILE, "/isolated/dconf");
  assert.equal(env.PATH, "/usr/bin:/bin");
  assert.equal(env.HTTP_PROXY, undefined);
  assert.equal(env.CLOUDFLARE_API_TOKEN, undefined);
  assert.equal(env.FUSOU_RELEASE_CAPABILITY, undefined);
});

test("isolated system command environment adds sbin tools without inheriting the host PATH", () => {
  const env = buildIsolatedSystemCommandEnvironment({
    DISPLAY: ":0",
    PATH: "/untrusted/bin:/usr/local/sbin:/usr/bin:/bin",
    HTTP_PROXY: "http://proxy.invalid",
  });
  assert.equal(env.DISPLAY, ":0");
  assert.equal(env.PATH, "/usr/bin:/bin:/usr/sbin:/sbin");
  assert.equal(env.PATH.includes("/untrusted"), false);
  assert.equal(env.HTTP_PROXY, undefined);
});

test("missing or mismatched Notary inputs stop before publication or process startup", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "fusou-launch-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const binary = join(root, "notary");
  const launchDirectory = join(root, ".tlsn-testplay");
  await mkdir(launchDirectory, { mode: 0o700 });
  const config = join(launchDirectory, "launch.json");
  const operator = join(root, "operator.json");
  const anchor = join(root, "anchor.der");
  const serviceCa = join(root, "approved-service-ca.pem");
  const serviceCaKey = join(root, "fixture-service-ca-key.pem");
  const caResult = spawnSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes",
    "-keyout", serviceCaKey, "-out", serviceCa, "-days", "1",
    "-subj", "/CN=FUSOU Testplay Preflight Fixture CA",
  ], { encoding: "utf8", timeout: 15_000 });
  assert.equal(caResult.status, 0, "test CA generation must succeed");
  await chmod(serviceCa, 0o600);
  const serviceCaBytes = await readFile(serviceCa);
  const executable = '#!/bin/sh\nprintf "unexpected execution" >> "$2"\n';
  const operatorContent = JSON.stringify({
    listen: "127.0.0.1:47047",
    public: { endpoint: "127.0.0.1:47047" },
    origin_trust_anchor_der: anchor, ledger_directory: join(root, "ledger"),
  });
  await writeFile(binary, executable, { mode: 0o700 });
  await writeFile(operator, operatorContent, { mode: 0o600 });
  const digest = (value) => createHash("sha256").update(value).digest("hex");
  await writeFile(config, JSON.stringify({
    schemaVersion: 1,
    runtimeConfig: join(root, "unused-remote-config.json"),
    networkIsolation: {
      serviceCaBundlePath: "../approved-service-ca.pem",
      serviceCaBundleSha256: digest(serviceCaBytes),
    },
    app: {},
    notary: {
      binary, config: operator, binarySha256: digest(executable), anchorSha256: digest("approved DER"),
    },
  }), { mode: 0o600 });
  for (const mode of [[], ["--check"]]) {
    const result = execute(config, ...mode);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Missing or invalid Notary Web PKI anchor DER/);
  }
  await writeFile(anchor, "different DER");
  assert.match(execute(config).stderr, /anchor DER differs from the approved SHA-256/);
  await writeFile(anchor, "approved DER");
  assert.match(execute(config).stderr, /initialized Notary ledger/);
  assert.equal(await readFile(operator, "utf8"), operatorContent);
});

test("the selected host is compared to the exact inventory and approval offline", async () => {
  const [origin, approval] = await Promise.all(["tlsn-origin-inventory.json", "tlsn-target-approval.json"].map(
    (name) => readFile(new URL(`../../configs/${name}`, import.meta.url)),
  ));
  const inputs = { origin_inventory_raw: origin, target_approval_raw: approval };
  assert.doesNotThrow(() => assertApprovedTestplayTarget(JSON.parse(approval).targets[0], inputs));
  assert.throws(() => assertApprovedTestplayTarget("unexpected.invalid", inputs), /outside signed Target Approval/);
  assert.throws(() => assertApprovedTestplayTarget(JSON.parse(approval).targets[0], {
    ...inputs, origin_inventory_raw: Buffer.concat([origin, Buffer.from("\n")]),
  }), /does not match/);
});

test("long-profile testplay session paths fit private egress sockets without resolving the target", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "fusou-session-socket-path-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const profileLength = 68;
  assert.ok(Buffer.byteLength(root) < profileLength);
  const profile = join(root, "p".repeat(profileLength - Buffer.byteLength(root) - 1));
  assert.equal(Buffer.byteLength(profile), profileLength);
  await mkdir(profile, { mode: 0o700 });
  const sessionDirectory = await createTestplaySessionDirectory(profile);
  assert.ok(Buffer.byteLength(sessionDirectory) <= 85);
  assert.equal((await stat(sessionDirectory)).mode & 0o777, 0o700);

  let resolverCalls = 0;
  let broker;
  t.after(async () => broker?.close());
  broker = await createHostGameEgressBroker({
    target: "approved.example.test",
    socketDirectory: sessionDirectory,
    token: "a".repeat(64),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    async resolver() {
      resolverCalls += 1;
      throw new Error("Target resolution is not permitted in this test");
    },
  });
  await broker.close();
  broker = undefined;

  assert.equal(resolverCalls, 0);
  await assert.rejects(lstat(join(sessionDirectory, "game-control.sock")));
  await assert.rejects(lstat(join(sessionDirectory, "game-tunnel.sock")));
});

test("launchTestplay carries one session token through broker, handoff, READY, START, and END", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "fusou-launch-orchestration-"));
  const cleanupRoot = () => rm(root, { recursive: true, force: true });
  t.after(cleanupRoot);
  let origin;
  let appProxy;
  let broker;
  let browserHttpsBroker;
  let gameRelay;
  let appProxyBridge;
  let browserRelay;
  let controlServer;
  t.after(async () => {
    await broker?.close();
    await browserHttpsBroker?.close();
    await browserRelay?.close();
    await appProxyBridge?.close();
    await gameRelay?.close();
    await closeServer(controlServer);
    await closeServer(appProxy);
    await closeServer(origin);
  });
  const target = "tlsn-dummy.testplay.example.test";
  const inventory = {
    schema_version: 1,
    source: "packages/configs/configs.toml:[app.connect_kc_server.server_list]",
    targets: Array.from({ length: 20 }, (_, index) => ({
      server_index: index + 1,
      server_identity: index === 0 ? target : `fixture-${String(index + 1).padStart(2, "0")}.example.test`,
      port: 443,
    })),
  };
  const inventoryRaw = Buffer.from(JSON.stringify(inventory));
  const approval = {
    schema_version: 1,
    authority_model: "FUSOU_DEPLOYMENT_OPERATOR",
    environment: "production",
    status: "APPROVED",
    inventory_sha256: createHash("sha256").update(inventoryRaw).digest("base64url"),
    targets: [target],
    approved_at: "2026-01-01T00:00:00.000Z",
  };
  const independentInputs = {
    origin_inventory_raw: inventoryRaw,
    target_approval_raw: Buffer.from(JSON.stringify(approval, null, 2)),
  };

  const keyPath = join(root, "origin-key.pem");
  const certPath = join(root, "origin-cert.pem");
  const certificateResult = spawnSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes",
    "-keyout", keyPath, "-out", certPath, "-days", "1",
    "-subj", `/CN=${target}`,
    "-addext", `subjectAltName=DNS:${target}`,
  ], { encoding: "utf8", timeout: 10_000 });
  assert.equal(certificateResult.status, 0, "OpenSSL must create the disposable HTTPS origin identity");
  const [key, certificate] = await Promise.all([readFile(keyPath), readFile(certPath)]);
  assert.equal((await stat(keyPath)).mode & 0o077, 0);

  let originRequests = 0;
  let originRequest;
  origin = tls.createServer({ key, cert: certificate }, (socket) => {
    let request = "";
    socket.on("data", (chunk) => {
      request += chunk.toString("utf8");
      if (!request.includes("\r\n\r\n") || originRequest) return;
      originRequest = request;
      originRequests += 1;
      socket.end("HTTP/1.1 200 OK\r\nContent-Length: 8\r\nConnection: close\r\n\r\ndummy-ok");
    });
  });
  const originPort = await listen(origin, { host: "127.0.0.1", port: 0 });
  let resolverCalls = 0;
  let brokerToken;
  let sessionDirectory;
  let controllerPath;
  let childExit;
  let handoffTokenMatchesBroker = false;
  let allControlTokensMatch = true;
  let fakePhase = "APP_STARTING";
  let fakeRuntimeFailure;
  let fakeRuntimeStarted = false;
  let endAckAfterPacRestored = false;
  const proxyPort = await freePort();
  const browserPort = await freePort();
  const expectedConnect = `CONNECT ${target}:${originPort} HTTP/1.1`;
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

  const pacStateFile = join(root, "linux-pac-settings.state");
  await writeFile(pacStateFile, [
    "version=1", "backend=gnome", "phase=active",
    "applied_mode=J2F1dG8=", "applied_url=J2h0dHA6Ly9sb2NhbGhvc3Q6NDcwMDAvcHJveHkucGFjJw==", "",
  ].join("\n"), { mode: 0o600 });
  const trustedSigner = { key_id: "test-signer", public_key_spki: "synthetic-key" };
  const policy = { manifest_url: "https://tlsn-config.example.test/manifest" };
  const input = {
    runtimeConfig: "synthetic-runtime-config",
    profile: root,
    target,
    trust: { trusted_signer: trustedSigner, policy },
    appEnv: { HOME: root, XDG_STATE_HOME: root },
    pacStateFile,
    launchConfigSha256: "a".repeat(64),
    appConfigSha256: "b".repeat(64),
    runProfile: {
      runId: "test-run-id",
      profileManifestSha256: "c".repeat(64),
    },
    network: {
      hostBrokerScript: join(root, "host-broker.mjs"),
      hostSocketDirectory: root,
      networkPolicySha256: "d".repeat(64),
    },
    registrationRaw: Buffer.from("{}"),
    approvedRegistrationSha256: "test-only",
    notaryPublicConfigRaw: Buffer.from("{}"),
    sessionRegistryRaw: Buffer.from("{}"),
  };
  const expiry = new Date(Date.now() + 120_000).toISOString();
  const publication = {
    state: "INSTALLED_AND_FRESHNESS_VERIFIED",
    epoch: "dummy",
    workerReferenceUntil: expiry,
    manifestExpiresAt: expiry,
  };
  const commands = ["STATUS", "READY", "STATUS", "READY", "START", "END"];
  let readyAttempts = 0;
  const output = [];
  const originalLog = console.log;
  console.log = (...values) => output.push(values.join(" "));

  const fakeRuntime = (handoffPath) => {
    fakeRuntimeStarted = true;
    const done = deferred();
    const child = { pid: 98765, exitCode: null, signalCode: null };
    childExit = child;
    void (async () => {
      const handoff = JSON.parse(await readFile(handoffPath, "utf8"));
      sessionDirectory = handoff.sessionDirectory;
      handoffTokenMatchesBroker = brokerToken === handoff.token;
      controllerPath = join(sessionDirectory, "controller.sock");
      const sockets = new Set();
      controlServer = createServer((socket) => {
        sockets.add(socket);
        socket.once("close", () => sockets.delete(socket));
        let pending = "";
        socket.on("data", (chunk) => {
          pending += chunk.toString("utf8");
          const newline = pending.indexOf("\n");
          if (newline < 0) return;
          const request = JSON.parse(pending.slice(0, newline));
          void (async () => {
            try {
              allControlTokensMatch &&= request.token === handoff.token;
              assert.equal(allControlTokensMatch, true);
              let result;
              if (request.action === "APP") {
                assert.equal(fakePhase, "APP_STARTING");
                assert.equal(resolverCalls, 0);
                assert.equal(originRequests, 0);
                result = { state: "APP_PROXY_START_REQUESTED" };
              } else if (request.action === "STATUS") {
                assert.equal(fakePhase, "APP_STARTING");
                assert.equal(resolverCalls, 0);
                assert.equal(originRequests, 0);
                result = { state: "APP_READINESS_READBACK", report: { overall: { status: "ready" } } };
              } else if (request.action === "READY") {
                assert.equal(fakePhase, "APP_STARTING");
                assert.equal(resolverCalls, 0);
                assert.equal(originRequests, 0);
                readyAttempts += 1;
                if (readyAttempts === 1) {
                  result = { state: "READY_NOT_CONFIRMED", code: "pac_state_not_confirmed" };
                } else {
                  fakePhase = "READY";
                  result = { state: "READY_CONFIRMED" };
                }
              } else if (request.action === "START") {
                assert.equal(fakePhase, "READY");
                await sendHostGameEgressCommand(handoff.gameControlPath, handoff.token, "START");
                await sendHostBrowserHttpsEgressCommand(
                  handoff.browserHttpsControlPath, handoff.browserHttpsToken, "START",
                );
                gameRelay = await createGameLoopbackRelay({
                  gameSocket: handoff.gameTunnelPath,
                  port: originPort,
                });
                appProxyBridge = await createAppProxyBridge({
                  socketPath: join(sessionDirectory, "app-proxy.sock"),
                  proxyPort,
                  target,
                  targetPort: originPort,
                });
                browserRelay = await createBrowserProxyRelay({
                  appProxySocket: appProxyBridge.socketPath,
                  browserHttpsTunnelSocket: handoff.browserHttpsTunnelPath,
                  target,
                  targetPort: originPort,
                  port: browserPort,
                });
                assert.equal(resolverCalls, 1);
                assert.equal(originRequests, 0);
                fakePhase = "ACTIVE";
                assert.equal(Object.hasOwn(request, "binary"), false);
                assert.equal(Object.hasOwn(request, "url"), false);
                const response = await connectThroughProxy(
                  browserPort, `${target}:${originPort}`, target, certificate,
                );
                assert.match(response, /HTTP\/1\.1 200 OK/u);
                assert.match(response, /dummy-ok/u);
                assert.equal(originRequests, 1);
                result = { state: "BROWSER_ISOLATED" };
              } else if (request.action === "END") {
                assert.equal(fakePhase, "ACTIVE");
                fakePhase = "ENDED";
                await sendHostGameEgressCommand(handoff.gameControlPath, handoff.token, "DISABLE");
                await sendHostBrowserHttpsEgressCommand(
                  handoff.browserHttpsControlPath, handoff.browserHttpsToken, "DISABLE",
                );
                await browserRelay.close();
                browserRelay = undefined;
                await appProxyBridge.close();
                appProxyBridge = undefined;
                await gameRelay.close();
                gameRelay = undefined;
                await rm(pacStateFile, { force: true });
                await assertPacStateAbsent(pacStateFile);
                endAckAfterPacRestored = true;
                socket.end(`${JSON.stringify({ ok: true, state: "ENDED" })}\n`);
                await new Promise((resolve, reject) => controlServer.close((error) =>
                  error ? reject(error) : resolve()));
                await rm(controllerPath, { force: true });
                child.exitCode = 0;
                done.resolve({ code: 0 });
                return;
              } else {
                throw new Error("Unexpected isolated control action");
              }
              socket.end(`${JSON.stringify({ ok: true, ...result })}\n`);
            } catch (error) {
              fakeRuntimeFailure = error;
              socket.end('{"ok":false,"error":"test runtime rejected control"}\n');
              child.exitCode = 1;
              done.resolve({ code: 1 });
            }
          })();
        });
      });
      await new Promise((resolve, reject) => {
        controlServer.once("error", reject);
        controlServer.listen(controllerPath, resolve);
      });
      await chmod(controllerPath, 0o600);
    })().catch((error) => {
      fakeRuntimeFailure = error;
      child.exitCode = 1;
      done.resolve({ code: 1 });
    });
    return { child, done: done.promise };
  };

  const environment = { DISPLAY: ":test", LANG: "C.UTF-8", PATH: "/usr/bin:/bin" };
  const runStages = [];
  const testDependencies = {
    environment,
    requireInteractiveTerminal() {},
    command() {},
    async loadLaunchInputs() { return input; },
    async setRunStage(_configPath, runId, stage) {
      assert.equal(runId, input.runProfile.runId);
      runStages.push(stage);
    },
    async assertPacStateAbsent(path) {
      if (!fakeRuntimeStarted) await rm(path, { force: true });
      await assertPacStateAbsent(path);
    },
    async refreshRuntimeConfig(_runtimeConfig, operation, options) {
      if (operation === "--status") {
        return {
          state: "INSTALLED_READBACK_VERIFIED",
          epoch: "14",
          workerReferenceUntil: new Date(Date.now() + 600_000).toISOString(),
        };
      }
      assert.equal(operation, "--apply");
      const { verifyCandidate } = options;
      await verifyCandidate({
        envelopeRaw: Buffer.from("synthetic signed envelope"),
        trustedSigner,
        policy,
        independentInputs,
      });
      return publication;
    },
    checkNotaryOperationalPreflight(evidence) {
      assert.equal(evidence.independentInputs.target_approval_raw.length > 0, true);
      assert.equal(Number.isFinite(evidence.policy.now_ms), true);
      return { status: "TEST_BOUNDARY", gameplay_authorized: false };
    },
    async createHostGameEgressBroker(options) {
      brokerToken = options.token;
      broker = await createHostGameEgressBroker({
        ...options,
        remotePort: originPort,
        allowLoopbackForTest: true,
        resolver: async (hostname, options_) => {
          resolverCalls += 1;
          assert.equal(hostname, target);
          assert.deepEqual(options_, { all: true, verbatim: true });
          return [{ address: "127.0.0.1", family: 4 }];
        },
      });
      return broker;
    },
    async createHostBrowserHttpsEgressBroker(options) {
      browserHttpsBroker = await createHostBrowserHttpsEgressBroker({
        ...options,
        resolver: async () => [{ address: "203.0.113.8", family: 4 }],
      });
      return browserHttpsBroker;
    },
    startProcess(binary, args) {
      if (args[0] === input.network.hostBrokerScript) {
        return { child: { pid: 98764, exitCode: null, signalCode: null }, done: new Promise(() => {}) };
      }
      assert.equal(binary, "unshare");
      return fakeRuntime(args.at(-1));
    },
    async waitForHostBroker() {},
    async readOperatorCommand(prompt) {
      if (prompt.includes("Type STATUS")) {
        assert.equal(resolverCalls, 0);
        assert.equal(originRequests, 0);
      } else if (prompt.includes("Type START")) {
        assert.equal(resolverCalls, 0);
        assert.equal(originRequests, 0);
      } else {
        assert.match(prompt, /^Type END/u);
        assert.equal(resolverCalls, 1);
        assert.equal(originRequests, 1);
      }
      const next = commands.shift();
      assert.equal(typeof next, "string", "operator command sequence was exhausted");
      return next;
    },
    stopProcess() {},
  };

  try {
    const result = await launchTestplay(join(root, "launch.json"), false, testDependencies);
    assert.equal(result, 0);
    assert.equal(fakeRuntimeFailure, undefined);
    assert.equal(fakePhase, "ENDED");
    assert.equal(endAckAfterPacRestored, true);
    assert.equal(handoffTokenMatchesBroker, true);
    assert.equal(allControlTokensMatch, true);
    assert.ok(output.some((line) => line.includes('"state":"APP_READINESS_READBACK"')));
    assert.ok(output.some((line) => line.includes('"state":"APP_PROXY_START_REQUESTED"')));
    assert.ok(output.some((line) => line.includes('"state":"READY_NOT_CONFIRMED"')));
    assert.equal(readyAttempts, 2);
    assert.deepEqual(runStages, ["running", "ended"]);
  } finally {
    console.log = originalLog;
    await broker?.close();
    await browserHttpsBroker?.close();
    await closeServer(controlServer);
    await closeServer(appProxy);
    await closeServer(origin);
    await cleanupRoot();
  }

  assert.equal(resolverCalls, 1);
  assert.equal(originRequests, 1);
  assert.match(originRequest, /^GET \/probe HTTP\/1\.1\r\n/u);
  const headers = Object.fromEntries(originRequest.split("\r\n").slice(1)
    .filter(Boolean).map((header) => {
      const separator = header.indexOf(":");
      return [header.slice(0, separator).toLowerCase(), header.slice(separator + 1).trim()];
    }));
  assert.deepEqual(headers, { host: `${target}:${originPort}`, connection: "close" });
  assert.equal(originRequest.includes("Cookie:"), false);
  assert.equal(originRequest.includes("X-TLSN"), false);
  assert.equal(brokerToken.length, 64);
  assert.equal(output.some((line) => line.includes(brokerToken)), false);
  assert.ok(childExit && childExit.exitCode === 0);
  await assert.rejects(connect("127.0.0.1", browserPort));
  await assert.rejects(connect("127.0.0.6", originPort));
  assert.equal(fakePhase, "ENDED");
  assert.equal(commands.length, 0);
  assert.ok(sessionDirectory);
  await assert.rejects(lstat(join(sessionDirectory, "game-control.sock")));
  await assert.rejects(lstat(join(sessionDirectory, "game-tunnel.sock")));
  await assert.rejects(lstat(join(sessionDirectory, "controller.sock")));
  await assert.rejects(lstat(pacStateFile));
});

test("END preserves independent failure stage and reason in both diagnostic files without stderr secrets", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "fusou-diagnostics-evidence-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, ".tlsn-testplay");
  await mkdir(directory, { mode: 0o700 });
  const runId = "00000000-0000-4000-8000-000000000613";
  const detail = "Candidate possession proof signature is not canonical Ed25519 data";
  const stages = ["candidate_read", "authenticated_user_save", "device_identity_read", "device_identity_validate"];
  await assert.rejects(launchTestplayOneCommand(join(directory, "launch.json"), {
    async prepareIsolation() { return { runId }; },
    assertHostPrerequisites() {},
    async checkSigningDelegations() {},
    async runAuthAction(config, action) {
      if (action === "--collect-independent-evidence") {
        return runTestplayAuthDeviceAction(config, action, {
          environment: {},
          spawnSyncImpl: () => ({
            status: 1,
            stderr: [...stages.map(stage => "testplay-evidence-stage: " + stage),
              "testplay-evidence-stage: secret-value", "untrusted secret-value",
              "tlsn-testplay-auth-device: " + detail].join("\n"),
          }),
        });
      }
    },
    async launch() { return 0; },
    async readRunProfile() { return { stage: "ended", runId, profileDirectory: root }; },
    async persistEvidence() { return { candidateCount: 1 }; },
    async cleanupIsolation() { assert.fail("profile must be retained"); },
  }), /canonical Ed25519/u);
  const logs = join(directory, "diagnostics", runId);
  const summary = JSON.parse(await readFile(join(logs, "summary.json"), "utf8"));
  const events = await readFile(join(logs, "capture-events.jsonl"), "utf8");
  const failure = events.trim().split("\n").map(line => JSON.parse(line))
    .find(row => row.event === "independent_evidence_failed");
  for (const entry of [failure, summary.independentEvidenceFailure]) {
    assert.equal(entry.diagnostic, detail);
    assert.equal(entry.stage, "device_identity_validate");
    assert.deepEqual(entry.stages, stages);
    assert.equal(entry.exitCode, 1);
  }
  assert.equal(summary.authCleanup, "confirmed");
  assert.doesNotMatch(events + JSON.stringify(summary), /secret-value/u);
});
