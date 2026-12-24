export const SAFE_ACCOUNT_ID_RE = /^[a-zA-Z0-9_.:@-]{1,128}$/;

export interface StorageObjectRef {
  bucket: string;
  objectPath: string;
}

/**
 * Extracts a Supabase Storage bucket + object path from a photo URL ONLY if its
 * origin matches the configured Supabase project URL (prevents SSRF / arbitrary deletes).
 */
export function extractSupabaseStorageObject(
  photoUrl: string | null | undefined,
  supabaseBaseUrl: string | null | undefined
): StorageObjectRef | null {
  if (!photoUrl || !supabaseBaseUrl) return null;
  const trimmedPhoto = photoUrl.trim();
  const trimmedBase = supabaseBaseUrl.trim().replace(/\/+$/, "");
  if (!trimmedPhoto || !trimmedBase) return null;
  if (trimmedPhoto.startsWith("data:")) return null;

  try {
    const baseParsed = new URL(trimmedBase);
    const photoParsed = new URL(trimmedPhoto);
    if (photoParsed.origin !== baseParsed.origin) return null;

    const match = /^\/storage\/v1\/object\/(?:public|sign|authenticated)\/([^/]+)\/(.+)$/.exec(
      photoParsed.pathname
    );
    if (!match?.[1] || !match?.[2]) return null;

    const bucket = decodeURIComponent(match[1]).trim();
    const objectPath = decodeURIComponent(match[2]).trim();
    if (!bucket || !objectPath || objectPath.includes("..")) return null;

    return { bucket, objectPath };
  } catch {
    return null;
  }
}

export interface DeleteSafetyCheckInput {
  targetUserId: string;
  callerUid: string;
  targetRole: string | null;
  remainingOtherAdminsCount: number;
}

export function evaluateDeleteSafetyGuards(
  input: DeleteSafetyCheckInput
): { allowed: true } | { allowed: false; status: number; error: string } {
  const id = input.targetUserId.trim();
  if (!id || !SAFE_ACCOUNT_ID_RE.test(id)) {
    return {
      allowed: false,
      status: 400,
      error: "Invalid target user identifier.",
    };
  }

  if (id === input.callerUid) {
    return {
      allowed: false,
      status: 400,
      error: "You cannot delete your own active admin account.",
    };
  }

  if (input.targetRole === "admin" && input.remainingOtherAdminsCount < 1) {
    return {
      allowed: false,
      status: 400,
      error: "Cannot delete the last remaining admin account.",
    };
  }

  return { allowed: true };
}

export function chunkIds(ids: string[], chunkSize = 50): string[][] {
  const out: string[][] = [];
  const size = Math.max(1, chunkSize);
  for (let i = 0; i < ids.length; i += size) {
    out.push(ids.slice(i, i + size));
  }
  return out;
}

export function buildPostgrestInFilter(ids: string[]): string {
  return ids.map((id) => `"${id.replace(/"/g, "")}"`).join(",");
}
