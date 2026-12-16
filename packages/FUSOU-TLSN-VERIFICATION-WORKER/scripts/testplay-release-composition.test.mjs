import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { assertRuntimeConfigReleaseScope } from "./first-testplay-refresh.mjs";
import { assertTestplayReleaseComposition, signTestplayReleaseComposition, verifyTestplayReleaseComposition } from "./testplay-release-composition.mjs";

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
