import { cleanEnvString } from "@/lib/env-sanitize";

const UPSTREAM_TIMEOUT_MS = 15_000;
const TOKEN_SCOPE = "https://www.googleapis.com/auth/identitytoolkit";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const MAX_BATCH_PAGES = 5;
const BATCH_PAGE_SIZE = 500;

interface FirebaseServiceAccountConfig {
  projectId: string;
  clientEmail: string;
  privateKeyPem: string;
}

export interface FirebaseAuthAdminUser {
  localId: string;
  email: string;
  displayName: string;
  emailVerified: boolean;
  disabled: boolean;
  createdAt: string | null;
  lastLoginAt: string | null;
}

let cachedAccessToken: { token: string; expiresAtMs: number; keyId: string } | null = null;

function normalizePrivateKeyPem(raw: string): string {
  return raw.replace(/\\n/g, "\n").trim();
}

function getFirebaseServiceAccountConfig(): FirebaseServiceAccountConfig | null {
  const rawJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson) as {
        project_id?: unknown;
        client_email?: unknown;
        private_key?: unknown;
      };
      const projectId =
        typeof parsed.project_id === "string"
          ? parsed.project_id.trim()
          : cleanEnvString(process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID);
      const clientEmail =
        typeof parsed.client_email === "string" ? parsed.client_email.trim() : "";
      const privateKeyPem =
        typeof parsed.private_key === "string"
          ? normalizePrivateKeyPem(parsed.private_key)
          : "";
      if (projectId && clientEmail && privateKeyPem.includes("PRIVATE KEY")) {
        return { projectId, clientEmail, privateKeyPem };
      }
    } catch {
      // Fall through to split env variables
    }
  }

  const projectId =
    cleanEnvString(process.env.FIREBASE_PROJECT_ID) ||
    cleanEnvString(process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID);
  const clientEmail = cleanEnvString(process.env.FIREBASE_CLIENT_EMAIL);
  const rawKey = process.env.FIREBASE_PRIVATE_KEY ?? "";
  const privateKeyPem = normalizePrivateKeyPem(rawKey);

  if (projectId && clientEmail && privateKeyPem.includes("PRIVATE KEY")) {
    return { projectId, clientEmail, privateKeyPem };
  }

  return null;
}

export function isFirebaseAdminConfigured(): boolean {
  return getFirebaseServiceAccountConfig() !== null;
}

function base64UrlEncodeBytes(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlEncodeString(input: string): string {
  return base64UrlEncodeBytes(new TextEncoder().encode(input));
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const cleaned = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s+/g, "");
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

async function getGoogleOAuthAccessToken(
  cfg: FirebaseServiceAccountConfig
): Promise<string> {
  const keyId = `${cfg.projectId}:${cfg.clientEmail}`;
  const nowMs = Date.now();
  if (
    cachedAccessToken &&
    cachedAccessToken.keyId === keyId &&
    cachedAccessToken.expiresAtMs > nowMs + 60_000
  ) {
    return cachedAccessToken.token;
  }

  const nowSec = Math.floor(nowMs / 1000);
  const headerB64 = base64UrlEncodeString(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claimB64 = base64UrlEncodeString(
    JSON.stringify({
      iss: cfg.clientEmail,
      scope: TOKEN_SCOPE,
      aud: GOOGLE_TOKEN_URL,
      iat: nowSec,
      exp: nowSec + 3600,
    })
  );
  const signingInput = `${headerB64}.${claimB64}`;

  const cryptoKey = await crypto.subtle.importKey(
    "pkcs8",
    pemToArrayBuffer(cfg.privateKeyPem),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    cryptoKey,
    new TextEncoder().encode(signingInput)
  );
  const assertion = `${signingInput}.${base64UrlEncodeBytes(new Uint8Array(signature))}`;

  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }).toString(),
    cache: "no-store",
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  });

  const payload = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };

  if (!res.ok || !payload.access_token) {
    throw new Error(
      payload.error_description ||
        payload.error ||
        `Failed to obtain Firebase Admin access token (HTTP ${res.status}).`
    );
  }

  const expiresInMs = (typeof payload.expires_in === "number" ? payload.expires_in : 3600) * 1000;
  cachedAccessToken = {
    token: payload.access_token,
    expiresAtMs: nowMs + Math.max(60_000, expiresInMs - 120_000),
    keyId,
  };
  return payload.access_token;
}

function mapRawFirebaseUser(raw: Record<string, unknown>): FirebaseAuthAdminUser | null {
  const localId = typeof raw.localId === "string" ? raw.localId.trim() : "";
  if (!localId) return null;
  const createdRaw = raw.createdAt;
  let createdAt: string | null = null;
  if (typeof createdRaw === "string" && /^\d+$/.test(createdRaw)) {
    const ms = Number(createdRaw);
    if (Number.isFinite(ms) && ms > 0) createdAt = new Date(ms).toISOString();
  }
  const lastLoginRaw = raw.lastLoginAt;
  let lastLoginAt: string | null = null;
  if (typeof lastLoginRaw === "string" && /^\d+$/.test(lastLoginRaw)) {
    const ms = Number(lastLoginRaw);
    if (Number.isFinite(ms) && ms > 0) lastLoginAt = new Date(ms).toISOString();
  }
  return {
    localId,
    email: typeof raw.email === "string" ? raw.email.trim().toLowerCase() : "",
    displayName: typeof raw.displayName === "string" ? raw.displayName.trim() : "",
    emailVerified: Boolean(raw.emailVerified),
    disabled: Boolean(raw.disabled),
    createdAt,
    lastLoginAt,
  };
}

/**
 * Pure REST + Web Crypto lookup of Firebase Auth users by exact or partial email.
 * 100% Cloudflare Workers & Node.js compatible (zero firebase-admin dependency).
 */
export async function lookupFirebaseAuthUsersAdmin(
  query: string
): Promise<{
  configured: boolean;
  users: FirebaseAuthAdminUser[];
  error?: string;
}> {
  const cfg = getFirebaseServiceAccountConfig();
  if (!cfg) {
    return { configured: false, users: [] };
  }

  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) {
    return { configured: true, users: [] };
  }

  try {
    const token = await getGoogleOAuthAccessToken(cfg);
    const byId = new Map<string, FirebaseAuthAdminUser>();
    const authHeaders = {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    };

    // Fast exact lookup first when query looks like a complete email
    if (normalizedQuery.includes("@") && normalizedQuery.includes(".")) {
      const lookupRes = await fetch(
        `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(cfg.projectId)}/accounts:lookup`,
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ email: [normalizedQuery] }),
          cache: "no-store",
          signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
        }
      );
      if (lookupRes.ok) {
        const json = (await lookupRes.json().catch(() => ({}))) as {
          users?: Array<Record<string, unknown>>;
        };
        for (const raw of Array.isArray(json.users) ? json.users : []) {
          const mapped = mapRawFirebaseUser(raw);
          if (mapped) byId.set(mapped.localId, mapped);
        }
      }
    }

    // Paginated scan for partial / case-insensitive email matches
    let nextPageToken: string | undefined;
    for (let page = 0; page < MAX_BATCH_PAGES; page += 1) {
      const params = new URLSearchParams({ maxResults: String(BATCH_PAGE_SIZE) });
      if (nextPageToken) params.set("nextPageToken", nextPageToken);

      const batchRes = await fetch(
        `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(cfg.projectId)}/accounts:batchGet?${params.toString()}`,
        {
          method: "GET",
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
          signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
        }
      );

      if (!batchRes.ok) {
        const errText = await batchRes.text().catch(() => "");
        if (byId.size > 0) break;
        return {
          configured: true,
          users: [],
          error: `Firebase Auth lookup failed (HTTP ${batchRes.status}): ${errText.slice(0, 180)}`,
        };
      }

      const json = (await batchRes.json().catch(() => ({}))) as {
        users?: Array<Record<string, unknown>>;
        nextPageToken?: string;
      };

      for (const raw of Array.isArray(json.users) ? json.users : []) {
        const mapped = mapRawFirebaseUser(raw);
        if (!mapped) continue;
        if (
          mapped.email.includes(normalizedQuery) ||
          mapped.localId.toLowerCase() === normalizedQuery
        ) {
          byId.set(mapped.localId, mapped);
        }
      }

      nextPageToken = json.nextPageToken;
      if (!nextPageToken) break;
    }

    return { configured: true, users: Array.from(byId.values()) };
  } catch (err) {
    return {
      configured: true,
      users: [],
      error: err instanceof Error ? err.message : "Firebase Auth lookup failed.",
    };
  }
}

/**
 * Directly sets a user's password in Firebase Auth (and marks emailVerified: true)
 * without sending any reset email.
 */
export async function updateFirebaseAuthPasswordAdmin(params: {
  uid?: string;
  email?: string;
  newPassword: string;
}): Promise<{
  ok: boolean;
  configured: boolean;
  uid?: string;
  email?: string;
  status?: number;
  error?: string;
}> {
  const cfg = getFirebaseServiceAccountConfig();
  if (!cfg) {
    return {
      ok: false,
      configured: false,
      status: 503,
      error:
        "Firebase Admin credentials (FIREBASE_SERVICE_ACCOUNT_JSON) are not configured on the server.",
    };
  }

  try {
    const token = await getGoogleOAuthAccessToken(cfg);
    let targetUid = (params.uid ?? "").trim();
    const targetEmail = (params.email ?? "").trim().toLowerCase();

    // Resolve Firebase UID by email if caller did not supply a valid Firebase localId
    if (!targetUid && targetEmail) {
      const lookup = await lookupFirebaseAuthUsersAdmin(targetEmail);
      const exact = lookup.users.find((u) => u.email === targetEmail);
      if (exact) targetUid = exact.localId;
    }

    if (!targetUid) {
      return {
        ok: false,
        configured: true,
        status: 404,
        error: "User account was not found in Firebase Authentication.",
      };
    }

    let updateRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(cfg.projectId)}/accounts:update`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          localId: targetUid,
          password: params.newPassword,
          emailVerified: true,
        }),
        cache: "no-store",
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      }
    );

    let json = (await updateRes.json().catch(() => ({}))) as {
      localId?: string;
      email?: string;
      error?: { message?: string };
    };

    // Fallback: if passed UID wasn't found in Firebase Auth, try matching by email
    if (
      !updateRes.ok &&
      targetEmail &&
      /USER_NOT_FOUND/i.test(json.error?.message || "")
    ) {
      const lookup = await lookupFirebaseAuthUsersAdmin(targetEmail);
      const exact = lookup.users.find((u) => u.email === targetEmail);
      if (exact && exact.localId !== targetUid) {
        targetUid = exact.localId;
        updateRes = await fetch(
          `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(cfg.projectId)}/accounts:update`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              localId: targetUid,
              password: params.newPassword,
              emailVerified: true,
            }),
            cache: "no-store",
            signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
          }
        );
        json = (await updateRes.json().catch(() => ({}))) as {
          localId?: string;
          email?: string;
          error?: { message?: string };
        };
      }
    }

    if (!updateRes.ok) {
      const code = json.error?.message || `HTTP_${updateRes.status}`;
      return {
        ok: false,
        configured: true,
        status: /USER_NOT_FOUND/i.test(code) ? 404 : 502,
        error: `Firebase Auth password update failed: ${code}`,
      };
    }

    return {
      ok: true,
      configured: true,
      uid: json.localId || targetUid,
      email: json.email || targetEmail || undefined,
    };
  } catch (err) {
    return {
      ok: false,
      configured: true,
      status: 502,
      error: err instanceof Error ? err.message : "Firebase Auth password update failed.",
    };
  }
}

/**
 * Deletes a user from Firebase Auth via Admin REST API.
 * Safe on Cloudflare Workers; returns explicit status without throwing.
 */
export async function deleteFirebaseAuthUserAdmin(params: {
  uid?: string;
  email?: string;
}): Promise<{
  status: "deleted" | "not_found" | "skipped_no_credentials" | "failed";
  error?: string;
}> {
  const cfg = getFirebaseServiceAccountConfig();
  if (!cfg) {
    return { status: "skipped_no_credentials" };
  }

  try {
    const token = await getGoogleOAuthAccessToken(cfg);
    let targetUid = (params.uid ?? "").trim();
    const targetEmail = (params.email ?? "").trim().toLowerCase();

    if (!targetUid && targetEmail) {
      const lookup = await lookupFirebaseAuthUsersAdmin(targetEmail);
      const exact = lookup.users.find((u) => u.email === targetEmail);
      if (exact) targetUid = exact.localId;
    }

    if (!targetUid) {
      return { status: "not_found" };
    }

    const delRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(cfg.projectId)}/accounts:delete`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ localId: targetUid }),
        cache: "no-store",
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      }
    );

    const json = (await delRes.json().catch(() => ({}))) as {
      error?: { message?: string };
    };

    if (delRes.ok) {
      return { status: "deleted" };
    }

    const msg = json.error?.message || "";
    if (/USER_NOT_FOUND/i.test(msg) || delRes.status === 404) {
      // If UID wasn't found, try deleting matching email if provided
      if (targetEmail) {
        const lookup = await lookupFirebaseAuthUsersAdmin(targetEmail);
        const exact = lookup.users.find((u) => u.email === targetEmail);
        if (exact && exact.localId !== targetUid) {
          const retryRes = await fetch(
            `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(cfg.projectId)}/accounts:delete`,
            {
              method: "POST",
              headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({ localId: exact.localId }),
              cache: "no-store",
              signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
            }
          );
          if (retryRes.ok) return { status: "deleted" };
        }
      }
      return { status: "not_found" };
    }

    return {
      status: "failed",
      error: msg || `HTTP ${delRes.status}`,
    };
  } catch (err) {
    return {
      status: "failed",
      error: err instanceof Error ? err.message : "Firebase Auth deletion failed.",
    };
  }
}
