import { Hono } from "hono";
import type { R2ObjectBody } from "@cloudflare/workers-types";
import { promisify } from "node:util";
import { brotliDecompress } from "node:zlib";
const brotliDecompressAsync = promisify(brotliDecompress);
import type { Bindings, R2BucketBinding } from "../types";
import {
  MAX_UPLOAD_BYTES,
  CACHE_CONTROL,
  CORS_HEADERS,
  SIGNED_URL_TTL_SECONDS,
  SAFE_MIME_BY_EXTENSION,
} from "../constants";
import {
  extractBearer,
  validateJWT,
  resolveAllowedExtensions,
  resolveDatasetTokenRevocationConfig,
  validateDatasetTokenSecret,
  validateDatasetTokenWithConstraints,
  sanitizeKey,
  sanitizeFileName,
  violatesAllowList,
  parseSize,
  createEnvContext,
  getEnv,
  timingSafeEqual,
} from "../utils";
import { handleTwoStageUpload } from "../utils/upload";
import {
  bumpAssetIndexRevision,
  getAssetSyncKeysResponse,
} from "../utils/asset-index-cache";
import {
  AssetKeyRowSchema,
  AssetContentHashRowSchema,
  AssetHashLookupRowSchema,
  CacheClearKeysSchema,
  EquipImageMapCacheSchema,
  parseAssetKeyRows,
  ShipBannerMapCacheSchema,
  ShipCardMapCacheSchema,
  ShipIconMapCacheSchema,
  SpriteAtlasSchema,
} from "../schemas/assets";
import { AssetUploadTokenPayloadSchema } from "../schemas/tokens";

const app = new Hono<{ Bindings: Bindings }>();
const TRANSPARENT_PNG_1X1 = new Uint8Array([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0,
  0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 11, 73, 68, 65, 84, 120,
  156, 99, 0, 1, 0, 0, 5, 0, 1, 13, 10, 45, 180, 0, 0, 0, 0, 73, 69, 78, 68,
  174, 66, 96, 130,
]);

const UTF8_DECODER = new TextDecoder();

function isLikelyPlainJsonBytes(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.byteLength; i++) {
    const b = bytes[i];
    if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) continue;
    return b === 0x7b || b === 0x5b;
  }
  return false;
}

function matchesIfNoneMatch(
  ifNoneMatch: string | undefined,
  etag: string | undefined,
): boolean {
  if (!ifNoneMatch || !etag) return false;
  const tags = ifNoneMatch
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
  return tags.includes("*") || tags.includes(etag) || tags.includes(`W/${etag}`);
}

async function decodeAtlasJson(raw: Uint8Array): Promise<{ text: string; parsed: unknown }> {
  if (isLikelyPlainJsonBytes(raw)) {
    const text = UTF8_DECODER.decode(raw);
    try {
      return { text, parsed: JSON.parse(text) };
    } catch {
      // Fall through to Brotli decompression
    }
  }
  const decompressed = await brotliDecompressAsync(raw);
  const text = decompressed.toString("utf8");
  return { text, parsed: JSON.parse(text) };
}

async function streamR2ImageResponse(
  r2Object: R2ObjectBody,
  cacheControl: string,
  etag: string,
): Promise<Response> {
  if (r2Object.body) {
    const headers: Record<string, string> = {
      "Content-Type": "image/png",
      "Cache-Control": cacheControl,
      ETag: etag,
      ...CORS_HEADERS,
    };
    if (typeof r2Object.size === "number" && r2Object.size >= 0) {
      headers["Content-Length"] = String(r2Object.size);
    }
    return new Response(r2Object.body as unknown as BodyInit, {
      status: 200,
      headers,
    });
  }
  const body = await r2Object.arrayBuffer();
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "image/png",
      "Content-Length": String(body.byteLength),
      "Cache-Control": cacheControl,
      ETag: etag,
      ...CORS_HEADERS,
    },
  });
}

async function listAllAssetKeys(
  bucket: R2BucketBinding,
  prefix: string,
): Promise<Array<{ key: string }>> {
  const objects: Array<{ key: string }> = [];
  let cursor: string | undefined;

  while (true) {
    const listed = cursor === undefined
      ? await bucket.list({ prefix, limit: 1000 })
      : await bucket.list({ prefix, limit: 1000, cursor });
    objects.push(...listed.objects.map(({ key }) => ({ key })));
    if (!listed.truncated || !listed.cursor) break;
    cursor = listed.cursor;
  }

  return objects;
}

// OPTIONS（CORS）
app.options(
  "*",
  (_c) => new Response(null, { status: 204, headers: CORS_HEADERS }),
);

// POST /upload
app.post("/upload", async (c) => {
  const envCtx = createEnvContext(c);
  const bucket = envCtx.runtime["ASSET_SYNC_BUCKET"];
  const db = envCtx.runtime["ASSET_INDEX_DB"];
  const signingSecret = getEnv(envCtx, "ASSET_UPLOAD_SIGNING_SECRET");

  if (!bucket || !db || !signingSecret) {
    console.error("[asset-sync] missing bindings", {
      hasBucket: !!bucket,
      hasDb: !!db,
      hasSigningSecret: !!signingSecret,
      envKeys: Object.keys(envCtx.runtime || {}),
    });
    return c.json({ error: "Asset sync bucket not configured" }, 503);
  }

  const allowedExtensions = resolveAllowedExtensions(
    getEnv(envCtx, "ASSET_SYNC_ALLOWED_EXTENSIONS"),
  );

  return handleTwoStageUpload(c, {
    bucket,
    signingSecret,
    tokenPayloadSchema: AssetUploadTokenPayloadSchema,
    requireDatasetToken: true,
    tokenTTL: SIGNED_URL_TTL_SECONDS,
    maxBodySize: MAX_UPLOAD_BYTES,

    // Preparation validation - check extension, size, hash, uniqueness
    preparationValidator: async (body, _user) => {
      const key = sanitizeKey(
        typeof body["key"] === "string" ? body["key"] : null,
      );
      if (!key) {
        return c.json({ error: "Invalid or empty key" }, 400);
      }

      const relativePath = sanitizeKey(
        typeof body["relative_path"] === "string"
          ? body["relative_path"]
          : null,
      );
      if (!relativePath) {
        return c.json({ error: "Invalid relative_path" }, 400);
      }

      const declaredSize = parseSize(
        typeof body["file_size"] === "string" ? body["file_size"] : undefined,
      );
      if (
        !declaredSize ||
        declaredSize <= 0 ||
        declaredSize > MAX_UPLOAD_BYTES
      ) {
        return c.json({ error: "Invalid file size" }, 400);
      }

      const contentHash =
        typeof body["content_hash"] === "string"
          ? body["content_hash"].trim()
          : "";
      if (!contentHash) {
        return c.json({ error: "content_hash (SHA-256) is required" }, 400);
      }

      const fileName = sanitizeFileName(
        typeof body["file_name"] === "string" ? body["file_name"] : null,
      );
      const candidateNames = [fileName, key, relativePath];

      if (violatesAllowList(candidateNames, allowedExtensions)) {
        return c.json(
          { error: "This file type is not allowed for upload" },
          415,
        );
      }

      // Check if file exists and compare content_hash for updates
      try {
        const existingStmt = db.prepare(
          "SELECT content_hash FROM files WHERE key = ? LIMIT 1",
        );
        const existingRes = await existingStmt.bind(key).first();

        if (existingRes) {
          const parsedExisting = AssetContentHashRowSchema.safeParse(existingRes);
          if (!parsedExisting.success) {
            return c.json({ error: "Invalid asset index row" }, 500);
          }
          const existingHash = parsedExisting.data.content_hash ?? null;
          if (existingHash === contentHash) {
            // Content unchanged - return 409 Conflict
            return c.json(
              { error: "Asset already exists and content has not changed" },
              409,
            );
          }
          // Content updated - allow re-upload
          console.info(
            `Asset ${key} content updated, proceeding with re-upload`,
          );
        }
      } catch (err) {
        // If query fails, continue with upload (table may not have content_hash column yet)
        console.warn(
          "[asset-sync] Could not check existing content_hash:",
          String(err),
        );
      }

      const cachesToClear: string[] = [];
      if (key.includes("/ship/banner/")) cachesToClear.push("cache:ship-banner-map");
      if (key.includes("/ship/card/")) cachesToClear.push("cache:ship-card-map");
      if (key.includes("/ship/reward_icon/")) cachesToClear.push("cache:ship-icon-map");
      if (key.includes("/slot/card/") || key.includes("/slot/item_on/") || key.includes("/slot/item_up/")) cachesToClear.push("cache:equip-image-map");

      return {
        tokenPayload: {
          key,
          relative_path: relativePath,
          declared_size: declaredSize,
          file_name: fileName,
          content_hash: contentHash,
          caches_to_clear: JSON.stringify(cachesToClear),
        },
        fields: {
          key,
          relative_path: relativePath,
          declared_size: declaredSize,
          file_name: fileName,
        },
      };
    },

    // Execution processing - validate size, upload to R2, record to D1
    executionProcessor: async (tokenPayload, data, user) => {
      const key = tokenPayload["key"];
      const declaredSize = tokenPayload["declared_size"];

      if (typeof key !== "string" || !key || !declaredSize) {
        return c.json({ error: "Invalid token payload" }, 400);
      }

      // Verify content_hash of uploaded data against the hash committed in Stage 1.
      const expectedHash = String(
        tokenPayload["content_hash"] ?? "",
      ).toLowerCase();
      if (!expectedHash) {
        return c.json(
          { error: "Invalid token payload (missing content_hash)" },
          400,
        );
      }
      const actualHashBuf = await crypto.subtle.digest(
        "SHA-256",
        data as unknown as BufferSource,
      );
      const actualHash = Array.from(new Uint8Array(actualHashBuf))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("")
        .toLowerCase();
      if (!timingSafeEqual(actualHash, expectedHash)) {
        console.warn("[asset-sync] Content hash mismatch", {
          key,
          expected: expectedHash,
          actual: actualHash,
        });
        return c.json(
          { error: "Content hash mismatch - data may be corrupted" },
          400,
        );
      }

      const uploadBytes = data.slice().buffer as ArrayBuffer;
      const result = await bucket.put(key, uploadBytes, {
        httpMetadata: {
          contentType: "application/octet-stream",
          cacheControl: CACHE_CONTROL,
        },
        customMetadata: { uploaded_by: user.id },
      });

      const storedSize = result?.size || 0;
      const uploadedAt = Date.now();

      const stmt = db.prepare(
        "INSERT OR REPLACE INTO files (key, size, uploaded_at, content_type, uploader_id, finder_tag, metadata, content_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      );

      await stmt
        .bind(
          key,
          storedSize,
          uploadedAt,
          "application/octet-stream",
          user.id,
          null,
          JSON.stringify({ synced_at: uploadedAt }),
          tokenPayload["content_hash"],
          new Date(uploadedAt).toISOString(),
        )
        .run();

      await bumpAssetIndexRevision(db, uploadedAt);

      const kv = envCtx.runtime["ASSET_SYNC_INDEX_KV"];
      if (kv && typeof tokenPayload["caches_to_clear"] === "string") {
        try {
          const parsedCachesToClear = CacheClearKeysSchema.safeParse(
            JSON.parse(tokenPayload["caches_to_clear"]),
          );
          if (!parsedCachesToClear.success) {
            throw new Error("Invalid cache clear keys");
          }
          for (const cacheKey of parsedCachesToClear.data) {
            await kv.delete(cacheKey);
            console.info(`[asset-sync] Cleared KV cache: ${cacheKey}`);
          }
        } catch (kvErr) {
          console.warn("[asset-sync] Failed to clear KV caches:", kvErr);
        }
      }

      return {
        response: { key, size: storedSize },
      };
    },
  });
});

// GET /keys
// Supports incremental sync via optional 'since' query parameter (ms since epoch)
// When 'since' is provided, returns only files with uploaded_at > since
app.get("/keys", async (c) => {
  const envCtx = createEnvContext(c);

  // Accept either v2 X-Dataset-Token (preferred for FUSOU-APP) or legacy Supabase Bearer JWT.
  const datasetTokenHeader = c.req.header("X-Dataset-Token")?.trim();
  if (datasetTokenHeader) {
    const datasetTokenSecret = getEnv(envCtx, "DATASET_TOKEN_SECRET");
    const secretValidation = validateDatasetTokenSecret(datasetTokenSecret);
    if (!secretValidation.ok) {
      return c.json({ error: secretValidation.error }, 500);
    }
    const tokenValidation = await validateDatasetTokenWithConstraints({
      token: datasetTokenHeader,
      secret: datasetTokenSecret,
      revocation: resolveDatasetTokenRevocationConfig(envCtx),
    });
    if (!tokenValidation.ok || !tokenValidation.token) {
      return c.json(
        { error: tokenValidation.error ?? "Invalid or expired dataset_token" },
        tokenValidation.status ?? 401,
      );
    }
  } else {
    const authHeader = c.req.header("Authorization");
    const accessToken = extractBearer(authHeader);

    if (!accessToken) {
      return c.json(
        { error: "Missing X-Dataset-Token or Authorization bearer token" },
        401,
      );
    }

    const supabaseUser = await validateJWT(accessToken);

    if (!supabaseUser) {
      return c.json({ error: "Invalid or expired JWT token" }, 401);
    }
  }

  const db = envCtx.runtime["ASSET_INDEX_DB"];
  const kv = envCtx.runtime["ASSET_SYNC_INDEX_KV"];

  if (!db) {
    return c.json({ error: "ASSET_INDEX_DB is not configured" }, 503);
  }

  if (!kv) {
    return c.json({ error: "ASSET_SYNC_INDEX_KV is not configured" }, 503);
  }

  // Parse optional 'since' parameter for incremental sync
  const sinceParam = c.req.query("since");
  let sinceMs: number | null = null;
  if (sinceParam) {
    const parsed = parseInt(sinceParam, 10);
    if (!Number.isNaN(parsed) && parsed > 0) {
      sinceMs = parsed;
      console.log(`GET /keys: incremental sync requested, since=${sinceMs}`);
    }
  }

  try {
    const payload = await getAssetSyncKeysResponse({
      db,
      kv,
      sinceMs,
    });

    console.log(
      `GET /keys: returning ${payload.items.length} items (incremental=${payload.incremental}, cached=${payload.cached}, degraded=${payload.degraded === true})`,
    );

    return c.json(payload);
  } catch (e) {
    console.error("GET /keys: error", e);
    return c.json({ error: "Failed to list assets" }, 502);
  }
});

// GET /check-hash
// Check if a file with the same content hash already exists
app.get("/check-hash", async (c) => {
  // Require valid Supabase access token (same as GET /keys)
  const accessToken = extractBearer(c.req.header("Authorization"));
  if (!accessToken) {
    return c.json({ error: "Missing Authorization bearer token" }, 401);
  }
  const supabaseUser = await validateJWT(accessToken);
  if (!supabaseUser) {
    return c.json({ error: "Invalid or expired JWT token" }, 401);
  }

  const envCtx = createEnvContext(c);
  const db = envCtx.runtime["ASSET_INDEX_DB"];

  if (!db) {
    return c.json({ error: "Database not configured" }, 503);
  }

  const contentHash = c.req.query("hash");
  if (!contentHash) {
    return c.json({ error: "Missing hash parameter" }, 400);
  }

  try {
    const stmt = db.prepare(
      "SELECT key, size, uploaded_at FROM files WHERE content_hash = ? LIMIT 1",
    );
    const result = await stmt.bind(contentHash).first();

    if (result) {
      const parsedResult = AssetHashLookupRowSchema.safeParse(result);
      if (!parsedResult.success) {
        return c.json({ error: "Invalid asset lookup row" }, 500);
      }
      const file = parsedResult.data;
      return c.json({
        exists: true,
        file: {
          key: file.key,
          size: file.size,
          uploadedAt: file.uploaded_at,
        },
      });
    } else {
      return c.json({ exists: false });
    }
  } catch (err) {
    console.error("[asset-sync] hash check error", err);
    return c.json({ error: "Failed to check hash" }, 500);
  }
});

// GET /mime
app.get("/mime", async (c) => {
  return c.json(SAFE_MIME_BY_EXTENSION);
});

/**
 * GET /ship-banner-map - Bulk mapping of ship IDs to R2 keys
 *
 * Returns a JSON object { base_url, banners: { [shipId]: r2Key } }
 * so the client can construct direct R2 URLs: `${base_url}/${r2Key}`
 *
 * Heavily cached — banner keys rarely change.
 * No authentication required — public reference data.
 */
app.get("/ship-banner-map", async (c) => {
  const envCtx = createEnvContext(c);
  const db = envCtx.runtime["ASSET_INDEX_DB"];
  const bucket = envCtx.runtime["ASSET_SYNC_BUCKET"];
  const kv = envCtx.runtime["ASSET_SYNC_INDEX_KV"];
  const assetBaseUrl = getEnv(envCtx, "ASSET_BASE_URL") || "";

  const cacheControl = envCtx.isDev
    ? "public, max-age=600, stale-while-revalidate=3600"
    : "public, max-age=2592000, stale-while-revalidate=2592000";

  if (kv) {
    try {
      const cached = await kv.get("cache:ship-banner-map");
      if (cached) {
        const parsed = ShipBannerMapCacheSchema.safeParse(JSON.parse(cached));
        if (parsed.success) {
          return c.json(
            { ...parsed.data, base_url: assetBaseUrl },
            200,
            {
              "Cache-Control": cacheControl,
              ...CORS_HEADERS,
            },
          );
        }
      }
    } catch (e) {
      console.warn("[asset-sync] KV get error:", e);
    }
  }

  if (!db && !bucket) {
    return c.json({ error: "Asset storage not configured" }, 503);
  }

  try {
    const banners: Record<string, string> = {};

    if (db) {
      try {
        const rows = await db
          .prepare(
            "SELECT key FROM files WHERE key LIKE 'assets/kcs2/resources/ship/banner/%'",
          )
          .all();
        if (rows.results) {
          for (const row of parseAssetKeyRows(rows.results)) {
            const match = row.key.match(/\/banner\/(\d{4})_/);
            const capture = match?.[1];
            if (!capture) continue;
            const shipId = String(parseInt(capture, 10));
            if (!banners[shipId]) banners[shipId] = row.key;
          }
        }
      } catch (d1Err) {
        console.warn(
          "[ship-banner-map] D1 query failed, using R2 fallback:",
          d1Err,
        );
      }
    }

    // Fallback: R2 list if D1 was empty
    if (Object.keys(banners).length === 0 && bucket) {
      const listed = await listAllAssetKeys(
        bucket,
        "assets/kcs2/resources/ship/banner/",
      );
      for (const obj of listed) {
        const match = obj.key.match(/\/banner\/(\d{4})_/);
        const shipIdPart = match?.[1];
        if (shipIdPart) {
          const shipId = String(parseInt(shipIdPart, 10));
          if (!banners[shipId]) banners[shipId] = obj.key;
        }
      }
    }

    const resultObj = { base_url: assetBaseUrl, banners };

    if (kv) {
      try {
        await kv.put("cache:ship-banner-map", JSON.stringify({ banners }), { expirationTtl: 86400 * 7 });
      } catch (e) {
        console.warn("[asset-sync] KV put error:", e);
      }
    }

    return c.json(resultObj, 200, {
      "Cache-Control": cacheControl,
      ...CORS_HEADERS,
    });
  } catch (err) {
    console.error("[asset-sync] ship-banner-map error:", err);
    return c.json({ error: "Failed to build banner map" }, 500);
  }
});

/**
 * GET /ship-card-map - Bulk mapping of ship IDs to R2 keys for card images
 *
 * Returns { base_url, cards: { [shipId]: r2Key } }
 * Card images are full character illustrations (larger than banners).
 */
app.get("/ship-card-map", async (c) => {
  const envCtx = createEnvContext(c);
  const db = envCtx.runtime["ASSET_INDEX_DB"];
  const bucket = envCtx.runtime["ASSET_SYNC_BUCKET"];
  const kv = envCtx.runtime["ASSET_SYNC_INDEX_KV"];
  const assetBaseUrl = getEnv(envCtx, "ASSET_BASE_URL") || "";

  const cacheControl = envCtx.isDev
    ? "public, max-age=600, stale-while-revalidate=3600"
    : "public, max-age=2592000, stale-while-revalidate=2592000";

  if (kv) {
    try {
      const cached = await kv.get("cache:ship-card-map");
      if (cached) {
        const parsed = ShipCardMapCacheSchema.safeParse(JSON.parse(cached));
        if (parsed.success) {
          return c.json(
            { ...parsed.data, base_url: assetBaseUrl },
            200,
            {
              "Cache-Control": cacheControl,
              ...CORS_HEADERS,
            },
          );
        }
      }
    } catch (e) {
      console.warn("[asset-sync] KV get error:", e);
    }
  }

  if (!db && !bucket) {
    return c.json({ error: "Asset storage not configured" }, 503);
  }

  try {
    const cards: Record<string, string> = {};

    if (db) {
      try {
        const rows = await db
          .prepare(
            "SELECT key FROM files WHERE key LIKE 'assets/kcs2/resources/ship/card/%'",
          )
          .all();
        if (rows.results) {
          for (const row of parseAssetKeyRows(rows.results)) {
            const match = row.key.match(/\/card\/(\d{4})_/);
            const capture = match?.[1];
            if (!capture) continue;
            const shipId = String(parseInt(capture, 10));
            if (!cards[shipId]) cards[shipId] = row.key;
          }
        }
      } catch {
        // D1 unavailable
      }
    }

    // Fallback: R2 list if D1 was empty
    if (Object.keys(cards).length === 0 && bucket) {
      const listed = await listAllAssetKeys(
        bucket,
        "assets/kcs2/resources/ship/card/",
      );
      for (const obj of listed) {
        const match = obj.key.match(/\/card\/(\d{4})_/);
        const shipIdPart = match?.[1];
        if (shipIdPart) {
          const shipId = String(parseInt(shipIdPart, 10));
          if (!cards[shipId]) cards[shipId] = obj.key;
        }
      }
    }

    const resultObj = { base_url: assetBaseUrl, cards };

    if (kv) {
      try {
        await kv.put("cache:ship-card-map", JSON.stringify({ cards }), { expirationTtl: 86400 * 7 });
      } catch (e) {
        console.warn("[asset-sync] KV put error:", e);
      }
    }

    return c.json(resultObj, 200, {
      "Cache-Control": cacheControl,
      ...CORS_HEADERS,
    });
  } catch (err) {
    console.error("[asset-sync] ship-card-map error:", err);
    return c.json({ error: "Failed to build card map" }, 500);
  }
});

/**
 * GET /ship-icon-map - Bulk mapping of ship IDs to R2 keys for icon images
 *
 * Returns { base_url, icons: { [shipId]: r2Key } }
 * Uses reward_icon assets when available.
 */
app.get("/ship-icon-map", async (c) => {
  const envCtx = createEnvContext(c);
  const db = envCtx.runtime["ASSET_INDEX_DB"];
  const bucket = envCtx.runtime["ASSET_SYNC_BUCKET"];
  const kv = envCtx.runtime["ASSET_SYNC_INDEX_KV"];
  const assetBaseUrl = getEnv(envCtx, "ASSET_BASE_URL") || "";

  const cacheControl = envCtx.isDev
    ? "public, max-age=600, stale-while-revalidate=3600"
    : "public, max-age=2592000, stale-while-revalidate=2592000";

  if (kv) {
    try {
      const cached = await kv.get("cache:ship-icon-map");
      if (cached) {
        const parsed = ShipIconMapCacheSchema.safeParse(JSON.parse(cached));
        if (parsed.success) {
          return c.json(
            { ...parsed.data, base_url: assetBaseUrl },
            200,
            {
              "Cache-Control": cacheControl,
              ...CORS_HEADERS,
            },
          );
        }
      }
    } catch (e) {
      console.warn("[asset-sync] KV get error:", e);
    }
  }

  if (!db && !bucket) {
    return c.json({ error: "Asset storage not configured" }, 503);
  }

  try {
    const icons: Record<string, string> = {};

    if (db) {
      try {
        const rows = await db
          .prepare(
            "SELECT key FROM files WHERE key LIKE 'assets/kcs2/resources/ship/reward_icon/%'",
          )
          .all();
        if (rows.results) {
          for (const row of parseAssetKeyRows(rows.results)) {
            const match = row.key.match(/\/reward_icon\/(\d{4})_/);
            const capture = match?.[1];
            if (!capture) continue;
            const shipId = String(parseInt(capture, 10));
            if (!icons[shipId]) icons[shipId] = row.key;
          }
        }
      } catch {
        // D1 unavailable
      }
    }

    if (Object.keys(icons).length === 0 && bucket) {
      const listed = await listAllAssetKeys(
        bucket,
        "assets/kcs2/resources/ship/reward_icon/",
      );
      for (const obj of listed) {
        const match = obj.key.match(/\/reward_icon\/(\d{4})_/);
        const capture = match?.[1];
        if (!capture) continue;
        const shipId = String(parseInt(capture, 10));
        if (!icons[shipId]) icons[shipId] = obj.key;
      }
    }

    const resultObj = { base_url: assetBaseUrl, icons };

    if (kv) {
      try {
        await kv.put("cache:ship-icon-map", JSON.stringify({ icons }), { expirationTtl: 86400 * 7 });
      } catch (e) {
        console.warn("[asset-sync] KV put error:", e);
      }
    }

    return c.json(resultObj, 200, {
      "Cache-Control": cacheControl,
      ...CORS_HEADERS,
    });
  } catch (err) {
    console.error("[asset-sync] ship-icon-map error:", err);
    return c.json({ error: "Failed to build icon map" }, 500);
  }
});

/**
 * GET /equip-image-map - Bulk mapping of equipment IDs to R2 keys
 *
 * Returns { base_url, card: { [equipId]: r2Key }, item_on: { [equipId]: r2Key }, item_up: { [equipId]: r2Key } }
 * so the client can build CDN URLs for equipment images.
 */
app.get("/equip-image-map", async (c) => {
  const envCtx = createEnvContext(c);
  const db = envCtx.runtime["ASSET_INDEX_DB"];
  const kv = envCtx.runtime["ASSET_SYNC_INDEX_KV"];
  const assetBaseUrl = getEnv(envCtx, "ASSET_BASE_URL") || "";

  const cacheControl = envCtx.isDev
    ? "public, max-age=600, stale-while-revalidate=3600"
    : "public, max-age=2592000, stale-while-revalidate=2592000";

  if (kv) {
    try {
      const cached = await kv.get("cache:equip-image-map");
      if (cached) {
        const parsed = EquipImageMapCacheSchema.safeParse(JSON.parse(cached));
        if (parsed.success) {
          return c.json(
            { ...parsed.data, base_url: assetBaseUrl },
            200,
            {
              "Cache-Control": cacheControl,
              ...CORS_HEADERS,
            },
          );
        }
      }
    } catch (e) {
      console.warn("[asset-sync] KV get error:", e);
    }
  }

  if (!db) {
    return c.json({ error: "Asset storage not configured" }, 503);
  }

  try {
    const card: Record<string, string> = {};
    const itemOn: Record<string, string> = {};
    const itemUp: Record<string, string> = {};

    const rows = await db
      .prepare(
        "SELECT key FROM files WHERE key LIKE 'assets/kcs2/resources/slot/card/%' OR key LIKE 'assets/kcs2/resources/slot/item_on/%' OR key LIKE 'assets/kcs2/resources/slot/item_up/%'",
      )
      .all();

    if (rows.results) {
      for (const row of parseAssetKeyRows(rows.results)) {
        const match = row.key.match(/\/slot\/(card|item_on|item_up)\/(\d{4})_/);
        if (!match) continue;
        const [, type, padded] = match;
        if (!type || !padded) continue;
        const equipId = String(parseInt(padded, 10));
        const target = type === "card" ? card : type === "item_on" ? itemOn : itemUp;
        if (!target[equipId]) target[equipId] = row.key;
      }
    }

    const resultObj = { base_url: assetBaseUrl, card, item_on: itemOn, item_up: itemUp };

    if (kv) {
      try {
        await kv.put("cache:equip-image-map", JSON.stringify({ card, item_on: itemOn, item_up: itemUp }), { expirationTtl: 86400 * 7 });
      } catch (e) {
        console.warn("[asset-sync] KV put error:", e);
      }
    }

    return c.json(resultObj, 200, {
      "Cache-Control": cacheControl,
      ...CORS_HEADERS,
    });
  } catch (err) {
    if (
      envCtx.isDev &&
      err instanceof Error &&
      /no such table:\s*files/i.test(err.message)
    ) {
      return c.json({ base_url: assetBaseUrl, card: {}, item_on: {}, item_up: {} }, 200, {
        "Cache-Control": "no-store",
        ...CORS_HEADERS,
      });
    }
    console.error("[asset-sync] equip-image-map error:", err);
    return c.json({ error: "Failed to build equip image map" }, 500);
  }
});

/**
 * GET /ship-banner/:shipId - Serve ship banner image from R2
 *
 * Looks up the banner image in ASSET_SYNC_BUCKET by ship_id.
 * The R2 key format is: assets/kcs2/resources/ship/banner/{paddedId}_{version}.png
 * Since we don't know the version suffix, we query D1 files table with a prefix match.
 *
 * No authentication required — images are public reference data.
 */
app.get("/ship-banner/:shipId", async (c) => {
  const envCtx = createEnvContext(c);
  const bucket = envCtx.runtime["ASSET_SYNC_BUCKET"];
  const db = envCtx.runtime["ASSET_INDEX_DB"];

  if (!bucket) {
    return c.json({ error: "Asset storage not configured" }, 503);
  }

  const shipIdParam = c.req.param("shipId");
  const shipId = parseInt(shipIdParam, 10);
  if (isNaN(shipId) || shipId < 1 || shipId > 9999) {
    return c.json({ error: "Invalid ship ID" }, 400);
  }

  const paddedId = String(shipId).padStart(4, "0");
  const prefix = `assets/kcs2/resources/ship/banner/${paddedId}_`;

  try {
    // Try local D1 lookup first, then R2 list
    let r2Key: string | null = null;

    if (db) {
      try {
        const result = await db
          .prepare("SELECT key FROM files WHERE key LIKE ? LIMIT 1")
          .bind(`${prefix}%`)
          .first();
        const parsed = AssetKeyRowSchema.safeParse(result);
        if (parsed.success) r2Key = parsed.data.key;
      } catch {
        // D1 not available
      }
    }

    if (!r2Key && bucket) {
      const listed = await bucket.list({ prefix, limit: 1 });
      const firstObject = listed.objects[0];
      if (firstObject) {
        r2Key = firstObject.key;
      }
    }

    if (!r2Key) {
      return new Response(null, { status: 404 });
    }

    // Conditional request: check If-None-Match
    const ifNoneMatch = c.req.header("If-None-Match");
    const r2Object = await bucket.get(r2Key);
    if (!r2Object) {
      return new Response(null, { status: 404 });
    }

    const etag = r2Object.httpEtag;
    if (matchesIfNoneMatch(ifNoneMatch, etag)) {
      if (r2Object.body && typeof r2Object.body.cancel === "function") {
        await r2Object.body.cancel().catch(() => {});
      }
      return new Response(null, {
        status: 304,
        headers: { ETag: etag, ...CORS_HEADERS },
      });
    }

    return await streamR2ImageResponse(
      r2Object,
      "public, max-age=2592000, stale-while-revalidate=2592000",
      etag,
    );
  } catch (err) {
    console.error(`[asset-sync] ship-banner error for ${shipId}:`, err);
    return c.json({ error: "Failed to fetch banner" }, 500);
  }
});

/**
 * GET /weapon-icons - Serve the weapon icon sprite sheet from R2
 *
 * Returns the common_icon_weapon.png sprite image for equipment icons.
 */
app.get("/weapon-icons", async (c) => {
  const envCtx = createEnvContext(c);
  const bucket = envCtx.runtime["ASSET_SYNC_BUCKET"];

  if (!bucket) {
    return c.json({ error: "Asset storage not configured" }, 503);
  }

  const r2Key = "assets/kcs2/img/common/common_icon_weapon.png";

  try {
    const ifNoneMatch = c.req.header("If-None-Match");
    const r2Object = await bucket.get(r2Key);

    if (!r2Object) {
      if (envCtx.isDev) {
        return new Response(TRANSPARENT_PNG_1X1, {
          status: 200,
          headers: {
            "Content-Type": "image/png",
            "Content-Length": String(TRANSPARENT_PNG_1X1.byteLength),
            "Cache-Control": "no-store",
            ...CORS_HEADERS,
          },
        });
      }
      return new Response(null, { status: 404 });
    }

    const etag = r2Object.httpEtag;
    if (matchesIfNoneMatch(ifNoneMatch, etag)) {
      if (r2Object.body && typeof r2Object.body.cancel === "function") {
        await r2Object.body.cancel().catch(() => {});
      }
      return new Response(null, {
        status: 304,
        headers: { ETag: etag, ...CORS_HEADERS },
      });
    }

    return await streamR2ImageResponse(
      r2Object,
      "public, max-age=604800, stale-while-revalidate=604800",
      etag,
    );
  } catch (err) {
    console.error("[asset-sync] weapon-icons error:", err);
    return c.json({ error: "Failed to fetch weapon icons" }, 500);
  }
});

/**
 * GET /ship-type-icons - Serve ship type icon sprite sheet
 *
 * Returns organize_ship.png used for ship type icon badges.
 */
app.get("/ship-type-icons", async (c) => {
  const envCtx = createEnvContext(c);
  const bucket = envCtx.runtime["ASSET_SYNC_BUCKET"];

  if (!bucket) {
    return c.json({ error: "Asset storage not configured" }, 503);
  }

  const candidateKeys = [
    "assets/kcs2/img/port/port_ships.png",
    "assets/kcs2/img/organize/organize_ship.png",
  ] as const;

  try {
    const ifNoneMatch = c.req.header("If-None-Match");
    const r2Object =
      (await bucket.get(candidateKeys[0])) ??
      (await bucket.get(candidateKeys[1]));

    if (!r2Object) {
      if (envCtx.isDev) {
        return new Response(TRANSPARENT_PNG_1X1, {
          status: 200,
          headers: {
            "Content-Type": "image/png",
            "Content-Length": String(TRANSPARENT_PNG_1X1.byteLength),
            "Cache-Control": "no-store",
            ...CORS_HEADERS,
          },
        });
      }
      return new Response(null, { status: 404 });
    }

    const etag = r2Object.httpEtag;
    if (matchesIfNoneMatch(ifNoneMatch, etag)) {
      if (r2Object.body && typeof r2Object.body.cancel === "function") {
        await r2Object.body.cancel().catch(() => {});
      }
      return new Response(null, {
        status: 304,
        headers: { ETag: etag, ...CORS_HEADERS },
      });
    }

    return await streamR2ImageResponse(
      r2Object,
      "public, max-age=604800, stale-while-revalidate=604800",
      etag,
    );
  } catch (err) {
    console.error("[asset-sync] ship-type-icons error:", err);
    return c.json({ error: "Failed to fetch ship type icons" }, 500);
  }
});

/**
 * GET /weapon-icon-frames - Return weapon icon sprite frame atlas
 *
 * Serves the TexturePacker atlas JSON for common_icon_weapon.
 * The file stored in R2 is Brotli-compressed; it is served to the browser
 * with Content-Encoding: br so the browser handles decompression natively.
 * If the raw bytes happen to be plain JSON already, they are served as-is.
 */
app.get("/weapon-icon-frames", async (c) => {
  const envCtx = createEnvContext(c);
  const bucket = envCtx.runtime["ASSET_SYNC_BUCKET"];

  if (!bucket) {
    return c.json({ error: "Asset storage not configured" }, 503);
  }

  try {
    const jsonKey = "assets/kcs2/img/common/common_icon_weapon.json";
    const r2Object = await bucket.get(jsonKey);
    if (!r2Object) {
      if (envCtx.isDev) {
        return c.json({ frames: {}, meta: { size: { w: 0, h: 0 } } }, 200, {
          "Cache-Control": "no-store",
          ...CORS_HEADERS,
        });
      }
      return c.json({ error: "Sprite atlas not found" }, 404);
    }
    const etag = r2Object.httpEtag;
    const ifNoneMatch = c.req.header("If-None-Match");
    const cacheControl = envCtx.isDev
      ? "public, max-age=600, stale-while-revalidate=3600"
      : "public, max-age=2592000, stale-while-revalidate=2592000";

    if (matchesIfNoneMatch(ifNoneMatch, etag)) {
      if (r2Object.body && typeof r2Object.body.cancel === "function") {
        await r2Object.body.cancel().catch(() => {});
      }
      return new Response(null, {
        status: 304,
        headers: {
          ETag: etag,
          "Cache-Control": cacheControl,
          ...CORS_HEADERS,
        },
      });
    }

    const atlasRaw = new Uint8Array(await r2Object.arrayBuffer());
    const { parsed: atlasCandidate } = await decodeAtlasJson(atlasRaw);
    const parsedAtlas = SpriteAtlasSchema.safeParse(atlasCandidate);
    if (!parsedAtlas.success) {
      throw new Error("Invalid weapon sprite atlas shape");
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "Cache-Control": cacheControl,
      ...CORS_HEADERS,
    };
    if (etag) headers["ETag"] = etag;
    return new Response(JSON.stringify(parsedAtlas.data), {
      status: 200,
      headers,
    });
  } catch (err) {
    console.error(
      "[asset-sync] weapon-icon-frames error:",
      String(err),
      err instanceof Error ? err.stack : "",
    );
    const payload = envCtx.isDev
      ? { error: "Failed to parse sprite atlas", detail: String(err) }
      : { error: "Failed to parse sprite atlas" };
    return c.json(payload, 500);
  }
});

/**
 * GET /ship-type-icon-frames - Return ship type icon sprite frame atlas
 */
app.get("/ship-type-icon-frames", async (c) => {
  const envCtx = createEnvContext(c);
  const bucket = envCtx.runtime["ASSET_SYNC_BUCKET"];

  if (!bucket) {
    return c.json({ error: "Asset storage not configured" }, 503);
  }

  try {
    const candidateKeys = [
      "assets/kcs2/img/port/port_ships.json",
      "assets/kcs2/img/organize/organize_ship.json",
    ] as const;
    const r2Object =
      (await bucket.get(candidateKeys[0])) ??
      (await bucket.get(candidateKeys[1]));
    if (!r2Object) {
      if (envCtx.isDev) {
        return c.json({ frames: {}, meta: { size: { w: 0, h: 0 } } }, 200, {
          "Cache-Control": "no-store",
          ...CORS_HEADERS,
        });
      }
      return c.json({ error: "Sprite atlas not found" }, 404);
    }

    const etag = r2Object.httpEtag;
    const ifNoneMatch = c.req.header("If-None-Match");
    const cacheControl =
      "public, max-age=604800, stale-while-revalidate=604800";

    if (matchesIfNoneMatch(ifNoneMatch, etag)) {
      if (r2Object.body && typeof r2Object.body.cancel === "function") {
        await r2Object.body.cancel().catch(() => {});
      }
      return new Response(null, {
        status: 304,
        headers: {
          ETag: etag,
          "Cache-Control": cacheControl,
          ...CORS_HEADERS,
        },
      });
    }

    const atlasRaw = new Uint8Array(await r2Object.arrayBuffer());
    const { text: decodedJson, parsed: atlasCandidate } =
      await decodeAtlasJson(atlasRaw);
    const parsedAtlas = SpriteAtlasSchema.safeParse(atlasCandidate);
    if (!parsedAtlas.success) {
      throw new Error("Invalid ship type sprite atlas shape");
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": cacheControl,
      ...CORS_HEADERS,
    };
    if (etag) headers["ETag"] = etag;
    return new Response(decodedJson, {
      status: 200,
      headers,
    });
  } catch (err) {
    console.error("[asset-sync] ship-type-icon-frames error:", err);
    return c.json({ error: "Failed to load ship type atlas" }, 500);
  }
});

/**
 * GET /image-proxy?url=... - proxy remote image through same origin
 *
 * Used by client-side deck image export to avoid browser-side CORS restrictions
 * when html-to-image fetches external card/banner URLs.
 *
 * On Cloudflare Workers the ASSET_SYNC_BUCKET R2 binding serves the same content
 * as ASSET_BASE_URL. Accessing R2 directly (no network hop) is mandatory to
 * avoid ERR_QUIC_PROTOCOL_ERROR / ERR_CONNECTION_RESET that occur when a Worker
 * makes an outbound HTTP/3 fetch to assets.fusou.dev while the browser is still
 * holding the QUIC stream open.
 *
 * Fallback to HTTP fetch is kept for local dev where the local R2 emulator may
 * not have the asset yet.
 */
app.get("/image-proxy", async (c) => {
  const envCtx = createEnvContext(c);
  const rawUrl = c.req.query("url") || "";
  if (!rawUrl) {
    return c.json({ error: "Missing url parameter" }, 400);
  }

  let target: URL;
  try {
    target = new URL(rawUrl);
  } catch {
    return c.json({ error: "Invalid url" }, 400);
  }

  if (target.protocol !== "https:") {
    return c.json({ error: "Only https URL is allowed" }, 400);
  }

  const assetBaseUrl = getEnv(envCtx, "ASSET_BASE_URL") || "";
  if (assetBaseUrl) {
    try {
      const allowed = new URL(assetBaseUrl);
      if (target.host !== allowed.host) {
        return c.json({ error: "Host is not allowed" }, 403);
      }
    } catch {
      return c.json({ error: "Server configuration error" }, 500);
    }
  }

  const cacheControl = envCtx.isDev
    ? "no-store"
    : "public, max-age=2592000, stale-while-revalidate=2592000";

  // ── R2 direct access (primary path on Cloudflare Workers) ────────────────
  // The ASSET_SYNC_BUCKET binding serves the same bucket that backs ASSET_BASE_URL.
  // Using the binding avoids an outbound HTTP request and all associated QUIC issues.
  const bucket = envCtx.runtime["ASSET_SYNC_BUCKET"];
  if (bucket) {
    const r2Key = target.pathname.replace(/^\//, "");
    if (!r2Key) {
      return c.json({ error: "Invalid path" }, 400);
    }
    // Derive content-type from extension; all KCS2 game assets are images.
    const ext = r2Key.split(".").pop()?.toLowerCase() ?? "";
    const contentType = SAFE_MIME_BY_EXTENSION[ext] ?? "image/png";
    if (!contentType.startsWith("image/")) {
      return c.json({ error: "Resource is not an image" }, 415);
    }
    try {
      const r2Object = await bucket.get(r2Key);
      if (r2Object) {
        return new Response(r2Object.body as unknown as ReadableStream, {
          status: 200,
          headers: {
            "Content-Type": contentType,
            "Cache-Control": cacheControl,
            ...CORS_HEADERS,
          },
        });
      }
      // Object not found in R2 (e.g. local dev emulator doesn't have it yet) —
      // fall through to HTTP fetch below.
    } catch (err) {
      console.error("[asset-sync] image-proxy R2 error:", err);
      // Fall through to HTTP fetch.
    }
  }

  // ── HTTP fetch fallback (local dev / R2 miss) ─────────────────────────────
  try {
    const upstream = await fetch(target.toString(), {
      signal: AbortSignal.timeout(10000),
      headers: { Accept: "image/*,*/*;q=0.8" },
    });

    if (!upstream.ok) {
      return c.json({ error: `Upstream error: ${upstream.status}` }, 502);
    }

    const contentType =
      upstream.headers.get("content-type") || "application/octet-stream";
    if (!contentType.startsWith("image/")) {
      return c.json({ error: "Upstream resource is not an image" }, 415);
    }

    return new Response(upstream.body, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": cacheControl,
        ...CORS_HEADERS,
      },
    });
  } catch (err) {
    console.error("[asset-sync] image-proxy error:", err);
    return c.json({ error: "Failed to fetch image" }, 500);
  }
});

export default app;
