export type UserRole = "teacher" | "student";

export interface UserProfile {
  uid: string;
  name: string;
  email: string;
  role: UserRole;
  photoUrl: string | null;
  faceDescriptor: number[] | null;
  instituteId?: string | null;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ExamQuestion {
  id: string;
  text: string;
  options: string[];
  correctOptionIndex: number;
  explanation?: string | null;
}

export type ExamStatus = "draft" | "published" | "archived";

export interface ExamDoc {
  id: string;
  title: string;
  description?: string | null;
  createdBy: string;
  createdByName?: string | null;
  durationMinutes: number;
  passingScorePercent: number;
  maxStrikes: number;
  gracePeriodSec: number;
  status: ExamStatus;
  shuffleQuestions?: boolean;
  shuffleOptions?: boolean;
  questions: ExamQuestion[];
  createdAt: unknown;
  updatedAt?: unknown;
}

export type AttemptStatus =
  | "in_progress"
  | "submitted"
  | "terminated"
  | "terminated_violation";
export type ProctoringLiveState = "safe" | "warning" | "violation";

export interface ViolationLogEntry {
  type: string;
  reason: string;
  timestamp: number;
  strikeNumber: number;
}

export function isAttemptTerminated(status?: string | null): boolean {
  return status === "terminated" || status === "terminated_violation";
}

export interface TeacherWarning {
  message: string;
  sentAt: number;
}

export interface BaselineLocation {
  lat: number;
  lng: number;
  accuracy: number;
  capturedAt?: number;
}

export interface ExamAttempt {
  id: string;
  examId: string;
  examTitle?: string;
  studentId: string;
  studentName?: string;
  studentEmail?: string;
  studentPhotoUrl?: string | null;
  status: AttemptStatus;
  answers: Record<string, number>;
  score: number;
  correctCount?: number;
  totalQuestions?: number;
  passed?: boolean;
  strikeCount: number;
  strikes?: number;
  faceStrikes?: number;
  audioStrikes?: number;
  deviceStrikes?: number;
  locationStrikes?: number;
  identityStrikes?: number;
  baselineLocation?: BaselineLocation | null;
  currentQuestionIndex?: number;
  markedForReview?: string[];
  questionOrder?: string[];
  optionOrders?: Record<string, number[]>;
  proctoringStatus?: ProctoringLiveState;
  liveFrameDataUrl?: string | null;
  liveFrameUpdatedAt?: number | null;
  lastHeartbeatAt?: unknown;
  teacherWarning?: TeacherWarning | null;
  terminatedReason?: string;
  terminationReason?: string | null;
  violationLog?: ViolationLogEntry[];
  startedAt: unknown;
  submittedAt: unknown;
}

export type ViolationType =
  | "look_away"
  | "head_turn"
  | "no_face"
  | "multiple_faces"
  | "identity_mismatch"
  | "phone_detected"
  | "book_detected"
  | "device_detected"
  | "voice_detected"
  | "location_changed"
  | "tab_switch"
  | "window_blur"
  | "fullscreen_exit"
  | "shortcut_blocked"
  | "face_mismatch";

export type ViolationSeverity = "low" | "medium" | "high" | "critical";

export interface ViolationDoc {
  id: string;
  attemptId: string;
  examId: string;
  studentId: string;
  studentName?: string;
  type: ViolationType;
  severity: ViolationSeverity;
  description?: string;
  snapshotUrl: string | null;
  timestamp: unknown;
}

export interface ParsedPdfQuestion {
  id: string;
  text: string;
  options: string[];
  correctOptionIndex: number;
  explanation?: string;
}

export const VIOLATION_LABELS: Record<ViolationType, string> = {
  look_away: "Looked Away from Screen",
  head_turn: "Head Turned / Profile Detected",
  no_face: "Face Not Visible",
  multiple_faces: "Multiple People Detected",
  identity_mismatch: "Unauthorized Person / Identity Mismatch",
  phone_detected: "Mobile Phone Detected",
  book_detected: "Book / Notes Detected",
  device_detected: "Prohibited Device Detected",
  voice_detected: "Speech / Voice Activity Detected",
  location_changed: "Location / Environment Changed",
  tab_switch: "Tab / App Switched",
  window_blur: "Window Focus Lost",
  fullscreen_exit: "Exited Fullscreen Mode",
  shortcut_blocked: "Restricted Shortcut Attempted",
  face_mismatch: "Identity Mismatch Detected",
};
