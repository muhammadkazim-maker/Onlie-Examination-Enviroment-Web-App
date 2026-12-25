import { NextResponse } from "next/server";
import {
  buildPostgrestInFilter,
  chunkIds,
  evaluateDeleteSafetyGuards,
  extractSupabaseStorageObject,
  SAFE_ACCOUNT_ID_RE,
} from "@/lib/admin-user-deletion";
import { deleteFirebaseAuthUserAdmin } from "@/lib/firebase-admin-rest";
import {
  fetchAllServerProfiles,
  fetchServerClasses,
  fetchServerProfile,
  getSupabaseServerCredentials,
  invalidateServerProfileCache,
  recordAuditLogServer,
  requireAuthorizedProfile,
  serverSupabaseRest,
} from "@/lib/server-auth";

export const dynamic = "force-dynamic";

const NO_STORE_PRIVATE = { "Cache-Control": "no-store, private" };
const UPSTREAM_TIMEOUT_MS = 15_000;
const FIREBASE_MANUAL_NOTICE =
  "Database records and Supabase Auth (if present) have been cleared. Set FIREBASE_SERVICE_ACCOUNT_JSON on the server (or remove the user in Firebase Console → Authentication) to also delete the Firebase Auth login.";

async function safeIgnoreRest(pathAndQuery: string, init: RequestInit): Promise<boolean> {
  try {
    const res = await serverSupabaseRest(pathAndQuery, {
      ...init,
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ userId: string }> }
) {
  try {
    // 1. Strict admin-only authorization (rejects teachers/students with 403)
    const { profile: caller } = await requireAuthorizedProfile(req, {
      allowedRoles: ["admin"],
    });

    const resolvedParams = await context.params;
    const targetUserId = decodeURIComponent(resolvedParams?.userId ?? "").trim();

    if (!targetUserId || !SAFE_ACCOUNT_ID_RE.test(targetUserId)) {
      return NextResponse.json(
        { error: "Invalid target user identifier." },
        { status: 400, headers: NO_STORE_PRIVATE }
      );
    }

    if (targetUserId === caller.uid) {
      return NextResponse.json(
        { error: "You cannot delete your own active admin account." },
        { status: 400, headers: NO_STORE_PRIVATE }
      );
    }

    const cfg = getSupabaseServerCredentials();
    if (!cfg) {
      return NextResponse.json(
        { error: "Server database configuration is missing." },
        { status: 500, headers: NO_STORE_PRIVATE }
      );
    }

    const { searchParams } = new URL(req.url);
    const cleanupOrphan = searchParams.get("cleanup") === "1";
    const queryEmail = (searchParams.get("email") ?? "").trim().toLowerCase();

    // Fetch target profile (including photoUrl for storage cleanup, excluding biometrics from logs/response)
    const target = await fetchServerProfile(targetUserId, {
      includeBiometrics: false,
      includePhoto: true,
    });

    if (!target) {
      if (!cleanupOrphan) {
        return NextResponse.json(
          { error: "Target user account not found." },
          { status: 404, headers: NO_STORE_PRIVATE }
        );
      }

      // Orphaned Auth-only cleanup (exists in Firebase Auth or Supabase Auth, missing from DB)
      const encodedOrphanId = encodeURIComponent(targetUserId);
      let supabaseAuthStatus: "deleted" | "not_found" | "skipped_no_service_role" | "failed" =
        "skipped_no_service_role";
      if (cfg.isServiceRole) {
        try {
          const authRes = await fetch(
            `${cfg.url}/auth/v1/admin/users/${encodedOrphanId}`,
            {
              method: "DELETE",
              headers: {
                apikey: cfg.key,
                Authorization: `Bearer ${cfg.key}`,
              },
              cache: "no-store",
              signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
            }
          );
          if (authRes.ok || authRes.status === 204) {
            supabaseAuthStatus = "deleted";
          } else if (authRes.status === 404 || authRes.status === 400 || authRes.status === 422) {
            supabaseAuthStatus = "not_found";
          } else {
            supabaseAuthStatus = "failed";
          }
        } catch {
          supabaseAuthStatus = "failed";
        }
      }

      const firebaseRes = await deleteFirebaseAuthUserAdmin({
        uid: targetUserId,
        email: queryEmail || undefined,
      });

      const deletedAnywhere =
        firebaseRes.status === "deleted" || supabaseAuthStatus === "deleted";
      if (!deletedAnywhere && firebaseRes.status === "skipped_no_credentials") {
        return NextResponse.json(
          {
            error:
              "Firebase Admin credentials (FIREBASE_SERVICE_ACCOUNT_JSON) are not configured on the server. Add it or delete this orphaned user directly in Firebase Console → Authentication.",
            firebaseAuthStatus: firebaseRes.status,
            supabaseAuthStatus,
          },
          { status: 503, headers: NO_STORE_PRIVATE }
        );
      }

      await recordAuditLogServer({
        actorUid: caller.uid,
        actorRole: caller.role,
        actorName: caller.name,
        action: "ORPHANED_AUTH_ACCOUNT_DELETED",
        targetType: "auth_user",
        targetId: targetUserId,
        summary: `Administrator cleaned up orphaned Auth account ${queryEmail || targetUserId}.`,
        metadata: {
          deletedEmail: queryEmail || null,
          deletedByAdminId: caller.uid,
          firebaseAuthStatus: firebaseRes.status,
          supabaseAuthStatus,
        },
      });

      return NextResponse.json(
        {
          ok: true,
          deletedUserId: targetUserId,
          deletedRole: "orphan_auth",
          cleanedTables: [],
          supabaseAuthStatus,
          firebaseAuthStatus: firebaseRes.status,
          firebaseAuthNotice:
            firebaseRes.status === "skipped_no_credentials" || firebaseRes.status === "failed"
              ? FIREBASE_MANUAL_NOTICE
              : null,
        },
        { status: 200, headers: NO_STORE_PRIVATE }
      );
    }

    // 2. Last-admin safety guard
    let remainingOtherAdminsCount = 1;
    if (target.role === "admin") {
      const admins = await fetchAllServerProfiles("admin", {
        includeBiometrics: false,
        includePhoto: false,
      });
      remainingOtherAdminsCount = admins.filter((a) => a.uid !== targetUserId).length;
    }

    const guard = evaluateDeleteSafetyGuards({
      targetUserId,
      callerUid: caller.uid,
      targetRole: target.role,
      remainingOtherAdminsCount,
    });
    if (!guard.allowed) {
      return NextResponse.json(
        { error: guard.error },
        { status: guard.status, headers: NO_STORE_PRIVATE }
      );
    }

    const encodedId = encodeURIComponent(targetUserId);
    const cleanedTables: string[] = [];
    const nowIso = new Date().toISOString();

    // 3. Stage 1 — Order-Safe Database Cleanup (Service Role Only)
    // 3a. Collect student's attempt IDs and remove violations linked to those attempts first
    let attemptIds: string[] = [];
    try {
      const attListRes = await serverSupabaseRest(
        `attempts?student_uid=eq.${encodedId}&select=id`,
        { signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) }
      );
      if (attListRes.ok) {
        const rows = (await attListRes.json()) as Array<{ id?: string }>;
        attemptIds = (Array.isArray(rows) ? rows : [])
          .map((r) => (typeof r.id === "string" ? r.id.trim() : ""))
          .filter((id) => Boolean(id) && SAFE_ACCOUNT_ID_RE.test(id));
      }
    } catch {
      attemptIds = [];
    }

    if (attemptIds.length > 0) {
      for (const batch of chunkIds(attemptIds, 50)) {
        const inExpr = encodeURIComponent(buildPostgrestInFilter(batch));
        await safeIgnoreRest(`violations?attempt_id=in.(${inExpr})`, {
          method: "DELETE",
        });
      }
      cleanedTables.push("violations");
    }

    // 3b. Delete attempts, class_change_requests, and teacher_subject_assignments
    if (
      await safeIgnoreRest(`attempts?student_uid=eq.${encodedId}`, {
        method: "DELETE",
      })
    ) {
      cleanedTables.push("attempts");
    }

    if (
      await safeIgnoreRest(`class_change_requests?student_uid=eq.${encodedId}`, {
        method: "DELETE",
      })
    ) {
      cleanedTables.push("class_change_requests");
    }

    if (
      await safeIgnoreRest(`teacher_subject_assignments?teacher_uid=eq.${encodedId}`, {
        method: "DELETE",
      })
    ) {
      cleanedTables.push("teacher_subject_assignments");
    }

    // 3c. Remove targetUserId from school_classes student_ids & teacher_ids JSONB arrays
    const { classes } = await fetchServerClasses();
    const classesToUpdate = classes.filter(
      (cls) =>
        (cls.studentIds ?? []).includes(targetUserId) ||
        (cls.teacherIds ?? []).includes(targetUserId)
    );
    if (classesToUpdate.length > 0) {
      await Promise.all(
        classesToUpdate.map((cls) =>
          safeIgnoreRest(`school_classes?id=eq.${encodeURIComponent(cls.id)}`, {
            method: "PATCH",
            body: JSON.stringify({
              student_ids: (cls.studentIds ?? []).filter((id) => id !== targetUserId),
              teacher_ids: (cls.teacherIds ?? []).filter((id) => id !== targetUserId),
              updated_at: nowIso,
            }),
          })
        )
      );
      cleanedTables.push("school_classes");
    }

    // 3d. Preserve authored exams & detach teacher/admin ownership pointers cleanly
    await Promise.all([
      safeIgnoreRest(`exams?created_by=eq.${encodedId}`, {
        method: "PATCH",
        body: JSON.stringify({ created_by: null }),
      }),
      safeIgnoreRest(`exams?owner_teacher_id=eq.${encodedId}`, {
        method: "PATCH",
        body: JSON.stringify({ owner_teacher_id: null }),
      }),
      safeIgnoreRest(`exams?created_by_admin_id=eq.${encodedId}`, {
        method: "PATCH",
        body: JSON.stringify({ created_by_admin_id: null }),
      }),
      safeIgnoreRest(`exams?published_by_admin_id=eq.${encodedId}`, {
        method: "PATCH",
        body: JSON.stringify({ published_by_admin_id: null }),
      }),
    ]);
    cleanedTables.push("exams (detached ownership)");

    // 3e. Clear system_bootstrap_state.primary_admin_uid if pointing to deleted admin
    if (target.role === "admin") {
      await safeIgnoreRest(
        `system_bootstrap_state?primary_admin_uid=eq.${encodedId}`,
        {
          method: "PATCH",
          body: JSON.stringify({ primary_admin_uid: null, updated_at: nowIso }),
        }
      );
    }

    // 3f. Delete authoritative profile row from public.student_profiles
    const profileDeleteRes = await serverSupabaseRest(
      `student_profiles?uid=eq.${encodedId}`,
      {
        method: "DELETE",
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      }
    );
    if (!profileDeleteRes.ok) {
      const errBody = await profileDeleteRes.text().catch(() => "");
      console.error("[admin/users DELETE] student_profiles delete failed:", profileDeleteRes.status, errBody);
      return NextResponse.json(
        { error: "Failed to remove user profile from the database." },
        { status: 502, headers: NO_STORE_PRIVATE }
      );
    }
    invalidateServerProfileCache(targetUserId);
    cleanedTables.push("student_profiles");

    // 4. Stage 2 — Best-Effort Storage Cleanup (Non-Blocking)
    let storageCleanupStatus: "not_applicable" | "deleted" | "skipped_or_missing" =
      "not_applicable";
    const storageRef = extractSupabaseStorageObject(target.photoUrl, cfg.url);
    if (storageRef && cfg.isServiceRole) {
      try {
        const storagePathEncoded = storageRef.objectPath
          .split("/")
          .map((seg) => encodeURIComponent(seg))
          .join("/");
        const storageRes = await fetch(
          `${cfg.url}/storage/v1/object/${encodeURIComponent(storageRef.bucket)}/${storagePathEncoded}`,
          {
            method: "DELETE",
            headers: {
              apikey: cfg.key,
              Authorization: `Bearer ${cfg.key}`,
            },
            cache: "no-store",
            signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
          }
        );
        storageCleanupStatus = storageRes.ok ? "deleted" : "skipped_or_missing";
      } catch {
        storageCleanupStatus = "skipped_or_missing";
      }
    }

    // 5. Stage 3 — Supabase Auth Admin Deletion (404 / non-UUID Firebase UID treated safely)
    let supabaseAuthStatus: "deleted" | "not_found" | "skipped_no_service_role" | "failed" =
      "skipped_no_service_role";
    if (cfg.isServiceRole) {
      try {
        const authRes = await fetch(
          `${cfg.url}/auth/v1/admin/users/${encodedId}`,
          {
            method: "DELETE",
            headers: {
              apikey: cfg.key,
              Authorization: `Bearer ${cfg.key}`,
            },
            cache: "no-store",
            signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
          }
        );
        if (authRes.ok || authRes.status === 204) {
          supabaseAuthStatus = "deleted";
        } else if (authRes.status === 404 || authRes.status === 400 || authRes.status === 422) {
          // Firebase UIDs are non-UUIDs / absent in auth.users — safe to treat as already gone
          supabaseAuthStatus = "not_found";
        } else {
          supabaseAuthStatus = "failed";
        }
      } catch {
        supabaseAuthStatus = "failed";
      }
    }

    // 5b. Stage 3b — Firebase Auth Admin Deletion (primary auth provider)
    const firebaseRes = await deleteFirebaseAuthUserAdmin({
      uid: targetUserId,
      email: target.email,
    });

    // 6. Stage 4 — Audit Log (no secrets, tokens, or biometric vectors)
    await recordAuditLogServer({
      actorUid: caller.uid,
      actorRole: caller.role,
      actorName: caller.name,
      action: "USER_ACCOUNT_DELETED",
      targetType: "user_profile",
      targetId: targetUserId,
      summary: `Administrator permanently deleted ${target.role} account for ${target.name} (${target.email}).`,
      metadata: {
        deletedName: target.name,
        deletedEmail: target.email,
        deletedRole: target.role,
        deletedByAdminId: caller.uid,
        cleanedTables,
        storageCleanupStatus,
        supabaseAuthStatus,
        firebaseAuthStatus: firebaseRes.status,
      },
    });

    return NextResponse.json(
      {
        ok: true,
        deletedUserId: targetUserId,
        deletedRole: target.role,
        cleanedTables,
        storageCleanupStatus,
        supabaseAuthStatus,
        firebaseAuthStatus: firebaseRes.status,
        firebaseAuthNotice:
          firebaseRes.status === "deleted" || firebaseRes.status === "not_found"
            ? null
            : FIREBASE_MANUAL_NOTICE,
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
            : "Failed to delete user account.",
      },
      { status, headers: NO_STORE_PRIVATE }
    );
  }
}
