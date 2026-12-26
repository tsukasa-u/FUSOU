import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { projectStageRss } from "./first-testplay-diagnostics.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const manifest = "packages/FUSOU-PROXY/proxy-https/Cargo.toml";
const release = process.argv.includes("--release");
const compareAllocator = process.argv.includes("--compare-allocator");
const compareCommitChunk = process.argv.includes("--compare-commit-chunk");
if (compareAllocator && compareCommitChunk) {
  throw new Error("Choose one synthetic RSS comparison");
}
const candidateAllocator = { MALLOC_TRIM_THRESHOLD_: "0", MALLOC_ARENA_MAX: "2" };
const base = ["+1.98.1", "test", "--locked", "--offline",
  "--manifest-path", manifest,
  "--features", "local-test-notary-fault-injection", ...(release ? ["--release"] : [])];
const scenarios = [
  {
    name: "loopback_notary",
    args: ["--test", "local_notary_interop", "upstream_connection_close_releases_large_response_and_preserves_complete_proof"],
    stages: ["before_exchange", "mpc_allocated", "mpc_configuration", "prover_stream_allocated", "transcript_proof"],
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

const trials = compareAllocator
  ? ["baseline", "candidate", "candidate", "baseline", "baseline", "candidate"]
    .map((allocator, index) => ({ ...scenarios[0], allocator, trial: index + 1 }))
  : compareCommitChunk
    ? [4096, 2048, 2048, 4096, 4096, 2048].map((commitChunkBytes, index) => ({
      ...scenarios[0], allocator: "candidate", trial: index + 1, commitChunkBytes,
    }))
    : scenarios.map((scenario) => ({ ...scenario, allocator: "candidate" }));

for (const scenario of trials) {
  const env = { ...process.env, FUSOU_TESTPLAY_STAGE_RSS: "1", FUSOU_MPC_HASH_COMMIT_BATCH_SIZE: "1",
    MALLOC_TRIM_THRESHOLD_: "4194304" };
  delete env.MALLOC_ARENA_MAX;
  delete env.FUSOU_TESTPLAY_LOW_MEMORY;
  if (scenario.commitChunkBytes === 2048 || !compareAllocator && !compareCommitChunk) {
    env.FUSOU_TESTPLAY_LOW_MEMORY = "1";
  }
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
    allocator: scenario.allocator, trial: scenario.trial, commitChunkBytes: scenario.commitChunkBytes, wallMs: Math.round(performance.now() - started),
    exitCode: code, testSeconds, fullSizePresentationBytes, missingStages, samples }));
  if (code !== 0 || missingStages.length) {
    process.exitCode = 1;
    break;
  }
}
