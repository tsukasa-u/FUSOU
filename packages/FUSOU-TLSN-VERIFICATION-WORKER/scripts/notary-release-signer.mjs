import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readFile, realpath, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { verifyConfiguredTestplayRelease } from "./testplay-release-composition.mjs";
import { canonicalJson } from "./production-trust-contract.mjs";
import { FIRST_TESTPLAY_MANIFEST_APPROVAL_AUTHORITY as authority } from "./tlsn-runtime-config-production-registration.mjs";
import { CANDIDATE_REQUIRED_JOBS, CANDIDATE_WORKFLOW_PATH } from "./candidate-validation-policy.mjs";

const repository = "tsukasa-u/FUSOU";
const scope = "fusou-notary-release-signer-v1";
const fingerprintPattern = /^[A-F0-9]{40}$/u;
const shaPattern = /^[a-f0-9]{40}$/u;
const digestPattern = /^[a-f0-9]{64}$/u;
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const tagPattern = /^notary\/v[0-9]+\.[0-9]+\.[0-9]+$/u;

function requireValue(value, message) {
  if (!value) throw new Error(message);
}

async function privateFile(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await file.stat();
    requireValue(info.isFile() && info.uid === process.getuid() && !(info.mode & 0o077) &&
      await realpath(path) === path, "Notary signer file must be an owner-only regular file");
    return await file.readFile();
  } finally { await file.close(); }
}

function validatePolicy(policy, pin) {
  const fields = ["schema_version", "scope", "authority_key_id", "manifest_url", "repository", "issued_at",
    "previous_fingerprint", "fingerprint", "gnupg_home", "encrypted_env", "dotenv_keys_file",
    "public_key", "public_key_sha256", "previous_composition_sha256", "previous_notary_adoption_sha256"];
  requireValue(policy && Object.keys(policy).sort().join() === fields.sort().join() &&
    policy.schema_version === 1 && policy.scope === scope && policy.authority_key_id === pin.keyId &&
    policy.manifest_url === pin.manifestUrl && policy.repository === repository &&
    Number.isFinite(Date.parse(policy.issued_at)) &&
    fingerprintPattern.test(policy.previous_fingerprint) && fingerprintPattern.test(policy.fingerprint) &&
    policy.previous_fingerprint !== policy.fingerprint &&
    [policy.public_key_sha256, policy.previous_composition_sha256, policy.previous_notary_adoption_sha256]
      .every((digest) => digestPattern.test(digest)) &&
    [policy.gnupg_home, policy.encrypted_env, policy.dotenv_keys_file, policy.public_key]
      .every((path) => typeof path === "string" && isAbsolute(path) && resolve(path) === path) &&
    policy.encrypted_env !== policy.dotenv_keys_file, "Invalid dedicated Notary signer approval");
}
const message = (policy) => Buffer.from("FUSOU-NOTARY-RELEASE-SIGNER-V1\0" + canonicalJson(policy));
const approvalPublicKey = (pin) => createPublicKey({ key: Buffer.from(pin.publicKeySpki, "base64url"), format: "der", type: "spki" });

export function signNotarySignerPolicy(policy, key, pin = authority) {
  validatePolicy(policy, pin);
  const signature = sign(null, message(policy), key);
  requireValue(verify(null, message(policy), approvalPublicKey(pin), signature), "Signer approval key does not match the pinned authority");
  return Buffer.from(canonicalJson({ policy, signature_base64url: signature.toString("base64url") }) + "\n");
}

export function verifyNotarySignerPolicy(raw, pin = authority) {
  const envelope = JSON.parse(Buffer.from(raw));
  requireValue(Buffer.from(raw).equals(Buffer.from(canonicalJson(envelope) + "\n")) &&
    Object.keys(envelope).sort().join() === "policy,signature_base64url", "Invalid signed Notary signer policy");
  const { policy, signature_base64url: encoded } = envelope;
  validatePolicy(policy, pin);
  const signature = typeof encoded === "string" ? Buffer.from(encoded, "base64url") : Buffer.alloc(0);
  requireValue(signature.length === 64 && signature.toString("base64url") === encoded &&
    verify(null, message(policy), approvalPublicKey(pin), signature), "Notary signer approval signature is invalid");
  return policy;
}

function command(executable, args, options = {}) {
  const result = spawnSync(executable, args, {
    cwd: root, timeout: 60_000, maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"], ...options,
  });
  requireValue(result.status === 0, `Notary release command failed: ${executable} ${args[0] ?? ""}`);
  return result.stdout;
}

async function verifySignerFiles(policy) {
  const encrypted = await privateFile(policy.encrypted_env);
  requireValue(/^FUSOU_NOTARY_TAG_PASSPHRASE=encrypted:[^\r\n]+$/mu.test(encrypted.toString("utf8")),
    "Notary passphrase must be dotenvx-encrypted");
  await privateFile(policy.dotenv_keys_file);
  requireValue(hash(await privateFile(policy.public_key)) === policy.public_key_sha256, "Approved public key digest differs");
}

async function readSelectedNotaryEvidence(launchPath) {
  await verifyConfiguredTestplayRelease({ launchPath });
  const launch = JSON.parse(await privateFile(launchPath));
  const configPath = resolve(dirname(launchPath), launch.runtimeConfig);
  const config = JSON.parse(await privateFile(configPath));
  const composition = await privateFile(resolve(dirname(configPath), config.releaseComposition));
  const adoption = await privateFile(join(dirname(resolve(dirname(launchPath), launch.notary.binary)), "adoption-record.json"));
  const release = JSON.parse(composition).release;
  const adoptionRecord = JSON.parse(adoption);
  requireValue(release.notary.evidence_sha256 === hash(adoption), "Selected Notary adoption record differs from the signed release");
  return { compositionSha256: hash(composition), adoptionSha256: hash(adoption),
    fingerprint: adoptionRecord.tagSignature?.localSignatureVerification?.approvedPrimaryFingerprint,
    signerPolicySha256: adoptionRecord.signerPolicySha256 };
}

function matchesPredecessor(policy, evidence) {
  return evidence.compositionSha256 === policy.previous_composition_sha256 &&
    evidence.adoptionSha256 === policy.previous_notary_adoption_sha256 &&
    evidence.fingerprint === policy.previous_fingerprint;
}

async function verifyPredecessor(policy, launchPath) {
  requireValue(matchesPredecessor(policy, await readSelectedNotaryEvidence(launchPath)),
    "Signer rotation does not match the currently adopted signed release");
  await verifySignerFiles(policy);
}

export async function readApprovedNotarySigner(path) {
  const policy = verifyNotarySignerPolicy(await privateFile(resolve(path)));
  await verifySignerFiles(policy);
  const info = await lstat(policy.gnupg_home);
  requireValue(info.isDirectory() && info.uid === process.getuid() && !(info.mode & 0o077) &&
    await realpath(policy.gnupg_home) === policy.gnupg_home, "Notary signer home must be owner-only");
  const keys = command("gpg", ["--homedir", policy.gnupg_home, "--batch", "--with-colons", "--list-secret-keys"], { encoding: "utf8" });
  const fingerprints = keys.split("\n").filter((line) => line.startsWith("fpr:")).map((line) => line.split(":")[9]);
  requireValue(fingerprints.length === 1 && fingerprints[0] === policy.fingerprint, "Notary signer keyring differs from the approved fingerprint");
  return policy;
}

async function github(path) {
  const response = await fetch(`https://api.github.com/repos/${repository}/${path}`, {
    headers: { Accept: "application/vnd.github+json" }, redirect: "error", signal: AbortSignal.timeout(30_000),
  });
  requireValue(response.ok, `GitHub candidate evidence HTTP ${response.status}`);
  return response.json();
}

async function verifyCandidate(buildPath, archivePath) {
  const raw = await privateFile(buildPath);
  const build = JSON.parse(raw);
  requireValue(build.schema_version === 1 && build.scope === "fusou-operational-notary-candidate-v1" &&
    shaPattern.test(build.source_sha) && /^[1-9][0-9]*$/u.test(build.run_id) &&
    /^[1-9][0-9]*$/u.test(build.run_attempt) && digestPattern.test(build.sha256) &&
    Number.isSafeInteger(build.byte_length) && build.byte_length > 0 &&
    JSON.stringify(build.cargo_features) === '["operational-notary"]', "Invalid CI Notary build record");
  const binary = await privateFile(join(dirname(buildPath), "fusou-notary"));
  requireValue(binary.length === build.byte_length && hash(binary) === build.sha256, "Notary artifact bytes differ from the CI build record");
  const [run, jobs, artifacts] = await Promise.all([
    github(`actions/runs/${build.run_id}`),
    github(`actions/runs/${build.run_id}/attempts/${build.run_attempt}/jobs?per_page=100`),
    github(`actions/runs/${build.run_id}/artifacts?per_page=100`),
  ]);
  requireValue(String(run.id) === build.run_id && String(run.run_attempt) === build.run_attempt &&
    run.head_sha === build.source_sha && run.path === CANDIDATE_WORKFLOW_PATH &&
    run.repository?.full_name === repository && run.head_repository?.full_name === repository &&
    run.status === "completed" && run.conclusion === "success" &&
    ["push", "workflow_dispatch"].includes(run.event), "Notary requires successful first-party exact-source CI");
  requireValue(jobs.total_count === jobs.jobs.length && CANDIDATE_REQUIRED_JOBS.every((name) =>
    jobs.jobs.filter((job) => job.name === name && job.status === "completed" && job.conclusion === "success").length === 1),
    "Notary requires all candidate CI jobs");
  const notaryJob = jobs.jobs.find((job) => job.name === "proxy-capture-source-unit-tests");
  requireValue(notaryJob.steps.some((step) => step.name === "Build and verify the normal Notary release candidate" &&
    step.status === "completed" && step.conclusion === "success"), "Notary CI artifact producer did not pass");
  const matching = artifacts.artifacts.filter((item) => item.name === `fusou-operational-notary-${build.run_id}-${build.run_attempt}`);
  requireValue(artifacts.total_count === artifacts.artifacts.length && matching.length === 1, "Notary CI artifact missing or ambiguous");
  const artifact = matching[0];
  const archive = await privateFile(archivePath);
  requireValue(!artifact.expired && artifact.workflow_run?.head_sha === build.source_sha &&
    artifact.workflow_run?.id === run.id && artifact.workflow_run?.repository_id === run.repository.id &&
    artifact.workflow_run?.head_repository_id === run.head_repository.id &&
    artifact.size_in_bytes === archive.length && artifact.digest === "sha256:" + hash(archive), "Notary artifact ZIP differs from GitHub metadata");
  const names = command("unzip", ["-Z1", archivePath], { encoding: "utf8" }).trim().split("\n").sort();
  requireValue(names.join() === "SHA256SUMS,build-record.json,fusou-notary", "Unexpected Notary ZIP inventory");
  for (const [name, bytes] of [["build-record.json", raw], ["fusou-notary", binary],
    ["SHA256SUMS", await privateFile(join(dirname(buildPath), "SHA256SUMS"))]]) {
    requireValue(command("unzip", ["-p", archivePath, name]).equals(bytes), "Notary ZIP and stored candidate differ");
  }
  const reread = await github(`actions/artifacts/${artifact.id}`);
  requireValue(canonicalJson(reread) === canonicalJson(artifact), "Notary artifact metadata changed during readback");
  return { build, artifact };
}

async function signRelease(policyPath, buildPath, archivePath, tag, launchPath) {
  requireValue(tagPattern.test(tag), "Invalid Notary release tag name");
  const policy = await readApprovedNotarySigner(policyPath);
  const policySha256 = hash(await privateFile(resolve(policyPath)));
  const selected = await readSelectedNotaryEvidence(resolve(launchPath));
  requireValue(matchesPredecessor(policy, selected) ||
    (selected.fingerprint === policy.fingerprint && selected.signerPolicySha256 === policySha256),
    "Notary signer policy is neither the adopted signer nor an approved rotation from the selected release");
  const { build, artifact } = await verifyCandidate(resolve(buildPath), resolve(archivePath));
  const launch = JSON.parse(await privateFile(resolve(launchPath)));
  const candidateDirectory = dirname(resolve(buildPath));
  const binaryPath = join(candidateDirectory, "fusou-notary");
  const previousDirectory = dirname(resolve(dirname(launchPath), launch.notary.binary));
  const proposal = await privateFile(join(candidateDirectory, "new-scope-proposal.json"));
  requireValue(proposal.equals(await privateFile(join(previousDirectory, "new-scope-proposal.json"))), "Notary replacement changes the existing scope proposal");
  const prepared = JSON.parse(proposal).preparedV2Scope;
  requireValue((await lstat(prepared.ledgerPath)).isDirectory(), "Existing Notary ledger is missing");
  const exported = command(binaryPath, ["export-public", prepared.operatorConfigPath]);
  requireValue(exported.equals(await privateFile(prepared.publicExportPath)), "Notary replacement public export differs");
  const existing = spawnSync("git", ["show-ref", "--verify", "--quiet", `refs/tags/${tag}`], { cwd: root });
  const remote = command("git", ["ls-remote", "--tags", "origin", `refs/tags/${tag}`], { encoding: "utf8" }).trim();
  if (existing.status !== 0) {
    requireValue(existing.status === 1, "Could not check the local Notary tag");
    requireValue(!remote, "The remote Notary tag already exists; never move a published tag");
    const env = { ...process.env, FUSOU_NOTARY_SIGNER_POLICY: resolve(policyPath) };
    delete env.FUSOU_NOTARY_TAG_PASSPHRASE;
    command("git", ["-c", `gpg.program=${join(dirname(fileURLToPath(import.meta.url)), "notary-release-gpg.mjs")}`,
      "tag", "-s", "-u", policy.fingerprint, "-m", `Notary ${tag} - verified CI ${build.run_id}`, tag, build.source_sha], { env });
  }
  const verifiedTag = spawnSync("git", ["verify-tag", "--raw", tag], {
    cwd: root, timeout: 20_000, encoding: "utf8", env: { ...process.env, GNUPGHOME: policy.gnupg_home },
  });
  requireValue(verifiedTag.status === 0 && verifiedTag.stderr.split("\n").some((line) =>
    line.startsWith("[GNUPG:] VALIDSIG " + policy.fingerprint + " ")), "Notary tag signature does not match the approved signer");
  const tagObject = command("git", ["rev-parse", `refs/tags/${tag}`], { encoding: "utf8" }).trim();
  requireValue(!remote || remote === `${tagObject}\trefs/tags/${tag}`, "Remote Notary tag differs from the verified local tag");
  requireValue(command("git", ["rev-parse", `${tag}^{commit}`], { encoding: "utf8" }).trim() === build.source_sha &&
    command("git", ["cat-file", "-t", tagObject], { encoding: "utf8" }).trim() === "tag", "Signed tag source differs from the selected Notary build");
  const record = {
    schemaVersion: 1, recordedAt: new Date().toISOString(),
    artifactSelection: { sourceCommit: build.source_sha, artifact: { path: binaryPath, bytes: build.byte_length, sha256: build.sha256 },
      sameSourceHostedCi: { url: `https://github.com/${repository}/actions/runs/${build.run_id}`, conclusion: "success", runAttempt: build.run_attempt },
      ciArtifact: { id: artifact.id, digest: artifact.digest, bytes: artifact.size_in_bytes } },
    tagSignature: { tag, localSignatureVerification: { result: "VERIFIED", tagObject, sourceCommit: build.source_sha,
      signingFingerprint: policy.fingerprint, approvedPrimaryFingerprint: policy.fingerprint } },
    signerPolicySha256: policySha256,
    ledgerAndScope: { existingScopePublicExportMatched: true, existingLedger: prepared.ledgerPath, init: false },
  };
  const path = join(candidateDirectory, "adoption-record.json");
  // New approvals are append-only. A retry verifies the same signed identity.
  try { await writeFile(path, JSON.stringify(record, null, 2) + "\n", { mode: 0o600, flag: "wx", flush: true }); }
  catch (error) {
    if (error.code !== "EEXIST") throw error;
    const previous = JSON.parse(await privateFile(path));
    requireValue(canonicalJson(previous.artifactSelection) === canonicalJson(record.artifactSelection) &&
      canonicalJson(previous.tagSignature) === canonicalJson(record.tagSignature) &&
      previous.signerPolicySha256 === record.signerPolicySha256, "Existing Notary adoption record differs; do not overwrite");
  }
  return { state: "NOTARY_RELEASE_SIGNATURE_VERIFIED", source: build.source_sha, tag, fingerprint: policy.fingerprint, binarySha256: build.sha256 };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [mode, ...args] = process.argv.slice(2);
    if (mode === "--approve-signer" && args.length === 4) {
      const [request, key, output, launchPath] = args.map((path) => resolve(path));
      const policy = JSON.parse(await privateFile(request));
      validatePolicy(policy, authority);
      await verifyPredecessor(policy, launchPath);
      const signed = signNotarySignerPolicy(policy, createPrivateKey(await privateFile(key)));
      await writeFile(output, signed, { mode: 0o600, flag: "wx", flush: true });
      console.log("NOTARY_SIGNER_POLICY_SIGNED");
    } else if (mode === "--sign-release" && args.length === 5) {
      console.log(JSON.stringify(await signRelease(...args)));
    } else {
      throw new Error("Usage: pnpm tlsn:notary:release --approve-signer REQUEST KEY OUTPUT LAUNCH_CONFIG | --sign-release SIGNER_POLICY BUILD_RECORD CI_ARTIFACT_ZIP TAG LAUNCH_CONFIG");
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Notary release signing failed");
    process.exitCode = 1;
  }
}
