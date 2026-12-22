import type { UserProfile } from "@/types/exam";

export interface ProxyAuthContext {
  method: string;
  pathSegments: string[];
  searchParams: URLSearchParams;
  profile: UserProfile;
  body?: unknown;
}

export interface ProxyAuthDecision {
  allowed: boolean;
  status?: number;
  error?: string;
  verifyAttemptOwnershipId?: string;
  verifyExamOwnershipId?: string;
}

const RESTRICTED_PROFILE_MUTATION_FIELDS = new Set([
  "role",
  "approval_status",
  "authorized_class_ids",
  "must_change_password",
  "class_id",
  "class_name",
  "student_code",
]);

const FORBIDDEN_PROXY_TABLES = new Set([
  "system_bootstrap_state",
  "audit_logs",
]);

const ALLOWED_REST_TABLES = new Set([
  "student_profiles",
  "exams",
  "attempts",
  "violations",
  "school_classes",
  "teacher_subject_assignments",
  "class_change_requests",
]);

export function parsePostgrestEqFilter(rawValue: string | null): string | null {
  if (!rawValue) return null;
  const trimmed = rawValue.trim();
  if (!trimmed.startsWith("eq.")) return null;
  const val = trimmed.slice(3).trim();
  return val || null;
}

function asArrayOfRecords(body: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(body)) {
    return body.filter(
      (item): item is Record<string, unknown> =>
        item !== null && typeof item === "object" && !Array.isArray(item)
    );
  }
  if (body !== null && typeof body === "object") {
    return [body as Record<string, unknown>];
  }
  return [];
}

function hasRestrictedProfileMutation(
  records: Array<Record<string, unknown>>,
  callerProfile: UserProfile
): string | null {
  for (const row of records) {
    for (const key of Object.keys(row)) {
      if (RESTRICTED_PROFILE_MUTATION_FIELDS.has(key)) {
        return `Self-modifying restricted field "${key}" is not allowed.`;
      }
    }
    if (
      "uid" in row &&
      typeof row.uid === "string" &&
      row.uid.trim() &&
      row.uid.trim() !== callerProfile.uid
    ) {
      return "You can only update your own profile record.";
    }
    const fd = row.face_descriptor;
    if (fd && typeof fd === "object" && !Array.isArray(fd)) {
      const env = fd as Record<string, unknown>;
      if (
        typeof env.role === "string" &&
        env.role !== callerProfile.role
      ) {
        return "Profile role mismatch inside biometric payload.";
      }
      if (
        typeof env.approvalStatus === "string" &&
        env.approvalStatus !== (callerProfile.approvalStatus ?? "approved")
      ) {
        return "Profile approval status cannot be self-modified.";
      }
    }
  }
  return null;
}

export function authorizeSupabaseProxyRequest(
  ctx: ProxyAuthContext
): ProxyAuthDecision {
  const method = ctx.method.toUpperCase();
  const { pathSegments, searchParams, profile, body } = ctx;

  if (
    profile.approvalStatus === "suspended" ||
    profile.approvalStatus === "rejected"
  ) {
    return {
      allowed: false,
      status: 403,
      error: "Account access has been suspended or rejected by an administrator.",
    };
  }

  if (
    profile.role === "teacher" &&
    profile.approvalStatus === "pending_approval"
  ) {
    return {
      allowed: false,
      status: 403,
      error: "Pending teacher accounts cannot access portal tables until approved.",
    };
  }

  if (method === "OPTIONS" || method === "HEAD") {
    return { allowed: true };
  }

  // Only allow PostgREST rest/v1/<table> access through the proxy
  if (pathSegments.length < 3 || pathSegments[0] !== "rest" || pathSegments[1] !== "v1") {
    return {
      allowed: false,
      status: 403,
      error: "Unsupported database proxy endpoint.",
    };
  }

  const table = pathSegments[2];
  if (FORBIDDEN_PROXY_TABLES.has(table) || !ALLOWED_REST_TABLES.has(table)) {
    return {
      allowed: false,
      status: 403,
      error: `Direct browser access to "${table}" is forbidden.`,
    };
  }

  const isAdmin = profile.role === "admin";
  const isApprovedTeacher =
    profile.role === "teacher" && (profile.approvalStatus ?? "approved") === "approved";
  const isStudent = profile.role === "student";

  const isRead = method === "GET";
  const isDelete = method === "DELETE";
  const isWrite = method === "POST" || method === "PATCH" || method === "PUT";
  const records = asArrayOfRecords(body);

  if (table === "student_profiles") {
    if (isAdmin) return { allowed: true };

    if (isRead) {
      if (isApprovedTeacher) return { allowed: true };
      const targetUid = parsePostgrestEqFilter(searchParams.get("uid"));
      if (targetUid === profile.uid) return { allowed: true };
      return {
        allowed: false,
        status: 403,
        error: "Students can only read their own profile.",
      };
    }

    if (isDelete) {
      return {
        allowed: false,
        status: 403,
        error: "Only administrators can delete user profiles.",
      };
    }

    if (isWrite) {
      const targetUid = parsePostgrestEqFilter(searchParams.get("uid"));
      if (method !== "POST" && targetUid !== profile.uid) {
        return {
          allowed: false,
          status: 403,
          error: "You may only update your own profile.",
        };
      }
      if (method === "POST" && targetUid && targetUid !== profile.uid) {
        return {
          allowed: false,
          status: 403,
          error: "You may only upsert your own profile.",
        };
      }
      const restrictionErr = hasRestrictedProfileMutation(records, profile);
      if (restrictionErr) {
        return { allowed: false, status: 403, error: restrictionErr };
      }
      return { allowed: true };
    }
  }

  if (table === "exams") {
    if (isRead) {
      return { allowed: true };
    }
    if (!isAdmin && !isApprovedTeacher) {
      return {
        allowed: false,
        status: 403,
        error: "Only verified administrators or approved teachers may modify exams.",
      };
    }
    if (isApprovedTeacher) {
      for (const row of records) {
        if (
          typeof row.created_by === "string" &&
          row.created_by.trim() &&
          row.created_by.trim() !== profile.uid
        ) {
          return {
            allowed: false,
            status: 403,
            error: "Teachers cannot create or reassign exams as another user.",
          };
        }
        if (
          typeof row.owner_teacher_id === "string" &&
          row.owner_teacher_id.trim() &&
          row.owner_teacher_id.trim() !== profile.uid
        ) {
          return {
            allowed: false,
            status: 403,
            error: "Teachers cannot reassign exam ownership to another teacher.",
          };
        }
      }
      const examIdFilter = parsePostgrestEqFilter(searchParams.get("id"));
      if ((isDelete || method === "PATCH" || method === "PUT") && !examIdFilter) {
        return {
          allowed: false,
          status: 403,
          error: "Teachers must target a specific owned exam id.",
        };
      }
      if ((isDelete || method === "PATCH" || method === "PUT") && examIdFilter) {
        return { allowed: true, verifyExamOwnershipId: examIdFilter };
      }
    }
    return { allowed: true };
  }

  if (table === "attempts") {
    if (isAdmin || isApprovedTeacher) {
      return { allowed: true };
    }
    if (isDelete) {
      return {
        allowed: false,
        status: 403,
        error: "Students cannot delete exam attempts.",
      };
    }
    if (isStudent) {
      const studentFilter = parsePostgrestEqFilter(searchParams.get("student_uid"));
      const attemptIdFilter = parsePostgrestEqFilter(searchParams.get("id"));

      if (isRead) {
        if (studentFilter === profile.uid) {
          return { allowed: true };
        }
        if (attemptIdFilter) {
          return { allowed: true, verifyAttemptOwnershipId: attemptIdFilter };
        }
        return {
          allowed: false,
          status: 403,
          error: "Students can only view their own exam attempts.",
        };
      }

      if (isWrite) {
        for (const row of records) {
          if (
            typeof row.student_uid === "string" &&
            row.student_uid.trim() &&
            row.student_uid.trim() !== profile.uid
          ) {
            return {
              allowed: false,
              status: 403,
              error: "Students cannot write attempts for another user.",
            };
          }
        }
        if (method === "POST") {
          const allOwn =
            records.length > 0 &&
            records.every((r) => r.student_uid === profile.uid);
          if (!allOwn) {
            return {
              allowed: false,
              status: 403,
              error: "Attempt creation requires matching student_uid.",
            };
          }
          return { allowed: true };
        }
        if (attemptIdFilter) {
          return { allowed: true, verifyAttemptOwnershipId: attemptIdFilter };
        }
        if (studentFilter === profile.uid) {
          return { allowed: true };
        }
        return {
          allowed: false,
          status: 403,
          error: "Attempt update requires matching ownership.",
        };
      }
    }
  }

  if (table === "violations") {
    if (isAdmin || isApprovedTeacher) {
      return { allowed: true };
    }
    if (isDelete) {
      return {
        allowed: false,
        status: 403,
        error: "Students cannot delete proctoring violation logs.",
      };
    }
    if (isStudent) {
      const studentFilter = parsePostgrestEqFilter(searchParams.get("student_uid"));
      if (isRead) {
        if (studentFilter === profile.uid) return { allowed: true };
        return {
          allowed: false,
          status: 403,
          error: "Students can only read their own violation records.",
        };
      }
      if (isWrite) {
        const allOwn =
          records.length > 0 &&
          records.every((r) => r.student_uid === profile.uid);
        if (!allOwn) {
          return {
            allowed: false,
            status: 403,
            error: "Students can only record violations for their own attempt.",
          };
        }
        return { allowed: true };
      }
    }
  }

  if (table === "school_classes") {
    if (isRead) return { allowed: true };
    if (isAdmin) return { allowed: true };
    return {
      allowed: false,
      status: 403,
      error: "Only administrators can create, update, or delete classes.",
    };
  }

  if (table === "class_change_requests") {
    if (isAdmin) return { allowed: true };
    const studentFilter = parsePostgrestEqFilter(searchParams.get("student_uid"));
    if (isRead && studentFilter === profile.uid) return { allowed: true };
    if (
      method === "POST" &&
      records.length > 0 &&
      records.every((r) => r.student_uid === profile.uid)
    ) {
      return { allowed: true };
    }
    return {
      allowed: false,
      status: 403,
      error: "Only administrators can review or manage class change requests.",
    };
  }

  if (table === "teacher_subject_assignments") {
    if (isAdmin) return { allowed: true };
    const teacherFilter = parsePostgrestEqFilter(searchParams.get("teacher_uid"));
    if (isRead && isApprovedTeacher && teacherFilter === profile.uid) {
      return { allowed: true };
    }
    return {
      allowed: false,
      status: 403,
      error: "Only administrators can modify teacher subject assignments.",
    };
  }

  return {
    allowed: false,
    status: 403,
    error: "Access denied for this operation.",
  };
}
