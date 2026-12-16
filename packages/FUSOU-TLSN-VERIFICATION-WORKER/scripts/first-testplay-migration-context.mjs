import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FIRST_TESTPLAY_MANIFEST_APPROVAL_AUTHORITY } from "./tlsn-runtime-config-production-registration.mjs";

const repository = fileURLToPath(new URL("../../../", import.meta.url));
const defaultLaunchPath = join(repository, ".tlsn-testplay/launch.json");
const sha256Base64Url = (bytes) => createHash("sha256").update(bytes).digest("base64url");
const sha256Hex = (bytes) => createHash("sha256").update(bytes).digest("hex");

function requiredPath(value, label) {
  if (typeof value !== "string" || !value || value.includes("\0")) {
    throw new Error(`Missing ${label} path`);
  }
  return value;
}

async function privateFile(path, label) {
  const info = await lstat(path).catch(() => null);
  if (!info?.isFile() || info.uid !== process.getuid() || (info.mode & 0o077) ||
      await realpath(path).catch(() => null) !== path) {
    throw new Error(`Missing or unsafe ${label}`);
  }
  return readFile(path);
}

async function privateJson(path, label) {
  try {
    return JSON.parse((await privateFile(path, label)).toString("utf8"));
  } catch {
    throw new Error(`Missing or invalid ${label}`);
  }
}

function checkDigest(bytes, expected, label, encoding = "base64url") {
  const actual = encoding === "hex" ? sha256Hex(bytes) : sha256Base64Url(bytes);
  if (typeof expected !== "string" || actual !== expected) {
    throw new Error(`${label} differs from its recorded SHA-256`);
  }
}

function exportNotaryPublic(binary, configPath) {
  const result = spawnSync(binary, ["export-public", configPath], {
    encoding: null,
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 8_000,
    maxBuffer: 65_536,
  });
  if (result.error || result.status !== 0 || !Buffer.isBuffer(result.stdout) ||
      result.stdout.length === 0 || result.stdout.length > 65_536) {
    throw new Error("Selected Notary export-public did not produce bounded public configuration bytes");
  }
  return Buffer.from(result.stdout);
}

function assertScopePaths(scopeRecord, proposalBase, prepared) {
  const paths = [
    ["operatorConfigPath", "operatorConfig"],
    ["publicExportPath", "publicExport"],
    ["authorityRegistryPath", "sessionAuthorityRegistry"],
    ["notaryRegistrationPath", "notaryRegistration"],
    ["ledgerPath", "ledgerDirectory"],
  ];
  for (const [preparedKey, scopeKey] of paths) {
    const preparedPath = resolve(proposalBase, requiredPath(prepared[preparedKey], preparedKey));
    const recordedPath = resolve(dirname(resolve(proposalBase, prepared.scopeRecordPath)),
      requiredPath(scopeRecord.paths?.[scopeKey], `scope record ${scopeKey}`));
    if (preparedPath !== recordedPath) {
      throw new Error(`Prepared v2 scope ${preparedKey} differs from its scope record`);
    }
  }
}

function assertRegistrationMatchesScope(registration, publicConfig, sessionRegistryRaw) {
  if (registration?.schema_version !== 1 || !Array.isArray(registration.scopes)) {
    throw new Error("Prepared v2 Notary registration has an invalid shape");
  }
  const entry = registration.scopes.find((scope) =>
    scope.notary_id === publicConfig.notary_id && scope.environment === publicConfig.environment);
  if (!entry) throw new Error("Prepared v2 Notary registration does not contain its public scope");
  for (const field of [
    "endpoint", "notary_id", "environment", "notary_key_id", "notary_verifying_key",
    "session_authority_key_id", "session_authority_public_key_spki", "wire_version",
  ]) {
    if (entry[field] !== publicConfig[field]) {
      throw new Error(`Prepared v2 Notary registration mismatch: ${field}`);
    }
  }
  if (entry.session_authority_registry_sha256 !== sha256Base64Url(sessionRegistryRaw)) {
    throw new Error("Prepared v2 registration does not bind the exact Session Authority registry");
  }
}

export async function loadFirstTestplayMigrationContext({
  launchPath = defaultLaunchPath,
  candidateRuntimeConfigPath,
  exportPublic = exportNotaryPublic,
} = {}) {
  const resolvedLaunchPath = resolve(launchPath);
  const launch = await privateJson(resolvedLaunchPath, "testplay launch configuration");
  if (launch.schemaVersion !== 1 || !launch.notary ||
      typeof launch.runtimeConfig !== "string") {
    throw new Error("Invalid testplay launch configuration for migration");
  }
  const launchBase = dirname(resolvedLaunchPath);
  const activeRuntimeConfigPath = resolve(
    launchBase, requiredPath(launch.runtimeConfig, "active Runtime Config operator"),
  );
  const activeRuntimeConfig = await privateJson(activeRuntimeConfigPath, "active Runtime Config operator configuration");
  const trustedSigner = await privateJson(
    resolve(dirname(activeRuntimeConfigPath), requiredPath(activeRuntimeConfig.trustedSigner, "trusted Bootstrap signer")),
    "trusted Bootstrap signer",
  );
  const approvalDirectory = resolve(launchBase, requiredPath(
    launch.notary.approvalDirectory,
    "Notary approval directory",
  ));
  const trustRaw = await privateFile(join(approvalDirectory, "runtime-config-trust.json"), "Runtime Config trust");
  const trust = JSON.parse(trustRaw.toString("utf8"));
  if (!trust.trusted_signer || !trust.policy ||
      Object.hasOwn(trust.policy, "now_ms") ||
      trust.policy.manifest_url !== FIRST_TESTPLAY_MANIFEST_APPROVAL_AUTHORITY.manifestUrl ||
      trust.trusted_signer.key_id !== trustedSigner.key_id ||
      trust.trusted_signer.public_key_spki !== trustedSigner.public_key_spki ||
      trust.trusted_signer.scope !== trustedSigner.scope) {
    throw new Error("Runtime Config trust differs from the independently pinned Bootstrap input");
  }

  const notaryBinary = resolve(launchBase, requiredPath(launch.notary.binary, "selected Notary binary"));
  const binaryInfo = await lstat(notaryBinary).catch(() => null);
  if (!binaryInfo?.isFile()) throw new Error("Selected Notary binary is missing");
  checkDigest(await readFile(notaryBinary), launch.notary.binarySha256, "Selected Notary binary", "hex");
  const proposalPath = join(dirname(notaryBinary), "new-scope-proposal.json");
  const proposalRaw = await privateFile(proposalPath, "Notary scope proposal");
  const proposal = JSON.parse(proposalRaw.toString("utf8"));
  const prepared = proposal.preparedV2Scope;
  if (proposal.schemaVersion !== 1 || !prepared || typeof prepared !== "object") {
    throw new Error("The selected Notary scope proposal has no preparedV2Scope");
  }
  const proposalBase = dirname(proposalPath);
  const fromProposal = (key) => resolve(proposalBase, requiredPath(prepared[key], key));
  const notaryOperatorConfigPath = fromProposal("operatorConfigPath");
  const runtimeConfigPath = candidateRuntimeConfigPath === undefined
    ? fromProposal("runtimeConfigPath")
    : resolve(requiredPath(candidateRuntimeConfigPath, "candidate Runtime Config operator"));
  if (runtimeConfigPath === notaryOperatorConfigPath) {
    throw new Error("Prepared v2 Runtime Config and Notary operator settings must be separate files");
  }
  const runtimeConfig = await privateJson(runtimeConfigPath, "prepared v2 Runtime Config operator configuration");
  if (!/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/u.test(runtimeConfig.approvedConfigurationSha256 ?? "")) {
    throw new Error("Prepared v2 Runtime Config has no valid approved configuration digest");
  }

  const activeStateDirectory = resolve(
    dirname(activeRuntimeConfigPath), requiredPath(activeRuntimeConfig.stateDirectory, "active Release state directory"),
  );
  const candidateStateDirectory = resolve(
    dirname(runtimeConfigPath), requiredPath(runtimeConfig.stateDirectory, "prepared v2 Release state directory"),
  );
  if (candidateStateDirectory !== activeStateDirectory) {
    throw new Error("Prepared v2 Runtime Config must use the active Release state directory");
  }

  const candidateSigner = await privateJson(
    resolve(dirname(runtimeConfigPath), requiredPath(runtimeConfig.trustedSigner, "prepared v2 Bootstrap signer")),
    "prepared v2 Bootstrap signer",
  );
  if (candidateSigner.key_id !== trustedSigner.key_id ||
      candidateSigner.public_key_spki !== trustedSigner.public_key_spki ||
      candidateSigner.scope !== trustedSigner.scope) {
    throw new Error("Prepared v2 Runtime Config differs from the pinned Bootstrap signer");
  }

  const publicExportPath = fromProposal("publicExportPath");
  const authorityRegistryPath = fromProposal("authorityRegistryPath");
  const notaryRegistrationPath = fromProposal("notaryRegistrationPath");
  const scopeRecordPath = fromProposal("scopeRecordPath");
  const operatorConfigRaw = await privateFile(notaryOperatorConfigPath, "prepared v2 Notary operator configuration");
  const publicExportRecordedRaw = await privateFile(publicExportPath, "prepared v2 Notary public export");
  const authorityRegistryRaw = await privateFile(authorityRegistryPath, "prepared v2 Session Authority registry");
  const registrationRaw = await privateFile(notaryRegistrationPath, "prepared v2 Notary registration");
  const scopeRecordRaw = await privateFile(scopeRecordPath, "prepared v2 scope record");
  const scopeRecord = JSON.parse(scopeRecordRaw.toString("utf8"));
  checkDigest(operatorConfigRaw, prepared.operatorConfigSha256, "Prepared v2 Notary operator configuration");
  checkDigest(operatorConfigRaw, scopeRecord.digests?.operatorConfigSha256, "v2 scope-record operator configuration");
  checkDigest(publicExportRecordedRaw, prepared.notaryPublicExportSha256, "Prepared v2 Notary public export");
  checkDigest(publicExportRecordedRaw, scopeRecord.digests?.notaryPublicConfigSha256, "v2 scope-record Notary public export");
  checkDigest(authorityRegistryRaw, prepared.sessionAuthorityRegistrySha256, "Prepared v2 Session Authority registry");
  checkDigest(authorityRegistryRaw, scopeRecord.digests?.sessionAuthorityRegistrySha256, "v2 scope-record Session Authority registry");
  checkDigest(registrationRaw, prepared.notaryRegistrationSha256, "Prepared v2 Notary registration");
  checkDigest(registrationRaw, scopeRecord.digests?.notaryRegistrationSha256, "v2 scope-record Notary registration");
  assertScopePaths(scopeRecord, proposalBase, prepared);

  const notaryPublicConfigRaw = Buffer.from(await exportPublic(notaryBinary, notaryOperatorConfigPath));
  if (!notaryPublicConfigRaw.equals(publicExportRecordedRaw)) {
    throw new Error("Selected Notary export-public differs from the prepared v2 public export");
  }
  const publicConfig = JSON.parse(notaryPublicConfigRaw.toString("utf8"));
  const registration = JSON.parse(registrationRaw.toString("utf8"));
  assertRegistrationMatchesScope(registration, publicConfig, authorityRegistryRaw);
  if (scopeRecord.scope?.notaryId !== publicConfig.notary_id ||
      scopeRecord.scope?.environment !== publicConfig.environment ||
      scopeRecord.scope?.endpoint !== publicConfig.endpoint ||
      scopeRecord.scope?.notaryKeyId !== publicConfig.notary_key_id ||
      scopeRecord.scope?.sessionAuthorityKeyId !== publicConfig.session_authority_key_id ||
      scopeRecord.scope?.sessionAuthorityPublicKeySpki !== publicConfig.session_authority_public_key_spki ||
      scopeRecord.scope?.wireVersion !== publicConfig.wire_version) {
    throw new Error("Prepared v2 Notary public export differs from its recorded scope identity");
  }

  return {
    launchPath: resolvedLaunchPath,
    runtimeConfigPath,
    runtimeConfig,
    proposalPath,
    proposal,
    prepared,
    scopeRecordPath,
    scopeRecord,
    notaryPublicConfig: publicConfig,
    registration,
    notaryOperatorConfigPath,
    operatorConfigRaw,
    notaryPublicConfigRaw,
    registrationRaw,
    independentlyApprovedRegistrationSha256: prepared.approvedNotaryRegistrationSha256,
    scopeRecordApprovedRegistrationSha256: scopeRecord.approvedNotaryRegistrationSha256,
    authorityRegistryRaw,
    trust,
    trustedSigner,
    fingerprints: {
      proposalSha256: sha256Base64Url(proposalRaw),
      scopeRecordSha256: sha256Base64Url(scopeRecordRaw),
      operatorConfigSha256: sha256Base64Url(operatorConfigRaw),
      notaryPublicConfigSha256: sha256Base64Url(notaryPublicConfigRaw),
      registrationSha256: sha256Base64Url(registrationRaw),
      authorityRegistrySha256: sha256Base64Url(authorityRegistryRaw),
      trustSha256: sha256Base64Url(trustRaw),
    },
  };
}

export function assertApprovedFirstTestplayV2Scope(context) {
  if (context.proposal.executionStatus?.productionRegistryRootApproved !== true) {
    throw new Error("Prepared v2 Notary registration is waiting for its recorded root approval");
  }
  if (context.scopeRecord.operatorGates?.rootApprovedRegistryAndManifest !== true ||
      typeof context.independentlyApprovedRegistrationSha256 !== "string" ||
      !/^[A-Za-z0-9_-]{43}$/u.test(context.independentlyApprovedRegistrationSha256) ||
      context.independentlyApprovedRegistrationSha256 !== context.prepared.notaryRegistrationSha256 ||
      context.scopeRecordApprovedRegistrationSha256 !== context.independentlyApprovedRegistrationSha256) {
    throw new Error("Prepared v2 Notary registration lacks an independently approved exact digest");
  }
  if (context.proposal.executionStatus?.workerDeployment !== true ||
      context.prepared.workerDeployment !== true ||
      context.scopeRecord.operatorGates?.workerV2Deployed !== true) {
    throw new Error("Prepared v2 Notary scope has no confirmed dedicated Worker deployment");
  }
}

export function migrationPreflightInputs(context) {
  assertApprovedFirstTestplayV2Scope(context);
  return {
    registrationRaw: Buffer.from(context.registrationRaw),
    approvedRegistrationSha256: context.independentlyApprovedRegistrationSha256,
    notaryPublicConfigRaw: Buffer.from(context.notaryPublicConfigRaw),
    sessionRegistryRaw: Buffer.from(context.authorityRegistryRaw),
  };
}
