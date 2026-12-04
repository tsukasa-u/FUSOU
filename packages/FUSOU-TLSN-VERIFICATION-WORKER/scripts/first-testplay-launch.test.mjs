import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { createConnection, createServer } from "node:net";
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import tls from "node:tls";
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
  createGameLoopbackRelay,
  createHostGameEgressBroker,
  sendHostGameEgressCommand,
} from "./first-testplay-game-egress.mjs";

const launcher = fileURLToPath(new URL("./first-testplay-launch.mjs", import.meta.url));
const execute = (...args) => spawnSync(process.execPath, ["--experimental-strip-types", launcher, ...args], {
  encoding: "utf8",
  timeout: 5_000,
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

  let helperEnvironment;
  runTestplayAuthDeviceAction("/canonical/.tlsn-testplay/launch.json", "--ensure", {
    environment: source,
    spawnSyncImpl(_binary, _args, options) {
      helperEnvironment = options.env;
      return {
        status: 0,
        stdout: JSON.stringify({ state: "TESTPLAY_AUTH_DEVICE_READY" }),
      };
    },
  });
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

test("one-command testplay preserves candidates after END/PAC and before profile removal", async () => {
  const configPath = "/canonical/.tlsn-testplay/launch.json";
  const actions = [];
  const result = await launchTestplayOneCommand(configPath, {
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
    "isolation", "host-ready", "--preflight", "--ensure",
    "launch-ended-pac-restored", "read-shutdown-state", "--cleanup",
    "preserve-evidence", "remove-profile",
  ]);
});

test("one-command cleanup still deletes Auth after evidence saving fails and retains the profile", async () => {
  const actions = [];
  await assert.rejects(
    launchTestplayOneCommand("/canonical/.tlsn-testplay/launch.json", {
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
  assert.ok(actions.indexOf("END-PAC-confirmed") < actions.indexOf("--cleanup"));
  assert.ok(actions.indexOf("--cleanup") < actions.indexOf("save-failed"));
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
  });
  assert.equal(result.state, "TESTPLAY_EVIDENCE_READBACK_VERIFIED");
  assert.equal(result.preRemovalReadback.state, "TESTPLAY_EVIDENCE_READBACK_VERIFIED");
  assert.equal(result.readback.state, "TESTPLAY_EVIDENCE_READBACK_VERIFIED");
  assert.deepEqual(actions, [
    "auth-cleanup-receipt", "pac-absent", "save-evidence",
    "readback-before-profile-removal", "remove-profile", "readback-after-profile-removal",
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
      async prepareIsolation() { throw new Error("CA digest mismatch"); },
      async runAuthAction() { authCalls += 1; },
    }),
    /CA digest mismatch/u,
  );
  assert.equal(authCalls, 0);

  const actions = [];
  await assert.rejects(
    launchTestplayOneCommand("/canonical/.tlsn-testplay/launch.json", {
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

test("one-command testplay removes an unused profile when management preflight fails", async () => {
  const actions = [];
  await assert.rejects(
    launchTestplayOneCommand("/canonical/.tlsn-testplay/launch.json", {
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
      capture_enabled: true,
      allow_save_api_requests: false,
      allow_save_api_responses: false,
      allow_save_resources: false,
      allow_save_main_js_local: false,
      pac: { use_custom_pac: false },
    },
  };
  assert.equal(isTestplayAppConfigSafe(config), true);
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

test("the APP trust updater receives private writable copies and no host CA inputs or hooks", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "fusou-app-ca-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const certificates = join(root, "sealed-bundle");
  const localAnchors = join(root, "sealed-anchors");
  await mkdir(certificates);
  await mkdir(localAnchors);
  await writeFile(join(certificates, "ca-certificates.crt"), "approved roots");
  await writeFile(join(localAnchors, "approved.crt"), "approved root");
  const mounts = await createTestplayAppCaMounts({
    trustOverlayCertificates: certificates,
    trustOverlayLocalCertificates: localAnchors,
  }, root);
  assert.deepEqual(mounts.map(([, target]) => target), [
    "/etc/ssl/certs", "/usr/local/share/ca-certificates",
    "/etc/ca-certificates.conf", "/etc/ca-certificates/update.d",
  ]);
  for (const [source] of mounts) assert.ok(source.startsWith(join(root, "app-ca") + "/"));
  const [[bundle], [anchors], [config], [hooks]] = mounts;
  assert.equal(await readFile(join(bundle, "ca-certificates.crt"), "utf8"), "approved roots");
  assert.equal(await readFile(join(anchors, "approved.crt"), "utf8"), "approved root");
  assert.match(await readFile(config, "utf8"), /^#[^\n]+\n$/u);
  assert.deepEqual(await readdir(hooks), []);
  await writeFile(join(bundle, "ca-certificates.crt"), "runtime roots");
  assert.equal(await readFile(join(certificates, "ca-certificates.crt"), "utf8"), "approved roots");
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

test("launchTestplay carries one session token through broker, handoff, READY, START, BROWSER, and END", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "fusou-launch-orchestration-"));
  const cleanupRoot = () => rm(root, { recursive: true, force: true });
  t.after(cleanupRoot);
  let origin;
  let appProxy;
  let broker;
  let gameRelay;
  let appProxyBridge;
  let browserRelay;
  let controlServer;
  t.after(async () => {
    await broker?.close();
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
  const commands = ["READY", "START", "/usr/bin/chromium", "END"];
  let browserPromptCount = 0;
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
              if (request.action === "READY") {
                assert.equal(fakePhase, "APP_STARTING");
                assert.equal(resolverCalls, 0);
                assert.equal(originRequests, 0);
                fakePhase = "READY";
                result = { state: "READY_CONFIRMED" };
              } else if (request.action === "START") {
                assert.equal(fakePhase, "READY");
                await sendHostGameEgressCommand(handoff.gameControlPath, handoff.token, "START");
                gameRelay = await createGameLoopbackRelay({
                  gameSocket: handoff.gameTunnelPath,
                  port: originPort,
                });
                appProxyBridge = await createAppProxyBridge({
                  socketPath: join(sessionDirectory, "app-proxy.sock"),
                  proxyPort,
                });
                browserRelay = await createBrowserProxyRelay({
                  appProxySocket: appProxyBridge.socketPath,
                  port: browserPort,
                });
                assert.equal(resolverCalls, 1);
                assert.equal(originRequests, 0);
                fakePhase = "ACTIVE";
                result = { state: "ACTIVE" };
              } else if (request.action === "BROWSER") {
                assert.equal(fakePhase, "ACTIVE");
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
    startProcess(binary, args) {
      if (args[0] === input.network.hostBrokerScript) {
        return { child: { pid: 98764, exitCode: null, signalCode: null }, done: new Promise(() => {}) };
      }
      assert.equal(binary, "unshare");
      return fakeRuntime(args.at(-1));
    },
    async waitForHostBroker() {},
    async readOperatorCommand(prompt) {
      if (prompt.includes("Type READY")) {
        assert.equal(resolverCalls, 0);
        assert.equal(originRequests, 0);
      } else if (prompt.includes("Type START")) {
        assert.equal(resolverCalls, 0);
        assert.equal(originRequests, 0);
      } else if (prompt.includes("BROWSER")) {
        browserPromptCount += 1;
        assert.equal(resolverCalls, 1);
        assert.equal(originRequests, browserPromptCount === 1 ? 0 : 1);
      }
      const next = commands.shift();
      assert.equal(typeof next, "string", "operator command sequence was exhausted");
      return next === "/usr/bin/chromium" ? "BROWSER /usr/bin/chromium" : next;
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
    assert.deepEqual(runStages, ["running", "ended"]);
  } finally {
    console.log = originalLog;
    await broker?.close();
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
