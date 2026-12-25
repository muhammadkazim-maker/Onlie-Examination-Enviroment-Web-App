/**
 * Builds a lightweight, cache-busted edge-cached avatar API URL purely from
 * user metadata (id + updated_at/created_at) so list and dashboard queries
 * NEVER select `photo_url` Base64 blobs from Postgres.
 */
export function buildAvatarUrl(
  userId: string,
  version?: unknown
): string | null {
  const safeId = typeof userId === "string" ? userId.trim() : "";
  if (!safeId) return null;
  const rawVersion =
    (typeof version === "string" || typeof version === "number") &&
    String(version).trim()
      ? String(version).trim()
      : "1";
  const safeVersion = rawVersion.slice(0, 64);
  return `/api/media/avatar/${encodeURIComponent(safeId)}?v=${encodeURIComponent(safeVersion)}`;
}

/**
 * Converts raw inline Base64 data URLs into lightweight, cache-busted
 * edge-cached avatar API URLs so list responses never carry multi-hundred-KB
 * image strings.
 */
export function toCachedAvatarUrl(
  userId: string,
  rawPhotoUrl: string | null | undefined,
  version?: unknown
): string | null {
  if (typeof rawPhotoUrl !== "string") return null;
  const trimmed = rawPhotoUrl.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("data:image/")) {
    return buildAvatarUrl(userId, version);
  }

  if (
    trimmed.startsWith("https://") ||
    trimmed.startsWith("http://") ||
    trimmed.startsWith("/api/media/avatar/") ||
    trimmed.startsWith("/")
  ) {
    return trimmed;
  }

  return null;
}
