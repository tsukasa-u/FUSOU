import { createHash, createPrivateKey, createPublicKey, randomUUID, sign, verify } from "node:crypto";
import { constants } from "node:fs";
import { spawnSync } from "node:child_process";
import { lstat, open, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { canonicalJson } from "./production-trust-contract.mjs";
import { FIRST_TESTPLAY_MANIFEST_APPROVAL_AUTHORITY as authority } from "./tlsn-runtime-config-production-registration.mjs";

const scope = "fusou-testplay-release-composition-v1";
const sha = /^[a-f0-9]{40}$/u;
const hexDigest = /^[a-f0-9]{64}$/u;
const digest = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/u;
const verified = new WeakMap();
const matches = (pattern, value) => typeof value === "string" && pattern.test(value);

function hasFields(value, fields) {
  return value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === fields.length && fields.every((key) => Object.hasOwn(value, key));
}

function validateRelease(release, pin) {
  if (!hasFields(release, ["schema_version", "scope", "authority_key_id", "manifest_url", "worker", "app", "notary"]) ||
      release.schema_version !== 1 || release.scope !== scope || release.authority_key_id !== pin.keyId ||
      release.manifest_url !== pin.manifestUrl ||
      !hasFields(release.worker, ["source_sha", "wasm_sha256", "operator_record_sha256"]) ||
      !matches(sha, release.worker.source_sha) || !matches(digest, release.worker.wasm_sha256) ||
      !matches(digest, release.worker.operator_record_sha256)) {
    throw new Error("Testplay release composition has an invalid scope, authority or Worker identity");
  }
  for (const role of ["app", "notary"]) {
    const component = release[role];
    if (!hasFields(component, ["source_sha", "binary_sha256", "evidence_sha256"]) ||
        !matches(sha, component.source_sha) || !matches(hexDigest, component.binary_sha256) ||
        !matches(hexDigest, component.evidence_sha256)) {
      throw new Error(`Testplay release composition has an invalid ${role} identity`);
    }
  }
}

function message(release) {
  return Buffer.from(`FUSOU-TLSN-TESTPLAY-RELEASE-COMPOSITION-V1\0${canonicalJson(release)}`);
}

function publicKey(pin) {
  return createPublicKey({ key: Buffer.from(pin.publicKeySpki, "base64url"), format: "der", type: "spki" });
}

async function readPrivateFile(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077) || stat.size > 65_536) {
      throw new Error("Release composition inputs must be bounded owner-only files");
    }
    return await file.readFile();
  } finally {
    await file.close();
  }
}

async function fileSha256(path, encoding = "hex") {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    if (!(await file.stat()).isFile()) throw new Error("Testplay release input must be a regular file");
    const hash = createHash("sha256");
    for await (const bytes of file.createReadStream({ autoClose: false })) hash.update(bytes);
    return hash.digest(encoding);
  } finally {
    await file.close();
  }
}

// Bind the evidence's recorded identities as well as its bytes. This catches
// transcription errors before the release authority signs the request.
export function assertReleaseEvidenceIdentity(release, worker, app, notary) {
  const workerSource = worker.schema_version === 1 ? worker.git_commit_sha : worker.product_source_sha;
  if (workerSource !== release.worker.source_sha || worker.wasm_sha256 !== release.worker.wasm_sha256) {
    throw new Error("Worker evidence identity differs from the composition request");
  }
  if ((app.source_sha ?? app.sourceSha) !== release.app.source_sha || app.sha256 !== release.app.binary_sha256) {
    throw new Error("APP build evidence identity differs from the composition request");
  }
  const artifact = notary.artifactSelection;
  const signature = notary.tagSignature?.localSignatureVerification;
  if (artifact?.sourceCommit !== release.notary.source_sha || artifact?.artifact?.sha256 !== release.notary.binary_sha256 ||
      artifact?.sameSourceHostedCi?.conclusion !== "success" ||
      signature?.result !== "VERIFIED" || signature?.sourceCommit !== release.notary.source_sha ||
      !/^[a-f0-9]{40}$/u.test(signature?.tagObject ?? "") ||
      !/^[A-F0-9]{40}$/u.test(signature?.approvedPrimaryFingerprint ?? "") ||
      !/^notary\/v[0-9]+\.[0-9]+\.[0-9]+$/u.test(notary.tagSignature?.tag ?? "")) {
    throw new Error("Notary release evidence identity or signed-tag verification differs from the composition request");
  }
}

export function signTestplayReleaseComposition(release, key, pin = authority) {
  validateRelease(release, pin);
  const signature = sign(null, message(release), key);
  if (!verify(null, message(release), publicKey(pin), signature)) {
    throw new Error("Release composition key differs from the pinned approval authority");
  }
  return Buffer.from(`${canonicalJson({ release, signature_base64url: signature.toString("base64url") })}\n`);
}

export async function verifyTestplayReleaseComposition({ recordPath, launchPath }, pin = authority) {
  const raw = await readPrivateFile(recordPath);
  const envelope = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  if (!raw.equals(Buffer.from(`${canonicalJson(envelope)}\n`)) ||
      !hasFields(envelope, ["release", "signature_base64url"])) {
    throw new Error("Release composition must be a canonical signed record");
  }
  const { release, signature_base64url: encoded } = envelope;
  validateRelease(release, pin);
  const signature = typeof encoded === "string" ? Buffer.from(encoded, "base64url") : Buffer.alloc(0);
  if (signature.length !== 64 || signature.toString("base64url") !== encoded ||
      !verify(null, message(release), publicKey(pin), signature)) {
    throw new Error("Release composition signature is invalid");
  }
  const launch = JSON.parse(await readPrivateFile(launchPath));
  if (launch.schemaVersion !== 1) throw new Error("Invalid testplay launch configuration");
  for (const role of ["app", "notary"]) {
    const entry = launch[role];
    if (!entry?.binary || entry.binarySha256 !== release[role].binary_sha256 ||
        await fileSha256(resolve(dirname(launchPath), entry.binary)) !== release[role].binary_sha256) {
      throw new Error(`Signed release composition does not match the selected ${role} executable`);
    }
  }
  const proof = Object.freeze({});
  verified.set(proof, {
    worker: release.worker, keyId: pin.keyId, publicKeySpki: pin.publicKeySpki, manifestUrl: pin.manifestUrl,
  });
  return proof;
}

// The operator record is independently pinned by the Runtime Config and the
// signed composition. The v1 record carries its WASM digest outside the
// release_context, so compare the exact record as well as the context.
export async function verifyConfiguredTestplayRelease({ launchPath, runtimeConfigPath }, pin = authority) {
  if (!launchPath) throw new Error("A signed testplay release requires --launch-config");
  const launch = JSON.parse(await readPrivateFile(launchPath));
  const configPath = runtimeConfigPath ?? resolve(dirname(launchPath), launch.runtimeConfig);
  const config = JSON.parse(await readPrivateFile(configPath));
  if (!config.releaseComposition || !config.operatorDeployment || !matches(digest, config.operatorDeploymentSha256)) {
    throw new Error("Runtime Config requires a signed release composition and pinned Worker operator record");
  }
  const recordRaw = await readPrivateFile(resolve(dirname(configPath), config.operatorDeployment));
  const recordSha256 = createHash("sha256").update(recordRaw).digest("base64url");
  if (recordSha256 !== config.operatorDeploymentSha256) {
    throw new Error("Worker operator record differs from the approved digest");
  }
  const record = JSON.parse(recordRaw);
  const sourceSha = record.schema_version === 1 && record.scope === "fusou-tlsn-operator-wrangler-deployment"
    ? record.git_commit_sha
    : record.schema_version === 2 && record.scope === "fusou-tlsn-operator-cross-revision-worker-reference"
      ? record.product_source_sha : undefined;
  const proof = await verifyTestplayReleaseComposition({
    recordPath: resolve(dirname(configPath), config.releaseComposition), launchPath,
  }, pin);
  const worker = verified.get(proof).worker;
  if (worker.source_sha !== sourceSha || worker.wasm_sha256 !== record.wasm_sha256 ||
      worker.operator_record_sha256 !== recordSha256) {
    throw new Error("Signed release composition does not match the selected Worker operator record");
  }
  return proof;
}

// Linux flock locks the open file description shared with the child. Keeping
// this descriptor open protects the profile claim and release selector even
// when they run in different processes; the OS releases it on process exit.
export async function withTestplayReleaseLock(launchPath, operation) {
  const lock = await open(resolve(dirname(launchPath), ".release-selection.lock"),
    constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  try {
    const info = await lock.stat();
    if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o077)) {
      throw new Error("Testplay release selection lock must be an owner-only file");
    }
    const result = spawnSync("flock", ["--exclusive", "--nonblock", "3"], {
      stdio: ["ignore", "ignore", "ignore", lock.fd], timeout: 5000,
    });
    if (result.status !== 0) throw new Error("Another testplay profile or release selection is being prepared");
    return await operation();
  } finally {
    await lock.close();
  }
}

async function assertTestplayReleaseIdle(launchPath) {
  const active = await lstat(resolve(dirname(launchPath), ".runtime", "active-run.json")).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (active) throw new Error("A testplay run exists; finish and clean it before selecting or migrating a release");
}

export async function withIdleTestplayRelease(launchPath, operation) {
  return withTestplayReleaseLock(launchPath, async () => {
    await assertTestplayReleaseIdle(launchPath);
    return operation();
  });
}

export function assertTestplayReleaseComposition(releaseContext, proof, pin = authority) {
  if (!["operator-wrangler-v1", "operator-wrangler-v2"].includes(releaseContext?.deployment_method)) return;
  const checked = verified.get(proof);
  const worker = checked?.worker;
  if (!checked || checked.keyId !== pin.keyId || checked.publicKeySpki !== pin.publicKeySpki ||
      checked.manifestUrl !== pin.manifestUrl || worker.source_sha !== releaseContext.git_commit_sha ||
      (releaseContext.deployment_method === "operator-wrangler-v2" &&
        worker.wasm_sha256 !== releaseContext.candidate_validation?.worker_wasm_sha256) ||
      worker.operator_record_sha256 !== releaseContext.operator_record_sha256) {
    throw new Error("Operator release requires a matching signed APP/Notary release composition");
  }
}

// The launch file is the only active selection pointer. Prepare the entire
// candidate in the same directory, validate its signed identity and the
// installed Runtime Config, then replace the pointer in one atomic rename.
export async function selectTestplayRelease({
  launchPath, runtimeConfigPath, appBinary, notaryBinary, prepareOnly = false,
}, { pin = authority, refresh } = {}) {
  if (!prepareOnly && typeof refresh !== "function") throw new Error("Release selection requires the installed Runtime Config verifier");
  launchPath = resolve(launchPath);
  runtimeConfigPath = resolve(runtimeConfigPath);
  appBinary = resolve(appBinary);
  notaryBinary = resolve(notaryBinary);
  return withIdleTestplayRelease(launchPath, async () => {
    const oldRaw = await readPrivateFile(launchPath);
    const old = JSON.parse(oldRaw);
    const configRaw = await readPrivateFile(runtimeConfigPath);
    const config = JSON.parse(configRaw);
    const oldConfigPath = resolve(dirname(launchPath), old.runtimeConfig);
    const oldConfig = JSON.parse(await readPrivateFile(oldConfigPath));
    if (resolve(dirname(oldConfigPath), oldConfig.stateDirectory) !==
        resolve(dirname(runtimeConfigPath), config.stateDirectory)) {
      throw new Error("Release selection must retain the existing Runtime Config state directory");
    }
    const next = {
      ...old, runtimeConfig: prepareOnly ? oldConfigPath : runtimeConfigPath,
      app: { ...old.app, binary: appBinary, binarySha256: await fileSha256(appBinary) },
      notary: { ...old.notary, binary: notaryBinary, binarySha256: await fileSha256(notaryBinary) },
    };
    const raw = Buffer.from(JSON.stringify(next, null, 2) + "\n");
    const temporary = resolve(dirname(launchPath), ".release-selection-" + randomUUID() + ".json");
    await writeFile(temporary, raw, { mode: 0o600, flag: "wx", flush: true });
    try {
      await verifyConfiguredTestplayRelease({ launchPath: temporary, runtimeConfigPath }, pin);
      if (prepareOnly) {
        // A migration may need the proposed native pair before its new Worker
        // configuration is installed. Keep the prior Runtime Config pointer
        // in this non-launchable candidate; the migration takes the explicit
        // successor Runtime Config and checks its composition again.
        const candidateDigest = createHash("sha256").update(raw).update(configRaw).digest("hex");
        const candidateLaunchPath = resolve(dirname(launchPath), "launch.candidate-" + candidateDigest + ".json");
        try {
          await writeFile(candidateLaunchPath, raw, { mode: 0o600, flag: "wx", flush: true });
        } catch (error) {
          if (error.code !== "EEXIST" || !(await readPrivateFile(candidateLaunchPath)).equals(raw)) throw error;
        }
        return { state: "TESTPLAY_RELEASE_SELECTION_PREPARED", candidateLaunchPath, runtimeConfigPath,
          appSha256: next.app.binarySha256, notarySha256: next.notary.binarySha256 };
      }
      const observe = refresh;
      const installed = await observe(runtimeConfigPath, "--status");
      if (installed.state !== "INSTALLED_READBACK_VERIFIED" ||
          installed.approvedConfigurationSha256 !== config.approvedConfigurationSha256) {
        throw new Error("Release selection requires the matching installed Runtime Config");
      }
      const checked = await observe(runtimeConfigPath, "--check", { launchPath: temporary });
      if (checked.state !== "CHECKED_NO_PUBLICATION" ||
          checked.approvedConfigurationSha256 !== config.approvedConfigurationSha256) {
        throw new Error("Release selection Worker and signing preflight did not pass");
      }
      await verifyConfiguredTestplayRelease({ launchPath: temporary, runtimeConfigPath }, pin);
      await assertTestplayReleaseIdle(launchPath);
      if (!(await readPrivateFile(launchPath)).equals(oldRaw) ||
          !(await readPrivateFile(runtimeConfigPath)).equals(configRaw)) {
        throw new Error("Launch selection or Runtime Config changed during verification");
      }
      if (!raw.equals(oldRaw)) {
        const oldDigest = createHash("sha256").update(oldRaw).digest("hex");
        const backup = resolve(dirname(launchPath), "launch.before-release-" + oldDigest + ".json");
        try {
          await writeFile(backup, oldRaw, { mode: 0o600, flag: "wx", flush: true });
        } catch (error) {
          if (error.code !== "EEXIST" || !(await readPrivateFile(backup)).equals(oldRaw)) throw error;
        }
        await rename(temporary, launchPath);
        const directory = await open(dirname(launchPath), "r");
        try { await directory.sync(); } finally { await directory.close(); }
      }
      await verifyConfiguredTestplayRelease({ launchPath, runtimeConfigPath }, pin);
      return { state: "TESTPLAY_RELEASE_SELECTED", epoch: installed.epoch,
        appSha256: next.app.binarySha256, notarySha256: next.notary.binarySha256 };
    } finally {
      await rm(temporary, { force: true });
    }
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [mode, request, keyPath, workerRecord, appEvidence, notaryEvidence, output, ...extra] = process.argv.slice(2);
    if (mode !== "--sign" || !(request && keyPath && workerRecord && appEvidence && notaryEvidence && output) ||
        extra.length) {
      throw new Error(
        "Usage: pnpm tlsn:runtime-config:composition --sign REQUEST KEY WORKER_RECORD APP_EVIDENCE NOTARY_EVIDENCE OUTPUT",
      );
    }
    const release = JSON.parse(await readPrivateFile(request));
    validateRelease(release, authority);
    const [workerSha256, appSha256, notarySha256] = await Promise.all([
      fileSha256(workerRecord, "base64url"), fileSha256(appEvidence), fileSha256(notaryEvidence),
    ]);
    if (workerSha256 !== release.worker.operator_record_sha256 || appSha256 !== release.app.evidence_sha256 ||
        notarySha256 !== release.notary.evidence_sha256) {
      throw new Error("Release evidence bytes differ from the reviewed composition request");
    }
    assertReleaseEvidenceIdentity(release, ...await Promise.all([workerRecord, appEvidence, notaryEvidence]
      .map(async (path) => JSON.parse(await readPrivateFile(path)))));
    const key = createPrivateKey(await readPrivateFile(keyPath));
    await writeFile(output, signTestplayReleaseComposition(release, key), { mode: 0o600, flag: "wx", flush: true });
    console.log("TESTPLAY_RELEASE_COMPOSITION_SIGNED");
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Release composition signing failed");
    process.exitCode = 1;
  }
}
