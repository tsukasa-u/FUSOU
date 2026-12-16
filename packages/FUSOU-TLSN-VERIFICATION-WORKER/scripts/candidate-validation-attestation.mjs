import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, readFile } from "node:fs/promises";
import { canonicalJson } from "./production-trust-contract.mjs";
import {
  A109_CROSS_REVISION_POLICY,
  CANDIDATE_REQUIRED_CHECKS,
  CANDIDATE_REQUIRED_JOBS,
  CANDIDATE_WORKFLOW_PATH,
  CANDIDATE_BRANCH,
  CROSS_REVISION_CONFIG_PATH,
  isCrossRevisionRunEvent,
  CROSS_REVISION_REQUIRED_JOB,
  WORKER_REQUIRED_CHECKS,
} from "./candidate-validation-policy.mjs";
import { assertReleaseWasmProof } from "../../../scripts/release-wasm-proof.mjs";
import { downloadGithubArtifact, MAX_ARCHIVE_BYTES, readTransportZip } from "../../../scripts/release-transport.mjs";
import { WASM_ARTIFACT_NAMES } from "./wasm-provenance.mjs";

const REPOSITORY = "tsukasa-u/FUSOU";
const ARTIFACT_PREFIX = "fusou-cross-revision-candidate";
const HEX_SHA256 = /^sha256:([a-f0-9]{64})$/u;
const BASE64URL_SHA256 = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/u;
const GIT_SHA = /^[a-f0-9]{40}$/u;
const POSITIVE_INTEGER = /^[1-9][0-9]*$/u;
const verifiedProofs = new WeakSet();

const sha256Hex = (bytes) => createHash("sha256").update(bytes).digest("hex");
const sha256Base64Url = (bytes) => createHash("sha256").update(bytes).digest("base64url");
const gitBlobSha1 = (bytes) => createHash("sha1").update(`blob ${bytes.byteLength}\0`).update(bytes).digest("hex");
const artifactName = (runId, attempt) => `${ARTIFACT_PREFIX}-${runId}-${attempt}`;
const apiRoot = `https://api.github.com/repos/${REPOSITORY}`;

function exactKeys(value, expected, label) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).sort().join("\0") !== [...expected].sort().join("\0")) {
    throw new Error(`candidate attestation has invalid ${label} fields`);
  }
}

function requireRecord(record) {
  exactKeys(record, [
    "workflow_path", "run_id", "run_attempt", "validation_source_sha", "workflow_blob_sha1",
    "artifact_id", "artifact_name", "artifact_digest", "artifact_byte_length", "report_sha256",
    "product_source_sha", "validation_scope", "worker_wasm_sha256", "worker_wasm_byte_length",
    "fixed_provenance_sha256_hex", "worker_config", "target",
  ], "record");
  exactKeys(record.target, ["worker_name", "logical_deployment_id", "public_manifest_sha256"], "target");
  exactKeys(record.worker_config, ["path", "sha256", "blob_sha1", "account_id", "worker_name", "environment",
    "worker_domain", "binding_inventory_sha256"], "Worker Wrangler config");
  if (record.workflow_path !== CANDIDATE_WORKFLOW_PATH ||
      !POSITIVE_INTEGER.test(record.run_id) || !POSITIVE_INTEGER.test(record.run_attempt) ||
      !GIT_SHA.test(record.validation_source_sha) || !/^[a-f0-9]{40}$/u.test(record.workflow_blob_sha1) ||
      !Number.isSafeInteger(record.artifact_id) || record.artifact_id < 1 ||
      record.artifact_name !== artifactName(record.run_id, record.run_attempt) ||
      !HEX_SHA256.test(record.artifact_digest) ||
      !Number.isSafeInteger(record.artifact_byte_length) || record.artifact_byte_length < 1 ||
      !BASE64URL_SHA256.test(record.report_sha256) ||
      record.product_source_sha !== A109_CROSS_REVISION_POLICY.product_sha ||
      record.validation_scope !== "worker-artifact-only" ||
      record.product_source_sha === record.validation_source_sha ||
      record.worker_wasm_sha256 !== A109_CROSS_REVISION_POLICY.worker_wasm_sha256 ||
      record.worker_wasm_byte_length !== A109_CROSS_REVISION_POLICY.worker_wasm_bytes ||
      record.fixed_provenance_sha256_hex !== A109_CROSS_REVISION_POLICY.original_provenance_sha256_hex ||
      !/^packages\/FUSOU-TLSN-VERIFICATION-WORKER\/[A-Za-z0-9_./-]+\.toml$/u.test(record.worker_config.path ?? "") ||
      record.worker_config.path.split("/").includes("..") ||
      !BASE64URL_SHA256.test(record.worker_config.sha256 ?? "") ||
      !/^[a-f0-9]{40}$/u.test(record.worker_config.blob_sha1 ?? "") ||
      !/^[a-f0-9]{32}$/u.test(record.worker_config.account_id ?? "") ||
      record.worker_config.worker_name !== record.target.worker_name ||
      record.worker_config.environment !== "production" ||
      record.worker_config.worker_domain !== A109_CROSS_REVISION_POLICY.worker_domain ||
      !BASE64URL_SHA256.test(record.worker_config.binding_inventory_sha256 ?? "") ||
      typeof record.target.worker_name !== "string" ||
      !/^[a-z][a-z0-9-]{1,62}[a-z0-9]$/u.test(record.target.worker_name) ||
      typeof record.target.logical_deployment_id !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(record.target.logical_deployment_id) ||
      !BASE64URL_SHA256.test(record.target.public_manifest_sha256)) {
    throw new Error("candidate attestation record is invalid");
  }
}

export async function readCandidateArtifactArchive(path) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size < 1 || info.size > MAX_ARCHIVE_BYTES) {
      throw new Error("Candidate Artifact archive must be a bounded regular file");
    }
    const archive = Buffer.alloc(info.size);
    const { bytesRead } = await handle.read(archive, 0, archive.length, 0);
    if (bytesRead !== archive.length || (await handle.stat()).size !== info.size) {
      throw new Error("Candidate Artifact archive changed during read");
    }
    return archive;
  } finally {
    await handle.close();
  }
}

function requireEvidenceSource(token, archiveBytes) {
  if (archiveBytes !== undefined &&
      (!(archiveBytes instanceof Uint8Array) || archiveBytes.byteLength < 1 ||
        archiveBytes.byteLength > MAX_ARCHIVE_BYTES)) {
    throw new Error("Candidate Artifact archive must be bounded");
  }
  if ((typeof token !== "string" || !token) && archiveBytes === undefined) {
    throw new Error("GitHub candidate evidence requires a read token or a downloaded Artifact ZIP");
  }
}

async function githubJson(path, token, fetchImpl) {
  const url = `${apiRoot}${path}`;
  let response;
  try {
    response = await fetchImpl(url, {
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28" },
      redirect: "error", signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new Error("GitHub candidate evidence request failed (network, timeout or redirect)");
  }
  if (response.status !== 200 || response.redirected || (response.url && response.url !== url)) {
    throw new Error(`GitHub candidate evidence request failed (${response.status})`);
  }
  try {
    return await response.json();
  } catch {
    throw new Error("GitHub candidate evidence response is malformed JSON");
  }
}

function assertSuccessfulJob(jobs, requiredName) {
  const matches = jobs.filter((job) => job.name === requiredName);
  if (matches.length !== 1 || matches[0].conclusion !== "success" || matches[0].status !== "completed") {
    throw new Error(`candidate workflow required job did not succeed: ${requiredName}`);
  }
  return matches[0];
}

function assertSuccessfulStep(job, stepName) {
  const matches = (job.steps ?? []).filter((step) => step.name === stepName);
  if (matches.length !== 1 || matches[0].conclusion !== "success" || matches[0].status !== "completed") {
    throw new Error(`candidate workflow required step did not succeed: ${stepName}`);
  }
}

function validateReport(reportRaw, record, target) {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(reportRaw);
  const report = JSON.parse(text);
  if (`${canonicalJson(report)}\n` !== text ||
      report.schema_version !== 1 || report.scope !== "fusou-cross-revision-candidate-validation-v1" ||
      report.repository !== REPOSITORY || report.product_source_sha !== record.product_source_sha ||
      report.validation_source_sha !== record.validation_source_sha ||
      report.readiness?.status !== "BLOCKED" ||
      report.readiness?.scope !== "full-product-release" ||
      !Array.isArray(report.readiness?.blockers) ||
      !report.readiness.blockers.includes("app-artifact-not-checked") ||
      !report.readiness.blockers.includes("notary-artifact-not-checked") ||
      report.readiness?.app_artifact_status !== "NOT_CHECKED" ||
      report.readiness?.notary_artifact_status !== "NOT_CHECKED" ||
      report.worker_predeploy?.status !== "WORKER_PREDEPLOY_PASSED" ||
      report.worker_predeploy?.scope !== "worker-artifact-only" ||
      !Array.isArray(report.worker_predeploy?.blockers) || report.worker_predeploy.blockers.length !== 0 ||
      report.workflow?.path !== record.workflow_path ||
      report.workflow?.run_id !== record.run_id ||
      report.workflow?.run_attempt !== record.run_attempt ||
      report.workflow?.blob_sha1 !== record.workflow_blob_sha1 ||
      report.workflow?.workflow_sha !== record.validation_source_sha ||
      !isCrossRevisionRunEvent(report.workflow?.event, record.worker_config.path) ||
      report.workflow?.ref !== `refs/heads/${CANDIDATE_BRANCH}` ||
      canonicalJson(report.workflow?.required_jobs) !== canonicalJson(CANDIDATE_REQUIRED_JOBS) ||
      report.target?.status !== "PASS" ||
      report.target?.worker_name !== target.worker_name ||
      report.target?.logical_deployment_id !== target.logical_deployment_id ||
      report.target?.public_manifest_sha256 !== target.public_manifest_sha256 ||
      report.target?.worker_domain !== A109_CROSS_REVISION_POLICY.worker_domain ||
      report.worker_artifacts?.status !== "PASS" ||
      report.worker_artifacts?.wasm?.name !== A109_CROSS_REVISION_POLICY.worker_wasm_name ||
      report.worker_artifacts?.wasm?.byte_length !== record.worker_wasm_byte_length ||
      report.worker_artifacts?.wasm?.sha256 !== record.worker_wasm_sha256 ||
      report.worker_artifacts?.fixed_provenance_sha256_hex !== record.fixed_provenance_sha256_hex ||
      report.worker_artifacts?.source_commit_binding !== record.product_source_sha ||
      report.worker_artifacts?.source_tree_status !== "CLEAN" ||
      canonicalJson(report.worker_config) !== canonicalJson(record.worker_config) ||
      report.product_checkout?.initial?.head !== record.product_source_sha ||
      report.product_checkout?.initial?.clean !== true ||
      report.product_checkout?.final?.head !== record.product_source_sha ||
      report.product_checkout?.final?.clean !== true) {
    throw new Error("candidate report does not match the independently approved source, workflow, target or artifact");
  }
  for (const check of CANDIDATE_REQUIRED_CHECKS) {
    if (report.required_check_statuses?.[check] !== report.checks?.[check]?.status ||
        !["PASS", "FAIL"].includes(report.checks?.[check]?.status)) {
      throw new Error(`candidate report has inconsistent check status: ${check}`);
    }
  }
  for (const check of WORKER_REQUIRED_CHECKS) {
    if (report.worker_predeploy.required_check_statuses?.[check] !== "PASS" ||
        report.checks?.[check]?.status !== "PASS") {
      throw new Error(`Worker predeployment check did not pass: ${check}`);
    }
  }
  const expectedFullBlockers = [
    ...Object.entries(report.required_check_statuses).filter(([, status]) => status !== "PASS").map(([name]) => name),
    "app-artifact-not-checked",
    "notary-artifact-not-checked",
  ].sort();
  if (canonicalJson([...report.readiness.blockers].sort()) !== canonicalJson(expectedFullBlockers)) {
    throw new Error("full-release blockers do not match failed and unchecked evidence");
  }
  return report;
}

async function verifyFiles(files, record, target) {
  const expectedFiles = new Set([
    "candidate-validation.json", "release-report.json",
    ...WASM_ARTIFACT_NAMES.map((name) => `worker-${name}`),
    "worker-fixed-wasm-provenance.json",
  ]);
  if (files.size !== expectedFiles.size || [...files.keys()].some((name) => !expectedFiles.has(name))) {
    throw new Error("candidate artifact transport contains an incomplete or unexpected file inventory");
  }
  const reportRaw = files.get("candidate-validation.json");
  if (!(reportRaw instanceof Uint8Array) || !reportRaw.equals(files.get("release-report.json")) ||
      sha256Base64Url(reportRaw) !== record.report_sha256) {
    throw new Error("candidate report digest does not match its approved digest");
  }
  const report = validateReport(reportRaw, record, target);
  const artifactBytes = new Map(WASM_ARTIFACT_NAMES.map((name) => [name, files.get(`worker-${name}`)]));
  const originalProvenanceRaw = files.get("worker-fixed-wasm-provenance.json");
  if (!(originalProvenanceRaw instanceof Uint8Array) ||
      sha256Hex(originalProvenanceRaw) !== record.fixed_provenance_sha256_hex ||
      !originalProvenanceRaw.equals(await readFile(new URL(
        "../fixtures/cross-revision/a109-wasm-provenance.json", import.meta.url)))) {
    throw new Error("candidate fixed WASM provenance does not match its independently approved digest");
  }
  const fixedProvenance = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(originalProvenanceRaw));
  assertReleaseWasmProof(originalProvenanceRaw, {
    sourceSha: record.product_source_sha,
    sourceInputs: fixedProvenance.source_inputs,
    toolchain: fixedProvenance.toolchain,
    artifactBytes,
    modules: artifactBytes,
  });
  const wasmBytes = artifactBytes.get(A109_CROSS_REVISION_POLICY.worker_wasm_name);
  if (wasmBytes.byteLength !== record.worker_wasm_byte_length ||
      sha256Base64Url(wasmBytes) !== record.worker_wasm_sha256) {
    throw new Error("downloaded Worker WASM bytes do not match the selected fixed artifact");
  }
  if (report.worker_artifacts.artifact_files.length !== WASM_ARTIFACT_NAMES.length ||
      report.worker_artifacts.artifact_files.some((entry, index) => {
        const name = WASM_ARTIFACT_NAMES[index];
        const bytes = artifactBytes.get(name);
        return entry.name !== name || entry.byte_length !== bytes.byteLength || entry.sha256 !== sha256Base64Url(bytes);
      })) {
    throw new Error("candidate report artifact inventory does not match downloaded bytes");
  }
  return { report, reportRaw, artifactBytes, originalProvenanceRaw };
}

async function readRunEvidence({ runId, runAttempt, validationSha, productSha, target, token, archiveBytes, fetchImpl }) {
  const run = await githubJson(`/actions/runs/${runId}`, token, fetchImpl);
  if (run.id !== Number(runId) || run.run_attempt !== Number(runAttempt) ||
      run.status !== "completed" || run.conclusion !== "success" ||
      !["workflow_dispatch", "push"].includes(run.event) ||
      run.head_sha !== validationSha || run.head_branch !== CANDIDATE_BRANCH ||
      run.repository?.full_name !== REPOSITORY || run.head_repository?.full_name !== REPOSITORY) {
    throw new Error("GitHub workflow run identity, branch, conclusion or repository does not match approval");
  }
  const workflow = await githubJson(`/actions/workflows/${run.workflow_id}`, token, fetchImpl);
  if (workflow.path !== CANDIDATE_WORKFLOW_PATH || workflow.state !== "active") {
    throw new Error("GitHub workflow identity does not match the approved candidate workflow");
  }
  const workflowFile = await githubJson(`/contents/${CANDIDATE_WORKFLOW_PATH}?ref=${validationSha}`, token, fetchImpl);
  if (workflowFile.type !== "file" || workflowFile.encoding !== "base64" ||
      typeof workflowFile.content !== "string" || !/^[a-f0-9]{40}$/u.test(workflowFile.sha ?? "")) {
    throw new Error("candidate workflow source could not be read from its pinned revision");
  }
  const workflowContent = workflowFile.content.replaceAll("\n", "");
  const workflowBytes = Buffer.from(workflowContent, "base64");
  if (workflowBytes.toString("base64") !== workflowContent ||
      createHash("sha1").update(`blob ${workflowBytes.length}\0`).update(workflowBytes).digest("hex") !== workflowFile.sha) {
    throw new Error("candidate workflow blob does not match GitHub content metadata");
  }
  const jobsPayload = await githubJson(`/actions/runs/${runId}/attempts/${runAttempt}/jobs?per_page=100`, token, fetchImpl);
  if (!Array.isArray(jobsPayload.jobs) || jobsPayload.total_count !== jobsPayload.jobs.length) {
    throw new Error("candidate workflow required jobs response is incomplete");
  }
  const jobs = CANDIDATE_REQUIRED_JOBS.map((name) => assertSuccessfulJob(jobsPayload.jobs, name));
  const crossRevisionJob = assertSuccessfulJob(jobsPayload.jobs, CROSS_REVISION_REQUIRED_JOB);
  assertSuccessfulStep(crossRevisionJob, "Inspect selected product source and package cross-revision evidence");
  assertSuccessfulStep(crossRevisionJob, "Read back and verify uploaded cross-revision evidence");

  const artifactPayload = await githubJson(`/actions/runs/${runId}/artifacts?per_page=100`, token, fetchImpl);
  if (!Array.isArray(artifactPayload.artifacts) || artifactPayload.total_count !== artifactPayload.artifacts.length) {
    throw new Error("candidate workflow artifact listing is incomplete");
  }
  const name = artifactName(runId, runAttempt);
  const matches = artifactPayload.artifacts.filter((artifact) => artifact.name === name);
  if (matches.length !== 1) throw new Error("candidate CI artifact is missing or ambiguous");
  const artifact = matches[0];
  const digest = HEX_SHA256.exec(artifact.digest ?? "")?.[0] ? artifact.digest : null;
  if (!Number.isSafeInteger(artifact.id) || artifact.id < 1 || artifact.expired !== false ||
      artifact.workflow_run?.id !== Number(runId) || artifact.workflow_run?.head_sha !== validationSha ||
      artifact.workflow_run?.head_branch !== CANDIDATE_BRANCH ||
      artifact.workflow_run?.repository_id !== run.repository?.id ||
      artifact.workflow_run?.head_repository_id !== run.head_repository?.id ||
      artifact.name !== name || !Number.isSafeInteger(artifact.size_in_bytes) ||
      artifact.size_in_bytes < 1 || artifact.size_in_bytes > MAX_ARCHIVE_BYTES || !digest) {
    throw new Error("GitHub candidate artifact metadata/run association is invalid");
  }
  // The ZIP can come from a separate authenticated download. GitHub's live
  // digest and run metadata remain the authority for its bytes and origin.
  const archive = archiveBytes === undefined
    ? await downloadGithubArtifact({ artifactId: artifact.id, token, fetchImpl })
    : Buffer.from(archiveBytes);
  const archiveDigest = `sha256:${sha256Hex(archive)}`;
  if (archive.length !== artifact.size_in_bytes || archiveDigest !== artifact.digest) {
    throw new Error("downloaded candidate artifact ZIP size/digest mismatch");
  }
  const files = await readTransportZip(archive);
  const latestArtifact = await githubJson(`/actions/artifacts/${artifact.id}`, token, fetchImpl);
  if (canonicalJson(latestArtifact) !== canonicalJson(artifact)) {
    throw new Error("candidate artifact metadata changed during independent readback");
  }
  const candidateRecord = {
    workflow_path: CANDIDATE_WORKFLOW_PATH,
    run_id: runId,
    run_attempt: runAttempt,
    validation_source_sha: validationSha,
    workflow_blob_sha1: workflowFile.sha,
    artifact_id: artifact.id,
    artifact_name: artifact.name,
    artifact_digest: artifact.digest,
    artifact_byte_length: artifact.size_in_bytes,
    report_sha256: sha256Base64Url(files.get("candidate-validation.json") ?? Buffer.alloc(0)),
    product_source_sha: productSha,
    validation_scope: "worker-artifact-only",
    worker_wasm_sha256: A109_CROSS_REVISION_POLICY.worker_wasm_sha256,
    worker_wasm_byte_length: A109_CROSS_REVISION_POLICY.worker_wasm_bytes,
    fixed_provenance_sha256_hex: A109_CROSS_REVISION_POLICY.original_provenance_sha256_hex,
    worker_config: (() => {
      const reportBytes = files.get("candidate-validation.json");
      if (!(reportBytes instanceof Uint8Array)) throw new Error("candidate report is absent from downloaded artifact");
      try {
        return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(reportBytes)).worker_config;
      } catch {
        throw new Error("candidate report is malformed JSON");
      }
    })(),
    target,
  };
  const reportRaw = files.get("candidate-validation.json");
  if (!(reportRaw instanceof Uint8Array)) throw new Error("candidate report is absent from downloaded artifact");
  requireRecord(candidateRecord);
  const configPath = candidateRecord.worker_config.path;
  if (!isCrossRevisionRunEvent(run.event, configPath)) {
    throw new Error("candidate push requires the fixed approval-scoped Wrangler config");
  }
  const configRevision = configPath === CROSS_REVISION_CONFIG_PATH ? validationSha : productSha;
  const configFile = await githubJson(`/contents/${configPath}?ref=${configRevision}`, token, fetchImpl);
  if (configFile.type !== "file" || configFile.encoding !== "base64" ||
      typeof configFile.content !== "string" || configFile.sha !== candidateRecord.worker_config.blob_sha1) {
    throw new Error("selected product Wrangler config could not be read from its pinned Git revision");
  }
  const configContent = configFile.content.replaceAll("\n", "");
  const configRaw = Buffer.from(configContent, "base64");
  const configBlobSha1 = gitBlobSha1(configRaw);
  const { validateWorkerWranglerConfig } = await import("./candidate-validation.mjs");
  const verifiedWorkerConfig = {
    ...validateWorkerWranglerConfig(configRaw, {
      path: configPath,
      target: { ...target, worker_domain: A109_CROSS_REVISION_POLICY.worker_domain },
    }),
    blob_sha1: configBlobSha1,
  };
  if (configRaw.toString("base64") !== configContent ||
      configBlobSha1 !== configFile.sha ||
      sha256Base64Url(configRaw) !== candidateRecord.worker_config.sha256 ||
      canonicalJson(verifiedWorkerConfig) !== canonicalJson(candidateRecord.worker_config)) {
    throw new Error("selected product Wrangler config bytes do not match the candidate report");
  }
  const checked = await verifyFiles(files, candidateRecord, target);
  if (checked.report.workflow?.blob_sha1 !== workflowFile.sha ||
      checked.report.workflow?.run_id !== runId || checked.report.workflow?.run_attempt !== runAttempt ||
      checked.report.workflow?.event !== run.event ||
      checked.report.product_source_sha !== productSha ||
      checked.report.validation_source_sha !== validationSha) {
    throw new Error("candidate evidence report is not bound to the GitHub workflow run");
  }
  return { run, workflow, workflowFile, jobs, artifact, files, candidateRecord, checked };
}

export async function captureCrossRevisionCandidateAttestation({
  runId,
  runAttempt,
  validationSourceSha,
  productSourceSha = A109_CROSS_REVISION_POLICY.product_sha,
  target,
  token,
  archiveBytes,
  fetchImpl = fetch,
}) {
  requireEvidenceSource(token, archiveBytes);
  if (!POSITIVE_INTEGER.test(runId ?? "") ||
      runAttempt !== undefined && !POSITIVE_INTEGER.test(runAttempt) ||
      validationSourceSha !== undefined && !GIT_SHA.test(validationSourceSha) ||
      !GIT_SHA.test(productSourceSha ?? "")) {
    throw new Error("candidate run identity and fixed product source are required");
  }
  if (runAttempt === undefined || validationSourceSha === undefined) {
    const observedRun = await githubJson(`/actions/runs/${runId}`, token, fetchImpl);
    runAttempt ??= String(observedRun.run_attempt ?? "");
    validationSourceSha ??= observedRun.head_sha;
    if (!POSITIVE_INTEGER.test(runAttempt) || !GIT_SHA.test(validationSourceSha)) {
      throw new Error("GitHub run lacks a valid attempt or validation source SHA");
    }
  }
  const evidence = await readRunEvidence({
    runId, runAttempt, validationSha: validationSourceSha, productSha: productSourceSha, target, token, archiveBytes, fetchImpl,
  });
  return evidence.candidateRecord;
}

export async function verifyCrossRevisionCandidateAttestation({
  candidateValidation,
  token,
  archiveBytes,
  fetchImpl = fetch,
}) {
  requireEvidenceSource(token, archiveBytes);
  requireRecord(candidateValidation);
  const evidence = await readRunEvidence({
    runId: candidateValidation.run_id,
    runAttempt: candidateValidation.run_attempt,
    validationSha: candidateValidation.validation_source_sha,
    productSha: candidateValidation.product_source_sha,
    target: candidateValidation.target,
    token,
    archiveBytes,
    fetchImpl,
  });
  if (canonicalJson(evidence.candidateRecord) !== canonicalJson(candidateValidation)) {
    throw new Error("candidate validation run or artifact differs from the independently pinned record");
  }
  const proof = Object.freeze({
    product_source_sha: candidateValidation.product_source_sha,
    validation_source_sha: candidateValidation.validation_source_sha,
    artifact_digest: candidateValidation.artifact_digest,
    report_sha256: candidateValidation.report_sha256,
    target: structuredClone(candidateValidation.target),
  });
  verifiedProofs.add(proof);
  return proof;
}

export function assertVerifiedCrossRevisionCandidateProof(proof, candidateValidation) {
  if (!proof || !verifiedProofs.has(proof) ||
      proof.product_source_sha !== candidateValidation?.product_source_sha ||
      proof.validation_source_sha !== candidateValidation?.validation_source_sha ||
      proof.artifact_digest !== candidateValidation?.artifact_digest ||
      proof.report_sha256 !== candidateValidation?.report_sha256 ||
      canonicalJson(proof.target) !== canonicalJson(candidateValidation?.target)) {
    throw new Error("cross-revision candidate evidence was not independently verified");
  }
}
