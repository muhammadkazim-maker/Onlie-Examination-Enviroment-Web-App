import { NextResponse } from "next/server";
import { lookupFirebaseAuthUsersAdmin } from "@/lib/firebase-admin-rest";
import {
  getSupabaseServerCredentials,
  requireAuthorizedProfile,
  serverSupabaseRest,
} from "@/lib/server-auth";
import { sanitizeForPostgres } from "@/lib/utils/sanitize-db-text";

export const dynamic = "force-dynamic";

const NO_STORE_PRIVATE = { "Cache-Control": "no-store, private" };
const UPSTREAM_TIMEOUT_MS = 15_000;
const SUPABASE_AUTH_MAX_PAGES = 3;

type LookupStatus = "ACTIVE" | "ORPHANED_AUTH" | "ORPHANED_DB";

export interface AuthLookupMatch {
  userId: string;
  email: string;
  profileName: string | null;
  role: string | null;
  className: string | null;
  createdAt: string | null;
  inDatabase: boolean;
  inFirebaseAuth: boolean;
  inSupabaseAuth: boolean;
  status: LookupStatus;
  firebaseCheckSkipped?: boolean;
}

interface DbProfileLookupRow {
  uid?: string | null;
  email?: string | null;
  display_name?: string | null;
  role?: string | null;
  class_name?: string | null;
  created_at?: string | null;
}

interface SupabaseAuthUserRow {
  id?: string | null;
  email?: string | null;
  user_metadata?: { full_name?: string; name?: string } | null;
  created_at?: string | null;
}

export async function GET(req: Request) {
  try {
    // Strictly Admin-only (Teachers & Students get 403)
    await requireAuthorizedProfile(req, { allowedRoles: ["admin"] });

    const { searchParams } = new URL(req.url);
    const rawQuery = sanitizeForPostgres(searchParams.get("email") ?? "");
    const query = rawQuery.trim().toLowerCase();

    if (query.length < 3) {
      return NextResponse.json(
        { error: "Enter at least 3 characters of an email address to search." },
        { status: 400, headers: NO_STORE_PRIVATE }
      );
    }

    const cfg = getSupabaseServerCredentials();

    // Query ALL active stores in parallel with 15s timeouts
    const [dbRowsResult, firebaseResult, supabaseAuthResult] = await Promise.all([
      (async (): Promise<{ rows: DbProfileLookupRow[]; error?: string }> => {
        if (!cfg) return { rows: [], error: "Database configuration missing." };
        try {
          // Safe column list — NEVER select face_descriptor, passwords, or tokens
          const res = await serverSupabaseRest(
            "student_profiles?select=uid,email,display_name,role,class_name,created_at&order=created_at.desc.nullslast",
            { signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) }
          );
          if (!res.ok) {
            return { rows: [], error: `Database query failed (HTTP ${res.status}).` };
          }
          const json = (await res.json().catch(() => [])) as DbProfileLookupRow[];
          const filtered = (Array.isArray(json) ? json : []).filter((row) => {
            const em = (row.email ?? "").trim().toLowerCase();
            const id = (row.uid ?? "").trim().toLowerCase();
            return em.includes(query) || id === query;
          });
          return { rows: filtered };
        } catch (err) {
          return {
            rows: [],
            error: err instanceof Error ? err.message : "Database lookup failed.",
          };
        }
      })(),
      lookupFirebaseAuthUsersAdmin(query),
      (async (): Promise<{
        configured: boolean;
        users: SupabaseAuthUserRow[];
        error?: string;
      }> => {
        if (!cfg?.isServiceRole) return { configured: false, users: [] };
        try {
          const matches: SupabaseAuthUserRow[] = [];
          for (let page = 1; page <= SUPABASE_AUTH_MAX_PAGES; page += 1) {
            const res = await fetch(
              `${cfg.url}/auth/v1/admin/users?page=${page}&per_page=1000`,
              {
                method: "GET",
                headers: {
                  apikey: cfg.key,
                  Authorization: `Bearer ${cfg.key}`,
                },
                cache: "no-store",
                signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
              }
            );
            if (!res.ok) {
              return {
                configured: true,
                users: matches,
                error: `Supabase Auth query failed (HTTP ${res.status}).`,
              };
            }
            const json = (await res.json().catch(() => ({}))) as {
              users?: SupabaseAuthUserRow[];
            };
            const list = Array.isArray(json.users) ? json.users : [];
            for (const u of list) {
              const em = (u.email ?? "").trim().toLowerCase();
              const id = (u.id ?? "").trim().toLowerCase();
              if (em.includes(query) || id === query) {
                matches.push(u);
              }
            }
            if (list.length < 1000) break;
          }
          return { configured: true, users: matches };
        } catch (err) {
          return {
            configured: true,
            users: [],
            error: err instanceof Error ? err.message : "Supabase Auth lookup failed.",
          };
        }
      })(),
    ]);

    // Merge matches cleanly by normalized email (or uid if email absent)
    const mergedByKey = new Map<string, AuthLookupMatch>();

    const getOrCreate = (key: string, fallbackUserId: string, fallbackEmail: string): AuthLookupMatch => {
      const existing = mergedByKey.get(key);
      if (existing) return existing;
      const fresh: AuthLookupMatch = {
        userId: fallbackUserId,
        email: fallbackEmail,
        profileName: null,
        role: null,
        className: null,
        createdAt: null,
        inDatabase: false,
        inFirebaseAuth: false,
        inSupabaseAuth: false,
        status: "ACTIVE",
      };
      mergedByKey.set(key, fresh);
      return fresh;
    };

    for (const row of dbRowsResult.rows) {
      const uid = (row.uid ?? "").trim();
      const email = (row.email ?? "").trim().toLowerCase();
      if (!uid && !email) continue;
      const key = email || `uid:${uid}`;
      const entry = getOrCreate(key, uid, email);
      if (uid) entry.userId = uid;
      if (email) entry.email = email;
      entry.profileName = row.display_name?.trim() || entry.profileName;
      entry.role = row.role?.trim() || entry.role;
      entry.className = row.class_name?.trim() || entry.className;
      entry.createdAt = row.created_at ?? entry.createdAt;
      entry.inDatabase = true;
    }

    for (const fb of firebaseResult.users) {
      const email = fb.email.trim().toLowerCase();
      const key = email || `uid:${fb.localId}`;
      const entry = getOrCreate(key, fb.localId, email);
      if (!entry.inDatabase) entry.userId = fb.localId;
      if (email && !entry.email) entry.email = email;
      if (!entry.profileName && fb.displayName) entry.profileName = fb.displayName;
      if (!entry.createdAt && fb.createdAt) entry.createdAt = fb.createdAt;
      entry.inFirebaseAuth = true;
    }

    for (const sb of supabaseAuthResult.users) {
      const uid = (sb.id ?? "").trim();
      const email = (sb.email ?? "").trim().toLowerCase();
      if (!uid && !email) continue;
      const key = email || `uid:${uid}`;
      const entry = getOrCreate(key, uid, email);
      if (!entry.userId && uid) entry.userId = uid;
      if (email && !entry.email) entry.email = email;
      const metaName = sb.user_metadata?.full_name || sb.user_metadata?.name;
      if (!entry.profileName && metaName) entry.profileName = metaName;
      if (!entry.createdAt && sb.created_at) entry.createdAt = sb.created_at;
      entry.inSupabaseAuth = true;
    }

    const matches: AuthLookupMatch[] = Array.from(mergedByKey.values()).map((entry) => {
      const inAnyAuth = entry.inFirebaseAuth || entry.inSupabaseAuth;
      if (entry.inDatabase && !inAnyAuth) {
        if (!firebaseResult.configured || firebaseResult.error) {
          // Do not falsely claim ORPHANED_DB when Firebase Auth Admin could not be checked
          return {
            ...entry,
            status: "ACTIVE",
            firebaseCheckSkipped: true,
          };
        }
        return { ...entry, status: "ORPHANED_DB" };
      }
      if (!entry.inDatabase && inAnyAuth) {
        return { ...entry, status: "ORPHANED_AUTH" };
      }
      return { ...entry, status: "ACTIVE" };
    });

    return NextResponse.json(
      {
        ok: true,
        query,
        matches,
        providers: {
          primaryAuth: "firebase",
          firebaseAdminConfigured: firebaseResult.configured,
          firebaseError: firebaseResult.error ?? null,
          supabaseServiceRoleConfigured: supabaseAuthResult.configured,
          supabaseAuthError: supabaseAuthResult.error ?? null,
          databaseError: dbRowsResult.error ?? null,
        },
      },
      { status: 200, headers: NO_STORE_PRIVATE }
    );
  } catch (err) {
    const status =
      err &&
      typeof err === "object" &&
      "status" in err &&
      typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : 500;
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to check account status across authentication stores.",
      },
      { status, headers: NO_STORE_PRIVATE }
    );
  }
}
