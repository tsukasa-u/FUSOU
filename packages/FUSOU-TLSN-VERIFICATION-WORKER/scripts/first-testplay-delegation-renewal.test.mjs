import assert from "node:assert/strict";
import { test } from "node:test";
import { activateSigner } from "./first-testplay-delegation-renewal.mjs";

const previous = { activeVersionId: "old-version", deploymentId: "old-deployment" };
const oldBindings = { Freshness: { type: "plain_text", text: "old-freshness" },
  Release: { type: "plain_text", text: "old-release" } };
const nextBindings = { Freshness: { type: "plain_text", text: "new-freshness" },
  Release: { type: "plain_text", text: "new-release" } };

function fixture({ losePatch = false, loseActivation = false, alter = false } = {}) {
  const baseline = {
    id: "old-version", env: { ...oldBindings, secret: { type: "secret_text" } },
    modules: [{ name: "index.js", content: "export default {}" }],
    compatibility_date: "2026-01-01",
  };
  const candidate = { ...baseline, id: "new-version", env: { ...baseline.env, ...nextBindings } };
  if (alter) candidate.modules = [{ name: "index.js", content: "changed" }];
  const deployment = (id, version_id) => ({ id, versions: [{ version_id, percentage: 100 }] });
  let current = deployment("old-deployment", baseline.id);
  let latest = baseline;
  let patches = 0;
  let promotions = 0;
  async function api(path, method, body) {
    if (path.endsWith("/deployments")) {
      if (method === "POST") {
        assert.deepEqual(body, { strategy: "percentage", versions: [{ version_id: candidate.id, percentage: 100 }] });
        promotions += 1;
        current = deployment("new-deployment", candidate.id);
        if (loseActivation) { loseActivation = false; throw new Error("lost activation response"); }
        return current;
      }
      return { deployments: [current] };
    }
    if (method === "PATCH") {
      assert.deepEqual(body, { env: nextBindings });
      patches += 1;
      latest = candidate;
      if (losePatch) { losePatch = false; throw new Error("lost staging response"); }
      return candidate;
    }
    if (path.endsWith("/old-version?include=modules")) return baseline;
    if (path.endsWith("/new-version?include=modules")) return candidate;
    if (path.endsWith("/latest?include=modules")) return latest;
    assert.fail("Unexpected API call");
  }
  return { api, counts: () => ({ patches, promotions }) };
}

test("signer renewal stages, compares and activates the two delegated bindings once", async () => {
  const f = fixture();
  const result = await activateSigner(f.api, previous, oldBindings, nextBindings);
  assert.equal(result.activeVersionId, "new-version");
  assert.deepEqual(f.counts(), { patches: 1, promotions: 1 });
  await activateSigner(f.api, previous, oldBindings, nextBindings);
  assert.deepEqual(f.counts(), { patches: 1, promotions: 1 });
});

for (const name of ["losePatch", "loseActivation"]) {
  test(`renewal recovers an ambiguous ${name} without a second mutation`, async () => {
    const f = fixture({ [name]: true });
    await assert.rejects(activateSigner(f.api, previous, oldBindings, nextBindings), /lost/);
    const result = await activateSigner(f.api, previous, oldBindings, nextBindings);
    assert.equal(result.activeVersionId, "new-version");
    assert.deepEqual(f.counts(), { patches: 1, promotions: 1 });
  });
}

test("signer renewal refuses a modified module before activation", async () => {
  const f = fixture({ alter: true });
  await assert.rejects(activateSigner(f.api, previous, oldBindings, nextBindings), /differs outside/);
  assert.deepEqual(f.counts(), { patches: 1, promotions: 0 });
});

test("signer renewal refuses unapproved predecessor bindings before staging", async () => {
  const f = fixture();
  await assert.rejects(activateSigner(f.api, previous, nextBindings, nextBindings), /Previous dedicated signer/);
  assert.deepEqual(f.counts(), { patches: 0, promotions: 0 });
});
