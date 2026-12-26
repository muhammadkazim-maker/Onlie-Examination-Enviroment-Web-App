import { NextResponse } from "next/server";
import { SAFE_ACCOUNT_ID_RE } from "@/lib/admin-user-deletion";
import { parseFaceDescriptorVector } from "@/lib/face-vector";
import {
  fetchServerClasses,
  fetchServerProfile,
  getSupabaseServerCredentials,
  invalidateServerProfileCache,
  recordAuditLogServer,
  requireAuthorizedProfile,
  serverSupabaseRest,
  upsertServerProfile,
} from "@/lib/server-auth";
import { pickPreferredAttempt } from "@/lib/utils/duplicate-students";
import { purgeAvatarEdgeCache } from "@/lib/utils/edge-cache";
import { sanitizeForPostgres } from "@/lib/utils/sanitize-db-text";

export const dynamic = "force-dynamic";

const NO_STORE_PRIVATE = { "Cache-Control": "no-store, private" };
const UPSTREAM_TIMEOUT_MS = 15_000;

interface AttemptRow {
  id: string;
  exam_id: string;
  student_uid: string;
  student_name?: string | null;
  student_email?: string | null;
  status?: string | null;
  score?: number | null;
  submitted_at?: string | number | null;
  started_at?: string | number | null;
  updated_at?: string | number | null;
}

function toTimestampInput(raw: unknown): string | number | null | undefined {
  if (typeof raw === "string" || typeof raw === "number") return raw;
  return null;
}

function parseTimestampMs(raw: unknown): number {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string" && raw.trim()) {
    const ms = Date.parse(raw);
    if (Number.isFinite(ms)) return ms;
  }
  return Number.MAX_SAFE_INTEGER;
}

function pickEarliestIsoDate(a: unknown, b: unknown): string | null {
  const va = toTimestampInput(a);
  const vb = toTimestampInput(b);
  const msA = parseTimestampMs(va);
  const msB = parseTimestampMs(vb);
  if (msA === Number.MAX_SAFE_INTEGER && msB === Number.MAX_SAFE_INTEGER) {
    return null;
  }
  const chosen = msB < msA ? vb : va;
  if (typeof chosen === "number") return new Date(chosen).toISOString();
  if (typeof chosen === "string" && chosen.trim()) {
    const parsed = Date.parse(chosen);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : chosen.trim();
  }
  return null;
}

async function safeRest(pathAndQuery: string, init: RequestInit): Promise<Response | null> {
  try {
    return await serverSupabaseRest(pathAndQuery, {
      ...init,
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch {
    return null;
  }
}

async function fetchAttemptsForStudent(studentUid: string): Promise<AttemptRow[]> {
  const res = await safeRest(
    `attempts?student_uid=eq.${encodeURIComponent(studentUid)}&select=id,exam_id,student_uid,student_name,student_email,status,score,submitted_at,started_at,updated_at`,
    { method: "GET" }
  );
  if (!res || !res.ok) return [];
  const rows = (await res.json().catch(() => [])) as AttemptRow[];
  return Array.isArray(rows)
    ? rows.filter((r) => r && typeof r.id === "string" && typeof r.exam_id === "string")
    : [];
}

export async function POST(req: Request) {
  try {
    // 1. Strict admin-only authorization (rejects teachers/students with 403)
    const { profile: admin } = await requireAuthorizedProfile(req, {
      allowedRoles: ["admin"],
    });

    const rawBody = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const body = sanitizeForPostgres(rawBody);

    const primaryUserId =
      typeof body.primaryUserId === "string" ? body.primaryUserId.trim() : "";
    const duplicateUserId =
      typeof body.duplicateUserId === "string" ? body.duplicateUserId.trim() : "";

    if (
      !primaryUserId ||
      !duplicateUserId ||
      !SAFE_ACCOUNT_ID_RE.test(primaryUserId) ||
      !SAFE_ACCOUNT_ID_RE.test(duplicateUserId)
    ) {
      return NextResponse.json(
        { error: "Valid primaryUserId and duplicateUserId are required." },
        { status: 400, headers: NO_STORE_PRIVATE }
      );
    }

    if (primaryUserId === duplicateUserId) {
      return NextResponse.json(
        { error: "Cannot merge a student account into itself." },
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

    // 2. Load both profiles including photo & 128-D descriptor for safe backfill
    const [primary, duplicate] = await Promise.all([
      fetchServerProfile(primaryUserId, { includeBiometrics: true, includePhoto: true }),
      fetchServerProfile(duplicateUserId, { includeBiometrics: true, includePhoto: true }),
    ]);

    if (!primary) {
      return NextResponse.json(
        { error: "Primary student profile was not found." },
        { status: 404, headers: NO_STORE_PRIVATE }
      );
    }
    if (!duplicate) {
      return NextResponse.json(
        { error: "Duplicate student profile was not found." },
        { status: 404, headers: NO_STORE_PRIVATE }
      );
    }
    if (primary.role === "admin" || duplicate.role === "admin") {
      return NextResponse.json(
        { error: "Administrator accounts cannot be merged." },
        { status: 403, headers: NO_STORE_PRIVATE }
      );
    }
    if (primary.role !== "student" || duplicate.role !== "student") {
      return NextResponse.json(
        { error: "Only student profiles can be merged with this tool." },
        { status: 400, headers: NO_STORE_PRIVATE }
      );
    }

    const nowIso = new Date().toISOString();
    const encodedPrimary = encodeURIComponent(primaryUserId);
    const encodedDuplicate = encodeURIComponent(duplicateUserId);

    // 3. Reconcile & migrate exam attempts without PostgreSQL 23505 conflicts
    const [primaryAttempts, duplicateAttempts] = await Promise.all([
      fetchAttemptsForStudent(primaryUserId),
      fetchAttemptsForStudent(duplicateUserId),
    ]);

    const primaryByExam = new Map<string, AttemptRow[]>();
    for (const att of primaryAttempts) {
      const list = primaryByExam.get(att.exam_id) ?? [];
      list.push(att);
      primaryByExam.set(att.exam_id, list);
    }

    let migratedAttempts = 0;
    let droppedDuplicateAttempts = 0;
    const reassignedAttemptIds: string[] = [];

    for (const dupAtt of duplicateAttempts) {
      const encodedDupAttId = encodeURIComponent(dupAtt.id);
      const existingPrimaryList = primaryByExam.get(dupAtt.exam_id) ?? [];

      if (existingPrimaryList.length === 0) {
        const patchRes = await safeRest(`attempts?id=eq.${encodedDupAttId}`, {
          method: "PATCH",
          body: JSON.stringify(
            sanitizeForPostgres({
              student_uid: primaryUserId,
              student_name: primary.name,
              student_email: primary.email,
              updated_at: nowIso,
            })
          ),
        });
        if (patchRes?.ok) {
          migratedAttempts += 1;
          reassignedAttemptIds.push(dupAtt.id);
          primaryByExam.set(dupAtt.exam_id, [
            { ...dupAtt, student_uid: primaryUserId },
          ]);
        }
        continue;
      }

      // Both primary and duplicate have an attempt for this exam_id — pick preferred winner
      let bestPrimary = existingPrimaryList[0];
      for (let i = 1; i < existingPrimaryList.length; i += 1) {
        bestPrimary = pickPreferredAttempt(bestPrimary, existingPrimaryList[i]).keep;
      }

      const decision = pickPreferredAttempt(bestPrimary, dupAtt);
      if (decision.keepSource === "primary") {
        // Drop redundant duplicate attempt + its violations first
        await safeRest(`violations?attempt_id=eq.${encodedDupAttId}`, {
          method: "DELETE",
        });
        await safeRest(`attempts?id=eq.${encodedDupAttId}`, {
          method: "DELETE",
        });
        droppedDuplicateAttempts += 1;
      } else {
        // Duplicate attempt is better (submitted / higher score / newer).
        // Remove the lower primary attempt(s) first to avoid unique (exam_id, student_uid) conflicts.
        for (const oldPrimary of existingPrimaryList) {
          const encodedOldPrimary = encodeURIComponent(oldPrimary.id);
          await safeRest(`violations?attempt_id=eq.${encodedOldPrimary}`, {
            method: "DELETE",
          });
          await safeRest(`attempts?id=eq.${encodedOldPrimary}`, {
            method: "DELETE",
          });
        }
        const patchRes = await safeRest(`attempts?id=eq.${encodedDupAttId}`, {
          method: "PATCH",
          body: JSON.stringify(
            sanitizeForPostgres({
              student_uid: primaryUserId,
              student_name: primary.name,
              student_email: primary.email,
              updated_at: nowIso,
            })
          ),
        });
        if (patchRes?.ok) {
          migratedAttempts += 1;
          reassignedAttemptIds.push(dupAtt.id);
          primaryByExam.set(dupAtt.exam_id, [
            { ...dupAtt, student_uid: primaryUserId },
          ]);
        }
      }
    }

    // 4. Reassign violations linked to migrated attempts and any remaining duplicate violations
    let migratedViolations = 0;
    const seenViolationIds = new Set<string>();

    for (const attId of reassignedAttemptIds) {
      const encodedAttId = encodeURIComponent(attId);
      const listRes = await safeRest(
        `violations?attempt_id=eq.${encodedAttId}&select=id`,
        { method: "GET" }
      );
      if (listRes?.ok) {
        const rows = (await listRes.json().catch(() => [])) as Array<{ id?: string }>;
        for (const r of Array.isArray(rows) ? rows : []) {
          if (typeof r.id === "string" && r.id) seenViolationIds.add(r.id);
        }
      }
      await safeRest(`violations?attempt_id=eq.${encodedAttId}`, {
        method: "PATCH",
        body: JSON.stringify(
          sanitizeForPostgres({
            student_uid: primaryUserId,
            student_name: primary.name,
          })
        ),
      });
    }

    const remainingVioRes = await safeRest(
      `violations?student_uid=eq.${encodedDuplicate}&select=id`,
      { method: "GET" }
    );
    if (remainingVioRes?.ok) {
      const rows = (await remainingVioRes.json().catch(() => [])) as Array<{ id?: string }>;
      for (const r of Array.isArray(rows) ? rows : []) {
        if (typeof r.id === "string" && r.id) seenViolationIds.add(r.id);
      }
    }
    await safeRest(`violations?student_uid=eq.${encodedDuplicate}`, {
      method: "PATCH",
      body: JSON.stringify(
        sanitizeForPostgres({
          student_uid: primaryUserId,
          student_name: primary.name,
        })
      ),
    });
    migratedViolations = seenViolationIds.size;

    // 5. Reassign class_change_requests from duplicate to primary
    await safeRest(`class_change_requests?student_uid=eq.${encodedDuplicate}`, {
      method: "PATCH",
      body: JSON.stringify(
        sanitizeForPostgres({
          student_uid: primaryUserId,
        })
      ),
    });

    // 6. Non-destructively backfill missing fields onto primary profile
    const primaryFace = parseFaceDescriptorVector(primary.faceDescriptor);
    const duplicateFace = parseFaceDescriptorVector(duplicate.faceDescriptor);
    const shouldBackfillFace = !primaryFace && Boolean(duplicateFace);

    const primaryHasClass =
      Boolean(primary.classId?.trim()) &&
      (primary.className ?? "").trim().toLowerCase() !== "unassigned";
    const resolvedClassId = primaryHasClass
      ? primary.classId
      : duplicate.classId || primary.classId;
    const resolvedClassName = primaryHasClass
      ? primary.className
      : duplicate.className || primary.className;

    const earliestCreatedAt =
      pickEarliestIsoDate(primary.createdAt, duplicate.createdAt) ?? primary.createdAt;

    const mergedPrimary = sanitizeForPostgres({
      uid: primary.uid,
      name: primary.name?.trim() || duplicate.name?.trim() || primary.email,
      email: primary.email, // Always preserve primary's canonical email
      role: "student" as const,
      approvalStatus: primary.approvalStatus ?? "approved",
      mustChangePassword: Boolean(primary.mustChangePassword),
      phone: primary.phone || duplicate.phone || null,
      phoneVerified: Boolean(primary.phoneVerified || (!primary.phone && duplicate.phoneVerified)),
      emailVerified: Boolean(primary.emailVerified),
      fatherName: primary.fatherName || duplicate.fatherName || null,
      fatherPhone: primary.fatherPhone || duplicate.fatherPhone || null,
      fatherPhoneVerified: Boolean(
        primary.fatherPhoneVerified || (!primary.fatherPhone && duplicate.fatherPhoneVerified)
      ),
      dob: primary.dob || duplicate.dob || null,
      classId: resolvedClassId || null,
      className: resolvedClassName || null,
      studentCode: primary.studentCode?.trim() || duplicate.studentCode?.trim() || null,
      subjects: primary.subjects ?? [],
      authorizedClassIds: primary.authorizedClassIds ?? [],
      photoUrl: primary.photoUrl?.trim() || duplicate.photoUrl?.trim() || null,
      faceDescriptor: shouldBackfillFace ? duplicateFace : primaryFace,
      instituteId: primary.instituteId || duplicate.instituteId || null,
      createdAt: earliestCreatedAt,
      lastLoginAt: primary.lastLoginAt ?? nowIso,
    });

    const shouldBackfillPhoto =
      !primary.photoUrl?.trim() && Boolean(duplicate.photoUrl?.trim());

    await upsertServerProfile(mergedPrimary, {
      updateBiometrics: shouldBackfillFace,
      updatePhoto: shouldBackfillPhoto,
    });

    if (shouldBackfillPhoto) {
      await purgeAvatarEdgeCache(primaryUserId, new URL(req.url).origin).catch(() => {});
    }

    // Preserve earliest created_at in DB when duplicate joined earlier than primary
    const primaryMs = parseTimestampMs(primary.createdAt);
    const dupMs = parseTimestampMs(duplicate.createdAt);
    if (dupMs < primaryMs && typeof earliestCreatedAt === "string") {
      await safeRest(`student_profiles?uid=eq.${encodedPrimary}`, {
        method: "PATCH",
        body: JSON.stringify({ created_at: earliestCreatedAt }),
      });
      invalidateServerProfileCache(primaryUserId);
    }

    // 7. Reconcile school_classes.student_ids (remove duplicate everywhere; keep primary once)
    const { classes } = await fetchServerClasses();
    const classPatches: Array<Promise<Response | null>> = [];
    for (const cls of classes) {
      const currentIds = Array.isArray(cls.studentIds) ? cls.studentIds : [];
      const hasDuplicate = currentIds.includes(duplicateUserId);
      const primaryCount = currentIds.filter((id) => id === primaryUserId).length;
      const shouldContainPrimary =
        Boolean(resolvedClassId) && cls.id === resolvedClassId;

      const needsChange =
        hasDuplicate ||
        primaryCount > 1 ||
        (shouldContainPrimary && primaryCount === 0);

      if (!needsChange) continue;

      const cleaned = currentIds.filter(
        (id) => id !== duplicateUserId && id !== primaryUserId
      );
      if (shouldContainPrimary || (!resolvedClassId && primaryCount > 0)) {
        cleaned.push(primaryUserId);
      }
      classPatches.push(
        safeRest(`school_classes?id=eq.${encodeURIComponent(cls.id)}`, {
          method: "PATCH",
          body: JSON.stringify({
            student_ids: Array.from(new Set(cleaned)),
            updated_at: nowIso,
          }),
        })
      );
    }
    if (classPatches.length > 0) {
      await Promise.all(classPatches);
    }

    // 8. Delete duplicate profile row from public.student_profiles
    const delProfileRes = await serverSupabaseRest(
      `student_profiles?uid=eq.${encodedDuplicate}`,
      {
        method: "DELETE",
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      }
    );
    if (!delProfileRes.ok) {
      const errBody = await delProfileRes.text().catch(() => "");
      console.error(
        "[admin/users/merge] Failed to delete duplicate student_profiles row:",
        delProfileRes.status,
        errBody
      );
      return NextResponse.json(
        {
          error:
            "Records were migrated, but deleting the duplicate profile row failed. Please retry.",
        },
        { status: 502, headers: NO_STORE_PRIVATE }
      );
    }
    invalidateServerProfileCache(duplicateUserId);

    // 9. Best-effort Supabase Auth admin deletion (404/400/422 non-UUID Firebase UIDs safe)
    let supabaseAuthStatus: "deleted" | "not_found" | "skipped_no_service_role" | "failed" =
      "skipped_no_service_role";
    if (cfg.isServiceRole) {
      try {
        const authRes = await fetch(
          `${cfg.url}/auth/v1/admin/users/${encodedDuplicate}`,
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
        } else if (
          authRes.status === 404 ||
          authRes.status === 400 ||
          authRes.status === 422
        ) {
          supabaseAuthStatus = "not_found";
        } else {
          supabaseAuthStatus = "failed";
        }
      } catch {
        supabaseAuthStatus = "failed";
      }
    }

    // 10. Write audit log (no secrets, tokens, or biometric vectors)
    await recordAuditLogServer({
      actorUid: admin.uid,
      actorRole: admin.role,
      actorName: admin.name,
      action: "STUDENT_PROFILES_MERGED",
      targetType: "user_profile",
      targetId: primaryUserId,
      summary: `Merged duplicate student ${duplicate.name} (${duplicate.email}) into ${primary.name} (${primary.email}).`,
      metadata: {
        primaryUserId,
        primaryEmail: primary.email,
        removedDuplicateId: duplicateUserId,
        removedDuplicateEmail: duplicate.email,
        migratedAttempts,
        droppedDuplicateAttempts,
        migratedViolations,
        backfilledFaceDescriptor: shouldBackfillFace,
        supabaseAuthStatus,
        mergedByAdminId: admin.uid,
      },
    });

    return NextResponse.json(
      {
        ok: true,
        primaryUserId,
        removedDuplicateId: duplicateUserId,
        migratedAttempts,
        migratedViolations,
        droppedDuplicateAttempts,
        supabaseAuthStatus,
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
            : "Failed to merge duplicate student profiles.",
      },
      { status, headers: NO_STORE_PRIVATE }
    );
  }
}
