import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { projectStageRss } from "./first-testplay-diagnostics.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const manifest = "packages/FUSOU-PROXY/proxy-https/Cargo.toml";
const release = process.argv.includes("--release");
const comparisons = new Map([
  ["--compare-allocator", { allocator: true }],
  ["--compare-commit-chunk", { chunks: [4096, 2048] }],
  ["--compare-balanced-chunk", { chunks: [2048, 3072] }],
  ["--compare-aligned-chunk", { chunks: [2048, 2032] }],
  ["--compare-aligned-wide-chunk", { chunks: [2048, 3056] }],
  ["--compare-mpc-trim", { chunks: [2048, 2048], trimMpc: true }],
]);
const selected = process.argv.slice(2).filter((arg) => comparisons.has(arg));
if (selected.length > 1) throw new Error("Choose one synthetic RSS comparison");
const comparison = comparisons.get(selected[0]);
const chunkProfiles = new Map([
  [2048, "1"], [3072, "balanced"], [2032, "aligned"], [3056, "aligned-wide"],
]);
const candidateAllocator = { MALLOC_TRIM_THRESHOLD_: "0", MALLOC_ARENA_MAX: "2" };
const base = ["+1.98.1", "test", "--locked", "--offline",
  "--manifest-path", manifest,
  "--features", "local-test-notary-fault-injection", ...(release ? ["--release"] : [])];
const scenarios = [
  {
    name: "loopback_notary",
    args: ["--test", "local_notary_interop", "upstream_connection_close_releases_large_response_and_preserves_complete_proof"],
    stages: ["before_exchange", "mpc_allocated", "mpc_key_exchange_prepared", "mpc_ghash_prepared",
      "mpc_vm_prepared", "mpc_vm_flushed", "mpc_configuration", "prover_stream_allocated", "transcript_proof"],
  },
  {
    name: "worker_post_loopback",
    args: ["--lib", "real_tlsn::tests::verification_request_gzip_preserves_json_bytes_when_advertised"],
    stages: ["worker_post"],
  },
  {
    name: "candidate_files",
    args: ["--lib", "real_tlsn::tests::candidate_bundle_preserves_exact_response_receipt_and_health_without_overwrite"],
    stages: ["candidate_save"],
  },
];

const trials = comparison
  ? [0, 1, 1, 0, 0, 1].map((choice, index) => {
    const trimMpc = comparison.trimMpc ? choice === 1 : undefined;
    return {
      ...scenarios[0],
      trial: index + 1,
      allocator: comparison.allocator && choice === 0 ? "baseline" : "candidate",
      commitChunkBytes: comparison.chunks?.[choice] ?? 4096,
      trimMpc,
      stages: trimMpc ? [...scenarios[0].stages, "mpc_after_trim"] : scenarios[0].stages,
    };
  })
  : scenarios.map((scenario) => ({ ...scenario, allocator: "candidate", commitChunkBytes: 2048 }));

for (const scenario of trials) {
  const env = { ...process.env, FUSOU_TESTPLAY_STAGE_RSS: "1", FUSOU_MPC_HASH_COMMIT_BATCH_SIZE: "1",
    MALLOC_TRIM_THRESHOLD_: "4194304" };
  delete env.MALLOC_ARENA_MAX;
  delete env.FUSOU_TESTPLAY_LOW_MEMORY;
  delete env.FUSOU_TESTPLAY_MPC_TRIM_PROBE;
  if (scenario.trimMpc) env.FUSOU_TESTPLAY_MPC_TRIM_PROBE = "1";
  const chunkProfile = chunkProfiles.get(scenario.commitChunkBytes);
  if (chunkProfile) env.FUSOU_TESTPLAY_LOW_MEMORY = chunkProfile;
  if (scenario.allocator === "candidate") Object.assign(env, candidateAllocator);
  const started = performance.now();
  const child = spawn("cargo", [...base, ...scenario.args, "--", "--exact", "--nocapture", "--test-threads=1"], {
    cwd: root,
    stdio: ["ignore", "pipe", "pipe"],
    env,
  });
  const samples = [];
  let testSeconds = null;
  let fullSizePresentationBytes = null;
  const status = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  await Promise.all([child.stdout, child.stderr].map(async (stream) => {
    for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
      if (!line.startsWith('{"event":"testplay_stage_rss"')) {
        const timing = /^test result: .*finished in (\d+(?:\.\d+)?)s$/u.exec(line);
        if (timing) testSeconds = Number(timing[1]);
        const presentation = /^RSS_FULL_SIZE_PRESENTATION_BYTES=(\d+)$/u.exec(line);
        if (presentation) fullSizePresentationBytes = Number(presentation[1]);
        process.stderr.write(line + "\n");
        continue;
      }
      const sample = projectStageRss(JSON.parse(line));
      if (sample) samples.push(sample);
    }
  }));
  const code = await status;
  const missingStages = scenario.stages.filter((stage) => !samples.some((sample) =>
    sample.stage === stage && sample.outcome === "completed" && sample.rssPeakBytes > 0));
  console.log(JSON.stringify({ scenario: scenario.name, buildProfile: release ? "release" : "debug",
    allocator: scenario.allocator, trial: scenario.trial, commitChunkBytes: scenario.commitChunkBytes, trimMpc: scenario.trimMpc, wallMs: Math.round(performance.now() - started),
    exitCode: code, testSeconds, fullSizePresentationBytes, missingStages, samples }));
  if (code !== 0 || missingStages.length) {
    process.exitCode = 1;
    break;
  }
}
