import { createHash } from "node:crypto";
import { assertVerifiedCrossRevisionCandidateProof } from "./candidate-validation-attestation.mjs";
import { A109_CROSS_REVISION_POLICY, CANDIDATE_WORKFLOW_PATH } from "./candidate-validation-policy.mjs";

const method = "operator-wrangler-v1";
const crossRevisionMethod = "operator-wrangler-v2";
const candidateWorkflow = CANDIDATE_WORKFLOW_PATH;
const workflowFields = ["workflow_run_id", "workflow_run_attempt", "git_commit_sha",
  "repository", "workflow_file_identity", "deployment_role"];
const deploymentFields = ["account_id", "script_name", "deployment_id", "version_id", "logical_deployment_id"];
const digestPattern = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/u;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const nilUuid = "00000000-0000-0000-0000-000000000000";
const sha = /^[a-f0-9]{40}$/u;
const positiveInteger = /^[1-9][0-9]*$/u;
const sha256 = (raw) => createHash("sha256").update(raw).digest("base64url");

function exactKeys(value, keys, label) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).length !== keys.length || !keys.every((key) => Object.hasOwn(value, key))) {
    throw new Error(`invalid ${label} fields`);
  }
}

function assertCandidateCi(ci, expectedSha) {
  exactKeys(ci, ["workflow_path", "run_id", "run_attempt", "head_sha", "conclusion"], "candidate CI record");
  if (ci.workflow_path !== candidateWorkflow || ci.head_sha !== expectedSha || ci.conclusion !== "success" ||
      typeof ci.run_id !== "string" || !positiveInteger.test(ci.run_id) ||
      typeof ci.run_attempt !== "string" || !positiveInteger.test(ci.run_attempt)) {
    throw new Error("operator deployment requires successful candidate CI for the selected SHA");
  }
}

export function assertAppWorkerReleaseContext(context, cloudflare, logicalDeploymentId) {
  if (context?.deployment_method === crossRevisionMethod) {
    const candidateFields = ["workflow_path", "run_id", "run_attempt", "validation_source_sha", "workflow_blob_sha1",
      "artifact_id", "artifact_name", "artifact_digest", "artifact_byte_length", "report_sha256",
      "product_source_sha", "validation_scope", "worker_wasm_sha256", "worker_wasm_byte_length",
      "fixed_provenance_sha256_hex", "worker_config", "target"];
    exactKeys(context, ["deployment_method", "deployment_role", "git_commit_sha", "repository",
      "candidate_validation", "approved_deployment", "operator_record_sha256"], "cross-revision release context");
    exactKeys(context.candidate_validation, candidateFields, "cross-revision candidate validation");
    exactKeys(context.candidate_validation.target, ["worker_name", "logical_deployment_id", "public_manifest_sha256"],
      "cross-revision candidate target");
    exactKeys(context.candidate_validation.worker_config,
      ["path", "sha256", "blob_sha1", "account_id", "worker_name", "environment", "worker_domain",
        "binding_inventory_sha256"], "cross-revision Worker Wrangler configuration");
    const candidate = context.candidate_validation;
    const workerConfig = candidate.worker_config;
    if (context.deployment_role !== "production" || !sha.test(context.git_commit_sha ?? "") ||
        context.repository !== "tsukasa-u/FUSOU" || candidate.product_source_sha !== context.git_commit_sha ||
        candidate.product_source_sha !== A109_CROSS_REVISION_POLICY.product_sha ||
        candidate.validation_scope !== "worker-artifact-only" ||
        candidate.validation_source_sha === candidate.product_source_sha ||
        !sha.test(candidate.validation_source_sha ?? "") ||
        candidate.workflow_path !== candidateWorkflow || !positiveInteger.test(candidate.run_id ?? "") ||
        !positiveInteger.test(candidate.run_attempt ?? "") || !/^[a-f0-9]{40}$/u.test(candidate.workflow_blob_sha1 ?? "") ||
        !Number.isSafeInteger(candidate.artifact_id) || candidate.artifact_id < 1 ||
        candidate.artifact_name !== `fusou-cross-revision-candidate-${candidate.run_id}-${candidate.run_attempt}` ||
        !/^sha256:[a-f0-9]{64}$/u.test(candidate.artifact_digest ?? "") ||
        !Number.isSafeInteger(candidate.artifact_byte_length) || candidate.artifact_byte_length < 1 ||
        typeof candidate.report_sha256 !== "string" || !digestPattern.test(candidate.report_sha256) ||
        candidate.worker_wasm_sha256 !== A109_CROSS_REVISION_POLICY.worker_wasm_sha256 ||
        candidate.worker_wasm_byte_length !== A109_CROSS_REVISION_POLICY.worker_wasm_bytes ||
        candidate.fixed_provenance_sha256_hex !== A109_CROSS_REVISION_POLICY.original_provenance_sha256_hex ||
        !/^packages\/FUSOU-TLSN-VERIFICATION-WORKER\/[A-Za-z0-9_./-]+\.toml$/u.test(workerConfig.path ?? "") ||
        workerConfig.path.split("/").includes("..") || !digestPattern.test(workerConfig.sha256 ?? "") ||
        !/^[a-f0-9]{40}$/u.test(workerConfig.blob_sha1 ?? "") ||
        workerConfig.account_id !== cloudflare.account_id ||
        workerConfig.worker_name !== cloudflare.script_name ||
        workerConfig.environment !== "production" ||
        workerConfig.worker_domain !== A109_CROSS_REVISION_POLICY.worker_domain ||
        !digestPattern.test(workerConfig.binding_inventory_sha256 ?? "") ||
        candidate.target.worker_name !== cloudflare.script_name ||
        candidate.target.logical_deployment_id !== logicalDeploymentId ||
        !digestPattern.test(candidate.target.public_manifest_sha256 ?? "") ||
        typeof context.operator_record_sha256 !== "string" || !digestPattern.test(context.operator_record_sha256)) {
      throw new Error("cross-revision operator release context is invalid");
    }
    exactKeys(context.approved_deployment, deploymentFields, "approved operator deployment");
    for (const name of deploymentFields) {
      const observed = name === "logical_deployment_id" ? logicalDeploymentId : cloudflare[name];
      if (context.approved_deployment[name] !== observed) {
        throw new Error(`active Cloudflare identity disagrees with approved operator deployment: ${name}`);
      }
    }
    return;
  }
  if (context?.deployment_method !== method) {
    exactKeys(context, workflowFields, "approved release context");
    return;
  }
  exactKeys(context, ["deployment_method", "deployment_role", "git_commit_sha", "repository",
    "candidate_ci", "approved_deployment", "operator_record_sha256"], "operator release context");
  assertCandidateCi(context.candidate_ci, context.git_commit_sha);
  exactKeys(context.approved_deployment, deploymentFields, "approved operator deployment");
  if (context.deployment_role !== "production" || !sha.test(context.git_commit_sha ?? "") ||
      typeof context.repository !== "string" || !/^[^/\s]+\/[^/\s]+$/u.test(context.repository) ||
      typeof context.operator_record_sha256 !== "string" || !digestPattern.test(context.operator_record_sha256)) {
    throw new Error("operator release context is invalid");
  }
  for (const name of deploymentFields) {
    const observed = name === "logical_deployment_id" ? logicalDeploymentId : cloudflare[name];
    if (context.approved_deployment[name] !== observed) {
      throw new Error(`active Cloudflare identity disagrees with approved operator deployment: ${name}`);
    }
  }
}

export function operatorWranglerRelease(environment, recordRaw, publicManifestRaw) {
  const expectedDigest = environment.TLSN_OPERATOR_DEPLOYMENT_APPROVED_SHA256;
  if (typeof expectedDigest !== "string" || !digestPattern.test(expectedDigest) ||
      !(typeof recordRaw === "string" || recordRaw instanceof Uint8Array) || sha256(recordRaw) !== expectedDigest) {
    throw new Error("operator deployment record digest does not match the independent approval");
  }
  let record;
  try {
    record = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(recordRaw)));
  } catch {
    throw new Error("operator deployment record must be UTF-8 JSON");
  }
  exactKeys(record, ["schema_version", "scope", "git_commit_sha", "repository", "candidate_ci",
    "cloudflare", "verifier_key_id", "wasm_sha256", "public_manifest_sha256"], "operator deployment record");
  exactKeys(record.cloudflare, deploymentFields, "approved operator deployment");
  if (record.schema_version !== 1 || record.scope !== "fusou-tlsn-operator-wrangler-deployment" ||
      record.git_commit_sha !== environment.TLSN_GIT_COMMIT_SHA || record.repository !== environment.TLSN_REPOSITORY ||
      !/^[a-f0-9]{32}$/u.test(record.cloudflare.account_id ?? "") ||
      record.cloudflare.account_id !== environment.CLOUDFLARE_ACCOUNT_ID ||
      record.cloudflare.script_name !== environment.TLSN_PRODUCTION_WORKER_NAME ||
      record.cloudflare.logical_deployment_id !== environment.TLSN_PRODUCTION_DEPLOYMENT_ID ||
      !uuid.test(record.cloudflare.deployment_id ?? "") || !uuid.test(record.cloudflare.version_id ?? "") ||
      record.cloudflare.deployment_id === nilUuid || record.cloudflare.version_id === nilUuid ||
      record.cloudflare.deployment_id === record.cloudflare.version_id ||
      typeof record.verifier_key_id !== "string" || !/^[A-Za-z0-9._-]{1,128}$/u.test(record.verifier_key_id) ||
      typeof record.wasm_sha256 !== "string" || !digestPattern.test(record.wasm_sha256) ||
      !(typeof publicManifestRaw === "string" || publicManifestRaw instanceof Uint8Array) ||
      sha256(publicManifestRaw) !== record.public_manifest_sha256) {
    throw new Error("operator deployment record does not match the selected release and public manifest");
  }
  const context = {
    deployment_method: method,
    deployment_role: "production",
    git_commit_sha: record.git_commit_sha,
    repository: record.repository,
    candidate_ci: record.candidate_ci,
    approved_deployment: record.cloudflare,
    operator_record_sha256: expectedDigest,
  };
  assertAppWorkerReleaseContext(context, record.cloudflare, record.cloudflare.logical_deployment_id);
  return { context, verifierKeyId: record.verifier_key_id };
}

export function operatorCrossRevisionRelease(environment, recordRaw, publicManifestRaw, candidateProof) {
  const expectedDigest = environment.TLSN_OPERATOR_DEPLOYMENT_APPROVED_SHA256;
  if (typeof expectedDigest !== "string" || !digestPattern.test(expectedDigest) ||
      !(typeof recordRaw === "string" || recordRaw instanceof Uint8Array) || sha256(recordRaw) !== expectedDigest) {
    throw new Error("operator deployment record digest does not match the independent approval");
  }
  let record;
  try {
    record = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(recordRaw)));
  } catch {
    throw new Error("operator deployment record must be UTF-8 JSON");
  }
  exactKeys(record, ["schema_version", "scope", "product_source_sha", "repository", "candidate_validation",
    "cloudflare", "verifier_key_id", "wasm_sha256", "public_manifest_sha256"], "cross-revision operator deployment record");
  exactKeys(record.cloudflare, deploymentFields, "approved operator deployment");
  exactKeys(record.candidate_validation, ["workflow_path", "run_id", "run_attempt", "validation_source_sha",
    "workflow_blob_sha1", "artifact_id", "artifact_name", "artifact_digest", "artifact_byte_length", "report_sha256",
    "product_source_sha", "validation_scope", "worker_wasm_sha256", "worker_wasm_byte_length",
    "fixed_provenance_sha256_hex", "worker_config", "target"], "cross-revision candidate validation");
  exactKeys(record.candidate_validation.worker_config,
    ["path", "sha256", "blob_sha1", "account_id", "worker_name", "environment", "worker_domain",
      "binding_inventory_sha256"], "cross-revision Worker Wrangler configuration");
  exactKeys(record.candidate_validation.target, ["worker_name", "logical_deployment_id", "public_manifest_sha256"],
    "cross-revision candidate target");
  const candidate = record.candidate_validation;
  if (record.schema_version !== 2 || record.scope !== "fusou-tlsn-operator-cross-revision-worker-reference" ||
      record.product_source_sha !== environment.TLSN_GIT_COMMIT_SHA ||
      record.repository !== environment.TLSN_REPOSITORY ||
      !/^[a-f0-9]{32}$/u.test(record.cloudflare.account_id ?? "") ||
      record.cloudflare.account_id !== environment.CLOUDFLARE_ACCOUNT_ID ||
      record.cloudflare.script_name !== environment.TLSN_PRODUCTION_WORKER_NAME ||
      record.cloudflare.logical_deployment_id !== environment.TLSN_PRODUCTION_DEPLOYMENT_ID ||
      !uuid.test(record.cloudflare.deployment_id ?? "") || !uuid.test(record.cloudflare.version_id ?? "") ||
      record.cloudflare.deployment_id === nilUuid || record.cloudflare.version_id === nilUuid ||
      record.cloudflare.deployment_id === record.cloudflare.version_id ||
      typeof record.verifier_key_id !== "string" || !/^[A-Za-z0-9._-]{1,128}$/u.test(record.verifier_key_id) ||
      record.wasm_sha256 !== A109_CROSS_REVISION_POLICY.worker_wasm_sha256 ||
      typeof record.public_manifest_sha256 !== "string" || !digestPattern.test(record.public_manifest_sha256) ||
      !(typeof publicManifestRaw === "string" || publicManifestRaw instanceof Uint8Array) ||
      sha256(publicManifestRaw) !== record.public_manifest_sha256 ||
      candidate.product_source_sha !== record.product_source_sha ||
      candidate.validation_scope !== "worker-artifact-only" ||
      candidate.target.worker_name !== record.cloudflare.script_name ||
      candidate.target.logical_deployment_id !== record.cloudflare.logical_deployment_id ||
      candidate.target.public_manifest_sha256 !== record.public_manifest_sha256 ||
      candidate.worker_wasm_sha256 !== record.wasm_sha256 ||
      candidate.worker_config.account_id !== record.cloudflare.account_id ||
      candidate.worker_config.worker_name !== record.cloudflare.script_name ||
      !sha.test(record.product_source_sha ?? "")) {
    throw new Error("cross-revision operator deployment record does not match the selected release and public manifest");
  }
  assertVerifiedCrossRevisionCandidateProof(candidateProof, candidate);
  const context = {
    deployment_method: crossRevisionMethod,
    deployment_role: "production",
    git_commit_sha: record.product_source_sha,
    repository: record.repository,
    candidate_validation: candidate,
    approved_deployment: record.cloudflare,
    operator_record_sha256: expectedDigest,
  };
  assertAppWorkerReleaseContext(context, record.cloudflare, record.cloudflare.logical_deployment_id);
  return { context, verifierKeyId: record.verifier_key_id };
}
