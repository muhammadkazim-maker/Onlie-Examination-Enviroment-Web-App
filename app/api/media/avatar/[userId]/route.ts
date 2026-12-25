import {
  getSupabaseServerCredentials,
  serverSupabaseRest,
} from "@/lib/server-auth";
import { buildMediaImageResponse } from "@/lib/utils/media-response";
import { sanitizeForPostgres } from "@/lib/utils/sanitize-db-text";

export const dynamic = "force-dynamic";

const SAFE_ID_RE = /^[a-zA-Z0-9_.:@-]{1,128}$/;
const PUBLIC_AVATAR_CACHE =
  "public, max-age=604800, s-maxage=604800, immutable";
const MISSING_AVATAR_CACHE =
  "public, max-age=3600, s-maxage=3600";

interface AvatarRow {
  uid?: string;
  photo_url?: string | null;
  updated_at?: string | null;
  face_descriptor?: unknown;
}

function getEdgeCache(): Cache | null {
  try {
    const cacheStorage = (globalThis as { caches?: { default?: Cache } }).caches;
    return cacheStorage?.default ?? null;
  } catch {
    return null;
  }
}

function extractLegacyPackedPhoto(raw: unknown): string | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const candidate = (raw as { photoUrl?: unknown }).photoUrl;
  return typeof candidate === "string" && candidate.trim()
    ? candidate.trim()
    : null;
}

export async function GET(
  req: Request,
  context: { params: Promise<{ userId: string }> }
) {
  try {
    const { userId } = await context.params;
    const cleanId = sanitizeForPostgres(String(userId ?? "")).trim();
    if (!cleanId || !SAFE_ID_RE.test(cleanId)) {
      return new Response("Invalid user identifier", {
        status: 400,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }

    const url = new URL(req.url);
    const vParam = url.searchParams.get("v");

    // 1. Check Cloudflare Workers Edge Cache FIRST (0 bytes Supabase egress on hit!)
    const edgeCache = getEdgeCache();
    const cacheKey = new Request(url.toString(), { method: "GET" });
    if (edgeCache) {
      try {
        const cached = await edgeCache.match(cacheKey);
        if (cached) {
          return cached;
        }
      } catch {
        // Safe no-op on local Node/dev or cache API errors
      }
    }

    if (!getSupabaseServerCredentials()) {
      return new Response("Not found", {
        status: 404,
        headers: {
          "Cache-Control": "public, max-age=60",
          "Content-Type": "text/plain; charset=utf-8",
        },
      });
    }

    // 2. Cache miss: fetch ONLY the single photo column for this single user
    const primaryRes = await serverSupabaseRest(
      `student_profiles?uid=eq.${encodeURIComponent(cleanId)}&select=uid,photo_url,updated_at&limit=1`,
      { signal: AbortSignal.timeout(10_000) }
    );

    let photoValue: string | null = null;
    let updatedAt: string | null = null;
    let needsLegacyFallback = false;

    if (primaryRes.ok) {
      const rows = (await primaryRes.json().catch(() => [])) as AvatarRow[];
      const row = Array.isArray(rows) ? rows[0] : undefined;
      if (!row) {
        const notFoundRes = new Response("Not found", {
          status: 404,
          headers: {
            "Cache-Control": MISSING_AVATAR_CACHE,
            "Content-Type": "text/plain; charset=utf-8",
          },
        });
        if (edgeCache) {
          try {
            await edgeCache.put(cacheKey, notFoundRes.clone());
          } catch {
            // Non-blocking cache store
          }
        }
        return notFoundRes;
      }
      updatedAt = row.updated_at ?? null;
      photoValue =
        typeof row.photo_url === "string" && row.photo_url.trim()
          ? row.photo_url.trim()
          : null;
      if (!photoValue) {
        needsLegacyFallback = true;
      }
    } else if (primaryRes.status === 400) {
      needsLegacyFallback = true;
    } else {
      return new Response("Unable to load avatar", {
        status: 502,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }

    if (needsLegacyFallback) {
      const legacyRes = await serverSupabaseRest(
        `student_profiles?uid=eq.${encodeURIComponent(cleanId)}&select=uid,face_descriptor,updated_at&limit=1`,
        { signal: AbortSignal.timeout(10_000) }
      );
      if (legacyRes.ok) {
        const legacyRows = (await legacyRes.json().catch(() => [])) as AvatarRow[];
        const legacyRow = Array.isArray(legacyRows) ? legacyRows[0] : undefined;
        if (legacyRow) {
          photoValue = extractLegacyPackedPhoto(legacyRow.face_descriptor);
          updatedAt = updatedAt ?? legacyRow.updated_at ?? null;
        }
      }
    }

    const response = buildMediaImageResponse({
      req,
      rawValue: photoValue,
      version: vParam || updatedAt || "1",
      cacheControl: PUBLIC_AVATAR_CACHE,
    });

    // 3. Store 200 images (1 week) and 404 misses (1 hour) in Cloudflare Edge Cache
    if (edgeCache && (response.status === 200 || response.status === 404)) {
      try {
        await edgeCache.put(cacheKey, response.clone());
      } catch {
        // Non-blocking cache store
      }
    }

    return response;
  } catch (err) {
    const isTimeout =
      err instanceof Error &&
      (err.name === "TimeoutError" || err.name === "AbortError");
    return new Response(isTimeout ? "Avatar lookup timed out" : "Not found", {
      status: isTimeout ? 504 : 404,
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "text/plain; charset=utf-8",
      },
    });
  }
}
