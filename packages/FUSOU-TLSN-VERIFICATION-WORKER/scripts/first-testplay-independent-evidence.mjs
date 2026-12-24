import {
  createHash, createPublicKey, timingSafeEqual, verify as verifySignature,
} from "node:crypto";
import { constants as fsConstants } from "node:fs";
import {
  chmod, link, lstat, mkdir, open, readFile, readdir, realpath, rm,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

import {
  collectReplayObservation,
  readReplayCandidate,
} from "../../FUSOU-TLSN-VERIFIER/scripts/collect-replay-observation.mjs";
import { verifyPersistedTestplayEvidence } from "./first-testplay-evidence.mjs";

const REPLAY_ENDPOINT =
  "https://tlsn-web.fusou.dev/api/auth/anonymous-sync/v2/tlsn-device-proof";
const PRESERVATION_MANIFEST = "preservation-manifest.json";
const INDEPENDENT_DIRECTORY = "independent";
const COMPLETE_CANDIDATE_STATUS = "CAPTURED_PENDING_OFFLINE_VERIFICATION";
const REQUIRED_CANDIDATE_FILES = [
  "candidate-manifest.json",
  "presentation.bin",
  "result.json",
  "result-exact.bin",
  "worker-verification.json",
  "consume-receipt.json",
  "session.json",
  "possession-proof.json",
  "verifier-execution-receipt.bin",
  "verifier-execution-receipt-header.txt",
];
const MATERIAL_FILES = Object.freeze({
  authenticated_user: "authenticated_user.json",
  device_identity: "device_identity.json",
  replay: "replay.json",
});
const ATTEMPT_FILE = "replay-observation-attempt.json";
const BINDING_FILE = "independent-evidence-manifest.json";
const MATERIAL_NAMES = Object.values(MATERIAL_FILES);
const MAX_FILE_BYTES = 32 * 1024 * 1024;
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const PRESENTATION_ID = /^[A-Za-z0-9_-]{1,128}$/u;

const sha256 = (bytes, encoding = "hex") =>
  createHash("sha256").update(bytes).digest(encoding);

function assertPrivate(info, label, directory = false) {
  if ((directory ? !info.isDirectory() : !info.isFile()) ||
      info.isSymbolicLink() || (info.mode & 0o077) !== 0 ||
      (typeof process.getuid === "function" && info.uid !== process.getuid())) {
    throw new Error(`${label} must be an owner-only ${directory ? "directory" : "regular file"}`);
  }
}

async function ensurePrivateDirectory(pathname, label) {
  try {
    await mkdir(pathname, { mode: 0o700 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  const info = await lstat(pathname);
  assertPrivate(info, label, true);
  if (await realpath(pathname) !== pathname) {
    throw new Error(`${label} path must not use symlinks`);
  }
}

async function readPrivateFile(pathname, label) {
  const before = await lstat(pathname);
  assertPrivate(before, label);
  if (before.size > MAX_FILE_BYTES || !fsConstants.O_NOFOLLOW) {
    throw new Error(`${label} is oversized or safe no-follow reads are unavailable`);
  }
  const handle = await open(pathname, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino ||
        opened.size !== before.size) {
      throw new Error(`${label} changed while it was being read`);
    }
    const bytes = await handle.readFile();
    if (bytes.length !== before.size || bytes.length > MAX_FILE_BYTES) {
      throw new Error(`${label} changed or exceeded its read limit`);
    }
    return bytes;
  } finally {
    await handle.close();
  }
}

async function readPrivateJson(pathname, label) {
  let value;
  try {
    value = JSON.parse((await readPrivateFile(pathname, label)).toString("utf8"));
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(`${label} is invalid JSON`);
    throw error;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} is not a JSON object`);
  }
  return value;
}

async function optionalPrivateFile(pathname, label) {
  const info = await lstat(pathname).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!info) return null;
  assertPrivate(info, label);
  return readPrivateFile(pathname, label);
}

function equalBytes(left, right) {
  return left.length === right.length && timingSafeEqual(left, right);
}

async function writeWithoutOverwrite(pathname, bytes, label, openForWrite = open) {
  const partialPath = join(dirname(pathname), `.${basename(pathname)}.partial`);
  let existing = await optionalPrivateFile(pathname, label);
  let partial = await optionalPrivateFile(partialPath, `${label} partial copy`);

  if (existing && !equalBytes(existing, bytes)) {
    throw new Error(`${label} already exists with different bytes`);
  }
  if (partial && !equalBytes(partial, bytes)) {
    throw new Error(`${label} partial copy differs from the verified bytes`);
  }
  if (!existing) {
    if (!partial) {
      const handle = await openForWrite(partialPath, "wx", 0o600);
      try {
        await handle.writeFile(bytes);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await chmod(partialPath, 0o600);
      partial = await readPrivateFile(partialPath, `${label} staged copy`);
      if (!equalBytes(partial, bytes)) {
        throw new Error(`${label} staged copy differs from the verified bytes`);
      }
    }
    try {
      await link(partialPath, pathname);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    existing = await readPrivateFile(pathname, label);
    if (!equalBytes(existing, bytes)) {
      throw new Error(`${label} read-back differs from the verified bytes`);
    }
  }
  if (partial) await rm(partialPath);
  existing = await readPrivateFile(pathname, label);
  if (!equalBytes(existing, bytes)) {
    throw new Error(`${label} final read-back differs from the verified bytes`);
  }
}

function parseJson(bytes, label) {
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new Error(`${label} is invalid JSON`);
  }
}

function resolveEvidencePaths(launchConfigPath, runId) {
  if (typeof launchConfigPath !== "string" || !/^\//u.test(launchConfigPath) ||
      !UUID_V4.test(runId ?? "")) {
    throw new Error("Independent testplay evidence requires an absolute config path and valid run ID");
  }
  const launchPath = resolve(launchConfigPath);
  if (basename(launchPath) !== "launch.json" ||
      basename(dirname(launchPath)) !== ".tlsn-testplay") {
    throw new Error("Independent testplay evidence requires the canonical launch.json");
  }
  const evidenceDirectory = join(dirname(launchPath), "evidence", runId);
  return {
    launchPath,
    evidenceDirectory,
    independentRoot: join(evidenceDirectory, INDEPENDENT_DIRECTORY),
    preservationManifestPath: join(evidenceDirectory, PRESERVATION_MANIFEST),
  };
}

function isCompleteCandidate(candidate) {
  const present = new Set(candidate.files.map(({ name }) => name));
  return candidate.candidateManifestStatus === "PARSED" &&
    candidate.candidateStatus === COMPLETE_CANDIDATE_STATUS &&
    candidate.executionReceiptStatus === "CAPTURED" &&
    candidate.missingRequiredFiles.length === 0 &&
    candidate.unlistedFiles.length === 0 &&
    REQUIRED_CANDIDATE_FILES.every((name) => present.has(name)) &&
    PRESENTATION_ID.test(candidate.presentationId);
}

function assertCandidateDirectoryBinding(summary, candidate) {
  // The APP stores candidates under a hex SHA-256 directory. The signed
  // consume receipt uses the unpadded base64url encoding of the same digest.
  const digest = Buffer.from(candidate.presentationSha256, "base64url");
  if (digest.length !== 32 ||
      candidate.presentationId !== digest.toString("base64url") ||
      ![digest.toString("hex"), candidate.presentationId].includes(summary.presentationId) ||
      candidate.session.session_id !== candidate.result.attestation_session_id) {
    throw new Error("Preserved Complete candidate identity changed before independent observation");
  }
}

async function loadCompleteCandidates(paths, runId, expectedDeviceId) {
  const configInfo = await lstat(paths.launchPath);
  assertPrivate(configInfo, "testplay launch config");
  const manifestInfo = await lstat(paths.preservationManifestPath).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!manifestInfo) return [];
  assertPrivate(manifestInfo, "testplay preservation manifest");
  const persisted = await verifyPersistedTestplayEvidence({
    launchConfigPath: paths.launchPath,
    runId,
  });
  if (persisted.candidateCount === 0) return [];
  const preservationManifest = await readPrivateJson(
    paths.preservationManifestPath,
    "testplay preservation manifest",
  );
  if (preservationManifest.runId !== runId ||
      preservationManifest.preservationStatus !== "PRESERVED_UNVERIFIED" ||
      !Array.isArray(preservationManifest.candidates) ||
      preservationManifest.candidateCount !== preservationManifest.candidates.length) {
    throw new Error("Preserved candidate manifest does not match the independent-evidence run");
  }
  const complete = preservationManifest.candidates.filter(isCompleteCandidate);
  const candidates = [];
  for (const summary of complete) {
    const candidateDirectory = join(paths.evidenceDirectory, summary.presentationId);
    const candidate = await readReplayCandidate(candidateDirectory);
    assertCandidateDirectoryBinding(summary, candidate);
    if (!UUID_V4.test(candidate.result.canonical_user_id) ||
        !UUID_V4.test(candidate.proof.device_id) ||
        (expectedDeviceId && candidate.proof.device_id !== expectedDeviceId)) {
      throw new Error("Complete candidate owner/device IDs do not match the authenticated APP identity");
    }
    candidates.push({ summary, candidateDirectory, candidate });
  }
  return candidates;
}

export async function inspectTestplayCompleteCandidates({ launchConfigPath, runId } = {}) {
  const paths = resolveEvidencePaths(launchConfigPath, runId);
  const candidates = await loadCompleteCandidates(paths, runId);
  return {
    runId,
    completeCandidateCount: candidates.length,
  };
}

function candidateBinding(runId, candidate) {
  return {
    schemaVersion: 1,
    runId,
    presentationId: candidate.presentationId,
    sessionId: candidate.session.session_id,
    bindingSha256: sha256(Buffer.from(candidate.session.binding, "utf8")),
    presentationSha256: candidate.presentationSha256,
  };
}

function validateAuthenticatedUser(value, candidate) {
  const userId = value?.user_id ?? value?.id;
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      userId !== candidate.result.canonical_user_id ||
      (value.user_id !== undefined &&
        (value.authoritative !== true ||
         value.authority !== "supabase-authenticated-user")) ||
      (value.id !== undefined && value.is_anonymous !== false)) {
    throw new Error("Authenticated-user readback does not match the candidate Session and Result");
  }
}

function decodeDevicePublicKey(value) {
  if (typeof value !== "string") throw new Error("Device authority did not return a bytea public key");
  const hex = value.replace(/^\\x/iu, "");
  if (!/^[0-9a-f]{64}$/iu.test(hex)) {
    throw new Error("Device authority public key is not exactly 32 Ed25519 bytes");
  }
  return Buffer.from(hex, "hex");
}

function deviceIdentityFromRow(row, candidate, expectedDevicePublicKey = null) {
  if (!row || typeof row !== "object" || Array.isArray(row) ||
      row.canonical_user_id !== candidate.result.canonical_user_id ||
      row.device_id !== candidate.proof.device_id ||
      row.pubkey_algo !== "ed25519" ||
      row.revoked_at !== null) {
    throw new Error("Device authority readback does not match the active candidate owner/device");
  }
  const publicKey = decodeDevicePublicKey(row.device_pubkey);
  if (expectedDevicePublicKey &&
      !equalBytes(publicKey, Buffer.from(expectedDevicePublicKey, "base64url"))) {
    throw new Error("Device authority public key differs from the APP's registered device key");
  }
  // The APP emits padded Base64. Older candidates use unpadded Base64URL.
  // Round-trip strictly because Buffer.from also accepts mixed alphabets and whitespace.
  const signature = Buffer.from(candidate.proof.sig, "base64url");
  if (signature.length !== 64 ||
      (signature.toString("base64") !== candidate.proof.sig &&
       signature.toString("base64url") !== candidate.proof.sig)) {
    throw new Error("Candidate possession proof signature is not canonical Ed25519 data");
  }
  const publicKeyObject = createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, publicKey]),
    format: "der",
    type: "spki",
  });
  if (!verifySignature(null, candidate.signingBytes, publicKeyObject, signature)) {
    throw new Error("Device authority public key does not verify the candidate's possession proof");
  }
  return {
    authoritative: true,
    authority: "fusou-web-user-devices",
    canonical_user_id: row.canonical_user_id,
    device_id: row.device_id,
    device_public_key: publicKey.toString("base64url"),
    device_public_key_sha256: sha256(publicKey, "base64url"),
    revoked_at: null,
  };
}

function validateReplayObservation(value, candidate) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      value.schema_version !== 1 ||
      value.observation_type !== "tlsn-device-proof-replay-observation" ||
      value.observation_source !== "authenticated_web_read_only_observation" ||
      value.authority_observation_signed !== false ||
      value.status !== 409 || value.error !== "device_proof_replayed" ||
      value.session_id !== candidate.session.session_id ||
      value.device_id !== candidate.proof.device_id ||
      value.binding !== candidate.session.binding ||
      value.replay_digest !== candidate.proofDigest.toString("base64url") ||
      value.replay_digest_hex !== candidate.proofDigestHex ||
      value.stored_replay_digest_hex !== candidate.proofDigestHex ||
      value.consume_receipt_presentation_id !== candidate.presentationId) {
    throw new Error("Replay observation does not match the Complete candidate's proof and Session");
  }
  const encoded = value.response_body_base64url;
  if (typeof encoded !== "string" || !/^[A-Za-z0-9_-]+$/u.test(encoded)) {
    throw new Error("Replay observation response body is not canonical base64url");
  }
  const bodyBytes = Buffer.from(encoded, "base64url");
  if (bodyBytes.toString("base64url") !== encoded ||
      bodyBytes.length !== value.response_body_byte_length ||
      sha256(bodyBytes, "base64url") !== value.response_body_sha256 ||
      sha256(bodyBytes) !== value.response_body_sha256_hex) {
    throw new Error("Replay observation response body bytes or digest do not match");
  }
  const body = parseJson(bodyBytes, "replay observation response body");
  const stored = value.authority_observation;
  const expectedStored = {
    canonical_user_id: candidate.result.canonical_user_id,
    device_id: candidate.proof.device_id,
    proof_kind: "possession",
    proof_digest: candidate.proofDigestHex,
    session_id: candidate.proof.session_id,
    binding_sha256: sha256(Buffer.from(candidate.proof.binding_value, "utf8")),
    challenge_sha256: sha256(candidate.challengeBytes),
  };
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).sort().join(",") !== "error,stored_proof" ||
      body.error !== "device_proof_replayed" ||
      !stored || typeof stored !== "object" || Array.isArray(stored) ||
      Object.keys(stored).sort().join(",") !==
        "binding_sha256,canonical_user_id,challenge_sha256,consumed_at,device_id,proof_digest,proof_kind,session_id" ||
      JSON.stringify(body.stored_proof) !== JSON.stringify(stored) ||
      Object.entries(expectedStored).some(([field, expected]) => stored[field] !== expected) ||
      typeof stored.consumed_at !== "string" || !Number.isFinite(Date.parse(stored.consumed_at))) {
    throw new Error("Replay observation is not the matching stored-proof HTTP 409");
  }
}

function parseJsonBytes(value, label) {
  try {
    return Buffer.from(`${JSON.stringify(value, null, 2)}\n`, "utf8");
  } catch {
    throw new Error(`${label} could not be serialized`);
  }
}

function descriptor(name, bytes) {
  return { file: MATERIAL_FILES[name], sizeBytes: bytes.length, sha256: sha256(bytes) };
}

function bindingManifestBytes(runId, candidate, materialBytes) {
  const files = Object.fromEntries(Object.entries(MATERIAL_FILES).map(([name]) => [
    name,
    descriptor(name, materialBytes[name]),
  ]));
  return parseJsonBytes({
    ...candidateBinding(runId, candidate),
    files,
  }, "independent-evidence binding manifest");
}

async function independentCandidateDirectory(paths, presentationId, create) {
  if (!PRESENTATION_ID.test(presentationId)) {
    throw new Error("Independent-evidence Presentation ID is unsafe");
  }
  if (create) await ensurePrivateDirectory(paths.independentRoot, "independent evidence directory");
  const directory = join(paths.independentRoot, presentationId);
  if (create) await ensurePrivateDirectory(directory, "independent evidence capture directory");
  return directory;
}

function expectedCaptureEntries() {
  const files = [...MATERIAL_NAMES, ATTEMPT_FILE, BINDING_FILE];
  return new Set([...files, ...files.map((name) => `.${name}.partial`)]);
}

async function assertCaptureEntries(directory) {
  const expected = expectedCaptureEntries();
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isSymbolicLink() || !entry.isFile() || !expected.has(entry.name)) {
      throw new Error("Independent-evidence capture directory contains an unexpected entry");
    }
  }
}

async function readExistingMaterial(directory, name) {
  const pathname = join(directory, MATERIAL_FILES[name]);
  const bytes = await optionalPrivateFile(pathname, `independent ${name} material`);
  return bytes ? parseJson(bytes, `independent ${name} material`) : null;
}

async function saveOrReadMaterial(
  directory,
  name,
  candidate,
  observe,
  onStage,
  expectedDevicePublicKey,
  openForWrite,
) {
  const existing = await readExistingMaterial(directory, name);
  if (existing) {
    if (name === "authenticated_user") validateAuthenticatedUser(existing, candidate);
    else if (name === "device_identity") {
      const publicKeyBytes = Buffer.from(existing.device_public_key ?? "", "base64url");
      if (publicKeyBytes.toString("base64url") !== existing.device_public_key) {
        throw new Error("Saved device identity public key is not canonical base64url");
      }
      const expected = deviceIdentityFromRow({
        canonical_user_id: existing.canonical_user_id,
        device_id: existing.device_id,
        device_pubkey: publicKeyBytes.toString("hex"),
        pubkey_algo: "ed25519",
        revoked_at: existing.revoked_at,
      }, candidate, expectedDevicePublicKey);
      if (JSON.stringify(expected) !== JSON.stringify(existing)) {
        throw new Error("Saved device identity is not a canonical authoritative readback");
      }
    }
    return parseJsonBytes(existing, `independent ${name} material`);
  }
  const observed = await observe();
  onStage(name + "_validate");
  let material;
  if (name === "authenticated_user") {
    validateAuthenticatedUser(observed, candidate);
    material = {
      authoritative: true,
      authority: "supabase-authenticated-user",
      user_id: observed.user_id ?? observed.id,
    };
  } else {
    if (!Array.isArray(observed) || observed.length !== 1) {
      throw new Error("Device authority readback did not return exactly one owner/device row");
    }
    material = deviceIdentityFromRow(observed[0], candidate, expectedDevicePublicKey);
  }
  onStage(name + "_save");
  const bytes = parseJsonBytes(material, `independent ${name} material`);
  await writeWithoutOverwrite(
    join(directory, MATERIAL_FILES[name]),
    bytes,
    `independent ${name} material`,
    openForWrite,
  );
  return bytes;
}

async function readAttemptMarker(directory, runId, candidate) {
  const pathname = join(directory, ATTEMPT_FILE);
  const bytes = await optionalPrivateFile(pathname, "replay observation attempt marker");
  if (!bytes) return null;
  const marker = parseJson(bytes, "replay observation attempt marker");
  if (marker.schemaVersion !== 1 || marker.runId !== runId ||
      marker.presentationId !== candidate.presentationId ||
      marker.sessionId !== candidate.session.session_id ||
      marker.bindingSha256 !== sha256(Buffer.from(candidate.session.binding, "utf8")) ||
      marker.presentationSha256 !== candidate.presentationSha256 ||
      typeof marker.attemptedAt !== "string" || !Number.isFinite(Date.parse(marker.attemptedAt))) {
    throw new Error("Replay observation attempt marker does not match this capture");
  }
  return bytes;
}

async function saveOrReadReplay(
  directory,
  runId,
  candidateDirectory,
  candidate,
  accessToken,
  replayCollector,
  fetcher,
  openForWrite,
) {
  const replayPath = join(directory, MATERIAL_FILES.replay);
  const existing = await readExistingMaterial(directory, "replay");
  const marker = await readAttemptMarker(directory, runId, candidate);
  if (existing) {
    if (!marker) throw new Error("Saved replay material has no matching one-shot attempt marker");
    validateReplayObservation(existing, candidate);
    return parseJsonBytes(existing, "independent replay material");
  }
  if (marker) {
    throw new Error("Replay observation was already attempted; refusing a duplicate request");
  }
  const attempt = parseJsonBytes({
    ...candidateBinding(runId, candidate),
    attemptedAt: new Date().toISOString(),
  }, "replay observation attempt marker");
  await writeWithoutOverwrite(
    join(directory, ATTEMPT_FILE),
    attempt,
    "replay observation attempt marker",
    openForWrite,
  );
  let observation;
  try {
    observation = await replayCollector(
      candidateDirectory,
      REPLAY_ENDPOINT,
      accessToken,
      fetcher,
    );
  } catch (error) {
    const status = /^replay observation requires HTTP 409; received ([1-5][0-9]{2})$/u.exec(error?.message)?.[1];
    if (error?.message === "HTTP 409 is not the expected stored-proof replay rejection" ||
        error?.message === "HTTP 409 stored proof does not match this candidate's user/device/session/proof") {
      throw error;
    }
    if (status) throw new Error(`Replay observation failed (HTTP ${status})`);
    throw new Error("Replay observation failed; the one-shot attempt is retained and will not be retried");
  }
  validateReplayObservation(observation, candidate);
  const bytes = parseJsonBytes(observation, "independent replay material");
  await writeWithoutOverwrite(replayPath, bytes, "independent replay material", openForWrite);
  return bytes;
}

async function verifyIndependentCapture(directory, runId, candidate) {
  await assertCaptureEntries(directory);
  const expectedNames = [...MATERIAL_NAMES, ATTEMPT_FILE, BINDING_FILE].sort();
  const names = (await readdir(directory)).sort();
  if (JSON.stringify(names) !== JSON.stringify(expectedNames)) {
    throw new Error("Independent evidence capture has missing or unexpected files");
  }
  const materialBytes = {};
  const materialValues = {};
  for (const [name, file] of Object.entries(MATERIAL_FILES)) {
    materialBytes[name] = await readPrivateFile(join(directory, file), `independent ${name} material`);
    materialValues[name] = parseJson(materialBytes[name], `independent ${name} material`);
  }
  validateAuthenticatedUser(materialValues.authenticated_user, candidate);
  const device = materialValues.device_identity;
  const publicKeyBytes = Buffer.from(device.device_public_key ?? "", "base64url");
  if (publicKeyBytes.toString("base64url") !== device.device_public_key) {
    throw new Error("Saved device identity public key is not canonical base64url");
  }
  const canonicalDevice = deviceIdentityFromRow({
    canonical_user_id: device.canonical_user_id,
    device_id: device.device_id,
    device_pubkey: publicKeyBytes.toString("hex"),
    pubkey_algo: "ed25519",
    revoked_at: device.revoked_at,
  }, candidate);
  if (JSON.stringify(canonicalDevice) !== JSON.stringify(device)) {
    throw new Error("Saved device identity material is not canonical");
  }
  validateReplayObservation(materialValues.replay, candidate);
  await readAttemptMarker(directory, runId, candidate);

  const bindingManifest = await readPrivateJson(
    join(directory, BINDING_FILE),
    "independent-evidence binding manifest",
  );
  const expectedBinding = candidateBinding(runId, candidate);
  for (const [field, expected] of Object.entries(expectedBinding)) {
    if (bindingManifest[field] !== expected) {
      throw new Error("Independent evidence is bound to a different candidate context");
    }
  }
  if (!bindingManifest.files || typeof bindingManifest.files !== "object" ||
      Array.isArray(bindingManifest.files) ||
      Object.keys(bindingManifest.files).sort().join(",") !==
        Object.keys(MATERIAL_FILES).sort().join(",")) {
    throw new Error("Independent evidence binding manifest has an invalid material inventory");
  }
  for (const [name, bytes] of Object.entries(materialBytes)) {
    const actual = bindingManifest.files[name];
    if (actual.file !== MATERIAL_FILES[name] ||
        actual.sizeBytes !== bytes.length ||
        actual.sha256 !== sha256(bytes)) {
      throw new Error(`Independent evidence binding digest mismatch: ${name}`);
    }
  }
  return materialBytes;
}

async function collectOneCandidate({
  paths,
  runId,
  candidateDirectory,
  directoryId,
  candidate,
  accessToken,
  readAuthenticatedUser,
  readDeviceRows,
  expectedDevicePublicKey,
  replayCollector,
  fetcher,
  openForWrite,
  onStage,
}) {
  const directory = await independentCandidateDirectory(paths, directoryId, true);
  await assertCaptureEntries(directory);
  const existingManifest = await optionalPrivateFile(
    join(directory, BINDING_FILE),
    "independent-evidence binding manifest",
  );
  if (existingManifest) {
    return verifyIndependentCapture(directory, runId, candidate);
  }

  onStage("authenticated_user_read");
  const authBytes = await saveOrReadMaterial(
    directory,
    "authenticated_user",
    candidate,
    () => readAuthenticatedUser(accessToken, candidate.result.canonical_user_id),
    onStage,
    null,
    openForWrite,
  );
  onStage("device_identity_read");
  const deviceBytes = await saveOrReadMaterial(
    directory,
    "device_identity",
    candidate,
    () => readDeviceRows(accessToken, {
      canonicalUserId: candidate.result.canonical_user_id,
      deviceId: candidate.proof.device_id,
    }),
    onStage,
    expectedDevicePublicKey,
    openForWrite,
  );
  onStage("replay_observation");
  const replayBytes = await saveOrReadReplay(
    directory,
    runId,
    candidateDirectory,
    candidate,
    accessToken,
    replayCollector,
    fetcher,
    openForWrite,
  );
  const materialBytes = {
    authenticated_user: authBytes,
    device_identity: deviceBytes,
    replay: replayBytes,
  };
  onStage("manifest_save");
  const manifestBytes = bindingManifestBytes(runId, candidate, materialBytes);
  await writeWithoutOverwrite(
    join(directory, BINDING_FILE),
    manifestBytes,
    "independent-evidence binding manifest",
    openForWrite,
  );
  return materialBytes;
}

export async function collectTestplayIndependentEvidence({
  launchConfigPath,
  runId,
  accessToken,
  expectedDeviceId,
  readAuthenticatedUser,
  readDeviceRows,
  expectedDevicePublicKey,
  replayCollector = collectReplayObservation,
  fetcher = fetch,
  openForWrite = open,
  onStage = () => {},
} = {}) {
  onStage("candidate_read");
  const paths = resolveEvidencePaths(launchConfigPath, runId);
  const candidates = await loadCompleteCandidates(paths, runId, expectedDeviceId);
  if (candidates.length === 0) {
    return { state: "NO_COMPLETE_CANDIDATES", runId, candidateCount: 0 };
  }
  if (typeof accessToken !== "string" || !accessToken ||
      typeof expectedDeviceId !== "string" || !UUID_V4.test(expectedDeviceId) ||
      typeof expectedDevicePublicKey !== "string" ||
      typeof readAuthenticatedUser !== "function" ||
      typeof readDeviceRows !== "function" ||
      typeof replayCollector !== "function" ||
      typeof fetcher !== "function") {
    throw new Error("Independent evidence collection dependencies are incomplete");
  }
  const expectedPublicKey = Buffer.from(expectedDevicePublicKey, "base64url");
  if (expectedPublicKey.length !== 32 ||
      expectedPublicKey.toString("base64url") !== expectedDevicePublicKey) {
    throw new Error("Independent evidence collection requires the canonical APP device public key");
  }
  for (const { summary, candidateDirectory, candidate } of candidates) {
    await collectOneCandidate({
      paths,
      runId,
      candidateDirectory,
      directoryId: summary.presentationId,
      candidate,
      accessToken,
      readAuthenticatedUser,
      readDeviceRows,
      expectedDevicePublicKey,
      replayCollector,
      fetcher,
      openForWrite,
      onStage,
    });
  }
  onStage("material_readback");
  const readback = await verifyTestplayIndependentEvidence({
    launchConfigPath: paths.launchPath,
    runId,
  });
  return {
    state: "TESTPLAY_INDEPENDENT_EVIDENCE_SAVED",
    runId,
    candidateCount: readback.candidateCount,
    materialCount: readback.materialCount,
  };
}

export async function verifyTestplayIndependentEvidence({
  launchConfigPath,
  runId,
} = {}) {
  const paths = resolveEvidencePaths(launchConfigPath, runId);
  const preservationInfo = await lstat(paths.preservationManifestPath).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!preservationInfo) {
    return { state: "NO_CANDIDATE_ARTIFACTS", runId, candidateCount: 0, materialCount: 0 };
  }
  const preservation = await verifyPersistedTestplayEvidence({
    launchConfigPath: paths.launchPath,
    runId,
  });
  const preservationManifest = await readPrivateJson(
    paths.preservationManifestPath,
    "testplay preservation manifest",
  );
  const complete = preservationManifest.candidates.filter(isCompleteCandidate);
  const independentInfo = await lstat(paths.independentRoot).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (complete.length === 0) {
    if (independentInfo) {
      await ensurePrivateDirectory(paths.independentRoot, "independent evidence directory");
      if ((await readdir(paths.independentRoot)).length !== 0) {
        throw new Error("Independent evidence exists without a Complete candidate");
      }
    }
    return {
      state: "NO_COMPLETE_CANDIDATES",
      runId,
      candidateCount: 0,
      materialCount: 0,
    };
  }
  if (!independentInfo) {
    throw new Error("Complete candidate independent materials are missing");
  }
  await ensurePrivateDirectory(paths.independentRoot, "independent evidence directory");
  const expectedIds = new Set(complete.map(({ presentationId }) => presentationId));
  const actualIds = await readdir(paths.independentRoot);
  if (actualIds.length !== expectedIds.size ||
      actualIds.some((presentationId) => !expectedIds.has(presentationId))) {
    throw new Error("Independent evidence directory does not exactly match this run's Complete candidates");
  }

  for (const summary of complete) {
    const candidateDirectory = join(paths.evidenceDirectory, summary.presentationId);
    const candidate = await readReplayCandidate(candidateDirectory);
    assertCandidateDirectoryBinding(summary, candidate);
    const directory = await independentCandidateDirectory(paths, summary.presentationId, false);
    const directoryInfo = await lstat(directory);
    assertPrivate(directoryInfo, "independent evidence capture directory", true);
    if (await realpath(directory) !== directory) {
      throw new Error("Independent evidence capture path contains a symlink");
    }
    await verifyIndependentCapture(directory, runId, candidate);
  }
  return {
    state: "TESTPLAY_INDEPENDENT_EVIDENCE_READBACK_VERIFIED",
    runId,
    candidateCount: preservation.candidateCount,
    materialCount: complete.length * Object.keys(MATERIAL_FILES).length,
    materials: {
      authenticatedUserCount: complete.length,
      registeredDeviceCount: complete.length,
      replayHttp409Count: complete.length,
    },
  };
}
