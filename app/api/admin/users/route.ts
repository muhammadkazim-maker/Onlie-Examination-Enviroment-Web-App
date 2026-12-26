import { NextResponse } from "next/server";
import type { CountryCode } from "libphonenumber-js";
import {
  fetchAllServerProfiles,
  fetchServerClasses,
  fetchServerProfile,
  recordAuditLogServer,
  requireAuthorizedProfile,
  serverSupabaseRest,
  upsertServerProfile,
} from "@/lib/server-auth";
import { buildAvatarUrl } from "@/lib/utils/avatar-url";
import { dedupeByUid } from "@/lib/utils/duplicate-students";
import {
  normalizePhoneToE164,
  normalizeSubjectList,
  validateDateOfBirth,
} from "@/lib/validation";
import type { ApprovalStatus, UserRole } from "@/types/exam";

export const dynamic = "force-dynamic";

const ALLOWED_APPROVALS = new Set<ApprovalStatus>([
  "approved",
  "pending_approval",
  "rejected",
  "suspended",
]);

export async function GET(req: Request) {
  try {
    await requireAuthorizedProfile(req, { allowedRoles: ["admin"] });
    const url = new URL(req.url);
    const roleFilter = url.searchParams.get("role") as UserRole | null;
    const statusFilter = url.searchParams.get("status");

    let users = dedupeByUid(
      await fetchAllServerProfiles(
        roleFilter === "admin" || roleFilter === "teacher" || roleFilter === "student"
          ? roleFilter
          : undefined,
        {
          includeBiometrics: false,
          includePhoto: false,
        }
      )
    );
    if (statusFilter) {
      users = users.filter((u) => (u.approvalStatus ?? "approved") === statusFilter);
    }

    const optimizedUsers = users.map((u) => ({
      ...u,
      faceDescriptor: null,
      photoUrl:
        u.role === "teacher"
          ? null
          : buildAvatarUrl(u.uid),
    }));

    return NextResponse.json(
      { users: optimizedUsers },
      { status: 200, headers: { "Cache-Control": "no-store, private" } }
    );
  } catch (err) {
    const status =
      err && typeof err === "object" && "status" in err && typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : 500;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load users." },
      { status }
    );
  }
}

export async function PATCH(req: Request) {
  try {
    const { profile: admin } = await requireAuthorizedProfile(req, {
      allowedRoles: ["admin"],
    });

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const uid = typeof body.uid === "string" ? body.uid.trim() : "";
    if (!uid) {
      return NextResponse.json({ error: "Target user UID is required." }, { status: 400 });
    }

    const existing = await fetchServerProfile(uid);
    if (!existing) {
      return NextResponse.json({ error: "User not found." }, { status: 404 });
    }

    const next = { ...existing };
    const defaultCountry = (
      typeof body.phoneCountry === "string" && body.phoneCountry.trim()
        ? body.phoneCountry.trim().toUpperCase()
        : "PK"
    ) as CountryCode;

    if (typeof body.name === "string" && body.name.trim()) {
      next.name = body.name.trim();
    }
    if (
      typeof body.approvalStatus === "string" &&
      ALLOWED_APPROVALS.has(body.approvalStatus as ApprovalStatus)
    ) {
      // Prevent admin from accidentally suspending themselves
      if (uid === admin.uid && body.approvalStatus !== "approved") {
        return NextResponse.json(
          { error: "You cannot suspend or reject your own administrator account." },
          { status: 400 }
        );
      }
      next.approvalStatus = body.approvalStatus as ApprovalStatus;
    }
    if (typeof body.mustChangePassword === "boolean") {
      next.mustChangePassword = body.mustChangePassword;
    }
    let studentCodeUpdated = false;
    if (typeof body.studentCode === "string") {
      const trimmedCode = body.studentCode.trim();
      if (!trimmedCode) {
        next.studentCode = null;
        studentCodeUpdated = existing.studentCode !== null;
      } else {
        if (!/^[a-zA-Z0-9_-]{2,40}$/.test(trimmedCode)) {
          return NextResponse.json(
            {
              error:
                "Student Roll ID must be 2–40 alphanumeric characters, hyphens, or underscores.",
            },
            { status: 400 }
          );
        }
        next.studentCode = trimmedCode.toUpperCase();
        studentCodeUpdated = next.studentCode !== existing.studentCode;
      }
    }
    if (typeof body.phone === "string" && body.phone.trim()) {
      const p = normalizePhoneToE164(body.phone, defaultCountry);
      if (!p.valid || !p.e164) {
        return NextResponse.json(
          { error: p.error || "Invalid phone number." },
          { status: 400 }
        );
      }
      next.phone = p.e164;
    }
    if (typeof body.phoneVerified === "boolean") {
      next.phoneVerified = body.phoneVerified;
    }
    if (typeof body.fatherName === "string") {
      next.fatherName = body.fatherName.trim() || null;
    }
    if (typeof body.fatherPhone === "string" && body.fatherPhone.trim()) {
      const fp = normalizePhoneToE164(body.fatherPhone, defaultCountry);
      if (!fp.valid || !fp.e164) {
        return NextResponse.json(
          { error: fp.error || "Invalid Father / Guardian phone number." },
          { status: 400 }
        );
      }
      next.fatherPhone = fp.e164;
    }
    if (typeof body.fatherPhoneVerified === "boolean") {
      next.fatherPhoneVerified = body.fatherPhoneVerified;
    }
    if (typeof body.dob === "string" && body.dob.trim()) {
      const dob = validateDateOfBirth(body.dob);
      if (!dob.valid || !dob.isoDate) {
        return NextResponse.json(
          { error: dob.error || "Invalid date of birth." },
          { status: 400 }
        );
      }
      next.dob = dob.isoDate;
    }

    if (Array.isArray(body.subjects)) {
      next.subjects = normalizeSubjectList(body.subjects.map(String));
    }
    if (Array.isArray(body.authorizedClassIds)) {
      next.authorizedClassIds = Array.from(
        new Set(body.authorizedClassIds.map((x) => String(x).trim()).filter(Boolean))
      );
    }

    // Direct admin student class transfer
    let transferredClassName: string | null = null;
    if (typeof body.classId === "string" && body.classId.trim() !== (existing.classId ?? "")) {
      const newClassId = body.classId.trim();
      const { classes } = await fetchServerClasses();
      const target = classes.find((c) => c.id === newClassId);
      if (!target && newClassId) {
        return NextResponse.json({ error: "Target class not found." }, { status: 404 });
      }
      if (target) {
        const nowIso = new Date().toISOString();
        const classUpdates: Array<Promise<unknown>> = [];
        if (existing.classId) {
          const oldCls = classes.find((c) => c.id === existing.classId);
          if (oldCls) {
            classUpdates.push(
              serverSupabaseRest(
                `school_classes?id=eq.${encodeURIComponent(oldCls.id)}`,
                {
                  method: "PATCH",
                  body: JSON.stringify({
                    student_ids: (oldCls.studentIds ?? []).filter((id) => id !== uid),
                    updated_at: nowIso,
                  }),
                }
              ).catch(() => {})
            );
          }
        }
        classUpdates.push(
          serverSupabaseRest(
            `school_classes?id=eq.${encodeURIComponent(target.id)}`,
            {
              method: "PATCH",
              body: JSON.stringify({
                student_ids: Array.from(new Set([...(target.studentIds ?? []), uid])),
                updated_at: nowIso,
              }),
            }
          ).catch(() => {})
        );
        await Promise.all(classUpdates);
        next.classId = target.id;
        next.className = target.name;
        transferredClassName = target.name;
      }
    }

    const updated = await upsertServerProfile(next, {
      updateBiometrics: false,
      updatePhoto: false,
    });

    // Sync teacher class assignments if teacher authorizedClassIds updated
    if (Array.isArray(body.authorizedClassIds) && updated.role === "teacher") {
      const { classes } = await fetchServerClasses();
      const authSet = new Set(updated.authorizedClassIds ?? []);
      const nowIso = new Date().toISOString();
      await Promise.all(
        classes
          .filter((cls) => (cls.teacherIds?.includes(uid) ?? false) !== authSet.has(cls.id))
          .map((cls) => {
            const shouldHave = authSet.has(cls.id);
            const nextTeachers = shouldHave
              ? Array.from(new Set([...(cls.teacherIds ?? []), uid]))
              : (cls.teacherIds ?? []).filter((t) => t !== uid);
            return serverSupabaseRest(
              `school_classes?id=eq.${encodeURIComponent(cls.id)}`,
              {
                method: "PATCH",
                body: JSON.stringify({ teacher_ids: nextTeachers, updated_at: nowIso }),
              }
            ).catch(() => {});
          })
      );
    }

    await recordAuditLogServer({
      actorUid: admin.uid,
      actorRole: admin.role,
      actorName: admin.name,
      action:
        body.approvalStatus && body.approvalStatus !== existing.approvalStatus
          ? `user_${String(body.approvalStatus)}`
          : transferredClassName
            ? "student_class_transferred"
            : "admin_updated_user",
      targetType: "user_profile",
      targetId: uid,
      summary: `Administrator updated account for ${updated.name} (${updated.role}).`,
      metadata: {
        previousStatus: existing.approvalStatus,
        newStatus: updated.approvalStatus,
        transferredClassName,
        studentCodeUpdated,
      },
    });

    return NextResponse.json(
      {
        user: {
          ...updated,
          faceDescriptor: null,
          photoUrl: buildAvatarUrl(updated.uid),
        },
      },
      { status: 200, headers: { "Cache-Control": "no-store, private" } }
    );
  } catch (err) {
    const status =
      err && typeof err === "object" && "status" in err && typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : 500;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to update user." },
      { status }
    );
  }
}
