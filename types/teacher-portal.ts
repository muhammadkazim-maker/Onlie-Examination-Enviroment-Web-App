import type {
  AttemptStatus,
  ExamAttempt,
  ExamDoc,
  ExamQuestion,
  ExamStatus,
  ViolationDoc,
  ViolationLogEntry,
} from "@/types/exam";

export type QuestionType = "mcq" | "written";

export type QuestionReviewStatus = "verified" | "needs_review";

export type AnswerSource = "pdf_key" | "ai_solved" | "manual";

export interface ExamOptionItem {
  id: string;
  text: string;
}

export type ExtendedExamStatus = ExamStatus | "scheduled" | "in_progress" | "completed";

export interface ExamSecuritySettings {
  enableVoiceDetection: boolean;
  enableInFrameFace: boolean;
  enableFaceTurn: boolean;
  enableMultiplePeople: boolean;
  enableUnauthorizedAccess: boolean;
}

export const DEFAULT_SECURITY_SETTINGS: ExamSecuritySettings = {
  enableVoiceDetection: true,
  enableInFrameFace: true,
  enableFaceTurn: true,
  enableMultiplePeople: true,
  enableUnauthorizedAccess: true,
};

export interface ExamReminderSettings {
  enableReminders: boolean;
  lightingReminder: boolean;
  headTurnReminder: boolean;
  frameCenterReminder: boolean;
}

export const DEFAULT_REMINDER_SETTINGS: ExamReminderSettings = {
  enableReminders: true,
  lightingReminder: true,
  headTurnReminder: true,
  frameCenterReminder: true,
};

export type ResultReleasePolicy = "mcq_immediate_final_manual" | "auto_when_complete";

export type GradingStatus =
  | "mcq_available"
  | "awaiting_manual_grading"
  | "partially_graded"
  | "ready_for_finalization"
  | "finalized";

export type ResultReleaseStatus = "pending" | "released";

export interface SourcePdfMeta {
  fileName: string;
  sizeBytes: number;
  pageCount: number;
  extractedAt: string;
  model?: string;
  ocrFallbackUsed?: boolean;
  needsReviewCount?: number;
  autoSolvedCount?: number;
  pdfKeyCount?: number;
  mcqCount?: number;
  writtenCount?: number;
  instructions?: string[];
  sections?: string[];
}

export interface PortalQuestion extends ExamQuestion {
  type: QuestionType;
  order: number;
  marks: number;
  optionObjects: ExamOptionItem[];
  correctOptionId: string | null;
  section?: string;
  topic?: string;
  markingRubric?: string;
  expectedAnswer?: string;
  reviewStatus: QuestionReviewStatus;
  reviewNotes?: string;
  answerSource?: AnswerSource;
  needsReview?: boolean;
  sourcePage?: number;
  sharedContext?: string;
  contextTitle?: string;
  contextGroupId?: string;
}

export interface WrittenResponseGrade {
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

export interface AttemptGradingSummary {
  gradingStatus: GradingStatus;
  resultReleaseStatus: ResultReleaseStatus;
  hasWrittenQuestions: boolean;
  mcqCount: number;
  writtenCount: number;
  mcqCorrectCount: number;
  mcqIncorrectCount: number;
  unansweredMcqCount?: number;
  unansweredCount: number;
  writtenGradedCount: number;
  writtenPendingCount: number;
  mcqScore: number;
  mcqMaxMarks: number;
  mcqPercentage: number;
  writtenMarksAwarded: number;
  writtenMaxMarks: number;
  totalMaxMarks: number;
  finalScore: number | null;
  finalPercentage: number | null;
  passed: boolean | null;
  passingScorePercent: number;
  canFinalize: boolean;
}

export interface SchoolClass {
  id: string;
  name: string;
  section?: string;
  academicYear?: string;
  subjectIds?: string[];
  studentIds: string[];
  teacherId?: string;
  teacherIds?: string[];
  isActive?: boolean;
  colorTone?: "indigo" | "teal" | "violet" | "blue" | "emerald" | "amber";
  createdAt: string;
  updatedAt?: string;
}

export interface StudentRecord {
  id: string;
  studentCode: string;
  name: string;
  email: string;
  phone?: string | null;
  phoneVerified?: boolean;
  fatherName?: string | null;
  fatherPhone?: string | null;
  fatherPhoneVerified?: boolean;
  dob?: string | null;
  classId: string;
  className: string;
  photoUrl?: string | null;
  createdAt: string;
}

export interface ClassChangeRequest {
  id: string;
  studentUid: string;
  studentName: string;
  fromClassId?: string | null;
  fromClassName?: string | null;
  toClassId: string;
  toClassName?: string | null;
  reason?: string | null;
  status: "pending" | "approved" | "rejected";
  reviewedBy?: string | null;
  reviewedByName?: string | null;
  reviewedAt?: string | null;
  reviewNotes?: string | null;
  createdAt: string;
}

export interface AuditLogEntry {
  id: string;
  actorUid: string;
  actorRole: string;
  actorName?: string | null;
  action: string;
  targetType: string;
  targetId?: string | null;
  summary: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export interface PortalNotification {
  id: string;
  title: string;
  message: string;
  type: "pending_grading" | "submission" | "result_released" | "system";
  href?: string;
  createdAt: string;
  read: boolean;
}

export interface SecurityEventView {
  id: string;
  examId: string;
  attemptId: string;
  studentId: string;
  category: string;
  label: string;
  timestamp: number;
  description: string;
  severity: "low" | "medium" | "high" | "critical";
  snapshotUrl?: string | null;
  reviewStatus: "confirmed" | "unverified" | "needs_review";
  metadata?: Record<string, unknown>;
}

export interface PortalExam extends Omit<ExamDoc, "status" | "questions"> {
  status: ExtendedExamStatus;
  subject: string;
  syllabus: string;
  assignedClassIds: string[];
  assignedStudentIds: string[];
  totalMarks: number;
  mcqCount: number;
  writtenCount: number;
  needsReviewCount: number;
  shuffleQuestions: boolean;
  shuffleOptions: boolean;
  securitySettings: ExamSecuritySettings;
  reminderSettings: ExamReminderSettings;
  resultReleasePolicy: ResultReleasePolicy;
  allowRetake?: boolean;
  allowRetakes?: boolean;
  maxAttempts?: number | null;
  completionRetakesAllowed?: number;
  terminationRetakesAllowed?: number;
  resumeFromTerminatedQuestion?: boolean;
  answerReviewPolicy?: "after_final_release" | "scores_only";
  passingScoreVisible?: boolean;
  instructions?: string[];
  publishedAt?: string | null;
  completedAt?: string | null;
  scheduledAt?: string | null;
  scheduledEndAt?: string | null;
  ownerTeacherId?: string | null;
  ownerTeacherName?: string | null;
  createdByAdminId?: string | null;
  publishedByAdminId?: string | null;
  publishedOnBehalfOfTeacher?: boolean;
  sourcePdfMeta?: SourcePdfMeta | null;
  questions: PortalQuestion[];
}

export interface PortalAttempt extends ExamAttempt {
  studentCode?: string;
  classId?: string;
  className?: string;
  answersByOptionId: Record<string, string>;
  writtenAnswers: Record<string, string>;
  writtenGrades: Record<string, WrittenResponseGrade>;
  mcqScore: number;
  mcqMaxMarks: number;
  mcqPercentage: number;
  writtenMarksAwarded: number;
  writtenMaxMarks: number;
  gradingStatus: GradingStatus;
  resultReleaseStatus: ResultReleaseStatus;
  finalScore: number | null;
  finalPercentage: number | null;
  finalPassed: boolean | null;
  finalizedBy?: string | null;
  finalizedByName?: string | null;
  finalizedAt?: string | null;
  securityEvents: SecurityEventView[];
}

export interface LocalDevStoreData {
  classes: SchoolClass[];
  students: StudentRecord[];
  writtenGradesByAttempt: Record<string, Record<string, WrittenResponseGrade>>;
  attemptFinalizations: Record<
    string,
    {
      gradingStatus: GradingStatus;
      resultReleaseStatus: ResultReleaseStatus;
      finalScore: number | null;
      finalPercentage: number | null;
      finalPassed: boolean | null;
      finalizedBy: string | null;
      finalizedByName?: string | null;
      finalizedAt: string | null;
      mcqScore: number;
      mcqMaxMarks: number;
      mcqPercentage: number;
      writtenMarksAwarded: number;
      writtenMaxMarks: number;
    }
  >;
  notifications: PortalNotification[];
  updatedAt: string;
}

export type { AttemptStatus, ExamAttempt, ExamDoc, ExamQuestion, ViolationLogEntry };
