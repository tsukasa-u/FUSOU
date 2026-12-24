#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readApprovedNotarySigner } from "./notary-release-signer.mjs";

try {
  const policy = await readApprovedNotarySigner(process.env.FUSOU_NOTARY_SIGNER_POLICY);
  const args = process.argv.slice(2);
  if (args.length !== 3 || args[0] !== "--status-fd=2" || args[1] !== "-bsau" || args[2] !== policy.fingerprint) {
    throw new Error("Unexpected Git signing request");
  }
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !key.startsWith("DOTENV_PRIVATE_KEY") && key !== "FUSOU_NOTARY_TAG_PASSPHRASE"));
  // The plaintext is captured in memory, never passed on the command line,
  // and forwarded exclusively to a dedicated GPG passphrase pipe.
  const decrypted = spawnSync(resolve(root, "node_modules/.bin/dotenvx"), [
    "get", "FUSOU_NOTARY_TAG_PASSPHRASE", "--strict", "-f", policy.encrypted_env, "-fk", policy.dotenv_keys_file,
  ], { cwd: root, env, timeout: 20_000, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const passphrase = decrypted.stdout?.trim();
  if (decrypted.status !== 0 || !/^[A-Za-z0-9_-]{64}$/u.test(passphrase ?? "")) throw new Error("Notary passphrase cannot be decrypted");
  const child = spawn("gpg", ["--homedir", policy.gnupg_home, "--batch", "--pinentry-mode", "loopback",
    "--passphrase-fd", "3", ...args], { env, stdio: ["inherit", "inherit", "inherit", "pipe"] });
  child.stdio[3].end(passphrase + "\n");
  const code = await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("exit", (code) => resolve(code ?? 1));
    child.stdio[3].on("error", reject);
  });
  process.exitCode = code;
} catch {
  console.error("Approved Notary signing operation failed");
  process.exitCode = 1;
}
