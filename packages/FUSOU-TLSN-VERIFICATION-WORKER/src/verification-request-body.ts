export class VerificationRequestBodyError extends Error {
  readonly code: string;
  readonly status: 400 | 413 | 415;

  constructor(code: string, status: 400 | 413 | 415) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

async function readBounded(stream: ReadableStream<Uint8Array>, maximumBytes: number, limitCode: string): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maximumBytes) {
        await reader.cancel().catch(() => undefined);
        throw new VerificationRequestBodyError(limitCode, 413);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (total === 0) throw new VerificationRequestBodyError("invalid_request", 400);
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

// Both supported encodings feed the same authenticated request parser and
// canonical Presentation/signature checks. Limit the transfer and expansion.
export async function readVerificationRequestBody(request: Request, maximumBytes: number): Promise<string> {
  const encoding = request.headers.get("Content-Encoding")?.trim().toLowerCase() ?? "identity";
  if (encoding !== "identity" && encoding !== "gzip") throw new VerificationRequestBodyError("unsupported_content_encoding", 415);
  const compressed = encoding === "gzip";
  const limitCode = compressed ? "compressed_request_too_large" : "request_too_large";
  if (!request.body) throw new VerificationRequestBodyError("invalid_request", 400);
  const length = request.headers.get("Content-Length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > maximumBytes)) {
    throw new VerificationRequestBodyError(limitCode, 413);
  }
  const transferred = await readBounded(request.body, maximumBytes, limitCode);
  let bytes = transferred;
  if (compressed) {
    try {
      bytes = await readBounded(new Blob([transferred]).stream().pipeThrough(new DecompressionStream("gzip")),
        maximumBytes, "decompressed_request_too_large");
    } catch (error) {
      if (error instanceof VerificationRequestBodyError) throw error;
      throw new VerificationRequestBodyError("invalid_compressed_request", 400);
    }
  }
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new VerificationRequestBodyError("invalid_request", 400);
  }
}
