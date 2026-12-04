import { parseOcfHeader, type OcfHeader } from "@fusou/compaction-core";

export function inspectAvroFramesWithHeader(bytes: Uint8Array): {
  recordCount: number;
  codec: string;
  header: OcfHeader;
} {
  const header = parseOcfHeader(bytes);
  let offset = header.bodyOffset;
  const len = bytes.byteLength;
  const readLong = () => {
    if (offset >= len) throw new Error("Truncated Avro block framing");
    let b = bytes[offset++]!;
    if ((b & 0x80) === 0) return (b >>> 1) ^ -(b & 1);

    let acc = b & 0x7f;
    if (offset >= len) throw new Error("Truncated Avro block framing");
    b = bytes[offset++]!;
    acc |= (b & 0x7f) << 7;
    if ((b & 0x80) === 0) return (acc >>> 1) ^ -(acc & 1);

    if (offset >= len) throw new Error("Truncated Avro block framing");
    b = bytes[offset++]!;
    acc |= (b & 0x7f) << 14;
    if ((b & 0x80) === 0) return (acc >>> 1) ^ -(acc & 1);

    if (offset >= len) throw new Error("Truncated Avro block framing");
    b = bytes[offset++]!;
    acc |= (b & 0x7f) << 21;
    if ((b & 0x80) === 0) return (acc >>> 1) ^ -(acc & 1);

    let raw = BigInt(acc);
    for (let shift = 28n; shift < 70n; shift += 7n) {
      const byte = bytes[offset++];
      if (byte === undefined) throw new Error("Truncated Avro block framing");
      raw |= BigInt(byte & 0x7f) << shift;
      if (!(byte & 0x80)) {
        const value = Number((raw & 1n) === 0n ? raw >> 1n : -((raw + 1n) >> 1n));
        if (!Number.isSafeInteger(value)) throw new Error("Unsafe Avro block size/count");
        return value;
      }
    }
    throw new Error("Invalid Avro block varint");
  };
  let recordCount = 0;
  while (offset < len) {
    const count = readLong();
    const size = readLong();
    if (count <= 0 || size < 0 || size > len - offset - 16) {
      throw new Error("Invalid Avro block size/count");
    }
    offset += size;
    for (let i = 0; i < 16; i++) {
      if (bytes[offset + i] !== header.syncMarker[i]) throw new Error("Avro sync marker mismatch");
    }
    offset += 16;
    recordCount += count;
    if (!Number.isSafeInteger(recordCount)) throw new Error("Unsafe Avro record count");
  }
  return { recordCount, codec: header.codec ?? "null", header };
}

export function inspectAvroFrames(bytes: Uint8Array): { recordCount: number; codec: string } {
  const { recordCount, codec } = inspectAvroFramesWithHeader(bytes);
  return { recordCount, codec };
}
