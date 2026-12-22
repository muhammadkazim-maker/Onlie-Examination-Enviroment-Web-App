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
