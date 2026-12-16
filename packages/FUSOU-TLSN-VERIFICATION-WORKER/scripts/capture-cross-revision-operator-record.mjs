#!/usr/bin/env node

import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { captureCrossRevisionCandidateAttestation, readCandidateArtifactArchive } from "./candidate-validation-attestation.mjs";
import { A109_CROSS_REVISION_POLICY, CANDIDATE_WORKFLOW_PATH } from "./candidate-validation-policy.mjs";
import { assertAppWorkerReleaseContext } from "./app-worker-operator-context.mjs";

const sha = (bytes) => createHash("sha256").update(bytes).digest("base64url");
const gitSha = /^[a-f0-9]{40}$/u;
const sha256Base64Url = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/u;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const nilUuid = "00000000-0000-0000-0000-000000000000";
const deploymentFields = ["account_id", "script_name", "deployment_id", "version_id", "logical_deployment_id"];

function exactKeys(value, expected, label) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).sort().join("\0") !== [...expected].sort().join("\0")) {
    throw new Error(`cross-revision operator template has invalid ${label} fields`);
  }
}

function parseJson(raw, label) {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  } catch {
    throw new Error(`${label} must be UTF-8 JSON`);
  }
}

function validateTemplate(template) {
  exactKeys(template, [
    "schema_version", "scope", "product_source_sha", "repository", "cloudflare",
    "verifier_key_id", "wasm_sha256", "public_manifest_sha256",
    "wrangler_config_path", "wrangler_config_sha256",
  ], "record");
  exactKeys(template.cloudflare, deploymentFields, "Cloudflare deployment");
  if (template.schema_version !== 1 ||
      template.scope !== "fusou-tlsn-operator-cross-revision-worker-reference-template" ||
      template.product_source_sha !== A109_CROSS_REVISION_POLICY.product_sha ||
      template.repository !== "tsukasa-u/FUSOU" ||
      !/^[a-f0-9]{32}$/u.test(template.cloudflare.account_id ?? "") ||
      typeof template.cloudflare.script_name !== "string" ||
      !/^[a-z][a-z0-9-]{1,62}[a-z0-9]$/u.test(template.cloudflare.script_name) ||
      !uuid.test(template.cloudflare.deployment_id ?? "") ||
      !uuid.test(template.cloudflare.version_id ?? "") ||
      template.cloudflare.deployment_id === nilUuid ||
      template.cloudflare.version_id === nilUuid ||
      template.cloudflare.deployment_id === template.cloudflare.version_id ||
      typeof template.cloudflare.logical_deployment_id !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(template.cloudflare.logical_deployment_id) ||
      typeof template.verifier_key_id !== "string" ||
      !/^[A-Za-z0-9._-]{1,128}$/u.test(template.verifier_key_id) ||
      template.wasm_sha256 !== A109_CROSS_REVISION_POLICY.worker_wasm_sha256 ||
      typeof template.wrangler_config_path !== "string" ||
      !/^packages\/FUSOU-TLSN-VERIFICATION-WORKER\/[A-Za-z0-9_./-]+\.toml$/u.test(template.wrangler_config_path) ||
      template.wrangler_config_path.split("/").includes("..") ||
      !sha256Base64Url.test(template.wrangler_config_sha256 ?? "") ||
      !sha256Base64Url.test(template.public_manifest_sha256 ?? "")) {
    throw new Error("cross-revision operator template does not match the fixed product, artifact or deployment contract");
  }
  return template;
}

export function parseCrossRevisionOperatorTemplate(raw) {
  return validateTemplate(parseJson(raw, "operator template"));
}

export function prepareCrossRevisionOperatorRecord({ template, publicManifestRaw, candidateValidation }) {
  validateTemplate(template);
  if (sha(publicManifestRaw) !== template.public_manifest_sha256 ||
      candidateValidation?.product_source_sha !== template.product_source_sha ||
      candidateValidation?.worker_wasm_sha256 !== template.wasm_sha256 ||
      candidateValidation?.worker_config?.path !== template.wrangler_config_path ||
      candidateValidation?.worker_config?.sha256 !== template.wrangler_config_sha256 ||
      candidateValidation?.worker_config?.account_id !== template.cloudflare.account_id ||
      candidateValidation?.worker_config?.worker_name !== template.cloudflare.script_name ||
      candidateValidation?.worker_config?.environment !== "production" ||
      candidateValidation?.worker_config?.worker_domain !== A109_CROSS_REVISION_POLICY.worker_domain ||
      candidateValidation?.target?.worker_name !== template.cloudflare.script_name ||
      candidateValidation?.target?.logical_deployment_id !== template.cloudflare.logical_deployment_id ||
      candidateValidation?.target?.public_manifest_sha256 !== template.public_manifest_sha256) {
    throw new Error("verified candidate evidence does not match the operator template or public Manifest bytes");
  }
  const record = {
    schema_version: 2,
    scope: "fusou-tlsn-operator-cross-revision-worker-reference",
    product_source_sha: template.product_source_sha,
    repository: template.repository,
    candidate_validation: candidateValidation,
    cloudflare: template.cloudflare,
    verifier_key_id: template.verifier_key_id,
    wasm_sha256: template.wasm_sha256,
    public_manifest_sha256: template.public_manifest_sha256,
  };
  const raw = Buffer.from(`${JSON.stringify(record, null, 2)}\n`);
  const operatorRecordSha256 = sha(raw);
  assertAppWorkerReleaseContext({
    deployment_method: "operator-wrangler-v2",
    deployment_role: "production",
    git_commit_sha: record.product_source_sha,
    repository: record.repository,
    candidate_validation: record.candidate_validation,
    approved_deployment: record.cloudflare,
    operator_record_sha256: operatorRecordSha256,
  }, record.cloudflare, record.cloudflare.logical_deployment_id);
  return { record, raw, operator_record_sha256: operatorRecordSha256 };
}

export async function writeCrossRevisionOperatorRecord(outputPath, prepared) {
  const resolvedPath = resolve(outputPath);
  await writeFile(resolvedPath, prepared.raw, { flag: "wx", mode: 0o600 });
  return { output_path: resolvedPath, operator_record_sha256: prepared.operator_record_sha256 };
}

function parseArgs(argv) {
  const values = new Map();
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index], value = argv[index + 1];
    if (!key?.startsWith("--") || value === undefined || values.has(key)) {
      throw new Error("usage: capture-cross-revision-operator-record.mjs --template FILE --public-manifest FILE --run-id ID --output FILE [--artifact-zip ZIP]");
    }
    values.set(key, value);
  }
  const expected = ["--template", "--public-manifest", "--run-id", "--output"];
  if ([...values.keys()].some((name) => name !== "--artifact-zip" && !expected.includes(name)) ||
      expected.some((name) => !values.has(name))) {
    throw new Error("template, public Manifest, run ID and output path are required");
  }
  return values;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const template = parseCrossRevisionOperatorTemplate(await readFile(args.get("--template")));
    const publicManifestRaw = await readFile(args.get("--public-manifest"));
    const archivePath = args.get("--artifact-zip");
    const candidateValidation = await captureCrossRevisionCandidateAttestation({
      runId: args.get("--run-id"),
      productSourceSha: template.product_source_sha,
      target: {
        worker_name: template.cloudflare.script_name,
        logical_deployment_id: template.cloudflare.logical_deployment_id,
        public_manifest_sha256: template.public_manifest_sha256,
      },
      token: process.env.TLSN_GITHUB_READ_TOKEN,
      archiveBytes: archivePath === undefined ? undefined : await readCandidateArtifactArchive(archivePath),
    });
    const prepared = prepareCrossRevisionOperatorRecord({ template, publicManifestRaw, candidateValidation });
    const written = await writeCrossRevisionOperatorRecord(args.get("--output"), prepared);
    console.log(JSON.stringify({
      status: "CROSS_REVISION_OPERATOR_RECORD_DRAFTED",
      ...written,
      product_source_sha: candidateValidation.product_source_sha,
      validation_source_sha: candidateValidation.validation_source_sha,
      workflow_path: CANDIDATE_WORKFLOW_PATH,
      run_id: candidateValidation.run_id,
      run_attempt: candidateValidation.run_attempt,
      worker_wasm_sha256: candidateValidation.worker_wasm_sha256,
    }));
  } catch (error) {
    console.error(`[capture-cross-revision-operator-record] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
