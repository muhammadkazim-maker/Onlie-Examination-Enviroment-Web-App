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
  colorTone?: "indigo" | "teal" | "violet" | "blue" | "emerald" | "amber";
  createdAt: string;
  isDemo?: boolean;
}

export interface StudentRecord {
  id: string;
  studentCode: string;
  name: string;
  email: string;
  classId: string;
  className: string;
  createdAt: string;
  isDemo?: boolean;
}

export interface PortalNotification {
  id: string;
  title: string;
  message: string;
  type: "pending_grading" | "submission" | "result_released" | "system";
  href?: string;
  createdAt: string;
  read: boolean;
  isDemo?: boolean;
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
  resultReleasePolicy: ResultReleasePolicy;
  allowRetake?: boolean;
  allowRetakes?: boolean;
  maxAttempts?: number | null;
  answerReviewPolicy?: "after_final_release" | "scores_only";
  passingScoreVisible?: boolean;
  instructions?: string[];
  publishedAt?: string | null;
  completedAt?: string | null;
  scheduledAt?: string | null;
  scheduledEndAt?: string | null;
  sourcePdfMeta?: SourcePdfMeta | null;
  questions: PortalQuestion[];
  isDemo?: boolean;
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
  isDemo?: boolean;
}

export interface LocalDevStoreData {
  classes: SchoolClass[];
  students: StudentRecord[];
  demoExams: PortalExam[];
  demoAttempts: PortalAttempt[];
  demoViolations: ViolationDoc[];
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
  demoLoaded: boolean;
  updatedAt: string;
}

export type { AttemptStatus, ExamAttempt, ExamDoc, ExamQuestion, ViolationLogEntry };
