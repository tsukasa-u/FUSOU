import { Hono } from "hono";
import type { SynergyManifestResponse } from "../types/synergy";
import {
  getSynergyManifestR2Keys,
} from "../types/synergy";
import type { Bindings } from "../types";
import { createEnvContext, verifyAdminToken } from "../utils";
import {
  isValidPeriodTagDate,
  validateCachedPeriodTag,
  getLatestMasterPeriodTag,
} from "../utils/period-tags";
import {
  SynergyPayloadValidationError,
  decodeAndVerifySynergyPayload,
  validateSynergyPayload,
} from "../utils/synergy-payload";
import {
  CompletedSynergyManifestRowsSchema,
  CompletedSynergyManifestRowSchema,
  LatestSynergyPeriodRowSchema,
  MasterDataHashRowSchema,
  SynergyExistingManifestRowSchema,
  SynergyInsertedManifestRowSchema,
  SynergyManifestRequestSchema,
  SynergyNextRevisionRowSchema,
  SynergyPendingManifestRowSchema,
  SynergyUpdatedManifestRowSchema,
  SynergyValidationManifestRowSchema,
  SynergyManifestRowSchema,
  type CompletedSynergyManifestRow,
} from "../schemas/synergy";

const app = new Hono<{ Bindings: Bindings }>();

const EMPTY_SYNERGY_DATA = {
  effect_rules: [],
  cross_rules: [],
  _meta: {
    api_start2_batch_hash: "unknown",
    table_version: "unknown",
    generator_version: "unknown",
    generated_at: "1970-01-01T00:00:00.000Z",
  },
};

/**
 * GET /synergy-manifest
 * (Mounted at /master-data → full path: /api/master-data/synergy-manifest)
 *
 * Retrieve latest synergy manifest for a given period_tag
 */
app.get("/synergy-manifest", async (c) => {
  const periodTag = c.req.query("period_tag");

  if (!periodTag) {
    return c.json({ error: "period_tag query parameter is required" }, 400);
  }

  if (!isValidPeriodTagDate(periodTag)) {
    return c.json(
      { error: "Invalid period_tag format (expected YYYY-MM-DD)" },
      400,
    );
  }

  const db = c.env.MASTER_DATA_INDEX_DB;

  try {
    const stmt = db.prepare(`
      SELECT 
        id, period_tag, period_revision, content_hash, sp_effect_sha256,
        api_start2_batch_hash, generator_version, upload_status, completed_at
      FROM synergy_manifest
      WHERE period_tag = ? AND upload_status = 'completed'
      ORDER BY period_revision DESC
      LIMIT 1
    `);

    const parsedResult = SynergyManifestRowSchema.nullable().safeParse(
      await stmt.bind(periodTag).first(),
    );
    if (!parsedResult.success) {
      console.error("Invalid synergy manifest row:", parsedResult.error);
      return c.json({ error: "Invalid synergy manifest row" }, 500);
    }
    const result = parsedResult.data;

    if (!result) {
      return c.json(
        {
          error: `No completed synergy manifest found for period_tag: ${periodTag}`,
        },
        404,
      );
    }

    const r2Keys = getSynergyManifestR2Keys(
      result.period_tag,
      result.period_revision,
      result.content_hash,
    );

    const response: SynergyManifestResponse = {
      period_tag: result.period_tag,
      period_revision: result.period_revision,
      sp_effect_sha256: result.sp_effect_sha256,
      api_start2_batch_hash: result.api_start2_batch_hash,
      generator_version: result.generator_version,
      r2_keys: r2Keys,
      upload_status: result.upload_status,
      ...(typeof result.completed_at !== "number"
        ? {}
        : { completed_at: result.completed_at }),
    };

    return c.json(response, 200);
  } catch (error) {
    console.error("Error fetching synergy manifest:", error);
    return c.json({ error: "Internal server error" }, 500);
  }
});

/**
 * GET /synergy-data
 * (Mounted at /master-data → full path: /api/master-data/synergy-data)
 *
 * Returns sp_effect_item JSON from R2 for the requested period_tag.
 * If period_tag is omitted, returns the latest completed manifest across all periods.
 */
app.get("/synergy-data", async (c) => {
  const periodTagQuery = c.req.query("period_tag");
  if (periodTagQuery && !isValidPeriodTagDate(periodTagQuery)) {
    return c.json(
      { error: "Invalid period_tag format (expected YYYY-MM-DD)" },
      400,
    );
  }

  const envCtx = createEnvContext({ env: c.env });
  const db = c.env.MASTER_DATA_INDEX_DB;
  const bucket = c.env.MASTER_DATA_BUCKET;

  try {
    let effectivePeriodTag = periodTagQuery;
    if (!effectivePeriodTag) {
      const latestMasterData = await getLatestMasterPeriodTag(db, c.env.DATA_LOADER_CACHE_KV);

      if (latestMasterData?.period_tag) {
        effectivePeriodTag = latestMasterData.period_tag;
      }
    }
    // Fallback to synergy_manifest if needed
    if (!effectivePeriodTag) {
      const cacheKey = "synergy-manifest:v1:latest";
      let latestSynergyTag: string | null = null;
      if (c.env.DATA_LOADER_CACHE_KV) {
        try {
          latestSynergyTag = await c.env.DATA_LOADER_CACHE_KV.get(cacheKey);
        } catch (e) {}
      }

      if (!latestSynergyTag) {
        const latestSynergyRow = await db
          .prepare(
            `SELECT period_tag FROM synergy_manifest WHERE upload_status = 'completed' ORDER BY completed_at DESC, period_revision DESC LIMIT 1`,
          )
          .first();
        const parsedLatestSynergyRow =
          LatestSynergyPeriodRowSchema.safeParse(latestSynergyRow);
        if (parsedLatestSynergyRow.success) {
          latestSynergyTag = parsedLatestSynergyRow.data.period_tag;
          if (c.env.DATA_LOADER_CACHE_KV) {
            try {
              await c.env.DATA_LOADER_CACHE_KV.put(cacheKey, latestSynergyTag, { expirationTtl: 300 });
            } catch (e) {}
          }
        }
      }

      if (latestSynergyTag) {
        effectivePeriodTag = latestSynergyTag;
      } else {
        if (envCtx.isDev && !periodTagQuery) {
          return c.json(EMPTY_SYNERGY_DATA, 200, {
            "Cache-Control": "public, max-age=300",
            "X-FUSOU-Synergy-Source": "dev-fallback",
            "X-FUSOU-Synergy-Period-Tag": "local-dev",
            "X-FUSOU-Synergy-Period-Revision": "0",
            "X-FUSOU-Synergy-Completed-At": "unknown",
          });
        }
        return c.json({ error: "No completed synergy_manifest found" }, 404);
      }
    }

    let sql = `
      SELECT period_tag, period_revision, content_hash, sp_effect_sha256, completed_at
      FROM synergy_manifest
      WHERE upload_status = 'completed'
    `;
    const params: unknown[] = [];

    if (effectivePeriodTag) {
      sql += " AND period_tag = ?";
      params.push(effectivePeriodTag);
      sql += " ORDER BY period_revision DESC, completed_at DESC LIMIT 1";
    } else {
      sql += " ORDER BY completed_at DESC, period_revision DESC LIMIT 1";
    }

    const parsedManifest = CompletedSynergyManifestRowSchema.nullable().safeParse(
      await db.prepare(sql).bind(...params).first(),
    );
    if (!parsedManifest.success) {
      throw new Error("Invalid completed synergy manifest row");
    }
    let manifest = parsedManifest.data;

    if (!manifest && !periodTagQuery) {
      const parsedFallbackManifest =
        CompletedSynergyManifestRowSchema.nullable().safeParse(
          await db
            .prepare(
              `SELECT period_tag, period_revision, content_hash, sp_effect_sha256, completed_at
               FROM synergy_manifest
               WHERE upload_status = 'completed'
               ORDER BY completed_at DESC, period_revision DESC
               LIMIT 1`,
            )
            .first(),
        );
      if (!parsedFallbackManifest.success) {
        throw new Error("Invalid fallback synergy manifest row");
      }
      manifest = parsedFallbackManifest.data;
    }

    if (!manifest) {
      if (envCtx.isDev && !periodTagQuery) {
        return c.json(EMPTY_SYNERGY_DATA, 200, {
          "Cache-Control": "public, max-age=300",
          "X-FUSOU-Synergy-Source": "dev-fallback",
          "X-FUSOU-Synergy-Period-Tag": "local-dev",
          "X-FUSOU-Synergy-Period-Revision": "0",
          "X-FUSOU-Synergy-Completed-At": "unknown",
        });
      }
      return c.json(
        {
          error: periodTagQuery
            ? `No completed synergy manifest found for period_tag: ${periodTagQuery}`
            : `No completed synergy manifest found for period_tag: ${effectivePeriodTag}`,
        },
        404,
      );
    }

    // Early conditional 304 check BEFORE downloading & decompressing the ~1.5 MB R2 payload.
    const ifNoneMatch = c.req.header("If-None-Match");
    const ifNoneMatchTags = ifNoneMatch
      ? ifNoneMatch
          .split(",")
          .map((v) => v.trim())
          .filter(Boolean)
      : null;
    const matchesIfNoneMatch = (candidateEtag: string) =>
      Boolean(
        ifNoneMatchTags &&
          (ifNoneMatchTags.includes("*") ||
            ifNoneMatchTags.includes(candidateEtag) ||
            ifNoneMatchTags.includes(`W/${candidateEtag}`)),
      );
    const earlyEtag = `"${manifest.content_hash}"`;
    if (matchesIfNoneMatch(earlyEtag)) {
      return new Response(null, {
        status: 304,
        headers: {
          ETag: earlyEtag,
          "Cache-Control": "public, max-age=300",
        },
      });
    }

    const loadValidatedPayload = async (
      candidate: CompletedSynergyManifestRow,
    ): Promise<{
      manifest: CompletedSynergyManifestRow;
      decodedBytes: Uint8Array;
    } | null> => {
      const keys = getSynergyManifestR2Keys(
        candidate.period_tag,
        candidate.period_revision,
        candidate.content_hash,
      );
      const object = await bucket.get(keys.sp_effect_json);
      if (!object) {
        return null;
      }

      const raw = new Uint8Array(await object.arrayBuffer());
      const verified = await decodeAndVerifySynergyPayload(
        raw,
        candidate.sp_effect_sha256,
      );
      return { manifest: candidate, decodedBytes: verified.decoded };
    };

    let resolved: {
      manifest: CompletedSynergyManifestRow;
      decodedBytes: Uint8Array;
    } | null = null;
    let lastPayloadError: unknown = null;

    try {
      resolved = await loadValidatedPayload(manifest);
    } catch (error) {
      lastPayloadError = error;
    }

    // When period is not specified, avoid sticking to a manifest row with missing/corrupt payload.
    if (!resolved && !periodTagQuery) {
      const candidatesResult = await db
        .prepare(
          `SELECT period_tag, period_revision, content_hash, sp_effect_sha256, completed_at
           FROM synergy_manifest
           WHERE upload_status = 'completed'
           ORDER BY completed_at DESC, period_revision DESC
           LIMIT 20`,
        )
        .all();
      const parsedCandidates = CompletedSynergyManifestRowsSchema.safeParse(
        candidatesResult.results ?? [],
      );
      if (!parsedCandidates.success) {
        throw new Error("Invalid completed synergy manifest rows");
      }

      for (const candidate of parsedCandidates.data) {
        try {
          const candidatePayload = await loadValidatedPayload(candidate);
          if (!candidatePayload) continue;
          resolved = candidatePayload;
          break;
        } catch (error) {
          lastPayloadError = error;
        }
      }
    }

    if (!resolved) {
      if (envCtx.isDev && !periodTagQuery) {
        return c.json(EMPTY_SYNERGY_DATA, 200, {
          "Cache-Control": "public, max-age=300",
          "X-FUSOU-Synergy-Source": "dev-fallback",
          "X-FUSOU-Synergy-Period-Tag": "local-dev",
          "X-FUSOU-Synergy-Period-Revision": "0",
          "X-FUSOU-Synergy-Completed-At": "unknown",
        });
      }

      if (
        periodTagQuery &&
        lastPayloadError instanceof SynergyPayloadValidationError
      ) {
        return c.json(
          {
            error: "Synergy payload validation failed",
            issue: lastPayloadError.issue,
            detail: lastPayloadError.detail ?? lastPayloadError.message,
          },
          422,
        );
      }

      if (lastPayloadError) {
        console.error(
          "Error loading synergy payload from R2:",
          lastPayloadError,
        );
        return c.json(
          {
            error: "Failed to load synergy payload from R2",
            detail: String(lastPayloadError),
          },
          500,
        );
      }

      return c.json({ error: "No valid completed synergy payload found" }, 404);
    }

    manifest = resolved.manifest;
    const etag = `"${manifest.content_hash}"`;

    // Conditional request support: return 304 when client already has this content hash.
    if (matchesIfNoneMatch(etag)) {
      return new Response(null, {
        status: 304,
        headers: {
          ETag: etag,
          "Cache-Control": "public, max-age=300",
        },
      });
    }

    return new Response(resolved.decodedBytes as unknown as BodyInit, {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "public, max-age=300",
        ETag: etag,
        "X-FUSOU-Synergy-Source": "manifest-r2",
        "X-FUSOU-Synergy-Period-Tag": manifest.period_tag,
        "X-FUSOU-Synergy-Period-Revision": manifest.period_revision.toString(),
        "X-FUSOU-Synergy-Completed-At":
          manifest.completed_at?.toString() || "unknown",
      },
    });
  } catch (error) {
    const msg = String(error);
    if (
      envCtx.isDev &&
      (msg.includes("no such table: synergy_manifest") ||
        msg.includes("no such column") ||
        msg.includes("D1_ERROR") ||
        msg.includes("SQLITE_ERROR"))
    ) {
      console.warn("[Synergy] Dev fallback due to database schema issue:", msg);
      return c.json(EMPTY_SYNERGY_DATA, 200, {
        "Cache-Control": "public, max-age=300",
        "X-FUSOU-Synergy-Source": "dev-fallback",
        "X-FUSOU-Synergy-Period-Tag": "local-dev",
        "X-FUSOU-Synergy-Period-Revision": "0",
        "X-FUSOU-Synergy-Completed-At": "unknown",
      });
    }
    console.error("Error fetching synergy data:", error);
    return c.json({ error: "Internal server error" }, 500);
  }
});

/**
 * POST /synergy-manifest
 * (Mounted at /master-data → full path: /api/master-data/synergy-manifest)
 *
 * Create new synergy manifest entry (allocate period_revision).
 * Security: requires X-ADMIN-TOKEN header.
 * User will upload files to R2 at returned r2_keys, then call /complete endpoint.
 */
app.post("/synergy-manifest", async (c) => {
  const adminCheck = verifyAdminToken(
    createEnvContext({ env: c.env }),
    c.req.header("X-ADMIN-TOKEN"),
  );
  if (!adminCheck.ok) {
    return c.json({ error: adminCheck.error }, adminCheck.status as 401 | 403);
  }

  let body: ReturnType<typeof SynergyManifestRequestSchema.parse>;
  try {
    const parsed = SynergyManifestRequestSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid request body" },
        400,
      );
    }
    body = parsed.data;
  } catch {
    return c.json({ error: "Invalid JSON request body" }, 400);
  }

  // Validation
  const periodTagValidation = await validateCachedPeriodTag(
    c,
    body.period_tag,
    {
      cacheKV: c.env.DATA_LOADER_CACHE_KV,
    },
  );
  if (!periodTagValidation.ok) {
    return c.json(
      { error: periodTagValidation.error },
      periodTagValidation.status,
    );
  }

  const generatedAtMs = new Date(body.generated_at).getTime();
  const generatedAtEpoch = Math.floor(generatedAtMs / 1000);

  const db = c.env.MASTER_DATA_INDEX_DB;

  try {
    // Check if same content_hash already exists for this period_tag.
    // Exclude 'failed' manifests so a re-upload of the same content after a previous
    // failure can create a fresh manifest entry rather than hitting a stale 409.
    const existingStmt = db.prepare(`
      SELECT id, period_revision FROM synergy_manifest
      WHERE period_tag = ? AND sp_effect_sha256 = ?
        AND upload_status != 'failed'
      ORDER BY
        CASE WHEN upload_status = 'completed' THEN 0 ELSE 1 END,
        period_revision DESC
      LIMIT 1
    `);

    const parsedExisting = SynergyExistingManifestRowSchema.nullable().safeParse(
      await existingStmt
        .bind(body.period_tag, body.sp_effect_sha256)
        .first(),
    );
    if (!parsedExisting.success) {
      return c.json({ error: "Invalid existing synergy manifest row" }, 500);
    }
    const existing = parsedExisting.data;

    if (existing && existing.id && body.allow_duplicate_content !== true) {
      return c.json(
        {
          error:
            "Duplicate: same sp_effect_sha256 already exists for this period_tag",
          existing_period_revision: existing.period_revision,
        },
        409,
      );
    }

    // Allocate next period_revision. With allow_duplicate_content, identical
    // payloads can still be promoted as a newer revision for the same period.
    const revisionStmt = db.prepare(`
      SELECT COALESCE(MAX(period_revision), 0) + 1 as next_revision
      FROM synergy_manifest
      WHERE period_tag = ?
    `);

    const revisionResult = await revisionStmt
      .bind(body.period_tag)
      .first();
    const parsedRevisionResult =
      SynergyNextRevisionRowSchema.safeParse(revisionResult);
    if (!parsedRevisionResult.success) {
      return c.json({ error: "Failed to allocate period_revision" }, 500);
    }
    const nextRevision = parsedRevisionResult.data.next_revision;

    // Generate content_hash (same as sp_effect_sha256 for now; can be extended)
    const contentHash = body.sp_effect_sha256;

    // Insert into D1
    const insertStmt = db.prepare(`
      INSERT INTO synergy_manifest (
        period_tag, period_revision, content_hash, sp_effect_sha256,
        api_start2_batch_hash, generator_version, generated_at, upload_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')
      RETURNING id, period_tag, period_revision, content_hash
    `);

    const parsedInserted = SynergyInsertedManifestRowSchema.nullable().safeParse(
      await insertStmt
        .bind(
          body.period_tag,
          nextRevision,
          contentHash,
          body.sp_effect_sha256,
          body.api_start2_batch_hash,
          body.generator_version,
          generatedAtEpoch,
        )
        .first(),
    );
    if (!parsedInserted.success) {
      return c.json({ error: "Invalid inserted synergy manifest row" }, 500);
    }
    const inserted = parsedInserted.data;

    if (!inserted || !inserted.id) {
      return c.json({ error: "Failed to allocate period_revision" }, 500);
    }

    const r2Keys = getSynergyManifestR2Keys(
      inserted.period_tag,
      inserted.period_revision,
      inserted.content_hash,
    );

    return c.json(
      {
        id: inserted.id,
        period_tag: inserted.period_tag,
        period_revision: inserted.period_revision,
        r2_keys: r2Keys,
        upload_status: "pending",
        message:
          "Manifest created. Upload files to R2 at r2_keys, then call /complete endpoint.",
      },
      201,
    );
  } catch (error) {
    // D1 UNIQUE constraint on (period_tag, period_revision) fires when two concurrent requests
    // race to allocate the same revision number. Return 409 so the caller can retry.
    if (String(error).includes("UNIQUE constraint failed")) {
      return c.json(
        {
          error:
            "Concurrent conflict: period_revision already allocated. Please retry.",
        },
        409,
      );
    }
    console.error("Error creating synergy manifest:", error);
    return c.json(
      { error: "Internal server error", details: String(error) },
      500,
    );
  }
});

/**
 * POST /synergy-manifest/complete/:periodTag/:periodRevision
 * (Mounted at /master-data → full path: /api/master-data/synergy-manifest/complete/:periodTag/:periodRevision)
 *
 * Mark manifest as completed after files uploaded to R2.
 * Security: requires X-ADMIN-TOKEN header.
 * Verifies that the sp_effect_item.json exists in R2, can be decoded as JSON,
 * and matches sp_effect_sha256 before marking completed.
 */
app.post("/synergy-manifest/complete/:periodTag/:periodRevision", async (c) => {
  const adminCheck = verifyAdminToken(
    createEnvContext({ env: c.env }),
    c.req.header("X-ADMIN-TOKEN"),
  );
  if (!adminCheck.ok) {
    return c.json({ error: adminCheck.error }, adminCheck.status as 401 | 403);
  }

  const periodTag = c.req.param("periodTag");
  const periodRevisionStr = c.req.param("periodRevision");

  if (!periodTag || !isValidPeriodTagDate(periodTag)) {
    return c.json({ error: "Invalid period_tag" }, 400);
  }

  const periodRevision = parseInt(periodRevisionStr, 10);
  if (isNaN(periodRevision) || periodRevision <= 0) {
    return c.json(
      { error: "Invalid period_revision (must be positive integer)" },
      400,
    );
  }

  const db = c.env.MASTER_DATA_INDEX_DB;
  const bucket = c.env.MASTER_DATA_BUCKET;

  try {
    const markFailed = async (id: number): Promise<void> => {
      await db
        .prepare(
          `
          UPDATE synergy_manifest
          SET upload_status = 'failed'
          WHERE id = ? AND upload_status = 'pending'
        `,
        )
        .bind(id)
        .run();
    };

    // First, look up the pending manifest to get content_hash for R2 verification
    const lookupStmt = db.prepare(`
      SELECT id, content_hash, sp_effect_sha256 FROM synergy_manifest
      WHERE period_tag = ? AND period_revision = ? AND upload_status = 'pending'
    `);

    const parsedPending = SynergyPendingManifestRowSchema.nullable().safeParse(
      await lookupStmt.bind(periodTag, periodRevision).first(),
    );
    if (!parsedPending.success) {
      return c.json({ error: "Invalid pending synergy manifest row" }, 500);
    }
    const pending = parsedPending.data;

    if (!pending) {
      return c.json(
        {
          error: `No pending manifest found for period_tag=${periodTag}, period_revision=${periodRevision}`,
        },
        404,
      );
    }

    // Verify sp_effect_item.json exists in R2 before marking completed
    const r2Keys = getSynergyManifestR2Keys(
      periodTag,
      periodRevision,
      pending.content_hash,
    );
    const object = await bucket.get(r2Keys.sp_effect_json);

    if (!object) {
      // File not found in R2 — mark as failed
      await markFailed(pending.id);

      return c.json(
        {
          error: "sp_effect_item.json not found in R2",
          expected_r2_key: r2Keys.sp_effect_json,
          upload_status: "failed",
        },
        422,
      );
    }

    let raw: Uint8Array;
    try {
      raw = new Uint8Array(await object.arrayBuffer());
    } catch (error) {
      return c.json(
        {
          error: "Failed to read sp_effect_item payload from R2",
          detail: String(error),
          expected_r2_key: r2Keys.sp_effect_json,
        },
        500,
      );
    }

    try {
      await validateSynergyPayload(raw, pending.sp_effect_sha256);
    } catch (error) {
      if (error instanceof SynergyPayloadValidationError) {
        await markFailed(pending.id);
        if (error.issue === "decode") {
          return c.json(
            {
              error: "Failed to decode sp_effect_item payload",
              detail: error.detail ?? error.message,
              expected_r2_key: r2Keys.sp_effect_json,
              upload_status: "failed",
            },
            422,
          );
        }

        if (error.issue === "invalid_json") {
          return c.json(
            {
              error: "sp_effect_item.json is not valid JSON",
              detail: error.detail ?? error.message,
              expected_r2_key: r2Keys.sp_effect_json,
              upload_status: "failed",
            },
            422,
          );
        }

        if (error.issue === "root_not_object") {
          return c.json(
            {
              error: "sp_effect_item.json root must be a JSON object",
              expected_r2_key: r2Keys.sp_effect_json,
              upload_status: "failed",
            },
            422,
          );
        }

        return c.json(
          {
            error: "sp_effect_item hash mismatch",
            expected_sp_effect_sha256: error.expectedSha256,
            actual_sp_effect_sha256: error.actualSha256,
            expected_r2_key: r2Keys.sp_effect_json,
            upload_status: "failed",
          },
          422,
        );
      }
      throw error;
    }

    // R2 object confirmed — mark as completed
    const updateStmt = db.prepare(`
      UPDATE synergy_manifest
      SET upload_status = 'completed', completed_at = CAST(strftime('%s', 'now') AS INTEGER)
      WHERE id = ? AND upload_status = 'pending'
      RETURNING id, period_tag, period_revision, upload_status, completed_at
    `);

    const parsedUpdated = SynergyUpdatedManifestRowSchema.nullable().safeParse(
      await updateStmt.bind(pending.id).first(),
    );
    if (!parsedUpdated.success) {
      return c.json({ error: "Invalid updated synergy manifest row" }, 500);
    }
    const updated = parsedUpdated.data;

    if (!updated) {
      return c.json(
        {
          error:
            "Failed to mark manifest as completed (concurrent modification?)",
        },
        409,
      );
    }

    // Mark any previous revisions as 'superseded'
    const supersedStmt = db.prepare(`
      UPDATE synergy_manifest
      SET upload_status = 'superseded'
      WHERE period_tag = ? AND period_revision < ? AND upload_status = 'completed'
    `);

    await supersedStmt.bind(periodTag, periodRevision).run();

    return c.json(
      {
        period_tag: updated.period_tag,
        period_revision: updated.period_revision,
        upload_status: updated.upload_status,
        completed_at: updated.completed_at,
        message: "Manifest marked as completed",
      },
      200,
    );
  } catch (error) {
    console.error("Error completing synergy manifest:", error);
    return c.json(
      { error: "Internal server error", details: String(error) },
      500,
    );
  }
});

/**
 * GET /synergy-manifest/validate
 * (Mounted at /master-data → full path: /api/master-data/synergy-manifest/validate)
 *
 * Pre-backfill validation: checks synergy data readiness for a period_tag.
 * Cross-references api_start2_batch_hash against master_data_index.content_hash.
 */
app.get("/synergy-manifest/validate", async (c) => {
  const periodTag = c.req.query("period_tag");

  if (!periodTag || !isValidPeriodTagDate(periodTag)) {
    return c.json(
      { error: "Invalid or missing period_tag (expected YYYY-MM-DD)" },
      400,
    );
  }

  const db = c.env.MASTER_DATA_INDEX_DB;

  try {
    // 1. Query latest completed synergy manifest
    const parsedManifest = SynergyValidationManifestRowSchema.nullable().safeParse(
      await db
        .prepare(
          `SELECT period_tag, period_revision, sp_effect_sha256, api_start2_batch_hash,
                  generator_version, completed_at
           FROM synergy_manifest
           WHERE period_tag = ? AND upload_status = 'completed'
           ORDER BY period_revision DESC
           LIMIT 1`,
        )
        .bind(periodTag)
        .first(),
    );
    if (!parsedManifest.success) {
      throw new Error("Invalid synergy validation manifest row");
    }
    const manifest = parsedManifest.data;

    if (!manifest) {
      return c.json(
        {
          ready: false,
          reason: "no_synergy_manifest",
          message: `No completed synergy manifest for period_tag: ${periodTag}`,
        },
        200,
      );
    }

    // 2. Query latest completed master_data_index to compare batch hash
    const parsedMasterData = MasterDataHashRowSchema.nullable().safeParse(
      await db
        .prepare(
          `SELECT content_hash, period_revision
           FROM master_data_index
           WHERE period_tag = ? AND upload_status = 'completed'
           ORDER BY period_revision DESC
           LIMIT 1`,
        )
        .bind(periodTag)
        .first(),
    );
    if (!parsedMasterData.success) {
      throw new Error("Invalid master data hash row");
    }
    const masterData = parsedMasterData.data;

    const hashMatch = masterData
      ? masterData.content_hash === manifest.api_start2_batch_hash
      : null;

    return c.json(
      {
        ready: true,
        period_tag: manifest.period_tag,
        synergy: {
          period_revision: manifest.period_revision,
          sp_effect_sha256: manifest.sp_effect_sha256,
          api_start2_batch_hash: manifest.api_start2_batch_hash,
          generator_version: manifest.generator_version,
          completed_at: manifest.completed_at,
        },
        master_data: masterData
          ? {
              content_hash: masterData.content_hash,
              period_revision: masterData.period_revision,
            }
          : null,
        hash_match: hashMatch,
        warning:
          hashMatch === false
            ? "api_start2_batch_hash mismatch: synergy data may be stale"
            : hashMatch === null
              ? "No completed master_data found for this period_tag"
              : undefined,
      },
      200,
    );
  } catch (error) {
    console.error("Error validating synergy manifest:", error);
    return c.json({ error: "Internal server error" }, 500);
  }
});

export default app;
