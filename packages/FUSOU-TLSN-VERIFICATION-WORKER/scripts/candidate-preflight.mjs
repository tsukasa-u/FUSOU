#!/usr/bin/env node

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assertReleaseWasmProof } from "../../../scripts/release-wasm-proof.mjs";
import {
  decodeReleaseTransport,
  downloadGithubArtifact,
  MAX_ARCHIVE_BYTES,
  readTransportZip,
} from "../../../scripts/release-transport.mjs";
import { WORKER_ROOT, WORKER_SOURCE_PATHS, inspectWorkerSource } from "../../../scripts/release-worker-source.mjs";
import { collectWasmSourceInputs, WASM_ARTIFACT_NAMES } from "./wasm-provenance.mjs";
import { CANDIDATE_REQUIRED_JOBS, CANDIDATE_WORKFLOW_PATH } from "./candidate-validation-policy.mjs";

const REPOSITORY = "tsukasa-u/FUSOU";
const WORKER_WASM_ARTIFACT_PREFIX = "fusou-worker-wasm";
const CARGO_PROJECTS = [
  { prefix: "proxy", manifest: "packages/FUSOU-PROXY/proxy-https/Cargo.toml",
    lockfile: "packages/FUSOU-PROXY/proxy-https/Cargo.lock" },
  { prefix: "verifier", manifest: "packages/FUSOU-TLSN-VERIFIER/Cargo.toml",
    lockfile: "packages/FUSOU-TLSN-VERIFIER/Cargo.lock" },
];
const moduleDirectory = dirname(fileURLToPath(import.meta.url));
const repositoryRoot = resolve(moduleDirectory, "../../..");
const gitSha = /^[a-f0-9]{40}$/u;
const positiveInteger = /^[1-9][0-9]*$/u;
const apiRoot = `https://api.github.com/repos/${REPOSITORY}`;
const sha256Hex = (bytes) => createHash("sha256").update(bytes).digest("hex");
const sha256Base64Url = (bytes) => createHash("sha256").update(bytes).digest("base64url");
const canonicalJson = (value) => {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
};

function commandEnvironment(overrides = {}) {
  const allowed = ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "CARGO_HOME", "RUSTUP_HOME",
    "CARGO_TARGET_DIR", "RUSTUP_TOOLCHAIN", "RUSTUP_AUTO_INSTALL"];
  return {
    ...Object.fromEntries(allowed.filter((key) => process.env[key] !== undefined)
      .map((key) => [key, process.env[key]])),
    ...overrides,
    RUSTUP_TOOLCHAIN: "1.98.1",
    RUSTUP_AUTO_INSTALL: "0",
  };
}

function runCommand(commandName, args, { cwd, env = commandEnvironment(), timeout = 600_000 } = {}) {
  const result = spawnSync(commandName, args, {
    cwd,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout,
    maxBuffer: 16 * 1024 * 1024,
  });
  const diagnosticOutput = result.status === 0 && !result.error
    ? ""
    : result.error?.message || result.stderr || result.stdout || "";
  const diagnostic = diagnosticOutput
    .replace(/\u001b\[[0-9;]*m/gu, "").trim().split("\n").slice(0, 4).join("\n").slice(0, 1200);
  return {
    exit_code: result.status,
    signal: result.signal ?? null,
    spawn_error: result.error?.code ?? null,
    diagnostic,
    stdout: result.stdout ?? "",
  };
}

function gitOutput(root, args, run = runCommand) {
  const result = run("git", args, { cwd: root, timeout: 15_000 });
  if (result.exit_code !== 0 || result.spawn_error) {
    throw new Error(`git ${args.join(" ")} failed${result.diagnostic ? `: ${result.diagnostic}` : ""}`);
  }
  return result.stdout.trim();
}

function checkoutSnapshot(root, run = runCommand) {
  const top = resolve(gitOutput(root, ["rev-parse", "--show-toplevel"], run));
  if (top !== resolve(root)) throw new Error("checkout root does not match the candidate product root");
  const head = gitOutput(root, ["rev-parse", "HEAD"], run);
  const status = gitOutput(root, ["status", "--porcelain", "--untracked-files=all"], run);
  return { head, clean: status.length === 0, changed_paths: status ? status.split("\n").map((line) => line.slice(3)) : [] };
}

function commandCheck(result, successMessage) {
  return {
    status: result.exit_code === 0 && result.spawn_error === null ? "PASS" : "FAIL",
    exit_code: result.exit_code,
    signal: result.signal,
    diagnostic: result.diagnostic || successMessage,
  };
}

async function localSourceChecks(productRoot, productSha, dependencies) {
  const run = dependencies.runCommand ?? runCommand;
  const snapshot = dependencies.checkoutSnapshot ?? ((root) => checkoutSnapshot(root, run));
  const initial = snapshot(productRoot);
  const checks = {
    "product-checkout-start": {
      status: initial.head === productSha && initial.clean ? "PASS" : "FAIL",
      head: initial.head,
      expected_head: productSha,
      clean: initial.clean,
      changed_paths: initial.changed_paths,
    },
  };

  for (const project of CARGO_PROJECTS) {
    const tracked = run("git", ["ls-files", "--error-unmatch", "--", project.lockfile],
      { cwd: productRoot, timeout: 15_000 });
    const ignored = run("git", ["check-ignore", "--quiet", "--no-index", "--", project.lockfile],
      { cwd: productRoot, timeout: 15_000 });
    checks[`${project.prefix}-lockfile-tracked`] = {
      status: tracked.exit_code === 0 && ignored.exit_code === 1 ? "PASS" : "FAIL",
      path: project.lockfile,
      tracked: tracked.exit_code === 0,
      ignored: ignored.exit_code === 0,
      diagnostic: tracked.diagnostic || ignored.diagnostic || "",
    };
    const manifestPath = resolve(productRoot, project.manifest);
    const metadata = run("cargo", ["+1.98.1", "metadata", "--locked", "--no-deps", "--format-version", "1",
      "--manifest-path", manifestPath], {
      cwd: productRoot,
      env: commandEnvironment({ CARGO_NET_OFFLINE: "true" }),
    });
    let targets = [];
    if (metadata.exit_code === 0) {
      try {
        targets = JSON.parse(metadata.stdout).packages.flatMap((pkg) =>
          pkg.targets.map((target) => `${pkg.name}:${target.name}`));
      } catch {
        metadata.exit_code = 1;
        metadata.diagnostic = "cargo metadata returned malformed JSON";
      }
    }
    checks[`${project.prefix}-cargo-metadata`] = {
      ...commandCheck(metadata, "Cargo manifest and declared targets parsed"),
      targets,
    };
    const fetched = run("cargo", ["+1.98.1", "fetch", "--locked", "--manifest-path", manifestPath], {
      cwd: productRoot,
      env: commandEnvironment({ CARGO_NET_OFFLINE: "false" }),
    });
    checks[`${project.prefix}-cargo-fetch-locked`] = commandCheck(fetched, "locked Cargo dependencies fetched");
  }

  try {
    const files = new Map();
    for (const path of WORKER_SOURCE_PATHS) {
      try {
        files.set(path, await readFile(resolve(productRoot, path)));
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
    }
    const inspect = dependencies.inspectWorkerSource ?? inspectWorkerSource;
    const result = inspect(files, productSha);
    checks["worker-import-closure"] = {
      status: result.status === "SOURCE_INPUTS_PRESENT" ? "PASS" : "FAIL",
      source_status: result.status,
      missing_paths: result.missing_paths ?? [],
      import_closure: result.import_closure ?? null,
      diagnostic: result.blockers?.join(",") ?? "",
    };
  } catch (error) {
    checks["worker-import-closure"] = {
      status: "FAIL",
      diagnostic: error instanceof Error ? error.message : "Worker import-closure inspection failed",
    };
  }

  const nodeResult = run(process.execPath, ["--experimental-strip-types", "--test",
    "scripts/release-worker-source.test.mjs", "scripts/release-worker-integration.test.mjs"], {
    cwd: productRoot,
    env: commandEnvironment({ FUSOU_PRODUCT_ROOT: productRoot, FUSOU_PRODUCT_SHA: productSha }),
  });
  const failedNodeTests = [...nodeResult.stdout.matchAll(/^not ok \d+ - (.+)$/gmu)].map((match) => match[1]);
  const nodeCheck = commandCheck(nodeResult, "Worker source and import-closure Node regressions passed");
  checks["node-source-regressions"] = {
  ...nodeCheck,
  diagnostic: nodeCheck.status === "PASS"
    ? nodeCheck.diagnostic
    : failedNodeTests.length > 0
      ? `failed subtests: ${failedNodeTests.join("; ")}`
      : nodeCheck.diagnostic,
  failed_tests: failedNodeTests,
    summary: nodeResult.stdout.match(/# tests \d+[\s\S]*?# fail \d+/u)?.[0] ?? "",
  };

  const final = snapshot(productRoot);
  checks["product-checkout-end"] = {
    status: final.head === productSha && final.clean ? "PASS" : "FAIL",
    head: final.head,
    expected_head: productSha,
    clean: final.clean,
    changed_paths: final.changed_paths,
  };
  return { checks, product_checkout: { initial, final } };
}

async function githubJson(path, token, fetchImpl) {
  const url = `${apiRoot}${path}`;
  let response;
  try {
    response = await fetchImpl(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new Error("GitHub Actions evidence request failed (network, timeout or redirect)");
  }
  if (response.status !== 200 || response.redirected || (response.url && response.url !== url)) {
    throw new Error(`GitHub Actions evidence request failed (${response.status})`);
  }
  try {
    return await response.json();
  } catch {
    throw new Error("GitHub Actions evidence response is malformed JSON");
  }
}

function successfulJob(jobs, name) {
  const matching = jobs.filter((job) => job.name === name);
  if (matching.length !== 1 || matching[0].status !== "completed" || matching[0].conclusion !== "success") {
    throw new Error(`required Hosted CI job did not succeed: ${name}`);
  }
  return matching[0];
}

function successfulStep(job, name) {
  const matching = (job.steps ?? []).filter((step) => step.name === name);
  if (matching.length !== 1 || matching[0].status !== "completed" || matching[0].conclusion !== "success") {
    throw new Error(`required Hosted CI step did not succeed: ${name}`);
  }
}

function candidateRunOrder(left, right) {
  return Number(right.run_number ?? 0) - Number(left.run_number ?? 0) ||
    Number(right.run_attempt ?? 0) - Number(left.run_attempt ?? 0) ||
    Date.parse(right.created_at ?? "") - Date.parse(left.created_at ?? "");
}

async function verifyWorkerWasmTransport({
  transportRaw,
  productRoot,
  productSha,
  dependencies = {},
}) {
  const decode = dependencies.decodeTransport ?? decodeReleaseTransport;
  const files = decode(transportRaw);
  const expectedFiles = new Set([
    "release-report.json",
    ...WASM_ARTIFACT_NAMES.map((name) => `worker-${name}`),
    "worker-wasm-provenance.json",
  ]);
  if (files.size !== expectedFiles.size || [...files.keys()].some((name) => !expectedFiles.has(name))) {
    throw new Error("Worker WASM artifact transport inventory is incomplete or unexpected");
  }
  const snapshot = (dependencies.checkoutSnapshot ?? checkoutSnapshot)(productRoot);
  if (snapshot.head !== productSha || !snapshot.clean) {
    throw new Error("Worker WASM artifact source checkout is not the selected clean commit");
  }
  const artifactBytes = new Map(WASM_ARTIFACT_NAMES.map((name) => [name, files.get(`worker-${name}`)]));
  const provenanceRaw = files.get("worker-wasm-provenance.json");
  const provenance = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(provenanceRaw));
  const collectInputs = dependencies.collectWasmSourceInputs ?? collectWasmSourceInputs;
  const sourceInputs = await collectInputs({ workerDirectory: resolve(productRoot, WORKER_ROOT) });
  const assertProof = dependencies.assertReleaseWasmProof ?? assertReleaseWasmProof;
  assertProof(provenanceRaw, {
    sourceSha: productSha,
    sourceInputs,
    toolchain: provenance.toolchain,
    artifactBytes,
    modules: artifactBytes,
  });
  const artifactFiles = WASM_ARTIFACT_NAMES.map((name) => ({
    name,
    byte_length: artifactBytes.get(name).byteLength,
    sha256: sha256Base64Url(artifactBytes.get(name)),
  }));
  const reportRaw = files.get("release-report.json");
  const reportText = new TextDecoder("utf-8", { fatal: true }).decode(reportRaw);
  const report = JSON.parse(reportText);
  if (`${canonicalJson(report)}\n` !== reportText ||
      report.schema_version !== 1 || report.scope !== "fusou-worker-wasm-candidate-v1" ||
      report.source_sha !== productSha ||
      report.provenance_sha256_hex !== sha256Hex(provenanceRaw) ||
      canonicalJson(report.artifact_files) !== canonicalJson(artifactFiles)) {
    throw new Error("Worker WASM candidate report does not match the downloaded bytes and provenance");
  }
  const wasmBytes = artifactBytes.get("fusou_tlsn_verifier_bg.wasm");
  return {
    status: "PASS",
    source_sha: productSha,
    wasm: {
      name: "fusou_tlsn_verifier_bg.wasm",
      byte_length: wasmBytes.byteLength,
      sha256: sha256Base64Url(wasmBytes),
    },
    artifact_files: artifactFiles,
    provenance_sha256_hex: sha256Hex(provenanceRaw),
    source_commit_binding: provenance.source_commit_sha,
    source_tree_status: provenance.source_tree_status,
  };
}

async function hostedChecks({ productRoot, productSha, token, fetchImpl, dependencies }) {
  const hosted = {
    "hosted-ci": { status: "FAIL", diagnostic: "Hosted CI evidence has not been read" },
    "worker-wasm-artifact": { status: "FAIL", diagnostic: "Worker WASM artifact has not been read" },
  };
  if (typeof token !== "string" || token.length === 0) {
    hosted["hosted-ci"].diagnostic = "GitHub Actions read credential is unavailable";
    hosted["worker-wasm-artifact"].diagnostic = "GitHub Actions read credential is unavailable";
    return hosted;
  }

  let workflow;
  let run;
  let exactRun;
  let attempt;
  let jobs;
  try {
    const workflows = await githubJson("/actions/workflows?per_page=100", token, fetchImpl);
    if (!Array.isArray(workflows.workflows) || workflows.total_count !== workflows.workflows.length) {
      throw new Error("GitHub workflow listing is incomplete");
    }
    const matchingWorkflows = workflows.workflows.filter((candidate) =>
      candidate.path === CANDIDATE_WORKFLOW_PATH && candidate.state === "active");
    if (matchingWorkflows.length !== 1) throw new Error("candidate workflow identity is missing or ambiguous");
    workflow = matchingWorkflows[0];
    if (!Number.isSafeInteger(workflow.id) || workflow.state !== "active" ||
        workflow.path !== CANDIDATE_WORKFLOW_PATH) {
      throw new Error("candidate workflow identity is not active or does not match the approved path");
    }
    const runsPayload = await githubJson(
      `/actions/workflows/${workflow.id}/runs?head_sha=${productSha}&per_page=100`, token, fetchImpl);
    if (!Array.isArray(runsPayload.workflow_runs) || runsPayload.workflow_runs.length === 0) {
      throw new Error("no Hosted CI run exists for the exact candidate SHA");
    }
    const matchingRuns = runsPayload.workflow_runs.filter((candidate) =>
      candidate.workflow_id === workflow.id && candidate.head_sha === productSha);
    run = matchingRuns.sort(candidateRunOrder)[0];
    if (!run || !Number.isSafeInteger(run.id) || run.id < 1 ||
        !positiveInteger.test(String(run.run_attempt ?? ""))) {
      throw new Error("same-SHA Hosted CI run identity is invalid");
    }
    attempt = String(run.run_attempt);
    exactRun = await githubJson(`/actions/runs/${run.id}`, token, fetchImpl);
    if (exactRun.id !== run.id || exactRun.run_attempt !== run.run_attempt ||
        exactRun.workflow_id !== workflow.id || exactRun.head_sha !== productSha ||
        exactRun.status !== "completed" || exactRun.conclusion !== "success" ||
        !["push", "workflow_dispatch"].includes(exactRun.event) ||
        exactRun.repository?.full_name !== REPOSITORY ||
        exactRun.head_repository?.full_name !== REPOSITORY) {
      throw new Error("latest same-SHA Hosted CI run is not a successful first-party run");
    }
    const jobsPayload = await githubJson(
      `/actions/runs/${run.id}/attempts/${attempt}/jobs?per_page=100`, token, fetchImpl);
    if (!Array.isArray(jobsPayload.jobs) || jobsPayload.total_count !== jobsPayload.jobs.length) {
      throw new Error("Hosted CI job list is incomplete");
    }
    jobs = CANDIDATE_REQUIRED_JOBS.map((name) => successfulJob(jobsPayload.jobs, name));
    const workerWasmJob = jobs[CANDIDATE_REQUIRED_JOBS.indexOf("node-contract-tests")];
    successfulStep(workerWasmJob, "Verify Worker WASM provenance");
    successfulStep(workerWasmJob, "Upload verified Worker WASM candidate");
    hosted["hosted-ci"] = {
      status: "PASS",
      run_id: String(run.id),
      run_attempt: attempt,
      workflow_path: workflow.path,
      product_source_sha: productSha,
      required_jobs: CANDIDATE_REQUIRED_JOBS,
    };
  } catch (error) {
    const diagnostic = error instanceof Error ? error.message : "Hosted CI evidence could not be verified";
    hosted["hosted-ci"].diagnostic = diagnostic;
    hosted["worker-wasm-artifact"].diagnostic = diagnostic;
    return hosted;
  }

  try {
    const artifactName = `${WORKER_WASM_ARTIFACT_PREFIX}-${run.id}-${attempt}`;
    const artifactPayload = await githubJson(`/actions/runs/${run.id}/artifacts?per_page=100`, token, fetchImpl);
    if (!Array.isArray(artifactPayload.artifacts) ||
        artifactPayload.total_count !== artifactPayload.artifacts.length) {
      throw new Error("Worker artifact listing is incomplete");
    }
    const artifacts = artifactPayload.artifacts.filter((artifact) => artifact.name === artifactName);
    if (artifacts.length !== 1) throw new Error("same-SHA Worker WASM artifact is missing or ambiguous");
    const artifact = artifacts[0];
    if (!Number.isSafeInteger(artifact.id) || artifact.id < 1 || artifact.expired !== false ||
        artifact.name !== artifactName || artifact.workflow_run?.id !== run.id ||
        artifact.workflow_run?.head_sha !== productSha ||
        artifact.workflow_run?.head_branch !== exactRun.head_branch ||
        artifact.workflow_run?.repository_id !== exactRun.repository?.id ||
        artifact.workflow_run?.head_repository_id !== exactRun.head_repository?.id ||
        !Number.isSafeInteger(artifact.size_in_bytes) || artifact.size_in_bytes < 1 ||
        artifact.size_in_bytes > MAX_ARCHIVE_BYTES ||
        !/^sha256:[a-f0-9]{64}$/u.test(artifact.digest ?? "")) {
      throw new Error("Worker WASM artifact metadata is not bound to the exact successful run");
    }
    const download = dependencies.downloadGithubArtifact ?? downloadGithubArtifact;
    const archive = await download({ artifactId: artifact.id, token, fetchImpl });
    if (archive.byteLength !== artifact.size_in_bytes ||
        `sha256:${sha256Hex(archive)}` !== artifact.digest) {
      throw new Error("downloaded Worker WASM artifact bytes differ from GitHub's size or digest");
    }
    const readArchive = dependencies.readTransportZip ?? readTransportZip;
    const files = await readArchive(archive);
    const transportRaw = files.get("release-transport.json");
    if (!(transportRaw instanceof Uint8Array) || files.size !== 1) {
      throw new Error("Worker WASM artifact ZIP must contain only release-transport.json");
    }
    const verify = dependencies.verifyWorkerWasmTransport ?? verifyWorkerWasmTransport;
    const workerWasm = await verify({ transportRaw, productRoot, productSha, dependencies });
    const reread = await githubJson(`/actions/artifacts/${artifact.id}`, token, fetchImpl);
    if (canonicalJson(reread) !== canonicalJson(artifact)) {
      throw new Error("Worker WASM artifact metadata changed during authenticated readback");
    }
    hosted["worker-wasm-artifact"] = {
      status: "PASS",
      artifact_id: artifact.id,
      artifact_name: artifact.name,
      artifact_digest: artifact.digest,
      artifact_byte_length: archive.byteLength,
      ...workerWasm,
    };
  } catch (error) {
    hosted["worker-wasm-artifact"] = {
      status: "FAIL",
      diagnostic: error instanceof Error ? error.message : "Worker WASM artifact could not be verified",
    };
  }
  return hosted;
}

export async function inspectCandidatePreflight({
  productRoot,
  productSha,
  token = process.env.TLSN_GITHUB_READ_TOKEN,
  fetchImpl = fetch,
  dependencies = {},
}) {
  if (typeof productRoot !== "string" || !productRoot ||
      !gitSha.test(productSha ?? "")) {
    throw new Error("candidate product root and full Git commit SHA are required");
  }
  const root = resolve(productRoot);
  const local = await localSourceChecks(root, productSha, dependencies);
  const validationSnapshot = dependencies.validationCheckoutSnapshot?.() ??
    checkoutSnapshot(repositoryRoot, dependencies.runCommand ?? runCommand);
  const checks = {
    ...local.checks,
    "validation-checkout": {
      status: validationSnapshot.clean ? "PASS" : "FAIL",
      head: validationSnapshot.head,
      clean: validationSnapshot.clean,
      changed_paths: validationSnapshot.changed_paths,
    },
  };
  const hosted = await hostedChecks({ productRoot: root, productSha, token, fetchImpl, dependencies });
  Object.assign(checks, hosted);
  const blockers = Object.entries(checks).filter(([, value]) => value.status !== "PASS").map(([name]) => name);
  const workerReady = blockers.length === 0;
  return {
    schema_version: 1,
    scope: "fusou-same-source-candidate-preflight-v1",
    product_source_sha: productSha,
    validation_source_sha: validationSnapshot.head,
    validation_source_clean: validationSnapshot.clean,
    validation_changed_paths: validationSnapshot.changed_paths,
    checks,
    worker_predeploy: {
      status: workerReady ? "WORKER_PREDEPLOY_READY" : "BLOCKED",
      scope: "same-source-v1",
      blockers,
    },
    full_release: {
      status: "BLOCKED",
      scope: "full-product-release",
      blockers: ["app-artifact-not-independently-checked", "notary-evidence-not-checked"],
      app_artifact_status: "NOT_INDEPENDENTLY_CHECKED",
      notary_evidence_status: "NOT_CHECKED",
    },
    artifacts: {
      worker_wasm: hosted["worker-wasm-artifact"],
      app: { status: "SEPARATE_CI_ARTIFACT_NOT_INDEPENDENTLY_CHECKED" },
    },
  };
}

export async function verifyWorkerWasmArtifactTransport({
  transportPath,
  productRoot,
  productSha,
  dependencies = {},
}) {
  const raw = await readFile(transportPath);
  return verifyWorkerWasmTransport({ transportRaw: raw, productRoot: resolve(productRoot), productSha, dependencies });
}

function parseArgs(argv) {
  const values = new Map();
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index];
    const value = argv[index + 1];
    if (!key?.startsWith("--") || value === undefined || values.has(key)) {
      throw new Error("invalid candidate preflight arguments");
    }
    values.set(key, value);
  }
  return values;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.has("--verify-worker-wasm-transport")) {
      const verified = await verifyWorkerWasmArtifactTransport({
        transportPath: args.get("--verify-worker-wasm-transport"),
        productRoot: args.get("--product-root"),
        productSha: args.get("--product-sha"),
      });
      console.log(canonicalJson(verified));
      process.exitCode = verified.status === "PASS" ? 0 : 1;
    } else {
      const result = await inspectCandidatePreflight({
        productRoot: args.get("--product-root"),
        productSha: args.get("--product-sha"),
      });
      console.log(canonicalJson(result));
      process.exitCode = result.worker_predeploy.status === "WORKER_PREDEPLOY_READY" ? 0 : 1;
    }
  } catch (error) {
    console.error(`[candidate-preflight] ${error instanceof Error ? error.message : "preflight failed"}`);
    process.exitCode = 1;
  }
}
