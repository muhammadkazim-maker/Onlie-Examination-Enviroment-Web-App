import { parseFaceDescriptorVector } from "@/lib/face-vector";
import { getSupabaseServerCredentials, serverSupabaseRest } from "@/lib/server-auth";
import {
  computeEuclideanDistance,
  normalizeClassKey,
  normalizePersonName,
} from "@/lib/utils/duplicate-students";
import {
  areTypoDomainPair,
  maskEmail,
  normalizeEmail,
  splitEmailParts,
  validateAndCheckEmailTypo,
} from "@/lib/utils/email-validation";

const DUPLICATE_CHECK_TIMEOUT_MS = 10_000;
const FACE_DUPLICATE_THRESHOLD = 0.42;

const PROFILE_CHECK_BASE_COLUMNS = "uid,email,display_name,role,class_id,class_name";

interface StudentDuplicateRow {
  uid?: string | null;
  email?: string | null;
  display_name?: string | null;
  role?: string | null;
  class_id?: string | null;
  class_name?: string | null;
  face_descriptor?: unknown;
}

export interface DuplicateStudentCheckInput {
  email?: string | null;
  name?: string | null;
  classId?: string | null;
  className?: string | null;
  faceDescriptor?: unknown;
  excludeUid?: string | null;
  /** Skip format/typo validation (e.g. when checking a verified Firebase Auth email). */
  skipEmailFormatCheck?: boolean;
}

export type DuplicateCheckResult =
  | {
      blocked: false;
      normalizedEmail: string;
    }
  | {
      blocked: true;
      status: number;
      reason:
        | "invalid_email"
        | "typo_domain"
        | "double_domain"
        | "exact_email"
        | "typo_domain_match"
        | "same_name_class"
        | "face_match";
      message: string;
      maskedEmail?: string;
      suggestedEmail?: string;
      suggestedDomain?: string;
    };

function isSameClass(
  inputClassId: string,
  inputClassName: string,
  rowClassId: string | null | undefined,
  rowClassName: string | null | undefined
): boolean {
  const keyA = normalizeClassKey(inputClassId, inputClassName);
  const keyB = normalizeClassKey(rowClassId, rowClassName);
  if (keyA && keyB && keyA === keyB) return true;

  const nameA = inputClassName.trim().toLowerCase().replace(/\s+/g, " ");
  const nameB = (rowClassName ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  return Boolean(nameA && nameB && nameA !== "unassigned" && nameA === nameB);
}

/**
 * Shared server-side guard checking email format/typos, exact email conflicts,
 * same-prefix typo-domain conflicts, same name + same class conflicts, and
 * optional 128-D face descriptor conflicts (< 0.42 Euclidean distance) within
 * the same class.
 *
 * Never exposes unmasked existing emails, phone numbers, roll IDs, or vectors.
 */
export async function checkForDuplicateStudentAccount(
  input: DuplicateStudentCheckInput
): Promise<DuplicateCheckResult> {
  const rawEmail = typeof input.email === "string" ? input.email : "";
  const normalizedEmail = normalizeEmail(rawEmail);

  if (rawEmail.trim() && !input.skipEmailFormatCheck) {
    const emailValidation = validateAndCheckEmailTypo(rawEmail);
    if (!emailValidation.valid) {
      const reason =
        emailValidation.reason === "double_domain"
          ? "double_domain"
          : emailValidation.reason === "typo_domain"
            ? "typo_domain"
            : "invalid_email";
      return {
        blocked: true,
        status: 400,
        reason,
        message: emailValidation.error || "Please enter a valid email address.",
        suggestedEmail: emailValidation.suggestedEmail,
        suggestedDomain: emailValidation.suggestedDomain,
      };
    }
  }

  if (!getSupabaseServerCredentials()) {
    return { blocked: false, normalizedEmail };
  }

  const candidateName = normalizePersonName(input.name);
  const candidateClassId = (input.classId ?? "").trim();
  const candidateClassName = (input.className ?? "").trim();
  const candidateVector = parseFaceDescriptorVector(input.faceDescriptor);
  const shouldCheckFace =
    Array.isArray(candidateVector) &&
    candidateVector.length === 128 &&
    Boolean(candidateClassId || candidateClassName);

  const selectCols = PROFILE_CHECK_BASE_COLUMNS;

  let rows: StudentDuplicateRow[] = [];
  try {
    const res = await serverSupabaseRest(
      `student_profiles?select=${selectCols}&order=created_at.asc.nullslast`,
      { signal: AbortSignal.timeout(DUPLICATE_CHECK_TIMEOUT_MS) }
    );
    if (!res.ok) {
      return { blocked: false, normalizedEmail };
    }
    const parsed = (await res.json().catch(() => [])) as StudentDuplicateRow[];
    rows = Array.isArray(parsed) ? parsed : [];
  } catch {
    return { blocked: false, normalizedEmail };
  }

  if (rows.length === 0) {
    return { blocked: false, normalizedEmail };
  }

  const excludeUid = (input.excludeUid ?? "").trim();
  const candidateParts = splitEmailParts(normalizedEmail);

  // PASS 1 — Lightweight metadata duplicate checks (ZERO face_descriptor bytes downloaded!)
  const sameClassStudentUids = new Set<string>();
  const emailByUid = new Map<string, string>();

  for (const row of rows) {
    const uid = typeof row.uid === "string" ? row.uid.trim() : "";
    if (!uid || (excludeUid && uid === excludeUid)) continue;

    const existingEmail = normalizeEmail(row.email ?? "");
    const existingParts = existingEmail ? splitEmailParts(existingEmail) : null;

    // 1. Exact normalized email match (across all roles)
    if (normalizedEmail && existingEmail && existingEmail === normalizedEmail) {
      const masked = maskEmail(existingEmail);
      return {
        blocked: true,
        status: 409,
        reason: "exact_email",
        maskedEmail: masked,
        message: `An account with email ${masked} is already registered. Please sign in instead or reset your password.`,
      };
    }

    // 2. Same email prefix + typo domain pair
    if (
      candidateParts &&
      existingParts &&
      candidateParts.local === existingParts.local &&
      areTypoDomainPair(candidateParts.domain, existingParts.domain)
    ) {
      const masked = maskEmail(existingEmail);
      return {
        blocked: true,
        status: 409,
        reason: "typo_domain_match",
        maskedEmail: masked,
        message: `A very similar account (${masked}) is already registered. Please sign in using your original email instead of creating a duplicate account.`,
      };
    }

    // Only compare name+class and biometrics against existing student accounts
    const rowRole = typeof row.role === "string" ? row.role.trim().toLowerCase() : "";
    if (rowRole && rowRole !== "student") continue;

    const sameClass = isSameClass(
      candidateClassId,
      candidateClassName,
      row.class_id,
      row.class_name
    );

    if (sameClass) {
      sameClassStudentUids.add(uid);
      if (existingEmail) {
        emailByUid.set(uid, existingEmail);
      }
    }

    // 3. Same normalized full name + same class
    if (sameClass && candidateName && candidateName.length >= 3) {
      const existingName = normalizePersonName(row.display_name);
      if (existingName && existingName === candidateName) {
        const masked = existingEmail ? maskEmail(existingEmail) : undefined;
        return {
          blocked: true,
          status: 409,
          reason: "same_name_class",
          maskedEmail: masked,
          message: masked
            ? `A student with the same name is already enrolled in this class (${masked}). Please sign in instead or contact the admin if this is an error.`
            : "A student with the same name is already enrolled in this class. Please sign in instead or contact the admin.",
        };
      }
    }
  }

  // PASS 2 — Biometric check ONLY if metadata passed, class has students, AND excluding
  // any legacy packed-photo JSON objects directly inside Postgres before transfer.
  if (shouldCheckFace && sameClassStudentUids.size > 0) {
    const safeClassId = candidateClassId.replace(/[^a-zA-Z0-9_.:@-]/g, "");
    if (safeClassId) {
      try {
        const classFaceRes = await serverSupabaseRest(
          `student_profiles?class_id=eq.${encodeURIComponent(safeClassId)}&face_descriptor=not.is.null&face_descriptor-%3EphotoUrl=is.null&select=uid,face_descriptor&limit=100`,
          { signal: AbortSignal.timeout(DUPLICATE_CHECK_TIMEOUT_MS) }
        );
        if (classFaceRes.ok) {
          const classFaceRows = (await classFaceRes
            .json()
            .catch(() => [])) as StudentDuplicateRow[];
          for (const fr of Array.isArray(classFaceRows) ? classFaceRows : []) {
            const fuid = typeof fr.uid === "string" ? fr.uid.trim() : "";
            if (!fuid || !sameClassStudentUids.has(fuid)) continue;
            // Skip any unexpected oversized/object legacy payloads defensively
            if (!Array.isArray(fr.face_descriptor)) continue;
            const existingVector = parseFaceDescriptorVector(fr.face_descriptor);
            const distance = computeEuclideanDistance(candidateVector, existingVector);
            if (distance !== null && distance < FACE_DUPLICATE_THRESHOLD) {
              const existingEmail = emailByUid.get(fuid) ?? "";
              const masked = existingEmail ? maskEmail(existingEmail) : undefined;
              return {
                blocked: true,
                status: 409,
                reason: "face_match",
                maskedEmail: masked,
                message: masked
                  ? `This face profile appears to already be registered in this class (${masked}). Please sign in to your existing account or contact the admin.`
                  : "This face profile appears to already be registered in this class. Please sign in to your existing account or contact the admin.",
              };
            }
          }
        }
      } catch {
        // Non-fatal: never block registration or fall back to transferring raw packed blobs
      }
    }
  }

  return { blocked: false, normalizedEmail };
}
