#!/usr/bin/env node

import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readdir, rmdir, unlink, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse as parseToml } from "smol-toml";
import { collectWasmArtifacts, collectWasmSourceInputs, WASM_ARTIFACT_NAMES } from "./wasm-provenance.mjs";
import { assertReleaseWasmProof } from "../../../scripts/release-wasm-proof.mjs";
import { WORKER_ROOT, WORKER_SOURCE_PATHS, inspectWorkerSource } from "../../../scripts/release-worker-source.mjs";
import { decodeReleaseTransport, encodeReleaseTransport } from "../../../scripts/release-transport.mjs";
import {
  A109_CROSS_REVISION_POLICY,
  CANDIDATE_REQUIRED_CHECKS,
  CANDIDATE_REQUIRED_JOBS,
  CANDIDATE_WORKFLOW_PATH,
  CANDIDATE_BRANCH,
  CROSS_REVISION_CONFIG_PATH,
  isCrossRevisionRunEvent,
  WORKER_REQUIRED_CHECKS,
} from "./candidate-validation-policy.mjs";
export {
  A109_CROSS_REVISION_POLICY,
  CANDIDATE_REQUIRED_CHECKS,
  CANDIDATE_REQUIRED_JOBS,
  CANDIDATE_WORKFLOW_PATH,
  WORKER_REQUIRED_CHECKS,
} from "./candidate-validation-policy.mjs";

const moduleDirectory = dirname(fileURLToPath(import.meta.url));
const validationRoot = resolve(moduleDirectory, "../../..");
const fixedWasmFixtureDirectory = resolve(moduleDirectory, "../fixtures/cross-revision/a109-worker-artifacts");
const cargoProjects = [
  { prefix: "proxy", manifest: "packages/FUSOU-PROXY/proxy-https/Cargo.toml",
    lockfile: "packages/FUSOU-PROXY/proxy-https/Cargo.lock" },
  { prefix: "verifier", manifest: "packages/FUSOU-TLSN-VERIFIER/Cargo.toml",
    lockfile: "packages/FUSOU-TLSN-VERIFIER/Cargo.lock" },
];
const hashBase64Url = (bytes) => createHash("sha256").update(bytes).digest("base64url");
const hashHex = (bytes) => createHash("sha256").update(bytes).digest("hex");
const canonicalJson = (value) => {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
};

function publicEnvironment(overrides = {}) {
  const allowed = ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "CARGO_HOME", "RUSTUP_HOME",
    "CARGO_TARGET_DIR", "RUSTUP_TOOLCHAIN", "RUSTUP_AUTO_INSTALL", "COREPACK_HOME", "PNPM_HOME",
    "CC_wasm32_unknown_unknown", "CFLAGS_wasm32_unknown_unknown"];
  const environment = Object.fromEntries(allowed.filter((key) => process.env[key] !== undefined)
    .map((key) => [key, process.env[key]]));
  return { ...environment, ...overrides, RUSTUP_TOOLCHAIN: "1.98.1", RUSTUP_AUTO_INSTALL: "0" };
}

function command(commandName, args, { cwd, env = publicEnvironment(), timeout = 600_000 } = {}) {
  const result = spawnSync(commandName, args, {
    cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout, maxBuffer: 16 * 1024 * 1024,
  });
  const exitCode = result.status === null ? null : result.status;
  const diagnostic = (result.error?.message || result.stderr || result.stdout || "")
    .replace(/\u001b\[[0-9;]*m/gu, "").trim().split("\n").slice(0, 4).join("\n").slice(0, 1200);
  return { exit_code: exitCode, signal: result.signal ?? null, diagnostic, spawn_error: result.error?.code ?? null, stdout: result.stdout ?? "" };
}

function gitOutput(root, args) {
  const result = command("git", args, { cwd: root, timeout: 15_000 });
  if (result.exit_code !== 0 || result.spawn_error) {
    throw new Error(`git ${args.join(" ")} failed${result.diagnostic ? `: ${result.diagnostic}` : ""}`);
  }
  return result.stdout.trim();
}

function checkoutSnapshot(root) {
  const top = resolve(gitOutput(root, ["rev-parse", "--show-toplevel"]));
  if (top !== resolve(root)) throw new Error("checkout root does not match the requested product/validation root");
  const head = gitOutput(root, ["rev-parse", "HEAD"]);
  const status = gitOutput(root, ["status", "--porcelain", "--untracked-files=all"]);
  return { head, clean: status.length === 0, changed_paths: status ? status.split("\n").map((line) => line.slice(3)) : [] };
}

function recordCommand(checks, key, result, successMessage) {
  checks[key] = {
    status: result.exit_code === 0 && result.spawn_error === null ? "PASS" : "FAIL",
    exit_code: result.exit_code,
    signal: result.signal,
    diagnostic: result.diagnostic || successMessage,
  };
}

async function sourceSnapshot(productRoot, productSha) {
  const initial = checkoutSnapshot(productRoot);
  const checks = {};
  checks["product-checkout-start"] = {
    status: initial.head === productSha && initial.clean ? "PASS" : "FAIL",
    head: initial.head,
    expected_head: productSha,
    clean: initial.clean,
    changed_paths: initial.changed_paths,
  };
  for (const project of cargoProjects) {
    const tracked = command("git", ["ls-files", "--error-unmatch", "--", project.lockfile], { cwd: productRoot, timeout: 15_000 });
    const notIgnored = command("git", ["check-ignore", "--quiet", "--no-index", "--", project.lockfile], { cwd: productRoot, timeout: 15_000 });
    checks[`${project.prefix}-lockfile-tracked`] = {
      status: tracked.exit_code === 0 && notIgnored.exit_code === 1 ? "PASS" : "FAIL",
      path: project.lockfile,
      tracked: tracked.exit_code === 0,
      ignored: notIgnored.exit_code === 0,
      diagnostic: tracked.diagnostic || notIgnored.diagnostic || "",
    };
  }
  return { initial, checks };
}

function runCargoChecks(productRoot, checks) {
  for (const project of cargoProjects) {
    const manifestPath = resolve(productRoot, project.manifest);
    const metadata = command("cargo", ["+1.98.1", "metadata", "--locked", "--no-deps", "--format-version", "1",
      "--manifest-path", manifestPath], { cwd: productRoot, env: publicEnvironment({ CARGO_NET_OFFLINE: "true" }) });
    let targetNames = [];
    if (metadata.exit_code === 0) {
      try {
        const parsed = JSON.parse(metadata.stdout);
        targetNames = parsed.packages.flatMap((pkg) => pkg.targets.map((target) => `${pkg.name}:${target.name}`));
      } catch {
        metadata.exit_code = 1;
        metadata.diagnostic = "cargo metadata returned malformed JSON";
      }
    }
    recordCommand(checks, `${project.prefix}-cargo-metadata`, metadata, "Cargo manifest metadata parsed");
    checks[`${project.prefix}-cargo-metadata`].targets = targetNames;
    const fetched = command("cargo", ["+1.98.1", "fetch", "--locked", "--manifest-path", manifestPath],
      { cwd: productRoot, env: publicEnvironment({ CARGO_NET_OFFLINE: "false" }) });
    recordCommand(checks, `${project.prefix}-cargo-fetch-locked`, fetched, "locked Cargo dependencies fetched");
  }
}

async function checkWorkerSource(productRoot, productSha) {
  const files = new Map();
  for (const path of WORKER_SOURCE_PATHS) {
    try {
      const bytes = await readFile(resolve(productRoot, path));
      files.set(path, bytes);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
  const result = inspectWorkerSource(files, productSha);
  return {
    status: result.status === "SOURCE_INPUTS_PRESENT" ? "PASS" : "FAIL",
    source_status: result.status,
    missing_paths: result.missing_paths ?? [],
    import_closure: result.import_closure ?? null,
    diagnostic: result.blockers?.join(",") ?? "",
  };
}

async function inspectWasm(productRoot, productSha, originalProvenanceRaw) {
  const workerDirectory = resolve(productRoot, WORKER_ROOT);
  const sourceInputs = await collectWasmSourceInputs({ workerDirectory });
  const artifactRecords = await collectWasmArtifacts({ artifactDirectory: fixedWasmFixtureDirectory });
  const artifactBytes = new Map();
  for (const name of WASM_ARTIFACT_NAMES) {
    const path = resolve(fixedWasmFixtureDirectory, name);
    const stats = await lstat(path);
    if (!stats.isFile() || stats.isSymbolicLink()) throw new Error(`WASM output must be a regular file: ${name}`);
    artifactBytes.set(name, await readFile(path));
  }
  const originalProvenance = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(originalProvenanceRaw));
  const originalProof = assertReleaseWasmProof(originalProvenanceRaw, {
    sourceSha: productSha,
    sourceInputs,
    toolchain: originalProvenance.toolchain,
    artifactBytes,
    modules: artifactBytes,
  });
  const wasm = artifactRecords.find((artifact) => artifact.name === A109_CROSS_REVISION_POLICY.worker_wasm_name);
  if (!wasm || wasm.byte_length !== A109_CROSS_REVISION_POLICY.worker_wasm_bytes ||
      wasm.sha256 !== A109_CROSS_REVISION_POLICY.worker_wasm_sha256) {
    throw new Error("fixed Worker WASM differs from the approved a109 artifact bytes or digest");
  }
  return {
    status: "PASS",
    wasm,
    artifacts: artifactRecords,
    original_provenance_sha256_hex: hashHex(originalProvenanceRaw),
    original_provenance_schema_version: originalProof.schema_version,
    source_commit_binding: originalProof.source_commit_sha,
    source_tree_status: originalProof.source_tree_status,
    artifact_bytes: artifactBytes,
    original_provenance_raw: Buffer.from(originalProvenanceRaw),
  };
}

async function removeStagedWasmInputs(createdFiles, directory, createdDirectory) {
  for (const [path, expected] of createdFiles.reverse()) {
    const stats = await lstat(path);
    if (!stats.isFile() || stats.isSymbolicLink() || !(await readFile(path)).equals(expected)) {
      throw new Error("staged Worker WASM input changed before cleanup");
    }
    await unlink(path);
  }
  if (createdDirectory) await rmdir(directory);
}

async function stageFixedWasmInputs(productRoot, artifactBytes, provenanceRaw) {
  const directory = resolve(productRoot, WORKER_ROOT, "src/wasm");
  let createdDirectory = false;
  try {
    await mkdir(directory, { mode: 0o700 });
    createdDirectory = true;
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
  }
  const directoryStats = await lstat(directory);
  if (!directoryStats.isDirectory() || directoryStats.isSymbolicLink()) {
    throw new Error("Worker WASM input directory must be a real directory");
  }
  const createdFiles = [];
  const entries = [...artifactBytes, ["wasm-provenance.json", provenanceRaw]];
  try {
    for (const [name, expected] of entries) {
      const path = resolve(directory, name);
      let existing;
      try {
        const stats = await lstat(path);
        if (!stats.isFile() || stats.isSymbolicLink()) {
          throw new Error(`Worker WASM input must be a regular file: ${name}`);
        }
        existing = await readFile(path);
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
      if (existing) {
        if (!existing.equals(expected)) throw new Error(`existing Worker WASM input differs from fixed artifact: ${name}`);
        continue;
      }
      await writeFile(path, expected, { flag: "wx", mode: 0o600 });
      createdFiles.push([path, expected]);
    }
  } catch (error) {
    try {
      await removeStagedWasmInputs(createdFiles, directory, createdDirectory);
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "fixed Worker WASM staging and cleanup both failed");
    }
    throw error;
  }
  return () => removeStagedWasmInputs(createdFiles, directory, createdDirectory);
}

async function runNodeRegressions(productRoot, productSha) {
  const env = publicEnvironment({
    FUSOU_PRODUCT_ROOT: productRoot,
    FUSOU_PRODUCT_SHA: productSha,
  });
  const result = command(process.execPath, ["--experimental-strip-types", "--test",
    "scripts/release-worker-source.test.mjs", "scripts/release-worker-integration.test.mjs"],
  { cwd: validationRoot, env, timeout: 600_000 });
  const summary = result.stdout.match(/# tests \d+[\s\S]*?# fail \d+/u)?.[0] ?? "";
  return {
    status: result.exit_code === 0 && result.spawn_error === null ? "PASS" : "FAIL",
    exit_code: result.exit_code,
    diagnostic: result.diagnostic,
    summary,
  };
}

function workflowSnapshot(configPath) {
  const validation = checkoutSnapshot(validationRoot);
  const workflowBlobSha1 = gitOutput(validationRoot, ["hash-object", CANDIDATE_WORKFLOW_PATH]);
  const runId = process.env.GITHUB_RUN_ID ?? "";
  const runAttempt = process.env.GITHUB_RUN_ATTEMPT ?? "";
  const githubSha = process.env.GITHUB_SHA ?? "";
  const workflowSha = process.env.GITHUB_WORKFLOW_SHA ?? githubSha;
  const bound = validation.clean && /^[a-f0-9]{40}$/u.test(validation.head) &&
    githubSha === validation.head && workflowSha === validation.head &&
    process.env.GITHUB_REPOSITORY === "tsukasa-u/FUSOU" &&
    /^[1-9][0-9]*$/u.test(runId) && /^[1-9][0-9]*$/u.test(runAttempt) &&
    isCrossRevisionRunEvent(process.env.GITHUB_EVENT_NAME, configPath) &&
    process.env.GITHUB_REF === `refs/heads/${CANDIDATE_BRANCH}`;
  return {
    status: bound ? "PASS" : "FAIL",
    repository: process.env.GITHUB_REPOSITORY ?? "tsukasa-u/FUSOU",
    validation_source_sha: validation.head,
    validation_tree_clean: validation.clean,
    workflow_path: CANDIDATE_WORKFLOW_PATH,
    workflow_blob_sha1: workflowBlobSha1,
    workflow_sha: workflowSha,
    run_id: runId,
    run_attempt: runAttempt,
    event: process.env.GITHUB_EVENT_NAME ?? "local",
    ref: process.env.GITHUB_REF ?? "local",
    changed_paths: validation.changed_paths,
  };
}

function targetBinding(target) {
  const validWorker = typeof target.worker_name === "string" && /^[a-z][a-z0-9-]{1,62}[a-z0-9]$/u.test(target.worker_name);
  const validDeployment = typeof target.logical_deployment_id === "string" &&
    /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(target.logical_deployment_id);
  const validManifest = typeof target.public_manifest_sha256 === "string" &&
    /^[A-Za-z0-9_-]{43}$/u.test(target.public_manifest_sha256);
  const binding = {
    worker_name: target.worker_name ?? "",
    logical_deployment_id: target.logical_deployment_id ?? "",
    public_manifest_sha256: target.public_manifest_sha256 ?? "",
    worker_domain: A109_CROSS_REVISION_POLICY.worker_domain,
  };
  return { status: validWorker && validDeployment && validManifest ? "PASS" : "FAIL", ...binding };
}

function assertNoSecretConfigurationFields(value, path = "") {
  if (!value || typeof value !== "object") return;
  for (const [key, nested] of Object.entries(value)) {
    if (/(?:secret|token|password|credential|private[_-]?key|api[_-]?key)/iu.test(key)) {
      throw new Error(`Worker Wrangler config contains a secret-bearing field: ${path ? `${path}.` : ""}${key}`);
    }
    assertNoSecretConfigurationFields(nested, path ? `${path}.${key}` : key);
  }
}

function configEntries(value) {
  return Array.isArray(value) ? value : [];
}

function oneBinding(bindings, name, type, resourceKey) {
  const matches = bindings.filter((binding) => binding?.binding === name);
  if (matches.length !== 1 || typeof matches[0][resourceKey] !== "string" || !matches[0][resourceKey] ||
      type && matches[0].type !== type) {
    throw new Error(`production Wrangler config must define one ${name} ${type ?? "binding"}`);
  }
  return matches[0];
}

export function validateWorkerWranglerConfig(raw, { path, target }) {
  if (!(raw instanceof Uint8Array) || raw.byteLength === 0) throw new Error("Worker Wrangler config must not be empty");
  if (typeof path !== "string" ||
      !/^packages\/FUSOU-TLSN-VERIFICATION-WORKER\/[A-Za-z0-9_./-]+\.toml$/u.test(path) ||
      path.split("/").includes("..")) {
    throw new Error("Worker Wrangler config must be a tracked TOML file inside the Worker package");
  }
  let config;
  try {
    config = parseToml(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  } catch {
    throw new Error("Worker Wrangler config is not valid UTF-8 TOML");
  }
  assertNoSecretConfigurationFields(config);
  const production = config.env?.production;
  if (!production || production.name !== target.worker_name ||
      !/^[a-f0-9]{32}$/u.test(config.account_id ?? "") ||
      production.main && production.main !== config.main ||
      (config.main ?? production.main) !== "src/index.ts") {
    throw new Error("Worker Wrangler config does not pin the expected production Worker, account and entrypoint");
  }
  if (path === CROSS_REVISION_CONFIG_PATH &&
      (production.vars?.TLSN_PRODUCTION_DEPLOYMENT_ID !== target.logical_deployment_id ||
       production.vars?.TLSN_GIT_COMMIT_SHA !== A109_CROSS_REVISION_POLICY.product_sha ||
       config.keep_vars !== true)) {
    throw new Error("Fixed Worker config does not bind the selected source and logical deployment while retaining live vars");
  }
  const doBindings = configEntries(production.durable_objects?.bindings);
  const doMatches = doBindings.filter((binding) =>
    binding?.name === "TLSN_BINDINGS" && binding.class_name === "TlsnBindingAuthorityDurableObject");
  const r2Bindings = configEntries(production.r2_buckets);
  const r2 = oneBinding(r2Bindings, "TLSN_PRESENTATIONS", undefined, "bucket_name");
  const producers = configEntries(production.queues?.producers);
  const consumers = configEntries(production.queues?.consumers);
  const queueNames = new Set(producers.filter((binding) => binding?.binding === "TLSN_VERIFICATION_QUEUE")
    .map((binding) => binding.queue).filter((value) => typeof value === "string"));
  const queueConsumers = consumers.filter((consumer) => queueNames.has(consumer?.queue));
  const versionMetadata = production.version_metadata ?? config.version_metadata;
  const vars = production.vars ?? {};
  const routes = production.routes ?? config.routes ?? [];
  const routeMatches = configEntries(routes).some((route) =>
    route?.pattern === `${target.worker_domain}/*` ||
    route?.pattern === target.worker_domain ||
    route?.custom_domain === target.worker_domain);
  if (doMatches.length !== 1 || queueNames.size !== 1 || queueConsumers.length !== 1 ||
      versionMetadata?.binding !== "CF_VERSION_METADATA" ||
      vars.TLSN_ENVIRONMENT !== "production" || vars.TLSN_DEPLOYMENT_ROLE !== "production" ||
      vars.TLSN_PRODUCTION_EXECUTION_MODE !== "queue" ||
      vars.TLSN_PRODUCTION_WORKER_NAME !== target.worker_name ||
      (production.workers_dev ?? config.workers_dev) !== false ||
      (production.preview_urls ?? config.preview_urls) !== false || !routeMatches ||
      !configEntries(config.rules).some((rule) => rule?.type === "CompiledWasm" &&
        configEntries(rule.globs).includes("**/*.wasm"))) {
    throw new Error("Worker Wrangler config is missing a required Production binding, route or runtime setting");
  }
  const bindingInventory = {
    durable_objects: doMatches.map(({ name, class_name }) => ({ name, class_name })),
    r2_buckets: [{ binding: r2.binding, bucket_name: r2.bucket_name }],
    queues: {
      producers: producers.filter((binding) => binding?.binding === "TLSN_VERIFICATION_QUEUE"),
      consumers: queueConsumers,
    },
    version_metadata: { binding: versionMetadata.binding },
    route: target.worker_domain,
  };
  return {
    path,
    sha256: hashBase64Url(raw),
    account_id: config.account_id,
    worker_name: production.name,
    environment: "production",
    worker_domain: target.worker_domain,
    binding_inventory_sha256: hashBase64Url(Buffer.from(canonicalJson(bindingInventory))),
  };
}

async function inspectWorkerWranglerConfig(productRoot, configPath, target) {
  if (typeof configPath !== "string" || !configPath.trim()) {
    throw new Error("an explicit dedicated Production Wrangler config path is required");
  }
  const root = configPath === CROSS_REVISION_CONFIG_PATH ? validationRoot : resolve(productRoot);
  const absolutePath = resolve(root, configPath);
  const relativePath = relative(root, absolutePath);
  if (isAbsolute(relativePath) || relativePath.startsWith("..") ||
      !relativePath.startsWith(`${WORKER_ROOT}/`)) {
    throw new Error("Worker Wrangler config must be inside the selected product checkout");
  }
  const stats = await lstat(absolutePath);
  if (!stats.isFile() || stats.isSymbolicLink()) throw new Error("Worker Wrangler config must be a regular tracked file");
  const tracked = command("git", ["ls-files", "--error-unmatch", "--", relativePath], { cwd: root, timeout: 15_000 });
  if (tracked.exit_code !== 0) throw new Error("Worker Wrangler config must be tracked by the selected product revision");
  const raw = await readFile(absolutePath);
  const config = validateWorkerWranglerConfig(raw, { path: relativePath, target });
  const blobSha1 = gitOutput(root, ["hash-object", "--no-filters", "--", relativePath]);
  if (gitOutput(root, ["rev-parse", `HEAD:${relativePath}`]) !== blobSha1) {
    throw new Error("Worker Wrangler config bytes do not match the committed Git blob");
  }
  return { config: { ...config, blob_sha1: blobSha1 }, absolutePath, raw };
}

async function bundleWasmArtifacts(directory) {
  const found = [];
  async function visit(current, prefix = "") {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = resolve(current, entry.name);
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) throw new Error("Wrangler dry-run output must not contain symbolic links");
      if (entry.isDirectory()) await visit(path, relativePath);
      else if (entry.isFile() && entry.name.endsWith(".wasm")) {
        const bytes = await readFile(path);
        found.push({ path: relativePath, byte_length: bytes.byteLength, sha256: hashBase64Url(bytes) });
      }
    }
  }
  await visit(directory);
  return found;
}

export async function inspectCandidate({
  productRoot,
  productSha,
  target = {},
  outputDirectory,
  workerWranglerConfigPath,
  originalProvenancePath = resolve(validationRoot, A109_CROSS_REVISION_POLICY.original_provenance_path),
}) {
  if (typeof outputDirectory !== "string" || !outputDirectory) throw new Error("candidate evidence output directory is required");
  const root = resolve(productRoot);
  if (!/^[a-f0-9]{40}$/u.test(productSha ?? "")) throw new Error("product source SHA must be a full Git commit SHA");
  const { initial, checks } = await sourceSnapshot(root, productSha);
  const validation = workflowSnapshot(workerWranglerConfigPath);
  checks.validation = validation;
  checks["validation-checkout"] = { status: validation.status, head: validation.validation_source_sha,
    clean: validation.validation_tree_clean, changed_paths: validation.changed_paths };

  runCargoChecks(root, checks);
  try {
    checks["worker-import-closure"] = await checkWorkerSource(root, productSha);
  } catch (error) {
    checks["worker-import-closure"] = { status: "FAIL", diagnostic: error instanceof Error ? error.message : String(error) };
  }
  checks["node-source-regressions"] = await runNodeRegressions(root, productSha);

  const binding = targetBinding(target);
  checks["deployment-target-binding"] = binding;
  let workerConfigResult;
  try {
    workerConfigResult = await inspectWorkerWranglerConfig(root, workerWranglerConfigPath, binding);
    checks["worker-wrangler-config"] = { status: "PASS", ...workerConfigResult.config };
  } catch (error) {
    checks["worker-wrangler-config"] = {
      status: "FAIL",
      diagnostic: error instanceof Error ? error.message : String(error),
    };
  }

  await mkdir(outputDirectory, { recursive: true });
  let originalProvenanceRaw;
  let wasmResult;
  try {
    originalProvenanceRaw = await readFile(originalProvenancePath);
    if (hashHex(originalProvenanceRaw) !== A109_CROSS_REVISION_POLICY.original_provenance_sha256_hex) {
      throw new Error("pinned original provenance sidecar digest mismatch");
    }
    if (productSha !== A109_CROSS_REVISION_POLICY.product_sha) {
      throw new Error("this provenance fixture is pinned to the selected a109 product commit only");
    }
    wasmResult = await inspectWasm(root, productSha, originalProvenanceRaw);
    checks["fixed-worker-wasm-proof"] = { status: "PASS", wasm: wasmResult.wasm,
      fixed_provenance_sha256_hex: wasmResult.original_provenance_sha256_hex,
      source_commit_binding: wasmResult.source_commit_binding,
      source_tree_status: wasmResult.source_tree_status };
  } catch (error) {
    checks["fixed-worker-wasm-proof"] = { status: "FAIL", diagnostic: error instanceof Error ? error.message : String(error) };
  }
  if (wasmResult && workerConfigResult) {
    try {
      const cleanup = await stageFixedWasmInputs(root, wasmResult.artifact_bytes, wasmResult.original_provenance_raw);
      let stagedConfig;
      try {
        if (workerConfigResult.config.path === CROSS_REVISION_CONFIG_PATH) {
          const stagedPath = resolve(root, WORKER_ROOT, `.testplay-${randomUUID()}.toml`);
          await writeFile(stagedPath, workerConfigResult.raw, { flag: "wx", mode: 0o600 });
          stagedConfig = stagedPath;
        }
        const outDirectory = resolve(outputDirectory, "worker-dry-run");
        const dryRun = command("corepack", ["pnpm", "--dir", resolve(root, WORKER_ROOT), "exec", "wrangler",
          "deploy", "--dry-run", "--config", stagedConfig ?? workerConfigResult.absolutePath, "--env", "production",
          "--outdir", outDirectory, "--metafile", resolve(outDirectory, "bundle-meta.json")],
        { cwd: root, env: publicEnvironment({ FUSOU_RELEASE_SOURCE_SHA: productSha }), timeout: 600_000 });
        const bundleArtifacts = dryRun.exit_code === 0 && !dryRun.spawn_error
          ? await bundleWasmArtifacts(outDirectory)
          : [];
        const bundledWasmMatches = bundleArtifacts.length === 1 &&
          bundleArtifacts[0].byte_length === wasmResult.wasm.byte_length &&
          bundleArtifacts[0].sha256 === wasmResult.wasm.sha256;
        checks["worker-wrangler-dry-run"] = {
          status: dryRun.exit_code === 0 && !dryRun.spawn_error && bundledWasmMatches ? "PASS" : "FAIL",
          exit_code: dryRun.exit_code,
          signal: dryRun.signal,
          diagnostic: dryRun.diagnostic || (bundledWasmMatches
            ? "effective production-config bundle contains the exact fixed Worker WASM"
            : "effective production-config bundle does not contain exactly the fixed Worker WASM"),
          config_path: workerConfigResult.config.path,
          config_sha256: workerConfigResult.config.sha256,
          bundle_artifacts: bundleArtifacts,
        };
      } finally {
        try {
          if (stagedConfig) await unlink(stagedConfig);
        } finally {
          await cleanup();
        }
      }
    } catch (error) {
      checks["worker-wrangler-dry-run"] = {
        status: "FAIL",
        diagnostic: error instanceof Error ? error.message : String(error),
      };
    }
  } else {
    checks["worker-wrangler-dry-run"] = {
      status: "FAIL",
      diagnostic: workerConfigResult
        ? "fixed Worker WASM proof must pass before the Worker dry-run"
        : "dedicated Production Wrangler config must pass before the Worker dry-run",
    };
  }

  const after = checkoutSnapshot(root);
  checks["product-checkout-end"] = {
    status: after.head === productSha && after.clean ? "PASS" : "FAIL",
    head: after.head,
    expected_head: productSha,
    clean: after.clean,
    changed_paths: after.changed_paths,
  };
  checks["product-checkout-start"].status ??= "FAIL";
  for (const project of cargoProjects) {
    checks[`${project.prefix}-lockfile-tracked`].status ??= "FAIL";
  }
  const requiredChecks = Object.fromEntries(CANDIDATE_REQUIRED_CHECKS.map((name) => [name, checks[name]?.status ?? "FAIL"]));
  const blockers = Object.entries(requiredChecks).filter(([, status]) => status !== "PASS").map(([name]) => name);
  const workerRequiredChecks = Object.fromEntries(WORKER_REQUIRED_CHECKS
    .map((name) => [name, checks[name]?.status ?? "FAIL"]));
  const workerBlockers = Object.entries(workerRequiredChecks)
    .filter(([, status]) => status !== "PASS").map(([name]) => name);
  const fullReleaseBlockers = [
    ...blockers,
    "app-artifact-not-checked",
    "notary-artifact-not-checked",
  ];
  const report = {
    schema_version: 1,
    scope: "fusou-cross-revision-candidate-validation-v1",
    repository: "tsukasa-u/FUSOU",
    product_source_sha: productSha,
    validation_source_sha: validation.validation_source_sha,
    workflow: {
      path: validation.workflow_path,
      blob_sha1: validation.workflow_blob_sha1,
      workflow_sha: validation.workflow_sha,
      run_id: validation.run_id,
      run_attempt: validation.run_attempt,
      event: validation.event,
      ref: validation.ref,
      required_jobs: CANDIDATE_REQUIRED_JOBS,
    },
    target: binding,
    checks,
    required_check_statuses: requiredChecks,
    worker_predeploy: {
      status: workerBlockers.length === 0 ? "WORKER_PREDEPLOY_PASSED" : "BLOCKED",
      scope: "worker-artifact-only",
      blockers: workerBlockers,
      required_check_statuses: workerRequiredChecks,
    },
    readiness: {
      status: "BLOCKED",
      blockers: fullReleaseBlockers,
      app_artifact_status: "NOT_CHECKED",
      notary_artifact_status: "NOT_CHECKED",
      scope: "full-product-release",
    },
    worker_config: workerConfigResult?.config ?? { status: "BLOCKED" },
    worker_artifacts: wasmResult ? {
      status: "PASS",
      wasm: { ...wasmResult.wasm },
      artifact_files: wasmResult.artifacts,
      fixed_provenance_sha256_hex: wasmResult.original_provenance_sha256_hex,
      source_commit_binding: wasmResult.source_commit_binding,
      source_tree_status: wasmResult.source_tree_status,
    } : { status: "BLOCKED" },
    product_checkout: { initial, final: after },
  };

  const reportRaw = Buffer.from(`${canonicalJson(report)}\n`);
  const files = new Map([["release-report.json", reportRaw], ["candidate-validation.json", reportRaw]]);
  if (wasmResult) {
    for (const [name, bytes] of wasmResult.artifact_bytes) files.set(`worker-${name}`, Buffer.from(bytes));
    files.set("worker-fixed-wasm-provenance.json", wasmResult.original_provenance_raw);
  }
  const transportRaw = encodeReleaseTransport(files);
  await mkdir(outputDirectory, { recursive: true });
  await writeFile(resolve(outputDirectory, "candidate-validation.json"), reportRaw, { flag: "wx", mode: 0o600 });
  await writeFile(resolve(outputDirectory, "release-transport.json"), transportRaw, { flag: "wx", mode: 0o600 });
  return { report, reportRaw, transportRaw, status: report.worker_predeploy.status };
}

export async function verifyCandidateTransport({ transportPath, expectedReportPath, productRoot }) {
  const transportRaw = await readFile(transportPath);
  const files = decodeReleaseTransport(transportRaw);
  const expectedReport = await readFile(expectedReportPath);
  if (!files.has("candidate-validation.json") || !files.get("candidate-validation.json").equals(expectedReport) ||
      !files.get("release-report.json")?.equals(expectedReport)) {
    throw new Error("retrieved candidate report differs from the issued report");
  }
  const report = JSON.parse(expectedReport);
  const expectedNames = ["candidate-validation.json", "release-report.json"];
  if (report.worker_artifacts?.status === "PASS") {
    expectedNames.push(...WASM_ARTIFACT_NAMES.map((name) => `worker-${name}`),
      "worker-fixed-wasm-provenance.json");
  }
  if (files.size !== expectedNames.length || expectedNames.some((name) => !files.has(name))) {
    throw new Error("retrieved candidate transport inventory is incomplete or unexpected");
  }
  if (report.worker_artifacts?.status !== "PASS") {
    return { status: "VERIFIED_BLOCKED_REPORT_READBACK", file_count: files.size };
  }
  const productSnapshot = checkoutSnapshot(resolve(productRoot));
  if (productSnapshot.head !== report.product_source_sha || !productSnapshot.clean) {
    throw new Error("product checkout changed before candidate artifact readback");
  }
  const artifactDirectory = fixedWasmFixtureDirectory;
  const artifactBytes = new Map();
  for (const name of WASM_ARTIFACT_NAMES) {
    const archived = files.get(`worker-${name}`);
    const fixed = await readFile(resolve(artifactDirectory, name));
    if (!(archived instanceof Uint8Array) || !archived.equals(fixed)) {
      throw new Error(`retrieved Worker artifact differs from the fixed artifact: ${name}`);
    }
    artifactBytes.set(name, fixed);
  }
  const fixedProvenance = files.get("worker-fixed-wasm-provenance.json");
  if (!(fixedProvenance instanceof Uint8Array) ||
      hashHex(fixedProvenance) !== report.worker_artifacts.fixed_provenance_sha256_hex ||
      !fixedProvenance.equals(await readFile(resolve(artifactDirectory, "wasm-provenance.json")))) {
    throw new Error("retrieved fixed WASM provenance differs from the evidence report");
  }
  const sourceInputs = await collectWasmSourceInputs({ workerDirectory: resolve(productRoot, WORKER_ROOT) });
  const provenance = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(fixedProvenance));
  assertReleaseWasmProof(fixedProvenance, {
    sourceSha: report.product_source_sha,
    sourceInputs,
    toolchain: provenance.toolchain,
    artifactBytes,
    modules: artifactBytes,
  });
  if (report.worker_artifacts.artifact_files.length !== WASM_ARTIFACT_NAMES.length ||
      report.worker_artifacts.artifact_files.some((entry, index) => {
        const name = WASM_ARTIFACT_NAMES[index];
        const bytes = artifactBytes.get(name);
        return entry.name !== name || entry.byte_length !== bytes.byteLength || entry.sha256 !== hashBase64Url(bytes);
      })) {
    throw new Error("retrieved Worker artifact report does not match fixed bytes");
  }
  if (report.worker_predeploy?.status !== "WORKER_PREDEPLOY_PASSED") {
    return { status: "VERIFIED_BLOCKED_REPORT_READBACK", file_count: files.size };
  }
  const configRaw = await readFile(resolve(productRoot, report.worker_config.path));
  const configResult = validateWorkerWranglerConfig(configRaw, {
    path: report.worker_config.path,
    target: report.target,
  });
  if (configResult.sha256 !== report.worker_config.sha256 ||
      configResult.account_id !== report.worker_config.account_id ||
      configResult.worker_name !== report.worker_config.worker_name ||
      gitOutput(resolve(productRoot), ["hash-object", "--no-filters", "--", report.worker_config.path]) !==
        report.worker_config.blob_sha1) {
    throw new Error("retrieved Worker Wrangler config differs from the attested config identity");
  }
  return { status: "VERIFIED_WORKER_PREDEPLOY_READBACK", file_count: files.size };
}

function parseArgs(argv) {
  const values = new Map();
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index], value = argv[index + 1];
    if (!key?.startsWith("--") || value === undefined || values.has(key)) throw new Error("invalid candidate-validation arguments");
    values.set(key, value);
  }
  return values;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.has("--verify-transport")) {
      const result = await verifyCandidateTransport({
        transportPath: args.get("--verify-transport"),
        expectedReportPath: args.get("--expected-report"),
        productRoot: args.get("--product-root"),
      });
      console.log(canonicalJson(result));
    } else {
      const result = await inspectCandidate({
        productRoot: args.get("--product-root"),
        productSha: args.get("--product-sha"),
        workerWranglerConfigPath: args.get("--worker-wrangler-config"),
        target: {
          worker_name: args.get("--worker-name"),
          logical_deployment_id: args.get("--logical-deployment-id"),
          public_manifest_sha256: args.get("--public-manifest-sha256"),
        },
        outputDirectory: args.get("--output-dir"),
      });
      console.log(canonicalJson({
        readiness: result.report.readiness,
        worker_predeploy: result.report.worker_predeploy,
        required_check_statuses: result.report.required_check_statuses,
      }));
      if (result.status !== "WORKER_PREDEPLOY_PASSED") process.exitCode = 1;
    }
  } catch (error) {
    console.error(`[candidate-validation] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
