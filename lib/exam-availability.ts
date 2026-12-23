import {
  evaluateExamScheduleWindow,
  formatRemainingCountdown,
  getAuthorizedClassIdsForUser,
  isExamOwnedByTeacher,
  parseIsoTimestampMs,
  resolveExamOwnerTeacherId,
  resolveExamOwnerTeacherName,
  validateExamScheduleRange,
  type ExamScheduleEvaluation,
  type ExamScheduleWindowState,
} from "@/lib/exam-scheduling";

export {
  evaluateExamScheduleWindow,
  formatRemainingCountdown,
  getAuthorizedClassIdsForUser,
  isExamOwnedByTeacher,
  parseIsoTimestampMs,
  resolveExamOwnerTeacherId,
  resolveExamOwnerTeacherName,
  validateExamScheduleRange,
  type ExamScheduleEvaluation,
  type ExamScheduleWindowState,
};

export const INSTITUTION_TIMEZONE = "Asia/Karachi";
export const INSTITUTION_TIMEZONE_SHORT = "PKT";
export const INSTITUTION_TIMEZONE_LABEL = "Asia/Karachi (PKT)";

/**
 * Formats an ISO timestamp, epoch ms, or Date in the institution's canonical
 * Asia/Karachi (PKT) timezone regardless of browser/server system timezone.
 */
export function formatPktDateTime(value?: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  const ms =
    value instanceof Date
      ? value.getTime()
      : typeof value === "number"
        ? value
        : typeof value === "string"
          ? Date.parse(value)
          : NaN;
  if (!Number.isFinite(ms)) return "—";

  try {
    const formatted = new Intl.DateTimeFormat("en-PK", {
      timeZone: INSTITUTION_TIMEZONE,
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }).format(new Date(ms));
    return `${formatted} ${INSTITUTION_TIMEZONE_SHORT}`;
  } catch {
    return new Date(ms).toISOString();
  }
}

/**
 * Converts a stored UTC ISO string into a `YYYY-MM-DDTHH:mm` wall-clock string
 * in Asia/Karachi (PKT) for `<input type="datetime-local">` controls.
 */
export function toPktDatetimeInputValue(iso?: string | null): string {
  const ms = parseIsoTimestampMs(iso);
  if (ms === null) return "";
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: INSTITUTION_TIMEZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(new Date(ms));
    const map: Record<string, string> = {};
    for (const p of parts) {
      if (p.type !== "literal") map[p.type] = p.value;
    }
    const hour = map.hour === "24" ? "00" : map.hour;
    return `${map.year}-${map.month}-${map.day}T${hour}:${map.minute}`;
  } catch {
    return "";
  }
}

/**
 * Parses a `<input type="datetime-local">` wall-clock string interpreted strictly
 * in Asia/Karachi (PKT, UTC+05:00) into a normalized UTC ISO string.
 */
export function fromPktDatetimeInputValue(localStr: string): string | null {
  const trimmed = (localStr ?? "").trim();
  if (!trimmed) return null;

  // Accept explicit offset/Z if already ISO
  if (/(Z|[+-]\d{2}:\d{2})$/i.test(trimmed)) {
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }

  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(trimmed);
  if (!m) {
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }

  const [, y, mo, d, h, mi, s = "00"] = m;
  const isoWithPktOffset = `${y}-${mo}-${d}T${h}:${mi}:${s}+05:00`;
  const ms = Date.parse(isoWithPktOffset);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export function getExamAvailabilityBadge(
  exam: {
    status?: string | null;
    scheduledAt?: string | null;
    scheduledEndAt?: string | null;
  },
  nowMs: number = Date.now()
): {
  windowState: ExamScheduleWindowState;
  label: string;
  variant: "success" | "warning" | "secondary" | "default" | "destructive";
} {
  const win = evaluateExamScheduleWindow(exam, nowMs);
  switch (win.windowState) {
    case "available":
      return { windowState: win.windowState, label: "Available", variant: "success" };
    case "scheduled":
      return { windowState: win.windowState, label: "Scheduled", variant: "default" };
    case "expired":
      return { windowState: win.windowState, label: "Expired", variant: "secondary" };
    case "draft":
      return { windowState: win.windowState, label: "Draft", variant: "warning" };
    case "archived":
      return { windowState: win.windowState, label: "Archived", variant: "secondary" };
  }
}

/**
 * Verifies whether a student is eligible to access an exam based on explicit
 * class assignment or direct student UID assignment.
 */
export function isStudentAssignedToExam(
  exam: {
    targetClassIds?: string[] | null;
    assignedClassIds?: string[] | null;
    assignedStudentIds?: string[] | null;
  },
  student: {
    uid: string;
    classId?: string | null;
  }
): boolean {
  const uid = student.uid.trim();
  if (!uid) return false;
  const targetIds = Array.isArray(exam.targetClassIds)
    ? exam.targetClassIds.map((x) => String(x).trim()).filter(Boolean)
    : [];
  const classIds = Array.isArray(exam.assignedClassIds)
    ? exam.assignedClassIds.map((x) => String(x).trim()).filter(Boolean)
    : [];
  const studentIds = Array.isArray(exam.assignedStudentIds)
    ? exam.assignedStudentIds.map((x) => String(x).trim()).filter(Boolean)
    : [];

  const studentClassId = (student.classId ?? "").trim();

  if (targetIds.length > 0) {
    if (studentClassId && targetIds.includes(studentClassId)) {
      return true;
    }
    if (studentIds.includes(uid)) {
      return true;
    }
    return false;
  }

  // Fallback for legacy exams without targetClassIds: if assignedClassIds or assignedStudentIds have items, check them; otherwise return false (zero leakage for unassigned exams).
  if (classIds.length === 0 && studentIds.length === 0) {
    return false;
  }
  if (studentIds.includes(uid)) {
    return true;
  }
  if (studentClassId && classIds.includes(studentClassId)) {
    return true;
  }
  return false;
}
