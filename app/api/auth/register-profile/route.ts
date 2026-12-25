import { NextResponse } from "next/server";
import type { CountryCode } from "libphonenumber-js";
import { parseFaceDescriptorVector } from "@/lib/face-vector";
import { deleteFirebaseAuthUserAdmin } from "@/lib/firebase-admin-rest";
import {
  fetchServerClasses,
  fetchServerProfile,
  recordAuditLogServer,
  serverSupabaseRest,
  upsertServerProfile,
  verifyBearerRequest,
} from "@/lib/server-auth";
import { checkForDuplicateStudentAccount } from "@/lib/server-duplicate-guard";
import {
  normalizeEmail,
  validateAndCheckEmailTypo,
} from "@/lib/utils/email-validation";
import { sanitizeForPostgres } from "@/lib/utils/sanitize-db-text";
import {
  normalizePhoneToE164,
  normalizeSubjectList,
  validateDateOfBirth,
} from "@/lib/validation";
import type { UserProfile } from "@/types/exam";

export const dynamic = "force-dynamic";

function generateStudentCode(uid: string): string {
  const year = new Date().getUTCFullYear().toString().slice(-2);
  const suffix = uid.replace(/[^a-zA-Z0-9]/g, "").slice(-5).toUpperCase() || "00001";
  return `HES-${year}-${suffix}`;
}

export async function POST(req: Request) {
  let verifiedNewUid: string | null = null;
  let profilePersisted = false;
  try {
    const identity = await verifyBearerRequest(req);
    const existing = await fetchServerProfile(identity.uid);
    if (existing) {
      return NextResponse.json(
        {
          error: "A profile already exists for this account. Please sign in instead.",
          profile: existing,
        },
        { status: 409 }
      );
    }
    verifiedNewUid = identity.uid;

    const rawBody = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const body = sanitizeForPostgres(rawBody);
    const requestedRole = typeof body.role === "string" ? body.role.trim() : "";

    if (requestedRole === "admin") {
      return NextResponse.json(
        { error: "Administrator accounts cannot be created via public registration." },
        { status: 403 }
      );
    }

    if (requestedRole !== "teacher" && requestedRole !== "student") {
      return NextResponse.json(
        { error: "Role must be either teacher or student." },
        { status: 400 }
      );
    }

    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name || name.length < 2 || name.length > 100) {
      return NextResponse.json(
        { error: "Please enter a valid full name (at least 2 characters)." },
        { status: 400 }
      );
    }

    const phoneCountry = (
      typeof body.phoneCountry === "string" && body.phoneCountry.trim()
        ? body.phoneCountry.trim().toUpperCase()
        : "PK"
    ) as CountryCode;
    const rawPhone = typeof body.phone === "string" ? body.phone : "";
    const phoneCheck = normalizePhoneToE164(rawPhone, phoneCountry);
    if (!phoneCheck.valid || !phoneCheck.e164) {
      return NextResponse.json(
        { error: phoneCheck.error || "Enter a valid phone number." },
        { status: 400 }
      );
    }

    const nowIso = new Date().toISOString();

    if (requestedRole === "teacher") {
      const rawSubjects = Array.isArray(body.subjects)
        ? body.subjects.map(String)
        : typeof body.subjects === "string"
          ? body.subjects.split(",")
          : [];
      const subjects = normalizeSubjectList(rawSubjects);
      if (subjects.length === 0) {
        return NextResponse.json(
          { error: "Please add at least one teaching subject." },
          { status: 400 }
        );
      }

      const newProfile: Omit<UserProfile, "updatedAt"> = {
        uid: identity.uid,
        name,
        email: identity.email,
        role: "teacher",
        approvalStatus: "pending_approval",
        mustChangePassword: false,
        phone: phoneCheck.e164,
        phoneVerified: false,
        fatherName: null,
        fatherPhone: null,
        fatherPhoneVerified: false,
        dob: null,
        classId: null,
        className: null,
        studentCode: null,
        subjects,
        authorizedClassIds: [],
        photoUrl: typeof body.photoUrl === "string" ? body.photoUrl : null,
        faceDescriptor: null,
        instituteId: null,
        createdAt: nowIso,
        lastLoginAt: nowIso,
      };

      const saved = await upsertServerProfile(newProfile);

      // Persist teacher subject mappings when migration schema is available
      for (const subject of subjects) {
        await serverSupabaseRest("teacher_subject_assignments", {
          method: "POST",
          body: JSON.stringify({
            id: `tsa_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
            teacher_uid: identity.uid,
            subject,
            created_at: nowIso,
          }),
        }).catch(() => {});
      }

      await recordAuditLogServer({
        actorUid: identity.uid,
        actorRole: "teacher",
        actorName: name,
        action: "teacher_registered_pending",
        targetType: "user_profile",
        targetId: identity.uid,
        summary: `Teacher "${name}" registered and placed in admin approval queue.`,
        metadata: { email: identity.email, phone: phoneCheck.e164, subjects },
      });

      return NextResponse.json({ profile: saved }, { status: 201 });
    }

    // Student Registration
    const fatherName = typeof body.fatherName === "string" ? body.fatherName.trim() : "";
    if (!fatherName || fatherName.length < 2 || fatherName.length > 100) {
      return NextResponse.json(
        { error: "Father / Guardian full name is required." },
        { status: 400 }
      );
    }

    const fatherCountry = (
      typeof body.fatherPhoneCountry === "string" && body.fatherPhoneCountry.trim()
        ? body.fatherPhoneCountry.trim().toUpperCase()
        : phoneCountry
    ) as CountryCode;
    const rawFatherPhone =
      typeof body.fatherPhone === "string" ? body.fatherPhone : "";
    const fatherPhoneCheck = normalizePhoneToE164(rawFatherPhone, fatherCountry);
    if (!fatherPhoneCheck.valid || !fatherPhoneCheck.e164) {
      return NextResponse.json(
        { error: fatherPhoneCheck.error || "Enter a valid Father / Guardian phone number." },
        { status: 400 }
      );
    }

    const rawDob = typeof body.dob === "string" ? body.dob : "";
    const dobCheck = validateDateOfBirth(rawDob);
    if (!dobCheck.valid || !dobCheck.isoDate) {
      return NextResponse.json(
        { error: dobCheck.error || "Enter a valid date of birth." },
        { status: 400 }
      );
    }

    const requestedClassId =
      typeof body.classId === "string" ? body.classId.trim() : "";
    if (!requestedClassId) {
      return NextResponse.json(
        { error: "Please select your student class." },
        { status: 400 }
      );
    }

    const { classes } = await fetchServerClasses();
    const matchedClass = classes.find((c) => c.id === requestedClassId);
    if (classes.length > 0 && !matchedClass) {
      return NextResponse.json(
        { error: "Selected student class does not exist or is inactive." },
        { status: 400 }
      );
    }

    const className =
      matchedClass?.name ??
      (typeof body.className === "string" && body.className.trim()
        ? body.className.trim()
        : null);

    const normalizedEmail = normalizeEmail(identity.email);
    const emailCheck = validateAndCheckEmailTypo(normalizedEmail);
    if (!emailCheck.valid) {
      return NextResponse.json(
        {
          error: emailCheck.error || "Please enter a valid student email address.",
          suggestedEmail: emailCheck.suggestedEmail,
          suggestedDomain: emailCheck.suggestedDomain,
        },
        { status: 400 }
      );
    }

    const faceDescriptor = parseFaceDescriptorVector(body.faceDescriptor);
    const dupCheck = await checkForDuplicateStudentAccount({
      email: normalizedEmail,
      name,
      classId: matchedClass?.id ?? requestedClassId,
      className,
      faceDescriptor,
      excludeUid: identity.uid,
    });
    if (dupCheck.blocked) {
      await deleteFirebaseAuthUserAdmin({ uid: identity.uid }).catch(() => {});
      return NextResponse.json(
        {
          error: dupCheck.message,
          reason: dupCheck.reason,
          maskedEmail: dupCheck.maskedEmail,
          suggestedEmail: dupCheck.suggestedEmail,
          suggestedDomain: dupCheck.suggestedDomain,
        },
        { status: dupCheck.status }
      );
    }

    const photoUrl = typeof body.photoUrl === "string" ? body.photoUrl : null;
    const studentCode = generateStudentCode(identity.uid);

    const studentProfile: Omit<UserProfile, "updatedAt"> = sanitizeForPostgres({
      uid: identity.uid,
      name,
      email: normalizedEmail,
      role: "student",
      approvalStatus: "approved",
      mustChangePassword: false,
      phone: phoneCheck.e164,
      phoneVerified: false,
      fatherName,
      fatherPhone: fatherPhoneCheck.e164,
      fatherPhoneVerified: false,
      dob: dobCheck.isoDate,
      classId: matchedClass?.id ?? requestedClassId,
      className,
      studentCode,
      subjects: [],
      authorizedClassIds: [],
      photoUrl,
      faceDescriptor,
      instituteId: null,
      createdAt: nowIso,
      lastLoginAt: nowIso,
    });

    const saved = await upsertServerProfile(studentProfile);
    profilePersisted = true;

    // Sync membership into school_classes.student_ids if class record exists
    if (matchedClass) {
      const nextStudentIds = Array.from(
        new Set([...(matchedClass.studentIds ?? []), identity.uid])
      );
      await serverSupabaseRest(
        `school_classes?id=eq.${encodeURIComponent(matchedClass.id)}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            student_ids: nextStudentIds,
            updated_at: nowIso,
          }),
        }
      ).catch(() => {});
    }

    await recordAuditLogServer({
      actorUid: identity.uid,
      actorRole: "student",
      actorName: name,
      action: "student_registered",
      targetType: "user_profile",
      targetId: identity.uid,
      summary: `Student "${name}" enrolled in class "${className || requestedClassId}".`,
      metadata: {
        email: identity.email,
        classId: matchedClass?.id ?? requestedClassId,
        className,
        studentCode,
      },
    });

    return NextResponse.json({ profile: saved }, { status: 201 });
  } catch (err) {
    if (verifiedNewUid && !profilePersisted) {
      await deleteFirebaseAuthUserAdmin({ uid: verifiedNewUid }).catch(() => {});
    }
    const status =
      err && typeof err === "object" && "status" in err && typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : 500;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to complete registration." },
      { status }
    );
  }
}
