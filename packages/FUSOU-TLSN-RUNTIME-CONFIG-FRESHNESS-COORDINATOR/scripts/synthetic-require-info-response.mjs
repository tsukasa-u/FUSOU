import { createHash } from "node:crypto";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";

export const SYNTHETIC_RESPONSE_PROFILES = Object.freeze([
  "repeated",
  "structured",
  "lower-compressibility",
]);

export const SYNTHETIC_RESPONSE_TARGET_BYTES = 169_994;
export const SYNTHETIC_RESPONSE_CHUNKS = 18;
export const SYNTHETIC_MEMBER_ID = 16_189_463;

const chunkDelimiter = Buffer.from("\r\n", "ascii");
const finalChunk = Buffer.from("0\r\n\r\n", "ascii");
const gzipResponseProfiles = Object.freeze(["structured", "lower-compressibility"]);
const itemNames = Object.freeze(
  Array.from({ length: 64 }, (_, index) => `synthetic-item-${String(index).padStart(2, "0")}`),
);

function itemForProfile(profile, index) {
  if (profile === "repeated") {
    return {
      api_id: (index % 8) + 1,
      api_slot: index % 4,
      api_count: 1,
      api_level: 10,
      api_type: 1,
      api_name: `synthetic-item-${String(index % 4).padStart(2, "0")}`,
    };
  }
  if (profile === "structured") {
    return {
      api_id: (index % 127) + 1,
      api_slot: index % 42,
      api_count: (index % 9) + 1,
      api_level: (index % 99) + 1,
      api_type: (index % 12) + 1,
      api_name: itemNames[(index * 17) % itemNames.length],
    };
  }
  if (profile === "lower-compressibility") {
    return {
      api_id: 100_000 + index,
      api_slot: (index * 37) % 997,
      api_count: ((index * 7_919) % 9_999) + 1,
      api_level: ((index * 13) % 100) + 1,
      api_type: ((index * 17) % 97) + 1,
      api_name: `synthetic-item-${String((index * 37) % 1_024).padStart(4, "0")}`,
    };
  }
  throw new Error(`unknown synthetic response profile: ${profile}`);
}

function jsonBody(profile, itemCount) {
  return Buffer.from(
    `svdata=${JSON.stringify({
      api_result: 1,
      api_data: {
        api_basic: {
          api_member_id: SYNTHETIC_MEMBER_ID,
          api_level: 120,
          api_nickname: "synthetic-fleet",
        },
        api_items: Array.from({ length: itemCount }, (_, index) => itemForProfile(profile, index)),
      },
    })}`,
    "utf8",
  );
}

function frameChunkedBody(body, contentEncoding = "identity") {
  const responseHeaders = Buffer.from(
    `HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n${
      contentEncoding === "gzip" ? "Content-Encoding: gzip\r\n" : ""
    }Transfer-Encoding: chunked\r\nConnection: close\r\n\r\n`,
    "ascii",
  );
  const chunkSize = Math.ceil(body.length / SYNTHETIC_RESPONSE_CHUNKS);
  const chunks = [responseHeaders];
  let offset = 0;
  for (let index = 0; index < SYNTHETIC_RESPONSE_CHUNKS; index += 1) {
    const length = Math.min(chunkSize, body.length - offset);
    if (length <= 0) throw new Error("synthetic response cannot produce 18 non-empty chunks");
    chunks.push(Buffer.from(`${length.toString(16)}\r\n`, "ascii"));
    chunks.push(body.subarray(offset, offset + length));
    chunks.push(chunkDelimiter);
    offset += length;
  }
  if (offset !== body.length) throw new Error("synthetic chunk framing did not consume the JSON body");
  chunks.push(finalChunk);
  return Buffer.concat(chunks);
}

function wireForItemCount(profile, itemCount) {
  return frameChunkedBody(jsonBody(profile, itemCount));
}

function closestItemCount(profile, targetBytes) {
  let low = 1;
  let high = 5_000;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (wireForItemCount(profile, middle).length < targetBytes) low = middle + 1;
    else high = middle;
  }
  let best = low;
  let bestDelta = Math.abs(wireForItemCount(profile, best).length - targetBytes);
  for (let candidate = Math.max(1, low - 2); candidate <= low + 2; candidate += 1) {
    const delta = Math.abs(wireForItemCount(profile, candidate).length - targetBytes);
    if (delta < bestDelta) {
      best = candidate;
      bestDelta = delta;
    }
  }
  return best;
}

function sha256Base64Url(bytes) {
  return createHash("sha256").update(bytes).digest("base64url");
}

export function buildSyntheticRequireInfoResponse(
  profile,
  targetBytes = SYNTHETIC_RESPONSE_TARGET_BYTES,
  { contentEncoding = "identity" } = {},
) {
  if (!SYNTHETIC_RESPONSE_PROFILES.includes(profile)) {
    throw new Error(`unsupported synthetic response profile: ${profile}`);
  }
  if (!Number.isSafeInteger(targetBytes) || targetBytes < 1) {
    throw new Error("target response size must be a positive safe integer");
  }
  if (!["identity", "gzip"].includes(contentEncoding)) {
    throw new Error("synthetic response content encoding is unsupported");
  }
  const itemCount = closestItemCount(profile, targetBytes);
  const body = jsonBody(profile, itemCount);
  const identityWire = frameChunkedBody(body);
  const encodedBody = contentEncoding === "gzip" ? gzipSync(body) : body;
  const wire = contentEncoding === "gzip"
    ? frameChunkedBody(encodedBody, contentEncoding)
    : identityWire;
  const metrics = {
    profile,
    target_wire_bytes: targetBytes,
    wire_bytes: wire.length,
    uncompressed_wire_bytes: identityWire.length,
    wire_delta_bytes: identityWire.length - targetBytes,
    wire_sha256: sha256Base64Url(wire),
    encoded_body_bytes: encodedBody.length,
    wire_gzip_bytes: gzipSync(identityWire).length,
    json_bytes: body.length,
    json_gzip_bytes: gzipSync(body).length,
    chunk_count: SYNTHETIC_RESPONSE_CHUNKS,
    item_count: itemCount,
    transfer_encoding: "chunked",
    content_encoding: contentEncoding,
  };
  return { wire, metrics };
}

export async function writeSyntheticRequireInfoResponses(outputDirectory) {
  const directory = resolve(outputDirectory);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);
  const results = [];
  for (const profile of SYNTHETIC_RESPONSE_PROFILES) {
    const { wire, metrics } = buildSyntheticRequireInfoResponse(profile);
    const filename = `response-${profile}.http`;
    await writeFile(resolve(directory, filename), wire, { flag: "wx", mode: 0o600 });
    results.push({ ...metrics, filename });
  }
  const manifestPath = resolve(directory, "manifest.json");
  await writeFile(manifestPath, `${JSON.stringify(results, null, 2)}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  await chmod(manifestPath, 0o600);
  return results;
}

export async function writeSyntheticRequireInfoGzipResponses(outputDirectory) {
  const directory = resolve(outputDirectory);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);
  const results = [];
  for (const profile of gzipResponseProfiles) {
    const { wire, metrics } = buildSyntheticRequireInfoResponse(
      profile,
      SYNTHETIC_RESPONSE_TARGET_BYTES,
      { contentEncoding: "gzip" },
    );
    const filename = `response-${profile}-gzip.http`;
    await writeFile(resolve(directory, filename), wire, { flag: "wx", mode: 0o600 });
    results.push({ ...metrics, filename });
  }
  const manifestPath = resolve(directory, "manifest-gzip.json");
  await writeFile(manifestPath, `${JSON.stringify(results, null, 2)}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  await chmod(manifestPath, 0o600);
  return results;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const outputDirectory = process.argv[2];
  const encoding = process.argv[3] ?? "identity";
  if (!outputDirectory || process.argv.length > 4 || !["identity", "gzip"].includes(encoding)) {
    throw new Error("usage: node synthetic-require-info-response.mjs <private-output-directory> [identity|gzip]");
  }
  const results = encoding === "gzip"
    ? await writeSyntheticRequireInfoGzipResponses(outputDirectory)
    : await writeSyntheticRequireInfoResponses(outputDirectory);
  process.stdout.write(`${JSON.stringify(results)}\n`);
}
