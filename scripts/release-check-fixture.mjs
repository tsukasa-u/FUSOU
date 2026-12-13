// API, process and storage doubles only; no key generation, native execution or live evidence.
import { createHash } from "node:crypto";
import { consumerFixture } from "./release-consumer-fixture.mjs";
import { WORKER_SOURCE_PATHS, WORKER_ROOT, inspectWorkerSource, encodeUnsignedWorkerPackage } from "./release-worker-source.mjs";
import { APP_COMPILED_REPORT_FLAGS, ENTRY_INPUT_CONTRACT, runtimeConfigBootstrapReport,
  runtimeConfigBootstrapSha256 } from "../packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/app-build-handoff.mjs";
import { publicAppConfigurationSha256 } from "../packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/app-public-configuration.mjs";
import { sha256 } from "./release-bytes.mjs";
import { nativeResourceFixtureBudget } from "./release-native-attestation-fixture.mjs";
export const offlineResourceFixtureBudget = (changes = {}) =>
  nativeResourceFixtureBudget({ max_reads: 256, timeout_ms: 5000, ...changes });
import { jsonBytes, checkContext, recordCheckExecution, recordCompiledInputsExecution, captureArchiveReadback,
  captureOfflineExecution, OFFLINE_BUNDLE_ARTIFACTS, LOCK_PATHS } from "./release-checks.mjs";
import { verifyProducerBuild } from "./release-build-proof.mjs";
import { createWasmArtifactProvenance, WASM_ARTIFACT_NAMES, WASM_BUILD_ARGUMENTS } from "../packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts/wasm-provenance.mjs";
import { acquireReleaseTransport, ReleaseBlocked } from "./release-transport.mjs";
import { createCrossRunExecutionIntake } from "./release-execution-intake.mjs";
import { EXECUTION_ORIGIN_FILE, executionSubject, executionDescriptor } from "./release-execution-origin.mjs";

export function workerSourceFixture() {
  const files = new Map(WORKER_SOURCE_PATHS.map((path) => [path, Buffer.from(`// synthetic source snapshot: ${path}\n`)]));
  files.set("package.json", jsonBytes({ packageManager: "pnpm@10.0.0" }));
  files.set(`${WORKER_ROOT}/package.json`, jsonBytes({ main: "src/index.ts", scripts: { "build:wasm": "node scripts/build-wasm.mjs",
    "verify:wasm-provenance": "node scripts/verify-wasm-provenance.mjs",
    "test:wasm-provenance": "node --test scripts/wasm-provenance.test.mjs", typecheck: "tsc --noEmit" },
    dependencies: { hono: "4.12.34", zod: "3.24.0" }, devDependencies: { wrangler: "4.78.0" } }));
  files.set(`${WORKER_ROOT}/wrangler.toml`, Buffer.from('main = "src/index.ts"\ncompatibility_date = "2026-09-07"\n'));
  return files;
}
export function wasmFixture(sourceSha) {
  const artifacts = new Map(WASM_ARTIFACT_NAMES.map((name) => [name, name.endsWith(".wasm") ?
    Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]) : Buffer.from(`// synthetic generated ${name}\n`)]));
  const binaryIdentity = (name, { commandPath = false } = {}) => {
    const identity = { path: `/synthetic/toolchain/${name}`, sha256: sha256(Buffer.from(name)), version: `synthetic ${name}` };
    if (commandPath) {
      identity.command_path = `/synthetic/toolchain/${name}-command`;
      identity.command_sha256 = identity.sha256;
    }
    return identity;
  };
  const toolchain = { target: "wasm32-unknown-unknown", profile: "release", cargo_net_offline: true,
    wasm_pack_arguments: WASM_BUILD_ARGUMENTS,
    rustup_toolchain: "1.98.1",
    build_context: { repository_root: "/synthetic/source", cargo_home: "/synthetic/cargo-home",
      cargo_target_directory: "/synthetic/target", rustflags: ["--remap-path-prefix=/synthetic/cargo-home=/fusou/cargo-home"] },
    tool_binaries: { node: binaryIdentity("node"),
      cargo: binaryIdentity("cargo", { commandPath: true }),
      rustc: binaryIdentity("rustc", { commandPath: true }),
      rust_lld: binaryIdentity("rust-lld"), wasm_pack: binaryIdentity("wasm-pack"),
      wasm_bindgen: binaryIdentity("wasm-bindgen", { commandPath: true }),
      wasm_opt: binaryIdentity("wasm-opt", { commandPath: true }), clang: binaryIdentity("clang") },
    rustc: "synthetic rustc", wasm_pack: "synthetic wasm-pack", wasm_bindgen: "synthetic wasm-bindgen",
    wasm_opt: "synthetic wasm-opt", clang_name: "synthetic clang", clang: "synthetic compiler version",
    clang_flags: "--target=wasm32-unknown-unknown",
    cflags_sha256: sha256(Buffer.from("synthetic flags")) };
  const provenance = createWasmArtifactProvenance({ sourceCommitSha: sourceSha, sourceTreeStatus: "CLEAN",
    sourceInputs: [{ path: "packages/FUSOU-TLSN-VERIFIER/Cargo.toml", sha256: sha256(Buffer.from("synthetic verifier manifest")) }],
    toolchain, artifacts: [...artifacts].map(([name, raw]) => ({ name, sha256: sha256(raw), byte_length: raw.length })) });
  const raw = jsonBytes(provenance);
  return { artifacts, toolchain, provenance, raw, modules: new Map([["index.js", Buffer.from("// synthetic compiler output\n")],
    ["verifier.wasm", artifacts.get("fusou_tlsn_verifier_bg.wasm")], ["wasm-provenance.json", raw]]) };
}
export const fixtureToolchain = { node: "22.16.0", pnpm: "10.0.0", rust: "1.95.0", wrangler: "4.78.0" };
export async function checkFixture() {
  const f = consumerFixture(), sourceSha = f.eligibility.commit_sha, sourceFiles = workerSourceFixture();
  sourceFiles.set("packages/configs/tlsn-origin-inventory.json.txt", Buffer.from(f.publicInput.verification.independentInputs.origin_inventory_raw, "base64url"));
  sourceFiles.set("packages/configs/tlsn-target-approval.json.txt", Buffer.from(f.publicInput.verification.independentInputs.target_approval_raw, "base64url"));
  sourceFiles.set(LOCK_PATHS[1], Buffer.from("synthetic committed Cargo lock"));
  const context = checkContext(f.run, sourceSha), source = inspectWorkerSource(sourceFiles, sourceSha);
  const rootSpki = Buffer.from("302a300506032b6570032100d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a", "hex").toString("base64url");
  f.payload.compile_inputs = { ...Object.fromEntries(ENTRY_INPUT_CONTRACT.compile_inputs.map((key) => [key, `synthetic-${key}`])),
    ...f.payload.compile_inputs, FUSOU_TLSN_EXPECTED_GIT_COMMIT_SHA: sourceSha, FUSOU_TLSN_NOTARY_VERIFYING_KEY: "synthetic public reference" };
  const security = { notary_key_id: "notary", notary_registry: { notary: f.payload.compile_inputs.FUSOU_TLSN_NOTARY_VERIFYING_KEY } };
  const securityRaw = jsonBytes(security);
  f.publicInput.verification.independentInputs.security_registry_set_raw = securityRaw.toString("base64url");
  f.payload.production_authority_pins.security_registry_set_sha256 = sha256(securityRaw);
  f.publicInput.verification.trustedSigner.public_key_spki = rootSpki;
  const reference = { compile_inputs: f.payload.compile_inputs,
    cloudflare: { version_id: f.payload.source.active_version_id, script_name: f.payload.source.script_name } };
  f.publicInput.verification.independentInputs.worker_reference_raw = jsonBytes(reference).toString("base64url");
  const publicBuildInputs = { schema_version: 1, app_source_sha: sourceSha, worker_reference: reference,
    public_app_inputs: { PUBLIC_SUPABASE_URL: "https://auth.example.test", PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_synthetic", DISCORD_CLIENT_ID: null },
    runtime_config_bootstrap: { FUSOU_TLSN_RUNTIME_CONFIG_MANIFEST_URL: "https://config.example.test/tlsn/runtime-config/v2/manifest.json",
      FUSOU_TLSN_RUNTIME_CONFIG_SIGNER_KEY_ID: "runtime", FUSOU_TLSN_RUNTIME_CONFIG_SIGNER_PUBLIC_KEY_SPKI: rootSpki },
    rust_toolchain: "1.98.1", platform: "linux-x86_64" };
  const bootstrap = runtimeConfigBootstrapReport(publicBuildInputs.runtime_config_bootstrap);
  const observations = new Map(), rawEvidence = new Map(), wrappers = new Map();
  const updateArtifact = (claim, bytes, details) => {
    const wrapper = JSON.parse(f.files.get(claim.build_record_file));
    wrapper.artifact_sha256 = sha256(bytes); wrapper.byte_length = bytes.length; wrapper.details = details;
    const wrapperRaw = jsonBytes(wrapper), p = JSON.parse(f.files.get(claim.provenance_file));
    p.artifact_sha256 = sha256(bytes); p.input_record_sha256 = sha256(wrapperRaw);
    const provenance = jsonBytes(p);
    Object.assign(claim, { sha256: sha256(bytes), byte_length: bytes.length,
      build_record_sha256: sha256(wrapperRaw), provenance_sha256: sha256(provenance) });
    f.files.set(claim.file, bytes); f.files.set(claim.build_record_file, wrapperRaw); f.files.set(claim.provenance_file, provenance);
    wrappers.set(claim.name, wrapperRaw);
  };
  const app = f.report.build.artifacts[0], detail = JSON.parse(f.files.get(app.build_record_file)).details;
  Object.assign(detail, { rust_toolchain: publicBuildInputs.rust_toolchain, cargo_lock_sha256: sha256(sourceFiles.get(LOCK_PATHS[1])),
    runtime_config_bootstrap: bootstrap, runtime_config_bootstrap_sha256: runtimeConfigBootstrapSha256(bootstrap),
    compiled_report: { schema_version: 1, scope: "fusou-tlsn-app-compiled-bootstrap-report-v1", app_source_sha: sourceSha,
      build_profile: "release", tlsn_production_feature: true, custom_protocol_feature: true,
      runtime_config_bootstrap: bootstrap, authority_status: "UNVERIFIED" },
    compiled_public_configuration: { schema_version: 1, scope: "fusou-app-compiled-public-configuration-report",
      public_app_configuration_sha256: publicAppConfigurationSha256(publicBuildInputs.public_app_inputs),
      discord_client_id_present: false, authority_status: "UNVERIFIED" } });
  updateArtifact(app, f.files.get(app.file), detail);
  const reports = {};
  for (const [role, data] of [["worker", detail.compiled_report], ["public", detail.compiled_public_configuration]]) {
    const raw = jsonBytes(data); rawEvidence.set(sha256(raw), raw);
    reports[role] = { argv: [APP_COMPILED_REPORT_FLAGS[role]], exit_code: 0, stdout_sha256: sha256(raw), executable_sha256: app.sha256 };
  }
  observations.set(app.name, jsonBytes({ schema_version: 1, scope: "fusou-app-compiled-execution-observations-v1", ...context,
    executable_sha256: app.sha256, reports, app_build_record_sha256: sha256(wrappers.get(app.name)),
    public_build_inputs_sha256: sha256(jsonBytes(publicBuildInputs)) }));
  const worker = f.report.build.artifacts[1];
  const wasm = wasmFixture(sourceSha);
  for (const raw of wasm.artifacts.values()) rawEvidence.set(sha256(raw), raw);
  updateArtifact(worker, encodeUnsignedWorkerPackage(wasm.modules),
  { scope: "fusou-unsigned-worker-build-v1", source_inputs: source.source_inputs, source_inputs_sha256: source.source_inputs_sha256,
    commands: source.commands, toolchain: fixtureToolchain, version_reference: f.payload.source, import_closure: source.import_closure,
    wasm_provenance_sha256: sha256(wasm.raw), wasm_toolchain: wasm.toolchain, wasm_source_inputs: wasm.provenance.source_inputs });
  const add = (execution) => { for (const [name, raw] of execution.files) f.files.set(name, raw); };
  add(recordCheckExecution("locked_dependencies", context, new Map(LOCK_PATHS.map((path) => [path, sourceFiles.get(path)])), {
    pnpm_version: "10.0.0", commands: [
      { argv: ["pnpm", "install", "--frozen-lockfile", "--ignore-scripts"], exit_code: 0 },
      { argv: ["pnpm", "exec", "tauri", "build", "--ci", "--no-bundle", "--features", "tlsn-production,custom-protocol", "--", "--locked"], exit_code: 0 },
    ],
  }));
  const compiled = recordCompiledInputsExecution({ context, publicBuildInputs, artifacts: f.report.build.artifacts,
    artifactBytes: new Map(f.report.build.artifacts.map((a) => [a.name, f.files.get(a.file)])),
    buildRecords: wrappers, observations, rawEvidence }); add(compiled);
  const presentation = Buffer.from("synthetic Presentation, not TLSN"), result = jsonBytes({ synthetic: true });
  const archive = { session_id: "synthetic-session", capture_id: "synthetic-capture", source_sha: sourceSha,
    not_before_ms: 800, max_age_ms: 500, objects: {} };
  for (const [role, raw] of [["presentation", presentation], ["result", result]]) archive.objects[role] = {
    role, backend_id: "mock-archive", object_key: `tlsn-verification/attempt-1/${role}.${role === "presentation" ? "bin" : "json"}`,
    version_id: `${role}-version-1`, session_id: archive.session_id, capture_id: archive.capture_id,
    job_id: "job-1", verification_attempt_id: "attempt-1", sha256: sha256(raw),
    binding_id: sha256(Buffer.from("synthetic binding")), source_sha: sourceSha,
  };
  const saved = new Map([["presentation", presentation], ["result", result]]);
  const archiveExecution = await captureArchiveReadback({ context, expected: archive, sourceBytes: saved, now: () => 900,
    backend: { get: async (identity) => ({ ...identity, bytes: saved.get(identity.role) }) } }); add(archiveExecution);
  f.dependencies.authenticateArchiveReadback = async () => archiveExecution.executionProof;
  const nativeInputs = new Map(), artifacts = {};
  for (const role of OFFLINE_BUNDLE_ARTIFACTS) {
    const raw = role === "presentation" ? presentation : role === "result" ? result :
      role === "session" ? jsonBytes({ session_id: archive.session_id, binding: "synthetic binding" }) :
      role === "notary_registry" ? jsonBytes(security.notary_registry) :
      ["session_authority_registry", "binding_authority_registry"].includes(role) ? Buffer.from(`synthetic CLI ${role}`) : Buffer.from(`synthetic ${role}`);
    nativeInputs.set(`bundle_artifact_${role}`, raw);
    artifacts[role] = { path: `${role}.artifact`, artifact_sha256: sha256(raw), byte_length: raw.length };
  }
  nativeInputs.set("bundle", jsonBytes({ capture_id: archive.capture_id, security_identity: { git_commit_sha: sourceSha }, artifacts }));
  for (const role of ["trusted_notary_registry", "session_authority_registry", "binding_authority_registry",
    "origin_inventory", "target_approval", "trust_anchor_der"]) nativeInputs.set(role, Buffer.from(`synthetic CLI ${role}`));
  nativeInputs.set("trusted_notary_registry", jsonBytes(security.notary_registry));
  nativeInputs.set("origin_inventory", Buffer.from(f.publicInput.verification.independentInputs.origin_inventory_raw, "base64url"));
  nativeInputs.set("target_approval", Buffer.from(f.publicInput.verification.independentInputs.target_approval_raw, "base64url"));
  const executable = Buffer.from("independently pinned synthetic executable");
  nativeInputs.set("verifier_executable", executable);
  const offline = { executable_sha256: sha256(Buffer.from("independently pinned synthetic executable")),
    executable_version: "synthetic-verifier-v1",
    input_sha256: Object.fromEntries([...nativeInputs].map(([name, raw]) => [name, sha256(raw)])),
    options: Object.fromEntries(["evidence-root-key-id", "evidence-root-public-key-spki", "session-authority-key-id",
      "session-authority-public-key-spki", "binding-authority-key-id", "binding-authority-public-key-spki", "canonical-user-id",
      "device-id", "device-public-key", "server-identity", "profile-sha256", "verifier-key-id"].map((key) => [key, `synthetic-${key}`])),
    expected_derived: { server_identity: "game.example.test", notary_key_id: security.notary_key_id, result_signer_key_id: f.payload.compile_inputs.FUSOU_TLSN_RESULT_SIGNER_KEY_ID,
      result_key_registry_sha256: f.payload.result_registry_pins.result_registry_sha256 } };
  offline.options["server-identity"] = "game.example.test";
  offline.options["session-authority-key-id"] = f.payload.compile_inputs.FUSOU_TLSN_SESSION_AUTHORITY_KEY_ID;
  offline.options["session-authority-public-key-spki"] = f.payload.compile_inputs.FUSOU_TLSN_SESSION_AUTHORITY_PUBLIC_KEY;
  const nativeReport = { status: "VERIFIED", verification: "FUSOU_TLSN_EVIDENCE_BUNDLE",
    trust: Object.fromEntries(["evidence_root", "result_registry", "result_signature", "result_evidence_binding",
      "tlsn_presentation", "notary", "artifact_manifest"].map((key) => [key, "VERIFIED"])), derived: offline.expected_derived };
  const executor = async ({ argv }) => ({ argv, stdout: jsonBytes(nativeReport), stderr: Buffer.alloc(0), exit_code: 0, executable_sha256: offline.executable_sha256,
    executable_before: executable, executable_after: executable, executable_version: offline.executable_version });
  const offlineResourceBudget = offlineResourceFixtureBudget();
  const offlineExecution = await captureOfflineExecution({ context, inputs: nativeInputs, policy: offline, resourceBudget: offlineResourceBudget },
    { mockExecutor: executor }); add(offlineExecution);
  f.dependencies.offlineResourceBudget = offlineResourceBudget;
  f.dependencies.authenticateOfflineExecution = async () => offlineExecution.executionProof;
  const checkPolicy = { schema_version: 1, scope: "fusou-release-check-inputs-v1", repository: context.repository, source_sha: sourceSha,
    worker_toolchain: fixtureToolchain, worker_wasm_toolchain: wasm.toolchain,
    worker_wasm_source_inputs: wasm.provenance.source_inputs, archive, offline };
  f.files.set("release-report.json", jsonBytes(f.report)); f.sync();
  const originalContent = f.github.rest.repos.getContent;
  f.github.rest.repos.getContent = async (p) => {
    if (!WORKER_SOURCE_PATHS.includes(p.path) && p.path !== LOCK_PATHS[1]) return originalContent(p);
    if (!sourceFiles.has(p.path)) throw Object.assign(new Error("source not found"), { status: 404 });
    if (p.ref !== sourceSha) {
      if (p.ref === f.run.head_sha || p.ref === f.options.trustedSha) return originalContent(p);
      throw new Error("wrong exact source ref");
    }
    const raw = sourceFiles.get(p.path);
    return { data: { type: "file", encoding: "base64", content: raw.toString("base64"),
      sha: createHash("sha1").update(`blob ${raw.length}\0`).update(raw).digest("hex") } };
  };
  Object.assign(f.options, { nowMs: 1000, publicInputsBytes: jsonBytes(f.publicInput), publicInputsSha256: sha256(jsonBytes(f.publicInput)),
    publicBuildInputsBytes: jsonBytes(publicBuildInputs), publicBuildInputsSha256: sha256(jsonBytes(publicBuildInputs)),
    checkPolicyBytes: jsonBytes(checkPolicy), checkPolicySha256: sha256(jsonBytes(checkPolicy)) });
  f.report.build.public_inputs_sha256 = f.options.publicBuildInputsSha256;
  f.files.set("release-report.json", jsonBytes(f.report));
  // A mock authenticated GitHub issuer, not a producer execution or signature.
  f.files.set(EXECUTION_ORIGIN_FILE, jsonBytes({ schema_version: 1, scope: "fusou-release-execution-origin-v1",
    issuer: { kind: "github-actions-artifact", repository: context.repository, workflow_path: f.run.path,
      run_id: f.run.id, run_attempt: f.run.run_attempt, workflow_sha: f.run.head_sha },
    subject: executionSubject(f.report), unattested_checks: [],
    checks: Object.fromEntries(["locked_dependencies", "compiled_inputs", "archive_readback", "offline_verification"].map((check) => {
      const raw = f.files.get(`check-${check}.json`), record = JSON.parse(raw);
      return [check, executionDescriptor(raw, f.files.get(`evidence-${record.evidence_sha256}.bin`))];
    })) }));
  f.sync();
  const downloaded = await acquireReleaseTransport({ github: f.github, run: f.run, downloadArchive: f.options.downloadArchive, ...f.dependencies.transport });
  const intake = createCrossRunExecutionIntake({ github: f.github, run: f.run, trustedSha: f.options.trustedSha,
    downloaded, eligibility: f.eligibility, publicBuildInputsSha256: f.options.publicBuildInputsSha256 });
  const build = verifyProducerBuild({ run: f.run, eligibility: f.eligibility, files: f.files,
    origin: { ...f.metadata(), run_id: f.run.id, workflow_sha: f.run.head_sha } });
  const records = Object.fromEntries(["locked_dependencies", "compiled_inputs", "archive_readback", "offline_verification"].map(
    (check) => [check, JSON.parse(f.files.get(`check-${check}.json`))]));
  const evidenceBytes = new Map(build.evidenceBytes);
  for (const [name, raw] of f.files) if (name.startsWith("evidence-")) evidenceBytes.set(sha256(raw), raw);
  const archiveInputs = new Map(["presentation", "result"].flatMap((role) =>
    [[`saved_${role}`, saved.get(role)], [`readback_${role}`, saved.get(role)]]));
  return { ...f, context, sourceFiles, build, records, evidenceBytes, publicBuildInputs, checkPolicy,
    archiveExecution, archiveInputs, offlineExecution, compiled, nativeInputs, nativeReport, executor, saved, offlineResourceBudget,
    args: { records, evidenceBytes, build, eligibility: f.eligibility, payload: f.payload, run: f.run,
      inputs: { verification: { ...f.publicInput.verification, independentInputs: Object.fromEntries(
        Object.entries(f.publicInput.verification.independentInputs).map(([key, value]) => [key, typeof value === "string" ? Buffer.from(value, "base64url") : value])) } } },
    config: { github: f.github, offlineResourceBudget, publicBuildInputsBytes: f.options.publicBuildInputsBytes, publicBuildInputsSha256: f.options.publicBuildInputsSha256,
      checkPolicyBytes: f.options.checkPolicyBytes, checkPolicySha256: f.options.checkPolicySha256,
      authenticateOfflineExecution: f.dependencies.authenticateOfflineExecution,
      authenticateArchiveReadback: f.dependencies.authenticateArchiveReadback,
      authenticateCheckExecution: (execution) => {
        if (["archive_readback", "offline_verification"].includes(execution.check)) {
          throw new ReleaseBlocked(execution.check === "archive_readback" ?
            "AUTHENTICATED_ARCHIVE_READBACK_INTAKE_NOT_CONFIGURED" : "AUTHENTICATED_OFFLINE_EXECUTION_INTAKE_NOT_CONFIGURED", "BLOCKED_IMPLEMENTATION");
        }
        return intake.authenticate(execution);
      }, nowMs: 1000 } };
}
