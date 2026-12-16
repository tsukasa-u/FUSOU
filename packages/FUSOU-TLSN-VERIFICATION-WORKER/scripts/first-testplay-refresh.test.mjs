import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  makeSignedCloudflareOperatorReleaseUpdateFixture,
  makeSignedCurrentStateFixture,
} from "../../FUSOU-TLSN-RUNTIME-CONFIG-FRESHNESS-COORDINATOR/tests/runtime/fixtures.mjs";
import { version2 } from "./app-worker-reference-fixture.mjs";
import {
  assertRuntimeConfigReleaseScope,
  assertInstalledResponse,
  migrationApprovalPathForConfig,
  parseMigrationApproval,
  refreshRuntimeConfigForTest,
  verifyInstalledManifest,
} from "./first-testplay-refresh.mjs";
import { runFirstTestplayMigrationForTest } from "./first-testplay-migration.mjs";
import {
  FIRST_TESTPLAY_MANIFEST_APPROVAL_AUTHORITY,
  manifestSigningApprovalBytes,
  manifestSigningApprovalMessage,
} from "./tlsn-runtime-config-production-registration.mjs";
import { tlsnRuntimeConfigApprovedConfigurationSha256 } from "./tlsn-runtime-config-manifest.mjs";
import { canonicalJson } from "./production-trust-contract.mjs";
import { checkNotaryOperationalPreflight } from "./notary-operational-preflight.mjs";
import { loadFirstTestplayMigrationContext } from "./first-testplay-migration-context.mjs";

const manifestUrl = FIRST_TESTPLAY_MANIFEST_APPROVAL_AUTHORITY.manifestUrl;
const v2NotaryScope = {
  notaryId: "fusou-first-testplay-notary-v2",
  notaryKeyId: "notary-v2-test",
};
const sha256 = (raw) => createHash("sha256").update(raw).digest("base64url");
const payloadFrom = (raw) => JSON.parse(Buffer.from(JSON.parse(Buffer.from(raw).toString("utf8")).payload_base64url, "base64url").toString("utf8"));
const payloadOfEnvelope = (raw) => {
  const envelope = JSON.parse(Buffer.from(raw).toString("utf8"));
  return {
    envelope,
    payload: JSON.parse(Buffer.from(envelope.payload_base64url, "base64url").toString("utf8")),
  };
};
const b64 = (bytes) => Buffer.from(bytes).toString("base64url");
const privateWrite = (path, value) =>
  writeFile(path, value, { mode: 0o600, flag: "wx" });

test("Worker-only cross-revision evidence is read-only for Runtime Config", () => {
  const workerOnly = { deployment_method: "operator-wrangler-v2" };
  assert.doesNotThrow(() => assertRuntimeConfigReleaseScope("--check", workerOnly));
  assert.throws(() => assertRuntimeConfigReleaseScope("--prepare", workerOnly),
    /Worker-only cross-revision evidence requires a matching signed/u);
  assert.throws(() => assertRuntimeConfigReleaseScope("--apply", workerOnly),
    /Worker-only cross-revision evidence requires a matching signed/u);
  assert.doesNotThrow(() => assertRuntimeConfigReleaseScope("--prepare", {
    deployment_method: "operator-wrangler-v1",
  }));
});

async function migrationFixture({ now = () => Date.now(), changedCandidate, candidateOptions = {} } = {}) {
  const oldFixture = await makeSignedCurrentStateFixture({
    manifestUrl,
    delegatedManifest: true,
    manifestEpoch: "7",
    nowMs: Date.now() - 7_200_000,
  });
  const oldPayload = payloadFrom(oldFixture.manifestBytes);
  const notaryScope = {
    ...v2NotaryScope,
    notaryVerifyingKey: oldPayload.compile_inputs.FUSOU_TLSN_NOTARY_VERIFYING_KEY,
  };
  const successorFixture = await makeSignedCloudflareOperatorReleaseUpdateFixture(oldFixture, {
    ...candidateOptions,
    manifestUrl,
    activeVersionId: version2,
    notaryScope,
  });
  const successor = candidateFrom(successorFixture, oldFixture, notaryScope);
  const keyPair = generateKeyPairSync("ed25519");
  const approvalAuthority = {
    keyId: "local-testplay-migration-approval",
    publicKeySpki: keyPair.publicKey.export({ type: "spki", format: "der" }).toString("base64url"),
    sourceSha: oldPayload.source.worker_git_commit_sha,
    manifestUrl,
  };
  const migrationRaw = migrationApprovalBytes({
    candidate: successor,
    previousFixture: oldFixture,
    approvalAuthority,
    privateKey: keyPair.privateKey,
    previousConfigurationSha256: tlsnRuntimeConfigApprovedConfigurationSha256(oldPayload, manifestUrl),
  });
  const root = await mkdtemp(join(tmpdir(), "fusou-runtime-config-migration-test-"));
  const stateDirectory = join(root, "state");
  await mkdir(stateDirectory, { recursive: true, mode: 0o700 });
  const current = {
    epoch: oldFixture.manifestEpoch,
    manifestSha256: oldFixture.manifestSha256,
    operationId: randomUUID(),
  };
  const oldConfigurationSha256 = tlsnRuntimeConfigApprovedConfigurationSha256(oldPayload, manifestUrl);
  const nextConfigurationSha256 = tlsnRuntimeConfigApprovedConfigurationSha256(successor.prepared.payload, manifestUrl);
  const configPath = join(root, "config.json");
  const config = {
    approvedConfigurationSha256: nextConfigurationSha256,
    stateDirectory: "./state",
    cloudflareConfig: "./cloudflare.json",
    trustedSigner: "./trusted-signer.json",
    releaseCapability: "./release-capability.txt",
  };
  await writeFile(join(stateDirectory, "current.json"), `${JSON.stringify(current)}\n`, { mode: 0o600 });
  await writeFile(join(root, "cloudflare.json"), `${JSON.stringify({ account_id: "a".repeat(32) })}\n`);
  await privateWrite(join(root, "trusted-signer.json"), JSON.stringify(oldFixture.manifestRootSigner));
  await privateWrite(configPath, JSON.stringify(config));
  const migrationPath = join(root, "migration-approval.json");
  await writeFile(migrationPath, migrationRaw, { mode: 0o600 });
  const candidates = new Map([
    ["8", changedCandidate ?? successor],
  ]);
  let publishedManifest = Buffer.from(oldFixture.manifestBytes);
  const responses = new Map([[current.operationId, installedResponse(current.operationId)]]);
  const posts = [];
  let postBehavior = "install";
  let preflightRuns = 0;
  let preflightMutation;
  const verifyCandidate = ({ envelopeRaw, trustedSigner, policy, independentInputs }) => {
    preflightRuns += 1;
    const payload = payloadFrom(envelopeRaw);
    const app = payload.compile_inputs;
    const securityRegistry = JSON.parse(Buffer.from(independentInputs.security_registry_set_raw).toString("utf8"));
    const operator = {
      endpoint: app.FUSOU_TLSN_NOTARY_ENDPOINT,
      notary_id: app.FUSOU_TLSN_NOTARY_ID,
      environment: payload.environment,
      notary_key_id: securityRegistry.notary_key_id,
      notary_verifying_key: app.FUSOU_TLSN_NOTARY_VERIFYING_KEY,
      session_authority_key_id: app.FUSOU_TLSN_SESSION_AUTHORITY_KEY_ID,
      session_authority_public_key_spki: app.FUSOU_TLSN_SESSION_AUTHORITY_PUBLIC_KEY,
      wire_version: 1,
    };
    const sessionRegistryRaw = Buffer.from(`${canonicalJson({
      schema_version: 1,
      scope: "tlsn-session-authority-key-registry",
      keys: [{
        key_id: operator.session_authority_key_id,
        public_key_spki: operator.session_authority_public_key_spki,
        status: "ACTIVE",
        not_before: "2020-01-01T00:00:00.000Z",
        not_after: null,
      }],
    })}`);
    const registrationRaw = Buffer.from(`${canonicalJson({
      schema_version: 1,
      scopes: [{
        ...operator,
        session_authority_registry_sha256: sha256(sessionRegistryRaw),
      }],
    })}`);
    const args = {
      envelopeRaw,
      trustedSigner,
      policy,
      independentInputs,
      registrationRaw,
      approvedRegistrationSha256: sha256(registrationRaw),
      notaryPublicConfigRaw: Buffer.from(canonicalJson(operator)),
      sessionRegistryRaw,
    };
    preflightMutation?.(args);
    return checkNotaryOperationalPreflight(args);
  };
  const dependencies = {
    now,
    publicManifestBytes: async () => Buffer.from(publishedManifest),
    privateRelease: async ({ operationId, request }) => {
      if (request === undefined) {
        return responses.get(operationId) ?? {
          status: 404,
          result: { operation_id: operationId, status: "NOT_FOUND", release_status: "NOT_FOUND", install_status: null },
        };
      }
      const requestBytes = Buffer.from(request);
      posts.push({ operationId, request: requestBytes });
      if (postBehavior === "fail-before-send") {
        postBehavior = "install";
        throw new Error("simulated interruption before Coordinator admission");
      }
      const saved = JSON.parse(requestBytes.toString("utf8"));
      if (postBehavior === "install-then-drop-response") {
        postBehavior = "install";
        publishedManifest = Buffer.from(saved.manifest_bytes_base64url, "base64url");
        responses.set(operationId, installedResponse(operationId));
        throw new Error("simulated lost Coordinator response");
      }
      if (postBehavior === "pending") {
        return {
          status: 202,
          result: { operation_id: operationId, status: "INSTALLING", release_status: "AVAILABLE", install_status: "VERIFYING" },
        };
      }
      if (postBehavior === "install-wrong-readback") {
        postBehavior = "install";
        responses.set(operationId, installedResponse(operationId));
        return installedResponse(operationId);
      }
      publishedManifest = Buffer.from(saved.manifest_bytes_base64url, "base64url");
      responses.set(operationId, installedResponse(operationId));
      return installedResponse(operationId);
    },
    buildCandidate: async ({ nextEpoch }) => {
      const candidate = candidates.get(nextEpoch);
      if (!candidate) throw new Error(`No test candidate for epoch ${nextEpoch}`);
      return candidate;
    },
    prepareReleaseUpdate: async (candidate) => candidate.testUpdate,
    approvalAuthority,
    verifyCandidate,
    verifyWorkerReference: async () => {},
    assertGitExcluded: () => {},
    createSuccessorApproval: async (candidate, predecessor) => {
      const approvalBytes = manifestSigningApprovalBytes({
        authority: approvalAuthority,
        prepared: candidate.prepared,
        trustedSigner: oldFixture.manifestRootSigner,
        manifestAuthorityDelegationRaw: candidate.manifestAuthorityDelegationRaw,
        predecessor: {
          epoch: predecessor.epoch,
          digest: predecessor.manifestSha256,
          approvedConfigurationSha256: predecessor.approvedConfigurationSha256,
        },
      });
      return {
        approvalBytes,
        signatureBytes: sign(
          null,
          manifestSigningApprovalMessage(approvalBytes, true),
          keyPair.privateKey,
        ),
      };
    },
    verifyFreshness: async () => sha256("test freshness record"),
  };
  return {
    root,
    configPath,
    stateDirectory,
    current,
    oldFixture,
    oldConfigurationSha256,
    nextConfigurationSha256,
    keyPair,
    migrationRaw,
    migrationPath: "migration-approval.json",
    successorFixture,
    successor,
    candidates,
    dependencies,
    posts,
    getPreflightRuns() { return preflightRuns; },
    setPreflightMutation(mutation) { preflightMutation = mutation; },
    setPostBehavior(value) { postBehavior = value; },
    setPublishedManifest(raw) { publishedManifest = Buffer.from(raw); },
    getPublishedManifest() { return Buffer.from(publishedManifest); },
    async readCurrent() { return JSON.parse(await readFile(join(stateDirectory, "current.json"), "utf8")); },
    async readPending() {
      try { return JSON.parse(await readFile(join(stateDirectory, "pending.json"), "utf8")); }
      catch (error) { if (error.code === "ENOENT") return null; throw error; }
    },
    async close() { await rm(root, { recursive: true, force: true }); },
  };
}

async function prepareMigration(fixture) {
  return refreshRuntimeConfigForTest(fixture.configPath, "--prepare", {
    migrationApprovalPath: fixture.migrationPath,
    dependencies: fixture.dependencies,
  });
}

function migrationContext(fixture) {
  const payload = fixture.successor.prepared.payload;
  const inputs = payload.compile_inputs;
  const securityRegistry = JSON.parse(Buffer.from(
    fixture.successor.independentInputs.security_registry_set_raw,
  ).toString("utf8"));
  const notaryPublicConfig = {
    endpoint: inputs.FUSOU_TLSN_NOTARY_ENDPOINT,
    notary_id: inputs.FUSOU_TLSN_NOTARY_ID,
    environment: payload.environment,
    notary_key_id: securityRegistry.notary_key_id,
    notary_verifying_key: inputs.FUSOU_TLSN_NOTARY_VERIFYING_KEY,
    session_authority_key_id: inputs.FUSOU_TLSN_SESSION_AUTHORITY_KEY_ID,
    session_authority_public_key_spki: inputs.FUSOU_TLSN_SESSION_AUTHORITY_PUBLIC_KEY,
    wire_version: 1,
  };
  const authorityRegistryRaw = Buffer.from(canonicalJson({
    schema_version: 1,
    scope: "tlsn-session-authority-key-registry",
    keys: [{
      key_id: notaryPublicConfig.session_authority_key_id,
      public_key_spki: notaryPublicConfig.session_authority_public_key_spki,
      status: "ACTIVE",
      not_before: "2020-01-01T00:00:00.000Z",
      not_after: null,
    }],
  }));
  const registrationRaw = Buffer.from(canonicalJson({
    schema_version: 1,
    scopes: [{
      ...notaryPublicConfig,
      session_authority_registry_sha256: sha256(authorityRegistryRaw),
    }],
  }));
  const registrationSha256 = sha256(registrationRaw);
  return {
    proposal: {
      executionStatus: {
        productionRegistryRootApproved: true,
        workerDeployment: true,
      },
    },
    prepared: {
      workerDeployment: true,
      notaryRegistrationSha256: registrationSha256,
      approvedNotaryRegistrationSha256: registrationSha256,
    },
    independentlyApprovedRegistrationSha256: registrationSha256,
    scopeRecordApprovedRegistrationSha256: registrationSha256,
    scopeRecord: {
      operatorGates: {
        rootApprovedRegistryAndManifest: true,
        workerV2Deployed: true,
      },
    },
    notaryPublicConfig,
    notaryPublicConfigRaw: Buffer.from(canonicalJson(notaryPublicConfig)),
    registrationRaw,
    authorityRegistryRaw,
    approvedRegistrationSha256: registrationSha256,
  };
}

async function writeMigrationLaunch(fixture) {
  const context = migrationContext(fixture);
  const directory = join(fixture.root, "notary");
  const approvalDirectory = join(fixture.root, "approval");
  await mkdir(directory, { mode: 0o700 });
  await mkdir(approvalDirectory, { mode: 0o700 });
  const binaryPath = join(directory, "fusou-notary");
  const notaryOperatorPath = join(directory, "operator.json");
  const proposalPath = join(directory, "new-scope-proposal.json");
  const launchPath = join(fixture.root, "launch.json");
  const binaryRaw = Buffer.from("synthetic Notary binary");
  const operatorRaw = Buffer.from(canonicalJson({
    schema_version: 1,
    listen: context.notaryPublicConfig.endpoint,
    ledger_directory: join(directory, "ledger"),
    public: context.notaryPublicConfig,
  }));
  const prepared = {
    ...context.prepared,
    runtimeConfigPath: "../config.json",
    operatorConfigPath: "operator.json",
    publicExportPath: "public-export.json",
    authorityRegistryPath: "session-registry.json",
    notaryRegistrationPath: "registration.json",
    scopeRecordPath: "scope-record.json",
    ledgerPath: "ledger",
    operatorConfigSha256: sha256(operatorRaw),
    notaryPublicExportSha256: sha256(context.notaryPublicConfigRaw),
    sessionAuthorityRegistrySha256: sha256(context.authorityRegistryRaw),
  };
  const publicConfig = context.notaryPublicConfig;
  const scopeRecord = {
    ...context.scopeRecord,
    paths: {
      operatorConfig: prepared.operatorConfigPath,
      publicExport: prepared.publicExportPath,
      sessionAuthorityRegistry: prepared.authorityRegistryPath,
      notaryRegistration: prepared.notaryRegistrationPath,
      ledgerDirectory: prepared.ledgerPath,
    },
    digests: {
      operatorConfigSha256: prepared.operatorConfigSha256,
      notaryPublicConfigSha256: prepared.notaryPublicExportSha256,
      sessionAuthorityRegistrySha256: prepared.sessionAuthorityRegistrySha256,
      notaryRegistrationSha256: prepared.notaryRegistrationSha256,
    },
    approvedNotaryRegistrationSha256: prepared.approvedNotaryRegistrationSha256,
    scope: {
      notaryId: publicConfig.notary_id,
      environment: publicConfig.environment,
      endpoint: publicConfig.endpoint,
      notaryKeyId: publicConfig.notary_key_id,
      sessionAuthorityKeyId: publicConfig.session_authority_key_id,
      sessionAuthorityPublicKeySpki: publicConfig.session_authority_public_key_spki,
      wireVersion: publicConfig.wire_version,
    },
  };
  const successorRuntimeConfig = JSON.parse(await readFile(fixture.configPath, "utf8"));
  const activeRuntimeConfig = {
    ...successorRuntimeConfig,
    approvedConfigurationSha256: fixture.oldConfigurationSha256,
  };
  await Promise.all([
    privateWrite(binaryPath, binaryRaw),
    privateWrite(notaryOperatorPath, operatorRaw),
    privateWrite(join(directory, prepared.publicExportPath), context.notaryPublicConfigRaw),
    privateWrite(join(directory, prepared.authorityRegistryPath), context.authorityRegistryRaw),
    privateWrite(join(directory, prepared.notaryRegistrationPath), context.registrationRaw),
    privateWrite(join(directory, prepared.scopeRecordPath), JSON.stringify(scopeRecord)),
    privateWrite(proposalPath, JSON.stringify({
      schemaVersion: 1,
      ...context.proposal,
      preparedV2Scope: prepared,
    })),
    privateWrite(join(approvalDirectory, "runtime-config-trust.json"), JSON.stringify({
      trusted_signer: fixture.oldFixture.manifestRootSigner,
      policy: { manifest_url: manifestUrl },
    })),
    privateWrite(join(fixture.root, "current-config.json"), JSON.stringify(activeRuntimeConfig)),
    privateWrite(launchPath, JSON.stringify({
      schemaVersion: 1,
      runtimeConfig: "current-config.json",
      notary: {
        binary: "notary/fusou-notary",
        binarySha256: createHash("sha256").update(binaryRaw).digest("hex"),
        approvalDirectory: "approval",
      },
    })),
  ]);
  return {
    launchPath,
    proposalPath,
    notaryOperatorPath,
    exportPublic: async (binary, configPath) => {
      assert.equal(binary, binaryPath);
      assert.equal(configPath, notaryOperatorPath);
      return context.notaryPublicConfigRaw;
    },
  };
}

test("migration context resolves the v2 Runtime Config separately from the v2 Notary settings", async () => {
  const fixture = await migrationFixture();
  try {
    const entry = await writeMigrationLaunch(fixture);
    const context = await loadFirstTestplayMigrationContext(entry);
    assert.equal(context.runtimeConfigPath, fixture.configPath);
    assert.equal(context.notaryOperatorConfigPath, entry.notaryOperatorPath);
    assert.equal(context.runtimeConfig.approvedConfigurationSha256, fixture.nextConfigurationSha256);
    assert.equal(context.notaryPublicConfig.notary_id, v2NotaryScope.notaryId);
    const candidateRuntimeConfigPath = join(fixture.root, "next-release.json");
    await privateWrite(candidateRuntimeConfigPath, JSON.stringify(context.runtimeConfig));
    const next = await loadFirstTestplayMigrationContext({ ...entry, candidateRuntimeConfigPath });
    assert.equal(next.runtimeConfigPath, candidateRuntimeConfigPath);
    assert.equal(next.scopeRecordPath, context.scopeRecordPath);
    assert.deepEqual(next.registrationRaw, context.registrationRaw);
  } finally {
    await fixture.close();
  }
});

test("migration rejects a missing, confused, or unrelated v2 Runtime Config before signing", async () => {
  const fixture = await migrationFixture();
  try {
    const entry = await writeMigrationLaunch(fixture);
    const proposal = JSON.parse(await readFile(entry.proposalPath, "utf8"));
    const run = () => runFirstTestplayMigrationForTest("--approve", {
      ...entry,
      dependencies: fixture.dependencies,
    });

    delete proposal.preparedV2Scope.runtimeConfigPath;
    await writeFile(entry.proposalPath, JSON.stringify(proposal));
    await assert.rejects(run(), /Missing runtimeConfigPath path/u);

    proposal.preparedV2Scope.runtimeConfigPath = proposal.preparedV2Scope.operatorConfigPath;
    await writeFile(entry.proposalPath, JSON.stringify(proposal));
    await assert.rejects(run(), /must be separate files/u);

    proposal.preparedV2Scope.runtimeConfigPath = "../config.json";
    await writeFile(entry.proposalPath, JSON.stringify(proposal));
    const config = JSON.parse(await readFile(fixture.configPath, "utf8"));
    await writeFile(fixture.configPath, JSON.stringify({ ...config, stateDirectory: "new-state" }));
    await assert.rejects(run(), /must use the active Release state directory/u);

    await privateWrite(join(fixture.root, "unrelated-signer.json"), JSON.stringify({
      ...fixture.oldFixture.manifestRootSigner,
      key_id: "different-bootstrap-root",
    }));
    await writeFile(fixture.configPath, JSON.stringify({ ...config, trustedSigner: "./unrelated-signer.json" }));
    await assert.rejects(run(), /differs from the pinned Bootstrap signer/u);
    assert.equal(fixture.posts.length, 0);
    assert.deepEqual(await fixture.readCurrent(), fixture.current);
    assert.equal(await fixture.readPending(), null);
  } finally {
    await fixture.close();
  }
});

function candidateFrom(fixture, previousFixture, notaryScope) {
  const { envelope, payload } = payloadOfEnvelope(fixture.manifestBytes);
  const delegationRaw = Buffer.from(fixture.manifestAuthorityDelegationBytes);
  const delegation = payloadFrom(delegationRaw);
  const previousPayload = payloadFrom(previousFixture.manifestBytes);
  const previousApprovedConfigurationSha256 = tlsnRuntimeConfigApprovedConfigurationSha256(previousPayload, manifestUrl);
  const testUpdate = {
    manifest_bytes: Buffer.from(fixture.manifestBytes),
    publication_objects: fixture.publicationObjects.map(({ key, body }) => ({ key, body: Buffer.from(body) })),
  };
  return {
    prepared: { payload, payload_base64url: envelope.payload_base64url },
    manifestAuthorityDelegationRaw: delegationRaw,
    manifestDelegation: delegation,
    policy: {
      ...fixture.manifestPolicy,
      max_envelope_bytes: 65_536,
    },
    independentInputs: structuredClone(fixture.independentInputs),
    signerProvider: {
      mode: "test-only",
      key_id: delegation.key_id,
      public_key_spki: delegation.public_key_spki,
      sign() { throw new Error("test fixture does not sign a second Manifest"); },
    },
    testUpdate,
    notaryScope,
    summary: { workerReferenceUntil: new Date(Date.now() + 600_000).toISOString() },
  };
}

function migrationApprovalBytes({
  candidate, previousFixture, approvalAuthority, privateKey, previousConfigurationSha256,
  mutate = (record) => record,
}) {
  const predecessor = {
    epoch: previousFixture.manifestEpoch,
    digest: previousFixture.manifestSha256,
    approvedConfigurationSha256: previousConfigurationSha256,
  };
  const approvalBytes = manifestSigningApprovalBytes({
    authority: approvalAuthority,
    prepared: candidate.prepared,
    trustedSigner: previousFixture.manifestRootSigner,
    manifestAuthorityDelegationRaw: candidate.manifestAuthorityDelegationRaw,
    predecessor,
  });
  const signatureBytes = sign(null, manifestSigningApprovalMessage(approvalBytes, true), privateKey);
  const record = mutate({
    schema_version: 1,
    scope: "fusou-first-testplay-runtime-config-migration-v1",
    predecessor: {
      epoch: predecessor.epoch,
      manifest_sha256: predecessor.digest,
      approved_configuration_sha256: predecessor.approvedConfigurationSha256,
    },
    successor: {
      epoch: candidate.prepared.payload.epoch,
      approved_configuration_sha256: tlsnRuntimeConfigApprovedConfigurationSha256(candidate.prepared.payload, manifestUrl),
    },
    approval: {
      bytes_base64url: b64(approvalBytes),
      signature_base64url: b64(signatureBytes),
    },
  });
  return Buffer.from(`${canonicalJson(record)}\n`);
}

function installedResponse(operationId) {
  return {
    status: 200,
    result: {
      operation_id: operationId,
      status: "INSTALLED",
      release_status: "AVAILABLE",
      install_status: "INSTALLED",
    },
  };
}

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

test("migration preparation verifies expired v1 history and signed v2 configuration without publication", async () => {
  const fixture = await migrationFixture();
  try {
    const oldPayload = payloadFrom(fixture.oldFixture.manifestBytes);
    assert.ok(Date.parse(oldPayload.expires_at) < Date.now());
    assert.equal(fixture.successor.prepared.payload.epoch, "8");
    assert.equal(fixture.successor.prepared.payload.compile_inputs.FUSOU_TLSN_NOTARY_ID, v2NotaryScope.notaryId);
    assert.notEqual(fixture.oldConfigurationSha256, fixture.nextConfigurationSha256);

    const result = await refreshRuntimeConfigForTest(fixture.configPath, "--prepare", {
      migrationApprovalPath: fixture.migrationPath,
      dependencies: fixture.dependencies,
    });

    assert.equal(result.state, "SIGNED_NO_PUBLICATION");
    assert.equal(result.previousEpoch, "7");
    assert.equal(result.nextEpoch, "8");
    assert.equal(result.approvedConfigurationSha256, fixture.nextConfigurationSha256);
    assert.equal(fixture.posts.length, 0);
    assert.equal(fixture.getPreflightRuns(), 1);
    assert.equal((await fixture.readCurrent()).epoch, "7");
    assert.equal(await fixture.readPending(), null);
    assert.deepEqual(fixture.getPublishedManifest(), Buffer.from(fixture.oldFixture.manifestBytes));
    assert.equal(parseMigrationApproval(fixture.migrationRaw).successor.epoch, "8");
    const preparedPath = join(
      fixture.stateDirectory,
      "prepared-migrations",
      `${sha256(fixture.migrationRaw)}.json`,
    );
    const bundle = JSON.parse(await readFile(preparedPath, "utf8"));
    assert.equal(bundle.manifest_bytes_base64url, b64(fixture.successorFixture.manifestBytes));
  } finally {
    await fixture.close();
  }
});

test("explicit migration approval generation signs the installed predecessor and prepared v2 scope", async () => {
  const fixture = await migrationFixture();
  try {
    const entry = await writeMigrationLaunch(fixture);
    const result = await runFirstTestplayMigrationForTest("--approve", {
      ...entry,
      dependencies: {
        ...fixture.dependencies,
        buildCandidate: async () => fixture.successor,
        migrationApprovalKey: fixture.keyPair.privateKey,
      },
    });
    assert.equal(result.state, "MIGRATION_APPROVAL_CREATED");
    assert.equal(result.predecessorEpoch, "7");
    assert.equal(result.successorEpoch, "8");
    assert.equal(result.previousApprovedConfigurationSha256, fixture.oldConfigurationSha256);
    assert.equal(result.approvedConfigurationSha256, fixture.nextConfigurationSha256);
    const stored = await readFile(result.approvalPath);
    assert.equal(sha256(stored), result.approvalSha256);
    const info = await lstat(result.approvalPath);
    assert.equal(info.mode & 0o777, 0o600);
    assert.equal(parseMigrationApproval(stored).successor.epoch, "8");
    assert.deepEqual(await fixture.readCurrent(), fixture.current);
    assert.equal(fixture.posts.length, 0);
  } finally {
    await fixture.close();
  }
});

test("migration apply installs the exact next epoch and normal refresh uses the new configuration", async () => {
  const workerSourceSha = "a109fd4c26ee83b2d4d9a231c4ccbbb867f859f6";
  const fixture = await migrationFixture({ candidateOptions: { workerSourceSha } });
  try {
    const entry = await writeMigrationLaunch(fixture);
    const approval = await runFirstTestplayMigrationForTest("--approve", {
      ...entry,
      dependencies: {
        ...fixture.dependencies,
        buildCandidate: async () => fixture.successor,
        migrationApprovalKey: fixture.keyPair.privateKey,
      },
    });
    const prepared = await runFirstTestplayMigrationForTest("--prepare", {
      ...entry,
      dependencies: fixture.dependencies,
    });
    assert.equal(prepared.state, "SIGNED_NO_PUBLICATION");
    const preparedPath = join(
      fixture.stateDirectory,
      "prepared-migrations",
      `${approval.approvalSha256}.json`,
    );
    const preparedBundle = JSON.parse(await readFile(preparedPath, "utf8"));
    const result = await runFirstTestplayMigrationForTest("--apply", {
      ...entry,
      dependencies: fixture.dependencies,
    });
    assert.equal(result.state, "INSTALLED_AND_FRESHNESS_VERIFIED");
    assert.equal(result.epoch, "8");
    assert.notEqual(fixture.dependencies.approvalAuthority.sourceSha, workerSourceSha);
    assert.equal(payloadFrom(fixture.getPublishedManifest()).source.worker_git_commit_sha, workerSourceSha);
    assert.equal(result.approvedConfigurationSha256, fixture.nextConfigurationSha256);
    assert.equal(result.releaseRecordSha256, sha256("test freshness record"));
    assert.equal(fixture.posts.length, 1);
    assert.equal(fixture.getPreflightRuns(), 2);
    const appliedRequest = JSON.parse(fixture.posts[0].request.toString("utf8"));
    assert.equal(
      appliedRequest.manifest_bytes_base64url,
      preparedBundle.manifest_bytes_base64url,
    );
    assert.deepEqual(
      appliedRequest.publication_objects,
      preparedBundle.publication_objects,
    );
    assert.equal(await fixture.readPending(), null);
    assert.equal((await fixture.readCurrent()).approvedConfigurationSha256, fixture.nextConfigurationSha256);
    assert.equal(sha256(fixture.getPublishedManifest()), fixture.successorFixture.manifestSha256);

    const nextFixture = await makeSignedCloudflareOperatorReleaseUpdateFixture(fixture.successorFixture, {
      manifestUrl,
      activeVersionId: version2,
      workerSourceSha,
      notaryScope: {
        ...v2NotaryScope,
        notaryVerifyingKey: fixture.successor.prepared.payload.compile_inputs.FUSOU_TLSN_NOTARY_VERIFYING_KEY,
      },
    });
    const nextCandidate = candidateFrom(nextFixture, fixture.successorFixture, fixture.successor.notaryScope);
    fixture.candidates.set("9", nextCandidate);
    const check = await refreshRuntimeConfigForTest(fixture.configPath, "--check", {
      dependencies: fixture.dependencies,
    });
    assert.equal(check.state, "CHECKED_NO_PUBLICATION");
    assert.equal(check.previousEpoch, "8");
    assert.equal(check.nextEpoch, "9");
    assert.equal(check.approvedConfigurationSha256, fixture.nextConfigurationSha256);
    assert.equal(fixture.posts.length, 1);
  } finally {
    await fixture.close();
  }
});

test("migration rejects unapproved configuration, invalid predecessor approvals, bad v2 registry, and expired delegation", async (t) => {
  const cases = [
    {
      name: "regular refresh cannot change configuration",
      noMigrationApproval: true,
      expected: /signed migration approval is required/u,
    },
    {
      name: "wrong predecessor epoch",
      editRecord: (record) => { record.predecessor.epoch = "6"; },
      expected: /exact installed predecessor/u,
    },
    {
      name: "wrong predecessor manifest digest",
      editRecord: (record) => { record.predecessor.manifest_sha256 = sha256("different predecessor"); },
      expected: /exact installed predecessor/u,
    },
    {
      name: "wrong predecessor configuration digest",
      editRecord: (record) => { record.predecessor.approved_configuration_sha256 = sha256("different old config"); },
      expected: /exact installed predecessor/u,
    },
    {
      name: "wrong successor epoch",
      editRecord: (record) => { record.successor.epoch = "9"; },
      expected: /exact installed predecessor/u,
    },
    {
      name: "wrong successor configuration digest",
      editRecord: (record) => { record.successor.approved_configuration_sha256 = sha256("different new config"); },
      expected: /configured approved configuration/u,
    },
    {
      name: "missing approval signature",
      editRecord: (record) => { record.approval.signature_base64url = ""; },
      expected: /canonical base64url/u,
    },
    {
      name: "approval signed by another key",
      editRecord: (record) => { record.approval.signature_base64url = b64(Buffer.alloc(64, 0x5a)); },
      expected: /approval signature or authority is invalid/u,
    },
    {
      name: "new configuration digest does not match candidate",
      editConfig: (config) => { config.approvedConfigurationSha256 = sha256("unapproved candidate"); },
      expected: /configured approved configuration/u,
    },
    {
      name: "v2 security registry bytes were modified",
      editCandidate: (candidate) => {
        candidate.independentInputs.security_registry_set_raw = Buffer.concat([
          Buffer.from(candidate.independentInputs.security_registry_set_raw),
          Buffer.from("\n"),
        ]);
      },
      expected: /independent input|security registry|artifact bytes/u,
    },
    {
      name: "candidate Manifest delegation is expired",
      expireDelegation: true,
      expected: /delegation|expired/u,
    },
  ];

  for (const scenario of cases) {
    await t.test(scenario.name, async () => {
      const fixture = await migrationFixture({
        candidateOptions: scenario.expireDelegation
          ? {
            nowMs: Date.now() - 40_000,
            manifestDelegationLifetimeMs: 90_000,
            manifestLifetimeMs: 20_000,
          }
          : {},
      });
      try {
        if (scenario.editRecord) {
          const record = JSON.parse(fixture.migrationRaw.toString("utf8"));
          scenario.editRecord(record);
          await writeFile(join(fixture.root, fixture.migrationPath), `${canonicalJson(record)}\n`);
        }
        if (scenario.editConfig) {
          const config = JSON.parse(await readFile(fixture.configPath, "utf8"));
          scenario.editConfig(config);
          await writeFile(fixture.configPath, `${JSON.stringify(config)}\n`);
        }
        if (scenario.editCandidate) scenario.editCandidate(fixture.successor);
        if (scenario.expireDelegation) {
          fixture.dependencies.now = () => Date.parse(fixture.successor.manifestDelegation.not_after) + 60_000;
        }
        await assert.rejects(
          refreshRuntimeConfigForTest(fixture.configPath, "--prepare", {
            ...(scenario.noMigrationApproval ? {} : { migrationApprovalPath: fixture.migrationPath }),
            dependencies: fixture.dependencies,
          }),
          scenario.expected,
        );
        assert.equal(fixture.posts.length, 0);
        assert.equal((await fixture.readCurrent()).epoch, "7");
        assert.equal(await fixture.readPending(), null);
        assert.deepEqual(fixture.getPublishedManifest(), Buffer.from(fixture.oldFixture.manifestBytes));
      } finally {
        await fixture.close();
      }
    });
  }
});

test("Notary preflight rejects a substituted v2 public export before saving a candidate", async () => {
  const fixture = await migrationFixture();
  try {
    fixture.setPreflightMutation((args) => {
      const operator = JSON.parse(args.notaryPublicConfigRaw.toString("utf8"));
      operator.endpoint = "127.0.0.1:47048";
      args.notaryPublicConfigRaw = Buffer.from(canonicalJson(operator));
    });
    await assert.rejects(prepareMigration(fixture), /operator configuration mismatch: endpoint/u);
    assert.equal(fixture.posts.length, 0);
    assert.equal(fixture.getPreflightRuns(), 1);
    assert.equal((await fixture.readCurrent()).epoch, "7");
    assert.equal(await fixture.readPending(), null);
    assert.deepEqual(fixture.getPublishedManifest(), Buffer.from(fixture.oldFixture.manifestBytes));
  } finally {
    await fixture.close();
  }
});

test("apply rejects a modified prepared candidate before creating a Release operation", async () => {
  const fixture = await migrationFixture();
  try {
    await prepareMigration(fixture);
    const preparedPath = join(
      fixture.stateDirectory,
      "prepared-migrations",
      `${sha256(fixture.migrationRaw)}.json`,
    );
    const bundle = JSON.parse(await readFile(preparedPath, "utf8"));
    bundle.publication_objects[0].body_base64url = b64(Buffer.from("modified candidate artifact"));
    await writeFile(preparedPath, `${canonicalJson(bundle)}\n`);
    await assert.rejects(
      refreshRuntimeConfigForTest(fixture.configPath, "--apply", {
        migrationApprovalPath: fixture.migrationPath,
        dependencies: fixture.dependencies,
      }),
      /Worker reference bytes|independent artifacts|publication objects/u,
    );
    assert.equal(fixture.posts.length, 0);
    assert.equal((await fixture.readCurrent()).epoch, "7");
    assert.equal(await fixture.readPending(), null);
    assert.deepEqual(fixture.getPublishedManifest(), Buffer.from(fixture.oldFixture.manifestBytes));
  } finally {
    await fixture.close();
  }
});

test("pending migration status is read-only and resume reuses the saved exact operation", async () => {
  const fixture = await migrationFixture();
  try {
    const entry = await writeMigrationLaunch(fixture);
    await prepareMigration(fixture);
    fixture.setPostBehavior("fail-before-send");
    await assert.rejects(
      refreshRuntimeConfigForTest(fixture.configPath, "--apply", {
        migrationApprovalPath: fixture.migrationPath,
        dependencies: fixture.dependencies,
      }),
      /simulated interruption/u,
    );
    const pending = await fixture.readPending();
    assert.ok(pending);
    const savedBytes = await readFile(join(fixture.stateDirectory, `${pending.operationId}.json`));
    const status = await runFirstTestplayMigrationForTest("--status", {
      ...entry,
      dependencies: fixture.dependencies,
    });
    assert.equal(status.state, "NOT_FOUND");
    assert.deepEqual(await readFile(join(fixture.stateDirectory, `${pending.operationId}.json`)), savedBytes);
    assert.deepEqual(await fixture.readCurrent(), fixture.current);
    assert.ok(await fixture.readPending());

    const resumed = await runFirstTestplayMigrationForTest("--resume", {
      ...entry,
      dependencies: fixture.dependencies,
    });
    assert.equal(resumed.state, "INSTALLED_NO_FRESHNESS_VERIFIED");
    assert.equal(resumed.operationId, pending.operationId);
    assert.equal(fixture.posts.length, 2);
    assert.equal(fixture.posts[0].operationId, fixture.posts[1].operationId);
    assert.ok(fixture.posts[0].request.equals(fixture.posts[1].request));
    assert.equal((await fixture.readCurrent()).epoch, "8");
    assert.equal(await fixture.readPending(), null);
  } finally {
    await fixture.close();
  }
});

test("NOT_FOUND after expiry preserves the operation and does not resend", async () => {
  const fixture = await migrationFixture();
  try {
    await prepareMigration(fixture);
    fixture.setPostBehavior("fail-before-send");
    await assert.rejects(
      refreshRuntimeConfigForTest(fixture.configPath, "--apply", {
        migrationApprovalPath: fixture.migrationPath,
        dependencies: fixture.dependencies,
      }),
      /simulated interruption/u,
    );
    const pending = await fixture.readPending();
    const savedPath = join(fixture.stateDirectory, `${pending.operationId}.json`);
    const savedBytes = await readFile(savedPath);
    const pendingBytes = await readFile(join(fixture.stateDirectory, "pending.json"));
    const payload = payloadFrom(Buffer.from(
      JSON.parse(savedBytes).manifest_bytes_base64url,
      "base64url",
    ));
    fixture.dependencies.now = () => Date.parse(payload.expires_at) + 1_000;

    const status = await refreshRuntimeConfigForTest(fixture.configPath, "--status", {
      dependencies: fixture.dependencies,
    });
    assert.equal(status.state, "NOT_FOUND");
    await assert.rejects(
      refreshRuntimeConfigForTest(fixture.configPath, "--resume", {
        dependencies: fixture.dependencies,
      }),
      (error) => {
        assert.match(error.message, /no request was sent/u);
        assert.match(error.message, /pending operation is preserved/u);
        assert.match(error.message, /expired|reference/u);
        return true;
      },
    );
    assert.equal(fixture.posts.length, 1);
    assert.deepEqual(await readFile(savedPath), savedBytes);
    assert.deepEqual(await readFile(join(fixture.stateDirectory, "pending.json")), pendingBytes);
    assert.deepEqual(await fixture.readCurrent(), fixture.current);
    assert.deepEqual(fixture.getPublishedManifest(), Buffer.from(fixture.oldFixture.manifestBytes));
  } finally {
    await fixture.close();
  }
});

test("lost install response is recovered by status without resending; mismatched readback stays pending", async (t) => {
  await t.test("Coordinator installed before response loss", async () => {
    const fixture = await migrationFixture();
    try {
      await prepareMigration(fixture);
      fixture.setPostBehavior("install-then-drop-response");
      await assert.rejects(
        refreshRuntimeConfigForTest(fixture.configPath, "--apply", {
          migrationApprovalPath: fixture.migrationPath,
          dependencies: fixture.dependencies,
        }),
        /lost Coordinator response/u,
      );
      const pending = await fixture.readPending();
      const savedOperationPath = join(fixture.stateDirectory, `${pending.operationId}.json`);
      const savedOperationRaw = await readFile(savedOperationPath);
      const savedOperation = JSON.parse(savedOperationRaw);
      const payload = payloadFrom(Buffer.from(savedOperation.manifest_bytes_base64url, "base64url"));
      fixture.dependencies.now = () => Date.parse(payload.expires_at) + 1_000;
      const pendingRaw = await readFile(join(fixture.stateDirectory, "pending.json"));
      const status = await refreshRuntimeConfigForTest(fixture.configPath, "--status", {
        dependencies: fixture.dependencies,
      });
      assert.equal(status.state, "INSTALLED_READBACK_VERIFIED");
      assert.equal((await fixture.readCurrent()).epoch, "7");
      assert.ok(await fixture.readPending());
      assert.deepEqual(await readFile(join(fixture.stateDirectory, "pending.json")), pendingRaw);
      assert.deepEqual(await readFile(savedOperationPath), savedOperationRaw);
      const resumed = await refreshRuntimeConfigForTest(fixture.configPath, "--resume", {
        dependencies: fixture.dependencies,
      });
      assert.equal(resumed.state, "INSTALLED_NO_FRESHNESS_VERIFIED");
      assert.equal(resumed.operationId, pending.operationId);
      assert.equal(fixture.posts.length, 1);
      assert.equal(resumed.releaseRecordSha256, undefined);
      assert.equal((await fixture.readCurrent()).epoch, "8");
      assert.equal(await fixture.readPending(), null);
    } finally {
      await fixture.close();
    }
  });

  await t.test("Coordinator install with different public bytes is not committed locally", async () => {
    const fixture = await migrationFixture();
    try {
      await prepareMigration(fixture);
      fixture.setPostBehavior("install-wrong-readback");
      await assert.rejects(
        refreshRuntimeConfigForTest(fixture.configPath, "--apply", {
          migrationApprovalPath: fixture.migrationPath,
          dependencies: fixture.dependencies,
        }),
        /Published Manifest differs/u,
      );
      assert.equal((await fixture.readCurrent()).epoch, "7");
      assert.ok(await fixture.readPending());
      assert.deepEqual(fixture.getPublishedManifest(), Buffer.from(fixture.oldFixture.manifestBytes));
    } finally {
      await fixture.close();
    }
  });
});

test("preview reports a changed candidate without signing or publishing it", async () => {
  const workerSourceSha = "a109fd4c26ee83b2d4d9a231c4ccbbb867f859f6";
  const fixture = await migrationFixture({ candidateOptions: { workerSourceSha } });
  try {
    const config = JSON.parse(await readFile(fixture.configPath, "utf8"));
    delete config.approvedConfigurationSha256;
    await writeFile(fixture.configPath, JSON.stringify(config));
    const preview = await refreshRuntimeConfigForTest(fixture.configPath, "--preview", {
      dependencies: {
        ...fixture.dependencies,
        buildCandidate: () => ({ prepared: fixture.successor.prepared }),
        createSuccessorApproval: () => assert.fail("preview reached the approval signer"),
        prepareReleaseUpdate: () => assert.fail("preview prepared a signed Manifest"),
      },
    });
    assert.equal(preview.state, "CANDIDATE_PREVIEW_NO_PUBLICATION");
    assert.equal(preview.source.worker_git_commit_sha, workerSourceSha);
    assert.equal(preview.approvedConfigurationSha256, fixture.nextConfigurationSha256);
    assert.equal(fixture.posts.length, 0);
    assert.equal(await fixture.readPending(), null);
    assert.deepEqual(await fixture.readCurrent(), fixture.current);
  } finally {
    await fixture.close();
  }
});

test("migration approvals are addressed by installed predecessor and selected successor", async () => {
  const fixture = await migrationFixture();
  try {
    const selected = await migrationApprovalPathForConfig(fixture.configPath);
    assert.ok(selected.endsWith(`-${fixture.nextConfigurationSha256}.json`));
    const alternativeDigest = sha256("another candidate");
    const config = JSON.parse(await readFile(fixture.configPath, "utf8"));
    await writeFile(fixture.configPath, JSON.stringify({ ...config, approvedConfigurationSha256: alternativeDigest }));
    const alternative = await migrationApprovalPathForConfig(fixture.configPath);
    assert.ok(alternative.endsWith(`-${alternativeDigest}.json`));
    assert.notEqual(alternative, selected);

    const legacy = join(fixture.stateDirectory, "migration-approvals",
      `${fixture.current.epoch}-${fixture.current.manifestSha256}.json`);
    await mkdir(join(fixture.stateDirectory, "migration-approvals"), { mode: 0o700 });
    await privateWrite(legacy, fixture.migrationRaw);
    assert.equal(await migrationApprovalPathForConfig(fixture.configPath), alternative);
    await writeFile(fixture.configPath, JSON.stringify(config));
    assert.equal(await migrationApprovalPathForConfig(fixture.configPath), legacy);
  } finally {
    await fixture.close();
  }
});
