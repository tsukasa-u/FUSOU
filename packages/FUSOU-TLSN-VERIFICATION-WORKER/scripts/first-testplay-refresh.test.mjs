import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { makeSignedCurrentStateFixture } from "../../FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/tests/runtime/fixtures.mjs";
import { assertInstalledResponse, verifyInstalledManifest } from "./first-testplay-refresh.mjs";
import { FIRST_TESTPLAY_MANIFEST_APPROVAL_AUTHORITY } from "./tlsn-runtime-config-production-registration.mjs";
import { tlsnRuntimeConfigApprovedConfigurationSha256 } from "./tlsn-runtime-config-manifest.mjs";

test("refresh accepts the exact installed predecessor after its play window expires", async () => {
  const manifestUrl = FIRST_TESTPLAY_MANIFEST_APPROVAL_AUTHORITY.manifestUrl;
  const fixture = await makeSignedCurrentStateFixture({
    manifestUrl, delegatedManifest: true, manifestEpoch: "2", nowMs: Date.now() - 7_200_000,
  });
  const raw = Buffer.from(fixture.manifestBytes);
  const payload = JSON.parse(Buffer.from(JSON.parse(raw).payload_base64url, "base64url"));
  assert.ok(Date.parse(payload.expires_at) < Date.now());
  const options = {
    raw,
    current: { epoch: "2", manifestSha256: createHash("sha256").update(raw).digest("base64url") },
    trustedSigner: fixture.manifestRootSigner,
    approvedConfigurationSha256: tlsnRuntimeConfigApprovedConfigurationSha256(payload, manifestUrl),
  };
  assert.equal((await verifyInstalledManifest(options)).epoch, "2");
  await assert.rejects(verifyInstalledManifest({ ...options, raw: Buffer.concat([raw, Buffer.from(" ")]) }), /differs/u);
  await assert.rejects(verifyInstalledManifest({ ...options, current: { ...options.current, epoch: "1" } }), /outside/u);
  await assert.rejects(verifyInstalledManifest({ ...options, approvedConfigurationSha256: "unexpected" }), /outside/u);
});

test("refresh requires an installed receipt for the exact operation and rejects ambiguous results", () => {
  const operationId = randomUUID();
  const installed = { operation_id: operationId, status: "INSTALLED", release_status: "AVAILABLE", install_status: "INSTALLED" };
  assert.doesNotThrow(() => assertInstalledResponse(operationId, 200, installed));
  for (const [status, value] of [
    [202, installed], [404, { ...installed, status: "NOT_FOUND" }], [503, { ...installed, status: "RESULT_UNKNOWN" }],
    [200, { ...installed, operation_id: randomUUID() }], [200, { ...installed, release_status: "RESULT_UNKNOWN" }],
    [200, { ...installed, install_status: null }],
  ]) assert.throws(() => assertInstalledResponse(operationId, status, value), /--status/u);
});
