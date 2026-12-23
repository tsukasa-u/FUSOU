import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createTestplayAuthDeviceManager,
  deviceKeyFromSeed,
  readTestplayManagementAccessToken,
  resolveTestplayProfile,
  runTestplayAuthActionWithPreflight,
  selectTestplayAuthAction,
  verifyTestplayManagementAuthority,
  verifyTestplayManagementAuthorityFromEnvironment,
} from "./tlsn-testplay-auth-device.mjs";
import {
  createTestplayRunProfile,
  removeTestplayRunProfile,
  setTestplayRunStage,
} from "../../FUSOU-TLSN-VERIFICATION-WORKER/scripts/first-testplay-profile.mjs";

const dedicatedSupabaseOrigin = "https://yakmlupdjpgsbxfopjja.supabase.co";
const trialUserId = "00000000-0000-4000-8000-000000000101";
const trialDeviceId = "00000000-0000-4000-8000-000000000102";
const trialPublicId = "00000000-0000-4000-8000-000000000103";
const otherUserId = "00000000-0000-4000-8000-000000000201";
const otherDeviceId = "00000000-0000-4000-8000-000000000202";
const otherPublicId = "00000000-0000-4000-8000-000000000203";
const otherApiMemberId = "9999999999999999";

test("Auth ensure resumes pending identity state and refuses to create a second completed identity", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "tlsn-testplay-auth-action-"));
  await chmod(root, 0o700);
  const profile = {
    pendingPath: path.join(root, "identity.pending.json"),
    statePath: path.join(root, "identity.json"),
  };
  t.after(() => rm(root, { recursive: true, force: true }));

  assert.equal(await selectTestplayAuthAction(profile), "--prepare");
  const runId = "00000000-0000-4000-8000-000000000301";
  const record = {
    schemaVersion: 1,
    projectRef: "yakmlupdjpgsbxfopjja",
    runId,
    apiMemberId: "1000000000000000",
    email: `tlsn-testplay-${runId}@example.invalid`,
  };
  await writeFile(profile.pendingPath, JSON.stringify(record), { mode: 0o600 });
  assert.equal(await selectTestplayAuthAction(profile), "--resume");
  await writeFile(profile.statePath, JSON.stringify(record), { mode: 0o600 });
  assert.equal(await selectTestplayAuthAction(profile), "--resume");
  await rm(profile.pendingPath);
  await assert.rejects(
    selectTestplayAuthAction(profile),
    /must be cleaned up before another run/u,
  );
});

async function createGeneratedProfileFixture(t, { mutateConfig } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "tlsn-testplay-auth-profile-"));
  const launchDir = path.join(root, ".tlsn-testplay");
  await mkdir(launchDir, { mode: 0o700 });
  const certificatePath = path.join(root, "approved-service-ca.pem");
  const keyPath = path.join(root, "fixture-ca-key.pem");
  const generated = spawnSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes",
    "-keyout", keyPath, "-out", certificatePath, "-days", "1",
    "-subj", "/CN=FUSOU Testplay Fixture CA",
  ], { encoding: "utf8", timeout: 15_000 });
  assert.equal(generated.status, 0, "test CA generation must succeed");
  await chmod(certificatePath, 0o600);
  const certificate = await readFile(certificatePath);
  const launchPath = path.join(launchDir, "launch.json");
  await writeFile(launchPath, JSON.stringify({
    schemaVersion: 1,
    runtimeConfig: "/unused/runtime-config.json",
    networkIsolation: {
      serviceCaBundlePath: "../approved-service-ca.pem",
      serviceCaBundleSha256: createHash("sha256").update(certificate).digest("hex"),
    },
    app: { profileDirectory: "/tmp/removed-testplay-profile" },
  }), { mode: 0o600 });
  const run = await createTestplayRunProfile(launchPath);
  await setTestplayRunStage(launchPath, run.runId, "network_verified");
  let originalConfig;
  if (mutateConfig) {
    const configPath = path.join(run.appData, "user", "configs.toml");
    const contents = await readFile(configPath, "utf8");
    originalConfig = contents;
    await writeFile(configPath, mutateConfig(contents), { mode: 0o600 });
  }
  t.after(async () => {
    if (originalConfig) {
      await writeFile(
        path.join(run.appData, "user", "configs.toml"),
        originalConfig,
        { mode: 0o600 },
      );
    }
    await removeTestplayRunProfile(launchPath, run.runId);
    await rm(root, { recursive: true, force: true });
  });
  return { launchPath, run };
}

async function createLifecycleFixture(t, {
  failFirstDeviceReadback = false,
  anonymousSession = false,
  mismatchDeviceOwner = false,
  mismatchDeviceKey = false,
  independentEvidenceCollector,
} = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "tlsn-testplay-auth-lifecycle-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const profile = {
    profile: root,
    launchPath: path.join(root, "launch.json"),
    runId: "00000000-0000-4000-8000-000000000401",
    appData: path.join(root, "xdg-data", "fusou"),
    pendingPath: path.join(root, "identity.pending.json"),
    statePath: path.join(root, "identity.json"),
    sessionPath: path.join(root, "fusou-auth-session.json"),
    devicePath: path.join(root, "fusou-auth-device-key.json"),
    pacStatePath: path.join(root, "linux-pac-settings.state"),
  };
  await mkdir(profile.appData, { recursive: true, mode: 0o700 });
  await chmod(root, 0o700);
  await chmod(profile.appData, 0o700);

  const otherUser = {
    id: otherUserId,
    email: "existing-test@example.invalid",
    is_anonymous: false,
    user_metadata: {},
  };
  const state = {
    users: [otherUser],
    memberMappings: new Map([[otherApiMemberId, otherPublicId]]),
    ownerMappings: [{ user_id: otherUserId, public_id: otherPublicId }],
    devices: [{
      device_id: otherDeviceId,
      canonical_user_id: otherUserId,
      public_id: otherPublicId,
      device_pubkey: `\\x${"ab".repeat(32)}`,
      pubkey_algo: "ed25519",
      revoked_at: null,
    }],
    nonceDeviceIds: [otherDeviceId],
    proofDeviceIds: [otherDeviceId],
    calls: [],
    cleanupSql: [],
    failFirstDeviceReadback,
    anonymousSession,
    mismatchDeviceOwner,
    mismatchDeviceKey,
    trialUser: null,
  };

  const response = (data, status = 200) => new Response(
    data === null ? null : JSON.stringify(data),
    { status, headers: { "content-type": "application/json" } },
  );
  const fetchImpl = async (input, options) => {
    const url = new URL(input);
    state.calls.push({
      origin: url.origin,
      path: `${url.pathname}${url.search}`,
      method: options.method ?? "GET",
      apikey: options.headers.apikey,
      authorization: options.headers.Authorization,
    });
    assert.equal(url.origin, dedicatedSupabaseOrigin);
    assert.equal(options.headers.apikey, "server-only-test-fixture");
    const body = options.body ? JSON.parse(options.body) : null;

    if (url.pathname === "/auth/v1/admin/users" && options.method === "POST") {
      state.trialUser = {
        id: trialUserId,
        email: body.email,
        is_anonymous: false,
        user_metadata: body.user_metadata,
      };
      state.users.push(state.trialUser);
      return response({ user: state.trialUser });
    }
    if (url.pathname === "/auth/v1/admin/users" && options.method !== "POST") {
      return response({ users: state.users });
    }
    if (url.pathname === `/auth/v1/admin/users/${trialUserId}` && options.method === "GET") {
      return response({ user: state.trialUser });
    }
    if (url.pathname === `/auth/v1/admin/users/${trialUserId}` && options.method === "DELETE") {
      state.users = state.users.filter((user) => user.id !== trialUserId);
      state.ownerMappings = state.ownerMappings.filter((row) => row.user_id !== trialUserId);
      state.devices = state.devices.filter((row) => row.canonical_user_id !== trialUserId);
      state.trialUser = null;
      return response(null, 204);
    }
    if (url.pathname === "/auth/v1/token") {
      return response({
        access_token: "fixture-access-token",
        refresh_token: "fixture-refresh-token",
        expires_in: 3600,
        token_type: "bearer",
        user: { ...state.trialUser, is_anonymous: anonymousSession },
      });
    }
    if (url.pathname === "/auth/v1/user") {
      return state.trialUser
        ? response({ ...state.trialUser, is_anonymous: anonymousSession })
        : response({ message: "no session" }, 401);
    }
    if (url.pathname === "/rest/v1/rpc/rpc_get_registered_public_id") {
      const publicId = state.memberMappings.get(body.p_api_member_id);
      return publicId
        ? response(publicId)
        : response({ message: "member is not registered" }, 400);
    }
    if (url.pathname === "/rest/v1/rpc/rpc_register_public_id") {
      state.memberMappings.set(body.p_api_member_id, trialPublicId);
      return response(trialPublicId);
    }
    if (url.pathname === "/rest/v1/rpc/rpc_register_user_device") {
      let row = state.devices.find((device) =>
        device.public_id === body.p_public_id &&
        device.device_pubkey.endsWith(body.p_device_pubkey_hex));
      if (!row) {
        row = {
          device_id: trialDeviceId,
          canonical_user_id: mismatchDeviceOwner ? otherUserId : trialUserId,
          public_id: body.p_public_id,
          device_pubkey: `\\x${mismatchDeviceKey ? "cd".repeat(32) : body.p_device_pubkey_hex}`,
          pubkey_algo: "ed25519",
          revoked_at: null,
        };
        state.devices.push(row);
      }
      return response(row.device_id);
    }
    if (url.pathname === "/rest/v1/user_member_map" && options.method === "GET") {
      const userFilter = url.searchParams.get("user_id");
      const publicFilter = url.searchParams.get("public_id");
      return response(state.ownerMappings.filter((row) =>
        (!userFilter || row.user_id === userFilter.slice("eq.".length)) &&
        (!publicFilter || row.public_id === publicFilter.slice("eq.".length))));
    }
    if (url.pathname === "/rest/v1/user_member_map" && options.method === "POST") {
      state.ownerMappings.push(body);
      return response(null, 201);
    }
    if (url.pathname === "/rest/v1/user_devices" && options.method === "GET") {
      if (state.failFirstDeviceReadback) {
        state.failFirstDeviceReadback = false;
        return response({ message: "fixture readback unavailable" }, 503);
      }
      const deviceFilter = url.searchParams.get("device_id");
      const publicFilter = url.searchParams.get("public_id");
      const userFilter = url.searchParams.get("canonical_user_id");
      return response(state.devices.filter((row) =>
        (!deviceFilter || row.device_id === deviceFilter.slice("eq.".length)) &&
        (!publicFilter || row.public_id === publicFilter.slice("eq.".length)) &&
        (!userFilter || row.canonical_user_id === userFilter.slice("eq.".length))));
    }
    if (url.pathname === "/rest/v1/user_devices" && options.method === "PATCH") {
      const deviceId = url.searchParams.get("device_id")?.slice("eq.".length);
      const row = state.devices.find((device) => device.device_id === deviceId);
      if (row) Object.assign(row, body);
      return response(null, 204);
    }
    if (url.pathname === "/rest/v1/anon_sync_nonce_consumptions" && options.method === "DELETE") {
      const deviceId = url.searchParams.get("device_id")?.slice("eq.".length);
      state.nonceDeviceIds = state.nonceDeviceIds.filter((id) => id !== deviceId);
      return response(null, 204);
    }
    if (url.pathname === "/rest/v1/anon_sync_nonce_consumptions" ||
        url.pathname === "/rest/v1/tlsn_device_proof_consumptions") {
      return response(state.proofDeviceIds
        .filter((id) => id === url.searchParams.get("device_id")?.slice("eq.".length))
        .map((device_id) => ({ device_id })));
    }
    throw new Error(`Unexpected fake Supabase request: ${url.pathname}`);
  };

  const databaseQuery = async (sql) => {
    state.cleanupSql.push(sql);
    const match = /DELETE FROM public\.member_id_mapping\s+WHERE api_member_id = '([0-9]+)' AND public_id = '([^']+)'/u.exec(sql);
    assert.ok(match, "cleanup must delete one exact trial public-ID mapping");
    const [, apiMemberId, publicId] = match;
    assert.equal(state.memberMappings.get(apiMemberId), publicId);
    assert.equal(state.ownerMappings.some((row) => row.public_id === publicId), false);
    assert.equal(state.devices.some((row) => row.public_id === publicId), false);
    state.memberMappings.delete(apiMemberId);
  };
  const manager = createTestplayAuthDeviceManager({
    serviceRoleKey: "server-only-test-fixture",
    fetchImpl,
    databaseQuery,
    profile,
    independentEvidenceCollector,
  });
  return { manager, profile, state };
}

test("management token references are owner-only scoped-token files and missing references fail closed", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "tlsn-testplay-management-token-"));
  await chmod(root, 0o700);
  t.after(() => rm(root, { recursive: true, force: true }));

  await assert.rejects(
    readTestplayManagementAccessToken({ environment: {} }),
    /FUSOU_TESTPLAY_SUPABASE_ACCESS_TOKEN_FILE/u,
  );
  let cliCalls = 0;
  await assert.rejects(
    verifyTestplayManagementAuthorityFromEnvironment({
      environment: {},
      spawnSyncImpl() {
        cliCalls += 1;
      },
    }),
    /FUSOU_TESTPLAY_SUPABASE_ACCESS_TOKEN_FILE/u,
  );
  assert.equal(cliCalls, 0);

  const tokenPath = path.join(root, "access-token");
  await writeFile(tokenPath, "sbp_fcsynthetic_scoped_token\n", { mode: 0o600 });
  assert.equal(await readTestplayManagementAccessToken({
    environment: { FUSOU_TESTPLAY_SUPABASE_ACCESS_TOKEN_FILE: tokenPath },
  }), "sbp_fcsynthetic_scoped_token");

  await chmod(tokenPath, 0o644);
  await assert.rejects(
    readTestplayManagementAccessToken({
      environment: { FUSOU_TESTPLAY_SUPABASE_ACCESS_TOKEN_FILE: tokenPath },
    }),
    /owner-only file/u,
  );
  await chmod(tokenPath, 0o600);
  await writeFile(tokenPath, "sbp_legacy_token\n", { mode: 0o600 });
  await assert.rejects(
    readTestplayManagementAccessToken({
      environment: { FUSOU_TESTPLAY_SUPABASE_ACCESS_TOKEN_FILE: tokenPath },
    }),
    /scoped Supabase access token/u,
  );

  const linkPath = path.join(root, "access-token-link");
  await writeFile(tokenPath, "sbp_fcsynthetic_scoped_token\n", { mode: 0o600 });
  await symlink(tokenPath, linkPath);
  await assert.rejects(
    readTestplayManagementAccessToken({
      environment: { FUSOU_TESTPLAY_SUPABASE_ACCESS_TOKEN_FILE: linkPath },
    }),
    /must not use symlinks/u,
  );
});

test("management preflight scopes both pinned CLI calls to the dedicated project and isolates its token", async () => {
  const accessToken = "sbp_fcsynthetic_scoped_management_token";
  const inherited = {
    PATH: process.env.PATH,
    SUPABASE_ACCESS_TOKEN: "inherited-not-authorized",
    SUPABASE_DB_PASSWORD: "not-used",
    FUSOU_TESTPLAY_SUPABASE_ACCESS_TOKEN_FILE: "/private/managed-token-file",
  };
  const calls = [];
  const permissions = {
    database_role_schema_usage: true,
    mapping_table_present: true,
    mapping_select: true,
    mapping_delete: true,
    service_role_schema_usage: true,
    service_role_bypasses_rls: true,
    owner_table_present: true,
    owner_select: true,
    device_table_present: true,
    device_select: true,
    device_update: true,
    nonce_table_present: true,
    nonce_select: true,
    nonce_delete: true,
    proof_table_present: true,
    proof_select: true,
  };
  const result = await verifyTestplayManagementAuthority({
    accessToken,
    projectRef: "not-a-supported-override",
    environment: inherited,
    spawnSyncImpl(binary, args, options) {
      calls.push({ binary, args, env: options.env });
      if (args.includes("api-keys")) {
        return {
          status: 0,
          stdout: JSON.stringify([{ name: "service_role", api_key: "synthetic-service-role-key" }]),
        };
      }
      return { status: 0, stdout: JSON.stringify([permissions]) };
    },
  });
  assert.deepEqual(result, {
    projectRef: "yakmlupdjpgsbxfopjja",
    state: "TESTPLAY_MANAGEMENT_PREFLIGHT_PASSED",
  });
  assert.equal(calls.length, 2);
  assert.ok(calls.every(({ binary, args, env }) =>
    binary === "npx" &&
    args.includes("--remote=yakmlupdjpgsbxfopjja") &&
    env.SUPABASE_ACCESS_TOKEN === accessToken &&
    env.FUSOU_TESTPLAY_SUPABASE_ACCESS_TOKEN_FILE === undefined &&
    env.SUPABASE_DB_PASSWORD === undefined));
  assert.ok(calls[0].args.includes("--reveal"));
  assert.ok(calls[0].args.includes("--offline"));
  assert.ok(!calls[1].args.includes("--read-only"));
  assert.ok(calls[1].args.includes("--output"));
  const query = calls[1].args.at(-1);
  assert.match(query, /^\s*WITH target_relations AS \(/u);
  assert.match(query, /FROM target_relations;\s*$/u);
  assert.doesNotMatch(query, /\b(?:INSERT|UPDATE|GRANT|ALTER|DROP|TRUNCATE)\s+/iu);
  assert.ok(!JSON.stringify(result).includes("synthetic-service-role-key"));
  assert.ok(calls.every(({ args }) => !args.some((argument) =>
    argument.includes(accessToken) || argument.includes("synthetic-service-role-key"))));
});

test("management preflight fails on missing deletion privileges and before any Auth operation", async () => {
  const accessToken = "sbp_fcsynthetic_scoped_management_token";
  const calls = [];
  const permissions = {
    database_role_schema_usage: true,
    mapping_table_present: true,
    mapping_select: true,
    mapping_delete: false,
    service_role_schema_usage: true,
    service_role_bypasses_rls: true,
    owner_table_present: true,
    owner_select: true,
    device_table_present: true,
    device_select: true,
    device_update: true,
    nonce_table_present: true,
    nonce_select: true,
    nonce_delete: true,
    proof_table_present: true,
    proof_select: true,
  };
  await assert.rejects(
    verifyTestplayManagementAuthority({
      accessToken,
      spawnSyncImpl(_binary, args) {
        calls.push(args);
        return args.includes("api-keys")
          ? {
            status: 0,
            stdout: JSON.stringify([{ name: "service_role", api_key: "synthetic-key" }]),
          }
          : { status: 0, stdout: JSON.stringify([permissions]) };
      },
    }),
    /preparation\/cleanup preflight denied/u,
  );
  assert.equal(calls.length, 2);

  let authOperationCalls = 0;
  for (const action of ["--prepare", "--resume", "--ensure", "--cleanup"]) {
    await assert.rejects(
      runTestplayAuthActionWithPreflight(action, {
        async preflight() {
          throw new Error("management authority denied");
        },
        async operation() {
          authOperationCalls += 1;
        },
      }),
      /management authority denied/u,
    );
  }
  assert.equal(authOperationCalls, 0);
});

test("management preflight stops before database access if API-key read is denied", async () => {
  const calls = [];
  await assert.rejects(
    verifyTestplayManagementAuthority({
      accessToken: "sbp_fcsynthetic_scoped_management_token",
      spawnSyncImpl(_binary, args) {
        calls.push(args);
        return { status: 1, stdout: "", stderr: "private CLI error" };
      },
    }),
    /API-key read failed for the dedicated Supabase project/u,
  );
  assert.equal(calls.length, 1);
});

test("derives the APP device-key file format from one Ed25519 seed", () => {
  const seed = randomBytes(32);
  const record = deviceKeyFromSeed(seed.toString("base64"), "2026-12-03T00:00:00.000Z");
  assert.equal(record.device_id, null);
  assert.equal(Buffer.from(record.secret_key, "base64").length, 32);
  assert.equal(Buffer.from(record.public_key, "base64").length, 32);
  assert.equal(record.created_at, "2026-12-03T00:00:00.000Z");
  assert.match(createHash("sha256").update(Buffer.from(record.public_key, "base64")).digest("hex"), /^[0-9a-f]{64}$/u);
});

test("resolves the generated isolated profile instead of a deleted legacy profile path", async (t) => {
  const { launchPath, run } = await createGeneratedProfileFixture(t);
  const resolved = await resolveTestplayProfile(launchPath);
  assert.equal(resolved.profile, run.profileDirectory);
  assert.equal(resolved.runId, run.runId);
  assert.equal(resolved.appData, run.appData);
  assert.equal(path.basename(resolved.sessionPath), "fusou-auth-session.json");
  const appConfig = await readFile(path.join(run.appData, "user", "configs.toml"), "utf8");
  const endpoints = [...appConfig.matchAll(/https:\/\/[^"'\s]*\/api\/auth\/[^"'\s]*/gu)]
    .map(([endpoint]) => new URL(endpoint));
  assert.ok(endpoints.length >= 4);
  assert.ok(endpoints.every((endpoint) => endpoint.hostname === "tlsn-web.fusou.dev"));
});

test("rejects modified generated APP config and non-dedicated Supabase targets", async (t) => {
  const { launchPath, run } = await createGeneratedProfileFixture(t, {
    mutateConfig(contents) {
      return contents.replace('url = "about:blank"', 'url = "https://example.invalid/"');
    },
  });
  await assert.rejects(
    resolveTestplayProfile(launchPath),
    /Generated testplay isolation input changed/u,
  );

  assert.throws(() => createTestplayAuthDeviceManager({
    baseUrl: "https://other-project.supabase.co",
    serviceRoleKey: "test-only",
    profile: { profile: run.profileDirectory, appData: run.appData },
    databaseQuery() {},
  }), /fixed dedicated project/u);
});

test("prepare resumes one dedicated non-anonymous owner/device and cleanup deletes only that run", async (t) => {
  const { manager, profile, state } = await createLifecycleFixture(t, {
    failFirstDeviceReadback: true,
  });

  await t.test("independent identity reads use the original user's authenticated bearer", async (t) => {
    const { manager, state } = await createLifecycleFixture(t, {
      independentEvidenceCollector: async ({
        accessToken,
        readAuthenticatedUser,
        readDeviceRows,
      }) => {
        await readAuthenticatedUser(accessToken, trialUserId);
        await readDeviceRows(accessToken, {
          canonicalUserId: trialUserId,
          deviceId: trialDeviceId,
        });
        return { state: "TESTPLAY_INDEPENDENT_EVIDENCE_SAVED" };
      },
    });
    await manager.prepare();
    const result = await manager.collectIndependentEvidence();
    assert.equal(result.state, "TESTPLAY_INDEPENDENT_EVIDENCE_SAVED");
    const authenticatedUserCall = state.calls.find((call) =>
      call.path === "/auth/v1/user" && call.authorization === "Bearer fixture-access-token");
    const deviceCall = state.calls.find((call) =>
      call.path.startsWith("/rest/v1/user_devices?") &&
      call.path.includes(`device_id=eq.${trialDeviceId}`) &&
      call.authorization === "Bearer fixture-access-token");
    assert.ok(authenticatedUserCall);
    assert.ok(deviceCall);
    assert.equal(deviceCall.path.includes(`canonical_user_id=eq.${trialUserId}`), true);
    assert.ok(state.calls.every((call) => call.apikey === "server-only-test-fixture"));
  });
  await assert.rejects(manager.prepare(), /Testplay device readback failed \(HTTP 503\)/u);
  const pendingBeforeResume = JSON.parse(await readFile(profile.pendingPath, "utf8"));
  assert.equal(pendingBeforeResume.projectRef, "yakmlupdjpgsbxfopjja");
  assert.equal(pendingBeforeResume.userId, trialUserId);
  assert.equal(state.devices.filter((row) => row.public_id === trialPublicId).length, 1);
  await assert.rejects(lstat(profile.sessionPath), { code: "ENOENT" });
  await assert.rejects(lstat(profile.devicePath), { code: "ENOENT" });

  const prepared = await manager.resume();
  assert.deepEqual(prepared, {
    state: "TESTPLAY_AUTH_DEVICE_READY",
    projectRefMatched: true,
    nonAnonymousAuthVerified: true,
    ownerMatches: true,
    devicePublicKeyMatches: true,
    deviceActive: true,
    appFilesMode: "0600",
  });
  const identity = JSON.parse(await readFile(profile.statePath, "utf8"));
  const session = JSON.parse(await readFile(profile.sessionPath, "utf8"));
  const device = JSON.parse(await readFile(profile.devicePath, "utf8"));
  const registered = state.devices.find((row) => row.device_id === identity.deviceId);
  assert.equal(identity.projectRef, "yakmlupdjpgsbxfopjja");
  assert.equal(identity.userId, trialUserId);
  assert.equal(identity.publicId, trialPublicId);
  assert.equal(session.access_token, "fixture-access-token");
  assert.equal(session.refresh_token, "fixture-refresh-token");
  assert.equal(device.device_id, identity.deviceId);
  assert.equal(registered.canonical_user_id, trialUserId);
  assert.equal(registered.revoked_at, null);
  assert.equal(
    registered.device_pubkey.slice(2),
    Buffer.from(device.public_key, "base64").toString("hex"),
  );
  assert.equal((await stat(profile.sessionPath)).mode & 0o777, 0o600);
  assert.equal((await stat(profile.devicePath)).mode & 0o777, 0o600);
  assert.ok(state.calls.length > 0);
  assert.ok(state.calls.every((call) => call.origin === dedicatedSupabaseOrigin));

  const otherOwnerBeforeCleanup = structuredClone(
    state.ownerMappings.find((row) => row.public_id === otherPublicId),
  );
  const otherDeviceBeforeCleanup = structuredClone(
    state.devices.find((row) => row.device_id === otherDeviceId),
  );
  const otherMappingBeforeCleanup = state.memberMappings.get(otherApiMemberId);
  const cleaned = await manager.cleanup();
  assert.deepEqual(cleaned, {
    state: "TESTPLAY_AUTH_DEVICE_CLEANED",
    authUserDeleted: true,
    deviceRevokedAndDeleted: true,
    ownerMappingDeleted: true,
    publicIdMappingDeleted: true,
    appCredentialsRemoved: true,
  });
  assert.equal(state.users.some((user) => user.id === trialUserId), false);
  assert.deepEqual(state.ownerMappings, [otherOwnerBeforeCleanup]);
  assert.deepEqual(state.devices, [otherDeviceBeforeCleanup]);
  assert.equal(state.memberMappings.get(otherApiMemberId), otherMappingBeforeCleanup);
  assert.equal(state.memberMappings.has(pendingBeforeResume.apiMemberId), false);
  assert.equal(state.cleanupSql.length, 1);
  for (const pathname of [
    profile.sessionPath, profile.devicePath, profile.statePath, profile.pendingPath,
  ]) {
    await assert.rejects(lstat(pathname), { code: "ENOENT" });
  }
  const cleanupCallCount = state.calls.length;
  assert.deepEqual(await manager.cleanup(), cleaned);
  assert.equal(state.calls.length, cleanupCallCount);
  const cleanupReceipt = path.join(
    profile.profile, ".testplay-records", "auth-cleanup-confirmed.json",
  );
  assert.equal((await stat(cleanupReceipt)).mode & 0o777, 0o600);
});

test("rejects anonymous Auth sessions and mismatched registered owner or device keys", async (t) => {
  await t.test("anonymous Auth session", async (subtest) => {
    const { manager, state } = await createLifecycleFixture(subtest, {
      anonymousSession: true,
    });
    await assert.rejects(manager.prepare(), /invalid non-anonymous session/u);
    assert.equal(state.memberMappings.size, 1);
    assert.equal(state.ownerMappings.length, 1);
    assert.equal(state.devices.length, 1);
  });

  for (const mismatch of ["mismatchDeviceOwner", "mismatchDeviceKey"]) {
    await t.test(mismatch, async (subtest) => {
      const { manager, profile } = await createLifecycleFixture(subtest, {
        [mismatch]: true,
      });
      await assert.rejects(manager.prepare(), /Owner, device key, active state, or Auth readback did not match/u);
      await assert.rejects(lstat(profile.sessionPath), { code: "ENOENT" });
      await assert.rejects(lstat(profile.devicePath), { code: "ENOENT" });
    });
  }
});
