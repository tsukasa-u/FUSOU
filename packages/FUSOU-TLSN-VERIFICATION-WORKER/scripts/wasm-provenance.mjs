import { createHash } from "node:crypto";
import { accessSync, constants, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { lstat, readFile, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { basename, delimiter, dirname, extname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { publicToolEnvironment } from "./app-build-tool-environment.mjs";

export const WASM_PROVENANCE_SCHEMA_VERSION = 4;
export const WASM_PROVENANCE_SCOPE = "fusou-tlsn-wasm-build-provenance";
export const WASM_ARTIFACT_NAMES = Object.freeze([
  "fusou_tlsn_verifier.js",
  "fusou_tlsn_verifier.d.ts",
  "fusou_tlsn_verifier_bg.wasm",
  "fusou_tlsn_verifier_bg.wasm.d.ts",
]);
export const WASM_BUILD_ARGUMENTS = Object.freeze(["build", "--mode", "no-install", "--target", "web", "--release",
  "--out-dir", "../FUSOU-TLSN-VERIFICATION-WORKER/src/wasm", "--", "--locked"]);

const HASH_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const MODULE_DIRECTORY = dirname(fileURLToPath(import.meta.url));

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("base64url");
}

function exactKeys(value, keys, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || Object.keys(value).sort().join("\0") !== [...keys].sort().join("\0")) {
    throw new Error(`${label} fields are invalid`);
  }
}

function commandOutput(command, args, label, environment = process.env) {
  const result = spawnSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: environment });
  if (result.error || result.status !== 0) throw new Error(`${label} is unavailable`);
  return result.stdout.trim();
}

function findExecutableCommandPath(command, environment = process.env) {
  if (typeof command !== "string" || command.length === 0) throw new Error("executable command is required");
  const commandHasPath = isAbsolute(command) || command.includes("/") || command.includes("\\");
  const extensions = process.platform === "win32" && !extname(command)
    ? (environment.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";")
    : [""];
  const candidates = commandHasPath
    ? extensions.map((extension) => `${command}${extension}`)
    : (environment.PATH ?? "").split(delimiter).filter(Boolean)
      .flatMap((directory) => extensions.map((extension) => resolve(directory, `${command}${extension}`)));
  for (const candidate of candidates) {
    try {
      accessSync(candidate, process.platform === "win32" ? undefined : constants.X_OK);
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      continue;
    }
  }
  throw new Error(`executable is unavailable: ${command}`);
}

export function resolveExecutablePath(command, environment = process.env) {
  return realpathSync(findExecutableCommandPath(command, environment));
}

export function wasmBuildContext({
  workerDirectory = resolve(MODULE_DIRECTORY, ".."),
  environment = process.env,
} = {}) {
  const repositoryRoot = resolve(workerDirectory, "../..");
  const verifierDirectory = resolve(workerDirectory, "../FUSOU-TLSN-VERIFIER");
  const homeDirectory = resolve(verifierDirectory, environment.HOME ?? homedir());
  const cargoHome = resolve(verifierDirectory, environment.CARGO_HOME || resolve(homeDirectory, ".cargo"));
  const cargoTargetDirectory = resolve(verifierDirectory, environment.CARGO_TARGET_DIR || "target");
  const rustflags = [`--remap-path-prefix=${cargoHome}=/fusou/cargo-home`];
  return {
    repository_root: repositoryRoot,
    cargo_home: cargoHome,
    cargo_target_directory: cargoTargetDirectory,
    rustflags,
  };
}

function executableIdentity(path, version, { commandPath } = {}) {
  const resolvedPath = resolveExecutablePath(path);
  const identity = {
    path: resolvedPath,
    sha256: sha256(readFileSync(resolvedPath)),
    version,
  };
  if (commandPath) {
    const resolvedCommandPath = resolveExecutablePath(commandPath);
    identity.command_path = commandPath;
    identity.command_sha256 = sha256(readFileSync(resolvedCommandPath));
  }
  return identity;
}

function rustToolchainBinaries(environment) {
  const rustcCommandPath = findExecutableCommandPath("rustc", environment);
  const cargoCommandPath = findExecutableCommandPath("cargo", environment);
  const rustcVersion = commandOutput(rustcCommandPath, ["--version", "--verbose"], "rustc", environment);
  const rustcSysroot = commandOutput(rustcCommandPath, ["--print", "sysroot"], "rustc sysroot", environment);
  const host = rustcVersion.match(/^host: (.+)$/m)?.[1];
  if (!host) throw new Error("rustc host triple is unavailable");
  const rustcPath = resolveExecutablePath(resolve(rustcSysroot, "bin/rustc"), environment);
  const cargoPath = resolveExecutablePath(resolve(rustcSysroot, "bin/cargo"), environment);
  const rustLldPath = resolveExecutablePath(resolve(rustcSysroot, "lib/rustlib", host, "bin/rust-lld"), environment);
  return {
    rustc: executableIdentity(rustcPath, rustcVersion, { commandPath: rustcCommandPath }),
    cargo: executableIdentity(cargoPath, commandOutput(cargoCommandPath, ["--version"], "cargo", environment),
      { commandPath: cargoCommandPath }),
    rust_lld: executableIdentity(rustLldPath, commandOutput(rustLldPath, ["-flavor", "wasm", "--version"], "rust-lld", environment)),
    rustc_command_path: rustcCommandPath,
    cargo_command_path: cargoCommandPath,
  };
}

export function findWasmCompiler(environment = process.env) {
  if (environment.CC_wasm32_unknown_unknown) {
    return resolveExecutablePath(environment.CC_wasm32_unknown_unknown, environment);
  }
  for (const candidate of ["clang", "clang-18", "clang-17"]) {
    try {
      const path = resolveExecutablePath(candidate, environment);
      const result = spawnSync(path, ["--version"], { stdio: "ignore", env: publicToolEnvironment(environment) });
      if (!result.error && result.status === 0) return path;
    } catch {
      continue;
    }
  }
  return undefined;
}

export function wasmCompilerFlags(compiler, environment = process.env) {
  const path = resolveExecutablePath(compiler, environment);
  const result = spawnSync(path, ["-print-resource-dir"], { encoding: "utf8", env: publicToolEnvironment(environment) });
  if (result.error || result.status !== 0) throw new Error("wasm Clang resource directory is unavailable");
  const resourceDirectory = result.stdout.trim();
  const flags = ["--target=wasm32-unknown-unknown"];
  if (resourceDirectory) flags.push(`-I${resolve(resourceDirectory, "include")}`);
  flags.push(environment.CFLAGS_wasm32_unknown_unknown ?? "");
  return flags.join(" ").trim();
}

export function resolveWasmPackCommand(workerDirectory, environment = process.env) {
  const local = resolve(workerDirectory, "../../node_modules/.bin", process.platform === "win32" ? "wasm-pack.cmd" : "wasm-pack");
  return resolveExecutablePath(existsSync(local) ? local : "wasm-pack", environment);
}

function listTrackedFiles(directory, repositoryRoot) {
  const path = relative(repositoryRoot, directory).split(sep).join("/");
  const result = spawnSync("git", ["ls-files", "--full-name", "-z", "--", path], {
    cwd: repositoryRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.error || result.status !== 0) throw new Error(`cannot list tracked WASM source inputs: ${path}`);
  return result.stdout.split("\0").filter(Boolean).map((trackedPath) => resolve(repositoryRoot, trackedPath));
}

export async function collectWasmSourceInputs({ workerDirectory = resolve(MODULE_DIRECTORY, "..") } = {}) {
  const repositoryRoot = resolve(workerDirectory, "../..");
  const verifierDirectory = resolve(workerDirectory, "../FUSOU-TLSN-VERIFIER");
  const sparseDirectory = resolve(workerDirectory, "../tlsn-alpha15-sparse");
  const selected = [
    resolve(verifierDirectory, "Cargo.toml"),
    resolve(verifierDirectory, "Cargo.lock"),
    ...listTrackedFiles(resolve(verifierDirectory, "src"), repositoryRoot),
    resolve(sparseDirectory, "Cargo.toml"),
    ...listTrackedFiles(resolve(sparseDirectory, "crates"), repositoryRoot),
    resolve(workerDirectory, "scripts/build-wasm.mjs"),
    resolve(workerDirectory, "scripts/verify-wasm-provenance.mjs"),
    resolve(workerDirectory, "scripts/app-build-tool-environment.mjs"),
    resolve(workerDirectory, "scripts/wasm-provenance.mjs"),
  ].sort((a, b) => a.localeCompare(b));
  const inputs = [];
  for (const absolutePath of selected) {
    const path = relative(repositoryRoot, absolutePath).split(sep).join("/");
    if (!path || path.startsWith("../")) throw new Error("WASM source input escaped the repository root");
    const stats = await lstat(absolutePath);
    if (!stats.isFile() || stats.isSymbolicLink()) throw new Error(`WASM source input must be a regular file: ${path}`);
    inputs.push({ path, sha256: sha256(await readFile(absolutePath)) });
  }
  return inputs;
}

function collectWasmSourceTreeStatus(sourceInputs, repositoryRoot, workerDirectory) {
  const inputPaths = sourceInputs.map((input) => input.path);
  const verifierDirectory = resolve(workerDirectory, "../FUSOU-TLSN-VERIFIER");
  const sparseDirectory = resolve(workerDirectory, "../tlsn-alpha15-sparse");
  const statusPaths = [
    resolve(verifierDirectory, "Cargo.toml"),
    resolve(verifierDirectory, "Cargo.lock"),
    resolve(verifierDirectory, "src"),
    resolve(sparseDirectory, "Cargo.toml"),
    resolve(sparseDirectory, "crates"),
    resolve(workerDirectory, "scripts/build-wasm.mjs"),
    resolve(workerDirectory, "scripts/verify-wasm-provenance.mjs"),
    resolve(workerDirectory, "scripts/app-build-tool-environment.mjs"),
    resolve(workerDirectory, "scripts/wasm-provenance.mjs"),
  ].map((path) => relative(repositoryRoot, path).split(sep).join("/"));
  const tracked = spawnSync("git", ["ls-files", "--error-unmatch", "--", ...inputPaths], {
    cwd: repositoryRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const status = spawnSync("git", ["status", "--porcelain", "--untracked-files=all", "--", ...statusPaths], {
    cwd: repositoryRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (tracked.error || ![0, 1].includes(tracked.status) || status.error || status.status !== 0) {
    throw new Error("cannot determine whether WASM source inputs match the current Git tree");
  }
  return tracked.status === 0 && status.stdout.length === 0 ? "CLEAN" : "DIRTY";
}

export function collectWasmToolchain({
  workerDirectory = resolve(MODULE_DIRECTORY, ".."),
  environment = process.env,
  effectiveCompilerFlags,
} = {}) {
  const buildContext = wasmBuildContext({ workerDirectory, environment });
  const toolEnvironment = {
    ...publicToolEnvironment(environment),
    CARGO_HOME: buildContext.cargo_home,
    CARGO_TARGET_DIR: buildContext.cargo_target_directory,
    CARGO_ENCODED_RUSTFLAGS: buildContext.rustflags.join("\x1f"),
    CARGO_NET_OFFLINE: "true",
    RUSTUP_TOOLCHAIN: environment.RUSTUP_TOOLCHAIN ?? "1.95.0",
  };
  const wasmPack = resolveWasmPackCommand(workerDirectory, toolEnvironment);
  const compiler = findWasmCompiler(environment);
  if (!compiler) throw new Error("wasm-capable Clang compiler is unavailable");
  const compilerPath = resolveExecutablePath(compiler, toolEnvironment);
  const compilerFlags = effectiveCompilerFlags ?? wasmCompilerFlags(compilerPath, toolEnvironment);
  const rustTools = rustToolchainBinaries(toolEnvironment);
  const wasmPackVersion = commandOutput(wasmPack, ["--version"], "wasm-pack", toolEnvironment);
  const wasmBindgenCommandPath = findExecutableCommandPath("wasm-bindgen", toolEnvironment);
  const wasmOptCommandPath = findExecutableCommandPath("wasm-opt", toolEnvironment);
  const wasmBindgenPath = resolveExecutablePath(wasmBindgenCommandPath, toolEnvironment);
  const wasmOptPath = resolveExecutablePath(wasmOptCommandPath, toolEnvironment);
  const clangVersion = commandOutput(compilerPath, ["--version"], "Clang", toolEnvironment);
  const nodePath = resolveExecutablePath(process.execPath, toolEnvironment);
  return {
    target: "wasm32-unknown-unknown",
    profile: "release",
    cargo_net_offline: true,
    wasm_pack_arguments: WASM_BUILD_ARGUMENTS,
    rustup_toolchain: toolEnvironment.RUSTUP_TOOLCHAIN,
    build_context: {
      repository_root: buildContext.repository_root,
      cargo_home: buildContext.cargo_home,
      cargo_target_directory: buildContext.cargo_target_directory,
      rustflags: buildContext.rustflags,
    },
    tool_binaries: {
      node: executableIdentity(nodePath, commandOutput(nodePath, ["--version"], "Node.js", toolEnvironment)),
      cargo: { ...rustTools.cargo, command_path: rustTools.cargo_command_path },
      rustc: { ...rustTools.rustc, command_path: rustTools.rustc_command_path },
      rust_lld: rustTools.rust_lld,
      wasm_pack: executableIdentity(wasmPack, wasmPackVersion),
      wasm_bindgen: executableIdentity(wasmBindgenPath,
        commandOutput(wasmBindgenCommandPath, ["--version"], "wasm-bindgen", toolEnvironment),
        { commandPath: wasmBindgenCommandPath }),
      wasm_opt: executableIdentity(wasmOptPath,
        commandOutput(wasmOptCommandPath, ["--version"], "wasm-opt", toolEnvironment),
        { commandPath: wasmOptCommandPath }),
      clang: executableIdentity(compilerPath, clangVersion),
    },
    rustc: rustTools.rustc.version,
    wasm_pack: wasmPackVersion,
    wasm_bindgen: commandOutput(wasmBindgenPath, ["--version"], "wasm-bindgen", toolEnvironment),
    wasm_opt: commandOutput(wasmOptPath, ["--version"], "wasm-opt", toolEnvironment),
    clang_name: basename(compilerPath),
    clang: clangVersion.split("\n")[0],
    clang_flags: compilerFlags,
    cflags_sha256: sha256(Buffer.from(compilerFlags, "utf8")),
  };
}

export async function collectWasmArtifacts({ artifactDirectory } = {}) {
  if (typeof artifactDirectory !== "string" || artifactDirectory.length === 0) {
    throw new Error("WASM artifact directory is required");
  }
  const artifacts = [];
  for (const name of WASM_ARTIFACT_NAMES) {
    const path = resolve(artifactDirectory, name);
    const stats = await lstat(path);
    if (!stats.isFile() || stats.isSymbolicLink()) throw new Error(`WASM artifact is not a regular file: ${name}`);
    const bytes = await readFile(path);
    artifacts.push({ name, byte_length: bytes.length, sha256: sha256(bytes) });
  }
  return artifacts;
}

export function createWasmArtifactProvenance({ sourceCommitSha, sourceInputs, sourceTreeStatus, toolchain, artifacts } = {}) {
  if (typeof sourceCommitSha !== "string" || !/^[0-9a-f]{40}$/i.test(sourceCommitSha)) {
    throw new Error("WASM source commit SHA is invalid");
  }
  if (!["CLEAN", "DIRTY"].includes(sourceTreeStatus)) throw new Error("WASM source tree status is invalid");
  const buildInputs = { source_inputs: sourceInputs, toolchain };
  return {
    schema_version: WASM_PROVENANCE_SCHEMA_VERSION,
    scope: WASM_PROVENANCE_SCOPE,
    source_commit_sha: sourceCommitSha.toLowerCase(),
    source_tree_status: sourceTreeStatus,
    source_inputs: sourceInputs,
    toolchain,
    build_inputs_sha256: sha256(Buffer.from(canonicalJson(buildInputs), "utf8")),
    artifacts,
  };
}

export function assertWasmArtifactProvenance(provenance, {
  currentCommitSha,
  sourceInputs,
  sourceTreeStatus,
  toolchain,
  artifacts,
} = {}) {
  exactKeys(provenance, ["schema_version", "scope", "source_commit_sha", "source_tree_status", "source_inputs", "toolchain", "build_inputs_sha256", "artifacts"], "WASM provenance");
  if (provenance.schema_version !== WASM_PROVENANCE_SCHEMA_VERSION || provenance.scope !== WASM_PROVENANCE_SCOPE) {
    throw new Error("WASM provenance schema or scope is invalid");
  }
  if (typeof currentCommitSha !== "string" || provenance.source_commit_sha !== currentCommitSha.toLowerCase()) {
    throw new Error("WASM artifact source commit does not match current HEAD");
  }
  if (!["CLEAN", "DIRTY"].includes(provenance.source_tree_status)
    || provenance.source_tree_status !== sourceTreeStatus) {
    throw new Error("WASM source tree cleanliness does not match the current source inputs");
  }
  if (!Array.isArray(sourceInputs) || !Array.isArray(provenance.source_inputs)
    || canonicalJson(provenance.source_inputs) !== canonicalJson(sourceInputs)) {
    throw new Error("WASM source input fingerprint is stale or substituted");
  }
  if (canonicalJson(provenance.toolchain) !== canonicalJson(toolchain)) {
    throw new Error("WASM build toolchain fingerprint does not match the current toolchain");
  }
  const expectedBuildInputsSha256 = sha256(Buffer.from(canonicalJson({ source_inputs: sourceInputs, toolchain }), "utf8"));
  if (!HASH_PATTERN.test(provenance.build_inputs_sha256) || provenance.build_inputs_sha256 !== expectedBuildInputsSha256) {
    throw new Error("WASM build input fingerprint is invalid");
  }
  if (!Array.isArray(artifacts) || !Array.isArray(provenance.artifacts)
    || canonicalJson(provenance.artifacts) !== canonicalJson(artifacts)) {
    throw new Error("WASM artifact hash does not match the generated files");
  }
  if (artifacts.length !== WASM_ARTIFACT_NAMES.length || artifacts.some((artifact, index) => artifact.name !== WASM_ARTIFACT_NAMES[index])) {
    throw new Error("WASM artifact set is incomplete or unexpected");
  }
  return {
    status: "VERIFIED_LOCAL_CONSISTENCY",
    source_commit_sha: provenance.source_commit_sha,
    source_tree_status: provenance.source_tree_status,
    source_commit_binding: provenance.source_tree_status === "CLEAN" ? "VERIFIED" : "UNVERIFIED_DIRTY_TREE",
    build_inputs_sha256: provenance.build_inputs_sha256,
    artifacts: provenance.artifacts,
  };
}

export async function writeWasmArtifactProvenance({
  workerDirectory = resolve(MODULE_DIRECTORY, ".."),
  artifactDirectory,
  environment = process.env,
  effectiveCompilerFlags,
} = {}) {
  const repositoryRoot = resolve(workerDirectory, "../..");
  const headResult = spawnSync("git", ["rev-parse", "HEAD"], { cwd: repositoryRoot, encoding: "utf8" });
  if (headResult.error || headResult.status !== 0) throw new Error("cannot determine current WASM source commit");
  const sourceInputs = await collectWasmSourceInputs({ workerDirectory });
  const provenance = createWasmArtifactProvenance({
    sourceCommitSha: headResult.stdout.trim(),
    sourceInputs,
    sourceTreeStatus: collectWasmSourceTreeStatus(sourceInputs, repositoryRoot, workerDirectory),
    toolchain: collectWasmToolchain({ workerDirectory, environment, effectiveCompilerFlags }),
    artifacts: await collectWasmArtifacts({ artifactDirectory }),
  });
  await writeFile(resolve(artifactDirectory, "wasm-provenance.json"), `${JSON.stringify(provenance, null, 2)}\n`, { mode: 0o600 });
  return provenance;
}

export async function verifyLocalWasmArtifactProvenance({ workerDirectory = resolve(MODULE_DIRECTORY, "..") } = {}) {
  const artifactDirectory = resolve(workerDirectory, "src/wasm");
  try {
    const provenance = JSON.parse(await readFile(resolve(artifactDirectory, "wasm-provenance.json"), "utf8"));
    const repositoryRoot = resolve(workerDirectory, "../..");
    const headResult = spawnSync("git", ["rev-parse", "HEAD"], { cwd: repositoryRoot, encoding: "utf8" });
    if (headResult.error || headResult.status !== 0) throw new Error("cannot determine current HEAD");
    const sourceInputs = await collectWasmSourceInputs({ workerDirectory });
    return assertWasmArtifactProvenance(provenance, {
      currentCommitSha: headResult.stdout.trim(),
      sourceInputs,
      sourceTreeStatus: collectWasmSourceTreeStatus(sourceInputs, repositoryRoot, workerDirectory),
      toolchain: collectWasmToolchain({ workerDirectory }),
      artifacts: await collectWasmArtifacts({ artifactDirectory }),
    });
  } catch (error) {
    return {
      status: "BLOCKED",
      reason: error instanceof Error ? error.message : "WASM provenance could not be verified",
    };
  }
}