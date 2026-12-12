import type { APIRoute } from "astro";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabaseServer";
import {
  SECURE_COOKIE_OPTIONS,
  validateOriginDetailed,
} from "@/utils/security";
import { isValidPublicId } from "@/server/utils";
import { createEnvContext, getEnv } from "@/server/utils";
import { env as cfEnv } from "cloudflare:workers";

const COOKIE_OPTIONS = { ...SECURE_COOKIE_OPTIONS, sameSite: "lax" as const };
const PENDING_SYNC_COOKIE = "sb-pending-sync-token";

export const POST: APIRoute = async ({ request, cookies }) => {
  const envRecord = cfEnv as Record<string, unknown>;
  const envCtx = createEnvContext({ env: envRecord });
  const siteUrl = getEnv(envCtx, "PUBLIC_SITE_URL")?.trim();
  if (!siteUrl) {
    console.error("[local_auth/link-device] PUBLIC_SITE_URL is not configured");
    return new Response(JSON.stringify({ error: "server_misconfiguration" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
  const originResult = validateOriginDetailed(request, siteUrl);
  if (!originResult.ok) {
    console.warn("[local_auth/link-device] origin validation failed", {
      reason: originResult.reason,
    });
    return new Response(JSON.stringify({ error: "invalid_origin" }), {
      status: 403,
      headers: { "Content-Type": "application/json" },
    });
  }

  const pendingSyncToken = cookies.get(PENDING_SYNC_COOKIE)?.value?.trim();
  if (!pendingSyncToken || !isValidPublicId(pendingSyncToken)) {
    return new Response(
      JSON.stringify({ error: "missing_or_invalid_link_session" }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    );
  }

  const supabaseAdmin = createSupabaseAdminClient(envRecord);
  const supabaseServer = createSupabaseServerClient(cookies, envRecord);

  const pendingResult = await supabaseAdmin
    .from("pending_member_syncs")
    .select("public_id, expires_at, synced_at")
    .eq("token", pendingSyncToken)
    .maybeSingle();

  if (pendingResult.error) {
    console.error("[local_auth/link-device] pending lookup failed:", pendingResult.error);
    return new Response(JSON.stringify({ error: "database_error" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }

  if (!pendingResult.data) {
    cookies.delete(PENDING_SYNC_COOKIE, { path: "/" });
    return new Response(JSON.stringify({ error: "link_code_expired" }), {
      status: 410,
      headers: { "Content-Type": "application/json" },
    });
  }

  const pending = pendingResult.data as {
    public_id?: unknown;
    expires_at?: unknown;
    synced_at?: unknown;
  };
  const publicId =
    typeof pending.public_id === "string" && isValidPublicId(pending.public_id)
      ? pending.public_id.trim().toLowerCase()
      : null;
  const expiresAt =
    typeof pending.expires_at === "string"
      ? new Date(pending.expires_at).getTime()
      : Number.NaN;

  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    await supabaseAdmin
      .from("pending_member_syncs")
      .delete()
      .eq("token", pendingSyncToken);
    cookies.delete(PENDING_SYNC_COOKIE, { path: "/" });
    return new Response(JSON.stringify({ error: "link_code_expired" }), {
      status: 410,
      headers: { "Content-Type": "application/json" },
    });
  }

  if (!publicId || !pending.synced_at) {
    return new Response(JSON.stringify({ error: "link_code_not_ready" }), {
      status: 409,
      headers: { "Content-Type": "application/json" },
    });
  }

  // Reuse an existing valid (and refreshable) browser session if present; otherwise create an anonymous session.
  // Both sb-access-token and sb-refresh-token are required by /dashboard and /dashboard/api-keys.
  let userId: string | null = null;
  const existingAccessToken = cookies.get("sb-access-token")?.value?.trim();
  const existingRefreshToken = cookies.get("sb-refresh-token")?.value?.trim();
  if (existingAccessToken && existingRefreshToken) {
    const restored = await supabaseServer.auth.setSession({
      access_token: existingAccessToken,
      refresh_token: existingRefreshToken,
    });
    if (!restored.error && restored.data.user?.id && restored.data.session) {
      userId = restored.data.user.id;
      cookies.set(
        "sb-access-token",
        restored.data.session.access_token,
        COOKIE_OPTIONS,
      );
      cookies.set(
        "sb-refresh-token",
        restored.data.session.refresh_token,
        COOKIE_OPTIONS,
      );
    }
  }

  if (!userId) {
    const anonResult = await supabaseServer.auth.signInAnonymously();
    if (anonResult.error || !anonResult.data.session || !anonResult.data.user?.id) {
      console.error("[local_auth/link-device] signInAnonymously failed:", anonResult.error);
      return new Response(
        JSON.stringify({ error: "anonymous_session_failed" }),
        { status: 500, headers: { "Content-Type": "application/json" } },
      );
    }

    const { access_token, refresh_token } = anonResult.data.session;
    cookies.set("sb-access-token", access_token, COOKIE_OPTIONS);
    cookies.set("sb-refresh-token", refresh_token, COOKIE_OPTIONS);
    cookies.delete("sb-provider-token", { path: "/" });
    cookies.delete("sb-provider-refresh-token", { path: "/" });
    userId = anonResult.data.user.id;
  }

  const mappingResult = await supabaseAdmin
    .from("web_user_member_map")
    .upsert(
      {
        user_id: userId,
        public_id: publicId,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "public_id" },
    )
    .select("public_id")
    .maybeSingle();

  if (mappingResult.error) {
    console.error("[local_auth/link-device] mapping upsert failed:", mappingResult.error);
    return new Response(JSON.stringify({ error: "mapping_failed" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }

  const deleteResult = await supabaseAdmin
    .from("pending_member_syncs")
    .delete()
    .eq("token", pendingSyncToken);
  if (deleteResult.error) {
    console.warn("[local_auth/link-device] failed to consume pending sync", {
      error: deleteResult.error,
    });
  }
  cookies.delete(PENDING_SYNC_COOKIE, { path: "/" });

  return new Response(
    JSON.stringify({
      ok: true,
      mode: "device",
      public_id: publicId,
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
};
