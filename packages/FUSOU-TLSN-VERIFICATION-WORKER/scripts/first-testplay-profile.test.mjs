import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import {
  chmod, lstat, mkdir, mkdtemp, readFile, rm, writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { parse } from "smol-toml";

import {
  buildTestplayNetworkFiles,
  createTestplayRunProfile,
  findTestplayRunProfile,
  readTestplayRunProfile,
  removeTestplayRunProfile,
  setTestplayRunStage,
} from "./first-testplay-profile.mjs";
import {
  assertStaticEgressConfiguration,
  isTestplayAppConfigSafe,
  prepareTestplayIsolation,
  verifyDedicatedServiceTls,
} from "./first-testplay-launch.mjs";
import { persistTestplayEvidence, verifyPersistedTestplayEvidence } from "./first-testplay-evidence.mjs";

async function createLaunchFixture(t, {
  omitCa = false,
  wrongCaDigest = false,
  targetHostname,
} = {}) {
  const root = await mkdtemp(join(tmpdir(), "fusou-testplay-profile-test-"));
  const launchDirectory = join(root, ".tlsn-testplay");
  await mkdir(launchDirectory, { mode: 0o700 });
  const launchPath = join(launchDirectory, "launch.json");
  const certificatePath = join(root, "approved-service-ca.pem");
  let caBundlePath;
  let caBundleSha256;
  if (!omitCa) {
    const keyPath = join(root, "fixture-ca-key.pem");
    const generated = spawnSync("openssl", [
      "req", "-x509", "-newkey", "rsa:2048", "-nodes",
      "-keyout", keyPath, "-out", certificatePath, "-days", "1",
      "-subj", "/CN=FUSOU Testplay Unit Fixture CA",
    ], { encoding: "utf8", timeout: 15_000 });
    assert.equal(generated.status, 0, "test CA generation must succeed");
    await chmod(certificatePath, 0o600);
    const bytes = await readFile(certificatePath);
    caBundlePath = "../approved-service-ca.pem";
    caBundleSha256 = createHash("sha256").update(bytes).digest("hex");
    if (wrongCaDigest) caBundleSha256 = "0".repeat(64);
  }
  const launchConfig = {
    schemaVersion: 1,
    runtimeConfig: "/unused/runtime-config.json",
    networkIsolation: {
      ...(omitCa ? {} : {
        serviceCaBundlePath: caBundlePath,
        serviceCaBundleSha256: caBundleSha256,
      }),
    },
    app: {
      profileDirectory: "/tmp/removed-profile-from-previous-run",
      targetHostname,
    },
  };
  await writeFile(launchPath, `${JSON.stringify(launchConfig, null, 2)}\n`, { mode: 0o600 });
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, launchPath, certificatePath };
}

test("recreates two short-lived profiles after the old profile path is gone", async (t) => {
  const { launchPath } = await createLaunchFixture(t);
  const first = await createTestplayRunProfile(launchPath);
  assert.notEqual(first.profileDirectory, "/tmp/removed-profile-from-previous-run");
  assert.ok(first.profileDirectory.startsWith("/tmp/fusou-tp-"));
  const firstConfig = parse(await readFile(join(first.appData, "user", "configs.toml"), "utf8"));
  assert.equal(isTestplayAppConfigSafe(firstConfig), true);
  assert.equal(firstConfig.app.browser.url, "about:blank");
  assert.equal(firstConfig.proxy.capture_enabled, false);
  assert.equal(firstConfig.proxy.tlsn.candidate_capture_enabled, true);
  assert.equal(firstConfig.app.database.allow_data_to_cloud, false);
  assert.ok((await lstat(join(first.profileDirectory, "home/Documents"))).isDirectory());
  assert.equal(
    await readFile(join(first.profileDirectory, "xdg-config/user-dirs.dirs"), "utf8"),
    'XDG_DOCUMENTS_DIR="$HOME/Documents"\n',
  );

  const firstRun = await readTestplayRunProfile(launchPath, { requireNetworkVerified: false });
  assert.equal(firstRun.runId, first.runId);
  const policy = buildTestplayNetworkFiles();
  assertStaticEgressConfiguration(
    policy["netns/etc/hosts"],
    policy["netns/etc/nsswitch.conf"],
    policy["netns/etc/resolv.conf"],
    firstConfig.app.connect_kc_server.kc_server_name,
  );
  assert.match(policy["netns/check-egress.sh"], /fusou-testplay-deny\.invalid/u);
  assert.match(policy["netns/check-egress.sh"], /deny-target\.py/u);
  assert.doesNotMatch(policy["netns/testplay.nft"], /127\.0\.0\.7/u);
  assert.doesNotMatch(policy["netns/etc/hosts"], /\.kancolle-server\.com/u);

  await setTestplayRunStage(launchPath, first.runId, "network_verified");
  await removeTestplayRunProfile(launchPath, first.runId);
  assert.equal(await findTestplayRunProfile(launchPath), null);
  await assert.rejects(lstat(first.profileDirectory), { code: "ENOENT" });

  const second = await createTestplayRunProfile(launchPath);
  assert.notEqual(second.runId, first.runId);
  assert.notEqual(second.profileDirectory, first.profileDirectory);
  await removeTestplayRunProfile(launchPath, second.runId);
});

test("uses the explicit approved hostname for Auto Listen and the sealed profile", async (t) => {
  const targetHostname = "w16s.kancolle-server.com";
  const { launchPath } = await createLaunchFixture(t, { targetHostname });
  const run = await createTestplayRunProfile(launchPath);
  try {
    const config = parse(await readFile(join(run.appData, "user", "configs.toml"), "utf8"));
    assert.equal(config.app.connect_kc_server.kc_server_name, targetHostname);
    assert.equal(run.manifest.targetSha256, createHash("sha256").update(targetHostname).digest("hex"));
    assert.doesNotMatch(await readFile(join(run.profileDirectory, "netns/etc/hosts"), "utf8"),
      /w16s\.kancolle-server\.com/u);
  } finally {
    await removeTestplayRunProfile(launchPath, run.runId);
  }
});

test("rejects an invalid explicit hostname instead of choosing another server", async (t) => {
  for (const targetHostname of ["w00g.kancolle-server.com", "w16s.kancolle-server.com:443", "", null]) {
    const { launchPath } = await createLaunchFixture(t, { targetHostname });
    await assert.rejects(
      createTestplayRunProfile(launchPath),
      /app\.targetHostname must match a canonical APP server approved for HTTPS on port 443/u,
    );
    assert.equal(await findTestplayRunProfile(launchPath), null);
  }
});

test("isolated controller reopens the host profile with its profile-local TMPDIR", async (t) => {
  const { launchPath } = await createLaunchFixture(t);
  const run = await createTestplayRunProfile(launchPath);
  try {
    await setTestplayRunStage(launchPath, run.runId, "network_verified");

    const child = spawnSync(process.execPath, [
      "--input-type=module", "-e",
      "const { readTestplayRunProfile } = await import(process.argv[1]);" +
        "console.log((await readTestplayRunProfile(process.argv[2])).runId);",
      new URL("./first-testplay-profile.mjs", import.meta.url).href,
      launchPath,
    ], {
      encoding: "utf8",
      env: { ...process.env, TMPDIR: join(run.profileDirectory, "tmp") },
      timeout: 15_000,
    });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stdout.trim(), run.runId);
  } finally {
    await removeTestplayRunProfile(launchPath, run.runId);
  }
});

test("profile removal refuses an unpreserved candidate and verifies bytes after removal", async (t) => {
  const { launchPath } = await createLaunchFixture(t);
  const run = await createTestplayRunProfile(launchPath);
  t.after(async () => {
    await rm(run.profileDirectory, { recursive: true, force: true });
    await rm(join(dirname(launchPath), ".runtime"), { recursive: true, force: true });
  });
  await setTestplayRunStage(launchPath, run.runId, "ended");
  const artifactRoot = join(run.profileDirectory, "tlsn-artifacts");
  await mkdir(artifactRoot, { recursive: true, mode: 0o700 });
  const candidateDirectory = join(artifactRoot, "capture-retained");
  await mkdir(candidateDirectory, { mode: 0o700 });
  const presentation = Buffer.from("synthetic Presentation bytes");
  await writeFile(join(candidateDirectory, "presentation.bin"), presentation, { mode: 0o600 });

  await assert.rejects(removeTestplayRunProfile(launchPath, run.runId), { code: "ENOENT" });
  assert.ok(await lstat(run.profileDirectory));

  const saved = await persistTestplayEvidence({
    launchConfigPath: launchPath,
    profileDirectory: run.profileDirectory,
    runId: run.runId,
  });
  assert.equal(saved.candidateCount, 1);
  await removeTestplayRunProfile(launchPath, run.runId);
  await assert.rejects(lstat(run.profileDirectory), { code: "ENOENT" });
  const readback = await verifyPersistedTestplayEvidence({
    launchConfigPath: launchPath,
    runId: run.runId,
  });
  assert.equal(readback.state, "TESTPLAY_EVIDENCE_READBACK_VERIFIED");
  assert.equal(
    (await readFile(join(
      dirname(launchPath), "evidence", run.runId, "capture-retained", "presentation.bin",
    ))).toString(),
    presentation.toString(),
  );
});

test("the APP may reformat its TOML without changing the sealed settings", async (t) => {
  const { launchPath } = await createLaunchFixture(t);
  const run = await createTestplayRunProfile(launchPath);
  const appConfigPath = join(run.appData, "user/configs.toml");
  const original = await readFile(appConfigPath, "utf8");
  try {
    await setTestplayRunStage(launchPath, run.runId, "network_verified");
    await writeFile(appConfigPath, "# rewritten by the APP\n" + original);
    assert.equal((await readTestplayRunProfile(launchPath)).runId, run.runId);
    await writeFile(appConfigPath, original.replace("capture_enabled = false", "capture_enabled = true"));
    await assert.rejects(readTestplayRunProfile(launchPath), /isolation input changed/u);
  } finally {
    await writeFile(appConfigPath, original);
    await removeTestplayRunProfile(launchPath, run.runId);
  }
});

test("dedicated-service TLS preflight uses only the four fixed hostnames and exact CA bytes", async (t) => {
  const { certificatePath } = await createLaunchFixture(t);
  const caBytes = await readFile(certificatePath);
  const caBundleSha256 = createHash("sha256").update(caBytes).digest("hex");
  const calls = [];
  const services = await verifyDedicatedServiceTls({
    caBundlePath: certificatePath,
    caBundleSha256,
    tlsConnect(options) {
      calls.push(options);
      const socket = new EventEmitter();
      socket.authorized = true;
      socket.setTimeout = () => {};
      socket.destroy = () => {};
      socket.getPeerCertificate = () => ({ raw: Buffer.from(options.servername) });
      queueMicrotask(() => socket.emit("secureConnect"));
      return socket;
    },
  });
  assert.deepEqual(calls.map(({ host, servername }) => [host, servername]), [
    ["tlsn-verify.fusou.dev", "tlsn-verify.fusou.dev"],
    ["tlsn-config.fusou.dev", "tlsn-config.fusou.dev"],
    ["yakmlupdjpgsbxfopjja.supabase.co", "yakmlupdjpgsbxfopjja.supabase.co"],
    ["tlsn-web.fusou.dev", "tlsn-web.fusou.dev"],
  ]);
  assert.ok(calls.every((options) =>
    options.port === 443 && options.rejectUnauthorized === true &&
    options.minVersion === "TLSv1.2" && Buffer.from(options.ca).equals(caBytes)));
  assert.equal(services.length, 4);
  assert.ok(services.every(({ certificateSha256 }) => /^[a-f0-9]{64}$/u.test(certificateSha256)));

  await assert.rejects(
    verifyDedicatedServiceTls({
      caBundlePath: certificatePath,
      caBundleSha256: "0".repeat(64),
      tlsConnect() { throw new Error("TLS must not be attempted for a mismatched CA"); },
    }),
    /differs from its SHA-256/u,
  );
});

test("service TLS must finish before an isolation profile is marked verified", async (t) => {
  const { launchPath, certificatePath } = await createLaunchFixture(t);
  const caBundleSha256 = createHash("sha256")
    .update(await readFile(certificatePath))
    .digest("hex");
  const steps = [];
  const result = await prepareTestplayIsolation(launchPath, {
    command() {},
    async loadInputs(configPath) {
      return {
        runProfile: await readTestplayRunProfile(configPath, { requireNetworkVerified: false }),
        network: {
          networkPolicySha256: "a".repeat(64),
          serviceCaBundlePath: certificatePath,
          serviceCaBundleSha256: caBundleSha256,
        },
      };
    },
    async runPreflight() { steps.push("isolated-network"); },
    async verifyDedicatedServices(network) {
      assert.equal(network.serviceCaBundlePath, certificatePath);
      steps.push("dedicated-services");
      return [
        "tlsn-verify.fusou.dev",
        "tlsn-config.fusou.dev",
        "yakmlupdjpgsbxfopjja.supabase.co",
        "tlsn-web.fusou.dev",
      ].map((host) => ({ host, certificateSha256: "b".repeat(64) }));
    },
  });
  assert.deepEqual(steps, ["isolated-network", "dedicated-services"]);
  assert.equal(result.stage, "network_verified");
  assert.equal(result.verifiedServices.length, 4);
  const run = await findTestplayRunProfile(launchPath);
  await removeTestplayRunProfile(launchPath, run.runId);
});

test("missing and mismatched approved service CA fail before network preflight or auth work", async (t) => {
  for (const options of [{ omitCa: true }, { wrongCaDigest: true }]) {
    await t.test(JSON.stringify(options), async (subtest) => {
      const { root, launchPath } = await createLaunchFixture(subtest, options);
      let preflightCalls = 0;
      let authOrRefreshCalls = 0;
      await assert.rejects(
        prepareTestplayIsolation(launchPath, {
          runPreflight: async () => { preflightCalls += 1; },
          command: () => { preflightCalls += 1; },
          loadInputs: async () => {
            authOrRefreshCalls += 1;
            throw new Error("Auth or Runtime Config must not be reached");
          },
        }),
        options.omitCa
          ? /Missing approved dedicated-service CA bundle path/u
          : /differs from its SHA-256/u,
      );
      assert.equal(preflightCalls, 0);
      assert.equal(authOrRefreshCalls, 0);
      assert.equal(await findTestplayRunProfile(launchPath), null);
      await assert.rejects(lstat(join(root, ".tlsn-testplay", ".runtime")), { code: "ENOENT" });
    });
  }
});

test("failed isolated egress preflight removes only the newly-created profile", async (t) => {
  const { launchPath } = await createLaunchFixture(t);
  let runProfile;
  let attemptedNetworkPreflight = false;
  await assert.rejects(
    prepareTestplayIsolation(launchPath, {
      async createRunProfile(configPath) {
        runProfile = await createTestplayRunProfile(configPath);
        return runProfile;
      },
      async findRunProfile() { return null; },
      async loadInputs(_configPath, options) {
        assert.deepEqual(options, {
          requireAuth: false,
          requireNetworkVerified: false,
        });
        return {
          runProfile,
          network: { networkPolicySha256: "a".repeat(64) },
        };
      },
      command() {},
      async runPreflight() {
        attemptedNetworkPreflight = true;
        throw new Error("dummy egress probe failed");
      },
    }),
    /dummy egress probe failed/u,
  );
  assert.equal(attemptedNetworkPreflight, true);
  assert.equal(await findTestplayRunProfile(launchPath), null);
  await assert.rejects(lstat(runProfile.profileDirectory), { code: "ENOENT" });
});

test("network preflight stage is required before the Auth profile resolver can proceed", async (t) => {
  const { launchPath } = await createLaunchFixture(t);
  const run = await createTestplayRunProfile(launchPath);
  await assert.rejects(
    readTestplayRunProfile(launchPath),
    /has not passed the isolated network preflight/u,
  );
  await setTestplayRunStage(launchPath, run.runId, "network_verified");
  assert.equal((await readTestplayRunProfile(launchPath)).runId, run.runId);
  await removeTestplayRunProfile(launchPath, run.runId);
});
