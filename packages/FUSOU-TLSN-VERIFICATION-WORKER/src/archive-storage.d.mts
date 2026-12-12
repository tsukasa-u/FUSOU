export type ArchiveStorageFormat = "identity" | "gzip" | "deflate-raw" | "brotli";
export class ArchiveStorageError extends Error {}
export const MAX_ARCHIVE_CANONICAL_BYTES: number;
export const MAX_ARCHIVE_STORED_BYTES: number;
export function archiveStorageSha256(bytes: Uint8Array): Promise<string>;
export function encodeArchiveStorage(
  bytes: Uint8Array,
  format?: ArchiveStorageFormat,
): Promise<{ bytes: Uint8Array; metadata: Record<string, string> }>;
export function decodeArchiveStorage(
  storedBytes: Uint8Array,
  customMetadata?: Record<string, string>,
  maxCanonicalBytes?: number,
): Promise<{ bytes: Uint8Array; format: ArchiveStorageFormat | "result-reference" }>;
