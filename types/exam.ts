export type UserRole = "admin" | "teacher" | "student";

export type ApprovalStatus =
  | "approved"
  | "pending_approval"
  | "rejected"
  | "suspended";

export interface UserProfile {
  uid: string;
  name: string;
  email: string;
  emailVerified?: boolean;
  role: UserRole;
  approvalStatus?: ApprovalStatus;
  mustChangePassword?: boolean;
  phone?: string | null;
  phoneVerified?: boolean;
  fatherName?: string | null;
  fatherPhone?: string | null;
  fatherPhoneVerified?: boolean;
  dob?: string | null;
  classId?: string | null;
  className?: string | null;
  studentCode?: string | null;
  subjects?: string[];
  authorizedClassIds?: string[];
  photoUrl: string | null;
  faceDescriptor: number[] | null;
  instituteId?: string | null;
  createdAt?: unknown;
  updatedAt?: unknown;
  lastLoginAt?: unknown;
}

export interface ExamOptionItemLegacy {
  id: string;
  text: string;
}

export interface ExamSecuritySettingsDoc {
  enableVoiceDetection: boolean;
  enableInFrameFace: boolean;
  enableFaceTurn: boolean;
  enableMultiplePeople: boolean;
  enableUnauthorizedAccess: boolean;
}

export interface ExamReminderSettingsDoc {
  enableReminders: boolean;
  lightingReminder: boolean;
  headTurnReminder: boolean;
  frameCenterReminder: boolean;
}

export interface ExamQuestion {
  id: string;
  text: string;
  options: string[];
  correctOptionIndex: number;
  explanation?: string | null;
  type?: "mcq" | "written";
  order?: number;
  marks?: number;
  optionObjects?: ExamOptionItemLegacy[];
  correctOptionId?: string | null;
  section?: string;
  topic?: string;
  markingRubric?: string;
  expectedAnswer?: string;
  reviewStatus?: "verified" | "needs_review";
  reviewNotes?: string;
  answerSource?: "pdf_key" | "ai_solved" | "manual";
  needsReview?: boolean;
  sourcePage?: number;
  /** Shared main scenario / passage / stem text displayed above every linked sub-question. */
  sharedContext?: string;
  /** Clean label such as "Shared Scenario", "Reading Passage", "Case Study", or "Directions". */
  contextTitle?: string;
  /** Stable group identifier linking related sub-questions together for block shuffling and group edits. */
  contextGroupId?: string;
}

export type ExamStatus =
  | "draft"
  | "published"
  | "scheduled"
  | "in_progress"
  | "completed"
  | "archived";

export interface ExamDoc {
  id: string;
  title: string;
  description?: string | null;
  subject?: string;
  syllabus?: string;
  assignedClassIds?: string[];
  targetClassIds?: string[];
  assignedStudentIds?: string[];
  totalMarks?: number;
  resultReleasePolicy?: "mcq_immediate_final_manual" | "auto_when_complete";
  allowRetake?: boolean;
  allowRetakes?: boolean;
  /** Total permitted attempts per student: 1 = no retakes, 2..21 = limited retakes, null = unlimited. */
  maxAttempts?: number | null;
  /** Maximum retakes allowed after normal completion/submission (0..20, shared cap). */
  completionRetakesAllowed?: number;
  /** Maximum retakes allowed specifically after a proctoring termination (0..20, shared cap). */
  terminationRetakesAllowed?: number;
  /** When true, a termination retake resumes from the last viewed question with saved answers and remaining time. */
  resumeFromTerminatedQuestion?: boolean;
  answerReviewPolicy?: "after_final_release" | "scores_only";
  passingScoreVisible?: boolean;
  instructions?: string[];
  securitySettings?: ExamSecuritySettingsDoc;
  reminderSettings?: ExamReminderSettingsDoc;
  publishedAt?: string | null;
  completedAt?: string | null;
  scheduledAt?: string | null;
  scheduledEndAt?: string | null;
  ownerTeacherId?: string | null;
  ownerTeacherName?: string | null;
  createdByAdminId?: string | null;
  publishedByAdminId?: string | null;
  publishedOnBehalfOfTeacher?: boolean;
  sourcePdfMeta?: {
    fileName: string;
    sizeBytes: number;
    pageCount: number;
    extractedAt: string;
    model?: string;
    ocrFallbackUsed?: boolean;
    needsReviewCount?: number;
    instructions?: string[];
    sections?: string[];
  } | null;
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
  questionCount?: number | null;
  mcqCount?: number | null;
  writtenCount?: number | null;
  isMcqOnly?: boolean | null;
  createdAt: unknown;
  updatedAt?: unknown;
}

export type AttemptStatus =
  | "in_progress"
  | "submitted"
  | "terminated"
  | "terminated_violation"
  | "auto_submitted"
  | "forced_submit";
export type ProctoringLiveState = "safe" | "warning" | "violation";

export interface ViolationLogEntry {
  type: string;
  reason: string;
  timestamp: number;
  strikeNumber: number;
  category?: string;
}

export function isAttemptTerminated(
  status?: string | null,
  attempt?: Pick<ExamAttempt, "terminatedReason" | "terminationReason"> | null
): boolean {
  if (
    status === "terminated" ||
    status === "terminated_violation" ||
    status === "auto_submitted" ||
    status === "forced_submit"
  ) {
    return true;
  }
  if (
    attempt &&
    status !== "in_progress" &&
    Boolean(attempt.terminatedReason || attempt.terminationReason)
  ) {
    // Only treat as terminated if reason explicitly indicates violation or termination (not normal duration expiry)
    const reason = (
      attempt.terminationReason ||
      attempt.terminatedReason ||
      ""
    ).toLowerCase();
    if (
      reason.includes("terminat") ||
      reason.includes("violation") ||
      reason.includes("strike")
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Wipes cached answers, timers, strike counters, or violation flags for a given examId
 * from localStorage and sessionStorage so a retake starts with a 100% clean slate.
 */
export function clearExamSessionState(
  examId: string,
  studentUid?: string | null,
  attemptId?: string | null
): void {
  if (typeof window === "undefined" || !examId) return;
  try {
    if (studentUid) {
      if (attemptId) {
        window.localStorage.removeItem(
          `exam_state_${examId}_${attemptId}_${studentUid}`
        );
        window.localStorage.removeItem(
          `sentelexam_backup_${examId}_${attemptId}_${studentUid}`
        );
        window.localStorage.removeItem(
          `exam_offline_queue_${examId}_${attemptId}_${studentUid}`
        );
        return;
      }
      window.localStorage.removeItem(
        `exam_state_${examId}_${studentUid}`
      );
      window.localStorage.removeItem(
        `exam_offline_queue_${examId}_${studentUid}`
      );
      window.localStorage.removeItem(
        `sentelexam_backup_${examId}_${studentUid}`
      );
    }
    const localKeysToRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && k.includes(examId)) {
        localKeysToRemove.push(k);
      }
    }
    for (const k of localKeysToRemove) {
      window.localStorage.removeItem(k);
    }

    const sessionKeysToRemove: string[] = [];
    for (let i = 0; i < window.sessionStorage.length; i++) {
      const k = window.sessionStorage.key(i);
      if (k && k.includes(examId)) {
        sessionKeysToRemove.push(k);
      }
    }
    for (const k of sessionKeysToRemove) {
      window.sessionStorage.removeItem(k);
    }
  } catch {
    // Ignore storage access errors in private browsing mode
  }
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
  attemptNumber?: number;
  studentId: string;
  studentName?: string;
  studentEmail?: string;
  studentPhotoUrl?: string | null;
  status: AttemptStatus;
  answers: Record<string, number>;
  answersByOptionId?: Record<string, string>;
  writtenAnswers?: Record<string, string>;
  writtenGrades?: Record<
    string,
    {
      attemptId: string;
      questionId: string;
      submittedResponse: string;
      maxMarks: number;
      marksAwarded: number | null;
      feedback: string;
      gradedBy: string | null;
      gradedByName?: string | null;
      gradedAt: string | null;
      status: "awaiting_review" | "graded";
    }
  >;
  mcqScore?: number;
  mcqMaxMarks?: number;
  mcqPercentage?: number;
  mcqCorrectCount?: number;
  mcqIncorrectCount?: number;
  unansweredMcqCount?: number;
  writtenMarksAwarded?: number;
  writtenMaxMarks?: number;
  gradingStatus?:
    | "mcq_available"
    | "awaiting_manual_grading"
    | "partially_graded"
    | "ready_for_finalization"
    | "finalized";
  resultReleaseStatus?: "pending" | "released";
  finalScore?: number | null;
  finalPercentage?: number | null;
  finalPassed?: boolean | null;
  finalizedBy?: string | null;
  finalizedByName?: string | null;
  finalizedAt?: string | null;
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
  categoryStrikes?: Record<string, number>;
  terminatedCategory?: string | null;
  baselineLocation?: BaselineLocation | null;
  currentQuestionIndex?: number;
  markedForReview?: string[];
  questionOrder?: string[];
  optionOrders?: Record<string, number[]>;
  optionOrderByQuestionId?: Record<string, string[]>;
  proctoringStatus?: ProctoringLiveState;
  liveFrameDataUrl?: string | null;
  liveFrameUpdatedAt?: number | null;
  lastHeartbeatAt?: unknown;
  teacherWarning?: TeacherWarning | null;
  terminatedReason?: string;
  terminationReason?: string | null;
  retakeReason?: "completion" | "termination" | null;
  lastQuestionIndex?: number | null;
  remainingSeconds?: number | null;
  resumedFromAttemptId?: string | null;
  resumedFromQuestionNumber?: number | null;
  violationLog?: ViolationLogEntry[];
  /** Explicitly true when full `answers` JSONB was loaded; false on slim list/summary queries. */
  answersLoaded?: boolean;
  /** Compact server-side count of proctoring violations for this attempt (without snapshot blobs). */
  violationCount?: number;
  /** Compact server-side count of graded written questions for list views when writtenGrades is omitted. */
  writtenGradedCount?: number;
  startedAt: unknown;
  submittedAt: unknown;
}

export type ViolationType =
  | "look_away"
  | "gaze_away"
  | "head_turn"
  | "no_face"
  | "multiple_faces"
  | "identity_mismatch"
  | "phone_detected"
  | "book_detected"
  | "device_detected"
  | "voice_detected"
  | "spoken_question_detected"
  | "location_changed"
  | "tab_switch"
  | "window_blur"
  | "lost_focus"
  | "fullscreen_exit"
  | "shortcut_blocked"
  | "face_mismatch"
  | "screenshot_attempt"
  | "mobile_phone_detected"
  | "electronic_device_detected"
  | "tampering_detected"
  | "exam_exit_attempt";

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
  gaze_away: "Head Turned / Tilted Away from Screen",
  head_turn: "Head Turned / Profile Detected",
  no_face: "Face Not Visible",
  multiple_faces: "Multiple People Detected",
  identity_mismatch: "Unauthorized Person / Identity Mismatch",
  phone_detected: "Mobile Phone Detected",
  mobile_phone_detected: "Mobile Phone Detected on Camera",
  electronic_device_detected: "Prohibited Electronic Device Detected",
  book_detected: "Book / Notes Detected",
  device_detected: "Prohibited Device Detected",
  voice_detected: "Speech / Voice Activity Detected",
  spoken_question_detected: "Spoken Exam Content / Voice Assistant Detected",
  location_changed: "Location / Environment Changed",
  tab_switch: "Tab / App Switched",
  window_blur: "Window Focus Lost",
  lost_focus: "Window Focus Lost",
  fullscreen_exit: "Exited Fullscreen Mode",
  shortcut_blocked: "Restricted Shortcut Attempted",
  face_mismatch: "Identity Mismatch Detected",
  screenshot_attempt: "Screenshot / Screen Capture Blocked",
  tampering_detected: "Security Overlay Tampering Detected",
  exam_exit_attempt: "Attempt to Leave / Close Exam",
};
