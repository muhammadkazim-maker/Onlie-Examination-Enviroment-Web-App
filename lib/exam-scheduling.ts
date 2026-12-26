import type { ExamDoc, UserProfile } from "@/types/exam";
import type { PortalExam, SchoolClass } from "@/types/teacher-portal";

export type ExamScheduleWindowState =
  | "scheduled"
  | "available"
  | "expired"
  | "draft"
  | "archived";

export interface ExamScheduleEvaluation {
  windowState: ExamScheduleWindowState;
  isScheduledFuture: boolean;
  isExpired: boolean;
  isOpen: boolean;
  startsAtMs: number | null;
  endsAtMs: number | null;
  remainingWindowMs: number | null;
  label: string;
}

export function parseIsoTimestampMs(val?: string | null): number | null {
  if (!val || typeof val !== "string" || !val.trim()) return null;
  const ms = Date.parse(val);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Authoritative exam availability window evaluation used identically by UI views,
 * Exam Room expiry guards, and Server APIs.
 */
export function evaluateExamScheduleWindow(
  exam: {
    status?: string | null;
    scheduledAt?: string | null;
    scheduledEndAt?: string | null;
  },
  nowMs: number = Date.now()
): ExamScheduleEvaluation {
  const startsAtMs = parseIsoTimestampMs(exam.scheduledAt);
  const endsAtMs = parseIsoTimestampMs(exam.scheduledEndAt);

  if (exam.status === "draft") {
    return {
      windowState: "draft",
      isScheduledFuture: false,
      isExpired: false,
      isOpen: false,
      startsAtMs,
      endsAtMs,
      remainingWindowMs: null,
      label: "Draft",
    };
  }

  if (exam.status === "archived") {
    return {
      windowState: "archived",
      isScheduledFuture: false,
      isExpired: true,
      isOpen: false,
      startsAtMs,
      endsAtMs,
      remainingWindowMs: 0,
      label: "Archived",
    };
  }

  if (exam.status === "completed" || (endsAtMs !== null && nowMs >= endsAtMs)) {
    return {
      windowState: "expired",
      isScheduledFuture: false,
      isExpired: true,
      isOpen: false,
      startsAtMs,
      endsAtMs,
      remainingWindowMs: 0,
      label: "Expired",
    };
  }

  if ((startsAtMs !== null && nowMs < startsAtMs) || exam.status === "scheduled") {
    if (startsAtMs !== null && nowMs < startsAtMs) {
      return {
        windowState: "scheduled",
        isScheduledFuture: true,
        isExpired: false,
        isOpen: false,
        startsAtMs,
        endsAtMs,
        remainingWindowMs: endsAtMs !== null ? Math.max(0, endsAtMs - nowMs) : null,
        label: "Scheduled",
      };
    }
    if (startsAtMs === null && exam.status === "scheduled") {
      return {
        windowState: "scheduled",
        isScheduledFuture: true,
        isExpired: false,
        isOpen: false,
        startsAtMs,
        endsAtMs,
        remainingWindowMs: null,
        label: "Scheduled",
      };
    }
  }

  return {
    windowState: "available",
    isScheduledFuture: false,
    isExpired: false,
    isOpen: true,
    startsAtMs,
    endsAtMs,
    remainingWindowMs: endsAtMs !== null ? Math.max(0, endsAtMs - nowMs) : null,
    label: "Available",
  };
}

export function validateExamScheduleRange(params: {
  scheduledAt?: string | null;
  scheduledEndAt?: string | null;
}): { valid: boolean; error?: string; scheduledAtIso: string | null; scheduledEndAtIso: string | null } {
  const startMs = parseIsoTimestampMs(params.scheduledAt);
  const endMs = parseIsoTimestampMs(params.scheduledEndAt);

  if (params.scheduledAt && params.scheduledAt.trim() && startMs === null) {
    return {
      valid: false,
      error: "Scheduled start date and time is invalid.",
      scheduledAtIso: null,
      scheduledEndAtIso: null,
    };
  }

  if (params.scheduledEndAt && params.scheduledEndAt.trim() && endMs === null) {
    return {
      valid: false,
      error: "Expiry date and time is invalid.",
      scheduledAtIso: null,
      scheduledEndAtIso: null,
    };
  }

  if (startMs !== null && endMs !== null && endMs <= startMs) {
    return {
      valid: false,
      error: "Expiry date and time must be strictly after the scheduled start date and time.",
      scheduledAtIso: new Date(startMs).toISOString(),
      scheduledEndAtIso: new Date(endMs).toISOString(),
    };
  }

  return {
    valid: true,
    scheduledAtIso: startMs !== null ? new Date(startMs).toISOString() : null,
    scheduledEndAtIso: endMs !== null ? new Date(endMs).toISOString() : null,
  };
}

/**
 * Resolves the canonical teacher owner ID for an exam.
 * Delegated admin-published exams preserve `ownerTeacherId` while keeping `createdByAdminId` /
 * `publishedByAdminId` for audit tracking; legacy exams fall back to `createdBy`.
 */
export function resolveExamOwnerTeacherId(
  exam: Pick<ExamDoc | PortalExam, "ownerTeacherId" | "createdBy">
): string {
  const explicitOwner = exam.ownerTeacherId?.trim();
  if (explicitOwner) return explicitOwner;
  return (exam.createdBy ?? "").trim();
}

export function resolveExamOwnerTeacherName(
  exam: Pick<ExamDoc | PortalExam, "ownerTeacherName" | "createdByName">
): string | null {
  const explicitName = exam.ownerTeacherName?.trim();
  if (explicitName) return explicitName;
  const legacyName = exam.createdByName?.trim();
  return legacyName || null;
}

/**
 * Strict ownership rule for Teacher Published Exams:
 * - Returns true ONLY if the exam's ownerTeacherId (or legacy createdBy) equals `teacherUid`.
 * - NEVER exposes another teacher's exam or matches broadly by subject string.
 */
export function isExamOwnedByTeacher(
  exam: Pick<ExamDoc | PortalExam, "ownerTeacherId" | "createdBy">,
  teacherUid: string | null | undefined
): boolean {
  const uid = (teacherUid ?? "").trim();
  if (!uid) return false;
  return resolveExamOwnerTeacherId(exam) === uid;
}

/**
 * Determines which classes a user is authorized to inspect in Grand Reports:
 * - Admins have full institutional visibility across all classes.
 * - Teachers have Grand Report access ONLY for classes they created or are explicitly assigned to.
 */
export function getAuthorizedClassIdsForUser(
  user: Pick<UserProfile, "uid" | "role" | "authorizedClassIds"> | null | undefined,
  classes: SchoolClass[]
): Set<string> {
  if (!user) return new Set();
  if (user.role === "admin") {
    return new Set(classes.map((c) => c.id));
  }
  if (user.role !== "teacher") return new Set();

  const allowed = new Set<string>(user.authorizedClassIds ?? []);
  for (const cls of classes) {
    if (cls.teacherId === user.uid || cls.teacherIds?.includes(user.uid)) {
      allowed.add(cls.id);
    }
  }
  return allowed;
}

export function formatRemainingCountdown(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "";
  if (ms <= 0) return "Expired";
  const totalSec = Math.floor(ms / 1000);
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (days > 0) return `${days}d ${hours}h left`;
  if (hours > 0) return `${hours}h ${mins}m left`;
  if (mins > 0) return `${mins}m ${secs}s left`;
  return `${secs}s left`;
}

/**
 * Institutional RBAC check for editing an exam:
 * - Admin (`role === "admin"`) can view, edit, publish, unpublish, and delete ANY exam
 *   (teacher-created or admin-created, existing or future).
 * - Teacher (`role === "teacher"`) can edit ONLY their own exams.
 * - Student (`role === "student"`) is strictly read-only.
 */
export function canUserEditExam(
  user: Pick<UserProfile, "uid" | "role"> | null | undefined,
  exam: Pick<ExamDoc | PortalExam, "ownerTeacherId" | "createdBy">
): boolean {
  if (!user || !user.uid) return false;
  if (user.role === "admin") return true;
  if (user.role === "teacher") {
    return isExamOwnedByTeacher(exam, user.uid);
  }
  return false;
}

/**
 * Institutional RBAC check for viewing student violations & evidence snapshots:
 * - Admin (`role === "admin"`) has unrestricted oversight across ALL exams and violations.
 * - Teacher (`role === "teacher"`) can view ONLY violations belonging to their own exams
 *   or students in their authorized classes.
 * - Student (`role === "student"`) is never allowed to view proctoring violation snapshots.
 */
export function canUserViewViolationsAndSnapshots(
  user: Pick<UserProfile, "uid" | "role" | "authorizedClassIds"> | null | undefined,
  context?: {
    exam?: Pick<ExamDoc | PortalExam, "ownerTeacherId" | "createdBy"> | null;
    studentClassId?: string | null;
    classes?: SchoolClass[];
  }
): boolean {
  if (!user || !user.uid) return false;
  if (user.role === "admin") return true;
  if (user.role !== "teacher") return false;
  if (context?.exam && isExamOwnedByTeacher(context.exam, user.uid)) {
    return true;
  }
  if (context?.studentClassId && context?.classes) {
    const allowedClasses = getAuthorizedClassIdsForUser(user, context.classes);
    return allowedClasses.has(context.studentClassId);
  }
  return false;
}

export interface AdminTeacherAttributionInput {
  isExistingExam: boolean;
  existingCreatedBy?: string | null;
  existingOwnerTeacherId?: string | null;
  existingOwnerTeacherName?: string | null;
  existingPublishedOnBehalf?: boolean;
  existingCreatedByAdminId?: string | null;
  requestedOwnerTeacherId?: string | null;
  requestedOwnerTeacherName?: string | null;
  adminUid: string;
}

export interface AdminTeacherAttributionResult {
  createdBy: string;
  ownerTeacherId: string;
  ownerTeacherName: string;
  publishedOnBehalfOfTeacher: boolean;
  createdByAdminId: string | null;
  reassigned: boolean;
}

/**
 * Resolves teacher attribution when an Admin saves or edits an exam:
 * - Existing exams preserve their original teacher (`created_by` / `ownerTeacherId`) by default
 *   so teachers never lose visibility of their own exams.
 * - If Admin explicitly selects a different approved teacher, attribution cleanly reassigns.
 * - New exams published by Admin use the selected approved teacher with delegation flags set.
 */
export function resolveAdminEditTeacherAttribution(
  input: AdminTeacherAttributionInput
): AdminTeacherAttributionResult {
  const originalId = (
    input.existingOwnerTeacherId?.trim() ||
    input.existingCreatedBy?.trim() ||
    ""
  );
  const originalName = input.existingOwnerTeacherName?.trim() || "Faculty Member";
  const requestedId = input.requestedOwnerTeacherId?.trim() || "";
  const requestedName = input.requestedOwnerTeacherName?.trim() || "";

  if (input.isExistingExam) {
    const reassigned = Boolean(requestedId && originalId && requestedId !== originalId);
    if (reassigned) {
      return {
        createdBy: requestedId,
        ownerTeacherId: requestedId,
        ownerTeacherName: requestedName || originalName,
        publishedOnBehalfOfTeacher: Boolean(input.existingPublishedOnBehalf),
        createdByAdminId: input.existingCreatedByAdminId ?? null,
        reassigned: true,
      };
    }

    const preservedId = originalId || requestedId || input.adminUid;
    const preservedName =
      (originalId ? originalName : requestedName || originalName) || "Faculty Member";

    return {
      createdBy: preservedId,
      ownerTeacherId: preservedId,
      ownerTeacherName: preservedName,
      publishedOnBehalfOfTeacher: Boolean(input.existingPublishedOnBehalf),
      createdByAdminId: input.existingCreatedByAdminId ?? null,
      reassigned: false,
    };
  }

  const targetId = requestedId || input.adminUid;
  return {
    createdBy: targetId,
    ownerTeacherId: targetId,
    ownerTeacherName: requestedName || "Faculty Member",
    publishedOnBehalfOfTeacher: true,
    createdByAdminId: input.adminUid,
    reassigned: false,
  };
}
