import { NextResponse } from "next/server";
import { SAFE_ACCOUNT_ID_RE } from "@/lib/admin-user-deletion";
import { updateFirebaseAuthPasswordAdmin } from "@/lib/firebase-admin-rest";
import {
  fetchServerProfile,
  getSupabaseServerCredentials,
  recordAuditLogServer,
  requireAuthorizedProfile,
} from "@/lib/server-auth";
import { sanitizeForPostgres } from "@/lib/utils/sanitize-db-text";

export const dynamic = "force-dynamic";

const NO_STORE_PRIVATE = { "Cache-Control": "no-store, private" };
const UPSTREAM_TIMEOUT_MS = 15_000;

export async function POST(req: Request) {
  try {
    // Strictly Admin-only (Teachers & Students get 403)
    const { profile: caller } = await requireAuthorizedProfile(req, {
      allowedRoles: ["admin"],
    });

    const rawBody = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const body = sanitizeForPostgres(rawBody);

    const userId = typeof body.userId === "string" ? body.userId.trim() : "";
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const newPassword =
      typeof body.newPassword === "string" ? body.newPassword.trim() : "";

    if (!userId && !email) {
      return NextResponse.json(
        { error: "Target user ID or email address is required." },
        { status: 400, headers: NO_STORE_PRIVATE }
      );
    }

    if (userId && !SAFE_ACCOUNT_ID_RE.test(userId)) {
      return NextResponse.json(
        { error: "Invalid target user identifier." },
        { status: 400, headers: NO_STORE_PRIVATE }
      );
    }

    if (newPassword.length < 6) {
      return NextResponse.json(
        { error: "New password must be at least 6 characters long." },
        { status: 400, headers: NO_STORE_PRIVATE }
      );
    }

    if (newPassword.length > 128) {
      return NextResponse.json(
        { error: "New password must be 128 characters or fewer." },
        { status: 400, headers: NO_STORE_PRIVATE }
      );
    }

    // Load DB profile if present to enforce admin protection & capture target email
    const targetProfile = userId
      ? await fetchServerProfile(userId, {
          includeBiometrics: false,
          includePhoto: false,
        })
      : null;

    if (targetProfile?.role === "admin" && targetProfile.uid !== caller.uid) {
      return NextResponse.json(
        { error: "Resetting another administrator's password is not allowed." },
        { status: 403, headers: NO_STORE_PRIVATE }
      );
    }

    const effectiveEmail = (email || targetProfile?.email || "").trim().toLowerCase();

    // 1. Primary active auth provider: Firebase Authentication
    const firebaseRes = await updateFirebaseAuthPasswordAdmin({
      uid: userId || undefined,
      email: effectiveEmail || undefined,
      newPassword,
    });

    // 2. Legacy / secondary guard: Supabase Auth (only if user exists there & service role present)
    let supabaseAuthUpdated = false;
    const cfg = getSupabaseServerCredentials();
    if (cfg?.isServiceRole && userId) {
      try {
        const sbRes = await fetch(
          `${cfg.url}/auth/v1/admin/users/${encodeURIComponent(userId)}`,
          {
            method: "PUT",
            headers: {
              apikey: cfg.key,
              Authorization: `Bearer ${cfg.key}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              password: newPassword,
              email_confirm: true,
            }),
            cache: "no-store",
            signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
          }
        );
        if (sbRes.ok) {
          supabaseAuthUpdated = true;
        }
      } catch {
        // Non-fatal if Supabase Auth does not hold this Firebase user
      }
    }

    if (!firebaseRes.ok && !supabaseAuthUpdated) {
      return NextResponse.json(
        {
          error:
            firebaseRes.error ||
            "Could not update password on any configured authentication provider.",
          firebaseAdminConfigured: firebaseRes.configured,
        },
        { status: firebaseRes.status ?? 502, headers: NO_STORE_PRIVATE }
      );
    }

    // Audit log — NEVER store raw password or secrets
    await recordAuditLogServer({
      actorUid: caller.uid,
      actorRole: caller.role,
      actorName: caller.name,
      action: "ADMIN_DIRECT_PASSWORD_RESET",
      targetType: "user_profile",
      targetId: firebaseRes.uid || userId || effectiveEmail,
      summary: `Administrator directly reset password for ${targetProfile?.name || effectiveEmail || userId}.`,
      metadata: {
        targetUserId: firebaseRes.uid || userId || null,
        targetEmail: effectiveEmail || null,
        targetRole: targetProfile?.role || null,
        resetByAdminId: caller.uid,
        firebaseAuthUpdated: firebaseRes.ok,
        supabaseAuthUpdated,
      },
    });

    return NextResponse.json(
      {
        ok: true,
        userId: firebaseRes.uid || userId,
        email: firebaseRes.email || effectiveEmail || undefined,
        firebaseAuthUpdated: firebaseRes.ok,
        supabaseAuthUpdated,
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
            : "Failed to directly reset user password.",
      },
      { status, headers: NO_STORE_PRIVATE }
    );
  }
}
