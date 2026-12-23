import { selectTestplayRelease } from "./testplay-release-composition.mjs";
import { refreshRuntimeConfig } from "./first-testplay-refresh.mjs";

try {
  const [launchPath, runtimeConfigPath, appBinary, notaryBinary, ...extra] = process.argv.slice(2);
  if (!(launchPath && runtimeConfigPath && appBinary && notaryBinary) || extra.length) {
    throw new Error("Usage: pnpm tlsn:runtime-config:select LAUNCH_CONFIG RUNTIME_CONFIG APP_BINARY NOTARY_BINARY");
  }
  console.log(JSON.stringify(await selectTestplayRelease({
    launchPath, runtimeConfigPath, appBinary, notaryBinary,
  }, { refresh: refreshRuntimeConfig })));
} catch (error) {
  console.error(error instanceof Error ? error.message : "Testplay release selection failed");
  process.exitCode = 1;
}
