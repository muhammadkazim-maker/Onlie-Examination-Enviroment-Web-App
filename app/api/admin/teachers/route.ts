import { NextResponse } from "next/server";
import type { CountryCode } from "libphonenumber-js";
import {
  cleanEnv,
  createFirebaseAuthUserServer,
  fetchServerClasses,
  recordAuditLogServer,
  requireAuthorizedProfile,
  serverSupabaseRest,
  upsertServerProfile,
} from "@/lib/server-auth";
import {
  isValidEmailFormat,
  normalizePhoneToE164,
  normalizeSubjectList,
} from "@/lib/validation";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const { profile: admin } = await requireAuthorizedProfile(req, {
      allowedRoles: ["admin"],
    });

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const rawPhone = typeof body.phone === "string" ? body.phone : "";
    const phoneCountry = (
      typeof body.phoneCountry === "string" && body.phoneCountry.trim()
        ? body.phoneCountry.trim().toUpperCase()
        : "PK"
    ) as CountryCode;

    const rawSubjects = Array.isArray(body.subjects)
      ? body.subjects.map(String)
      : typeof body.subjects === "string"
        ? body.subjects.split(",")
        : [];
    const subjects = normalizeSubjectList(rawSubjects);
    const authorizedClassIds = Array.isArray(body.authorizedClassIds)
      ? Array.from(new Set(body.authorizedClassIds.map((x) => String(x).trim()).filter(Boolean)))
      : [];

    if (!name || name.length < 2) {
      return NextResponse.json(
        { error: "Teacher full name must be at least 2 characters." },
        { status: 400 }
      );
    }
    if (!isValidEmailFormat(email)) {
      return NextResponse.json(
        { error: "Please enter a valid teacher email address." },
        { status: 400 }
      );
    }

    const phoneRes = normalizePhoneToE164(rawPhone, phoneCountry);
    if (!phoneRes.valid || !phoneRes.e164) {
      return NextResponse.json(
        { error: phoneRes.error || "Please enter a valid international phone number." },
        { status: 400 }
      );
    }
    if (subjects.length === 0) {
      return NextResponse.json(
        { error: "Please assign at least one subject to the teacher." },
        { status: 400 }
      );
    }

    const suppliedPassword =
      typeof body.temporaryPassword === "string" ? body.temporaryPassword : "";
    const defaultInitPassword = cleanEnv(process.env.TEACHER_TEMP_INIT_PASSWORD);
    const effectivePassword = suppliedPassword || defaultInitPassword;

    if (!effectivePassword || effectivePassword.length < 6) {
      return NextResponse.json(
        {
          error:
            "Provide an initial temporary password (at least 6 characters) for the new teacher account.",
        },
        { status: 400 }
      );
    }

    const fbUser = await createFirebaseAuthUserServer({
      email,
      password: effectivePassword,
      displayName: name,
    });

    const nowIso = new Date().toISOString();
    const saved = await upsertServerProfile({
      uid: fbUser.uid,
      name,
      email: fbUser.email,
      role: "teacher",
      approvalStatus: "approved",
      mustChangePassword: true,
      phone: phoneRes.e164,
      phoneVerified: false,
      fatherName: null,
      fatherPhone: null,
      fatherPhoneVerified: false,
      dob: null,
      classId: null,
      className: null,
      studentCode: null,
      subjects,
      authorizedClassIds,
      photoUrl: null,
      faceDescriptor: null,
      instituteId: null,
      createdAt: nowIso,
      lastLoginAt: null,
    });

    if (authorizedClassIds.length > 0) {
      const { classes } = await fetchServerClasses();
      await Promise.all(
        classes
          .filter((cls) => authorizedClassIds.includes(cls.id))
          .map((cls) =>
            serverSupabaseRest(
              `school_classes?id=eq.${encodeURIComponent(cls.id)}`,
              {
                method: "PATCH",
                body: JSON.stringify({
                  teacher_ids: Array.from(new Set([...(cls.teacherIds ?? []), fbUser.uid])),
                  updated_at: nowIso,
                }),
              }
            ).catch(() => {})
          )
      );
    }

    await recordAuditLogServer({
      actorUid: admin.uid,
      actorRole: admin.role,
      actorName: admin.name,
      action: "admin_created_teacher",
      targetType: "user_profile",
      targetId: fbUser.uid,
      summary: `Administrator provisioned approved teacher account for "${name}" with forced password change.`,
      metadata: {
        email: fbUser.email,
        subjects,
        authorizedClassIds,
        mustChangePassword: true,
      },
    });

    return NextResponse.json(
      { user: saved, mustChangePassword: true },
      { status: 201 }
    );
  } catch (err) {
    const status =
      err && typeof err === "object" && "status" in err && typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : 500;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to create teacher." },
      { status }
    );
  }
}
