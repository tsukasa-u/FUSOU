import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { assertRuntimeConfigReleaseScope } from "./first-testplay-refresh.mjs";
import { assertReleaseEvidenceIdentity, assertTestplayReleaseComposition, selectTestplayRelease, signTestplayReleaseComposition, verifyConfiguredTestplayRelease, verifyTestplayReleaseComposition, withIdleTestplayRelease, withTestplayReleaseLock } from "./testplay-release-composition.mjs";

test("cross-revision release approval binds the Worker and both executables", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "fusou-release-composition-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const keys = generateKeyPairSync("ed25519");
  const pin = {
    keyId: "fixture-approval-key",
    publicKeySpki: keys.publicKey.export({ type: "spki", format: "der" }).toString("base64url"),
    manifestUrl: "https://fixture.example/tlsn/runtime-config/v2/manifest.json",
  };
  const worker = {
    source_sha: "a109fd4c26ee83b2d4d9a231c4ccbbb867f859f6",
    wasm_sha256: createHash("sha256").update("approved WASM").digest("base64url"),
    operator_record_sha256: createHash("sha256").update("approved operator record").digest("base64url"),
  };
  const context = {
    deployment_method: "operator-wrangler-v2",
    git_commit_sha: worker.source_sha,
    candidate_validation: { worker_wasm_sha256: worker.wasm_sha256 },
    operator_record_sha256: worker.operator_record_sha256,
  };
  const release = {
    schema_version: 1, scope: "fusou-testplay-release-composition-v1",
    authority_key_id: pin.keyId, manifest_url: pin.manifestUrl, worker,
  };
  const launch = { schemaVersion: 1 };
  for (const role of ["app", "notary"]) {
    const executable = Buffer.from(`${role} fixture`);
    const binarySha256 = createHash("sha256").update(executable).digest("hex");
    release[role] = {
      source_sha: "a".repeat(40),
      binary_sha256: binarySha256,
      evidence_sha256: createHash("sha256").update(`${role} evidence`).digest("hex"),
    };
    launch[role] = { binary: role, binarySha256 };
    await writeFile(join(root, role), executable, { mode: 0o700 });
  }
  const params = { recordPath: join(root, "signed.json"), launchPath: join(root, "launch.json") };
  const signed = signTestplayReleaseComposition(release, keys.privateKey, pin);
  await writeFile(params.recordPath, signed, { mode: 0o600 });
  await writeFile(params.launchPath, JSON.stringify(launch), { mode: 0o600 });
  const proof = await verifyTestplayReleaseComposition(params, pin);
  assert.doesNotThrow(() => assertTestplayReleaseComposition(context, proof, pin));
  for (const mode of ["--approve", "--prepare", "--apply"]) {
    assert.throws(() => assertRuntimeConfigReleaseScope(mode, context, proof), /matching signed/u);
  }
  assert.throws(() => assertTestplayReleaseComposition(context, {}, pin), /matching signed/u);
  assert.throws(() => assertTestplayReleaseComposition({
    ...context, candidate_validation: { worker_wasm_sha256: "different" },
  }, proof, pin), /matching signed/u);
  assert.throws(() => assertTestplayReleaseComposition({
    ...context, operator_record_sha256: "different",
  }, proof, pin), /matching signed/u);

  await writeFile(params.recordPath, Buffer.from(signed.toString().replace(release.app.evidence_sha256, "0".repeat(64))));
  await assert.rejects(verifyTestplayReleaseComposition(params, pin), /signature is invalid/u);
  await writeFile(params.recordPath, signed);
  await writeFile(join(root, "notary"), "replaced executable");
  await assert.rejects(verifyTestplayReleaseComposition(params, pin), /selected notary executable/u);
});

test("configured v1 release binds exact Worker record and selects both native binaries atomically", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "fusou-release-selection-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const keys = generateKeyPairSync("ed25519");
  const pin = { keyId: "fixture", publicKeySpki: keys.publicKey.export({ type: "spki", format: "der" }).toString("base64url"),
    manifestUrl: "https://fixture.example/tlsn/runtime-config/v2/manifest.json" };
  const hash = (bytes, encoding = "hex") => createHash("sha256").update(bytes).digest(encoding);
  const privateJson = (path, value) => writeFile(path, JSON.stringify(value), { mode: 0o600 });
  const appBinary = join(root, "new-app");
  const notaryBinary = join(root, "new-notary");
  const operatorPath = join(root, "operator.json");
  const runtimeConfigPath = join(root, "runtime.json");
  const launchPath = join(root, "launch.json");
  const sourceSha = "a".repeat(40);
  const wasmSha256 = hash("WASM", "base64url");
  const operator = { schema_version: 1, scope: "fusou-tlsn-operator-wrangler-deployment",
    git_commit_sha: sourceSha, wasm_sha256: wasmSha256 };
  await privateJson(operatorPath, operator);
  const operatorDigest = hash(await readFile(operatorPath), "base64url");
  const approvedConfigurationSha256 = hash("config", "base64url");
  const config = { stateDirectory: "state", operatorDeployment: "operator.json",
    operatorDeploymentSha256: operatorDigest, releaseComposition: "composition.json", approvedConfigurationSha256 };
  await privateJson(runtimeConfigPath, config);
  const release = { schema_version: 1, scope: "fusou-testplay-release-composition-v1",
    authority_key_id: pin.keyId, manifest_url: pin.manifestUrl,
    worker: { source_sha: sourceSha, wasm_sha256: wasmSha256, operator_record_sha256: operatorDigest } };
  for (const [role, path] of [["app", appBinary], ["notary", notaryBinary]]) {
    await writeFile(path, role, { mode: 0o700 });
    release[role] = { source_sha: sourceSha, binary_sha256: hash(role), evidence_sha256: hash(role + " evidence") };
  }
  await writeFile(join(root, "composition.json"), signTestplayReleaseComposition(release, keys.privateKey, pin), { mode: 0o600 });
  await privateJson(launchPath, { schemaVersion: 1, runtimeConfig: runtimeConfigPath,
    app: { binary: "old-app", binarySha256: hash("old app") },
    notary: { binary: "old-notary", binarySha256: hash("old notary") } });
  const args = { launchPath, runtimeConfigPath, appBinary, notaryBinary };
  const original = await readFile(launchPath);
  const refresh = async (_path, mode) => ({ state: mode === "--status" ? "INSTALLED_READBACK_VERIFIED" : "CHECKED_NO_PUBLICATION",
    approvedConfigurationSha256, epoch: "19" });
  // A competing profile claim and a mismatching candidate must preserve the old selection.
  await withTestplayReleaseLock(launchPath, async () => {
    await assert.rejects(selectTestplayRelease(args, { pin, refresh }), /Another testplay profile/u);
  });
  await mkdir(join(root, ".runtime"), { mode: 0o700 });
  await privateJson(join(root, ".runtime", "active-run.json"), {});
  await assert.rejects(selectTestplayRelease(args, { pin, refresh }), /A testplay run exists/u);
  await assert.rejects(withIdleTestplayRelease(launchPath, () => assert.fail("active run must block migration")), /A testplay run exists/u);
  await rm(join(root, ".runtime", "active-run.json"));
  await assert.rejects(selectTestplayRelease({ ...args, appBinary: notaryBinary }, { pin, refresh }), /selected app executable/u);
  assert.deepEqual(await readFile(launchPath), original);
  await assert.rejects(selectTestplayRelease(args, { pin, refresh: async () => ({ state: "PENDING" }) }), /matching installed/u);
  assert.deepEqual(await readFile(launchPath), original);
  const preparation = await selectTestplayRelease({ ...args, prepareOnly: true }, { pin });
  assert.equal(preparation.state, "TESTPLAY_RELEASE_SELECTION_PREPARED");
  assert.deepEqual(await readFile(launchPath), original);
  const proposed = JSON.parse(await readFile(preparation.candidateLaunchPath));
  assert.equal(proposed.app.binary, appBinary);
  assert.equal(proposed.notary.binary, notaryBinary);
  assert.equal(proposed.runtimeConfig, JSON.parse(original).runtimeConfig);
  assert.equal((await selectTestplayRelease({ ...args, prepareOnly: true }, { pin })).candidateLaunchPath,
    preparation.candidateLaunchPath);

  assert.equal((await selectTestplayRelease(args, { pin, refresh })).state, "TESTPLAY_RELEASE_SELECTED");
  const selected = JSON.parse(await readFile(launchPath));
  assert.equal(selected.app.binary, appBinary);
  assert.equal(selected.notary.binary, notaryBinary);
  const proof = await verifyConfiguredTestplayRelease({ launchPath }, pin);
  assert.doesNotThrow(() => assertTestplayReleaseComposition({ deployment_method: "operator-wrangler-v1",
    git_commit_sha: sourceSha, operator_record_sha256: operatorDigest }, proof, pin));
  await privateJson(runtimeConfigPath, { ...config, releaseComposition: undefined });
  await assert.rejects(verifyConfiguredTestplayRelease({ launchPath }, pin), /requires a signed release composition/u);
  await privateJson(runtimeConfigPath, config);
  await privateJson(operatorPath, { ...operator, wasm_sha256: hash("different WASM", "base64url") });
  await assert.rejects(verifyConfiguredTestplayRelease({ launchPath }, pin), /approved digest/u);
  await privateJson(runtimeConfigPath, { ...config, operatorDeploymentSha256: hash(await readFile(operatorPath), "base64url") });
  await assert.rejects(verifyConfiguredTestplayRelease({ launchPath }, pin), /selected Worker operator record/u);
});

test("composition signing rejects a mismatched artifact identity or unverified Notary tag", () => {
  const source = "a".repeat(40);
  const release = { worker: { source_sha: source, wasm_sha256: "wasm" },
    app: { source_sha: source, binary_sha256: "app" }, notary: { source_sha: source, binary_sha256: "notary" } };
  const worker = { schema_version: 1, git_commit_sha: source, wasm_sha256: "wasm" };
  const app = { source_sha: source, sha256: "app" };
  const notary = { artifactSelection: { sourceCommit: source, artifact: { sha256: "notary" },
    sameSourceHostedCi: { conclusion: "success" } }, tagSignature: { tag: "notary/v0.1.2",
    localSignatureVerification: { result: "VERIFIED", sourceCommit: source, tagObject: source,
      approvedPrimaryFingerprint: "A".repeat(40) } } };
  assert.doesNotThrow(() => assertReleaseEvidenceIdentity(release, worker, app, notary));
  assert.throws(() => assertReleaseEvidenceIdentity(release, { ...worker, wasm_sha256: "other" }, app, notary), /Worker evidence identity/u);
  assert.throws(() => assertReleaseEvidenceIdentity(release, worker, { ...app, sha256: "other" }, notary), /APP build evidence identity/u);
  const changed = structuredClone(notary);
  changed.tagSignature.localSignatureVerification.result = "PENDING";
  assert.throws(() => assertReleaseEvidenceIdentity(release, worker, app, changed), /signed-tag verification/u);
});
