import {
  getSupabaseServerCredentials,
  serverSupabaseRest,
} from "@/lib/server-auth";
import { buildMediaImageResponse } from "@/lib/utils/media-response";
import { sanitizeForPostgres } from "@/lib/utils/sanitize-db-text";

export const dynamic = "force-dynamic";

const SAFE_ID_RE = /^[a-zA-Z0-9_.:@-]{1,128}$/;
const PUBLIC_AVATAR_CACHE =
  "public, max-age=604800, s-maxage=604800, stale-while-revalidate=86400";

interface AvatarRow {
  uid?: string;
  photo_url?: string | null;
  updated_at?: string | null;
  face_descriptor?: unknown;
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

    if (!getSupabaseServerCredentials()) {
      return new Response("Not found", {
        status: 404,
        headers: {
          "Cache-Control": "public, max-age=60",
          "Content-Type": "text/plain; charset=utf-8",
        },
      });
    }

    const url = new URL(req.url);
    const vParam = url.searchParams.get("v");

    // Fetch ONLY the single photo column first (avoids pulling 128-D face_descriptor)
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
        return new Response("Not found", {
          status: 404,
          headers: {
            "Cache-Control": "public, max-age=300, s-maxage=300",
            "Content-Type": "text/plain; charset=utf-8",
          },
        });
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

    return buildMediaImageResponse({
      req,
      rawValue: photoValue,
      version: vParam || updatedAt || "1",
      cacheControl: PUBLIC_AVATAR_CACHE,
    });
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
