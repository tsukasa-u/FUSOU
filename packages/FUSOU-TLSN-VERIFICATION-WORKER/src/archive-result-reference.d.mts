export const ARCHIVE_RESULT_REFERENCE_FORMAT: "tlsn-result-range-reference-v1";
export const ARCHIVE_RESULT_REFERENCE_STORAGE_FORMAT: "result-range-reference-gzip-v1";
export class ArchiveResultReferenceError extends Error {}
export function encodeResultRangeReferenceStorage(
  resultBytes: Uint8Array,
  presentationSha256: string,
): Promise<{
  bytes: Uint8Array;
  reference_bytes: Uint8Array;
  reference: Record<string, unknown>;
  metadata: Record<string, string>;
}>;
export function decodeResultRangeReferenceStorage(
  storedBytes: Uint8Array,
  customMetadata?: Record<string, string>,
  maxCanonicalBytes?: number,
): Promise<Uint8Array>;
export function assertResultRangeReferenceCatalogBinding(
  referenceBytes: Uint8Array,
  expected: {
    presentationSha256: string;
    resultSha256: string;
    resultByteLength: number;
  },
): Record<string, unknown>;
export function restoreResultRangeReference(input: {
  referenceBytes: Uint8Array;
  presentationBytes: Uint8Array;
  unsignedResultCanonicalJson: string;
  expectedPresentationSha256: string;
  expectedResultSha256: string;
  expectedResultByteLength: number;
  attachResultSignature(unsignedResultJson: string, signatureBytes: Uint8Array): string;
}): Promise<Uint8Array>;
