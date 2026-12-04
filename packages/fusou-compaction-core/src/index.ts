import { parseOcfHeader, type OcfHeader } from "./avro.js";

export interface MergeResult {
  merged: Uint8Array;
  boundaries: Array<{ sourceIndex: number; startByte: number; length: number }>;
  headerSize: number;
}

export interface MergeAvroOptions {
  /**
   * When true (default for null-codec OCFs), consolidates multiple uncompressed
   * Avro data blocks within each source slice into a single data block, stripping
   * redundant intermediate block framing and 16-byte sync markers.
   */
  reblock?: boolean;
}

export * from "./avro.js";

function readZigzagVarInt(data: Uint8Array, offset: number): { value: number; bytesRead: number } {
  const len = data.byteLength;
  if (offset >= len) {
    throw new Error("Cannot read varint: offset exceeds buffer");
  }

  let b = data[offset]!;
  if ((b & 0x80) === 0) {
    return { value: (b >>> 1) ^ -(b & 1), bytesRead: 1 };
  }

  let acc = b & 0x7f;
  if (offset + 1 >= len) throw new Error("Malformed varint");
  b = data[offset + 1]!;
  acc |= (b & 0x7f) << 7;
  if ((b & 0x80) === 0) {
    return { value: (acc >>> 1) ^ -(acc & 1), bytesRead: 2 };
  }

  if (offset + 2 >= len) throw new Error("Malformed varint");
  b = data[offset + 2]!;
  acc |= (b & 0x7f) << 14;
  if ((b & 0x80) === 0) {
    return { value: (acc >>> 1) ^ -(acc & 1), bytesRead: 3 };
  }

  if (offset + 3 >= len) throw new Error("Malformed varint");
  b = data[offset + 3]!;
  acc |= (b & 0x7f) << 21;
  if ((b & 0x80) === 0) {
    return { value: (acc >>> 1) ^ -(acc & 1), bytesRead: 4 };
  }

  let raw = BigInt(acc);
  let shift = 28n;
  let bytesRead = 4;
  while (offset + bytesRead < len && bytesRead < 10) {
    const byte = data[offset + bytesRead];
    if (byte === undefined) {
      throw new Error("Cannot read varint: byte is missing");
    }
    bytesRead += 1;
    raw |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      const decoded = (raw & 1n) === 0n ? raw >> 1n : -((raw + 1n) >> 1n);
      const value = Number(decoded);
      if (!Number.isSafeInteger(value)) {
        throw new Error("Varint exceeds safe integer range");
      }
      return { value, bytesRead };
    }
    shift += 7n;
  }

  throw new Error("Malformed varint");
}

function encodeZigzagVarInt(value: number): Uint8Array {
  if (!Number.isSafeInteger(value)) {
    throw new Error(`Cannot encode unsafe integer as varint: ${value}`);
  }
  if (value >= 0 && value <= 0x3fffffff) {
    let zigzag = value * 2;
    const bytes: number[] = [];
    while (zigzag > 0x7f) {
      bytes.push((zigzag & 0x7f) | 0x80);
      zigzag >>>= 7;
    }
    bytes.push(zigzag & 0x7f);
    return new Uint8Array(bytes);
  }
  const v = BigInt(value);
  let zigzag = v >= 0n ? v * 2n : -v * 2n - 1n;
  const bytes: number[] = [];
  while (zigzag > 0x7fn) {
    bytes.push(Number((zigzag & 0x7fn) | 0x80n));
    zigzag >>= 7n;
  }
  bytes.push(Number(zigzag & 0x7fn));
  return new Uint8Array(bytes);
}

function extractDataBlocksRaw(ocfData: Uint8Array, header: OcfHeader): Uint8Array {
  const dataStart = header.bodyOffset;
  if (dataStart >= ocfData.byteLength) return new Uint8Array(0);
  return ocfData.subarray(dataStart);
}

function markersEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function collectNullPayloadSlices(
  dataBlocks: Uint8Array,
  originalMarker: Uint8Array,
  outSlices: Uint8Array[],
): { count: number; payloadSize: number; blockCount: number; lastSyncPos: number } {
  let totalCount = 0;
  let totalPayloadSize = 0;
  let blocks = 0;
  let lastSyncPos = -1;
  let pos = 0;

  while (pos < dataBlocks.byteLength) {
    const { value: blockCount, bytesRead: countBytes } = readZigzagVarInt(dataBlocks, pos);
    pos += countBytes;

    if (blockCount === 0) {
      break;
    }
    if (blockCount < 0) {
      throw new Error("Invalid OCF block record count");
    }

    const { value: blockSize, bytesRead: sizeBytes } = readZigzagVarInt(dataBlocks, pos);
    pos += sizeBytes;

    if (!Number.isFinite(blockSize) || blockSize < 0) {
      throw new Error("Invalid OCF block size");
    }

    const syncPos = pos + blockSize;
    if (syncPos + 16 > dataBlocks.byteLength) {
      throw new Error("OCF block exceeds available bytes");
    }

    for (let i = 0; i < 16; i += 1) {
      const outputByte = dataBlocks[syncPos + i];
      const originalByte = originalMarker[i];
      if (outputByte === undefined || originalByte === undefined || outputByte !== originalByte) {
        throw new Error("Unexpected sync marker at OCF block boundary");
      }
    }

    outSlices.push(dataBlocks.subarray(pos, syncPos));
    totalCount += blockCount;
    totalPayloadSize += blockSize;
    blocks += 1;
    lastSyncPos = syncPos;
    pos = syncPos + 16;
  }

  return {
    count: totalCount,
    payloadSize: totalPayloadSize,
    blockCount: blocks,
    lastSyncPos,
  };
}

function rewriteSyncMarkers(
  dataBlocks: Uint8Array,
  originalMarker: Uint8Array,
  newMarker: Uint8Array,
): Uint8Array {
  if (dataBlocks.byteLength === 0) return dataBlocks;

  const isSame = originalMarker.every((b, i) => b === newMarker[i]);
  if (isSame) return dataBlocks;

  const out = new Uint8Array(dataBlocks);
  let pos = 0;
  while (pos < out.byteLength) {
    const { value: blockCount, bytesRead: countBytes } = readZigzagVarInt(out, pos);
    pos += countBytes;

    if (blockCount === 0) {
      break;
    }

    const { value: blockSize, bytesRead: sizeBytes } = readZigzagVarInt(out, pos);
    pos += sizeBytes;

    if (!Number.isFinite(blockSize) || blockSize < 0) {
      throw new Error("Invalid OCF block size");
    }

    const syncPos = pos + blockSize;
    if (syncPos + 16 > out.byteLength) {
      throw new Error("OCF block exceeds available bytes");
    }

    for (let i = 0; i < 16; i += 1) {
      const outputByte = out[syncPos + i];
      const originalByte = originalMarker[i];
      if (outputByte === undefined || originalByte === undefined || outputByte !== originalByte) {
        throw new Error("Unexpected sync marker at OCF block boundary");
      }
    }

    for (let i = 0; i < 16; i += 1) {
      const newByte = newMarker[i];
      if (newByte === undefined) {
        throw new Error("Replacement sync marker is incomplete");
      }
      out[syncPos + i] = newByte;
    }

    pos = syncPos + 16;
  }

  return out;
}

/**
 * Consolidates multiple uncompressed ('null' codec) Avro data blocks into a single
 * Avro data block while validating every sync marker.
 */
function consolidateNullDataBlocks(
  dataBlocks: Uint8Array,
  originalMarker: Uint8Array,
  newMarker: Uint8Array,
): Uint8Array {
  if (dataBlocks.byteLength === 0) return dataBlocks;

  const payloadSlices: Uint8Array[] = [];
  const { count: totalCount, payloadSize: totalPayloadSize, blockCount, lastSyncPos } =
    collectNullPayloadSlices(dataBlocks, originalMarker, payloadSlices);

  if (blockCount === 0 || totalCount === 0) {
    return new Uint8Array(0);
  }

  if (blockCount === 1) {
    const trimmed = dataBlocks.subarray(0, lastSyncPos + 16);
    if (markersEqual(originalMarker, newMarker)) {
      return trimmed;
    }
    if (newMarker.byteLength < 16) {
      throw new Error("Replacement sync marker is incomplete");
    }
    const out = new Uint8Array(trimmed);
    out.set(newMarker.subarray(0, 16), lastSyncPos);
    return out;
  }

  const encodedCount = encodeZigzagVarInt(totalCount);
  const encodedSize = encodeZigzagVarInt(totalPayloadSize);
  const out = new Uint8Array(
    encodedCount.byteLength + encodedSize.byteLength + totalPayloadSize + 16,
  );
  let writeOffset = 0;
  out.set(encodedCount, writeOffset);
  writeOffset += encodedCount.byteLength;
  out.set(encodedSize, writeOffset);
  writeOffset += encodedSize.byteLength;
  for (const slice of payloadSlices) {
    out.set(slice, writeOffset);
    writeOffset += slice.byteLength;
  }
  out.set(newMarker, writeOffset);
  return out;
}

function schemaComparisonEncoding(schema: unknown): string {
  const normalize = (value: unknown, schemaPosition: boolean): unknown => {
    if (Array.isArray(value)) return value.map((item) => normalize(item, schemaPosition));
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([key]) => !schemaPosition || key !== "doc")
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, child]) => [
          key,
          normalize(child, schemaPosition && ["type", "fields", "items", "values"].includes(key)),
        ]),
    );
  };
  return JSON.stringify(normalize(schema, true));
}

function mergeAvroOCFWithBoundariesInternal(
  ocfDataArray: Uint8Array[],
  options?: MergeAvroOptions,
): { result: MergeResult; codec: string; syncMarker: Uint8Array } {
  if (ocfDataArray.length === 0) throw new Error("Cannot merge empty OCF array");

  const first = ocfDataArray[0];
  if (first === undefined) throw new Error("Cannot merge empty OCF array");
  const unifiedHeader = parseOcfHeader(first);
  const unifiedCodec = unifiedHeader.codec ?? "null";
  const unifiedSchemaRaw = unifiedHeader.metadata["avro.schema"];
  let schemaEncoding: string | undefined;
  const getUnifiedSchemaEncoding = () => {
    if (schemaEncoding === undefined) {
      schemaEncoding = schemaComparisonEncoding(unifiedHeader.schema);
    }
    return schemaEncoding;
  };
  const headerSize = unifiedHeader.bodyOffset;
  const shouldReblock = (options?.reblock ?? true) && unifiedCodec === "null";

  const dataBlocksList: Uint8Array[] = [];
  const boundaries: Array<{ sourceIndex: number; startByte: number; length: number }> = [];
  let runningDataBytes = 0;

  for (let i = 0; i < ocfDataArray.length; i += 1) {
    const source = ocfDataArray[i];
    if (source === undefined) throw new Error("OCF source is missing");
    const sourceHeader = i === 0 ? unifiedHeader : parseOcfHeader(source);
    const sourceCodec = sourceHeader.codec ?? "null";
    if (sourceCodec !== unifiedCodec) {
      throw new Error("Cannot merge incompatible Avro codecs");
    }
    if (
      i > 0 &&
      sourceHeader.metadata["avro.schema"] !== unifiedSchemaRaw &&
      schemaComparisonEncoding(sourceHeader.schema) !== getUnifiedSchemaEncoding()
    ) {
      throw new Error("Cannot merge incompatible Avro schemas");
    }
    const rawBlocks = extractDataBlocksRaw(source, sourceHeader);
    const rewritten =
      shouldReblock && sourceCodec === "null"
        ? consolidateNullDataBlocks(rawBlocks, sourceHeader.syncMarker, unifiedHeader.syncMarker)
        : rewriteSyncMarkers(rawBlocks, sourceHeader.syncMarker, unifiedHeader.syncMarker);
    boundaries.push({
      sourceIndex: i,
      startByte: headerSize + runningDataBytes,
      length: rewritten.byteLength,
    });
    dataBlocksList.push(rewritten);
    runningDataBytes += rewritten.byteLength;
  }

  const merged = new Uint8Array(headerSize + runningDataBytes);
  merged.set(first.subarray(0, headerSize), 0);
  let offset = headerSize;
  for (const block of dataBlocksList) {
    merged.set(block, offset);
    offset += block.byteLength;
  }

  return {
    result: { merged, boundaries, headerSize },
    codec: unifiedCodec,
    syncMarker: unifiedHeader.syncMarker,
  };
}

export function mergeAvroOCFWithBoundaries(
  ocfDataArray: Uint8Array[],
  options?: MergeAvroOptions,
): MergeResult {
  return mergeAvroOCFWithBoundariesInternal(ocfDataArray, options).result;
}

export function mergeAvroOCF(
  ocfDataArray: Uint8Array[],
  options?: MergeAvroOptions,
): Uint8Array {
  if (ocfDataArray.length === 0) throw new Error("Cannot merge empty OCF array");
  const first = ocfDataArray[0];
  if (first === undefined) throw new Error("Cannot merge empty OCF array");

  const unifiedHeader = parseOcfHeader(first);
  const unifiedCodec = unifiedHeader.codec ?? "null";
  const shouldReblock = (options?.reblock ?? true) && unifiedCodec === "null";

  if (!shouldReblock) {
    return mergeAvroOCFWithBoundariesInternal(ocfDataArray, options).result.merged;
  }

  const unifiedSchemaRaw = unifiedHeader.metadata["avro.schema"];
  let schemaEncoding: string | undefined;
  const getUnifiedSchemaEncoding = () => {
    if (schemaEncoding === undefined) {
      schemaEncoding = schemaComparisonEncoding(unifiedHeader.schema);
    }
    return schemaEncoding;
  };
  const headerSize = unifiedHeader.bodyOffset;
  const payloadSlices: Uint8Array[] = [];
  let totalCount = 0;
  let totalPayloadSize = 0;

  for (let i = 0; i < ocfDataArray.length; i += 1) {
    const source = ocfDataArray[i];
    if (source === undefined) throw new Error("OCF source is missing");
    const sourceHeader = i === 0 ? unifiedHeader : parseOcfHeader(source);
    const sourceCodec = sourceHeader.codec ?? "null";
    if (sourceCodec !== unifiedCodec) {
      throw new Error("Cannot merge incompatible Avro codecs");
    }
    if (
      i > 0 &&
      sourceHeader.metadata["avro.schema"] !== unifiedSchemaRaw &&
      schemaComparisonEncoding(sourceHeader.schema) !== getUnifiedSchemaEncoding()
    ) {
      throw new Error("Cannot merge incompatible Avro schemas");
    }
    const rawBlocks = extractDataBlocksRaw(source, sourceHeader);
    if (rawBlocks.byteLength === 0) continue;
    const collected = collectNullPayloadSlices(rawBlocks, sourceHeader.syncMarker, payloadSlices);
    totalCount += collected.count;
    totalPayloadSize += collected.payloadSize;
  }

  if (payloadSlices.length === 0 || totalCount === 0) {
    return first.slice(0, headerSize);
  }

  const encodedCount = encodeZigzagVarInt(totalCount);
  const encodedSize = encodeZigzagVarInt(totalPayloadSize);
  const out = new Uint8Array(
    headerSize + encodedCount.byteLength + encodedSize.byteLength + totalPayloadSize + 16,
  );
  let writeOffset = 0;
  out.set(first.subarray(0, headerSize), writeOffset);
  writeOffset += headerSize;
  out.set(encodedCount, writeOffset);
  writeOffset += encodedCount.byteLength;
  out.set(encodedSize, writeOffset);
  writeOffset += encodedSize.byteLength;
  for (const slice of payloadSlices) {
    out.set(slice, writeOffset);
    writeOffset += slice.byteLength;
  }
  out.set(unifiedHeader.syncMarker, writeOffset);
  return out;
}

export function mergeAvroOCFBuffers(bufferArray: ArrayBuffer[]): ArrayBuffer {
  const uint8Array = mergeAvroOCF(bufferArray.map((b) => new Uint8Array(b)));
  const buffer = uint8Array.buffer;
  if (buffer instanceof SharedArrayBuffer) {
    const ab = new ArrayBuffer(uint8Array.byteLength);
    new Uint8Array(ab).set(uint8Array);
    return ab;
  }
  if (uint8Array.byteOffset === 0 && uint8Array.byteLength === buffer.byteLength) {
    return buffer;
  }
  return buffer.slice(uint8Array.byteOffset, uint8Array.byteOffset + uint8Array.byteLength);
}
export * from "./snapshots.js";
