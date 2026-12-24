import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { projectStageRss } from "./first-testplay-diagnostics.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const manifest = "packages/FUSOU-PROXY/proxy-https/Cargo.toml";
const release = process.argv.includes("--release");
const base = ["+1.98.1", "test", "--locked", "--offline",
  "--manifest-path", manifest,
  "--features", "local-test-notary-fault-injection", ...(release ? ["--release"] : [])];
const scenarios = [
  {
    name: "loopback_notary",
    args: ["--test", "local_notary_interop", "upstream_connection_close_releases_large_response_and_preserves_complete_proof"],
    stages: ["before_exchange", "mpc_configuration", "transcript_proof"],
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

for (const scenario of scenarios) {
  const child = spawn("cargo", [...base, ...scenario.args, "--", "--exact", "--nocapture", "--test-threads=1"], {
    cwd: root,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, FUSOU_TESTPLAY_STAGE_RSS: "1", MALLOC_TRIM_THRESHOLD_: "4194304" },
  });
  const samples = [];
  const status = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  await Promise.all([child.stdout, child.stderr].map(async (stream) => {
    for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
      if (!line.startsWith('{"event":"testplay_stage_rss"')) {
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
    exitCode: code, missingStages, samples }));
  if (code !== 0 || missingStages.length) {
    process.exitCode = 1;
    break;
  }
}
