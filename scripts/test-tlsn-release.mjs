import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const worker = "packages/FUSOU-TLSN-VERIFICATION-WORKER/scripts";
const tests = [
  "app-build-handoff-test.mjs",
  "app-dotenvx-inputs-test.mjs",
  "app-worker-deployment-reference-test.mjs",
  "app-worker-endpoint-mapping-test.mjs",
  "runtime-config-bootstrap-trust-test.mjs",
  "tlsn-runtime-config-manifest-test.mjs",
  "notary-operational-preflight.test.mjs",
  "tlsn-runtime-config-r2-store-test.mjs",
  "tlsn-runtime-config-publisher-readiness-test.mjs",
  "first-testplay-refresh.test.mjs",
  "first-testplay-delegation-renewal.test.mjs",
  "first-testplay-launch.test.mjs",
  "first-testplay-evidence.test.mjs",
  "first-testplay-profile.test.mjs",
  "first-testplay-game-egress.test.mjs",
  "first-testplay-independent-evidence.test.mjs",
  "production-optimization.test.mjs",
  "candidate-preflight.test.mjs",
  "cross-revision-release.test.mjs",
  "testplay-release-composition.test.mjs",
  "notary-release-signer.test.mjs",
].map((name) => `${worker}/${name}`);
tests.push("packages/FUSOU-WEB/scripts/tlsn-testplay-auth-device.test.mjs",
  "scripts/release-worker-source.test.mjs", "scripts/release-worker-integration.test.mjs");

const result = spawnSync(process.execPath, ["--experimental-strip-types", "--test", ...tests], {
  cwd: root,
  stdio: "inherit",
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
