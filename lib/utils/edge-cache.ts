/**
 * Zero-dependency Cloudflare Workers Edge Cache (`caches.default`) helpers.
 * Safe no-op on local Node/dev or runtimes without the Workers Cache API.
 */

export function getCloudflareEdgeCache(): Cache | null {
  try {
    const cacheStorage = (globalThis as { caches?: { default?: Cache } }).caches;
    return cacheStorage?.default ?? null;
  } catch {
    return null;
  }
}

export type ExamCacheAudience = "student" | "staff";

export function buildExamContentCacheRequest(
  examId: string,
  audience: ExamCacheAudience,
  version?: string | null
): Request {
  const safeId = encodeURIComponent(examId.trim());
  const safeVersion =
    typeof version === "string" && version.trim()
      ? `?v=${encodeURIComponent(version.trim().slice(0, 64))}`
      : "";
  return new Request(
    `https://edge-cache.internal/exam-content/${safeId}/${audience}${safeVersion}`,
    { method: "GET" }
  );
}

export function buildEdgeCacheJsonResponse(
  payload: unknown,
  ttlSeconds = 120
): Response {
  const safeTtl = Math.max(10, Math.min(3600, Math.round(ttlSeconds)));
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": `public, max-age=${safeTtl}, s-maxage=${safeTtl}`,
    },
  });
}

export async function purgeExamContentEdgeCache(examId: string): Promise<void> {
  const cache = getCloudflareEdgeCache();
  if (!cache || !examId.trim()) return;
  await Promise.allSettled([
    cache.delete(buildExamContentCacheRequest(examId, "student")),
    cache.delete(buildExamContentCacheRequest(examId, "staff")),
  ]);
}

export async function purgeAvatarEdgeCache(
  userId: string,
  origin?: string
): Promise<void> {
  const cache = getCloudflareEdgeCache();
  const cleanId = typeof userId === "string" ? userId.trim() : "";
  if (!cache || !cleanId) return;
  const baseOrigin =
    typeof origin === "string" && /^https?:\/\//i.test(origin)
      ? origin.replace(/\/+$/, "")
      : "https://edge-cache.internal";
  const encoded = encodeURIComponent(cleanId);
  await Promise.allSettled([
    cache.delete(new Request(`${baseOrigin}/api/media/avatar/${encoded}?v=1`, { method: "GET" })),
    cache.delete(new Request(`${baseOrigin}/api/media/avatar/${encoded}`, { method: "GET" })),
  ]);
}

