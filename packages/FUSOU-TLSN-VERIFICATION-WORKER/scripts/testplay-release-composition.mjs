import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { constants } from "node:fs";
import { open, writeFile } from "node:fs/promises";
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

export function assertTestplayReleaseComposition(releaseContext, proof, pin = authority) {
  if (releaseContext?.deployment_method !== "operator-wrangler-v2") return;
  const checked = verified.get(proof);
  const worker = checked?.worker;
  if (!checked || checked.keyId !== pin.keyId || checked.publicKeySpki !== pin.publicKeySpki ||
      checked.manifestUrl !== pin.manifestUrl || worker.source_sha !== releaseContext.git_commit_sha ||
      worker.wasm_sha256 !== releaseContext.candidate_validation?.worker_wasm_sha256 ||
      worker.operator_record_sha256 !== releaseContext.operator_record_sha256) {
    throw new Error("Worker-only cross-revision evidence requires a matching signed APP/Notary release composition");
  }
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
    const key = createPrivateKey(await readPrivateFile(keyPath));
    await writeFile(output, signTestplayReleaseComposition(release, key), { mode: 0o600, flag: "wx", flush: true });
    console.log("TESTPLAY_RELEASE_COMPOSITION_SIGNED");
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Release composition signing failed");
    process.exitCode = 1;
  }
}
