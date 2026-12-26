import { NextResponse } from "next/server";
import type { CountryCode } from "libphonenumber-js";
import { parseFaceDescriptorVector } from "@/lib/face-vector";
import { validateProfileSelfPatch } from "@/lib/profile-guard";
import {
  fetchServerProfile,
  recordAuditLogServer,
  requireAuthorizedProfile,
  upsertServerProfile,
  verifyBearerRequest,
} from "@/lib/server-auth";
import { buildAvatarUrl } from "@/lib/utils/avatar-url";
import { purgeAvatarEdgeCache } from "@/lib/utils/edge-cache";
import {
  isValidEmailFormat,
  normalizePhoneToE164,
  validateDateOfBirth,
} from "@/lib/validation";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const identity = await verifyBearerRequest(req);
    const profile = await fetchServerProfile(identity.uid, {
      includeBiometrics: false,
      includePhoto: false,
    });
    if (!profile) {
      return NextResponse.json(
        { error: "Profile not found." },
        { status: 404 }
      );
    }

    return NextResponse.json(
      {
        profile: {
          ...profile,
          faceDescriptor: null,
          photoUrl: buildAvatarUrl(profile.uid),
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
      { error: err instanceof Error ? err.message : "Unable to load profile." },
      { status }
    );
  }
}

export async function PATCH(req: Request) {
  try {
    const { profile } = await requireAuthorizedProfile(req, {
      allowPendingTeacher: true,
    });

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;

    const guard = validateProfileSelfPatch(body);
    if (!guard.allowed) {
      return NextResponse.json(
        { error: guard.error || "Forbidden profile modification." },
        { status: guard.status ?? 403 }
      );
    }

    const next = { ...profile };
    const defaultCountry = (
      typeof body.phoneCountry === "string" && body.phoneCountry.trim()
        ? body.phoneCountry.trim().toUpperCase()
        : "PK"
    ) as CountryCode;

    if (typeof body.name === "string") {
      const trimmed = body.name.trim();
      if (trimmed.length < 2 || trimmed.length > 100) {
        return NextResponse.json(
          { error: "Full name must be between 2 and 100 characters." },
          { status: 400 }
        );
      }
      next.name = trimmed;
    }

    if (typeof body.email === "string") {
      const normalized = body.email.trim().toLowerCase();
      if (!isValidEmailFormat(normalized)) {
        return NextResponse.json(
          { error: "Enter a valid email address." },
          { status: 400 }
        );
      }
      if (normalized !== (profile.email || "").trim().toLowerCase()) {
        next.email = normalized;
        next.emailVerified = false;
      }
    }

    if (typeof body.phone === "string" && body.phone.trim()) {
      const res = normalizePhoneToE164(body.phone, defaultCountry);
      if (!res.valid || !res.e164) {
        return NextResponse.json(
          { error: res.error || "Enter a valid phone number." },
          { status: 400 }
        );
      }
      if (res.e164 !== profile.phone) {
        next.phone = res.e164;
        next.phoneVerified = false;
      }
    }

    if (typeof body.fatherName === "string") {
      const fn = body.fatherName.trim();
      if (fn && (fn.length < 2 || fn.length > 100)) {
        return NextResponse.json(
          { error: "Father / Guardian name must be at least 2 characters." },
          { status: 400 }
        );
      }
      next.fatherName = fn || null;
    }

    if (typeof body.fatherPhone === "string" && body.fatherPhone.trim()) {
      const fatherCountry = (
        typeof body.fatherPhoneCountry === "string" && body.fatherPhoneCountry.trim()
          ? body.fatherPhoneCountry.trim().toUpperCase()
          : defaultCountry
      ) as CountryCode;
      const res = normalizePhoneToE164(body.fatherPhone, fatherCountry);
      if (!res.valid || !res.e164) {
        return NextResponse.json(
          { error: res.error || "Enter a valid Father / Guardian phone number." },
          { status: 400 }
        );
      }
      if (res.e164 !== profile.fatherPhone) {
        next.fatherPhone = res.e164;
        next.fatherPhoneVerified = false;
      }
    }

    if (typeof body.dob === "string" && body.dob.trim()) {
      const dobRes = validateDateOfBirth(body.dob);
      if (!dobRes.valid || !dobRes.isoDate) {
        return NextResponse.json(
          { error: dobRes.error || "Enter a valid date of birth." },
          { status: 400 }
        );
      }
      next.dob = dobRes.isoDate;
    }

    if ("photoUrl" in body) {
      next.photoUrl =
        typeof body.photoUrl === "string" && body.photoUrl.trim()
          ? body.photoUrl.trim()
          : null;
    }
    if (body.faceDescriptor !== undefined) {
      const vec = parseFaceDescriptorVector(body.faceDescriptor);
      if (vec) {
        next.faceDescriptor = vec;
      }
    }

    if (body.clearMustChangePassword === true) {
      next.mustChangePassword = false;
    }

    const hasPhotoUpdate = "photoUrl" in body;
    const saved = await upsertServerProfile(next, {
      updateBiometrics: body.faceDescriptor !== undefined,
      updatePhoto: hasPhotoUpdate,
    });

    if (hasPhotoUpdate) {
      try {
        await purgeAvatarEdgeCache(profile.uid, new URL(req.url).origin);
      } catch {
        // Non-blocking edge cache purge
      }
    }

    await recordAuditLogServer({
      actorUid: profile.uid,
      actorRole: profile.role,
      actorName: saved.name,
      action: body.clearMustChangePassword ? "password_rotation_completed" : "profile_updated",
      targetType: "user_profile",
      targetId: profile.uid,
      summary: `${saved.name} updated their profile settings.`,
    });

    return NextResponse.json(
      {
        profile: {
          ...saved,
          faceDescriptor: null,
          photoUrl: buildAvatarUrl(saved.uid),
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
      { error: err instanceof Error ? err.message : "Failed to update profile." },
      { status }
    );
  }
}
