export const MAX_ARCHIVE_CANONICAL_BYTES = 8 * 1024 * 1024;
export const MAX_ARCHIVE_STORED_BYTES = 8 * 1024 * 1024;

const STORAGE_FORMATS = new Map([
  ["identity-v1", "identity"],
  ["gzip-v1", "gzip"],
  ["deflate-raw-v1", "deflate-raw"],
  ["result-range-reference-gzip-v1", "result-reference"],
]);
const STORAGE_METADATA_KEYS = [
  "fusou_storage_format",
  "fusou_storage_byte_length",
  "fusou_storage_sha256",
];
const SHA256_BASE64URL = /^[A-Za-z0-9_-]{43}$/;

export class ArchiveStorageError extends Error {}

export async function archiveStorageSha256(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  let binary = "";
  for (const byte of digest) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

async function readStreamWithLimit(stream, limit) {
  const reader = stream.getReader();
  const chunks = [];
  let byteLength = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      byteLength += value.byteLength;
      if (byteLength > limit) {
        try {
          await reader.cancel();
        } catch {
          // Preserve the size-limit failure if stream cancellation also fails.
        }
        throw new ArchiveStorageError("archive object exceeds the canonical byte limit");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export async function encodeArchiveStorage(bytes, format = "identity") {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0 || bytes.byteLength > MAX_ARCHIVE_CANONICAL_BYTES) {
    throw new ArchiveStorageError("canonical archive object is empty or too large");
  }
  if (!["identity", "gzip", "deflate-raw"].includes(format)) {
    throw new ArchiveStorageError("archive storage format is unsupported");
  }

  let storedBytes;
  try {
    storedBytes = format === "identity"
      ? bytes.slice()
      : await readStreamWithLimit(
        new Blob([bytes]).stream().pipeThrough(new CompressionStream(format)),
        MAX_ARCHIVE_STORED_BYTES,
      );
  } catch (error) {
    if (error instanceof ArchiveStorageError) throw error;
    throw new ArchiveStorageError("archive object compression failed", { cause: error });
  }
  const metadata = {
    fusou_storage_format: `${format}-v1`,
    fusou_storage_byte_length: String(storedBytes.byteLength),
    fusou_storage_sha256: await archiveStorageSha256(storedBytes),
  };
  return { bytes: storedBytes, metadata };
}

export async function decodeArchiveStorage(storedBytes, customMetadata, maxCanonicalBytes = MAX_ARCHIVE_CANONICAL_BYTES) {
  if (!(storedBytes instanceof Uint8Array) || storedBytes.byteLength === 0 ||
      storedBytes.byteLength > MAX_ARCHIVE_STORED_BYTES ||
      !Number.isSafeInteger(maxCanonicalBytes) || maxCanonicalBytes <= 0 ||
      maxCanonicalBytes > MAX_ARCHIVE_CANONICAL_BYTES) {
    throw new ArchiveStorageError("stored archive object or canonical size limit is invalid");
  }

  const metadata = customMetadata ?? {};
  const formatLabel = metadata.fusou_storage_format;
  const hasStoredLength = Object.hasOwn(metadata, "fusou_storage_byte_length");
  const hasStoredDigest = Object.hasOwn(metadata, "fusou_storage_sha256");
  if (formatLabel === undefined) {
    if (hasStoredLength || hasStoredDigest || storedBytes.byteLength > maxCanonicalBytes) {
      throw new ArchiveStorageError("legacy archive storage metadata is inconsistent");
    }
    return { bytes: storedBytes, format: "identity" };
  }

  const format = STORAGE_FORMATS.get(formatLabel);
  const storedLength = metadata.fusou_storage_byte_length;
  const storedDigest = metadata.fusou_storage_sha256;
  if (!format || !hasStoredLength || !hasStoredDigest ||
      typeof storedLength !== "string" || !/^[1-9][0-9]*$/.test(storedLength) ||
      Number(storedLength) !== storedBytes.byteLength || !SHA256_BASE64URL.test(storedDigest ?? "") ||
      await archiveStorageSha256(storedBytes) !== storedDigest) {
    throw new ArchiveStorageError("archive storage format or stored-byte digest is invalid");
  }

  let canonicalBytes = storedBytes;
  if (format === "gzip" || format === "deflate-raw" || format === "result-reference") {
    try {
      canonicalBytes = await readStreamWithLimit(
        new Blob([storedBytes]).stream().pipeThrough(
          new DecompressionStream(format === "result-reference" ? "gzip" : format),
        ),
        maxCanonicalBytes,
      );
    } catch (error) {
      if (error instanceof ArchiveStorageError) throw error;
      throw new ArchiveStorageError(`archive ${format} data is invalid or truncated`, { cause: error });
    }
  }
  if (canonicalBytes.byteLength === 0 || canonicalBytes.byteLength > maxCanonicalBytes) {
    throw new ArchiveStorageError("canonical archive object is empty or too large");
  }
  return { bytes: canonicalBytes, format };
}

export function archiveStorageMetadataMatches(actual, expected) {
  return STORAGE_METADATA_KEYS.every((key) => actual?.[key] === expected?.[key]);
}
