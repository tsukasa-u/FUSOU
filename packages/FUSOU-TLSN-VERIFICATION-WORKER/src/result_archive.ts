export function encodeResultArchiveSha256(bytes: Uint8Array): Promise<string> {
  return crypto.subtle.digest("SHA-256", bytes).then((digest) => {
    let binary = "";
    for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte);
    return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  });
}

export async function assertResultArchiveBytes(
  resultBytes: Uint8Array,
  archivedBytes: Uint8Array,
  expectedSha256: string,
): Promise<void> {
  if (archivedBytes.byteLength !== resultBytes.byteLength) {
    throw new Error("archived result length mismatch");
  }
  if (await encodeResultArchiveSha256(archivedBytes) !== expectedSha256) {
    throw new Error("archived result digest mismatch");
  }
}

export async function persistAndVerifyResultArchive(
  bucket: Pick<R2Bucket, "put" | "get">,
  objectKey: string,
  resultBytes: Uint8Array,
  expectedSha256: string,
  context?: ArchiveContext,
  options: ArchiveStorageOptions = {},
): Promise<ArchiveObjectSnapshot | undefined> {
  return persistArchive(bucket, objectKey, resultBytes, expectedSha256, "result", context, options);
}

export async function assertPresentationArchiveBytes(
  presentationBytes: Uint8Array,
  archivedBytes: Uint8Array,
  expectedSha256: string,
): Promise<void> {
  if (archivedBytes.byteLength !== presentationBytes.byteLength) {
    throw new Error("archived Presentation length mismatch");
  }
  if (await encodeResultArchiveSha256(archivedBytes) !== expectedSha256) {
    throw new Error("archived Presentation digest mismatch");
  }
}

export async function persistAndVerifyPresentationArchive(
  bucket: Pick<R2Bucket, "put" | "get">,
  objectKey: string,
  presentationBytes: Uint8Array,
  expectedSha256: string,
  context?: ArchiveContext,
  options: ArchiveStorageOptions = {},
): Promise<ArchiveObjectSnapshot | undefined> {
  return persistArchive(bucket, objectKey, presentationBytes, expectedSha256, "presentation", context, options);
}
import { archiveCustomMetadata, assertArchiveGeneration, type ArchiveContext } from "./archive-readback.mjs";
import { archiveObjectSnapshot, type ArchiveObjectSnapshot } from "./archive-catalog.mjs";
import {
  encodeResultRangeReferenceStorage,
  restoreResultRangeReference,
} from "./archive-result-reference.mjs";
import {
  decodeArchiveStorage,
  encodeArchiveStorage,
  type ArchiveStorageFormat,
} from "./archive-storage.mjs";

type ResultArchiveFormat = ArchiveStorageFormat | "result-reference";

export type ArchiveStorageOptions = {
  format?: ResultArchiveFormat;
  resultReference?: {
    presentationBytes: Uint8Array;
    presentationSha256: string;
    unsignedResultCanonicalJson: string;
    attachResultSignature(unsignedResultJson: string, signatureBytes: Uint8Array): string;
  };
  onTiming?: (phase: "encode" | "put" | "get" | "read" | "decode", durationMs: number) => void;
};

function recordTiming(
  options: ArchiveStorageOptions,
  phase: "encode" | "put" | "get" | "read" | "decode",
  startedAt: number,
): void {
  options.onTiming?.(phase, performance.now() - startedAt);
}

async function persistArchive(
  bucket: Pick<R2Bucket, "put" | "get">, objectKey: string, bytes: Uint8Array, digest: string,
  role: "presentation" | "result", context?: ArchiveContext,
  options: ArchiveStorageOptions = {},
): Promise<ArchiveObjectSnapshot | undefined> {
  const label = role === "result" ? "Result" : "Presentation";
  const encodeStartedAt = performance.now();
  let encoded;
  if (options.format === "result-reference") {
    if (role !== "result" || !options.resultReference) {
      throw new Error("Result-reference storage requires the verified Presentation-derived Result");
    }
    const presentationSha256 = await encodeResultArchiveSha256(options.resultReference.presentationBytes);
    if (presentationSha256 !== options.resultReference.presentationSha256) {
      throw new Error("Result-reference Presentation bytes do not match their expected digest");
    }
    encoded = await encodeResultRangeReferenceStorage(bytes, presentationSha256);
  } else {
    if (options.resultReference) {
      throw new Error("Result-reference inputs are not valid for this archive storage format");
    }
    encoded = await encodeArchiveStorage(bytes, options.format ?? "identity");
  }
  recordTiming(options, "encode", encodeStartedAt);
  const customMetadata = {
    ...(context ? archiveCustomMetadata(role, context) : {}),
    ...encoded.metadata,
  };
  let written: R2Object | null | undefined;
  let observedVersion: string | undefined;
  try {
    let startedAt = performance.now();
    written = await bucket.put(objectKey, encoded.bytes, {
      httpMetadata: { contentType: role === "result" ? "application/json" : "application/octet-stream" },
      customMetadata,
    });
    recordTiming(options, "put", startedAt);
    startedAt = performance.now();
    const object = await bucket.get(objectKey);
    recordTiming(options, "get", startedAt);
    if (!object) throw new Error(`missing archived ${label}`);
    observedVersion = object.version;
    if (context) assertArchiveGeneration(written, object, role, context, encoded.metadata);
    startedAt = performance.now();
    const storedReadback = new Uint8Array(await object.arrayBuffer());
    recordTiming(options, "read", startedAt);
    if (object.size !== storedReadback.byteLength) throw new Error(`archived ${label} physical length mismatch`);
    startedAt = performance.now();
    const decoded = await decodeArchiveStorage(storedReadback, object.customMetadata);
    const readback = decoded.format === "result-reference"
      ? await restoreResultRangeReference({
        referenceBytes: decoded.bytes,
        presentationBytes: options.resultReference?.presentationBytes ?? new Uint8Array(),
        unsignedResultCanonicalJson: options.resultReference?.unsignedResultCanonicalJson ?? "",
        expectedPresentationSha256: options.resultReference?.presentationSha256 ?? "",
        expectedResultSha256: digest,
        expectedResultByteLength: bytes.byteLength,
        attachResultSignature: options.resultReference?.attachResultSignature ?? (() => {
          throw new Error("Result-reference signature attachment is unavailable");
        }),
      })
      : decoded.bytes;
    if (decoded.format === "result-reference" && !options.resultReference) {
      throw new Error("Result-reference readback lacks the Presentation-derived Result");
    }
    recordTiming(options, "decode", startedAt);
    await (role === "result" ? assertResultArchiveBytes : assertPresentationArchiveBytes)(bytes, readback, digest);
    return context ? archiveObjectSnapshot(object, role, context, objectKey, digest, readback.byteLength) : undefined;
  } catch (cause) {
    const generation = written?.version && observedVersion && written.version !== observedVersion
      ? "a different generation is present"
      : "the written generation could not be safely reconciled";
    throw new Error(`${context ? "authoritative " : ""}${label} archive verification failed; ${generation}; cleanup was not attempted to avoid deleting another generation`, { cause });
  }
}