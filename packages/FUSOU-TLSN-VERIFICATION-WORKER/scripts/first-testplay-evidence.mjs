import { createHash } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import {
  chmod, link, lstat, mkdir, open, readdir, realpath, rm, writeFile,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

const MAX_FILE_BYTES = 32 * 1024 * 1024;
const MAX_CAPTURE_BYTES = 256 * 1024 * 1024;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const MANIFEST_NAME = "preservation-manifest.json";
const RESULT_DELIVERY_DIRECTORY = "results";
const KNOWN_CANDIDATE_FILES = Object.freeze([
  "candidate-manifest.json",
  "candidate-identity.json",
  "capture-provenance.json",
  "consume-receipt.json",
  "device-authentication.json",
  "device-identity.json",
  "metadata.json",
  "possession-proof.json",
  "presentation.bin",
  "result-exact.bin",
  "result.json",
  "runtime-config-envelope.json",
  "runtime-origin-inventory.json",
  "runtime-result-registry-envelope.json",
  "runtime-result-registry.json",
  "runtime-security-registry-set.json",
  "runtime-target-approval.json",
  "runtime-worker-reference.json",
  "session.json",
  "verifier-execution-receipt-header.txt",
  "verifier-execution-receipt.bin",
  "worker-health.json",
  "worker-verification.json",
]);
const KNOWN_CANDIDATE_FILE_SET = new Set(KNOWN_CANDIDATE_FILES);
const REQUIRED_CANDIDATE_FILES = Object.freeze([
  "candidate-manifest.json",
  "candidate-identity.json",
  "capture-provenance.json",
  "consume-receipt.json",
  "device-authentication.json",
  "device-identity.json",
  "metadata.json",
  "possession-proof.json",
  "presentation.bin",
  "result-exact.bin",
  "result.json",
  "runtime-config-envelope.json",
  "runtime-origin-inventory.json",
  "runtime-result-registry-envelope.json",
  "runtime-result-registry.json",
  "runtime-security-registry-set.json",
  "runtime-target-approval.json",
  "runtime-worker-reference.json",
  "session.json",
  "verifier-execution-receipt-header.txt",
  "verifier-execution-receipt.bin",
  "worker-health.json",
  "worker-verification.json",
]);

const sha256 = (bytes, encoding = "hex") =>
  createHash("sha256").update(bytes).digest(encoding);

function assertRunId(runId) {
  if (typeof runId !== "string" || !UUID_V4.test(runId)) {
    throw new Error("Testplay evidence run ID is invalid");
  }
}

function assertPrivate(info, label, directory = false) {
  if ((directory ? !info.isDirectory() : !info.isFile()) ||
      info.isSymbolicLink() || (info.mode & 0o077) !== 0 ||
      (typeof process.getuid === "function" && info.uid !== process.getuid())) {
    throw new Error(`${label} must be an owner-only ${directory ? "directory" : "regular file"}`);
  }
}

async function privateDirectory(pathname, label) {
  const info = await lstat(pathname);
  assertPrivate(info, label, true);
  if (await realpath(pathname) !== pathname) {
    throw new Error(`${label} path must not use symlinks`);
  }
}

async function ensurePrivateDirectory(pathname, label) {
  try {
    await mkdir(pathname, { mode: 0o700 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  await privateDirectory(pathname, label);
}

function launchPaths(launchConfigPath, runId) {
  if (!isAbsolute(launchConfigPath)) {
    throw new Error("Testplay evidence requires an absolute launch config path");
  }
  const launchPath = resolve(launchConfigPath);
  if (basename(launchPath) !== "launch.json" ||
      basename(dirname(launchPath)) !== ".tlsn-testplay") {
    throw new Error("Testplay evidence requires the original .tlsn-testplay/launch.json");
  }
  assertRunId(runId);
  const evidenceRoot = join(dirname(launchPath), "evidence");
  return {
    launchPath,
    configDirectory: dirname(launchPath),
    evidenceRoot,
    evidenceDirectory: join(evidenceRoot, runId),
  };
}

async function readPrivateFile(pathname, label, budget) {
  const before = await lstat(pathname);
  assertPrivate(before, label);
  if (before.size > MAX_FILE_BYTES || before.size > budget.remaining) {
    throw new Error(`${label} exceeds the bounded evidence-copy size`);
  }
  if (!fsConstants.O_NOFOLLOW) {
    throw new Error("The platform does not support no-follow evidence reads");
  }
  const handle = await open(pathname, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino ||
        opened.size !== before.size) {
      throw new Error(`${label} changed while it was being read`);
    }
    const bytes = await handle.readFile();
    if (bytes.length !== before.size || bytes.length > MAX_FILE_BYTES ||
        bytes.length > budget.remaining) {
      throw new Error(`${label} changed or exceeded the bounded evidence-copy size`);
    }
    budget.remaining -= bytes.length;
    return bytes;
  } finally {
    await handle.close();
  }
}

function safePresentationId(value) {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= 128 &&
    /^[A-Za-z0-9_-]+$/u.test(value);
}

function parseCandidateManifest(bytes) {
  try {
    const manifest = JSON.parse(bytes.toString("utf8"));
    if (!manifest || typeof manifest !== "object" || Array.isArray(manifest) ||
        manifest.schema_version !== 2 ||
        manifest.scope !== "fusou-tlsn-human-test-play-candidate" ||
        !manifest.artifacts || typeof manifest.artifacts !== "object" ||
        Array.isArray(manifest.artifacts)) {
      return { status: "UNSUPPORTED_OR_INCOMPLETE", manifest: null };
    }
    const artifactNames = Object.keys(manifest.artifacts);
    if (artifactNames.some((name) => !KNOWN_CANDIDATE_FILE_SET.has(name) ||
        name === "candidate-manifest.json")) {
      throw new Error("Candidate manifest contains an unsupported artifact path");
    }
    return { status: "PARSED", manifest };
  } catch (error) {
    if (error.message === "Candidate manifest contains an unsupported artifact path") throw error;
    return { status: "INVALID", manifest: null };
  }
}

async function verifyDuplicateResultDelivery(directory, candidates, budget) {
  await privateDirectory(directory, "testplay Result delivery directory");
  const expected = new Map();
  for (const candidate of candidates) {
    const file = candidate.files.find((file) => file.name === "result-exact.bin");
    if (file) {
      // The APP names the delivery using hex_identifier(result.sha256()).
      const name = `${sha256(Buffer.from(file.sha256, "hex"))}.json`;
      expected.set(name, candidate.sourceFiles.get(file.name));
    }
  }
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isFile() || entry.isSymbolicLink() || !/^[a-f0-9]{64}\.json$/u.test(entry.name)) {
      throw new Error("Testplay Result delivery contains an unsafe or unsupported file");
    }
    const counterpart = expected.get(entry.name);
    if (!counterpart) throw new Error("Testplay Result delivery has no matching candidate");
    const delivered = await readPrivateFile(join(directory, entry.name), "testplay delivered Result", budget);
    if (!delivered.equals(counterpart)) throw new Error("Testplay Result delivery differs from its candidate");
  }
}

async function collectCandidateInventory(profileDirectory) {
  if (!isAbsolute(profileDirectory)) {
    throw new Error("Testplay evidence source profile must be an absolute path");
  }
  const profilePath = resolve(profileDirectory);
  await privateDirectory(profilePath, "testplay source profile");
  const artifactRoot = join(profilePath, "tlsn-artifacts");
  const rootInfo = await lstat(artifactRoot).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!rootInfo) return [];
  assertPrivate(rootInfo, "testplay candidate root", true);
  if (await realpath(artifactRoot) !== artifactRoot) {
    throw new Error("Testplay candidate root path must not use symlinks");
  }
  const candidateEntries = await readdir(artifactRoot, { withFileTypes: true });
  if (!candidateEntries.length) return [];

  const budget = { remaining: MAX_CAPTURE_BYTES };
  const candidates = [];
  const hasResultDelivery = candidateEntries.some((entry) => entry.name === RESULT_DELIVERY_DIRECTORY);
  for (const entry of candidateEntries.sort((left, right) => left.name.localeCompare(right.name))) {
    if (entry.name === RESULT_DELIVERY_DIRECTORY) continue;
    if (!entry.isDirectory() || entry.isSymbolicLink() || !safePresentationId(entry.name)) {
      throw new Error("Testplay candidate root contains an unsafe capture entry");
    }
    const candidateDirectory = join(artifactRoot, entry.name);
    await privateDirectory(candidateDirectory, "testplay candidate directory");
    const sourceEntries = await readdir(candidateDirectory, { withFileTypes: true });
    const sourceNames = new Set();
    for (const sourceEntry of sourceEntries) {
      if (sourceEntry.isSymbolicLink() || !sourceEntry.isFile() ||
          !KNOWN_CANDIDATE_FILE_SET.has(sourceEntry.name)) {
        throw new Error("Testplay candidate contains an unsafe or unsupported file");
      }
      sourceNames.add(sourceEntry.name);
    }

    const sourceFiles = new Map();
    if (sourceNames.has("candidate-manifest.json")) {
      const bytes = await readPrivateFile(
        join(candidateDirectory, "candidate-manifest.json"),
        "candidate manifest",
        budget,
      );
      sourceFiles.set("candidate-manifest.json", bytes);
    }
    const parsedCandidate = sourceFiles.has("candidate-manifest.json")
      ? parseCandidateManifest(sourceFiles.get("candidate-manifest.json"))
      : { status: "MISSING", manifest: null };
    for (const name of KNOWN_CANDIDATE_FILES) {
      if (name === "candidate-manifest.json" || !sourceNames.has(name)) continue;
      sourceFiles.set(name, await readPrivateFile(
        join(candidateDirectory, name),
        `candidate artifact ${name}`,
        budget,
      ));
    }

    const descriptors = parsedCandidate.manifest?.artifacts ?? {};
    const files = [...sourceFiles.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([name, bytes]) => {
        const descriptor = name === "candidate-manifest.json" ? null : descriptors[name];
        const descriptorSha256 = typeof descriptor?.sha256 === "string"
          ? descriptor.sha256
          : null;
        const descriptorMatches = name === "candidate-manifest.json"
          ? null
          : Number.isSafeInteger(descriptor?.size_bytes) &&
            descriptor.size_bytes === bytes.length &&
            descriptorSha256 === sha256(bytes, "base64url");
        return {
          name,
          sizeBytes: bytes.length,
          sha256: sha256(bytes),
          sourceManifestDescriptorSha256: descriptorSha256,
          sourceManifestDescriptorMatches: descriptorMatches,
        };
      });
    const presentArtifacts = new Set(files.map((file) => file.name));
    const declaredArtifacts = new Set(Object.keys(descriptors));
    candidates.push({
      presentationId: entry.name,
      candidateManifestStatus: parsedCandidate.status,
      candidateStatus: parsedCandidate.manifest?.candidate_status ?? null,
      executionReceiptStatus:
        parsedCandidate.manifest?.verifier_execution_receipt_status ?? null,
      missingRequiredFiles: REQUIRED_CANDIDATE_FILES.filter((name) => !presentArtifacts.has(name)),
      unlistedFiles: files
        .filter((file) => file.name !== "candidate-manifest.json" && !declaredArtifacts.has(file.name))
        .map((file) => file.name),
      files,
      sourceFiles,
    });
  }
  if (hasResultDelivery) {
    await verifyDuplicateResultDelivery(join(artifactRoot, RESULT_DELIVERY_DIRECTORY), candidates, budget);
  }
  return candidates;
}

function serializableCandidates(candidates) {
  return candidates.map(({ sourceFiles: _sourceFiles, ...candidate }) => candidate);
}

async function existingPrivateFile(pathname, label, optional = false) {
  const info = await lstat(pathname).catch((error) => {
    if (optional && error.code === "ENOENT") return null;
    throw error;
  });
  if (info) assertPrivate(info, label);
  return info;
}

async function readBackMatches(pathname, expectedBytes, label) {
  const budget = { remaining: MAX_FILE_BYTES };
  const actual = await readPrivateFile(pathname, label, budget);
  if (actual.length !== expectedBytes.length || sha256(actual) !== sha256(expectedBytes)) {
    throw new Error(`${label} read-back differs from the original candidate bytes`);
  }
}

function partialFileName(name) {
  return `.${name}.partial`;
}

async function verifyFinalAndRemoveMatchingPartial(pathname, bytes, label) {
  const temporary = join(dirname(pathname), partialFileName(basename(pathname)));
  const targetInfo = await existingPrivateFile(pathname, label, true);
  const temporaryInfo = await existingPrivateFile(temporary, `${label} partial copy`, true);
  if (!targetInfo) {
    if (temporaryInfo) {
      throw new Error(`${label} partial copy has no finalized destination to verify`);
    }
    return false;
  }
  await readBackMatches(pathname, bytes, label);
  if (temporaryInfo) {
    await readBackMatches(temporary, bytes, `${label} partial copy`);
    await rm(temporary);
    await readBackMatches(pathname, bytes, label);
  }
  return true;
}

async function writeWithoutOverwrite(pathname, bytes, label, writeFileImpl) {
  const temporary = join(dirname(pathname), partialFileName(basename(pathname)));
  if (await verifyFinalAndRemoveMatchingPartial(pathname, bytes, label)) return;
  await writeFileImpl(temporary, bytes, { flag: "wx", mode: 0o600 });
  await chmod(temporary, 0o600);
  await readBackMatches(temporary, bytes, `${label} staged copy`);
  try {
    await link(temporary, pathname);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  if (!await verifyFinalAndRemoveMatchingPartial(pathname, bytes, label)) {
    throw new Error(`${label} was not finalized`);
  }
}

async function ensureOutputLayout(evidenceDirectory, candidates) {
  await ensurePrivateDirectory(evidenceDirectory, "testplay evidence run directory");
  const expectedCandidates = new Set(candidates.map((candidate) => candidate.presentationId));
  const rootEntries = await readdir(evidenceDirectory, { withFileTypes: true });
  for (const entry of rootEntries) {
    if (entry.name === MANIFEST_NAME || entry.name === partialFileName(MANIFEST_NAME)) {
      if (!entry.isFile() || entry.isSymbolicLink()) {
        throw new Error("Testplay evidence directory contains an unsafe manifest entry");
      }
      continue;
    }
    if (!expectedCandidates.has(entry.name) || !entry.isDirectory() || entry.isSymbolicLink()) {
      throw new Error("Testplay evidence directory contains an unexpected capture entry");
    }
  }
  for (const candidate of candidates) {
    const directory = join(evidenceDirectory, candidate.presentationId);
    try {
      await mkdir(directory, { mode: 0o700 });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    await ensurePrivateDirectory(directory, "preserved testplay candidate directory");
    const expectedFiles = new Set(candidate.files.map((file) => file.name));
    const expectedEntries = new Set([
      ...expectedFiles,
      ...[...expectedFiles].map(partialFileName),
    ]);
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (!entry.isFile() || entry.isSymbolicLink() || !expectedEntries.has(entry.name)) {
        throw new Error("Preserved testplay candidate contains an unexpected file");
      }
    }
  }
}

function preservationManifest(runId, candidates) {
  return {
    schemaVersion: 1,
    runId,
    preservedAt: new Date().toISOString(),
    preservationStatus: "PRESERVED_UNVERIFIED",
    candidateCount: candidates.length,
    candidates: serializableCandidates(candidates),
  };
}

function candidateSummariesMatch(actual, expected) {
  return JSON.stringify(serializableCandidates(actual)) ===
    JSON.stringify(serializableCandidates(expected));
}

function parsePreservationManifest(manifestBytes, runId) {
  let manifest;
  try {
    manifest = JSON.parse(manifestBytes.toString("utf8"));
  } catch {
    throw new Error("Testplay evidence preservation manifest is invalid");
  }
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest) ||
      manifest.schemaVersion !== 1 || manifest.runId !== runId ||
      manifest.preservationStatus !== "PRESERVED_UNVERIFIED" ||
      !Array.isArray(manifest.candidates) ||
      manifest.candidates.length === 0 ||
      manifest.candidateCount !== manifest.candidates.length) {
    throw new Error("Testplay evidence preservation manifest does not match this run");
  }
  return manifest;
}

async function recoverFinalizedEvidencePartials(paths, runId, sourceCandidates, profileDirectory) {
  await privateDirectory(paths.configDirectory, "testplay configuration directory");
  await privateDirectory(paths.evidenceRoot, "testplay evidence root");
  await privateDirectory(paths.evidenceDirectory, "testplay evidence run directory");

  const manifestPath = join(paths.evidenceDirectory, MANIFEST_NAME);
  const manifestBytes = await readPrivateFile(
    manifestPath,
    "testplay evidence preservation manifest",
    { remaining: MAX_FILE_BYTES },
  );
  const manifest = parsePreservationManifest(manifestBytes, runId);
  if (!candidateSummariesMatch(manifest.candidates, sourceCandidates)) {
    throw new Error("Preserved evidence differs from the current source candidates");
  }

  const partialsToRemove = [];
  const expectedRootNames = new Set([
    MANIFEST_NAME,
    partialFileName(MANIFEST_NAME),
    ...sourceCandidates.map((candidate) => candidate.presentationId),
  ]);
  for (const entry of await readdir(paths.evidenceDirectory, { withFileTypes: true })) {
    if (entry.name === "independent" && !entry.isSymbolicLink() && entry.isDirectory()) {
      await privateDirectory(join(paths.evidenceDirectory, entry.name), "independent testplay evidence directory");
      expectedRootNames.add(entry.name);
      continue;
    }
    if (!expectedRootNames.has(entry.name) || entry.isSymbolicLink() ||
        (entry.name === MANIFEST_NAME || entry.name === partialFileName(MANIFEST_NAME)
          ? !entry.isFile()
          : !entry.isDirectory())) {
      throw new Error("Testplay evidence run directory has missing or unexpected entries");
    }
  }

  const manifestPartialPath = join(
    paths.evidenceDirectory,
    partialFileName(MANIFEST_NAME),
  );
  if (await existingPrivateFile(
    manifestPartialPath,
    "testplay evidence preservation manifest partial copy",
    true,
  )) {
    await readBackMatches(
      manifestPartialPath,
      manifestBytes,
      "testplay evidence preservation manifest partial copy",
    );
    partialsToRemove.push(manifestPartialPath);
  }

  for (const candidate of sourceCandidates) {
    const directory = join(paths.evidenceDirectory, candidate.presentationId);
    await privateDirectory(directory, "preserved testplay candidate directory");
    const expectedFiles = new Set(candidate.files.map((file) => file.name));
    const expectedEntries = new Set([
      ...expectedFiles,
      ...[...expectedFiles].map(partialFileName),
    ]);
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (!expectedEntries.has(entry.name) || entry.isSymbolicLink() || !entry.isFile()) {
        throw new Error("Preserved testplay candidate contains an unexpected file");
      }
    }

    for (const file of candidate.files) {
      const sourceBytes = candidate.sourceFiles.get(file.name);
      const finalPath = join(directory, file.name);
      if (!await existingPrivateFile(
        finalPath,
        `preserved candidate artifact ${file.name}`,
        true,
      )) {
        throw new Error(`Preserved candidate artifact has no finalized destination: ${file.name}`);
      }
      await readBackMatches(
        finalPath,
        sourceBytes,
        `preserved candidate artifact ${file.name}`,
      );

      const partialPath = join(directory, partialFileName(file.name));
      if (await existingPrivateFile(
        partialPath,
        `preserved candidate artifact ${file.name} partial copy`,
        true,
      )) {
        await readBackMatches(
          partialPath,
          sourceBytes,
          `preserved candidate artifact ${file.name} partial copy`,
        );
        partialsToRemove.push(partialPath);
      }
    }
  }

  for (const pathname of partialsToRemove) await rm(pathname);
  return verifyPersistedTestplayEvidence({
    launchConfigPath: paths.launchPath,
    runId,
    profileDirectory,
  });
}

export async function verifyPersistedTestplayEvidence({
  launchConfigPath,
  runId,
  profileDirectory,
  allowEmptySource = false,
} = {}) {
  const paths = launchPaths(launchConfigPath, runId);
  await privateDirectory(paths.configDirectory, "testplay configuration directory");
  const configInfo = await lstat(paths.launchPath);
  assertPrivate(configInfo, "testplay launch config");
  if (allowEmptySource && profileDirectory && (await collectCandidateInventory(profileDirectory)).length === 0) {
    return null;
  }
  await privateDirectory(paths.evidenceRoot, "testplay evidence root");
  await privateDirectory(paths.evidenceDirectory, "testplay evidence run directory");
  const manifestInfo = await existingPrivateFile(
    join(paths.evidenceDirectory, MANIFEST_NAME),
    "testplay evidence preservation manifest",
  );
  const manifestBytes = await readPrivateFile(
    join(paths.evidenceDirectory, MANIFEST_NAME),
    "testplay evidence preservation manifest",
    { remaining: MAX_FILE_BYTES },
  );
  const manifest = parsePreservationManifest(manifestBytes, runId);
  const expectedRootNames = new Set([MANIFEST_NAME]);
  const seenPresentationIds = new Set();
  const budget = { remaining: MAX_CAPTURE_BYTES };
  const independentPath = join(paths.evidenceDirectory, "independent");
  const independentInfo = await lstat(independentPath).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (independentInfo) {
    await privateDirectory(independentPath, "independent testplay evidence directory");
    expectedRootNames.add("independent");
  }
  for (const candidate of manifest.candidates) {
    if (!safePresentationId(candidate.presentationId) || seenPresentationIds.has(candidate.presentationId) ||
        !Array.isArray(candidate.files) || candidate.files.length === 0) {
      throw new Error("Testplay evidence manifest contains an unsafe capture entry");
    }
    seenPresentationIds.add(candidate.presentationId);
    expectedRootNames.add(candidate.presentationId);
    const candidateDirectory = join(paths.evidenceDirectory, candidate.presentationId);
    await privateDirectory(candidateDirectory, "preserved testplay candidate directory");
    const expectedFileNames = new Set();
    for (const file of candidate.files) {
      if (!KNOWN_CANDIDATE_FILE_SET.has(file.name) ||
          expectedFileNames.has(file.name) ||
          !Number.isSafeInteger(file.sizeBytes) || file.sizeBytes < 0 ||
          !/^[a-f0-9]{64}$/u.test(file.sha256)) {
        throw new Error("Testplay evidence manifest contains an invalid file descriptor");
      }
      expectedFileNames.add(file.name);
      const bytes = await readPrivateFile(
        join(candidateDirectory, file.name),
        `preserved candidate artifact ${file.name}`,
        budget,
      );
      if (bytes.length !== file.sizeBytes || sha256(bytes) !== file.sha256) {
        throw new Error(`Preserved candidate artifact read-back mismatch: ${file.name}`);
      }
    }
    const actualFileNames = (await readdir(candidateDirectory)).sort();
    if (JSON.stringify(actualFileNames) !== JSON.stringify([...expectedFileNames].sort())) {
      throw new Error("Preserved testplay candidate has missing or unexpected files");
    }
  }
  const actualRootNames = (await readdir(paths.evidenceDirectory)).sort();
  if (JSON.stringify(actualRootNames) !== JSON.stringify([...expectedRootNames].sort())) {
    throw new Error("Testplay evidence run directory has missing or unexpected entries");
  }
  if (profileDirectory) {
    const sourceCandidates = await collectCandidateInventory(profileDirectory);
    if (!candidateSummariesMatch(manifest.candidates, sourceCandidates)) {
      throw new Error("Preserved evidence differs from the current source candidates");
    }
  }
  return {
    state: "TESTPLAY_EVIDENCE_READBACK_VERIFIED",
    runId,
    candidateCount: manifest.candidateCount,
    manifestSha256: sha256(manifestBytes),
    manifestMode: manifestInfo.mode & 0o777,
  };
}

export async function persistTestplayEvidence({
  launchConfigPath,
  profileDirectory,
  runId,
  writeFileImpl = writeFile,
} = {}) {
  const paths = launchPaths(launchConfigPath, runId);
  await privateDirectory(paths.configDirectory, "testplay configuration directory");
  const configInfo = await lstat(paths.launchPath);
  assertPrivate(configInfo, "testplay launch config");
  const candidates = await collectCandidateInventory(profileDirectory);
  if (!candidates.length) {
    const existing = await lstat(paths.evidenceDirectory).catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!existing) return { state: "NO_CANDIDATE_ARTIFACTS", runId, candidateCount: 0 };
    const verified = await verifyPersistedTestplayEvidence({ launchConfigPath, runId });
    return { ...verified, state: "TESTPLAY_EVIDENCE_ALREADY_PRESERVED" };
  }

  try {
    await mkdir(paths.evidenceRoot, { mode: 0o700 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  await privateDirectory(paths.evidenceRoot, "testplay evidence root");
  try {
    await mkdir(paths.evidenceDirectory, { mode: 0o700 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  const existingManifest = await lstat(join(paths.evidenceDirectory, MANIFEST_NAME))
    .catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
  if (existingManifest) {
      const readback = await recoverFinalizedEvidencePartials(
        paths,
        runId,
        candidates,
        profileDirectory,
      );
    return { ...readback, state: "TESTPLAY_EVIDENCE_ALREADY_PRESERVED" };
  }
  await ensureOutputLayout(paths.evidenceDirectory, candidates);

  for (const candidate of candidates) {
    const destinationDirectory = join(paths.evidenceDirectory, candidate.presentationId);
    for (const file of candidate.files) {
      const sourceBytes = candidate.sourceFiles.get(file.name);
      const destinationPath = join(destinationDirectory, file.name);
      await writeWithoutOverwrite(
        destinationPath,
        sourceBytes,
        `preserved candidate artifact ${file.name}`,
        writeFileImpl,
      );
    }
  }

  const expectedManifest = preservationManifest(runId, candidates);
  const manifestBytes = Buffer.from(`${JSON.stringify(expectedManifest, null, 2)}\n`);
  await writeWithoutOverwrite(
    join(paths.evidenceDirectory, MANIFEST_NAME),
    manifestBytes,
    "testplay evidence preservation manifest",
    writeFileImpl,
  );
  const readback = await verifyPersistedTestplayEvidence({
    launchConfigPath,
    runId,
    profileDirectory,
  });
  return {
    ...readback,
    state: "TESTPLAY_EVIDENCE_PRESERVED_UNVERIFIED",
  };
}

export const testplayEvidenceFiles = Object.freeze({
  known: KNOWN_CANDIDATE_FILES,
  requiredForIndependentVerification: REQUIRED_CANDIDATE_FILES,
});
