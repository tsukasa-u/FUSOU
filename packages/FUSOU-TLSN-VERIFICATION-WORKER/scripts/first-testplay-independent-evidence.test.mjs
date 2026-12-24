import assert from "node:assert/strict";
import {
  createHash,
  generateKeyPairSync,
  sign,
} from "node:crypto";
import {
  chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";

import { tlsnDeviceProofSigningBytes } from "../src/device-proof-framing.ts";
import {
  collectTestplayIndependentEvidence,
  verifyTestplayIndependentEvidence,
} from "./first-testplay-independent-evidence.mjs";
import {
  persistTestplayEvidence,
  verifyPersistedTestplayEvidence,
} from "./first-testplay-evidence.mjs";

const runId = "00000000-0000-4000-8000-000000000701";
const userId = "10000000-0000-4000-8000-000000000701";
const deviceId = "20000000-0000-4000-8000-000000000701";
const hash = (bytes, encoding = "hex") =>
  createHash("sha256").update(bytes).digest(encoding);

function jsonBytes(value) {
  return Buffer.from(JSON.stringify(value));
}

function replayMaterial(candidate, overrides = {}) {
  const storedProof = {
    canonical_user_id: userId,
    device_id: deviceId,
    proof_kind: "possession",
    proof_digest: candidate.proofDigest,
    session_id: candidate.sessionId,
    binding_sha256: hash(Buffer.from(candidate.binding)),
    challenge_sha256: hash(candidate.challenge),
    consumed_at: "2026-12-05T12:00:00.000Z",
    ...overrides,
  };
  const bodyBytes = jsonBytes({
    error: "device_proof_replayed",
    stored_proof: storedProof,
  });
  return {
    schema_version: 1,
    observation_type: "tlsn-device-proof-replay-observation",
    observation_source: "authenticated_web_read_only_observation",
    authority_observation_signed: false,
    status: 409,
    error: "device_proof_replayed",
    session_id: candidate.sessionId,
    device_id: deviceId,
    binding: candidate.binding,
    replay_digest: Buffer.from(candidate.proofDigest, "hex").toString("base64url"),
    replay_digest_hex: candidate.proofDigest,
    stored_replay_digest_hex: storedProof.proof_digest,
    consume_receipt_presentation_id: candidate.presentationId,
    response_body_base64url: bodyBytes.toString("base64url"),
    response_body_byte_length: bodyBytes.length,
    response_body_sha256: hash(bodyBytes, "base64url"),
    response_body_sha256_hex: hash(bodyBytes),
    authority_observation: storedProof,
  };
}

async function createCandidate(fixture, keyPair, index, { incomplete = false, directoryFormat = "base64url", signatureEncoding = "base64url", corrupt = false, suffix = "" } = {}) {
  const presentation = Buffer.from(`synthetic presentation ${index}`);
  const presentationId = hash(presentation, "base64url");
  const sessionId = `30000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
  const challenge = Buffer.alloc(32, index + 10);
  const binding = `synthetic-independent-binding-${index}`;
  const session = {
    session_id: sessionId,
    device_id: deviceId,
    canonical_user_id: userId,
    binding,
    device_challenge: challenge.toString("base64url"),
  };
  const proofInput = {
    device_id: deviceId,
    session_id: sessionId,
    binding_value: binding,
    challenge: session.device_challenge,
  };
  const signingBytes = tlsnDeviceProofSigningBytes(proofInput, challenge);
  const bytes = sign(null, signingBytes, keyPair.privateKey);
  if (corrupt) bytes[0] ^= 1;
  const signature = bytes.toString(signatureEncoding) + suffix;
  const proofDigest = hash(signingBytes);
  const proof = {
    ...proofInput,
    sig: signature,
    message_sha256_hex: proofDigest,
    replay_digest_hex: proofDigest,
  };
  const result = {
    attestation_session_id: sessionId,
    device_id: deviceId,
    canonical_user_id: userId,
    binding_value: binding,
    device_challenge: session.device_challenge,
  };
  const consumeReceipt = {
    session_id: sessionId,
    device_id: deviceId,
    canonical_user_id: userId,
    binding_value: binding,
    presentation_id: presentationId,
  };
  const exactResult = {
    verified: true,
    result,
    consume_receipt: consumeReceipt,
    device_replay_digest_hex: proofDigest,
  };
  const exactResultBytes = jsonBytes(exactResult);
  const resultBytes = jsonBytes(result);
  const executionReceipt = Buffer.from(`execution receipt ${index}`);
  const artifacts = new Map([
    ["candidate-identity.json", jsonBytes({ identity: "fixture" })],
    ["capture-provenance.json", jsonBytes({ provenance: "fixture" })],
    ["consume-receipt.json", jsonBytes(consumeReceipt)],
    ["device-authentication.json", jsonBytes({ authentication: "fixture" })],
    ["device-identity.json", jsonBytes({ identity: "fixture" })],
    ["metadata.json", jsonBytes({ metadata: "fixture" })],
    ["possession-proof.json", jsonBytes(proof)],
    ["presentation.bin", presentation],
    ["result-exact.bin", exactResultBytes],
    ["result.json", resultBytes],
    ["runtime-config-envelope.json", jsonBytes({ runtime: "fixture" })],
    ["runtime-origin-inventory.json", jsonBytes({ inventory: "fixture" })],
    ["runtime-result-registry-envelope.json", jsonBytes({ registry: "fixture" })],
    ["runtime-result-registry.json", jsonBytes({ registry: "fixture" })],
    ["runtime-security-registry-set.json", jsonBytes({ registries: "fixture" })],
    ["runtime-target-approval.json", jsonBytes({ target: "fixture" })],
    ["runtime-worker-reference.json", jsonBytes({ worker: "fixture" })],
    ["session.json", jsonBytes(session)],
    ["verifier-execution-receipt-header.txt", Buffer.from(executionReceipt.toString("base64url"))],
    ["worker-health.json", jsonBytes({ healthy: true })],
    ["worker-verification.json", exactResultBytes],
  ]);
  if (!incomplete) artifacts.set("verifier-execution-receipt.bin", executionReceipt);

  const manifest = {
    schema_version: 2,
    scope: "fusou-tlsn-human-test-play-candidate",
    synthetic_fixture: false,
    capture_provenance: "production-proxy-capture",
    candidate_status: incomplete
      ? "INCOMPLETE_MISSING_EXECUTION_RECEIPT"
      : "CAPTURED_PENDING_OFFLINE_VERIFICATION",
    verifier_execution_receipt_status: incomplete ? "MISSING" : "CAPTURED",
    presentation_sha256: hash(presentation, "base64url"),
    exact_result_sha256: hash(exactResultBytes, "base64url"),
    verifier_execution_receipt_sha256: incomplete
      ? null
      : hash(executionReceipt, "base64url"),
    artifacts: Object.fromEntries([...artifacts].map(([name, bytes]) => [
      name,
      { size_bytes: bytes.length, sha256: hash(bytes, "base64url") },
    ])),
  };
  const candidateManifest = jsonBytes(manifest);
  const directoryId = hash(presentation, directoryFormat);
  const candidateDirectory = join(fixture.artifactRoot, directoryId);
  await mkdir(candidateDirectory, { mode: 0o700 });
  for (const [name, bytes] of artifacts) {
    await writeFile(join(candidateDirectory, name), bytes, { mode: 0o600 });
  }
  await writeFile(
    join(candidateDirectory, "candidate-manifest.json"),
    candidateManifest,
    { mode: 0o600 },
  );
  return {
    candidateDirectory,
    directoryId,
    candidateManifest,
    presentationId,
    sessionId,
    binding,
    challenge,
    proofDigest,
    proof,
    artifacts,
    publicKey: keyPair.publicKey.export({ format: "der", type: "spki" }).subarray(-32),
  };
}

async function createFixture(t, candidates = []) {
  const root = await mkdtemp(join(tmpdir(), "fusou-independent-evidence-"));
  await chmod(root, 0o700);
  const configDirectory = join(root, ".tlsn-testplay");
  await mkdir(configDirectory, { mode: 0o700 });
  const launchConfigPath = join(configDirectory, "launch.json");
  await writeFile(launchConfigPath, '{"schemaVersion":1}\n', { mode: 0o600 });
  const profileDirectory = join(root, "profile");
  await mkdir(profileDirectory, { mode: 0o700 });
  const artifactRoot = join(profileDirectory, "tlsn-artifacts");
  if (candidates.length > 0) await mkdir(artifactRoot, { mode: 0o700 });
  const keyPair = generateKeyPairSync("ed25519");
  const candidateData = [];
  for (const [index, options] of candidates.entries()) {
    candidateData.push(await createCandidate(rootAndKeys(), keyPair, index + 1, options));
  }
  t.after(() => rm(root, { recursive: true, force: true }));
  return {
    root,
    configDirectory,
    launchConfigPath,
    profileDirectory,
    artifactRoot,
    candidates: candidateData,
    keyPair,
  };

  function rootAndKeys() {
    return { artifactRoot, keyPair };
  }
}

function fakeAuthorities(fixture, {
  replayResult,
  onReplay,
  onStage,
  openForWrite,
} = {}) {
  const replayCalls = [];
  const candidates = new Map(fixture.candidates.map((candidate) => [
    basename(candidate.candidateDirectory),
    candidate,
  ]));
  return {
    replayCalls,
    async collect() {
      return collectTestplayIndependentEvidence({
        launchConfigPath: fixture.launchConfigPath,
        runId,
        onStage,
        accessToken: "fixture-owner-access-token",
        expectedDeviceId: deviceId,
        expectedDevicePublicKey: fixture.candidates[0]?.publicKey.toString("base64url"),
        readAuthenticatedUser: async (_accessToken, requestedUserId) => ({
          id: requestedUserId,
          is_anonymous: false,
        }),
        readDeviceRows: async (_accessToken, { canonicalUserId, deviceId: requestedDeviceId }) => [{
          canonical_user_id: canonicalUserId,
          device_id: requestedDeviceId,
          device_pubkey: `\\x${fixture.candidates[0].publicKey.toString("hex")}`,
          pubkey_algo: "ed25519",
          revoked_at: null,
        }],
        async replayCollector(candidateDirectory, endpoint, accessToken) {
          replayCalls.push({ candidateDirectory, endpoint, accessToken });
          onReplay?.();
          const candidate = candidates.get(basename(candidateDirectory));
          return replayResult
            ? replayResult(candidate)
            : replayMaterial(candidate);
        },
        openForWrite,
      });
    },
  };
}

test("saves all three independent materials and reads them after Auth cleanup and profile removal", async (t) => {
  const fixture = await createFixture(t, [{}]);
  const { candidateManifest } = fixture.candidates[0];
  await persistTestplayEvidence({
    launchConfigPath: fixture.launchConfigPath,
    profileDirectory: fixture.profileDirectory,
    runId,
  });
  const authorities = fakeAuthorities(fixture);
  const result = await authorities.collect();
  assert.equal(result.state, "TESTPLAY_INDEPENDENT_EVIDENCE_SAVED");
  assert.equal(result.materialCount, 3);
  assert.equal(authorities.replayCalls.length, 1);
  assert.equal(authorities.replayCalls[0].accessToken, "fixture-owner-access-token");

  const evidenceDirectory = join(fixture.configDirectory, "evidence", runId);
  const independentDirectory = join(evidenceDirectory, "independent", fixture.candidates[0].presentationId);
  assert.deepEqual((await readdir(independentDirectory)).sort(), [
    "authenticated_user.json",
    "device_identity.json",
    "independent-evidence-manifest.json",
    "replay-observation-attempt.json",
    "replay.json",
  ]);
  for (const entry of await readdir(independentDirectory)) {
    assert.equal((await stat(join(independentDirectory, entry))).mode & 0o777, 0o600);
  }
  assert.deepEqual(
    await readFile(join(evidenceDirectory, fixture.candidates[0].presentationId, "candidate-manifest.json")),
    candidateManifest,
  );
  assert.equal((await persistTestplayEvidence({
    launchConfigPath: fixture.launchConfigPath,
    profileDirectory: fixture.profileDirectory,
    runId,
  })).state, "TESTPLAY_EVIDENCE_ALREADY_PRESERVED");

  await rm(fixture.profileDirectory, { recursive: true });
  const candidateReadback = await verifyPersistedTestplayEvidence({
    launchConfigPath: fixture.launchConfigPath,
    runId,
  });
  assert.equal(candidateReadback.state, "TESTPLAY_EVIDENCE_READBACK_VERIFIED");
  const readback = await verifyTestplayIndependentEvidence({
    launchConfigPath: fixture.launchConfigPath,
    runId,
  });
  assert.equal(readback.state, "TESTPLAY_INDEPENDENT_EVIDENCE_READBACK_VERIFIED");
  assert.equal(readback.materialCount, 3);
  assert.deepEqual(readback.materials, {
    authenticatedUserCount: 1, registeredDeviceCount: 1, replayHttp409Count: 1,
  });
  assert.equal(authorities.replayCalls.length, 1);
});

test("candidate-free and incomplete runs do not create sidecars or issue observations", async (t) => {
  const empty = await createFixture(t);
  const emptyAuthorities = fakeAuthorities(empty);
  assert.equal((await emptyAuthorities.collect()).state, "NO_COMPLETE_CANDIDATES");
  assert.equal(emptyAuthorities.replayCalls.length, 0);
  await assert.rejects(lstat(join(empty.configDirectory, "evidence")), { code: "ENOENT" });

  const incomplete = await createFixture(t, [{ incomplete: true }]);
  await persistTestplayEvidence({
    launchConfigPath: incomplete.launchConfigPath,
    profileDirectory: incomplete.profileDirectory,
    runId,
  });
  const incompleteAuthorities = fakeAuthorities(incomplete);
  assert.equal((await incompleteAuthorities.collect()).state, "NO_COMPLETE_CANDIDATES");
  assert.equal(incompleteAuthorities.replayCalls.length, 0);
  await assert.rejects(
    lstat(join(incomplete.configDirectory, "evidence", runId, "independent")),
    { code: "ENOENT" },
  );
});

test("real APP hexadecimal candidate directories retain canonical receipt IDs in independent materials", async (t) => {
  const fixture = await createFixture(t, [{ directoryFormat: "hex", signatureEncoding: "base64" }]);
  const [candidate] = fixture.candidates;
  await persistTestplayEvidence({
    launchConfigPath: fixture.launchConfigPath, profileDirectory: fixture.profileDirectory, runId,
  });
  const authorities = fakeAuthorities(fixture);
  assert.equal((await authorities.collect()).materialCount, 3);
  const root = join(fixture.configDirectory, "evidence", runId, "independent");
  assert.deepEqual(await readdir(root), [candidate.directoryId]);
  const manifest = JSON.parse(await readFile(join(root, candidate.directoryId, "independent-evidence-manifest.json")));
  assert.equal(manifest.presentationId, candidate.presentationId);
  assert.notEqual(manifest.presentationId, candidate.directoryId);
  assert.equal((await verifyTestplayIndependentEvidence({
    launchConfigPath: fixture.launchConfigPath, runId,
  })).state, "TESTPLAY_INDEPENDENT_EVIDENCE_READBACK_VERIFIED");
  assert.equal(authorities.replayCalls.length, 1);
});

test("a different hexadecimal candidate directory is rejected before independent authority access", async (t) => {
  const fixture = await createFixture(t, [{ directoryFormat: "hex" }]);
  const [candidate] = fixture.candidates;
  const wrong = join(fixture.artifactRoot, "f".repeat(64));
  await mkdir(wrong, { mode: 0o700 });
  for (const name of await readdir(candidate.candidateDirectory)) {
    await writeFile(join(wrong, name), await readFile(join(candidate.candidateDirectory, name)), { mode: 0o600 });
  }
  await rm(candidate.candidateDirectory, { recursive: true });
  await persistTestplayEvidence({ launchConfigPath: fixture.launchConfigPath, profileDirectory: fixture.profileDirectory, runId });
  const authorities = fakeAuthorities(fixture);
  await assert.rejects(authorities.collect(), /candidate identity changed/);
  assert.equal(authorities.replayCalls.length, 0);
});

test("multiple Complete candidates retain separate capture-bound material directories", async (t) => {
  const fixture = await createFixture(t, [{}, {}]);
  await persistTestplayEvidence({
    launchConfigPath: fixture.launchConfigPath,
    profileDirectory: fixture.profileDirectory,
    runId,
  });
  const authorities = fakeAuthorities(fixture);
  const collected = await authorities.collect();
  assert.equal(collected.materialCount, 6);
  assert.equal(authorities.replayCalls.length, 2);
  const root = join(fixture.configDirectory, "evidence", runId, "independent");
  assert.deepEqual((await readdir(root)).sort(), fixture.candidates.map((candidate) =>
    candidate.presentationId).sort());
  for (const candidate of fixture.candidates) {
    const directory = join(root, candidate.presentationId);
    const manifest = JSON.parse(await readFile(join(directory, "independent-evidence-manifest.json"), "utf8"));
    assert.equal(manifest.runId, runId);
    assert.equal(manifest.presentationId, candidate.presentationId);
    assert.equal(manifest.sessionId, candidate.sessionId);
    assert.equal(manifest.bindingSha256, hash(Buffer.from(candidate.binding)));
  }
});

test("a replay observation for another owner, device, session, or proof is retained but never retried", async (t) => {
  const mismatches = [
    { canonical_user_id: "99999999-9999-4999-8999-999999999999" },
    { device_id: "99999999-9999-4999-8999-999999999999" },
    { session_id: "99999999-9999-4999-8999-999999999999" },
    { proof_digest: "f".repeat(64) },
  ];
  for (const [index, mismatch] of mismatches.entries()) {
    const fixture = await createFixture(t, [{}]);
    await persistTestplayEvidence({
      launchConfigPath: fixture.launchConfigPath,
      profileDirectory: fixture.profileDirectory,
      runId,
    });
    const authorities = fakeAuthorities(fixture, {
      replayResult: (candidate) => replayMaterial(candidate, mismatch),
    });
    await assert.rejects(
      authorities.collect(),
      /Replay observation (?:does not match|is not the matching stored-proof)/u,
    );
    await assert.rejects(authorities.collect(), /already attempted/u);
    assert.equal(authorities.replayCalls.length, 1, `mismatch case ${index} must be one-shot`);
  }
});

test("a timed-out replay observation keeps the attempt marker and is not resent", async (t) => {
  const fixture = await createFixture(t, [{}]);
  await persistTestplayEvidence({
    launchConfigPath: fixture.launchConfigPath,
    profileDirectory: fixture.profileDirectory,
    runId,
  });
  const authorities = fakeAuthorities(fixture, {
    replayResult: async () => { throw new Error("synthetic request timeout"); },
  });
  await assert.rejects(authorities.collect(), /one-shot attempt is retained/u);
  await assert.rejects(authorities.collect(), /already attempted/u);
  assert.equal(authorities.replayCalls.length, 1);
});

test("a storage failure preserves the source candidate and leaves no success manifest", async (t) => {
  const fixture = await createFixture(t, [{}]);
  await persistTestplayEvidence({
    launchConfigPath: fixture.launchConfigPath,
    profileDirectory: fixture.profileDirectory,
    runId,
  });
  const candidate = fixture.candidates[0];
  const authorities = fakeAuthorities(fixture, {
    async openForWrite(pathname, flags, mode) {
      if (pathname.endsWith(".authenticated_user.json.partial")) {
        throw new Error("synthetic independent-material write failure");
      }
      const { open } = await import("node:fs/promises");
      return open(pathname, flags, mode);
    },
  });
  await assert.rejects(authorities.collect(), /synthetic independent-material write failure/u);
  assert.deepEqual(
    await readFile(join(candidate.candidateDirectory, "candidate-manifest.json")),
    candidate.candidateManifest,
  );
  const independentRoot = join(fixture.configDirectory, "evidence", runId, "independent");
  assert.deepEqual(await readdir(independentRoot), [candidate.presentationId]);
  await assert.rejects(
    lstat(join(independentRoot, candidate.presentationId, "independent-evidence-manifest.json")),
    { code: "ENOENT" },
  );
});

test("a corrupted standard Base64 APP signature fails at device validation before replay", async (t) => {
  const fixture = await createFixture(t, [{ signatureEncoding: "base64", corrupt: true }]);
  await persistTestplayEvidence({
    launchConfigPath: fixture.launchConfigPath, profileDirectory: fixture.profileDirectory, runId,
  });
  const stages = [];
  const authorities = fakeAuthorities(fixture, { onStage: stage => stages.push(stage) });
  await assert.rejects(authorities.collect(), /does not verify the candidate's possession proof/u);
  assert.equal(stages.at(-1), "device_identity_validate");
  assert.equal(authorities.replayCalls.length, 0);
});

test("a noncanonical APP signature cannot be normalized into a valid proof", async (t) => {
  const fixture = await createFixture(t, [{ signatureEncoding: "base64", suffix: "=" }]);
  await persistTestplayEvidence({
    launchConfigPath: fixture.launchConfigPath, profileDirectory: fixture.profileDirectory, runId,
  });
  const authorities = fakeAuthorities(fixture);
  await assert.rejects(authorities.collect(), /not canonical Ed25519/u);
  assert.equal(authorities.replayCalls.length, 0);
});
