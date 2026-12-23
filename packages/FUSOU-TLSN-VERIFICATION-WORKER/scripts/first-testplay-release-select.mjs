import { selectTestplayRelease } from "./testplay-release-composition.mjs";
import { refreshRuntimeConfig } from "./first-testplay-refresh.mjs";

try {
  const args = process.argv.slice(2);
  const prepareOnly = args[0] === "--prepare";
  if (prepareOnly) args.shift();
  const [launchPath, runtimeConfigPath, appBinary, notaryBinary, ...extra] = args;
  if (!(launchPath && runtimeConfigPath && appBinary && notaryBinary) || extra.length) {
    throw new Error("Usage: pnpm tlsn:runtime-config:select [--prepare] LAUNCH_CONFIG RUNTIME_CONFIG APP_BINARY NOTARY_BINARY");
  }
  console.log(JSON.stringify(await selectTestplayRelease({
    launchPath, runtimeConfigPath, appBinary, notaryBinary, prepareOnly,
  }, { refresh: refreshRuntimeConfig })));
} catch (error) {
  console.error(error instanceof Error ? error.message : "Testplay release selection failed");
  process.exitCode = 1;
}
