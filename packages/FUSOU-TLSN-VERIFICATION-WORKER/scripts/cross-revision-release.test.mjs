#!/usr/bin/env node

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  A109_CROSS_REVISION_POLICY,
  CANDIDATE_REQUIRED_CHECKS,
  CANDIDATE_REQUIRED_JOBS,
  CANDIDATE_WORKFLOW_PATH,
  CROSS_REVISION_REQUIRED_JOB,
  CROSS_REVISION_CONFIG_PATH,
  WORKER_REQUIRED_CHECKS,
} from "./candidate-validation-policy.mjs";
import {
  assertVerifiedCrossRevisionCandidateProof,
  verifyCrossRevisionCandidateAttestation,
} from "./candidate-validation-attestation.mjs";
import {
  acquireAppWorkerReference,
  activeDeployment,
  approvedProductionRelease,
} from "./app-worker-deployment-reference.mjs";
import {
  parseCrossRevisionOperatorTemplate,
  prepareCrossRevisionOperatorRecord,
  writeCrossRevisionOperatorRecord,
} from "./capture-cross-revision-operator-record.mjs";
import {
  account,
  controls,
  controlPlaneResponse,
  environment,
  manifest,
  release as baseRelease,
  version1,
} from "./app-worker-reference-fixture.mjs";
import { assertBuildReference, assertWorkerReference } from "./app-build-handoff.mjs";
import { WASM_ARTIFACT_NAMES } from "./wasm-provenance.mjs";
import { validateWorkerWranglerConfig } from "./candidate-validation.mjs";
import { canonicalJson } from "./production-trust-contract.mjs";

const validationSha = "b".repeat(40);
const runId = "49149999999";
const runAttempt = "2";
const artifactId = 9001;
const workflowBranch = "tlsn-first-testplay-candidate";
const readToken = "test-github-read-token";
const hexSha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const base64UrlSha256 = (bytes) => createHash("sha256").update(bytes).digest("base64url");
const gitBlobSha1 = (bytes) => createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");

function operatorTemplate({ target, workerName, logicalDeploymentId, deployment, workerConfig }) {
  return parseCrossRevisionOperatorTemplate(Buffer.from(JSON.stringify({
    schema_version: 1,
    scope: "fusou-tlsn-operator-cross-revision-worker-reference-template",
    product_source_sha: A109_CROSS_REVISION_POLICY.product_sha,
    repository: "tsukasa-u/FUSOU",
    cloudflare: {
      account_id: account,
      script_name: workerName,
      deployment_id: deployment.deployment_id,
      version_id: version1,
      logical_deployment_id: logicalDeploymentId,
    },
    verifier_key_id: "verifier-production-test",
    wasm_sha256: A109_CROSS_REVISION_POLICY.worker_wasm_sha256,
    public_manifest_sha256: target.public_manifest_sha256,
    wrangler_config_path: workerConfig.path,
    wrangler_config_sha256: workerConfig.sha256,
  })));
}

const crc32Table = Uint32Array.from({ length: 256 }, (_, value) => {
  let crc = value;
  for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  return crc >>> 0;
});

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crc32Table[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function zipSingleFile(name, bytes) {
  const nameBytes = Buffer.from(name);
  const checksum = crc32(bytes);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0, 6);
  local.writeUInt16LE(0, 8);
  local.writeUInt32LE(checksum, 14);
  local.writeUInt32LE(bytes.length, 18);
  local.writeUInt32LE(bytes.length, 22);
  local.writeUInt16LE(nameBytes.length, 26);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0, 8);
  central.writeUInt16LE(0, 10);
  central.writeUInt32LE(checksum, 16);
  central.writeUInt32LE(bytes.length, 20);
  central.writeUInt32LE(bytes.length, 24);
  central.writeUInt16LE(nameBytes.length, 28);
  const centralDirectory = Buffer.concat([central, nameBytes]);

  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(local.length + nameBytes.length + bytes.length, 16);
  return Buffer.concat([local, nameBytes, bytes, centralDirectory, end]);
}

function workerConfigBytes(workerName, accountId = "1234567890abcdef1234567890abcdef") {
  return Buffer.from(`account_id = "${accountId}"
main = "src/index.ts"
compatibility_date = "2026-09-07"
workers_dev = false
preview_urls = false

[[rules]]
type = "CompiledWasm"
globs = ["**/*.wasm"]

[env.production]
name = "${workerName}"
workers_dev = false
preview_urls = false
routes = [{ pattern = "tlsn-verify.fusou.dev/*" }]

[env.production.version_metadata]
binding = "CF_VERSION_METADATA"

[[env.production.durable_objects.bindings]]
name = "TLSN_BINDINGS"
class_name = "TlsnBindingAuthorityDurableObject"

[[env.production.r2_buckets]]
binding = "TLSN_PRESENTATIONS"
bucket_name = "fusou-tlsn-verification-production"

[[env.production.queues.producers]]
binding = "TLSN_VERIFICATION_QUEUE"
queue = "fusou-tlsn-verification-production"

[[env.production.queues.consumers]]
queue = "fusou-tlsn-verification-production"
max_batch_size = 1

[env.production.vars]
TLSN_ENVIRONMENT = "production"
TLSN_DEPLOYMENT_ROLE = "production"
TLSN_PRODUCTION_EXECUTION_MODE = "queue"
TLSN_PRODUCTION_WORKER_NAME = "${workerName}"
`);
}

async function createFixture({
  changeReport = (report) => report,
  changeJobs = (jobs) => jobs,
  changeWorkflow = (workflow) => workflow,
  corruptWasm = false,
  runAttempt: reportedAttempt = runAttempt,
  target: suppliedTarget,
  workerConfigAccountId = "1234567890abcdef1234567890abcdef",
  event = "workflow_dispatch",
  validationConfig = false,
  publicMetadata = false,
} = {}) {
  const workflowBytes = await readFile(new URL("../../../.github/workflows/tlsn-testplay-candidate.yml", import.meta.url));
  const workflowBlobSha1 = gitBlobSha1(workflowBytes);
  const target = suppliedTarget ?? {
    worker_name: "fusou-tlsn-production",
    logical_deployment_id: "cross-revision-deployment-test",
    public_manifest_sha256: base64UrlSha256(Buffer.from("public manifest")),
  };
  const configPath = validationConfig ? CROSS_REVISION_CONFIG_PATH :
    "packages/FUSOU-TLSN-VERIFICATION-WORKER/wrangler.production.toml";
  const baseConfigRaw = workerConfigBytes(target.worker_name, workerConfigAccountId);
  const configRaw = validationConfig ? Buffer.from(`keep_vars = true\n${baseConfigRaw}` +
    `TLSN_PRODUCTION_DEPLOYMENT_ID = "${target.logical_deployment_id}"\n` +
    `TLSN_GIT_COMMIT_SHA = "${A109_CROSS_REVISION_POLICY.product_sha}"\n`) : baseConfigRaw;
  const workerConfig = {
    ...validateWorkerWranglerConfig(configRaw, {
      path: configPath,
      target: { ...target, worker_domain: A109_CROSS_REVISION_POLICY.worker_domain },
    }),
    blob_sha1: gitBlobSha1(configRaw),
  };
  const provenanceRaw = await readFile(new URL("../fixtures/cross-revision/a109-wasm-provenance.json", import.meta.url));
  const artifactBytes = new Map(await Promise.all(WASM_ARTIFACT_NAMES.map(async (name) => [
    name,
    await readFile(new URL(`../fixtures/cross-revision/a109-worker-artifacts/${name}`, import.meta.url)),
  ])));
  if (corruptWasm) artifactBytes.set(A109_CROSS_REVISION_POLICY.worker_wasm_name, Buffer.from("tampered wasm"));
  const artifactFiles = new Map([
    ["candidate-validation.json", Buffer.alloc(0)],
    ["release-report.json", Buffer.alloc(0)],
    ...[...artifactBytes].map(([name, bytes]) => [`worker-${name}`, bytes]),
    ["worker-fixed-wasm-provenance.json", provenanceRaw],
  ]);
  const report = changeReport({
    schema_version: 1,
    scope: "fusou-cross-revision-candidate-validation-v1",
    repository: "tsukasa-u/FUSOU",
    product_source_sha: A109_CROSS_REVISION_POLICY.product_sha,
    validation_source_sha: validationSha,
    workflow: {
      path: CANDIDATE_WORKFLOW_PATH,
      blob_sha1: workflowBlobSha1,
      workflow_sha: validationSha,
      run_id: runId,
      run_attempt: reportedAttempt,
      event,
      ref: `refs/heads/${workflowBranch}`,
      required_jobs: CANDIDATE_REQUIRED_JOBS,
    },
    target: { status: "PASS", ...target, worker_domain: A109_CROSS_REVISION_POLICY.worker_domain },
    checks: Object.fromEntries(CANDIDATE_REQUIRED_CHECKS.map((check) => [
      check,
      { status: check === "proxy-cargo-fetch-locked" ? "FAIL" : "PASS" },
    ])),
    required_check_statuses: Object.fromEntries(CANDIDATE_REQUIRED_CHECKS.map((check) => [
      check, check === "proxy-cargo-fetch-locked" ? "FAIL" : "PASS",
    ])),
    worker_predeploy: {
      status: "WORKER_PREDEPLOY_PASSED",
      scope: "worker-artifact-only",
      blockers: [],
      required_check_statuses: Object.fromEntries(WORKER_REQUIRED_CHECKS.map((check) => [check, "PASS"])),
    },
    readiness: {
      status: "BLOCKED",
      blockers: ["proxy-cargo-fetch-locked", "app-artifact-not-checked", "notary-artifact-not-checked"],
      app_artifact_status: "NOT_CHECKED",
      notary_artifact_status: "NOT_CHECKED",
      scope: "full-product-release",
    },
    worker_config: workerConfig,
    worker_artifacts: {
      status: "PASS",
      wasm: {
        name: A109_CROSS_REVISION_POLICY.worker_wasm_name,
        byte_length: A109_CROSS_REVISION_POLICY.worker_wasm_bytes,
        sha256: A109_CROSS_REVISION_POLICY.worker_wasm_sha256,
      },
      artifact_files: WASM_ARTIFACT_NAMES.map((name) => ({
        name,
        byte_length: artifactBytes.get(name).byteLength,
        sha256: base64UrlSha256(artifactBytes.get(name)),
      })),
      fixed_provenance_sha256_hex: A109_CROSS_REVISION_POLICY.original_provenance_sha256_hex,
      source_commit_binding: A109_CROSS_REVISION_POLICY.product_sha,
      source_tree_status: "CLEAN",
    },
    product_checkout: {
      initial: { head: A109_CROSS_REVISION_POLICY.product_sha, clean: true },
      final: { head: A109_CROSS_REVISION_POLICY.product_sha, clean: true },
    },
  });
  const reportRaw = Buffer.from(`${canonicalJson(report)}\n`);
  artifactFiles.set("candidate-validation.json", reportRaw);
  artifactFiles.set("release-report.json", reportRaw);
  const transport = Buffer.from(canonicalJson({
    schema_version: 1,
    scope: "fusou-release-transport-v1",
    files: Object.fromEntries([...artifactFiles].map(([name, bytes]) => [name, bytes.toString("base64url")])),
  }));
  const archive = zipSingleFile("release-transport.json", transport);
  const artifact = {
    id: artifactId,
    name: `fusou-cross-revision-candidate-${runId}-${runAttempt}`,
    size_in_bytes: archive.length,
    digest: `sha256:${hexSha256(archive)}`,
    expired: false,
    workflow_run: {
      id: Number(runId),
      head_sha: validationSha,
      head_branch: workflowBranch,
      repository_id: 22,
      head_repository_id: 22,
    },
  };
  const jobs = changeJobs([...CANDIDATE_REQUIRED_JOBS, CROSS_REVISION_REQUIRED_JOB].map((name) => ({
    name,
    status: "completed",
    conclusion: "success",
    steps: name === CROSS_REVISION_REQUIRED_JOB ? [
      { name: "Inspect selected product source and package cross-revision evidence", status: "completed", conclusion: "success" },
      { name: "Read back and verify uploaded cross-revision evidence", status: "completed", conclusion: "success" },
    ] : [],
  })));
  const run = {
    id: Number(runId),
    run_attempt: Number(runAttempt),
    status: "completed",
    conclusion: "success",
    event,
    head_sha: validationSha,
    head_branch: workflowBranch,
    workflow_id: 812,
    repository: { id: 22, full_name: "tsukasa-u/FUSOU" },
    head_repository: { id: 22, full_name: "tsukasa-u/FUSOU" },
  };
  const workflow = changeWorkflow({ path: CANDIDATE_WORKFLOW_PATH, state: "active" });
  const contents = {
    type: "file",
    encoding: "base64",
    content: workflowBytes.toString("base64"),
    sha: workflowBlobSha1,
  };
  const candidateValidation = {
    workflow_path: CANDIDATE_WORKFLOW_PATH,
    run_id: runId,
    run_attempt: runAttempt,
    validation_source_sha: validationSha,
    workflow_blob_sha1: workflowBlobSha1,
    artifact_id: artifactId,
    artifact_name: artifact.name,
    artifact_digest: artifact.digest,
    artifact_byte_length: artifact.size_in_bytes,
    report_sha256: base64UrlSha256(reportRaw),
    product_source_sha: A109_CROSS_REVISION_POLICY.product_sha,
    validation_scope: "worker-artifact-only",
    worker_wasm_sha256: A109_CROSS_REVISION_POLICY.worker_wasm_sha256,
    worker_wasm_byte_length: A109_CROSS_REVISION_POLICY.worker_wasm_bytes,
    fixed_provenance_sha256_hex: A109_CROSS_REVISION_POLICY.original_provenance_sha256_hex,
    worker_config: workerConfig,
    target,
  };

  const fetchImpl = async (input, options = {}) => {
    const url = new URL(String(input));
    if (url.hostname === "api.github.com") {
      assert.equal(options.headers?.Authorization, publicMetadata ? undefined : `Bearer ${readToken}`);
      if (url.pathname === `/repos/tsukasa-u/FUSOU/actions/runs/${runId}`) return Response.json(run);
      if (url.pathname === `/repos/tsukasa-u/FUSOU/actions/workflows/812`) return Response.json(workflow);
      if (url.pathname === `/repos/tsukasa-u/FUSOU/contents/${CANDIDATE_WORKFLOW_PATH}`) return Response.json(contents);
      if (url.pathname === `/repos/tsukasa-u/FUSOU/contents/${configPath}`) {
        assert.equal(url.searchParams.get("ref"), validationConfig ? validationSha : A109_CROSS_REVISION_POLICY.product_sha);
        return Response.json({
          type: "file",
          encoding: "base64",
          content: configRaw.toString("base64"),
          sha: workerConfig.blob_sha1,
        });
      }
      if (url.pathname === `/repos/tsukasa-u/FUSOU/actions/runs/${runId}/attempts/${runAttempt}/jobs`) {
        return Response.json({ total_count: jobs.length, jobs });
      }
      if (url.pathname === `/repos/tsukasa-u/FUSOU/actions/runs/${runId}/artifacts`) {
        return Response.json({ total_count: 1, artifacts: [artifact] });
      }
      if (url.pathname === `/repos/tsukasa-u/FUSOU/actions/artifacts/${artifactId}`) return Response.json(artifact);
      if (url.pathname === `/repos/tsukasa-u/FUSOU/actions/artifacts/${artifactId}/zip`) {
        assert.equal(publicMetadata, false, "a saved ZIP must not reach the download endpoint");
        return new Response(null, { status: 302, headers: { location: "https://artifact-storage.example.test/archive" } });
      }
      throw new Error(`unexpected GitHub API request: ${url.pathname}`);
    }
    if (url.hostname === "artifact-storage.example.test") {
      assert.equal(options.headers?.Authorization, undefined);
      return new Response(archive);
    }
    throw new Error(`unexpected mock request host: ${url.hostname}`);
  };

  return { target, artifact, archive, candidateValidation, fetchImpl, report, reportRaw, workflowBlobSha1 };
}

test("production Wrangler identity rejects config substitution and secret-bearing settings", () => {
  const target = {
    worker_name: "fusou-tlsn-verification-production",
    worker_domain: A109_CROSS_REVISION_POLICY.worker_domain,
  };
  const raw = workerConfigBytes(target.worker_name);
  const config = validateWorkerWranglerConfig(raw, {
    path: "packages/FUSOU-TLSN-VERIFICATION-WORKER/wrangler.production.toml",
    target,
  });
  assert.equal(config.account_id, "1234567890abcdef1234567890abcdef");
  assert.equal(config.worker_name, target.worker_name);
  assert.equal(config.environment, "production");
  assert.equal(config.worker_domain, target.worker_domain);
  assert.equal(config.sha256, base64UrlSha256(raw));
  assert.match(config.binding_inventory_sha256, /^[A-Za-z0-9_-]{43}$/u);

  const invalid = [
    { raw: workerConfigBytes("another-production-worker"), path: "packages/FUSOU-TLSN-VERIFICATION-WORKER/wrangler.production.toml" },
    { raw: Buffer.from(raw.toString().replace("1234567890abcdef1234567890abcdef", "0".repeat(31))),
      path: "packages/FUSOU-TLSN-VERIFICATION-WORKER/wrangler.production.toml" },
    { raw: Buffer.from(raw.toString().replace("tlsn-verify.fusou.dev/*", "wrong.example.test/*")),
      path: "packages/FUSOU-TLSN-VERIFICATION-WORKER/wrangler.production.toml" },
    { raw: Buffer.from(raw.toString().replace('binding = "TLSN_VERIFICATION_QUEUE"', 'binding = "WRONG_QUEUE"')),
      path: "packages/FUSOU-TLSN-VERIFICATION-WORKER/wrangler.production.toml" },
    { raw: Buffer.from(raw.toString().replace('TLSN_ENVIRONMENT = "production"', 'TLSN_API_TOKEN = "not-a-secret"')),
      path: "packages/FUSOU-TLSN-VERIFICATION-WORKER/wrangler.production.toml" },
    { raw, path: "packages/FUSOU-TLSN-VERIFICATION-WORKER/../wrangler.production.toml" },
  ];
  for (const candidate of invalid) {
    assert.throws(() => validateWorkerWranglerConfig(candidate.raw, { path: candidate.path, target }),
      /Worker Wrangler config/u);
  }
});

test("cross-revision evidence binds GitHub run, workflow, required jobs, artifact and exact a109 bytes", async () => {
  const fixture = await createFixture();
  const proof = await verifyCrossRevisionCandidateAttestation({
    candidateValidation: fixture.candidateValidation,
    token: readToken,
    fetchImpl: fixture.fetchImpl,
  });
  assertVerifiedCrossRevisionCandidateProof(proof, fixture.candidateValidation);
  assert.throws(() => assertVerifiedCrossRevisionCandidateProof({}, fixture.candidateValidation),
    /not independently verified/u);
  assert.equal(fixture.report.checks["proxy-cargo-fetch-locked"].status, "FAIL");
  assert.equal(fixture.report.worker_predeploy.status, "WORKER_PREDEPLOY_PASSED");
  assert.equal(fixture.report.readiness.status, "BLOCKED");
  assert.equal(fixture.report.readiness.scope, "full-product-release");
});

test("saved candidate ZIP is admitted only against public GitHub metadata and exact bytes", async () => {
  const fixture = await createFixture({ publicMetadata: true });
  const inputs = { candidateValidation: fixture.candidateValidation, fetchImpl: fixture.fetchImpl };
  const proof = await verifyCrossRevisionCandidateAttestation({ ...inputs, archiveBytes: fixture.archive });
  assertVerifiedCrossRevisionCandidateProof(proof, fixture.candidateValidation);
  const changed = Buffer.from(fixture.archive);
  changed[0] ^= 1;
  await assert.rejects(verifyCrossRevisionCandidateAttestation({ ...inputs, archiveBytes: changed }), /ZIP size\/digest mismatch/u);
  await assert.rejects(verifyCrossRevisionCandidateAttestation(inputs), /read token or a downloaded Artifact ZIP/u);
});

test("candidate push accepts only the validation revision's fixed config and the hosted event", async () => {
  const accepted = await createFixture({ event: "push", validationConfig: true });
  const proof = await verifyCrossRevisionCandidateAttestation({
    candidateValidation: accepted.candidateValidation,
    token: readToken,
    fetchImpl: accepted.fetchImpl,
  });
  assertVerifiedCrossRevisionCandidateProof(proof, accepted.candidateValidation);

  for (const fixture of [
    await createFixture({ event: "push" }),
    await createFixture({ event: "push", validationConfig: true, changeReport(report) {
      report.workflow.event = "workflow_dispatch";
      return report;
    } }),
  ]) {
    await assert.rejects(verifyCrossRevisionCandidateAttestation({
      candidateValidation: fixture.candidateValidation,
      token: readToken,
      fetchImpl: fixture.fetchImpl,
    }), /fixed approval-scoped Wrangler config|not bound to the GitHub workflow run/u);
  }
});

test("cross-revision attestation rejects source, artifact, provenance, workflow, run, attempt and target changes", async () => {
  const fixture = await createFixture();
  const changes = [
    (record) => { record.product_source_sha = "e5e6d1caa6903c28ac273026fdec886d0c06cde2"; },
    (record) => { record.worker_wasm_sha256 = "A".repeat(43); },
    (record) => { record.fixed_provenance_sha256_hex = "0".repeat(64); },
    (record) => { record.workflow_path = ".github/workflows/other.yml"; },
    (record) => { record.workflow_blob_sha1 = "0".repeat(40); },
    (record) => { record.artifact_digest = "sha256:" + "0".repeat(64); },
    (record) => { record.report_sha256 = "A".repeat(43); },
    (record) => { record.artifact_id += 1; },
    (record) => { record.artifact_name = "unexpected-artifact"; },
    (record) => { record.artifact_byte_length += 1; },
    (record) => { record.run_id = "49140000000"; },
    (record) => { record.run_attempt = "3"; },
    (record) => { record.target.worker_name = "different-worker"; },
    (record) => { record.target.logical_deployment_id = "different-deployment"; },
    (record) => { record.target.public_manifest_sha256 = "A".repeat(43); },
    (record) => { record.worker_config.path = "packages/FUSOU-TLSN-VERIFICATION-WORKER/wrangler.other.toml"; },
    (record) => { record.worker_config.sha256 = "A".repeat(43); },
    (record) => { record.worker_config.blob_sha1 = "0".repeat(40); },
    (record) => { record.worker_config.binding_inventory_sha256 = "A".repeat(43); },
    (record) => { record.worker_config.account_id = "0".repeat(32); },
    (record) => { record.worker_config.worker_domain = "wrong.example.test"; },
  ];
  for (const change of changes) {
    const record = structuredClone(fixture.candidateValidation);
    change(record);
    await assert.rejects(verifyCrossRevisionCandidateAttestation({
      candidateValidation: record,
      token: readToken,
      fetchImpl: fixture.fetchImpl,
    }));
  }
});

test("cross-revision attestation rejects skipped jobs, failed evidence steps, and altered artifact bytes", async () => {
  const skippedJob = await createFixture({
    changeJobs: (jobs) => jobs.map((job, index) => index === 1 ? { ...job, conclusion: "skipped" } : job),
  });
  await assert.rejects(verifyCrossRevisionCandidateAttestation({
    candidateValidation: skippedJob.candidateValidation,
    token: readToken,
    fetchImpl: skippedJob.fetchImpl,
  }), /required job did not succeed/u);

  const skippedStep = await createFixture({
    changeJobs: (jobs) => jobs.map((job) => job.name === CROSS_REVISION_REQUIRED_JOB ? {
      ...job,
      steps: job.steps.map((step) => step.name.startsWith("Read back") ? { ...step, conclusion: "skipped" } : step),
    } : job),
  });
  await assert.rejects(verifyCrossRevisionCandidateAttestation({
    candidateValidation: skippedStep.candidateValidation,
    token: readToken,
    fetchImpl: skippedStep.fetchImpl,
  }), /required step did not succeed/u);

  const changedArtifact = await createFixture({ corruptWasm: true });
  await assert.rejects(verifyCrossRevisionCandidateAttestation({
    candidateValidation: changedArtifact.candidateValidation,
    token: readToken,
    fetchImpl: changedArtifact.fetchImpl,
  }));
});

test("cross-revision attestation rejects inconsistent pass summaries, blockers and source binding", async () => {
  const mutations = [
    (report) => {
      report.readiness.blockers = ["app-artifact-not-checked", "notary-artifact-not-checked"];
    },
    (report) => { report.worker_predeploy.status = "BLOCKED"; },
    (report) => { report.worker_predeploy.required_check_statuses["worker-wrangler-config"] = "FAIL"; },
    (report) => { report.target.status = "FAIL"; },
    (report) => { report.worker_artifacts.source_commit_binding = "e5e6d1caa6903c28ac273026fdec886d0c06cde2"; },
    (report) => { report.worker_artifacts.source_tree_status = "DIRTY"; },
    (report) => { report.worker_config.sha256 = "A".repeat(43); },
  ];
  for (const changeReport of mutations) {
    const fixture = await createFixture({ changeReport });
    await assert.rejects(verifyCrossRevisionCandidateAttestation({
      candidateValidation: fixture.candidateValidation,
      token: readToken,
      fetchImpl: fixture.fetchImpl,
    }));
  }
});

test("operator-wrangler-v2 accepts verified distinct validation and product SHAs without changing v1", async () => {
  const publicManifestRaw = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
  const env = {
    ...environment,
    TLSN_GIT_COMMIT_SHA: A109_CROSS_REVISION_POLICY.product_sha,
    TLSN_GITHUB_READ_TOKEN: readToken,
  };
  const target = {
    worker_name: env.TLSN_PRODUCTION_WORKER_NAME,
    logical_deployment_id: env.TLSN_PRODUCTION_DEPLOYMENT_ID,
    public_manifest_sha256: base64UrlSha256(publicManifestRaw),
  };
  const fixture = await createFixture({ target, workerConfigAccountId: account });
  const proof = await verifyCrossRevisionCandidateAttestation({
    candidateValidation: fixture.candidateValidation,
    token: readToken,
    fetchImpl: fixture.fetchImpl,
  });
  const deployment = activeDeployment(controls(baseRelease).deployment);
  const template = operatorTemplate({
    target,
    workerName: env.TLSN_PRODUCTION_WORKER_NAME,
    logicalDeploymentId: env.TLSN_PRODUCTION_DEPLOYMENT_ID,
    deployment,
    workerConfig: fixture.candidateValidation.worker_config,
  });
  assert.throws(() => parseCrossRevisionOperatorTemplate(Buffer.from(JSON.stringify({
    ...template,
    wasm_sha256: "A".repeat(43),
  }))), /fixed product, artifact or deployment contract/u);
  assert.throws(() => prepareCrossRevisionOperatorRecord({
    template: { ...template, wrangler_config_sha256: "A".repeat(43) },
    publicManifestRaw,
    candidateValidation: fixture.candidateValidation,
  }), /does not match the operator template/u);
  assert.throws(() => prepareCrossRevisionOperatorRecord({
    template: { ...template, wrangler_config_path: "packages/FUSOU-TLSN-VERIFICATION-WORKER/wrangler.other.toml" },
    publicManifestRaw,
    candidateValidation: fixture.candidateValidation,
  }), /does not match the operator template/u);
  const prepared = prepareCrossRevisionOperatorRecord({
    template,
    publicManifestRaw,
    candidateValidation: fixture.candidateValidation,
  });
  assert.throws(() => prepareCrossRevisionOperatorRecord({
    template,
    publicManifestRaw: Buffer.from("different Manifest bytes"),
    candidateValidation: fixture.candidateValidation,
  }), /does not match the operator template/u);
  const outputDirectory = await mkdtemp(join(tmpdir(), "fusou-cross-revision-record-"));
  try {
    const outputPath = join(outputDirectory, "operator-record.json");
    const written = await writeCrossRevisionOperatorRecord(outputPath, prepared);
    assert.deepEqual(written, {
      output_path: outputPath,
      operator_record_sha256: prepared.operator_record_sha256,
    });
    assert.deepEqual(await readFile(outputPath), prepared.raw);
    assert.equal((await stat(outputPath)).mode & 0o777, 0o600);
    await assert.rejects(writeCrossRevisionOperatorRecord(outputPath, prepared), { code: "EEXIST" });
  } finally {
    await rm(outputDirectory, { recursive: true, force: true });
  }
  const operatorRecord = prepared.record;
  const operatorDeploymentRaw = prepared.raw;
  env.TLSN_OPERATOR_DEPLOYMENT_APPROVED_SHA256 = prepared.operator_record_sha256;
  const options = { operatorDeploymentRaw, publicManifestRaw, crossRevisionProof: proof };
  const release = approvedProductionRelease(env, undefined, manifest, options);
  assert.equal(release.context.deployment_method, "operator-wrangler-v2");
  assert.equal(release.context.candidate_validation.validation_source_sha, validationSha);
  assert.equal(release.context.git_commit_sha, A109_CROSS_REVISION_POLICY.product_sha);

  const fetchImpl = async (url, requestOptions) => {
    if (["api.github.com", "artifact-storage.example.test"].includes(new URL(String(url)).hostname)) {
      return fixture.fetchImpl(url, requestOptions);
    }
    return Response.json(controlPlaneResponse(String(url), release));
  };
  const reference = await acquireAppWorkerReference({
    environment: env,
    publicManifest: manifest,
    ...options,
    fetchImpl,
  });
  assert.equal(reference.release_context.deployment_method, "operator-wrangler-v2");
  assert.equal(assertWorkerReference(reference, A109_CROSS_REVISION_POLICY.product_sha), reference);

  assert.throws(() => assertBuildReference(reference, A109_CROSS_REVISION_POLICY.product_sha),
    /Worker-only cross-revision evidence cannot authorize an APP build/u);
});

test("operator-wrangler-v2 rejects missing proof, wrong approval digest and target substitution", async () => {
  const publicManifestRaw = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
  const env = {
    ...environment,
    TLSN_GIT_COMMIT_SHA: A109_CROSS_REVISION_POLICY.product_sha,
    TLSN_GITHUB_READ_TOKEN: readToken,
  };
  const target = {
    worker_name: env.TLSN_PRODUCTION_WORKER_NAME,
    logical_deployment_id: env.TLSN_PRODUCTION_DEPLOYMENT_ID,
    public_manifest_sha256: base64UrlSha256(publicManifestRaw),
  };
  const fixture = await createFixture({ target, workerConfigAccountId: account });
  const deployment = activeDeployment(controls(baseRelease).deployment);
  const template = operatorTemplate({
    target,
    workerName: env.TLSN_PRODUCTION_WORKER_NAME,
    logicalDeploymentId: env.TLSN_PRODUCTION_DEPLOYMENT_ID,
    deployment,
    workerConfig: fixture.candidateValidation.worker_config,
  });
  const prepared = prepareCrossRevisionOperatorRecord({
    template,
    publicManifestRaw,
    candidateValidation: fixture.candidateValidation,
  });
  const operatorDeploymentRaw = prepared.raw;
  env.TLSN_OPERATOR_DEPLOYMENT_APPROVED_SHA256 = prepared.operator_record_sha256;
  assert.throws(() => approvedProductionRelease(env, undefined, manifest, {
    operatorDeploymentRaw,
    publicManifestRaw,
  }), /not independently verified/u);
  assert.throws(() => approvedProductionRelease({
    ...env,
    TLSN_OPERATOR_DEPLOYMENT_APPROVED_SHA256: "A".repeat(43),
  }, undefined, manifest, {
    operatorDeploymentRaw,
    publicManifestRaw,
  }), /independent approval/u);

  const proof = await verifyCrossRevisionCandidateAttestation({
    candidateValidation: fixture.candidateValidation,
    token: readToken,
    fetchImpl: fixture.fetchImpl,
  });
  const wrongTargetRecord = structuredClone(prepared.record);
  wrongTargetRecord.candidate_validation.target.worker_name = "different-worker";
  const wrongTargetRaw = Buffer.from(`${JSON.stringify(wrongTargetRecord, null, 2)}\n`);
  assert.throws(() => approvedProductionRelease({
    ...env,
    TLSN_OPERATOR_DEPLOYMENT_APPROVED_SHA256: base64UrlSha256(wrongTargetRaw),
  }, undefined, manifest, {
    operatorDeploymentRaw: wrongTargetRaw,
    publicManifestRaw,
    crossRevisionProof: proof,
  }), /candidate evidence|deployment record/u);
});
