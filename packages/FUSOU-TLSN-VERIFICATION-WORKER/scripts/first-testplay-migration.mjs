import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  createFirstTestplayMigrationApproval,
  createMigrationApprovalForTest,
  migrationApprovalPathForConfig,
  refreshRuntimeConfig,
  refreshRuntimeConfigForTest,
} from "./first-testplay-refresh.mjs";
import { loadFirstTestplayMigrationContext } from "./first-testplay-migration-context.mjs";

const modes = new Set(["--approve", "--prepare", "--apply", "--status", "--resume"]);

async function runMigration(mode, { launchPath, candidateRuntimeConfigPath, exportPublic, approve, refresh }) {
  if (!modes.has(mode)) throw new Error("Choose --approve, --prepare, --apply, --status, or --resume");
  const context = await loadFirstTestplayMigrationContext({ launchPath, candidateRuntimeConfigPath, exportPublic });
  const configPath = context.runtimeConfigPath;
  if (mode === "--approve") return approve(configPath, { context });
  const migrationApprovalPath = ["--prepare", "--apply"].includes(mode)
    ? await migrationApprovalPathForConfig(configPath)
    : undefined;
  return refresh(configPath, mode, { migrationApprovalPath, migrationContext: context });
}

export async function runFirstTestplayMigration(mode, { launchPath, candidateRuntimeConfigPath } = {}) {
  return runMigration(mode, {
    launchPath,
    candidateRuntimeConfigPath,
    approve: createFirstTestplayMigrationApproval,
    refresh: refreshRuntimeConfig,
  });
}

export async function runFirstTestplayMigrationForTest(mode, { launchPath, candidateRuntimeConfigPath, exportPublic, dependencies }) {
  return runMigration(mode, {
    launchPath,
    candidateRuntimeConfigPath,
    exportPublic,
    approve: (configPath, options) => createMigrationApprovalForTest(configPath, { ...options, dependencies }),
    refresh: (configPath, selectedMode, options) =>
      refreshRuntimeConfigForTest(configPath, selectedMode, { ...options, dependencies }),
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  const modeArgs = args.filter((arg) => modes.has(arg));
  let launchPath;
  let candidateRuntimeConfigPath;
  let invalid = modeArgs.length !== 1;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (modes.has(arg)) continue;
    if (arg === "--launch-config" && launchPath === undefined &&
        typeof args[index + 1] === "string" && !args[index + 1].startsWith("--")) {
      launchPath = resolve(args[++index]);
    } else if (arg === "--runtime-config" && candidateRuntimeConfigPath === undefined &&
        typeof args[index + 1] === "string" && !args[index + 1].startsWith("--")) {
      candidateRuntimeConfigPath = resolve(args[++index]);
    } else {
      invalid = true;
    }
  }
  if (invalid) {
    console.error("Usage: pnpm tlsn:runtime-config:migration --approve|--prepare|--apply|--status|--resume [--launch-config LAUNCH_JSON] [--runtime-config CANDIDATE_CONFIG_JSON]");
    process.exitCode = 2;
  } else {
    try {
      console.log(JSON.stringify(await runFirstTestplayMigration(modeArgs[0], { launchPath, candidateRuntimeConfigPath }), null, 2));
    } catch (error) {
      console.error(error instanceof Error ? error.message : "Runtime Config migration failed");
      process.exitCode = 1;
    }
  }
}
