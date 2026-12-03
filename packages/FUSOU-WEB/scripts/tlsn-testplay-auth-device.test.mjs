import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createTestplayAuthDeviceManager,
  deviceKeyFromSeed,
  resolveTestplayProfile,
} from "./tlsn-testplay-auth-device.mjs";

const dedicatedSupabaseOrigin = "https://yakmlupdjpgsbxfopjja.supabase.co";
const trialUserId = "00000000-0000-4000-8000-000000000101";
const trialDeviceId = "00000000-0000-4000-8000-000000000102";
const trialPublicId = "00000000-0000-4000-8000-000000000103";
const otherUserId = "00000000-0000-4000-8000-000000000201";
const otherDeviceId = "00000000-0000-4000-8000-000000000202";
const otherPublicId = "00000000-0000-4000-8000-000000000203";
const otherApiMemberId = "9999999999999999";

async function createLifecycleFixture(t, {
  failFirstDeviceReadback = false,
  anonymousSession = false,
  mismatchDeviceOwner = false,
  mismatchDeviceKey = false,
} = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "tlsn-testplay-auth-lifecycle-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const profile = {
    profile: root,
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
  });
  return { manager, profile, state };
}

test("derives the APP device-key file format from one Ed25519 seed", () => {
  const seed = randomBytes(32);
  const record = deviceKeyFromSeed(seed.toString("base64"), "2026-12-03T00:00:00.000Z");
  assert.equal(record.device_id, null);
  assert.equal(Buffer.from(record.secret_key, "base64").length, 32);
  assert.equal(Buffer.from(record.public_key, "base64").length, 32);
  assert.equal(record.created_at, "2026-12-03T00:00:00.000Z");
  assert.match(createHash("sha256").update(Buffer.from(record.public_key, "base64")).digest("hex"), /^[0-9a-f]{64}$/u);
});

test("resolves only the isolated APP profile with dedicated WEB Auth endpoints", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "tlsn-testplay-auth-profile-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const launchDir = path.join(root, ".tlsn-testplay");
  const profile = path.join(root, "app-profile");
  const appData = path.join(profile, "xdg-data", "fusou");
  const userDir = path.join(appData, "user");
  await mkdir(launchDir, { mode: 0o700 });
  await mkdir(userDir, { recursive: true, mode: 0o700 });
  await chmod(profile, 0o700);
  await chmod(appData, 0o700);
  const appConfig = [
    "[app.auth]",
    'anonymous_sync_v2_register_endpoint = "https://tlsn-web.fusou.dev/api/auth/anonymous-sync/v2/register"',
    'anonymous_sync_v2_challenge_endpoint = "https://tlsn-web.fusou.dev/api/auth/anonymous-sync/v2/challenge"',
    'anonymous_sync_v2_refresh_endpoint = "https://tlsn-web.fusou.dev/api/auth/anonymous-sync/v2/refresh"',
    'anonymous_sync_v2_complete_endpoint = "https://tlsn-web.fusou.dev/api/auth/anonymous-sync/v2/complete"',
    "",
  ].join("\n");
  await writeFile(path.join(userDir, "configs.toml"), appConfig, { mode: 0o600 });
  const launchPath = path.join(launchDir, "launch.json");
  await writeFile(launchPath, JSON.stringify({
    schemaVersion: 1,
    app: { profileDirectory: "../app-profile" },
  }), { mode: 0o600 });

  const resolved = await resolveTestplayProfile(launchPath);
  assert.equal(resolved.profile, profile);
  assert.equal(resolved.appData, appData);
  assert.equal(path.basename(resolved.sessionPath), "fusou-auth-session.json");
});

test("rejects non-dedicated Auth endpoints and non-dedicated Supabase targets", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "tlsn-testplay-auth-negative-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const launchDir = path.join(root, ".tlsn-testplay");
  const profile = path.join(root, "app-profile");
  const appData = path.join(profile, "xdg-data", "fusou");
  const userDir = path.join(appData, "user");
  await mkdir(launchDir, { mode: 0o700 });
  await mkdir(userDir, { recursive: true, mode: 0o700 });
  await chmod(profile, 0o700);
  await chmod(appData, 0o700);
  await writeFile(path.join(userDir, "configs.toml"), [
    "[app.auth]",
    'anonymous_sync_v2_register_endpoint = "https://tlsn-web.fusou.dev/api/auth/a"',
    'anonymous_sync_v2_challenge_endpoint = "https://tlsn-web.fusou.dev/api/auth/b"',
    'anonymous_sync_v2_refresh_endpoint = "https://tlsn-web.fusou.dev/api/auth/c"',
    'anonymous_sync_v2_complete_endpoint = "https://example.invalid/api/auth/d"',
    "",
  ].join("\n"), { mode: 0o600 });
  const launchPath = path.join(launchDir, "launch.json");
  await writeFile(launchPath, JSON.stringify({
    schemaVersion: 1,
    app: { profileDirectory: "../app-profile" },
  }), { mode: 0o600 });
  await assert.rejects(resolveTestplayProfile(launchPath), /dedicated TLSN WEB/u);

  assert.throws(() => createTestplayAuthDeviceManager({
    baseUrl: "https://other-project.supabase.co",
    serviceRoleKey: "test-only",
    profile: { profile, appData },
    databaseQuery() {},
  }), /fixed dedicated project/u);
});

test("prepare resumes one dedicated non-anonymous owner/device and cleanup deletes only that run", async (t) => {
  const { manager, profile, state } = await createLifecycleFixture(t, {
    failFirstDeviceReadback: true,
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
