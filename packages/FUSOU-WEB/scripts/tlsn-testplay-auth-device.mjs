import { randomBytes, randomUUID, createPrivateKey, createPublicKey, createHash } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { spawnSync } from "node:child_process";
import {
  chmod, lstat, mkdir, open, readFile, realpath, rename, rm,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  readTestplayAuthCleanupReceiptForProfile,
  readTestplayRunProfile,
  writeTestplayAuthCleanupReceiptForProfile,
} from "../../FUSOU-TLSN-VERIFICATION-WORKER/scripts/first-testplay-profile.mjs";
import {
  collectTestplayIndependentEvidence,
  inspectTestplayCompleteCandidates,
} from "../../FUSOU-TLSN-VERIFICATION-WORKER/scripts/first-testplay-independent-evidence.mjs";

const PROJECT_REF = "yakmlupdjpgsbxfopjja";
const SUPABASE_URL = `https://${PROJECT_REF}.supabase.co`;
const MANAGEMENT_TOKEN_FILE_ENV = "FUSOU_TESTPLAY_SUPABASE_ACCESS_TOKEN_FILE";
const MANAGEMENT_TOKEN_ENV = "SUPABASE_ACCESS_TOKEN";
const TESTPLAY_WEB_HOST = "tlsn-web.fusou.dev";
const SCRIPT_PATH = fileURLToPath(import.meta.url);
const PACKAGE_ROOT = path.resolve(path.dirname(SCRIPT_PATH), "..");
const SESSION_FILE = "fusou-auth-session.json";
const DEVICE_FILE = "fusou-auth-device-key.json";
const DEVICE_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const API_MEMBER_ID = /^[1-9][0-9]{15}$/u;
const MANAGEMENT_PREFLIGHT_COLUMNS = [
  "database_role_schema_usage",
  "mapping_table_present",
  "mapping_select",
  "mapping_delete",
  "service_role_schema_usage",
  "service_role_bypasses_rls",
  "owner_table_present",
  "owner_select",
  "device_table_present",
  "device_select",
  "device_update",
  "nonce_table_present",
  "nonce_select",
  "nonce_delete",
  "proof_table_present",
  "proof_select",
];
const MANAGEMENT_PREFLIGHT_SQL = `
WITH target_relations AS (
  SELECT
    to_regclass('public.member_id_mapping') AS mapping,
    to_regclass('public.user_member_map') AS owner_map,
    to_regclass('public.user_devices') AS devices,
    to_regclass('public.anon_sync_nonce_consumptions') AS nonce_consumptions,
    to_regclass('public.tlsn_device_proof_consumptions') AS proof_consumptions
)
SELECT
  has_schema_privilege(current_user, 'public', 'USAGE') AS database_role_schema_usage,
  mapping IS NOT NULL AS mapping_table_present,
  CASE WHEN mapping IS NULL THEN false ELSE has_table_privilege(current_user, mapping, 'SELECT') END AS mapping_select,
  CASE WHEN mapping IS NULL THEN false ELSE has_table_privilege(current_user, mapping, 'DELETE') END AS mapping_delete,
  has_schema_privilege('service_role', 'public', 'USAGE') AS service_role_schema_usage,
  COALESCE((SELECT rolbypassrls FROM pg_roles WHERE rolname = 'service_role'), false) AS service_role_bypasses_rls,
  owner_map IS NOT NULL AS owner_table_present,
  CASE WHEN owner_map IS NULL THEN false ELSE has_table_privilege('service_role', owner_map, 'SELECT') END AS owner_select,
  devices IS NOT NULL AS device_table_present,
  CASE WHEN devices IS NULL THEN false ELSE has_table_privilege('service_role', devices, 'SELECT') END AS device_select,
  CASE WHEN devices IS NULL THEN false ELSE has_table_privilege('service_role', devices, 'UPDATE') END AS device_update,
  nonce_consumptions IS NOT NULL AS nonce_table_present,
  CASE WHEN nonce_consumptions IS NULL THEN false ELSE has_table_privilege('service_role', nonce_consumptions, 'SELECT') END AS nonce_select,
  CASE WHEN nonce_consumptions IS NULL THEN false ELSE has_table_privilege('service_role', nonce_consumptions, 'DELETE') END AS nonce_delete,
  proof_consumptions IS NOT NULL AS proof_table_present,
  CASE WHEN proof_consumptions IS NULL THEN false ELSE has_table_privilege('service_role', proof_consumptions, 'SELECT') END AS proof_select
FROM target_relations;
`;

function assertOwnedPrivate(info, label, directory = false) {
  if ((directory ? !info.isDirectory() : !info.isFile()) ||
      (info.mode & 0o077) !== 0 ||
      (typeof process.getuid === "function" && info.uid !== process.getuid())) {
    throw new Error(`${label} must be an owner-only ${directory ? "directory" : "file"}`);
  }
}

function assertScopedManagementToken(token) {
  if (typeof token !== "string" || !token.startsWith("sbp_fc") || !token || /\s/u.test(token)) {
    throw new Error("Stored token is not a scoped Supabase access token");
  }
}

export async function readTestplayManagementAccessToken({
  environment = process.env,
  openFile = open,
} = {}) {
  const tokenPath = environment[MANAGEMENT_TOKEN_FILE_ENV];
  if (!tokenPath) {
    throw new Error(`Missing dedicated Supabase management token file reference (${MANAGEMENT_TOKEN_FILE_ENV})`);
  }
  if (!path.isAbsolute(tokenPath) || !fsConstants.O_NOFOLLOW) {
    throw new Error("Dedicated Supabase management token reference must be an absolute regular-file path");
  }

  let handle;
  try {
    if (await realpath(tokenPath) !== tokenPath) {
      throw new Error("Dedicated Supabase management token path must not use symlinks");
    }
    handle = await openFile(tokenPath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
    assertOwnedPrivate(await handle.stat(), "dedicated Supabase management token");
    const token = (await handle.readFile("utf8")).trim();
    assertScopedManagementToken(token);
    return token;
  } catch (error) {
    if (error.code === "ENOENT") {
      throw new Error("Dedicated Supabase management token file is missing");
    }
    if (error.code === "ELOOP") {
      throw new Error("Dedicated Supabase management token path must not use symlinks");
    }
    throw error;
  } finally {
    await handle?.close();
  }
}

async function privateJson(pathname, label) {
  const info = await lstat(pathname);
  assertOwnedPrivate(info, label);
  return JSON.parse(await readFile(pathname, "utf8"));
}

async function maybePrivateJson(pathname, label) {
  try {
    return await privateJson(pathname, label);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function writePrivateJson(pathname, value, { replace = false } = {}) {
  const directory = path.dirname(pathname);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);
  const contents = `${JSON.stringify(value, null, 2)}\n`;
  if (!replace) {
    const handle = await open(pathname, "wx", 0o600);
    try {
      await handle.writeFile(contents);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await chmod(pathname, 0o600);
    return;
  }
  const temporary = `${pathname}.${randomUUID()}.tmp`;
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(contents);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await chmod(temporary, 0o600);
  if (replace) {
    await rename(temporary, pathname);
  } else {
    try {
      await rename(temporary, pathname);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
  }
  await chmod(pathname, 0o600);
}

function generatedTestMemberId() {
  const value = BigInt(`0x${randomBytes(8).toString("hex")}`) % 9_000_000_000_000_000n;
  return String(1_000_000_000_000_000n + value);
}

export function deviceKeyFromSeed(seedBase64, createdAt = new Date().toISOString()) {
  const seed = Buffer.from(seedBase64, "base64");
  if (seed.length !== 32) throw new Error("Invalid pending Ed25519 device key");
  const privateKey = createPrivateKey({
    key: Buffer.concat([DEVICE_PKCS8_PREFIX, seed]),
    format: "der",
    type: "pkcs8",
  });
  const publicDer = createPublicKey(privateKey).export({ format: "der", type: "spki" });
  const publicBytes = publicDer.subarray(-32);
  return {
    device_id: null,
    secret_key: seed.toString("base64"),
    public_key: publicBytes.toString("base64"),
    created_at: createdAt,
  };
}

function publicKeyHex(deviceKey) {
  return Buffer.from(deviceKey.public_key, "base64").toString("hex");
}

function safeUserId(value) {
  if (!UUID_V4.test(value ?? "")) throw new Error("Supabase returned an invalid Auth user ID");
  return value;
}

function validateIdentityRecord(record) {
  if (record?.schemaVersion !== 1 ||
      record.projectRef !== PROJECT_REF ||
      !UUID_V4.test(record.runId ?? "") ||
      !API_MEMBER_ID.test(record.apiMemberId ?? "") ||
      record.email !== `tlsn-testplay-${record.runId}@example.invalid`) {
    throw new Error("Invalid protected testplay identity record");
  }
  for (const key of ["userId", "publicId", "deviceId"]) {
    if (record[key] !== undefined && record[key] !== null && !UUID_V4.test(record[key])) {
      throw new Error("Invalid protected testplay identity record");
    }
  }
  if (record.devicePublicKeySha256 !== undefined &&
      !/^[0-9a-f]{64}$/u.test(record.devicePublicKeySha256)) {
    throw new Error("Invalid protected testplay device commitment");
  }
}

export async function selectTestplayAuthAction(profile) {
  const pending = await maybePrivateJson(profile.pendingPath, "testplay identity pending state");
  if (pending) return "--resume";
  const state = await maybePrivateJson(profile.statePath, "testplay identity state");
  if (state) {
    validateIdentityRecord(state);
    throw new Error("Existing testplay Auth/device state must be cleaned up before another run");
  }
  return "--prepare";
}

function responseFailure(label, response) {
  throw new Error(`${label} failed (HTTP ${response.status})`);
}

function makeApi({ baseUrl, serviceRoleKey, fetchImpl }) {
  const origin = new URL(baseUrl);
  if (origin.protocol !== "https:" &&
      !(origin.protocol === "http:" && origin.hostname === "127.0.0.1")) {
    throw new Error("Testplay Auth API must use the dedicated HTTPS project or local loopback");
  }
  if (origin.protocol === "https:" && origin.origin !== SUPABASE_URL) {
    throw new Error("Testplay Auth API project does not match the fixed dedicated project");
  }
  if (!serviceRoleKey) throw new Error("Dedicated server-only Auth credential is unavailable");

  async function request(route, { method = "GET", body, bearer = serviceRoleKey, headers = {} } = {}, label = "Supabase request") {
    let response;
    try {
      response = await fetchImpl(new URL(route, origin), {
        method,
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${bearer}`,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          ...headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new Error(`${label} failed before an HTTP response`);
    }
    const raw = await response.text();
    let data = null;
    if (raw) {
      try {
        data = JSON.parse(raw);
      } catch {
        if (response.ok) throw new Error(`${label} returned invalid JSON`);
      }
    }
    return { response, data };
  }

  async function required(route, options, label) {
    const result = await request(route, options, label);
    if (!result.response.ok) responseFailure(label, result.response);
    return result.data;
  }

  return { origin, request, required };
}

export async function resolveTestplayProfile(launchConfigPath) {
  const launchPath = path.resolve(launchConfigPath);
  const launchInfo = await lstat(launchPath);
  assertOwnedPrivate(launchInfo, "testplay launch config");
  const config = JSON.parse(await readFile(launchPath, "utf8"));
  if (config.schemaVersion !== 1 || !config.app) {
    throw new Error("Invalid testplay launch configuration");
  }
  const run = await readTestplayRunProfile(launchPath);
  if (run.stage === "running" || run.stage === "recovery_required") {
    throw new Error("Testplay Auth/device operations require an ended APP and confirmed PAC state");
  }
  const profile = run.profileDirectory;
  const appData = path.join(profile, "xdg-data", "fusou");
  const appDataInfo = await lstat(appData);
  assertOwnedPrivate(appDataInfo, "isolated APP data directory", true);
  const appConfigPath = path.join(appData, "user", "configs.toml");
  const appConfigInfo = await lstat(appConfigPath);
  assertOwnedPrivate(appConfigInfo, "isolated APP config");
  if (await realpath(appConfigPath) !== appConfigPath) {
    throw new Error("Isolated APP config path contains a symlink");
  }
  const appConfig = await readFile(appConfigPath, "utf8");
  const authEndpoints = [...appConfig.matchAll(/https:\/\/[^"'\s]*\/api\/auth\/[^"'\s]*/gu)]
    .map((match) => new URL(match[0]));
  if (authEndpoints.length < 4 ||
      authEndpoints.some((endpoint) => endpoint.hostname !== TESTPLAY_WEB_HOST)) {
    throw new Error("Isolated APP Auth endpoints do not match the dedicated TLSN WEB");
  }
  return {
    launchPath,
    runId: run.runId,
    profile,
    appData,
    sessionPath: path.join(appData, SESSION_FILE),
    devicePath: path.join(appData, DEVICE_FILE),
    pacStatePath: run.pacStatePath,
    pendingPath: run.pendingPath,
    statePath: run.statePath,
  };
}

export function createTestplayAuthDeviceManager({
  baseUrl = SUPABASE_URL,
  serviceRoleKey,
  fetchImpl = fetch,
  databaseQuery,
  profile,
  independentEvidenceCollector = collectTestplayIndependentEvidence,
}) {
  if (!profile?.profile || !profile?.appData) {
    throw new Error("A validated isolated APP profile is required");
  }
  const api = makeApi({ baseUrl, serviceRoleKey, fetchImpl });
  const request = api.request;
  const required = api.required;

  async function findUserByEmail(email) {
    for (let page = 1; page <= 100; page += 1) {
      const usersResponse = await required(
        `/auth/v1/admin/users?page=${page}&per_page=200`,
        undefined,
        "Auth Admin user lookup",
      );
      const users = Array.isArray(usersResponse) ? usersResponse : usersResponse?.users;
      if (!Array.isArray(users)) throw new Error("Auth Admin user lookup returned an invalid shape");
      const matches = users.filter((user) => user.email === email);
      if (matches.length > 1) throw new Error("Testplay Auth identity is ambiguous");
      if (matches.length === 1) return matches[0];
      if (users.length < 200) return null;
    }
    throw new Error("Testplay Auth lookup exceeded its bounded page limit");
  }

  async function registeredPublicId(apiMemberId) {
    const result = await request("/rest/v1/rpc/rpc_get_registered_public_id", {
      method: "POST",
      body: { p_api_member_id: apiMemberId },
    }, "Testplay public ID lookup");
    if (result.response.ok) {
      if (!UUID_V4.test(result.data ?? "")) throw new Error("Public ID lookup returned an invalid UUID");
      return result.data;
    }
    if (result.response.status === 400 &&
        result.data?.message === "member is not registered") return null;
    responseFailure("Testplay public ID lookup", result.response);
  }

  async function checkNoUserMapping(userId, publicId) {
    const byUser = await required(
      `/rest/v1/user_member_map?select=user_id,public_id&user_id=eq.${userId}&limit=2`,
      undefined,
      "Testplay owner mapping readback",
    );
    const byPublicId = await required(
      `/rest/v1/user_member_map?select=user_id,public_id&public_id=eq.${publicId}&limit=2`,
      undefined,
      "Testplay public owner readback",
    );
    const exact = rows => rows.length === 1 &&
      rows[0].user_id === userId && rows[0].public_id === publicId;
    if (exact(byUser) && exact(byPublicId)) return true;
    if (byUser.length || byPublicId.length) {
      throw new Error("Testplay Auth user or public ID already has a different owner mapping");
    }
    return false;
  }

  async function ensureOwnerMapping(userId, publicId) {
    if (await checkNoUserMapping(userId, publicId)) return;
    const result = await request("/rest/v1/user_member_map", {
      method: "POST",
      body: { user_id: userId, public_id: publicId },
      headers: { Prefer: "return=minimal" },
    }, "Testplay owner mapping");
    if (!result.response.ok) {
      if (await checkNoUserMapping(userId, publicId)) return;
      responseFailure("Testplay owner mapping", result.response);
    }
    if (!(await checkNoUserMapping(userId, publicId))) {
      throw new Error("Testplay owner mapping did not persist");
    }
  }

  async function getDeviceRows({ deviceId, publicId, userId, bearer } = {}) {
    const filter = deviceId
      ? `device_id=eq.${deviceId}${userId ? `&canonical_user_id=eq.${userId}` : ""}`
      : `public_id=eq.${publicId}&canonical_user_id=eq.${userId}`;
    return required(
      `/rest/v1/user_devices?select=device_id,canonical_user_id,public_id,device_pubkey,pubkey_algo,revoked_at&${filter}&limit=2`,
      bearer ? { bearer } : undefined,
      "Testplay device readback",
    );
  }

  async function authUserForSession(accessToken, expectedUserId) {
    const user = await required("/auth/v1/user", { bearer: accessToken }, "Auth session readback");
    if (user?.id !== expectedUserId || user?.is_anonymous !== false) {
      throw new Error("APP Auth session does not belong to the non-anonymous test user");
    }
    return user;
  }

  async function collectIndependentEvidence(onStage) {
    const session = await privateJson(profile.sessionPath, "dedicated APP Auth session");
    const device = await privateJson(profile.devicePath, "registered APP device key");
    const publicKeyBytes = Buffer.from(device.public_key ?? "", "base64");
    if (publicKeyBytes.length !== 32 ||
        publicKeyBytes.toString("base64") !== device.public_key) {
      throw new Error("Registered APP device public key is invalid");
    }
    if (typeof session.access_token !== "string" ||
        !session.access_token || session.access_token.length > 8192 ||
        /[\r\n]/u.test(session.access_token)) {
      throw new Error("Dedicated APP Auth session has no valid access token");
    }
    return independentEvidenceCollector({
      onStage,
      launchConfigPath: profile.launchPath,
      runId: profile.runId,
      accessToken: session.access_token,
      expectedDeviceId: device.device_id,
      expectedDevicePublicKey: publicKeyBytes.toString("base64url"),
      readAuthenticatedUser: async (accessToken, expectedUserId) => {
        const user = await authUserForSession(accessToken, expectedUserId);
        return { id: user.id, is_anonymous: user.is_anonymous };
      },
      readDeviceRows: (accessToken, { canonicalUserId, deviceId }) =>
        getDeviceRows({
          deviceId,
          userId: canonicalUserId,
          bearer: accessToken,
        }),
    });
  }

  async function signIn(intent) {
    const session = await required(
      "/auth/v1/token?grant_type=password",
      {
        method: "POST",
        body: { email: intent.email, password: intent.password },
      },
      "Dedicated Auth login",
    );
    if (!session?.access_token || !session?.refresh_token ||
        !Number.isSafeInteger(session.expires_in) || session.expires_in <= 0 ||
        session.user?.is_anonymous !== false ||
        session.user?.id !== intent.userId) {
      throw new Error("Dedicated Auth login returned an invalid non-anonymous session");
    }
    return {
      access_token: session.access_token,
      refresh_token: session.refresh_token,
      expires_at: new Date(Date.now() + session.expires_in * 1000).toISOString(),
      token_type: session.token_type ?? "bearer",
    };
  }

  async function persistPending(intent) {
    await writePrivateJson(profile.pendingPath, intent, { replace: true });
  }

  async function createIntent() {
    const existing = await maybePrivateJson(profile.pendingPath, "testplay identity pending state");
    if (existing) throw new Error("A pending testplay identity exists; use --resume or --cleanup");
    const state = await maybePrivateJson(profile.statePath, "testplay identity state");
    if (state) throw new Error("A testplay identity already exists; use --cleanup before creating another");
    for (const pathname of [profile.sessionPath, profile.devicePath]) {
      try {
        await lstat(pathname);
        throw new Error("APP Auth/device files already exist; refusing to overwrite them");
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }

    const runId = randomUUID();
    let apiMemberId;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const candidate = generatedTestMemberId();
      if (!(await registeredPublicId(candidate))) {
        apiMemberId = candidate;
        break;
      }
    }
    if (!apiMemberId) throw new Error("Could not allocate a new test-only identity in the dedicated project");

    const seed = randomBytes(32);
    const key = deviceKeyFromSeed(seed.toString("base64"));
    const intent = {
      schemaVersion: 1,
      projectRef: PROJECT_REF,
      runId,
      email: `tlsn-testplay-${runId}@example.invalid`,
      password: randomBytes(32).toString("base64url"),
      apiMemberId,
      deviceSeed: seed.toString("base64"),
      devicePublicKey: key.public_key,
      createdAt: new Date().toISOString(),
    };
    await persistPending(intent);
    return intent;
  }

  async function ensureAuthUser(intent) {
    let user = intent.userId ? await required(
      `/auth/v1/admin/users/${intent.userId}`,
      undefined,
      "Auth Admin user readback",
    ).then(value => value?.user ?? value) : null;
    user ??= await findUserByEmail(intent.email);
    if (!user) {
      const created = await required(
        "/auth/v1/admin/users",
        {
          method: "POST",
          body: {
            email: intent.email,
            password: intent.password,
            email_confirm: true,
            user_metadata: {
              fusou_tlsn_testplay: true,
              fusou_tlsn_testplay_run_id: intent.runId,
            },
          },
        },
        "Dedicated Auth user creation",
      );
      user = created?.user ?? created;
    }
    const userId = safeUserId(user?.id);
    if (user.email !== intent.email ||
        user.is_anonymous !== false ||
        user.user_metadata?.fusou_tlsn_testplay_run_id !== intent.runId) {
      throw new Error("Auth user does not match the current testplay intent");
    }
    if (intent.userId && intent.userId !== userId) {
      throw new Error("Auth Admin returned a different user than the pending testplay operation");
    }
    intent.userId = userId;
    await persistPending(intent);
    return user;
  }

  async function ensurePublicId(intent) {
    let publicId = await registeredPublicId(intent.apiMemberId);
    if (intent.publicId && publicId !== intent.publicId) {
      throw new Error("The testplay identity mapping changed during recovery");
    }
    if (!publicId) {
      publicId = await required(
        "/rest/v1/rpc/rpc_register_public_id",
        {
          method: "POST",
          body: { p_api_member_id: intent.apiMemberId },
        },
        "Testplay public ID registration",
      );
    }
    if (!UUID_V4.test(publicId ?? "")) throw new Error("Public ID registration returned an invalid UUID");
    intent.publicId = publicId;
    await persistPending(intent);
    return publicId;
  }

  async function currentOrNewSession(intent) {
    const current = await maybePrivateJson(profile.sessionPath, "dedicated APP Auth session");
    if (current?.access_token && current?.refresh_token) {
      const result = await request("/auth/v1/user", {
        bearer: current.access_token,
      }, "Existing APP Auth session readback");
      if (result.response.ok &&
          result.data?.id === intent.userId &&
          result.data?.is_anonymous === false) return current;
    }
    return signIn(intent);
  }

  async function resume() {
    const intent = await maybePrivateJson(profile.pendingPath, "testplay identity pending state");
    if (!intent) {
      throw new Error("No valid pending testplay identity exists");
    }
    validateIdentityRecord(intent);
    if (typeof intent.password !== "string" ||
        Buffer.from(intent.deviceSeed ?? "", "base64").length !== 32) {
      throw new Error("Invalid protected testplay provisioning state");
    }
    const existingState = await maybePrivateJson(profile.statePath, "testplay identity state");
    if (existingState && existingState.runId !== intent.runId) {
      throw new Error("Pending and completed testplay identity records do not match");
    }
    const user = await ensureAuthUser(intent);
    if (user.is_anonymous !== false) throw new Error("Anonymous Auth users are not allowed for testplay");
    const session = await currentOrNewSession(intent);
    await authUserForSession(session.access_token, intent.userId);

    const publicId = await ensurePublicId(intent);
    await ensureOwnerMapping(intent.userId, publicId);

    const expectedKey = deviceKeyFromSeed(intent.deviceSeed);
    if (expectedKey.public_key !== intent.devicePublicKey) {
      throw new Error("Pending device key does not match its public-key commitment");
    }
    const registeredDeviceId = await required(
      "/rest/v1/rpc/rpc_register_user_device",
      {
        method: "POST",
        body: {
          p_public_id: publicId,
          p_device_pubkey_hex: publicKeyHex(expectedKey),
        },
      },
      "Existing service-only device registration RPC",
    );
    const deviceId = safeUserId(registeredDeviceId);
    if (intent.deviceId && intent.deviceId !== deviceId) {
      throw new Error("Device registration returned a different ID than the pending operation");
    }
    intent.deviceId = deviceId;
    await persistPending(intent);

    const adminUser = await required(
      `/auth/v1/admin/users/${intent.userId}`,
      undefined,
      "Auth Admin owner readback",
    ).then(value => value?.user ?? value);
    const mapOkay = await checkNoUserMapping(intent.userId, publicId);
    const devices = await getDeviceRows({ deviceId });
    const row = devices.length === 1 ? devices[0] : null;
    const normalizedKey = String(row?.device_pubkey ?? "").replace(/^\\x/iu, "").toLowerCase();
    if (adminUser?.id !== intent.userId ||
        adminUser?.is_anonymous !== false ||
        adminUser?.user_metadata?.fusou_tlsn_testplay_run_id !== intent.runId ||
        !mapOkay ||
        row?.canonical_user_id !== intent.userId ||
        row?.public_id !== publicId ||
        normalizedKey !== publicKeyHex(expectedKey) ||
        row?.revoked_at !== null) {
      throw new Error("Owner, device key, active state, or Auth readback did not match");
    }

    const device = { ...expectedKey, device_id: deviceId };
    const existingDevice = await maybePrivateJson(profile.devicePath, "registered APP device key");
    if (existingDevice &&
        (existingDevice.device_id !== deviceId ||
         existingDevice.secret_key !== device.secret_key ||
         existingDevice.public_key !== device.public_key)) {
      throw new Error("Existing APP device key does not match the verified testplay registration");
    }
    if (!existingDevice) await writePrivateJson(profile.devicePath, device);

    await writePrivateJson(profile.sessionPath, session, { replace: true });

    const state = {
      schemaVersion: 1,
      projectRef: PROJECT_REF,
      runId: intent.runId,
      email: intent.email,
      userId: intent.userId,
      apiMemberId: intent.apiMemberId,
      publicId,
      deviceId,
      devicePublicKeySha256: createHash("sha256").update(Buffer.from(device.public_key, "base64")).digest("hex"),
      createdAt: intent.createdAt,
      verifiedAt: new Date().toISOString(),
    };
    await writePrivateJson(profile.statePath, state, { replace: true });
    await rm(profile.pendingPath, { force: true });
    return {
      state: "TESTPLAY_AUTH_DEVICE_READY",
      projectRefMatched: true,
      nonAnonymousAuthVerified: true,
      ownerMatches: true,
      devicePublicKeyMatches: true,
      deviceActive: true,
      appFilesMode: "0600",
    };
  }

  async function deleteMapping(apiMemberId, publicId) {
    if (!API_MEMBER_ID.test(apiMemberId) || !UUID_V4.test(publicId ?? "")) {
      throw new Error("Refusing to delete an invalid testplay mapping");
    }
    if (typeof databaseQuery !== "function") {
      throw new Error("Dedicated database cleanup authority is unavailable");
    }
    const sql = `
DO $cleanup$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.member_id_mapping
    WHERE api_member_id = '${apiMemberId}' AND public_id <> '${publicId}'
  ) THEN
    RAISE EXCEPTION 'testplay identity mapping changed';
  END IF;
  IF EXISTS (SELECT 1 FROM public.user_member_map WHERE public_id = '${publicId}')
     OR EXISTS (SELECT 1 FROM public.user_devices WHERE public_id = '${publicId}') THEN
    RAISE EXCEPTION 'testplay owner/device rows remain';
  END IF;
  DELETE FROM public.member_id_mapping
   WHERE api_member_id = '${apiMemberId}' AND public_id = '${publicId}';
END;
$cleanup$;
`;
    await databaseQuery(sql);
  }

  async function cleanup() {
    const confirmedCleanup = await readTestplayAuthCleanupReceiptForProfile(
      profile.profile,
      profile.runId,
    );
    if (confirmedCleanup) {
      try {
        await lstat(profile.pacStatePath);
        throw new Error("PAC state still exists; restore it before cleaning up testplay Auth/device data");
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      await Promise.all([
        rm(profile.sessionPath, { force: true }),
        rm(profile.devicePath, { force: true }),
        rm(profile.statePath, { force: true }),
        rm(profile.pendingPath, { force: true }),
      ]);
      return {
        state: "TESTPLAY_AUTH_DEVICE_CLEANED",
        authUserDeleted: true,
        deviceRevokedAndDeleted: true,
        ownerMappingDeleted: true,
        publicIdMappingDeleted: true,
        appCredentialsRemoved: true,
      };
    }
    const state = await maybePrivateJson(profile.statePath, "testplay identity state");
    const intent = await maybePrivateJson(profile.pendingPath, "testplay identity pending state");
    const record = state ?? intent;
    if (!record) {
      throw new Error("No matching testplay Auth/device record exists to clean up");
    }
    validateIdentityRecord(record);
    try {
      await lstat(profile.pacStatePath);
      throw new Error("PAC state still exists; restore it before cleaning up testplay Auth/device data");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const userId = record.userId ?? (await findUserByEmail(record.email))?.id ?? null;
    const publicId = record.publicId ?? await registeredPublicId(record.apiMemberId);
    const deviceKey = intent
      ? deviceKeyFromSeed(intent.deviceSeed)
      : await maybePrivateJson(profile.devicePath, "registered APP device key");
    const expectedDeviceId = record.deviceId ?? null;
    let nonceDeviceId = expectedDeviceId;
    if (publicId && userId && deviceKey) {
      const rows = await getDeviceRows({ publicId, userId });
      if (rows.length > 1) throw new Error("Testplay cleanup found ambiguous device rows");
      if (rows.length === 1) {
        const row = rows[0];
        const expectedHash = createHash("sha256")
          .update(Buffer.from(deviceKey.public_key, "base64"))
          .digest("hex");
        const actualKey = String(row.device_pubkey ?? "").replace(/^\\x/iu, "").toLowerCase();
        if ((expectedDeviceId && row.device_id !== expectedDeviceId) ||
            row.canonical_user_id !== userId ||
            row.public_id !== publicId ||
            actualKey !== publicKeyHex(deviceKey) ||
            (state && expectedHash !== state.devicePublicKeySha256)) {
          throw new Error("Refusing cleanup because the stored device owner/key does not match");
        }
        nonceDeviceId = row.device_id;
        if (row.revoked_at === null) {
          const revoked = await request(
            `/rest/v1/user_devices?device_id=eq.${row.device_id}&canonical_user_id=eq.${userId}`,
            {
              method: "PATCH",
              body: {
                revoked_at: new Date().toISOString(),
                revoked_reason: "tlsn-first-testplay-cleanup",
              },
              headers: { Prefer: "return=minimal" },
            },
            "Testplay device revocation",
          );
          if (!revoked.response.ok) responseFailure("Testplay device revocation", revoked.response);
        }
      }
    }
    if (nonceDeviceId) {
      const nonceDelete = await request(
        `/rest/v1/anon_sync_nonce_consumptions?device_id=eq.${nonceDeviceId}`,
        { method: "DELETE", headers: { Prefer: "return=minimal" } },
        "Testplay nonce cleanup",
      );
      if (!nonceDelete.response.ok) responseFailure("Testplay nonce cleanup", nonceDelete.response);
    }

    if (userId) {
      const deleted = await request(
        `/auth/v1/admin/users/${userId}`,
        { method: "DELETE" },
        "Testplay Auth user deletion",
      );
      if (!deleted.response.ok) {
        const remaining = await findUserByEmail(record.email);
        if (remaining) responseFailure("Testplay Auth user deletion", deleted.response);
      }
    }

    if (publicId) await deleteMapping(record.apiMemberId, publicId);

    const remainingUser = await findUserByEmail(record.email);
    const remainingMapping = await registeredPublicId(record.apiMemberId);
    const remainingOwnerRows = publicId
      ? await required(
        `/rest/v1/user_member_map?select=user_id&public_id=eq.${publicId}&limit=2`,
        undefined,
        "Testplay owner cleanup readback",
      )
      : [];
    const remainingDeviceRows = publicId
      ? await required(
        `/rest/v1/user_devices?select=device_id&public_id=eq.${publicId}&limit=2`,
        undefined,
        "Testplay device cleanup readback",
      )
      : [];
    const remainingProofRows = expectedDeviceId
      ? await required(
        `/rest/v1/tlsn_device_proof_consumptions?select=device_id&device_id=eq.${expectedDeviceId}&limit=2`,
        undefined,
        "Testplay proof cleanup readback",
      )
      : [];
    const remainingNonceRows = nonceDeviceId
      ? await required(
        `/rest/v1/anon_sync_nonce_consumptions?select=device_id&device_id=eq.${nonceDeviceId}&limit=2`,
        undefined,
        "Testplay nonce cleanup readback",
      )
      : [];
    if (remainingUser || remainingMapping || remainingOwnerRows.length ||
        remainingDeviceRows.length || remainingProofRows.length || remainingNonceRows.length) {
      throw new Error("Testplay Auth/device cleanup readback is incomplete");
    }
    await writeTestplayAuthCleanupReceiptForProfile(profile.profile, profile.runId);
    await rm(profile.sessionPath, { force: true });
    await rm(profile.devicePath, { force: true });
    await rm(profile.statePath, { force: true });
    await rm(profile.pendingPath, { force: true });
    return {
      state: "TESTPLAY_AUTH_DEVICE_CLEANED",
      authUserDeleted: true,
      deviceRevokedAndDeleted: true,
      ownerMappingDeleted: true,
      publicIdMappingDeleted: true,
      appCredentialsRemoved: true,
    };
  }

  async function prepare() {
    await createIntent();
    return resume();
  }

  async function ensure() {
    return (await selectTestplayAuthAction(profile)) === "--resume"
      ? resume()
      : prepare();
  }

  return { prepare, resume, cleanup, ensure, collectIndependentEvidence };
}

function managedSupabaseEnvironment(accessToken, source = process.env) {
  const environment = { ...source };
  delete environment[MANAGEMENT_TOKEN_ENV];
  delete environment[MANAGEMENT_TOKEN_FILE_ENV];
  delete environment.SUPABASE_DB_PASSWORD;
  environment[MANAGEMENT_TOKEN_ENV] = accessToken;
  return environment;
}

function runManagedSupabaseCli(args, accessToken, label, {
  environment = process.env,
  spawnSyncImpl = spawnSync,
} = {}) {
  assertScopedManagementToken(accessToken);
  const result = spawnSyncImpl("npx", args, {
    cwd: PACKAGE_ROOT,
    env: managedSupabaseEnvironment(accessToken, environment),
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    throw new Error(`${label} failed for the dedicated Supabase project`);
  }
  return result.stdout;
}

function revealedServiceRoleKey(accessToken, options) {
  const stdout = runManagedSupabaseCli([
    "--offline", "--yes", "supabase@3.2.0",
    "projects", "api-keys", "--reveal",
    `--remote=${PROJECT_REF}`, "--output", "json",
  ], accessToken, "Dedicated Supabase API-key read", options);
  let payload;
  try {
    payload = JSON.parse(stdout);
  } catch {
    throw new Error("Dedicated Supabase API-key read returned invalid metadata");
  }
  const keys = Array.isArray(payload) ? payload : payload.keys ?? payload.api_keys ?? [];
  const entry = keys.find((key) =>
    String(key.name ?? key.type ?? "").toLowerCase() === "service_role" &&
    typeof (key.api_key ?? key.key) === "string");
  const secret = entry?.api_key ?? entry?.key;
  if (!secret) throw new Error("Managed CLI did not expose a server-only service role key");
  return secret;
}

function remoteDatabaseQuery(sql, accessToken, {
  label = "Dedicated Supabase mapping cleanup query",
  ...options
} = {}) {
  const args = [
    "--offline", "--yes", "supabase@3.2.0",
    "db", "query", `--remote=${PROJECT_REF}`, "--yes",
  ];
  args.push("--output", "json", sql);
  return runManagedSupabaseCli(
    args,
    accessToken,
    label,
    options,
  );
}

function databaseQueryRows(output) {
  let payload;
  try {
    payload = JSON.parse(output);
  } catch {
    throw new Error("Dedicated Supabase deletion preflight returned invalid query metadata");
  }
  const pending = [payload];
  const visited = new Set();
  const isPreflightRow = (row) =>
    row && typeof row === "object" && !Array.isArray(row) &&
    MANAGEMENT_PREFLIGHT_COLUMNS.every((column) => Object.hasOwn(row, column));
  while (pending.length) {
    const value = pending.shift();
    if (!value || typeof value !== "object" || visited.has(value)) continue;
    visited.add(value);
    if (Array.isArray(value)) {
      if (value.length > 0 && value.every(isPreflightRow)) {
        return value;
      }
      pending.push(...value);
      continue;
    }
    if (isPreflightRow(value)) {
      return [value];
    }
    for (const key of ["result", "results", "rows", "data", "table"]) {
      if (Object.hasOwn(value, key)) pending.push(value[key]);
    }
  }
  throw new Error("Dedicated Supabase deletion preflight returned no result row");
}

async function checkTestplayManagementAuthority({
  accessToken,
  environment = process.env,
  spawnSyncImpl = spawnSync,
} = {}) {
  const serviceRoleKey = revealedServiceRoleKey(accessToken, { environment, spawnSyncImpl });
  if (!serviceRoleKey) {
    throw new Error("Dedicated Supabase Auth authority is unavailable");
  }
  const output = remoteDatabaseQuery(MANAGEMENT_PREFLIGHT_SQL, accessToken, {
    label: "Dedicated Supabase deletion preflight query",
    environment,
    spawnSyncImpl,
  });
  const rows = databaseQueryRows(output);
  if (rows.length !== 1 ||
      MANAGEMENT_PREFLIGHT_COLUMNS.some((column) => rows[0][column] !== true)) {
    throw new Error("Dedicated Supabase preparation/cleanup preflight denied");
  }
  return {
    serviceRoleKey,
    result: {
      projectRef: PROJECT_REF,
      state: "TESTPLAY_MANAGEMENT_PREFLIGHT_PASSED",
    },
  };
}

export async function verifyTestplayManagementAuthority(options = {}) {
  const { result } = await checkTestplayManagementAuthority(options);
  return result;
}

async function loadAndCheckTestplayManagementAuthority({
  environment = process.env,
  openFile = open,
  spawnSyncImpl = spawnSync,
} = {}) {
  const accessToken = await readTestplayManagementAccessToken({ environment, openFile });
  const authority = await checkTestplayManagementAuthority({
    accessToken,
    environment,
    spawnSyncImpl,
  });
  return { ...authority, accessToken };
}

export async function verifyTestplayManagementAuthorityFromEnvironment(options = {}) {
  const { result } = await loadAndCheckTestplayManagementAuthority(options);
  return result;
}

export async function runTestplayAuthActionWithPreflight(action, {
  preflight,
  operation,
} = {}) {
  const authority = await preflight();
  if (action === "--preflight") return authority;
  if (!["--prepare", "--resume", "--ensure", "--cleanup", "--collect-independent-evidence"].includes(action)) {
    throw new Error("Invalid testplay Auth/device action");
  }
  return operation(action);
}

async function main(args) {
  const action = args[0];
  if (!["--preflight", "--prepare", "--resume", "--ensure", "--cleanup", "--collect-independent-evidence"].includes(action)) {
    throw new Error("Usage: node --experimental-strip-types tlsn-testplay-auth-device.mjs --preflight|--prepare|--resume|--ensure|--cleanup|--collect-independent-evidence --launch-config <absolute-path>");
  }
  const index = args.indexOf("--launch-config");
  const launchPath = index >= 0 ? args[index + 1] : null;
  if (!launchPath || !path.isAbsolute(launchPath) || args.length !== 3) {
    throw new Error("An absolute --launch-config path is required");
  }
  if (path.basename(launchPath) !== "launch.json" ||
      path.basename(path.dirname(path.resolve(launchPath))) !== ".tlsn-testplay") {
    throw new Error("The testplay Auth/device CLI requires the original .tlsn-testplay/launch.json");
  }
  const profile = await resolveTestplayProfile(launchPath);
  if (action === "--collect-independent-evidence") {
    const inspection = await inspectTestplayCompleteCandidates({
      launchConfigPath: profile.launchPath,
      runId: profile.runId,
    });
    if (inspection.completeCandidateCount === 0) {
      console.log(JSON.stringify({
        state: "NO_COMPLETE_CANDIDATES",
        runId: profile.runId,
        candidateCount: 0,
      }, null, 2));
      return;
    }
  }
  let authority;
  const result = await runTestplayAuthActionWithPreflight(action, {
    async preflight() {
      authority = await loadAndCheckTestplayManagementAuthority();
      return authority.result;
    },
    async operation(selectedAction) {
      const manager = createTestplayAuthDeviceManager({
        serviceRoleKey: authority.serviceRoleKey,
        databaseQuery: (sql, options) =>
          remoteDatabaseQuery(sql, authority.accessToken, options),
        profile,
      });
      return selectedAction === "--prepare"
        ? manager.prepare()
        : selectedAction === "--resume"
          ? manager.resume()
          : selectedAction === "--ensure"
            ? manager.ensure()
            : selectedAction === "--cleanup"
              ? manager.cleanup()
              : manager.collectIndependentEvidence((stage) => console.error("testplay-evidence-stage: " + stage));
    },
  });
  if (action === "--preflight") {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (action === "--cleanup") {
    const cleanupReceipt = await readTestplayAuthCleanupReceiptForProfile(
      profile.profile,
      profile.runId,
    );
    console.log(JSON.stringify({
      ...result,
      cleanupReceipt: cleanupReceipt ? "REMOTE_CLEANUP_CONFIRMED" : "MISSING",
      profileCleanup: "DEFERRED_UNTIL_EVIDENCE_PRESERVATION",
    }, null, 2));
  } else {
    console.log(JSON.stringify(result, null, 2));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === SCRIPT_PATH) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`tlsn-testplay-auth-device: ${error.message}`);
    process.exitCode = 1;
  });
}
