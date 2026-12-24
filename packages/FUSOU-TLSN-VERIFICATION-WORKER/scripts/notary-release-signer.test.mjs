import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import test from "node:test";
import { canonicalJson } from "./production-trust-contract.mjs";
import { signNotarySignerPolicy, verifyNotarySignerPolicy } from "./notary-release-signer.mjs";

function fixture() {
  const keys = generateKeyPairSync("ed25519");
  const pin = {
    keyId: "fixture",
    manifestUrl: "https://fixture.example/manifest.json",
    publicKeySpki: keys.publicKey.export({ format: "der", type: "spki" }).toString("base64url"),
  };
  const policy = {
    schema_version: 1,
    scope: "fusou-notary-release-signer-v1",
    authority_key_id: pin.keyId,
    manifest_url: pin.manifestUrl,
    repository: "tsukasa-u/FUSOU",
    issued_at: "2026-12-23T00:00:00Z",
    previous_fingerprint: "A".repeat(40),
    fingerprint: "B".repeat(40),
    gnupg_home: "/fixture/gnupg",
    encrypted_env: "/fixture/encrypted/.env",
    dotenv_keys_file: "/fixture/custody/.env.keys",
    public_key: "/fixture/public-key.asc",
    public_key_sha256: "1".repeat(64),
    previous_composition_sha256: "2".repeat(64),
    previous_notary_adoption_sha256: "3".repeat(64),
  };
  return { keys, pin, policy };
}

test("signer rotation approval roundtrips and is bound to the authority", () => {
  const { keys, pin, policy } = fixture();
  const raw = signNotarySignerPolicy(policy, keys.privateKey, pin);
  assert.deepEqual(verifyNotarySignerPolicy(raw, pin), policy);
  assert.throws(() => signNotarySignerPolicy(policy, generateKeyPairSync("ed25519").privateKey, pin), /pinned authority/u);
  assert.throws(() => verifyNotarySignerPolicy(raw, fixture().pin), /signature is invalid/u);
});

test("signer policy rejects substitution and noncanonical bytes", () => {
  const { keys, pin, policy } = fixture();
  const raw = signNotarySignerPolicy(policy, keys.privateKey, pin);
  for (const change of [
    { fingerprint: "C".repeat(40) },
    { encrypted_env: "/replacement/.env" },
    { previous_composition_sha256: "4".repeat(64) },
  ]) {
    const envelope = JSON.parse(raw);
    Object.assign(envelope.policy, change);
    assert.throws(() => verifyNotarySignerPolicy(Buffer.from(canonicalJson(envelope) + "\n"), pin), /signature is invalid/u);
  }
  assert.throws(() => verifyNotarySignerPolicy(Buffer.from(JSON.stringify(JSON.parse(raw), null, 2)), pin), /canonical|Invalid signed/u);
});

test("signer policy rejects a reused fingerprint and invalid custody paths", () => {
  const { keys, pin, policy } = fixture();
  for (const change of [
    { fingerprint: policy.previous_fingerprint },
    { encrypted_env: "relative/.env" },
    { dotenv_keys_file: policy.encrypted_env },
    { previous_notary_adoption_sha256: "invalid" },
  ]) {
    assert.throws(() => signNotarySignerPolicy({ ...policy, ...change }, keys.privateKey, pin), /Invalid dedicated/u);
  }
});
