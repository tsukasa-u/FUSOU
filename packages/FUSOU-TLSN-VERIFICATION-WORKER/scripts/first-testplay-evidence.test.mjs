import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  persistTestplayEvidence,
  testplayEvidenceFiles,
  verifyPersistedTestplayEvidence,
} from "./first-testplay-evidence.mjs";

const runId = "00000000-0000-4000-8000-000000000501";
const hash = (bytes, encoding = "hex") =>
  createHash("sha256").update(bytes).digest(encoding);

async function createEvidenceFixture(t, candidateOptions = []) {
  const root = await mkdtemp(join(tmpdir(), "fusou-testplay-evidence-"));
  await chmod(root, 0o700);
  const configDirectory = join(root, ".tlsn-testplay");
  await mkdir(configDirectory, { mode: 0o700 });
  const launchConfigPath = join(configDirectory, "launch.json");
  await writeFile(launchConfigPath, '{"schemaVersion":1}\n', { mode: 0o600 });
  const profileDirectory = join(root, "isolated-profile");
  await mkdir(profileDirectory, { mode: 0o700 });
  const artifactRoot = join(profileDirectory, "tlsn-artifacts");
  await mkdir(artifactRoot, { mode: 0o700 });
  const sources = new Map();
  for (const { id, missingReceipt = false } of candidateOptions) {
    const candidateDirectory = join(artifactRoot, id);
    await mkdir(candidateDirectory, { mode: 0o700 });
    const artifacts = new Map();
    for (const name of testplayEvidenceFiles.requiredForIndependentVerification) {
      if (name === "candidate-manifest.json" ||
          (missingReceipt && name.startsWith("verifier-execution-receipt"))) {
        continue;
      }
      const bytes = Buffer.from(`synthetic ${id} ${name}`);
      artifacts.set(name, bytes);
      await writeFile(join(candidateDirectory, name), bytes, { mode: 0o600 });
    }
    const manifest = {
      schema_version: 2,
      scope: "fusou-tlsn-human-test-play-candidate",
      candidate_status: missingReceipt
        ? "INCOMPLETE_MISSING_EXECUTION_RECEIPT"
        : "CAPTURED_PENDING_OFFLINE_VERIFICATION",
      verifier_execution_receipt_status: missingReceipt ? "MISSING" : "CAPTURED",
      artifacts: Object.fromEntries([...artifacts].map(([name, bytes]) => [
        name,
        { size_bytes: bytes.length, sha256: hash(bytes, "base64url") },
      ])),
    };
    const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
    artifacts.set("candidate-manifest.json", manifestBytes);
    await writeFile(join(candidateDirectory, "candidate-manifest.json"), manifestBytes, {
      mode: 0o600,
    });
    sources.set(id, artifacts);
  }
  t.after(() => rm(root, { recursive: true, force: true }));
  return {
    root,
    configDirectory,
    launchConfigPath,
    profileDirectory,
    artifactRoot,
    sources,
  };
}

async function createFinalizedDestinationWithPartial(fixture, candidateId, name, partialBytes) {
  const directory = join(fixture.configDirectory, "evidence", runId, candidateId);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const sourceBytes = fixture.sources.get(candidateId).get(name);
  const finalPath = join(directory, name);
  const partialPath = join(directory, `.${name}.partial`);
  await writeFile(finalPath, sourceBytes, { mode: 0o600 });
  await writeFile(partialPath, partialBytes ?? sourceBytes, { mode: 0o600 });
  return { directory, finalPath, partialPath, sourceBytes };
}

test("persists separate candidates and reads exact bytes after profile removal", async (t) => {
  const fixture = await createEvidenceFixture(t, [
    { id: "capture-one" },
    { id: "capture-two", missingReceipt: true },
  ]);
  const result = await persistTestplayEvidence({
    launchConfigPath: fixture.launchConfigPath,
    profileDirectory: fixture.profileDirectory,
    runId,
  });
  assert.equal(result.state, "TESTPLAY_EVIDENCE_PRESERVED_UNVERIFIED");
  assert.equal(result.candidateCount, 2);

  const evidenceDirectory = join(fixture.configDirectory, "evidence", runId);
  const manifest = JSON.parse(await readFile(join(evidenceDirectory, "preservation-manifest.json"), "utf8"));
  assert.equal(manifest.preservationStatus, "PRESERVED_UNVERIFIED");
  assert.deepEqual(manifest.candidates.map((candidate) => candidate.presentationId), [
    "capture-one", "capture-two",
  ]);
  assert.equal(manifest.candidates[1].candidateStatus, "INCOMPLETE_MISSING_EXECUTION_RECEIPT");
  assert.ok(manifest.candidates[1].missingRequiredFiles.includes("verifier-execution-receipt.bin"));
  assert.ok(manifest.candidates[1].missingRequiredFiles.includes("verifier-execution-receipt-header.txt"));
  assert.deepEqual(
    (await readdir(evidenceDirectory)).sort(),
    ["capture-one", "capture-two", "preservation-manifest.json"],
  );
  for (const [candidateId, files] of fixture.sources) {
    for (const name of [
      "presentation.bin",
      "result-exact.bin",
      "consume-receipt.json",
      "session.json",
      "candidate-manifest.json",
    ]) {
      const saved = await readFile(join(evidenceDirectory, candidateId, name));
      const original = files.get(name);
      assert.equal(saved.length, original.length);
      assert.equal(hash(saved), hash(original));
      assert.equal((await stat(join(evidenceDirectory, candidateId, name))).mode & 0o777, 0o600);
    }
  }

  await rm(fixture.profileDirectory, { recursive: true });
  const readback = await verifyPersistedTestplayEvidence({
    launchConfigPath: fixture.launchConfigPath,
    runId,
  });
  assert.equal(readback.state, "TESTPLAY_EVIDENCE_READBACK_VERIFIED");
  assert.equal(readback.candidateCount, 2);
});

test("preserves the candidate without copying its duplicate APP Result delivery", async (t) => {
  const fixture = await createEvidenceFixture(t, [{ id: "capture-with-delivery" }]);
  const delivered = fixture.sources.get("capture-with-delivery").get("result-exact.bin");
  const deliveryDir = join(fixture.artifactRoot, "results");
  await mkdir(deliveryDir, { mode: 0o700 });
  const name = `${hash(Buffer.from(hash(delivered), "hex"))}.json`;
  await writeFile(join(deliveryDir, name), delivered, { mode: 0o600 });

  const result = await persistTestplayEvidence({
    launchConfigPath: fixture.launchConfigPath, profileDirectory: fixture.profileDirectory, runId,
  });
  assert.equal(result.candidateCount, 1);
  const evidence = join(fixture.configDirectory, "evidence", runId);
  assert.deepEqual((await readdir(evidence)).sort(), ["capture-with-delivery", "preservation-manifest.json"]);
  assert.deepEqual(await readFile(join(evidence, "capture-with-delivery", "result-exact.bin")), delivered);
  await rm(fixture.profileDirectory, { recursive: true });
  const readback = await verifyPersistedTestplayEvidence({ launchConfigPath: fixture.launchConfigPath, runId });
  assert.equal(readback.state, "TESTPLAY_EVIDENCE_READBACK_VERIFIED");
  assert.equal(readback.manifestSha256, result.manifestSha256);
});

test("rejects unsafe, unmatched, or changed APP Result delivery before preserving or removing anything", async (t) => {
  const checks = [
    { state: "symlink", error: /testplay Result delivery directory/u },
    { state: "unmatched", error: /no matching candidate/u },
    { state: "changed", error: /differs from its candidate/u },
  ];
  for (const { state, error } of checks) {
    await t.test(state, async (t) => {
      const fixture = await createEvidenceFixture(t, [{ id: "capture-with-delivery" }]);
      const expected = fixture.sources.get("capture-with-delivery").get("result-exact.bin");
      const deliveryDir = join(fixture.artifactRoot, "results");
      if (state === "symlink") {
        await symlink(fixture.root, deliveryDir);
      } else {
        await mkdir(deliveryDir, { mode: 0o700 });
        const changed = Buffer.from("different synthetic delivered Result");
        const named = state === "unmatched" ? changed : expected;
        await writeFile(join(deliveryDir, `${hash(Buffer.from(hash(named), "hex"))}.json`), changed, { mode: 0o600 });
      }
      await assert.rejects(persistTestplayEvidence({
        launchConfigPath: fixture.launchConfigPath, profileDirectory: fixture.profileDirectory, runId,
      }), error);
      assert.equal((await lstat(deliveryDir)).isSymbolicLink(), state === "symlink");
      await assert.rejects(stat(join(fixture.configDirectory, "evidence", runId)), { code: "ENOENT" });
    });
  }
});

test("zero-candidate END cleanup does not create an evidence directory", async (t) => {
  const fixture = await createEvidenceFixture(t);
  await mkdir(join(fixture.artifactRoot, "results"), { mode: 0o700 });
  assert.equal(await verifyPersistedTestplayEvidence({
    launchConfigPath: fixture.launchConfigPath, profileDirectory: fixture.profileDirectory,
    runId, allowEmptySource: true,
  }), null);
  const result = await persistTestplayEvidence({
    launchConfigPath: fixture.launchConfigPath,
    profileDirectory: fixture.profileDirectory,
    runId,
  });
  assert.deepEqual(result, {
    state: "NO_CANDIDATE_ARTIFACTS",
    runId,
    candidateCount: 0,
  });
  await assert.rejects(stat(join(fixture.configDirectory, "evidence")), { code: "ENOENT" });
});

test("an orphaned partial write remains incomplete and is not deleted or overwritten", async (t) => {
  const fixture = await createEvidenceFixture(t, [{ id: "capture-retry" }]);
  let failed = false;
  let partialPath;
  await assert.rejects(
    persistTestplayEvidence({
      launchConfigPath: fixture.launchConfigPath,
      profileDirectory: fixture.profileDirectory,
      runId,
      async writeFileImpl(pathname, bytes, options) {
        if (!failed && pathname.endsWith(".presentation.bin.partial")) {
          failed = true;
          partialPath = pathname;
          await writeFile(pathname, bytes.subarray(0, Math.max(1, Math.floor(bytes.length / 2))), options);
          throw new Error("synthetic interrupted evidence write");
        }
        return writeFile(pathname, bytes, options);
      },
    }),
    /synthetic interrupted evidence write/u,
  );
  assert.equal(failed, true);
  const incompletePartial = await readFile(partialPath);
  const presentationPath = join(fixture.artifactRoot, "capture-retry", "presentation.bin");
  await assert.rejects(
    persistTestplayEvidence({
      launchConfigPath: fixture.launchConfigPath,
      profileDirectory: fixture.profileDirectory,
      runId,
    }),
    /partial copy has no finalized destination/u,
  );
  assert.deepEqual(await readFile(partialPath), incompletePartial);
  assert.ok(await stat(presentationPath));
  assert.rejects(
    stat(join(fixture.configDirectory, "evidence", runId, "capture-retry", "presentation.bin")),
    { code: "ENOENT" },
  );
  await assert.rejects(
    stat(join(fixture.configDirectory, "evidence", runId, "preservation-manifest.json")),
    { code: "ENOENT" },
  );
});

test("resumes a finalized candidate file with its matching partial and preserves source bytes", async (t) => {
  const fixture = await createEvidenceFixture(t, [{ id: "capture-link-retry" }]);
  const partial = await createFinalizedDestinationWithPartial(
    fixture,
    "capture-link-retry",
    "presentation.bin",
  );
  const resumed = await persistTestplayEvidence({
    launchConfigPath: fixture.launchConfigPath,
    profileDirectory: fixture.profileDirectory,
    runId,
  });
  assert.equal(resumed.state, "TESTPLAY_EVIDENCE_PRESERVED_UNVERIFIED");
  assert.equal(resumed.candidateCount, 1);
  assert.deepEqual(await readFile(partial.finalPath), partial.sourceBytes);
  await assert.rejects(lstat(partial.partialPath), { code: "ENOENT" });
  assert.deepEqual(
    await readFile(join(partial.directory, "candidate-manifest.json")),
    fixture.sources.get("capture-link-retry").get("candidate-manifest.json"),
  );
  assert.equal((await verifyPersistedTestplayEvidence({
    launchConfigPath: fixture.launchConfigPath,
    runId,
    profileDirectory: fixture.profileDirectory,
  })).state, "TESTPLAY_EVIDENCE_READBACK_VERIFIED");
});

test("resumes an exact preservation-manifest partial without regenerating the manifest", async (t) => {
  const fixture = await createEvidenceFixture(t, [{ id: "capture-ledger-retry" }]);
  const initial = await persistTestplayEvidence({
    launchConfigPath: fixture.launchConfigPath,
    profileDirectory: fixture.profileDirectory,
    runId,
  });
  const evidenceDirectory = join(fixture.configDirectory, "evidence", runId);
  const manifestPath = join(evidenceDirectory, "preservation-manifest.json");
  const originalManifest = await readFile(manifestPath);
  const partialPath = join(evidenceDirectory, ".preservation-manifest.json.partial");
  await writeFile(partialPath, originalManifest, { mode: 0o600 });

  const resumed = await persistTestplayEvidence({
    launchConfigPath: fixture.launchConfigPath,
    profileDirectory: fixture.profileDirectory,
    runId,
  });
  assert.equal(resumed.state, "TESTPLAY_EVIDENCE_ALREADY_PRESERVED");
  assert.equal(resumed.manifestSha256, initial.manifestSha256);
  assert.deepEqual(await readFile(manifestPath), originalManifest);
  await assert.rejects(lstat(partialPath), { code: "ENOENT" });
});

test("does not recover ledger partials when the run ID or recorded source files differ", async (t) => {
  const cases = [
    {
      expectedError: /preservation manifest does not match this run/u,
      mutate(manifest) { manifest.runId = "00000000-0000-4000-8000-000000000502"; },
    },
    {
      expectedError: /differs from the current source candidates/u,
      mutate(manifest) { manifest.candidates[0].files[0].sha256 = "f".repeat(64); },
    },
  ];
  for (const [index, scenario] of cases.entries()) {
    const fixture = await createEvidenceFixture(t, [{ id: `capture-ledger-${index}` }]);
    await persistTestplayEvidence({
      launchConfigPath: fixture.launchConfigPath,
      profileDirectory: fixture.profileDirectory,
      runId,
    });
    const manifestPath = join(fixture.configDirectory, "evidence", runId, "preservation-manifest.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    scenario.mutate(manifest);
    const alteredBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
    const partialPath = join(fixture.configDirectory, "evidence", runId, ".preservation-manifest.json.partial");
    await writeFile(manifestPath, alteredBytes, { mode: 0o600 });
    await writeFile(partialPath, alteredBytes, { mode: 0o600 });

    await assert.rejects(
      persistTestplayEvidence({
        launchConfigPath: fixture.launchConfigPath,
        profileDirectory: fixture.profileDirectory,
        runId,
      }),
      scenario.expectedError,
    );
    assert.deepEqual(await readFile(manifestPath), alteredBytes);
    assert.deepEqual(await readFile(partialPath), alteredBytes);
    assert.ok(await stat(join(fixture.artifactRoot, `capture-ledger-${index}`, "presentation.bin")));
  }
});

test("rejects mismatched, symlinked, orphaned, and unknown partial files without deleting them", async (t) => {
  const mismatchFixture = await createEvidenceFixture(t, [{ id: "capture-mismatch" }]);
  const mismatchedBytes = Buffer.from("different partial bytes");
  const mismatch = await createFinalizedDestinationWithPartial(
    mismatchFixture,
    "capture-mismatch",
    "presentation.bin",
    mismatchedBytes,
  );
  await assert.rejects(
    persistTestplayEvidence({
      launchConfigPath: mismatchFixture.launchConfigPath,
      profileDirectory: mismatchFixture.profileDirectory,
      runId,
    }),
    /partial copy read-back differs/u,
  );
  assert.deepEqual(await readFile(mismatch.finalPath), mismatch.sourceBytes);
  assert.deepEqual(await readFile(mismatch.partialPath), mismatchedBytes);
  assert.deepEqual(
    await readFile(join(mismatchFixture.artifactRoot, "capture-mismatch", "presentation.bin")),
    mismatch.sourceBytes,
  );

  const symlinkFixture = await createEvidenceFixture(t, [{ id: "capture-symlink" }]);
  const symlinked = await createFinalizedDestinationWithPartial(
    symlinkFixture,
    "capture-symlink",
    "presentation.bin",
  );
  const outsidePath = join(symlinkFixture.root, "outside.bin");
  await rm(symlinked.partialPath);
  await writeFile(outsidePath, "outside", { mode: 0o600 });
  await symlink(outsidePath, symlinked.partialPath);
  await assert.rejects(
    persistTestplayEvidence({
      launchConfigPath: symlinkFixture.launchConfigPath,
      profileDirectory: symlinkFixture.profileDirectory,
      runId,
    }),
    /unexpected file/u,
  );
  assert.equal((await lstat(symlinked.partialPath)).isSymbolicLink(), true);
  assert.equal(await readFile(outsidePath, "utf8"), "outside");
  assert.deepEqual(await readFile(symlinked.finalPath), symlinked.sourceBytes);

  const orphanFixture = await createEvidenceFixture(t, [{ id: "capture-orphan" }]);
  const orphanDirectory = join(orphanFixture.configDirectory, "evidence", runId, "capture-orphan");
  await mkdir(orphanDirectory, { recursive: true, mode: 0o700 });
  const orphanSource = orphanFixture.sources.get("capture-orphan").get("presentation.bin");
  const orphanPartialPath = join(orphanDirectory, ".presentation.bin.partial");
  await writeFile(orphanPartialPath, orphanSource, { mode: 0o600 });
  await assert.rejects(
    persistTestplayEvidence({
      launchConfigPath: orphanFixture.launchConfigPath,
      profileDirectory: orphanFixture.profileDirectory,
      runId,
    }),
    /no finalized destination/u,
  );
  assert.deepEqual(await readFile(orphanPartialPath), orphanSource);
  await   await assert.rejects(
    stat(join(orphanDirectory, "presentation.bin")),
    { code: "ENOENT" },
  );

  const unknownFixture = await createEvidenceFixture(t, [{ id: "capture-unknown" }]);
  const unknownDirectory = join(unknownFixture.configDirectory, "evidence", runId);
  await mkdir(unknownDirectory, { recursive: true, mode: 0o700 });
  const unknownPartialPath = join(unknownDirectory, ".unknown.bin.partial");
  await writeFile(unknownPartialPath, "unknown", { mode: 0o600 });
  await assert.rejects(
    persistTestplayEvidence({
      launchConfigPath: unknownFixture.launchConfigPath,
      profileDirectory: unknownFixture.profileDirectory,
      runId,
    }),
    /unexpected capture entry/u,
  );
  assert.equal(await readFile(unknownPartialPath, "utf8"), "unknown");
});

test("same-run retries verify an existing result and never replace changed bytes", async (t) => {
  const fixture = await createEvidenceFixture(t, [{ id: "capture-stable" }]);
  await persistTestplayEvidence({
    launchConfigPath: fixture.launchConfigPath,
    profileDirectory: fixture.profileDirectory,
    runId,
  });
  const destination = join(
    fixture.configDirectory, "evidence", runId, "capture-stable", "presentation.bin",
  );
  const original = await readFile(destination);
  assert.equal((await persistTestplayEvidence({
    launchConfigPath: fixture.launchConfigPath,
    profileDirectory: fixture.profileDirectory,
    runId,
  })).state, "TESTPLAY_EVIDENCE_ALREADY_PRESERVED");

  await writeFile(
    join(fixture.artifactRoot, "capture-stable", "presentation.bin"),
    Buffer.from("changed source bytes"),
    { mode: 0o600 },
  );
  await assert.rejects(
    persistTestplayEvidence({
      launchConfigPath: fixture.launchConfigPath,
      profileDirectory: fixture.profileDirectory,
      runId,
    }),
    /differs from the current source candidates/u,
  );
  assert.deepEqual(await readFile(destination), original);
});

test("rejects symlink candidates and unsafe presentation identifiers", async (t) => {
  const fixture = await createEvidenceFixture(t, [{ id: "capture-safe" }]);
  const outside = join(fixture.root, "outside.bin");
  await writeFile(outside, "outside", { mode: 0o600 });
  const presentation = join(fixture.artifactRoot, "capture-safe", "presentation.bin");
  await rm(presentation);
  await symlink(outside, presentation);
  await assert.rejects(
    persistTestplayEvidence({
      launchConfigPath: fixture.launchConfigPath,
      profileDirectory: fixture.profileDirectory,
      runId,
    }),
    /unsafe or unsupported file/u,
  );
  assert.equal(await readFile(outside, "utf8"), "outside");

  const traversalFixture = await createEvidenceFixture(t);
  await mkdir(join(traversalFixture.artifactRoot, "capture.name"), { mode: 0o700 });
  await assert.rejects(
    persistTestplayEvidence({
      launchConfigPath: traversalFixture.launchConfigPath,
      profileDirectory: traversalFixture.profileDirectory,
      runId,
    }),
    /unsafe capture entry/u,
  );
});
