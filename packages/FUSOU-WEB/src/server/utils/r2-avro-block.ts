import { parseOcfHeader } from "../../features/avro/ocf-header";

const INITIAL_HEADER_PROBE_BYTES = 16 * 1024;
const EXTENDED_HEADER_PROBE_BYTES = 64 * 1024;

type R2ObjectBodyLike = {
  arrayBuffer: () => Promise<ArrayBuffer>;
  body?: {
    getReader: () => {
      read: () => Promise<{ done: boolean; value?: Uint8Array }>;
      cancel: (reason?: unknown) => Promise<unknown>;
    };
    cancel?: (reason?: unknown) => Promise<unknown>;
  } | null;
  size?: number;
  range?: { offset?: number; length?: number } | { suffix?: number };
};

export type R2BucketReadable = {
  get: (
    key: string,
    options?: { range?: { offset: number; length: number } },
  ) => Promise<unknown>;
};

function isR2ObjectBody(obj: unknown): obj is R2ObjectBodyLike {
  return Boolean(
    obj && typeof (obj as R2ObjectBodyLike).arrayBuffer === "function",
  );
}

export type R2AvroBlockStreamResult =
  | {
      ok: true;
      stream: ReadableStream<Uint8Array>;
      contentLength: number;
    }
  | {
      ok: false;
      reason: "header_not_found" | "data_not_found";
    };

async function readOcfHeaderBytes(
  bucket: R2BucketReadable,
  filePath: string,
  startByte: number,
  initialPrefixBytes: Uint8Array,
  initialProbeLength: number,
): Promise<Uint8Array> {
  try {
    const headerLength = parseOcfHeader(initialPrefixBytes).bodyOffset;
    if (headerLength > 0 && headerLength <= initialPrefixBytes.byteLength) {
      return initialPrefixBytes.slice(0, headerLength);
    }
  } catch (err) {
    const isInvalidMagic =
      err instanceof Error && /magic bytes are invalid/i.test(err.message);
    if (isInvalidMagic || initialProbeLength >= startByte) {
      throw err;
    }
  }

  const probeSizes: number[] = [];
  if (
    initialProbeLength < EXTENDED_HEADER_PROBE_BYTES &&
    EXTENDED_HEADER_PROBE_BYTES < startByte
  ) {
    probeSizes.push(EXTENDED_HEADER_PROBE_BYTES);
  }
  if (initialProbeLength < startByte) {
    probeSizes.push(startByte);
  }

  let lastError: unknown;
  for (const probeLen of probeSizes) {
    const retryObj = await bucket.get(filePath, {
      range: { offset: 0, length: probeLen },
    });
    if (!isR2ObjectBody(retryObj)) {
      throw new Error(`Avro header range missing for ${filePath}`);
    }
    const retryBytes = new Uint8Array(await retryObj.arrayBuffer());
    try {
      const headerLength = parseOcfHeader(retryBytes).bodyOffset;
      if (headerLength > 0 && headerLength <= retryBytes.byteLength) {
        return retryBytes.slice(0, headerLength);
      }
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError ?? new Error(`Failed to parse Avro OCF header for ${filePath}`);
}

function resolveRangeByteLength(
  dataObject: R2ObjectBodyLike,
  startByte: number,
  requestedLength: number,
): number {
  const range = dataObject.range;
  if (
    range &&
    "length" in range &&
    typeof range.length === "number" &&
    range.length >= 0
  ) {
    return range.length;
  }
  if (typeof dataObject.size === "number" && dataObject.size >= startByte) {
    return Math.min(requestedLength, dataObject.size - startByte);
  }
  return requestedLength;
}

/**
 * Fetches an Avro OCF header via a small bounded prefix range (16 KiB initial probe,
 * expanding only if an unusually large schema exceeds the probe) in parallel with
 * the target data block range, and concatenates them as a zero-copy ReadableStream.
 *
 * Avoids the O(N^2) R2 read and Worker OOM caused by requesting `{ offset: 0, length: startByte }`.
 */
export async function fetchR2AvroBlockStream(
  bucket: R2BucketReadable,
  filePath: string,
  startByte: number,
  length: number,
): Promise<R2AvroBlockStreamResult> {
  if (startByte === 0) {
    const dataObject = await bucket.get(filePath, {
      range: { offset: 0, length },
    });
    if (!isR2ObjectBody(dataObject)) {
      return { ok: false, reason: "data_not_found" };
    }
    if (dataObject.body) {
      return {
        ok: true,
        stream: dataObject.body as unknown as ReadableStream<Uint8Array>,
        contentLength: resolveRangeByteLength(dataObject, 0, length),
      };
    }
    const raw = new Uint8Array(await dataObject.arrayBuffer());
    return {
      ok: true,
      stream: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(raw);
          controller.close();
        },
      }),
      contentLength: raw.byteLength,
    };
  }

  const initialProbeLength = Math.min(startByte, INITIAL_HEADER_PROBE_BYTES);
  const [prefixSettlement, dataSettlement] = await Promise.allSettled([
    bucket.get(filePath, {
      range: { offset: 0, length: initialProbeLength },
    }),
    bucket.get(filePath, {
      range: { offset: startByte, length },
    }),
  ]);

  if (prefixSettlement.status === "rejected" || dataSettlement.status === "rejected") {
    if (prefixSettlement.status === "fulfilled" && isR2ObjectBody(prefixSettlement.value)) {
      await prefixSettlement.value.body?.cancel?.().catch(() => {});
    }
    if (dataSettlement.status === "fulfilled" && isR2ObjectBody(dataSettlement.value)) {
      await dataSettlement.value.body?.cancel?.().catch(() => {});
    }
    throw prefixSettlement.status === "rejected"
      ? prefixSettlement.reason
      : (dataSettlement as PromiseRejectedResult).reason;
  }

  const prefixObject = prefixSettlement.value;
  const dataObject = dataSettlement.value;

  if (!isR2ObjectBody(prefixObject)) {
    if (isR2ObjectBody(dataObject) && dataObject.body) {
      await dataObject.body.cancel?.().catch(() => {});
    }
    return { ok: false, reason: "header_not_found" };
  }
  if (!isR2ObjectBody(dataObject)) {
    await prefixObject.body?.cancel?.().catch(() => {});
    return { ok: false, reason: "data_not_found" };
  }

  let headerBytes: Uint8Array;
  try {
    const initialPrefixBytes = new Uint8Array(await prefixObject.arrayBuffer());
    headerBytes = await readOcfHeaderBytes(
      bucket,
      filePath,
      startByte,
      initialPrefixBytes,
      initialProbeLength,
    );
  } catch (err) {
    await dataObject.body?.cancel?.().catch(() => {});
    throw err;
  }

  if (!dataObject.body) {
    const dataBytes = new Uint8Array(await dataObject.arrayBuffer());
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(headerBytes);
        controller.enqueue(dataBytes);
        controller.close();
      },
    });
    return {
      ok: true,
      stream,
      contentLength: headerBytes.byteLength + dataBytes.byteLength,
    };
  }

  const dataByteLength = resolveRangeByteLength(dataObject, startByte, length);
  const bodyReader = dataObject.body.getReader();
  let headerSent = false;

  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!headerSent) {
        headerSent = true;
        controller.enqueue(headerBytes);
        return;
      }
      const { done, value } = await bodyReader.read();
      if (done) {
        controller.close();
        return;
      }
      if (value) {
        controller.enqueue(value);
      }
    },
    async cancel(reason) {
      await bodyReader.cancel(reason);
    },
  });

  return {
    ok: true,
    stream,
    contentLength: headerBytes.byteLength + dataByteLength,
  };
}
