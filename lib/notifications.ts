export type NotificationRole = "admin" | "teacher" | "student";

export type NotificationEventType =
  | "exam_started"
  | "violation_detected"
  | "exam_completed"
  | "exam_published";

export interface NotificationPreferences {
  exam_started: boolean;
  violation_detected: boolean;
  exam_completed: boolean;
  exam_published: boolean;
}

export interface AppNotification {
  id: string;
  recipientUid: string;
  targetRole: NotificationRole;
  targetClassId: string | null;
  eventType: NotificationEventType;
  title: string;
  body: string;
  examId: string | null;
  attemptId: string | null;
  violationId: string | null;
  studentName: string | null;
  metadata: Record<string, unknown>;
  isRead: boolean;
  createdAt: string;
}

export interface RoleNotificationOption {
  key: NotificationEventType;
  label: string;
  description: string;
}

export const HES_NOTIFICATION_BRAND = "HES Examination System";

/**
 * Strict Supabase Egress-Protected Polling Cadence:
 * - Active Admin / Teacher Portal: >= 45s while tab visible
 * - Idle Student Portal (outside live exam): >= 90s while tab visible
 * - Visibility-change refreshes are throttled >= 30s (Admin/Teacher) and >= 60s (Student)
 * - Live exam routes pause ALL notification polling completely
 */
export const NOTIFICATION_POLLING_INTERVALS_MS = {
  admin: 45_000,
  teacher: 45_000,
  student: 90_000,
  visibilityThrottleAdminTeacher: 30_000,
  visibilityThrottleStudent: 60_000,
} as const;

export const ROLE_NOTIFICATION_OPTIONS: Record<
  NotificationRole,
  readonly RoleNotificationOption[]
> = {
  teacher: [
    {
      key: "exam_started",
      label: "Notify when a student starts my exam",
      description:
        "Receive an alert with the student's name and exam title as soon as they enter one of your exams.",
    },
    {
      key: "violation_detected",
      label: "Notify when a student triggers a proctoring violation in my exam",
      description:
        "Get alerted with the violation type and strike count (e.g., Strike 2/3) for your exams.",
    },
    {
      key: "exam_completed",
      label: "Notify when a student finishes/submits my exam (with score)",
      description:
        "See immediate completion alerts including the auto-graded score or awaiting-grading status.",
    },
  ],
  admin: [
    {
      key: "exam_started",
      label: "Notify when a student starts any exam",
      description:
        "Track when any student begins an active examination across the institution.",
    },
    {
      key: "violation_detected",
      label: "Notify when a student triggers a proctoring violation",
      description:
        "Receive immediate alerts for proctoring violations across all exams with strike counts.",
    },
    {
      key: "exam_completed",
      label: "Notify when a student completes/submits an exam (with score)",
      description:
        "Stay informed when students submit exams across all classes along with their results.",
    },
    {
      key: "exam_published",
      label: "Notify when a teacher publishes a new exam",
      description:
        "Get notified whenever a teacher publishes an exam for any class.",
    },
  ],
  student: [
    {
      key: "exam_published",
      label: "Notify when a new exam is published for my class",
      description:
        "See instant alerts in HES Examination System when a new exam is published for your class.",
    },
  ],
};

export function getDefaultNotificationPreferences(
  role: NotificationRole
): NotificationPreferences {
  if (role === "student") {
    return {
      exam_started: false,
      violation_detected: false,
      exam_completed: false,
      exam_published: true,
    };
  }
  if (role === "teacher") {
    return {
      exam_started: true,
      violation_detected: true,
      exam_completed: true,
      exam_published: false,
    };
  }
  return {
    exam_started: true,
    violation_detected: true,
    exam_completed: true,
    exam_published: true,
  };
}

export function normalizeNotificationPreferences(
  raw: unknown,
  role: NotificationRole
): NotificationPreferences {
  const defaults = getDefaultNotificationPreferences(role);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return defaults;
  }
  const rec = raw as Record<string, unknown>;
  return {
    exam_started:
      typeof rec.exam_started === "boolean"
        ? rec.exam_started
        : defaults.exam_started,
    violation_detected:
      typeof rec.violation_detected === "boolean"
        ? rec.violation_detected
        : defaults.violation_detected,
    exam_completed:
      typeof rec.exam_completed === "boolean"
        ? rec.exam_completed
        : defaults.exam_completed,
    exam_published:
      typeof rec.exam_published === "boolean"
        ? rec.exam_published
        : defaults.exam_published,
  };
}

export function isEventAllowedForRole(
  eventType: NotificationEventType,
  role: NotificationRole
): boolean {
  return ROLE_NOTIFICATION_OPTIONS[role].some((opt) => opt.key === eventType);
}

export function isEventEnabledForUser(
  eventType: NotificationEventType,
  role: NotificationRole,
  prefs: NotificationPreferences
): boolean {
  if (!isEventAllowedForRole(eventType, role)) return false;
  return Boolean(prefs[eventType]);
}

export function shouldDeliverNotificationToUser(
  notification: Pick<
    AppNotification,
    "recipientUid" | "targetRole" | "targetClassId" | "eventType"
  >,
  user: {
    uid: string;
    role: NotificationRole;
    classId?: string | null;
  },
  prefs: NotificationPreferences
): boolean {
  if (!isEventEnabledForUser(notification.eventType, user.role, prefs)) {
    return false;
  }
  if (notification.recipientUid === user.uid) {
    return true;
  }
  if (
    user.role === "student" &&
    notification.targetRole === "student" &&
    Boolean(user.classId) &&
    (notification.targetClassId === user.classId ||
      notification.recipientUid === `class:${user.classId}`)
  ) {
    return true;
  }
  return false;
}

export function resolveNotificationHref(
  notification: Pick<
    AppNotification,
    "eventType" | "examId" | "attemptId" | "violationId"
  >,
  role: NotificationRole
): string {
  if (role === "admin") {
    if (notification.eventType === "violation_detected") {
      return "/admin/violations";
    }
    if (notification.examId) {
      return `/admin/exams/${encodeURIComponent(notification.examId)}`;
    }
    return "/admin/exams";
  }

  if (role === "teacher") {
    if (notification.examId) {
      return `/teacher/exams/${encodeURIComponent(notification.examId)}`;
    }
    return "/teacher/records";
  }

  return "/student/exams";
}

export function formatViolationTypeLabel(rawType: string): string {
  const map: Record<string, string> = {
    face_not_detected: "Face Out of Frame",
    no_face: "Face Out of Frame",
    head_turn: "Head Turn",
    gaze_away: "Head Turn",
    multiple_faces: "Multiple People Detected",
    face_mismatch: "Unauthorized Access",
    unauthorized_person: "Unauthorized Access",
    tab_switch: "Tab Switch",
    lost_focus: "Window Focus Lost",
    fullscreen_exit: "Fullscreen Exit",
    exam_exit_attempt: "Exam Exit Attempt",
    mobile_phone_detected: "Electronic Device Detected",
    electronic_device_detected: "Electronic Device Detected",
    audio_anomaly: "Voice Violation",
    question_speech: "Voice Violation",
    screenshot_attempt: "Screen Capture Attempt",
    tampering_detected: "Security Tampering",
  };
  const key = String(rawType || "").trim().toLowerCase();
  if (map[key]) return map[key];
  return key
    ? key
        .split("_")
        .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : ""))
        .join(" ")
    : "Proctoring Violation";
}

export function formatNotificationRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "Just now";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 45) return "Just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 7) return `${diffDays}d ago`;
  try {
    return new Date(ts).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
    });
  } catch {
    return "Earlier";
  }
}

export function isNotificationEventType(
  value: unknown
): value is NotificationEventType {
  return (
    value === "exam_started" ||
    value === "violation_detected" ||
    value === "exam_completed" ||
    value === "exam_published"
  );
}
