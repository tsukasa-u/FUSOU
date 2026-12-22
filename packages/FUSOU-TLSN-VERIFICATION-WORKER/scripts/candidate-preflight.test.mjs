#!/usr/bin/env node

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { encodeReleaseTransport } from "../../../scripts/release-transport.mjs";
import {
  A109_CROSS_REVISION_POLICY,
  CANDIDATE_REQUIRED_JOBS,
  CANDIDATE_WORKFLOW_PATH,
} from "./candidate-validation-policy.mjs";
import { inspectCandidatePreflight, verifyWorkerWasmArtifactTransport } from "./candidate-preflight.mjs";
import { WASM_ARTIFACT_NAMES } from "./wasm-provenance.mjs";

const productRoot = process.cwd();
const productSha = A109_CROSS_REVISION_POLICY.product_sha;
const hexSha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const base64UrlSha256 = (bytes) => createHash("sha256").update(bytes).digest("base64url");
const canonicalJson = (value) => {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
};

async function workerWasmTransport({ corruptWasm = false } = {}) {
  const fixtureDirectory = new URL("../fixtures/cross-revision/a109-worker-artifacts/", import.meta.url);
  const files = new Map(await Promise.all(WASM_ARTIFACT_NAMES.map(async (name) => {
    const bytes = await readFile(new URL(name, fixtureDirectory));
    if (corruptWasm && name === A109_CROSS_REVISION_POLICY.worker_wasm_name) bytes[0] ^= 0xff;
    return [`worker-${name}`, bytes];
  })));
  const provenanceRaw = await readFile(new URL("../fixtures/cross-revision/a109-wasm-provenance.json", import.meta.url));
  files.set("worker-wasm-provenance.json", provenanceRaw);
  const artifactFiles = WASM_ARTIFACT_NAMES.map((name) => {
    const bytes = files.get(`worker-${name}`);
    return { name, byte_length: bytes.byteLength, sha256: base64UrlSha256(bytes) };
  });
  files.set("release-report.json", Buffer.from(`${canonicalJson({
    schema_version: 1,
    scope: "fusou-worker-wasm-candidate-v1",
    source_sha: productSha,
    provenance_sha256_hex: hexSha256(provenanceRaw),
    artifact_files: artifactFiles,
  })}\n`));
  return { files, raw: encodeReleaseTransport(files), provenance: JSON.parse(provenanceRaw) };
}

function fakeCommandRunner({
  proxyFetchExitCode = 0,
  nodeExitCode = 0,
  nodeStdout = "# tests 2\n# fail 0",
} = {}) {
  const calls = [];
  const run = (command, args, options = {}) => {
    calls.push({ command, args, cwd: options.cwd });
    if (command === "git" && args[0] === "ls-files") {
      return { exit_code: 0, spawn_error: null, signal: null, diagnostic: "", stdout: args.at(-1) };
    }
    if (command === "git" && args[0] === "check-ignore") {
      return { exit_code: 1, spawn_error: null, signal: null, diagnostic: "", stdout: "" };
    }
    if (command === "cargo" && args[1] === "metadata") {
      return {
        exit_code: 0,
        spawn_error: null,
        signal: null,
        diagnostic: "",
        stdout: JSON.stringify({ packages: [{ name: args.at(-1).includes("PROXY") ? "proxy" : "verifier",
          targets: [{ name: "target" }] }] }),
      };
    }
    if (command === "cargo" && args[1] === "fetch") {
      const failed = args.at(-1).includes("PROXY") && proxyFetchExitCode !== 0;
      return {
        exit_code: failed ? proxyFetchExitCode : 0,
        spawn_error: null,
        signal: null,
        diagnostic: failed ? "synthetic Proxy fetch failure" : "",
        stdout: "",
      };
    }
    if (command === process.execPath) {
      return {
        exit_code: nodeExitCode,
        spawn_error: null,
        signal: null,
        diagnostic: nodeExitCode === 0 ? "" : nodeStdout,
        stdout: nodeStdout,
      };
    }
    throw new Error(`unexpected command in candidate preflight test: ${command} ${args.join(" ")}`);
  };
  return { run, calls };
}

function testDependencies({
  proxyFetchExitCode = 0,
  nodeExitCode = 0,
  nodeStdout,
  validationSnapshot = { head: productSha, clean: true, changed_paths: [] },
  provenance,
} = {}) {
  const { run, calls } = fakeCommandRunner({ proxyFetchExitCode, nodeExitCode, nodeStdout });
  return {
    calls,
    dependencies: {
      runCommand: run,
      checkoutSnapshot: () => ({ head: productSha, clean: true, changed_paths: [] }),
      validationCheckoutSnapshot: () => validationSnapshot,
      inspectWorkerSource: () => ({ status: "SOURCE_INPUTS_PRESENT", import_closure: ["src/index.ts"] }),
      collectWasmSourceInputs: async () => provenance.source_inputs,
    },
  };
}

test("candidate preflight reports independent source failures and continues remaining checks", async () => {
  const transport = await workerWasmTransport();
  const { dependencies, calls } = testDependencies({ proxyFetchExitCode: 101, provenance: transport.provenance });
  const result = await inspectCandidatePreflight({
    productRoot,
    productSha,
    token: "",
    dependencies,
  });
  assert.equal(result.checks["proxy-cargo-fetch-locked"].status, "FAIL");
  assert.equal(result.checks["verifier-cargo-fetch-locked"].status, "PASS");
  assert.equal(result.checks["node-source-regressions"].status, "PASS");
  assert.equal(result.checks["hosted-ci"].status, "FAIL");
  assert.equal(result.worker_predeploy.status, "BLOCKED");
  assert.ok(calls.some(({ command }) => command === process.execPath));
  assert.ok(result.worker_predeploy.blockers.includes("proxy-cargo-fetch-locked"));
});

test("candidate preflight identifies Node regression names and continues later checks", async () => {
  const transport = await workerWasmTransport();
  const nodeStdout = [
    "TAP version 13",
    "not ok 1 - missing Worker import closure",
    "not ok 2 - R2 readback fixture mismatch",
    "# tests 2",
    "# pass 0",
    "# fail 2",
  ].join("\n");
  const { dependencies, calls } = testDependencies({
    nodeExitCode: 1,
    nodeStdout,
    provenance: transport.provenance,
  });
  const result = await inspectCandidatePreflight({
    productRoot,
    productSha,
    token: "",
    dependencies,
  });
  assert.deepEqual(result.checks["node-source-regressions"].failed_tests, [
    "missing Worker import closure",
    "R2 readback fixture mismatch",
  ]);
  assert.match(result.checks["node-source-regressions"].diagnostic, /missing Worker import closure/u);
  assert.equal(result.checks["hosted-ci"].status, "FAIL");
  assert.ok(calls.some(({ command }) => command === process.execPath));
  assert.equal(result.worker_predeploy.status, "BLOCKED");
});

test("candidate preflight blocks a dirty validation checkout", async () => {
  const transport = await workerWasmTransport();
  const { dependencies } = testDependencies({
    validationSnapshot: {
      head: productSha,
      clean: false,
      changed_paths: ["scripts/candidate-preflight.mjs"],
    },
    provenance: transport.provenance,
  });
  const result = await inspectCandidatePreflight({
    productRoot,
    productSha,
    token: "",
    dependencies,
  });
  assert.equal(result.validation_source_clean, false);
  assert.equal(result.checks["validation-checkout"].status, "FAIL");
  assert.ok(result.worker_predeploy.blockers.includes("validation-checkout"));
});

test("same-source candidate preflight verifies hosted job, artifact API digest, bytes, and provenance", async () => {
  const transport = await workerWasmTransport();
  const { dependencies } = testDependencies({ provenance: transport.provenance });
  const archive = Buffer.from("mock exact GitHub archive bytes");
  const runId = 77;
  const runAttempt = 2;
  const workflowId = 91;
  const repositoryId = 22;
  const run = {
    id: runId,
    run_number: 14,
    run_attempt: runAttempt,
    workflow_id: workflowId,
    head_sha: productSha,
    head_branch: "release-candidate",
    event: "push",
    status: "completed",
    conclusion: "success",
    repository: { id: repositoryId, full_name: "tsukasa-u/FUSOU" },
    head_repository: { id: repositoryId, full_name: "tsukasa-u/FUSOU" },
  };
  const artifactName = `fusou-worker-wasm-${runId}-${runAttempt}`;
  const artifact = {
    id: 501,
    name: artifactName,
    expired: false,
    size_in_bytes: archive.byteLength,
    digest: `sha256:${hexSha256(archive)}`,
    workflow_run: {
      id: runId,
      head_sha: productSha,
      head_branch: run.head_branch,
      repository_id: repositoryId,
      head_repository_id: repositoryId,
    },
  };
  const jobs = CANDIDATE_REQUIRED_JOBS.map((name) => ({
    name,
    status: "completed",
    conclusion: "success",
    steps: name === "node-contract-tests" ? [
      { name: "Verify Worker WASM provenance", status: "completed", conclusion: "success" },
      { name: "Upload verified Worker WASM candidate", status: "completed", conclusion: "success" },
    ] : [],
  }));
  const fetchImpl = async (url) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith("/actions/workflows")) {
      return Response.json({
        total_count: 1,
        workflows: [{ id: workflowId, path: CANDIDATE_WORKFLOW_PATH, state: "active" }],
      });
    }
    if (path.endsWith(`/actions/workflows/${workflowId}/runs`)) {
      return Response.json({ total_count: 1, workflow_runs: [run] });
    }
    if (path.endsWith(`/actions/runs/${runId}`)) return Response.json(run);
    if (path.endsWith(`/actions/runs/${runId}/attempts/${runAttempt}/jobs`)) {
      return Response.json({ total_count: jobs.length, jobs });
    }
    if (path.endsWith(`/actions/runs/${runId}/artifacts`)) {
      return Response.json({ total_count: 1, artifacts: [artifact] });
    }
    if (path.endsWith(`/actions/artifacts/${artifact.id}`)) return Response.json(artifact);
    throw new Error(`unexpected GitHub preflight endpoint ${path}`);
  };
  const result = await inspectCandidatePreflight({
    productRoot,
    productSha,
    token: "test-read-token",
    fetchImpl,
    dependencies: {
      ...dependencies,
      downloadGithubArtifact: async ({ artifactId }) => {
        assert.equal(artifactId, artifact.id);
        return archive;
      },
      readTransportZip: async (bytes) => {
        assert.deepEqual(bytes, archive);
        return new Map([["release-transport.json", transport.raw]]);
      },
    },
  });
  assert.equal(result.checks["hosted-ci"].status, "PASS");
  assert.equal(result.checks["worker-wasm-artifact"].status, "PASS");
  assert.equal(result.checks["worker-wasm-artifact"].wasm.byte_length,
    A109_CROSS_REVISION_POLICY.worker_wasm_bytes);
  assert.equal(result.worker_predeploy.status, "WORKER_PREDEPLOY_READY");
  assert.equal(result.full_release.status, "BLOCKED");
  assert.equal(result.artifacts.app.status, "SEPARATE_CI_ARTIFACT_NOT_INDEPENDENTLY_CHECKED");

  // The candidate workflow produces the WASM in the Node job. Steps with the
  // same names in another job must not satisfy the producer gate.
  const nodeJob = jobs.find((job) => job.name === "node-contract-tests");
  const rustJob = jobs.find((job) => job.name === "rust-tlsn-preflight");
  rustJob.steps = nodeJob.steps;
  nodeJob.steps = [];
  const wrongProducer = await inspectCandidatePreflight({
    productRoot, productSha, token: "test-read-token", fetchImpl, dependencies,
  });
  assert.equal(wrongProducer.checks["hosted-ci"].status, "FAIL");
  assert.match(wrongProducer.checks["hosted-ci"].diagnostic, /Verify Worker WASM provenance/u);
  assert.equal(wrongProducer.worker_predeploy.status, "BLOCKED");
});

test("same-source candidate preflight rejects altered Worker artifact bytes", async () => {
  const transport = await workerWasmTransport({ corruptWasm: true });
  const { dependencies } = testDependencies({ provenance: transport.provenance });
  const directory = await mkdtemp(join(tmpdir(), "fusou-candidate-preflight-"));
  try {
    const transportPath = join(directory, "release-transport.json");
    await writeFile(transportPath, transport.raw);
    await assert.rejects(verifyWorkerWasmArtifactTransport({
      transportPath,
      productRoot,
      productSha,
      dependencies: {
        ...dependencies,
        checkoutSnapshot: () => ({ head: productSha, clean: true }),
      },
    }), /WASM artifact hash|candidate report/u);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
