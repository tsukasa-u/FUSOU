import { canonicalJson } from "./origin-trust-contract.mjs";
import {
  ArchiveStorageError,
  MAX_ARCHIVE_CANONICAL_BYTES,
  archiveStorageSha256,
  decodeArchiveStorage,
  encodeArchiveStorage,
} from "./archive-storage.mjs";

export const ARCHIVE_RESULT_REFERENCE_FORMAT = "tlsn-result-range-reference-v1";
export const ARCHIVE_RESULT_REFERENCE_STORAGE_FORMAT = "result-range-reference-gzip-v1";

const RANGE_FIELDS = ["revealed_request_ranges", "revealed_response_ranges"];
const ENVELOPE_FIELDS = [
  "verified",
  "result",
  "signer_key_id",
  "signature_algorithm",
  "consume_receipt",
  "device_replay_digest_hex",
];
const SHA256_BASE64URL = /^[A-Za-z0-9_-]{43}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const DECIMAL = /^(0|[1-9][0-9]*)$/;

export class ArchiveResultReferenceError extends Error {}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasExactKeys(value, expected) {
  return isRecord(value) &&
    Object.keys(value).length === expected.length &&
    expected.every((key) => Object.hasOwn(value, key));
}

function encodeBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function decodeBase64Url(value, expectedLength) {
  if (typeof value !== "string" || !BASE64URL.test(value) || value.length % 4 === 1) {
    throw new ArchiveResultReferenceError("Result range reference contains invalid base64url data");
  }
  const padded = value.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - value.length % 4) % 4);
  let binary;
  try {
    binary = atob(padded);
  } catch (cause) {
    throw new ArchiveResultReferenceError("Result range reference contains invalid base64url data", { cause });
  }
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  if (encodeBase64Url(bytes) !== value || (expectedLength !== undefined && bytes.byteLength !== expectedLength)) {
    throw new ArchiveResultReferenceError("Result range reference base64url length is inconsistent");
  }
  return bytes;
}

function parseJson(bytes, label) {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (cause) {
    throw new ArchiveResultReferenceError(`${label} is not valid UTF-8 JSON`, { cause });
  }
}

function rangeDescriptors(value) {
  if (!Array.isArray(value)) {
    throw new ArchiveResultReferenceError("Presentation-derived Result is missing disclosed ranges");
  }
  return value.map((range) => {
    if (!isRecord(range) || typeof range.start !== "string" || !DECIMAL.test(range.start) ||
        typeof range.length !== "string" || !DECIMAL.test(range.length) ||
        !Number.isSafeInteger(Number(range.start)) || !Number.isSafeInteger(Number(range.length)) ||
        Number(range.length) <= 0 || Number(range.length) > MAX_ARCHIVE_CANONICAL_BYTES ||
        typeof range.bytes !== "string") {
      throw new ArchiveResultReferenceError("Presentation-derived Result contains an invalid disclosed range");
    }
    decodeBase64Url(range.bytes, Number(range.length));
    return { start: range.start, length: range.length };
  });
}

function rangeManifestDescriptors(value) {
  if (!Array.isArray(value)) {
    throw new ArchiveResultReferenceError("Result range reference manifest is invalid");
  }
  return value.map((range) => {
    if (!hasExactKeys(range, ["start", "length"]) ||
        typeof range.start !== "string" || !DECIMAL.test(range.start) ||
        typeof range.length !== "string" || !DECIMAL.test(range.length) ||
        !Number.isSafeInteger(Number(range.start)) || !Number.isSafeInteger(Number(range.length)) ||
        Number(range.length) <= 0 || Number(range.length) > MAX_ARCHIVE_CANONICAL_BYTES) {
      throw new ArchiveResultReferenceError("Result range reference manifest contains an invalid range");
    }
    return { start: range.start, length: range.length };
  });
}

function rangeSummary(result) {
  const summary = {};
  for (const field of RANGE_FIELDS) {
    const ranges = result[field];
    rangeDescriptors(ranges);
    let decodedBytes = 0;
    for (const range of ranges) decodedBytes += Number(range.length);
    summary[field] = {
      count: ranges.length,
      decoded_bytes: decodedBytes,
      json_bytes: new TextEncoder().encode(JSON.stringify(ranges)).byteLength,
    };
  }
  return {
    request_count: summary.revealed_request_ranges.count,
    response_count: summary.revealed_response_ranges.count,
    decoded_bytes: summary.revealed_request_ranges.decoded_bytes + summary.revealed_response_ranges.decoded_bytes,
    json_bytes: summary.revealed_request_ranges.json_bytes + summary.revealed_response_ranges.json_bytes,
  };
}

export function assertResultRangeReferenceCatalogBinding(referenceBytes, {
  presentationSha256,
  resultSha256,
  resultByteLength,
}) {
  if (!(referenceBytes instanceof Uint8Array) || referenceBytes.byteLength === 0 ||
      referenceBytes.byteLength > MAX_ARCHIVE_CANONICAL_BYTES ||
      !SHA256_BASE64URL.test(presentationSha256 ?? "") ||
      !SHA256_BASE64URL.test(resultSha256 ?? "") ||
      !Number.isSafeInteger(resultByteLength) || resultByteLength <= 0 ||
      resultByteLength > MAX_ARCHIVE_CANONICAL_BYTES) {
    throw new ArchiveResultReferenceError("Result range reference catalog binding inputs are invalid");
  }
  const reference = parseJson(referenceBytes, "Result range reference");
  if (!hasExactKeys(reference, [
    "schema_version",
    "format",
    "canonical_result_byte_length",
    "canonical_result_sha256",
    "presentation_sha256",
    "omitted_ranges",
    "range_manifest",
    "envelope",
  ]) ||
      reference.schema_version !== 1 ||
      reference.format !== ARCHIVE_RESULT_REFERENCE_FORMAT ||
      reference.canonical_result_byte_length !== resultByteLength ||
      reference.canonical_result_sha256 !== resultSha256 ||
      reference.presentation_sha256 !== presentationSha256 ||
      !hasExactKeys(reference.range_manifest, RANGE_FIELDS) ||
      !hasExactKeys(reference.omitted_ranges, ["request_count", "response_count", "decoded_bytes", "json_bytes"]) ||
      !hasExactKeys(reference.envelope, ENVELOPE_FIELDS) ||
      reference.envelope.verified !== true ||
      !isRecord(reference.envelope.result) ||
      reference.envelope.signature_algorithm !== "Ed25519" ||
      !/^[A-Za-z0-9._-]{1,128}$/.test(reference.envelope.signer_key_id ?? "") ||
      !isRecord(reference.envelope.consume_receipt) ||
      !/^[a-f0-9]{64}$/.test(reference.envelope.device_replay_digest_hex ?? "") ||
      typeof reference.envelope.result.signature !== "string" ||
      Object.hasOwn(reference.envelope.result, "revealed_request_ranges") ||
      Object.hasOwn(reference.envelope.result, "revealed_response_ranges")) {
    throw new ArchiveResultReferenceError("Result range reference does not match the catalog-pinned evidence");
  }
  const requestRanges = rangeManifestDescriptors(reference.range_manifest.revealed_request_ranges);
  const responseRanges = rangeManifestDescriptors(reference.range_manifest.revealed_response_ranges);
  const requestBytes = requestRanges.reduce((total, range) => total + Number(range.length), 0);
  const responseBytes = responseRanges.reduce((total, range) => total + Number(range.length), 0);
  if (reference.omitted_ranges.request_count !== requestRanges.length ||
      reference.omitted_ranges.response_count !== responseRanges.length ||
      reference.omitted_ranges.decoded_bytes !== requestBytes + responseBytes ||
      !Number.isSafeInteger(reference.omitted_ranges.json_bytes) ||
      reference.omitted_ranges.json_bytes < 0) {
    throw new ArchiveResultReferenceError("Result range reference summary does not match its manifest");
  }
  decodeBase64Url(reference.envelope.result.signature, 64);
  return reference;
}

function resultWithoutDisclosedRanges(result) {
  const copy = { ...result };
  delete copy.signature;
  for (const field of RANGE_FIELDS) delete copy[field];
  return copy;
}

export async function encodeResultRangeReferenceStorage(resultBytes, presentationSha256) {
  if (!(resultBytes instanceof Uint8Array) || resultBytes.byteLength === 0 ||
      resultBytes.byteLength > MAX_ARCHIVE_CANONICAL_BYTES || !SHA256_BASE64URL.test(presentationSha256 ?? "")) {
    throw new ArchiveResultReferenceError("signed Result or Presentation digest is invalid");
  }
  const envelope = parseJson(resultBytes, "signed Result");
  if (!hasExactKeys(envelope, ENVELOPE_FIELDS) || envelope.verified !== true ||
      !isRecord(envelope.result) || envelope.signature_algorithm !== "Ed25519" ||
      !/^[A-Za-z0-9._-]{1,128}$/.test(envelope.signer_key_id ?? "") ||
      !isRecord(envelope.consume_receipt) || !/^[a-f0-9]{64}$/.test(envelope.device_replay_digest_hex ?? "") ||
      typeof envelope.result.signature !== "string") {
    throw new ArchiveResultReferenceError("signed Result does not match the supported archive envelope");
  }
  decodeBase64Url(envelope.result.signature, 64);
  const requestRanges = rangeDescriptors(envelope.result.revealed_request_ranges);
  const responseRanges = rangeDescriptors(envelope.result.revealed_response_ranges);
  const omittedRanges = rangeSummary(envelope.result);
  const compactEnvelope = JSON.parse(JSON.stringify(envelope));
  for (const field of RANGE_FIELDS) delete compactEnvelope.result[field];
  const reference = {
    schema_version: 1,
    format: ARCHIVE_RESULT_REFERENCE_FORMAT,
    canonical_result_byte_length: resultBytes.byteLength,
    canonical_result_sha256: await archiveStorageSha256(resultBytes),
    presentation_sha256: presentationSha256,
    omitted_ranges: omittedRanges,
    range_manifest: {
      revealed_request_ranges: requestRanges,
      revealed_response_ranges: responseRanges,
    },
    envelope: compactEnvelope,
  };
  const referenceBytes = new TextEncoder().encode(JSON.stringify(reference));
  if (referenceBytes.byteLength === 0 || referenceBytes.byteLength > MAX_ARCHIVE_CANONICAL_BYTES) {
    throw new ArchiveResultReferenceError("Result range reference exceeds the canonical archive limit");
  }
  const encoded = await encodeArchiveStorage(referenceBytes, "gzip");
  return {
    bytes: encoded.bytes,
    reference_bytes: referenceBytes,
    reference,
    metadata: {
      ...encoded.metadata,
      fusou_storage_format: ARCHIVE_RESULT_REFERENCE_STORAGE_FORMAT,
    },
  };
}

export async function decodeResultRangeReferenceStorage(storedBytes, customMetadata, maxCanonicalBytes) {
  let decoded;
  try {
    decoded = await decodeArchiveStorage(storedBytes, customMetadata, maxCanonicalBytes);
  } catch (cause) {
    if (cause instanceof ArchiveStorageError) {
      throw new ArchiveResultReferenceError("stored Result range reference is invalid", { cause });
    }
    throw cause;
  }
  if (decoded.format !== "result-reference") {
    throw new ArchiveResultReferenceError("stored Result object is not a range reference");
  }
  return decoded.bytes;
}

export async function restoreResultRangeReference({
  referenceBytes,
  presentationBytes,
  unsignedResultCanonicalJson,
  expectedPresentationSha256,
  expectedResultSha256,
  expectedResultByteLength,
  attachResultSignature,
}) {
  if (!(referenceBytes instanceof Uint8Array) || referenceBytes.byteLength === 0 ||
      !(presentationBytes instanceof Uint8Array) || presentationBytes.byteLength === 0 ||
      typeof unsignedResultCanonicalJson !== "string" ||
      !SHA256_BASE64URL.test(expectedPresentationSha256 ?? "") ||
      !SHA256_BASE64URL.test(expectedResultSha256 ?? "") ||
      !Number.isSafeInteger(expectedResultByteLength) || expectedResultByteLength <= 0 ||
      expectedResultByteLength > MAX_ARCHIVE_CANONICAL_BYTES ||
      typeof attachResultSignature !== "function") {
    throw new ArchiveResultReferenceError("Result range reference restoration inputs are invalid");
  }
  const reference = parseJson(referenceBytes, "Result range reference");
  if (!hasExactKeys(reference, [
    "schema_version",
    "format",
    "canonical_result_byte_length",
    "canonical_result_sha256",
    "presentation_sha256",
    "omitted_ranges",
    "range_manifest",
    "envelope",
  ]) ||
      reference.schema_version !== 1 ||
      reference.format !== ARCHIVE_RESULT_REFERENCE_FORMAT ||
      reference.canonical_result_byte_length !== expectedResultByteLength ||
      reference.canonical_result_sha256 !== expectedResultSha256 ||
      reference.presentation_sha256 !== expectedPresentationSha256 ||
      await archiveStorageSha256(presentationBytes) !== expectedPresentationSha256 ||
      !hasExactKeys(reference.range_manifest, RANGE_FIELDS) ||
      !hasExactKeys(reference.omitted_ranges, ["request_count", "response_count", "decoded_bytes", "json_bytes"]) ||
      !hasExactKeys(reference.envelope, ENVELOPE_FIELDS) ||
      reference.envelope.verified !== true ||
      !isRecord(reference.envelope.result) ||
      reference.envelope.signature_algorithm !== "Ed25519" ||
      !/^[A-Za-z0-9._-]{1,128}$/.test(reference.envelope.signer_key_id ?? "") ||
      !isRecord(reference.envelope.consume_receipt) ||
      !/^[a-f0-9]{64}$/.test(reference.envelope.device_replay_digest_hex ?? "") ||
      typeof reference.envelope.result.signature !== "string" ||
      Object.hasOwn(reference.envelope.result, "revealed_request_ranges") ||
      Object.hasOwn(reference.envelope.result, "revealed_response_ranges")) {
    throw new ArchiveResultReferenceError("Result range reference does not match the catalog-pinned evidence");
  }

  const recoveredUnsignedResult = parseJson(
    new TextEncoder().encode(unsignedResultCanonicalJson),
    "Presentation-derived Result",
  );
  if (!isRecord(recoveredUnsignedResult)) {
    throw new ArchiveResultReferenceError("Presentation-derived Result is invalid");
  }
  const requestRanges = rangeDescriptors(recoveredUnsignedResult.revealed_request_ranges);
  const responseRanges = rangeDescriptors(recoveredUnsignedResult.revealed_response_ranges);
  if (canonicalJson(reference.range_manifest) !== canonicalJson({
    revealed_request_ranges: requestRanges,
    revealed_response_ranges: responseRanges,
  }) || canonicalJson(reference.omitted_ranges) !== canonicalJson(rangeSummary(recoveredUnsignedResult)) ||
      canonicalJson(resultWithoutDisclosedRanges(reference.envelope.result)) !==
        canonicalJson(resultWithoutDisclosedRanges(recoveredUnsignedResult))) {
    throw new ArchiveResultReferenceError("Result range reference fields differ from the Presentation-derived Result");
  }

  const signatureBytes = decodeBase64Url(reference.envelope.result.signature, 64);
  let signedResultJson;
  try {
    signedResultJson = attachResultSignature(unsignedResultCanonicalJson, signatureBytes);
  } catch (cause) {
    throw new ArchiveResultReferenceError("Presentation-derived Result signature attachment failed", { cause });
  }
  if (typeof signedResultJson !== "string" || signedResultJson.length === 0) {
    throw new ArchiveResultReferenceError("Presentation-derived Result signature attachment is empty");
  }
  const restored = new TextEncoder().encode(JSON.stringify({
    ...reference.envelope,
    result: parseJson(new TextEncoder().encode(signedResultJson), "signed Presentation-derived Result"),
  }));
  if (restored.byteLength !== expectedResultByteLength ||
      await archiveStorageSha256(restored) !== expectedResultSha256) {
    throw new ArchiveResultReferenceError("Result range reference did not restore the exact signed Result bytes");
  }
  return restored;
}
