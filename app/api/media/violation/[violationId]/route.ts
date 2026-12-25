import {
  getSupabaseServerCredentials,
  requireAuthorizedProfile,
  serverSupabaseRest,
} from "@/lib/server-auth";
import { buildMediaImageResponse } from "@/lib/utils/media-response";
import { sanitizeForPostgres } from "@/lib/utils/sanitize-db-text";

export const dynamic = "force-dynamic";

const SAFE_ID_RE = /^[a-zA-Z0-9_.:@-]{1,128}$/;
// Browser gets private caching so sensitive snapshots are only stored in authorized browsers;
// Cloudflare Worker edgeCache stores an internal copy AFTER teacher/admin auth passes.
const PRIVATE_EVIDENCE_CACHE =
  "private, max-age=604800, immutable";
const EDGE_EVIDENCE_CACHE =
  "public, max-age=604800, s-maxage=604800, immutable";
const MISSING_EVIDENCE_CACHE =
  "public, max-age=3600, s-maxage=3600";

interface ViolationSnapshotRow {
  id?: string;
  snapshot_url?: string | null;
  created_at?: string | null;
}

function getEdgeCache(): Cache | null {
  try {
    const cacheStorage = (globalThis as { caches?: { default?: Cache } }).caches;
    return cacheStorage?.default ?? null;
  } catch {
    return null;
  }
}

export async function GET(
  req: Request,
  context: { params: Promise<{ violationId: string }> }
) {
  try {
    // Always enforce teacher/admin authentication BEFORE reading edge cache or DB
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

    const url = new URL(req.url);
    const vParam = url.searchParams.get("v");

    // 1. Check Worker Edge Cache using a clean canonical URL (post-auth!)
    const edgeCache = getEdgeCache();
    const cacheKey = new Request(url.toString(), { method: "GET" });
    if (edgeCache) {
      try {
        const cached = await edgeCache.match(cacheKey);
        if (cached) {
          const headers = new Headers(cached.headers);
          headers.set("Cache-Control", cached.status === 404 ? "private, max-age=3600" : PRIVATE_EVIDENCE_CACHE);
          return new Response(cached.body, {
            status: cached.status,
            headers,
          });
        }
      } catch {
        // Safe no-op on local Node/dev
      }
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
      const notFoundEdge = new Response("Snapshot not found", {
        status: 404,
        headers: {
          "Cache-Control": MISSING_EVIDENCE_CACHE,
          "Content-Type": "text/plain; charset=utf-8",
        },
      });
      if (edgeCache) {
        try {
          await edgeCache.put(cacheKey, notFoundEdge.clone());
        } catch {
          // Non-blocking cache store
        }
      }
      return new Response("Snapshot not found", {
        status: 404,
        headers: {
          "Cache-Control": "private, max-age=3600",
          "Content-Type": "text/plain; charset=utf-8",
        },
      });
    }

    const response = buildMediaImageResponse({
      req,
      rawValue: row.snapshot_url,
      version: vParam || row.created_at || "1",
      cacheControl: PRIVATE_EVIDENCE_CACHE,
    });

    if (edgeCache && response.status === 200) {
      try {
        const edgeHeaders = new Headers(response.headers);
        edgeHeaders.set("Cache-Control", EDGE_EVIDENCE_CACHE);
        const edgeClone = new Response(response.clone().body, {
          status: 200,
          headers: edgeHeaders,
        });
        await edgeCache.put(cacheKey, edgeClone);
      } catch {
        // Non-blocking cache store
      }
    }

    return response;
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
