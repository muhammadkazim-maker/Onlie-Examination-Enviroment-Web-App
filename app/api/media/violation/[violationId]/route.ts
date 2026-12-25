import {
  getSupabaseServerCredentials,
  requireAuthorizedProfile,
  serverSupabaseRest,
} from "@/lib/server-auth";
import { buildMediaImageResponse } from "@/lib/utils/media-response";
import { sanitizeForPostgres } from "@/lib/utils/sanitize-db-text";

export const dynamic = "force-dynamic";

const SAFE_ID_RE = /^[a-zA-Z0-9_.:@-]{1,128}$/;
// Private browser caching avoids exposing sensitive proctoring snapshots on shared edge CDNs
// while preventing repeated Supabase egress when staff revisit an attempt report.
const PRIVATE_EVIDENCE_CACHE =
  "private, max-age=604800, stale-while-revalidate=86400";

interface ViolationSnapshotRow {
  id?: string;
  snapshot_url?: string | null;
  created_at?: string | null;
}

export async function GET(
  req: Request,
  context: { params: Promise<{ violationId: string }> }
) {
  try {
    await requireAuthorizedProfile(req, {
      allowedRoles: ["teacher", "admin"],
    });

    const { violationId } = await context.params;
    const cleanId = sanitizeForPostgres(String(violationId ?? "")).trim();
    if (!cleanId || !SAFE_ID_RE.test(cleanId)) {
      return new Response("Invalid violation identifier", {
        status: 400,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }

    if (!getSupabaseServerCredentials()) {
      return new Response("Not found", {
        status: 404,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }

    const res = await serverSupabaseRest(
      `violations?id=eq.${encodeURIComponent(cleanId)}&select=id,snapshot_url,created_at&limit=1`,
      { signal: AbortSignal.timeout(10_000) }
    );

    if (!res.ok) {
      return new Response("Unable to load snapshot", {
        status: res.status === 404 ? 404 : 502,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }

    const rows = (await res.json().catch(() => [])) as ViolationSnapshotRow[];
    const row = Array.isArray(rows) ? rows[0] : undefined;
    if (!row || !row.snapshot_url) {
      return new Response("Snapshot not found", {
        status: 404,
        headers: {
          "Cache-Control": "private, max-age=300",
          "Content-Type": "text/plain; charset=utf-8",
        },
      });
    }

    const url = new URL(req.url);
    const vParam = url.searchParams.get("v");

    return buildMediaImageResponse({
      req,
      rawValue: row.snapshot_url,
      version: vParam || row.created_at || "1",
      cacheControl: PRIVATE_EVIDENCE_CACHE,
    });
  } catch (err) {
    const authStatus =
      err &&
      typeof err === "object" &&
      "status" in err &&
      typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : null;
    if (authStatus === 401 || authStatus === 403) {
      return new Response("Unauthorized", {
        status: authStatus,
        headers: {
          "Cache-Control": "no-store",
          "Content-Type": "text/plain; charset=utf-8",
        },
      });
    }
    const isTimeout =
      err instanceof Error &&
      (err.name === "TimeoutError" || err.name === "AbortError");
    return new Response(isTimeout ? "Snapshot lookup timed out" : "Not found", {
      status: isTimeout ? 504 : 404,
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "text/plain; charset=utf-8",
      },
    });
  }
}
