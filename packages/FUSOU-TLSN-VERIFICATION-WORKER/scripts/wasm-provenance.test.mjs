import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  assertWasmArtifactProvenance,
  createWasmArtifactProvenance,
  resolveWasmPackCommand,
  WASM_ARTIFACT_NAMES,
  wasmBuildContext,
} from "./wasm-provenance.mjs";

test("WASM build context resolves Cargo paths and records the stable Cargo-home remap", () => {
  const workerDirectory = "/workspace/packages/FUSOU-TLSN-VERIFICATION-WORKER";
  const context = wasmBuildContext({ workerDirectory, environment: { HOME: "/home/builder" } });
  assert.equal(context.repository_root, "/workspace");
  assert.equal(context.cargo_home, "/home/builder/.cargo");
  assert.equal(context.cargo_target_directory, "/workspace/packages/FUSOU-TLSN-VERIFIER/target");
  assert.deepEqual(context.rustflags, ["--remap-path-prefix=/home/builder/.cargo=/fusou/cargo-home"]);

  const explicit = wasmBuildContext({
    workerDirectory,
    environment: { HOME: "/home/builder", CARGO_HOME: "../cargo-cache", CARGO_TARGET_DIR: "../cargo-target" },
  });
  assert.equal(explicit.cargo_home, "/workspace/packages/cargo-cache");
  assert.equal(explicit.cargo_target_directory, "/workspace/packages/cargo-target");
});

test("WASM provenance treats build paths as fingerprinted inputs", () => {
  const sourceInputs = [{ path: "src/lib.rs", sha256: "a".repeat(43) }];
  const artifacts = WASM_ARTIFACT_NAMES.map((name) => ({ name, byte_length: 1, sha256: "b".repeat(43) }));
  const toolchain = { build_context: { repository_root: "/workspace-a" }, rustc: "rustc 1.98.1" };
  const provenance = createWasmArtifactProvenance({
    sourceCommitSha: "c".repeat(40),
    sourceInputs,
    sourceTreeStatus: "CLEAN",
    toolchain,
    artifacts,
  });
  assert.throws(() => assertWasmArtifactProvenance(provenance, {
    currentCommitSha: "c".repeat(40),
    sourceInputs,
    sourceTreeStatus: "CLEAN",
    toolchain: { ...toolchain, build_context: { repository_root: "/workspace-b" } },
    artifacts,
  }), /toolchain fingerprint/);
});

test("wasm-pack provenance resolves the selected local executable through its symlink", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "fusou-wasm-provenance-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workerDirectory = join(root, "packages", "FUSOU-TLSN-VERIFICATION-WORKER");
  const targetDirectory = join(root, "tool");
  const localDirectory = join(root, "node_modules", ".bin");
  await Promise.all([mkdir(workerDirectory, { recursive: true }), mkdir(targetDirectory, { recursive: true }),
    mkdir(localDirectory, { recursive: true })]);
  const executable = join(targetDirectory, "wasm-pack");
  await writeFile(executable, "#!/bin/sh\nexit 0\n");
  await chmod(executable, 0o755);
  await symlink(executable, join(localDirectory, "wasm-pack"));

  assert.equal(resolveWasmPackCommand(workerDirectory, { PATH: "" }), await realpath(executable));
});
