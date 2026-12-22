const PROTECTED_SELF_FIELDS = new Set([
  "uid",
  "role",
  "approvalStatus",
  "authorizedClassIds",
  "classId",
  "className",
  "studentCode",
  "phoneVerified",
  "fatherPhoneVerified",
  "emailVerified",
]);

export interface SelfPatchCheckResult {
  allowed: boolean;
  status?: number;
  error?: string;
}

/**
 * Pure validator enforcing server-side immutability for institutional,
 * role, class assignment, and verification fields on self-service profile updates.
 */
export function validateProfileSelfPatch(
  body: Record<string, unknown>
): SelfPatchCheckResult {
  for (const field of PROTECTED_SELF_FIELDS) {
    if (field in body) {
      if (field === "classId" || field === "className") {
        return {
          allowed: false,
          status: 403,
          error:
            "Class changes require administrator approval. Please submit a Class Change Request.",
        };
      }
      return {
        allowed: false,
        status: 403,
        error: `Protected field "${field}" cannot be modified from your profile.`,
      };
    }
  }

  if ("photoUrl" in body && body.photoUrl !== null && body.photoUrl !== "") {
    if (typeof body.photoUrl !== "string") {
      return {
        allowed: false,
        status: 400,
        error: "Profile photo must be a valid image string.",
      };
    }
    const trimmed = body.photoUrl.trim();
    if (trimmed.length > 180_000) {
      return {
        allowed: false,
        status: 400,
        error: "Profile photo is too large. Please choose a smaller image.",
      };
    }
    if (!/^data:image\/(jpeg|jpg|png|webp);base64,/i.test(trimmed)) {
      return {
        allowed: false,
        status: 400,
        error: "Profile photo must be a JPEG, PNG, or WebP image.",
      };
    }
  }

  return { allowed: true };
}
