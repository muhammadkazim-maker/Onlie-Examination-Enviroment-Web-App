import {
  evaluateAttempt,
  isMcqSelectionCorrect,
  normalizeQuestionToPortal,
  resolveSelectedOptionId,
} from "@/lib/exam-grading";
import { evaluateExamScheduleWindow } from "@/lib/exam-scheduling";
import { isSlimAttemptWithoutAnswers } from "@/lib/utils/attempt-score-hydration";
import { isExamProvenMcqOnly } from "@/lib/utils/exam-grading";
import {
  evaluateRetakeEligibility,
  formatRetakePolicySummary,
  formatStudentRetakeActionLabel,
  resolveExamRetakePolicy,
  type RetakeEligibilityResult,
} from "@/lib/utils/retake-policy";
import { isAttemptTerminated, type ExamAttempt, type ExamDoc } from "@/types/exam";
import type {
  PortalAttempt,
  PortalExam,
  PortalQuestion,
} from "@/types/teacher-portal";

export type DateRangeKey = "all" | "7d" | "30d" | "90d" | "365d";

export type StudentHistoryStatus =
  | "assigned"
  | "not_attempted"
  | "in_progress"
  | "submitted"
  | "mcq_available"
  | "awaiting_grading"
  | "finalized";

export type ExamAvailabilityState =
  | "upcoming"
  | "available"
  | "in_progress"
  | "submitted"
  | "result_pending"
  | "completed";

export interface AnalyticsFilterOptions {
  subject?: string;
  dateRange?: DateRangeKey;
  status?: string;
  nowMs?: number;
}

export interface StudentTrendPoint {
  id: string;
  attemptId: string;
  examId: string;
  title: string;
  shortLabel: string;
  dateLabel: string;
  timestamp: number;
  subject: string;
  percentage: number;
  scoreObtained: number;
  scoreMax: number;
  passingPercent: number;
}

export interface SubjectPerformanceDatum {
  subject: string;
  averagePercent: number;
  finalizedCount: number;
  pendingCount: number;
}

export interface DistributionBucket {
  range: string;
  count: number;
  color: string;
}

export interface McqAnalysisSummary {
  correct: number;
  incorrect: number;
  unanswered: number;
  totalQuestions: number;
  eligibleExamCount: number;
}

export interface ParticipationSummary {
  assignedNotAttempted: number;
  inProgress: number;
  awaitingGrading: number;
  finalized: number;
}

export interface TopicPerformanceDatum {
  topic: string;
  percentage: number;
  obtained: number;
  maxPossible: number;
  questionCount: number;
}

export interface McqVsWrittenSummary {
  available: boolean;
  examCount: number;
  mcqPercent: number | null;
  writtenPercent: number | null;
  mcqObtained: number;
  mcqMax: number;
  writtenObtained: number;
  writtenMax: number;
}

export interface SubjectRingExamItem {
  examId: string;
  title: string;
  attemptId: string;
  percentage: number;
  obtained: number;
  maxMarks: number;
  dateLabel: string;
}

export interface SubjectRingSummary {
  subject: string;
  averagePercent: number | null;
  finalizedCount: number;
  pendingCount: number;
  inProgressCount: number;
  assignedCount: number;
  obtainedTotal: number;
  maxTotal: number;
  formulaText: string;
  examBreakdown: SubjectRingExamItem[];
}

export interface StudentAnalyticsResult {
  totalAssigned: number;
  totalAttempted: number;
  finalizedCount: number;
  awaitingReviewCount: number;
  inProgressCount: number;
  notAttemptedCount: number;
  averageFinalizedPercent: number | null;
  highestFinalizedPercent: number | null;
  lowestFinalizedPercent: number | null;
  totalFinalizedMarks: { obtained: number; max: number } | null;
  participationRatePercent: number | null;
  overallRing: {
    percentage: number | null;
    finalizedCount: number;
    obtained: number;
    max: number;
    formulaText?: string;
  };
  trendPoints: StudentTrendPoint[];
  subjectBars: SubjectPerformanceDatum[];
  subjectRings: SubjectRingSummary[];
  distributionBuckets: DistributionBucket[];
  hasEnoughDistributionData: boolean;
  mcqAnalysis: McqAnalysisSummary;
  participation: ParticipationSummary;
  topicPerformance: {
    available: boolean;
    items: TopicPerformanceDatum[];
  };
  mcqVsWritten: McqVsWrittenSummary;
  recentFinalizedSpark: number[];
}

export interface ExamRetakePolicyView {
  allowRetakes: boolean;
  /** Total permitted attempts per student: 1 = no retakes, 2..21 = limited, null = unlimited. */
  maxAttempts: number | null;
  /** Extra re-attempts allowed after Attempt #1: 0 = none, 1..20, null = unlimited. */
  allowedRetakes: number | null;
  completionRetakesAllowed: number;
  terminationRetakesAllowed: number;
  resumeFromTerminatedQuestion: boolean;
  overallRetakeCap: number;
  summaryText: string;
  shortBadge: string;
}

export type StudentExamEligibilityState =
  | "not_started"
  | "in_progress"
  | "retake_available"
  | "exhausted"
  | "upcoming"
  | "closed";

export interface StudentExamAttemptEligibility {
  state: StudentExamEligibilityState;
  policy: ExamRetakePolicyView;
  retakeEligibility: RetakeEligibilityResult;
  shouldResumeFromTerminated: boolean;
  remainingCompletionRetakes: number | null;
  remainingTerminationRetakes: number | null;
  blockedReason: string | null;
  usedAttempts: number;
  maxAttempts: number | null;
  remainingAttempts: number;
  nextAttemptNumber: number;
  canStart: boolean;
  canContinue: boolean;
  canRetake: boolean;
  attemptsExhausted: boolean;
  examIsOpen: boolean;
  attemptBadgeText: string;
  inProgressAttempt: PortalAttempt | null;
  latestAttempt: PortalAttempt | null;
  latestCompletedAttempt: PortalAttempt | null;
  studentExamAttempts: PortalAttempt[];
}

export interface ExamAvailabilityView {
  state: ExamAvailabilityState;
  label: string;
  attemptLabel: string | null;
  primaryActionLabel: string;
  primaryActionHref: string;
  canStartOrContinue: boolean;
  canRetake: boolean;
  eligibility: StudentExamAttemptEligibility;
  latestAttempt: PortalAttempt | null;
  inProgressAttempt: PortalAttempt | null;
  scheduledStartMs: number | null;
  scheduledEndMs: number | null;
}

export interface ExamQuestionOptionDistribution {
  optionId: string;
  optionIndex: number;
  optionLabel: string;
  optionText: string;
  count: number;
  percentage: number;
  isCorrect: boolean;
}

export interface ExamQuestionAccuracyItem {
  questionId: string;
  orderNumber: number;
  type: "mcq" | "written";
  label: string;
  text: string;
  maxMarks: number;
  totalSubmittedAttempts?: number;
  answeredCount: number;
  unansweredCount?: number;
  correctCount?: number;
  wrongCount?: number;
  correctOrGradedCount: number;
  accuracyPercent: number | null;
  averageMarks: number | null;
  pendingCount: number;
  optionDistribution?: ExamQuestionOptionDistribution[];
}

export interface ExamLevelAnalytics {
  totalAssigned: number;
  totalAttempted: number;
  notAttempted: number;
  inProgressCount: number;
  awaitingGradingCount: number;
  finalizedCount: number;
  participationRatePercent: number | null;
  gradingCompletionPercent: number | null;
  provisionalMcqAverage: number | null;
  finalizedAverage: number | null;
  passRatePercent: number | null;
  mcqScoreDistribution: DistributionBucket[];
  finalScoreDistribution: DistributionBucket[];
  questionAccuracy: ExamQuestionAccuracyItem[];
  securityByCategory: { category: string; count: number }[];
  totalSecurityEvents: number;
}

export interface CohortAnalyticsResult {
  totalStudents: number;
  examsAdministered: number;
  totalAttempts: number;
  finalizedCount: number;
  awaitingGradingCount: number;
  inProgressCount: number;
  gradingCompletionPercent: number | null;
  averageFinalizedPercent: number | null;
  studentsAwaitingGrading: number;
  trendPoints: StudentTrendPoint[];
  subjectBars: SubjectPerformanceDatum[];
  participation: ParticipationSummary;
}

const DISTRIBUTION_BANDS: { range: string; min: number; max: number; color: string }[] = [
  { range: "<50%", min: -Infinity, max: 50, color: "#EF4444" },
  { range: "50–59%", min: 50, max: 60, color: "#F59E0B" },
  { range: "60–69%", min: 60, max: 70, color: "#38BDF8" },
  { range: "70–79%", min: 70, max: 80, color: "#0EA5E9" },
  { range: "80–89%", min: 80, max: 90, color: "#2563EB" },
  { range: "90–100%", min: 90, max: Infinity, color: "#10B981" },
];

export function toEpochMs(val: unknown): number | null {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string" && val.trim()) {
    const parsed = Date.parse(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (val && typeof val === "object" && "toMillis" in val) {
    try {
      const ms = Number((val as { toMillis: () => number }).toMillis());
      return Number.isFinite(ms) ? ms : null;
    } catch {
      return null;
    }
  }
  return null;
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function truncateLabel(text: string, maxLen = 18): string {
  const clean = text.trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

function formatShortDate(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

function getDateRangeCutoffMs(range: DateRangeKey | undefined, nowMs: number): number | null {
  if (!range || range === "all") return null;
  const days =
    range === "7d" ? 7 : range === "30d" ? 30 : range === "90d" ? 90 : 365;
  return nowMs - days * 24 * 60 * 60 * 1000;
}

function bucketPercentages(percentages: number[]): DistributionBucket[] {
  const buckets = DISTRIBUTION_BANDS.map((band) => ({
    range: band.range,
    count: 0,
    color: band.color,
  }));
  for (const pct of percentages) {
    if (!Number.isFinite(pct)) continue;
    const clamped = Math.max(0, Math.min(100, pct));
    const idx = DISTRIBUTION_BANDS.findIndex((b) =>
      b.max === Infinity ? clamped >= b.min : clamped >= b.min && clamped < b.max
    );
    if (idx >= 0) buckets[idx].count += 1;
  }
  return buckets;
}

export function isAttemptSubmittedOrEnded(attempt: Pick<ExamAttempt, "status" | "terminatedReason" | "terminationReason">): boolean {
  return attempt.status !== "in_progress";
}

export function isAttemptFinalized(
  attempt: Pick<
    PortalAttempt,
    "status" | "gradingStatus" | "resultReleaseStatus" | "finalPercentage" | "finalScore"
  >
): boolean {
  if (attempt.status === "in_progress") return false;
  if (attempt.gradingStatus !== "finalized") return false;
  if (attempt.resultReleaseStatus === "pending") return false;
  return typeof attempt.finalPercentage === "number" && Number.isFinite(attempt.finalPercentage);
}

export function isAttemptAwaitingGrading(
  attempt: Pick<
    PortalAttempt,
    "status" | "gradingStatus" | "resultReleaseStatus" | "finalPercentage" | "finalScore" | "terminatedReason" | "terminationReason"
  >
): boolean {
  if (!isAttemptSubmittedOrEnded(attempt)) return false;
  return !isAttemptFinalized(attempt);
}

/**
 * Deduplicates attempts by stable attempt.id, preferring finalized or most recently updated record.
 */
export function deduplicateAttempts<T extends Partial<PortalAttempt> & { id: string }>(
  attempts: T[]
): T[] {
  const map = new Map<string, T>();
  for (const att of attempts) {
    if (!att || !att.id) continue;
    const existing = map.get(att.id);
    if (!existing) {
      map.set(att.id, att);
      continue;
    }
    const existingFinal = existing.gradingStatus === "finalized" ? 1 : 0;
    const nextFinal = att.gradingStatus === "finalized" ? 1 : 0;
    if (nextFinal > existingFinal) {
      map.set(att.id, att);
      continue;
    }
    const existingTime =
      toEpochMs(existing.finalizedAt) ??
      toEpochMs(existing.submittedAt) ??
      toEpochMs(existing.startedAt) ??
      0;
    const nextTime =
      toEpochMs(att.finalizedAt) ??
      toEpochMs(att.submittedAt) ??
      toEpochMs(att.startedAt) ??
      0;
    if (nextTime >= existingTime) {
      map.set(att.id, att);
    }
  }
  return Array.from(map.values());
}

/**
 * Strict eligibility check for student-facing exam lists.
 * Never returns drafts or archived exams.
 * If an exam explicitly restricts assignedClassIds or assignedStudentIds,
 * the student must match one of them.
 */
export function isExamEligibleForStudent(
  exam: Pick<ExamDoc | PortalExam, "status" | "targetClassIds" | "assignedClassIds" | "assignedStudentIds"> & { target_class_ids?: unknown },
  studentUid: string | null | undefined,
  studentClassIds: string[] = []
): boolean {
  if (!studentUid) return false;
  const status = exam.status;
  if (
    status !== "published" &&
    status !== "scheduled" &&
    status !== "in_progress" &&
    status !== "completed"
  ) {
    return false;
  }

  const targetIds = Array.isArray(exam.targetClassIds)
    ? exam.targetClassIds.map(String).filter(Boolean)
    : Array.isArray(exam.target_class_ids)
      ? exam.target_class_ids.map(String).filter(Boolean)
      : [];
  const assignedStudents = Array.isArray(exam.assignedStudentIds)
    ? exam.assignedStudentIds.filter(Boolean)
    : [];
  const assignedClasses = Array.isArray(exam.assignedClassIds)
    ? exam.assignedClassIds.filter(Boolean)
    : [];

  if (targetIds.length > 0) {
    if (assignedStudents.includes(studentUid)) return true;
    if (targetIds.some((cid) => studentClassIds.includes(cid))) return true;
    return false;
  }

  if (assignedStudents.length === 0 && assignedClasses.length === 0) {
    return false; // Zero leakage for unassigned exams
  }
  if (assignedStudents.includes(studentUid)) return true;
  if (assignedClasses.some((cid) => studentClassIds.includes(cid))) return true;
  return false;
}

/**
 * Confirmed Policy: Retakes are allowed ONLY when explicitly enabled on the exam.
/**
 * Normalizes teacher-configured retake settings with clean backward compatibility:
 * older exams without allowRetakes/maxAttempts default strictly to 1 attempt (0 retakes).
 */
export function normalizeExamRetakePolicy(
  exam: Pick<
    ExamDoc | PortalExam,
    | "allowRetake"
    | "allowRetakes"
    | "maxAttempts"
    | "completionRetakesAllowed"
    | "terminationRetakesAllowed"
    | "resumeFromTerminatedQuestion"
  >
): ExamRetakePolicyView {
  const resolved = resolveExamRetakePolicy(exam);
  const formatted = formatRetakePolicySummary(resolved);
  return {
    allowRetakes: resolved.allowRetakes,
    maxAttempts: resolved.maxAttempts,
    allowedRetakes: resolved.legacyUnlimited ? null : resolved.overallRetakeCap,
    completionRetakesAllowed: resolved.completionRetakesAllowed,
    terminationRetakesAllowed: resolved.terminationRetakesAllowed,
    resumeFromTerminatedQuestion: resolved.resumeFromTerminatedQuestion,
    overallRetakeCap: resolved.overallRetakeCap,
    summaryText: formatted.summaryText,
    shortBadge: formatted.shortBadge,
  };
}

/**
 * Computes consistent student attempt eligibility across Dashboard, Available Exams,
 * Exam Details, Exam Room, Post-Submission Result, and Grand Previous Record.
 */
export function getStudentExamAttemptEligibility(
  exam: Pick<
    ExamDoc | PortalExam,
    | "id"
    | "status"
    | "scheduledAt"
    | "scheduledEndAt"
    | "allowRetake"
    | "allowRetakes"
    | "maxAttempts"
    | "completionRetakesAllowed"
    | "terminationRetakesAllowed"
    | "resumeFromTerminatedQuestion"
  >,
  studentAttempts: PortalAttempt[],
  studentUid?: string | null,
  nowMs: number = Date.now()
): StudentExamAttemptEligibility {
  const resolvedPolicy = resolveExamRetakePolicy(exam);
  const policy = normalizeExamRetakePolicy(exam);
  const scheduleWin = evaluateExamScheduleWindow(exam, nowMs);
  const isUpcoming = scheduleWin.isScheduledFuture;
  const isClosed =
    scheduleWin.windowState === "draft" ||
    scheduleWin.windowState === "archived" ||
    scheduleWin.isExpired;
  const examIsOpen = scheduleWin.isOpen;

  const filtered = deduplicateAttempts(studentAttempts)
    .filter((a) => {
      if (a.examId !== exam.id) return false;
      if (studentUid && a.studentId && a.studentId !== studentUid) return false;
      return true;
    })
    .sort((a, b) => {
      const ta = toEpochMs(a.submittedAt ?? a.startedAt) ?? 0;
      const tb = toEpochMs(b.submittedAt ?? b.startedAt) ?? 0;
      return tb - ta;
    });

  const inProgressAttempt = filtered.find((a) => a.status === "in_progress") ?? null;
  const completedAttempts = filtered.filter((a) => a.status !== "in_progress");
  const latestCompletedAttempt = completedAttempts[0] ?? null;

  const retakeEligibility = evaluateRetakeEligibility(completedAttempts, resolvedPolicy);
  const usedAttempts = completedAttempts.length;
  const maxAttempts = policy.maxAttempts;
  const remainingAttempts =
    retakeEligibility.remainingRetakesForCurrentState === null
      ? Infinity
      : retakeEligibility.isFirstAttempt
        ? maxAttempts === null
          ? Infinity
          : maxAttempts
        : retakeEligibility.remainingRetakesForCurrentState;
  const attemptsExhausted = !retakeEligibility.isFirstAttempt && !retakeEligibility.canRetake;
  const nextAttemptNumber = usedAttempts + 1;

  // Always let a student resume an active in_progress attempt without consuming a new attempt
  if (inProgressAttempt) {
    const attemptNo =
      typeof inProgressAttempt.attemptNumber === "number" && inProgressAttempt.attemptNumber > 0
        ? inProgressAttempt.attemptNumber
        : nextAttemptNumber;
    const badge =
      maxAttempts === null
        ? `Attempt #${attemptNo} Active • Unlimited Retakes`
        : `Attempt #${attemptNo} of ${maxAttempts} Active`;
    return {
      state: "in_progress",
      policy,
      retakeEligibility,
      shouldResumeFromTerminated: Boolean(inProgressAttempt.resumedFromAttemptId),
      remainingCompletionRetakes: retakeEligibility.remainingCompletionRetakes,
      remainingTerminationRetakes: retakeEligibility.remainingTerminationRetakes,
      blockedReason: null,
      usedAttempts,
      maxAttempts,
      remainingAttempts,
      nextAttemptNumber: attemptNo,
      canStart: false,
      canContinue: true,
      canRetake: false,
      attemptsExhausted: false,
      examIsOpen,
      attemptBadgeText: badge,
      inProgressAttempt,
      latestAttempt: inProgressAttempt,
      latestCompletedAttempt,
      studentExamAttempts: filtered,
    };
  }

  if (usedAttempts > 0) {
    const canRetake = retakeEligibility.canRetake && examIsOpen;
    if (canRetake) {
      const rem = retakeEligibility.remainingRetakesForCurrentState;
      const badge =
        rem === null
          ? retakeEligibility.shouldResumeFromTerminated
            ? "Terminated • Resume Available"
            : `${usedAttempts} ${usedAttempts === 1 ? "Attempt" : "Attempts"} Used • Unlimited Retakes`
          : retakeEligibility.retakeType === "termination"
            ? `${rem} Termination ${rem === 1 ? "Retake" : "Retakes"} Left`
            : `${rem} ${rem === 1 ? "Retake" : "Retakes"} Left`;
      return {
        state: "retake_available",
        policy,
        retakeEligibility,
        shouldResumeFromTerminated: retakeEligibility.shouldResumeFromTerminated,
        remainingCompletionRetakes: retakeEligibility.remainingCompletionRetakes,
        remainingTerminationRetakes: retakeEligibility.remainingTerminationRetakes,
        blockedReason: null,
        usedAttempts,
        maxAttempts,
        remainingAttempts: rem === null ? Infinity : rem,
        nextAttemptNumber,
        canStart: false,
        canContinue: false,
        canRetake: true,
        attemptsExhausted: false,
        examIsOpen,
        attemptBadgeText: badge,
        inProgressAttempt: null,
        latestAttempt: latestCompletedAttempt,
        latestCompletedAttempt,
        studentExamAttempts: filtered,
      };
    }

    const badge = attemptsExhausted
      ? "No Retakes Remaining"
      : "Examination Closed";
    return {
      state: attemptsExhausted ? "exhausted" : "closed",
      policy,
      retakeEligibility,
      shouldResumeFromTerminated: false,
      remainingCompletionRetakes: retakeEligibility.remainingCompletionRetakes,
      remainingTerminationRetakes: retakeEligibility.remainingTerminationRetakes,
      blockedReason: retakeEligibility.blockedReason,
      usedAttempts,
      maxAttempts,
      remainingAttempts: attemptsExhausted ? 0 : remainingAttempts,
      nextAttemptNumber,
      canStart: false,
      canContinue: false,
      canRetake: false,
      attemptsExhausted,
      examIsOpen,
      attemptBadgeText: badge,
      inProgressAttempt: null,
      latestAttempt: latestCompletedAttempt,
      latestCompletedAttempt,
      studentExamAttempts: filtered,
    };
  }

  if (isUpcoming) {
    return {
      state: "upcoming",
      policy,
      retakeEligibility,
      shouldResumeFromTerminated: false,
      remainingCompletionRetakes: retakeEligibility.remainingCompletionRetakes,
      remainingTerminationRetakes: retakeEligibility.remainingTerminationRetakes,
      blockedReason: null,
      usedAttempts: 0,
      maxAttempts,
      remainingAttempts,
      nextAttemptNumber: 1,
      canStart: false,
      canContinue: false,
      canRetake: false,
      attemptsExhausted: false,
      examIsOpen: false,
      attemptBadgeText: policy.shortBadge,
      inProgressAttempt: null,
      latestAttempt: null,
      latestCompletedAttempt: null,
      studentExamAttempts: filtered,
    };
  }

  if (isClosed) {
    return {
      state: "closed",
      policy,
      retakeEligibility,
      shouldResumeFromTerminated: false,
      remainingCompletionRetakes: retakeEligibility.remainingCompletionRetakes,
      remainingTerminationRetakes: retakeEligibility.remainingTerminationRetakes,
      blockedReason: null,
      usedAttempts: 0,
      maxAttempts,
      remainingAttempts: 0,
      nextAttemptNumber: 1,
      canStart: false,
      canContinue: false,
      canRetake: false,
      attemptsExhausted: false,
      examIsOpen: false,
      attemptBadgeText: scheduleWin.isExpired
        ? "Expired • Not Attempted"
        : "Closed • Not Attempted",
      inProgressAttempt: null,
      latestAttempt: null,
      latestCompletedAttempt: null,
      studentExamAttempts: filtered,
    };
  }

  return {
    state: "not_started",
    policy,
    retakeEligibility,
    shouldResumeFromTerminated: false,
    remainingCompletionRetakes: retakeEligibility.remainingCompletionRetakes,
    remainingTerminationRetakes: retakeEligibility.remainingTerminationRetakes,
    blockedReason: null,
    usedAttempts: 0,
    maxAttempts,
    remainingAttempts,
    nextAttemptNumber: 1,
    canStart: true,
    canContinue: false,
    canRetake: false,
    attemptsExhausted: false,
    examIsOpen: true,
    attemptBadgeText: policy.shortBadge,
    inProgressAttempt: null,
    latestAttempt: null,
    latestCompletedAttempt: null,
    studentExamAttempts: filtered,
  };
}

/**
 * Checks whether an exam allows retakes under the normalized retake policy.
 */
export function canStudentRetakeExam(
  exam: Pick<
    ExamDoc | PortalExam,
    | "allowRetake"
    | "allowRetakes"
    | "maxAttempts"
    | "completionRetakesAllowed"
    | "terminationRetakesAllowed"
    | "resumeFromTerminatedQuestion"
  >
): boolean {
  const policy = normalizeExamRetakePolicy(exam);
  return (
    policy.allowRetakes &&
    (policy.maxAttempts === null ||
      policy.completionRetakesAllowed > 0 ||
      policy.terminationRetakesAllowed > 0)
  );
}

/**
 * Strict MCQ answer-key lockout policy:
 * Students NEVER receive or view MCQ answer keys or correct-option reveals.
 * Returns false unconditionally for MCQ key review on student-facing views.
 */
export function canStudentReviewAnswers(
  exam: Pick<ExamDoc | PortalExam, "answerReviewPolicy">,
  attempt: Pick<
    PortalAttempt,
    "status" | "gradingStatus" | "resultReleaseStatus" | "finalPercentage" | "finalScore"
  >
): boolean {
  void exam;
  void attempt;
  return false;
}

function stripQuestionAnswerKeys<T extends Record<string, unknown>>(rawQuestion: T): T {
  const q: Record<string, unknown> = { ...rawQuestion };
  q.correctOptionIndex = -1;
  q.correctOptionId = null;
  q.explanation = null;
  delete q.correctOptionLetter;
  delete q.correctAnswer;
  delete q.correctAnswerText;
  delete q.answerKey;
  delete q.expectedAnswer;
  delete q.markingRubric;
  delete q.reviewNotes;
  return q as T;
}

/**
 * Ensures student active exam and report payloads NEVER carry MCQ answer keys,
 * correct option indices/IDs/letters, rubrics, explanations, or teacher notes.
 */
export function sanitizeExamForStudentActiveAttempt(exam: ExamDoc): ExamDoc {
  return {
    ...exam,
    questions: (exam.questions ?? []).map((q) =>
      stripQuestionAnswerKeys(q as unknown as Record<string, unknown>) as unknown as ExamDoc["questions"][number]
    ),
  };
}

export function sanitizePortalExamForStudent(exam: PortalExam): PortalExam {
  return {
    ...exam,
    questions: (exam.questions ?? []).map((q) =>
      stripQuestionAnswerKeys(q as unknown as Record<string, unknown>) as unknown as PortalQuestion
    ),
  };
}

export function getStudentHistoryStatus(
  attempt: PortalAttempt | null,
  exam?: PortalExam | null
): { status: StudentHistoryStatus; label: string; description: string } {
  if (!attempt) {
    return {
      status: "not_attempted",
      label: "Not Attempted",
      description: "This examination has been assigned but not started yet.",
    };
  }
  if (attempt.status === "in_progress") {
    return {
      status: "in_progress",
      label: "In Progress",
      description: "You have an active examination attempt ready to continue.",
    };
  }
  if (isAttemptFinalized(attempt)) {
    return {
      status: "finalized",
      label: "Final Result Released",
      description: "All required grading is complete and your final result is released.",
    };
  }
  if (exam && isExamProvenMcqOnly(exam)) {
    return {
      status: "finalized",
      label: "Final Result Released",
      description: "All objective questions have been automatically graded and finalized.",
    };
  }
  const hasWritten = exam
    ? exam.writtenCount > 0
    : attempt.writtenMaxMarks > 0;
  if (hasWritten) {
    return {
      status: "awaiting_grading",
      label: "Awaiting Teacher Grading",
      description:
        "Objective questions have been checked automatically; written responses await teacher grading.",
    };
  }
  if (attempt.mcqMaxMarks > 0) {
    return {
      status: "mcq_available",
      label: "MCQ Result Available",
      description:
        "Your objective score is available while final result release completes.",
    };
  }
  return {
    status: "submitted",
    label: "Submitted",
    description: "Your examination submission has been recorded.",
  };
}

/**
 * Computes single, non-conflicting availability state and primary action for an exam card.
 */
export function getExamAvailabilityView(
  exam: PortalExam,
  studentAttempts: PortalAttempt[],
  nowMs: number = Date.now()
): ExamAvailabilityView {
  const eligibility = getStudentExamAttemptEligibility(
    exam,
    studentAttempts,
    undefined,
    nowMs
  );
  const scheduledStartMs = toEpochMs(exam.scheduledAt);
  const scheduledEndMs = toEpochMs(exam.scheduledEndAt);

  if (eligibility.state === "in_progress" && eligibility.inProgressAttempt) {
    return {
      state: "in_progress",
      label: "In Progress",
      attemptLabel: eligibility.attemptBadgeText,
      primaryActionLabel: "Continue Exam",
      primaryActionHref: `/student/exam/${exam.id}`,
      canStartOrContinue: true,
      canRetake: false,
      eligibility,
      latestAttempt: eligibility.inProgressAttempt,
      inProgressAttempt: eligibility.inProgressAttempt,
      scheduledStartMs,
      scheduledEndMs,
    };
  }

  if (eligibility.latestCompletedAttempt) {
    const latestCompleted = eligibility.latestCompletedAttempt;
    const finalized = isAttemptFinalized(latestCompleted);
    const wasTerminated = isAttemptTerminated(latestCompleted.status, latestCompleted);

    if (eligibility.canRetake) {
      const actionLabel = formatStudentRetakeActionLabel(eligibility.retakeEligibility);
      const isTermRetake = eligibility.retakeEligibility.retakeType === "termination";
      return {
        state: "available",
        label: eligibility.shouldResumeFromTerminated
          ? "Resume Available"
          : isTermRetake
            ? "Termination Retake"
            : finalized
              ? "Retake Open"
              : "Retake Available",
        attemptLabel: eligibility.attemptBadgeText,
        primaryActionLabel: actionLabel,
        primaryActionHref: isTermRetake
          ? `/student/exam/${exam.id}`
          : `/student/exams/${exam.id}?intent=retake`,
        canStartOrContinue: true,
        canRetake: true,
        eligibility,
        latestAttempt: latestCompleted,
        inProgressAttempt: null,
        scheduledStartMs,
        scheduledEndMs,
      };
    }

    if (finalized) {
      return {
        state: "completed",
        label: "Completed",
        attemptLabel: eligibility.attemptsExhausted
          ? eligibility.attemptBadgeText
          : "Final Result Released",
        primaryActionLabel: "View Result",
        primaryActionHref: `/student/records/attempts/${latestCompleted.id}`,
        canStartOrContinue: false,
        canRetake: false,
        eligibility,
        latestAttempt: latestCompleted,
        inProgressAttempt: null,
        scheduledStartMs,
        scheduledEndMs,
      };
    }

    return {
      state: exam.writtenCount > 0 ? "result_pending" : "submitted",
      label: exam.writtenCount > 0 ? "Result Pending" : "Submitted",
      attemptLabel: eligibility.attemptsExhausted
        ? eligibility.attemptBadgeText
        : wasTerminated
          ? "Session Ended"
          : "Awaiting Review",
      primaryActionLabel: "View Submission",
      primaryActionHref: `/student/records/attempts/${latestCompleted.id}`,
      canStartOrContinue: false,
      canRetake: false,
      eligibility,
      latestAttempt: latestCompleted,
      inProgressAttempt: null,
      scheduledStartMs,
      scheduledEndMs,
    };
  }

  if (eligibility.state === "upcoming") {
    return {
      state: "upcoming",
      label: scheduledStartMs !== null ? "Scheduled" : "Upcoming",
      attemptLabel: eligibility.attemptBadgeText,
      primaryActionLabel: "View Details",
      primaryActionHref: `/student/exams/${exam.id}`,
      canStartOrContinue: false,
      canRetake: false,
      eligibility,
      latestAttempt: null,
      inProgressAttempt: null,
      scheduledStartMs,
      scheduledEndMs,
    };
  }

  if (eligibility.state === "closed") {
    const expiredByWindow = evaluateExamScheduleWindow(exam, nowMs).isExpired;
    return {
      state: "completed",
      label: expiredByWindow ? "Expired" : "Closed",
      attemptLabel: "Not Attempted",
      primaryActionLabel: "View Details",
      primaryActionHref: `/student/exams/${exam.id}`,
      canStartOrContinue: false,
      canRetake: false,
      eligibility,
      latestAttempt: null,
      inProgressAttempt: null,
      scheduledStartMs,
      scheduledEndMs,
    };
  }

  return {
    state: "available",
    label: "Available",
    attemptLabel: eligibility.attemptBadgeText,
    primaryActionLabel: "View Details",
    primaryActionHref: `/student/exams/${exam.id}`,
    canStartOrContinue: true,
    canRetake: false,
    eligibility,
    latestAttempt: null,
    inProgressAttempt: null,
    scheduledStartMs,
    scheduledEndMs,
  };
}

function getEffectiveAttemptTimestamp(attempt: PortalAttempt, exam?: PortalExam): number {
  return (
    toEpochMs(attempt.submittedAt) ??
    toEpochMs(attempt.finalizedAt) ??
    toEpochMs(attempt.startedAt) ??
    toEpochMs(exam?.publishedAt) ??
    toEpochMs(exam?.createdAt) ??
    0
  );
}

/**
 * Computes normalized student analytics strictly from deduplicated, real records.
 * Pending/missing scores are NEVER coerced to zero or mixed into finalized averages.
 */
export function computeStudentAnalytics({
  assignedExams,
  attempts,
  filters,
}: {
  assignedExams: PortalExam[];
  attempts: PortalAttempt[];
  filters?: AnalyticsFilterOptions;
}): StudentAnalyticsResult {
  const nowMs = filters?.nowMs ?? Date.now();
  const subjectFilter = filters?.subject && filters.subject !== "all" ? filters.subject : null;
  const statusFilter = filters?.status && filters.status !== "all" ? filters.status : null;
  const cutoffMs = getDateRangeCutoffMs(filters?.dateRange, nowMs);

  const examMap = new Map<string, PortalExam>();
  for (const exam of assignedExams) {
    examMap.set(exam.id, exam);
  }

  const dedupedAttempts = deduplicateAttempts(attempts);

  // Filter assigned exams by subject + optional date range
  const filteredAssignedExams = assignedExams.filter((exam) => {
    if (subjectFilter && (exam.subject || "General") !== subjectFilter) return false;
    if (cutoffMs !== null) {
      const refMs =
        toEpochMs(exam.publishedAt) ??
        toEpochMs(exam.scheduledAt) ??
        toEpochMs(exam.createdAt);
      const hasAttemptInWindow = dedupedAttempts.some(
        (a) => a.examId === exam.id && getEffectiveAttemptTimestamp(a, exam) >= cutoffMs
      );
      if (refMs !== null && refMs < cutoffMs && !hasAttemptInWindow) return false;
    }
    return true;
  });

  // Include attempts linked to filtered exams (or matching filters if exam metadata is present)
  const filteredAttempts = dedupedAttempts.filter((att) => {
    const exam = examMap.get(att.examId);
    const subject = exam?.subject || "General";
    if (subjectFilter && subject !== subjectFilter) return false;
    if (cutoffMs !== null) {
      const ts = getEffectiveAttemptTimestamp(att, exam);
      if (ts > 0 && ts < cutoffMs) return false;
    }
    if (statusFilter) {
      const hStatus = getStudentHistoryStatus(att, exam).status;
      if (hStatus !== statusFilter) return false;
    }
    return true;
  });

  const attemptedExamIds = new Set(filteredAttempts.map((a) => a.examId));
  const submittedOrEndedAttempts = filteredAttempts.filter((a) => isAttemptSubmittedOrEnded(a));
  const inProgressAttempts = filteredAttempts.filter((a) => a.status === "in_progress");
  const finalizedAttemptsRaw = submittedOrEndedAttempts.filter((a) => isAttemptFinalized(a));
  // Confirmed Phase 4 multi-attempt policy: select the LATEST finalized attempt per exam
  // (ties broken by attemptNumber) for official aggregate analytics, rings, and charts,
  // while preserving every individual attempt in history tables.
  const latestFinalizedByExam = new Map<string, PortalAttempt>();
  for (const att of finalizedAttemptsRaw) {
    const existing = latestFinalizedByExam.get(att.examId);
    if (!existing) {
      latestFinalizedByExam.set(att.examId, att);
      continue;
    }
    const existingTs = getEffectiveAttemptTimestamp(existing, examMap.get(existing.examId));
    const nextTs = getEffectiveAttemptTimestamp(att, examMap.get(att.examId));
    const existingAttemptNo = existing.attemptNumber ?? 1;
    const nextAttemptNo = att.attemptNumber ?? 1;
    if (nextTs > existingTs || (nextTs === existingTs && nextAttemptNo >= existingAttemptNo)) {
      latestFinalizedByExam.set(att.examId, att);
    }
  }
  const finalizedAttempts = Array.from(latestFinalizedByExam.values());
  const finalizedExamIds = new Set(finalizedAttempts.map((a) => a.examId));
  const awaitingAttempts = submittedOrEndedAttempts.filter(
    (a) => !isAttemptFinalized(a) && !finalizedExamIds.has(a.examId)
  );

  const assignedNotAttempted = filteredAssignedExams.filter(
    (e) => !attemptedExamIds.has(e.id)
  ).length;

  // Finalized metrics (strictly excluding pending / missing scores; latest finalized per exam)
  const finalizedPercentages = finalizedAttempts
    .map((a) => a.finalPercentage as number)
    .filter((n) => Number.isFinite(n));

  const averageFinalizedPercent =
    finalizedPercentages.length > 0
      ? round1(
          finalizedPercentages.reduce((sum, v) => sum + v, 0) /
            finalizedPercentages.length
        )
      : null;
  const highestFinalizedPercent =
    finalizedPercentages.length > 0
      ? round1(Math.max(...finalizedPercentages))
      : null;
  const lowestFinalizedPercent =
    finalizedPercentages.length > 0
      ? round1(Math.min(...finalizedPercentages))
      : null;

  let finalizedObtainedTotal = 0;
  let finalizedMaxTotal = 0;
  for (const att of finalizedAttempts) {
    const exam = examMap.get(att.examId);
    const maxMarks = (att.mcqMaxMarks || 0) + (att.writtenMaxMarks || 0) || exam?.totalMarks || 0;
    const score = typeof att.finalScore === "number" ? att.finalScore : null;
    if (score !== null && maxMarks > 0) {
      finalizedObtainedTotal += score;
      finalizedMaxTotal += maxMarks;
    }
  }

  const totalFinalizedMarks =
    finalizedAttempts.length > 0 && finalizedMaxTotal > 0
      ? {
          obtained: round1(finalizedObtainedTotal),
          max: round1(finalizedMaxTotal),
        }
      : null;

  const totalAssigned = filteredAssignedExams.length;
  const totalAttempted = attemptedExamIds.size;
  const participationRatePercent =
    totalAssigned > 0
      ? round1((Math.min(totalAttempted, totalAssigned) / totalAssigned) * 100)
      : null;

  // Chart 2: Chronological Exam-by-Exam Trend (latest finalized score per exam)
  const trendPoints: StudentTrendPoint[] = [...finalizedAttempts]
    .sort(
      (a, b) =>
        getEffectiveAttemptTimestamp(a, examMap.get(a.examId)) -
        getEffectiveAttemptTimestamp(b, examMap.get(b.examId))
    )
    .map((att) => {
      const exam = examMap.get(att.examId);
      const ts = getEffectiveAttemptTimestamp(att, exam);
      const title = exam?.title || att.examTitle || "Examination";
      const maxMarks =
        (att.mcqMaxMarks || 0) + (att.writtenMaxMarks || 0) || exam?.totalMarks || 100;
      const obtained = typeof att.finalScore === "number" ? att.finalScore : 0;
      return {
        id: att.id,
        attemptId: att.id,
        examId: att.examId,
        title,
        shortLabel: truncateLabel(title, 16),
        dateLabel: ts > 0 ? formatShortDate(ts) : "—",
        timestamp: ts,
        subject: exam?.subject || "General",
        percentage: round1(att.finalPercentage as number),
        scoreObtained: round1(obtained),
        scoreMax: round1(maxMarks),
        passingPercent: exam?.passingScorePercent ?? 50,
      };
    });

  // Chart 3 & Dynamic Subject Mastery Rings: group every real subject dynamically
  const subjectBuckets = new Map<
    string,
    {
      finalizedPcts: number[];
      pendingCount: number;
      inProgressCount: number;
      assignedExamIds: Set<string>;
      obtainedTotal: number;
      maxTotal: number;
      examBreakdown: SubjectRingExamItem[];
    }
  >();
  const getSubjectBucket = (subjName: string) => {
    const clean = subjName.trim() || "General";
    let entry = subjectBuckets.get(clean);
    if (!entry) {
      entry = {
        finalizedPcts: [],
        pendingCount: 0,
        inProgressCount: 0,
        assignedExamIds: new Set<string>(),
        obtainedTotal: 0,
        maxTotal: 0,
        examBreakdown: [],
      };
      subjectBuckets.set(clean, entry);
    }
    return entry;
  };

  for (const ex of filteredAssignedExams) {
    getSubjectBucket(ex.subject || "General").assignedExamIds.add(ex.id);
  }
  for (const att of finalizedAttempts) {
    const exam = examMap.get(att.examId);
    const entry = getSubjectBucket(exam?.subject || "General");
    entry.assignedExamIds.add(att.examId);
    const pct = round1(att.finalPercentage as number);
    entry.finalizedPcts.push(pct);
    const maxMarks =
      (att.mcqMaxMarks || 0) + (att.writtenMaxMarks || 0) || exam?.totalMarks || 100;
    const obtained = typeof att.finalScore === "number" ? att.finalScore : 0;
    if (maxMarks > 0) {
      entry.obtainedTotal += obtained;
      entry.maxTotal += maxMarks;
    }
    const ts = getEffectiveAttemptTimestamp(att, exam);
    entry.examBreakdown.push({
      examId: att.examId,
      title: exam?.title || att.examTitle || "Examination",
      attemptId: att.id,
      percentage: pct,
      obtained: round1(obtained),
      maxMarks: round1(maxMarks),
      dateLabel: ts > 0 ? formatShortDate(ts) : "—",
    });
  }
  for (const att of awaitingAttempts) {
    const exam = examMap.get(att.examId);
    const entry = getSubjectBucket(exam?.subject || "General");
    entry.assignedExamIds.add(att.examId);
    entry.pendingCount += 1;
  }
  for (const att of inProgressAttempts) {
    const exam = examMap.get(att.examId);
    const entry = getSubjectBucket(exam?.subject || "General");
    entry.assignedExamIds.add(att.examId);
    entry.inProgressCount += 1;
  }

  const subjectBars: SubjectPerformanceDatum[] = Array.from(subjectBuckets.entries())
    .filter(([, stats]) => stats.finalizedPcts.length > 0)
    .map(([subject, stats]) => ({
      subject,
      averagePercent: round1(
        stats.finalizedPcts.reduce((s, v) => s + v, 0) / stats.finalizedPcts.length
      ),
      finalizedCount: stats.finalizedPcts.length,
      pendingCount: stats.pendingCount,
    }))
    .sort((a, b) => b.averagePercent - a.averagePercent);

  const subjectRings: SubjectRingSummary[] = Array.from(subjectBuckets.entries())
    .filter(
      ([, stats]) =>
        stats.finalizedPcts.length > 0 ||
        stats.pendingCount > 0 ||
        stats.inProgressCount > 0
    )
    .map(([subject, stats]) => {
      const avg =
        stats.finalizedPcts.length > 0
          ? round1(
              stats.finalizedPcts.reduce((s, v) => s + v, 0) /
                stats.finalizedPcts.length
            )
          : null;
      const formulaText =
        avg !== null
          ? stats.finalizedPcts.length === 1
            ? `Single finalized exam: ${stats.finalizedPcts[0]}% (latest attempt)`
            : `(${stats.finalizedPcts.map((p) => `${p}%`).join(" + ")}) / ${stats.finalizedPcts.length} = ${avg}%`
          : stats.pendingCount > 0
            ? `${stats.pendingCount} submitted attempt${stats.pendingCount === 1 ? "" : "s"} awaiting grading`
            : "No finalized results yet";
      return {
        subject,
        averagePercent: avg,
        finalizedCount: stats.finalizedPcts.length,
        pendingCount: stats.pendingCount,
        inProgressCount: stats.inProgressCount,
        assignedCount: stats.assignedExamIds.size,
        obtainedTotal: round1(stats.obtainedTotal),
        maxTotal: round1(stats.maxTotal),
        formulaText,
        examBreakdown: stats.examBreakdown,
      };
    })
    .sort((a, b) => {
      if (a.averagePercent !== null && b.averagePercent !== null) {
        return b.averagePercent - a.averagePercent;
      }
      if (a.averagePercent !== null) return -1;
      if (b.averagePercent !== null) return 1;
      return a.subject.localeCompare(b.subject);
    });

  // Chart 4: Score Distribution Histogram (finalized only)
  const distributionBuckets = bucketPercentages(finalizedPercentages);

  // Chart 5: Correct / Incorrect / Unanswered MCQ Analysis (strictly MCQ items, no double counting)
  let mcqCorrect = 0;
  let mcqIncorrect = 0;
  let mcqUnanswered = 0;
  let eligibleMcqExamCount = 0;

  // Chart 7: Topic / Chapter Performance (ONLY when explicit topic/section tags exist)
  const topicTotals = new Map<string, { obtained: number; maxPossible: number; count: number }>();

  // Select one representative attempt per exam for Chart 5 (best finalized if available, else latest submitted/awaiting)
  const latestAwaitingByExam = new Map<string, PortalAttempt>();
  for (const att of awaitingAttempts) {
    const existing = latestAwaitingByExam.get(att.examId);
    if (!existing) {
      latestAwaitingByExam.set(att.examId, att);
      continue;
    }
    const existingTs = getEffectiveAttemptTimestamp(existing, examMap.get(existing.examId));
    const nextTs = getEffectiveAttemptTimestamp(att, examMap.get(att.examId));
    if (nextTs >= existingTs) {
      latestAwaitingByExam.set(att.examId, att);
    }
  }
  const selectedAttemptsForMcq = [
    ...finalizedAttempts,
    ...Array.from(latestAwaitingByExam.values()),
  ];

  for (const att of selectedAttemptsForMcq) {
    const exam = examMap.get(att.examId);
    if (!exam) continue;
    const mcqs = exam.questions.filter((q) => q.type !== "written");
    const keysStripped = mcqs.some(
      (q) => !q.correctOptionId && !(typeof q.correctOptionIndex === "number" && q.correctOptionIndex >= 0)
    );

    if (
      typeof att.mcqCorrectCount === "number" &&
      typeof att.mcqIncorrectCount === "number" &&
      typeof att.unansweredMcqCount === "number"
    ) {
      const totalMcq = att.mcqCorrectCount + att.mcqIncorrectCount + att.unansweredMcqCount;
      if (totalMcq > 0) {
        mcqCorrect += att.mcqCorrectCount;
        mcqIncorrect += att.mcqIncorrectCount;
        mcqUnanswered += att.unansweredMcqCount;
        eligibleMcqExamCount += 1;
      }
    } else if (keysStripped && mcqs.length > 0) {
      // Legacy sanitized record fallback without requiring answer keys on the client
      let answeredCount = 0;
      for (const q of mcqs) {
        const sel = resolveSelectedOptionId(q, att.answersByOptionId, att.answers);
        if (sel) answeredCount += 1;
      }
      const correct = Math.min(Math.max(0, att.correctCount ?? 0), mcqs.length);
      const unanswered = Math.max(0, mcqs.length - answeredCount);
      const incorrect = Math.max(0, answeredCount - correct);
      mcqCorrect += correct;
      mcqIncorrect += incorrect;
      mcqUnanswered += unanswered;
      eligibleMcqExamCount += 1;
    } else if (!isSlimAttemptWithoutAnswers(att)) {
      const summary = evaluateAttempt({
        questions: exam.questions,
        answersByOptionId: att.answersByOptionId,
        answersByIndex: att.answers,
        writtenAnswers: att.writtenAnswers,
        writtenGrades: att.writtenGrades,
        passingScorePercent: exam.passingScorePercent,
        isExplicitlyFinalized: att.gradingStatus === "finalized",
        releasePolicy: exam.resultReleasePolicy,
      });
      if (summary.mcqCount > 0) {
        mcqCorrect += summary.mcqCorrectCount;
        mcqIncorrect += summary.mcqIncorrectCount;
        mcqUnanswered += summary.unansweredMcqCount ?? 0;
        eligibleMcqExamCount += 1;
      }
    } else if (att.mcqMaxMarks > 0) {
      const totalMcq = Math.max(mcqs.length, att.mcqMaxMarks);
      const correct = Math.min(Math.max(0, att.correctCount ?? Math.round(att.mcqScore)), totalMcq);
      const incorrect = Math.max(0, totalMcq - correct);
      mcqCorrect += correct;
      mcqIncorrect += incorrect;
      eligibleMcqExamCount += 1;
    }

    // Topic breakdown uses strictly finalized attempts and explicit topic/section tags
    if (!isAttemptFinalized(att)) continue;
    for (const q of exam.questions) {
      const explicitTag = (q.topic || q.section || "").trim();
      if (!explicitTag) continue;
      // Skip generic fallback section headings that don't represent meaningful topics
      if (
        /^section\s+[a-z0-9]$/i.test(explicitTag) ||
        /^part\s+[a-z0-9]$/i.test(explicitTag) ||
        /^general$/i.test(explicitTag)
      ) {
        continue;
      }
      const maxMarks = typeof q.marks === "number" && q.marks > 0 ? q.marks : 1;
      const bucket = topicTotals.get(explicitTag) ?? { obtained: 0, maxPossible: 0, count: 0 };
      if (q.type === "mcq") {
        // Never score MCQs against stripped answer keys in the student view
        if (
          !q.correctOptionId &&
          !(typeof q.correctOptionIndex === "number" && q.correctOptionIndex >= 0)
        ) {
          continue;
        }
        const selectedId = resolveSelectedOptionId(
          q,
          att.answersByOptionId,
          att.answers
        );
        const correct = isMcqSelectionCorrect(q, selectedId);
        bucket.obtained += correct ? maxMarks : 0;
        bucket.maxPossible += maxMarks;
        bucket.count += 1;
        topicTotals.set(explicitTag, bucket);
      } else {
        const wg = att.writtenGrades?.[q.id];
        if (wg && wg.status === "graded" && typeof wg.marksAwarded === "number") {
          bucket.obtained += wg.marksAwarded;
          bucket.maxPossible += maxMarks;
          bucket.count += 1;
          topicTotals.set(explicitTag, bucket);
        }
      }
    }
  }

  const topicItems: TopicPerformanceDatum[] = Array.from(topicTotals.entries())
    .filter(([, b]) => b.maxPossible > 0 && b.count > 0)
    .map(([topic, b]) => ({
      topic,
      percentage: round1((b.obtained / b.maxPossible) * 100),
      obtained: round1(b.obtained),
      maxPossible: round1(b.maxPossible),
      questionCount: b.count,
    }))
    .sort((a, b) => b.percentage - a.percentage);

  // Chart 8: MCQ vs Written-Response normalized percentage comparison (finalized exams with both types)
  let compMcqObtained = 0;
  let compMcqMax = 0;
  let compWrittenObtained = 0;
  let compWrittenMax = 0;
  let compExamCount = 0;

  for (const att of finalizedAttempts) {
    if (att.mcqMaxMarks > 0 && att.writtenMaxMarks > 0) {
      compMcqObtained += att.mcqScore || 0;
      compMcqMax += att.mcqMaxMarks;
      compWrittenObtained += att.writtenMarksAwarded || 0;
      compWrittenMax += att.writtenMaxMarks;
      compExamCount += 1;
    }
  }

  const mcqVsWritten: McqVsWrittenSummary = {
    available: compExamCount > 0 && compMcqMax > 0 && compWrittenMax > 0,
    examCount: compExamCount,
    mcqPercent: compMcqMax > 0 ? round1((compMcqObtained / compMcqMax) * 100) : null,
    writtenPercent:
      compWrittenMax > 0 ? round1((compWrittenObtained / compWrittenMax) * 100) : null,
    mcqObtained: round1(compMcqObtained),
    mcqMax: round1(compMcqMax),
    writtenObtained: round1(compWrittenObtained),
    writtenMax: round1(compWrittenMax),
  };

  const overallFormulaText =
    averageFinalizedPercent !== null
      ? finalizedPercentages.length === 1
        ? `Normalized % from 1 finalized exam (${finalizedPercentages[0]}%)`
        : `Normalized mean of latest finalized attempt across ${finalizedPercentages.length} exams`
      : "No finalized examinations recorded yet";

  return {
    totalAssigned,
    totalAttempted,
    finalizedCount: finalizedAttempts.length,
    awaitingReviewCount: awaitingAttempts.length,
    inProgressCount: inProgressAttempts.length,
    notAttemptedCount: assignedNotAttempted,
    averageFinalizedPercent,
    highestFinalizedPercent,
    lowestFinalizedPercent,
    totalFinalizedMarks,
    participationRatePercent,
    overallRing: {
      percentage: averageFinalizedPercent,
      finalizedCount: finalizedAttempts.length,
      obtained: round1(finalizedObtainedTotal),
      max: round1(finalizedMaxTotal),
      formulaText: overallFormulaText,
    },
    trendPoints,
    subjectBars,
    subjectRings,
    distributionBuckets,
    hasEnoughDistributionData: finalizedPercentages.length >= 2,
    mcqAnalysis: {
      correct: mcqCorrect,
      incorrect: mcqIncorrect,
      unanswered: mcqUnanswered,
      totalQuestions: mcqCorrect + mcqIncorrect + mcqUnanswered,
      eligibleExamCount: eligibleMcqExamCount,
    },
    participation: {
      assignedNotAttempted,
      inProgress: inProgressAttempts.length,
      awaitingGrading: awaitingAttempts.length,
      finalized: finalizedAttempts.length,
    },
    topicPerformance: {
      available: topicItems.length > 0,
      items: topicItems,
    },
    mcqVsWritten,
    recentFinalizedSpark: trendPoints.slice(-8).map((p) => p.percentage),
  };
}

/**
 * Shared Exam-Level Analytics for Teacher Exam Details view.
 * Explicitly separates Provisional MCQ distribution from Finalized Result distribution.
 */
export function computeExamLevelAnalytics({
  exam,
  attempts,
  totalAssignedCount,
  serverQuestionAnalytics,
}: {
  exam: PortalExam;
  attempts: PortalAttempt[];
  totalAssignedCount: number;
  serverQuestionAnalytics?: ExamQuestionAccuracyItem[] | null;
}): ExamLevelAnalytics {
  const deduped = deduplicateAttempts(attempts).filter((a) => a.examId === exam.id);
  const inProgress = deduped.filter((a) => a.status === "in_progress");
  const submitted = deduped.filter((a) => isAttemptSubmittedOrEnded(a));
  const finalized = submitted.filter((a) => isAttemptFinalized(a));
  const awaiting = submitted.filter((a) => !isAttemptFinalized(a));

  const mcqPcts = submitted
    .filter((a) => a.mcqMaxMarks > 0 && Number.isFinite(a.mcqPercentage))
    .map((a) => a.mcqPercentage);

  const finalPcts = finalized
    .map((a) => a.finalPercentage as number)
    .filter((n) => Number.isFinite(n));

  const passedCount = finalized.filter((a) => a.finalPassed === true).length;

  const uniqueStudentsAttempted = new Set(deduped.map((a) => a.studentId)).size;
  const totalAssigned = Math.max(totalAssignedCount, uniqueStudentsAttempted);

  const participationRatePercent =
    totalAssigned > 0
      ? round1((uniqueStudentsAttempted / totalAssigned) * 100)
      : null;

  const gradingCompletionPercent =
    submitted.length > 0
      ? round1((finalized.length / submitted.length) * 100)
      : null;

  // Prefer server-computed question analytics (egress-locked, zero raw answers over wire).
  // Fall back to client calculation ONLY when full answers were loaded on attempts.
  const hasServerQuestions =
    Array.isArray(serverQuestionAnalytics) && serverQuestionAnalytics.length > 0;
  const submittedWithAnswers = submitted.filter(
    (att) => !isSlimAttemptWithoutAnswers(att)
  );
  const normalizedQuestions: PortalQuestion[] = (exam.questions ?? []).map((q, idx) =>
    normalizeQuestionToPortal(q, idx)
  );
  const questionAccuracy: ExamQuestionAccuracyItem[] = hasServerQuestions
    ? serverQuestionAnalytics
    : normalizedQuestions.map((q, idx) => {
        const maxMarks = typeof q.marks === "number" && q.marks > 0 ? q.marks : 1;
        if (q.type === "mcq") {
          const options =
            Array.isArray(q.optionObjects) && q.optionObjects.length > 0
              ? q.optionObjects
              : (Array.isArray(q.options) ? q.options : []).map((text, optIdx) => ({
                  id: `${q.id}_opt_${optIdx}`,
                  text: String(text ?? ""),
                }));
          const optionCounts = new Map<string, number>();
          for (const opt of options) optionCounts.set(opt.id, 0);
          let answeredCount = 0;
          let correctCount = 0;
          for (const att of submittedWithAnswers) {
            const selectedId = resolveSelectedOptionId(
              q,
              att.answersByOptionId,
              att.answers
            );
            if (selectedId) {
              answeredCount += 1;
              optionCounts.set(selectedId, (optionCounts.get(selectedId) ?? 0) + 1);
            }
            if (isMcqSelectionCorrect(q, selectedId)) correctCount += 1;
          }
          const denom = submittedWithAnswers.length;
          return {
            questionId: q.id,
            orderNumber: idx + 1,
            type: "mcq",
            label: `Q${idx + 1}`,
            text: q.text,
            maxMarks,
            totalSubmittedAttempts: denom,
            answeredCount,
            unansweredCount: Math.max(0, denom - answeredCount),
            correctCount,
            wrongCount: Math.max(0, answeredCount - correctCount),
            correctOrGradedCount: correctCount,
            accuracyPercent: denom > 0 ? round1((correctCount / denom) * 100) : null,
            averageMarks: denom > 0 ? round1((correctCount * maxMarks) / denom) : null,
            pendingCount: 0,
            optionDistribution: options.map((opt, optIdx) => {
              const count = optionCounts.get(opt.id) ?? 0;
              return {
                optionId: opt.id,
                optionIndex: optIdx,
                optionLabel:
                  optIdx >= 0 && optIdx < 26
                    ? String.fromCharCode(65 + optIdx)
                    : `O${optIdx + 1}`,
                optionText: opt.text,
                count,
                percentage: denom > 0 ? round1((count / denom) * 100) : 0,
                isCorrect: Boolean(q.correctOptionId && opt.id === q.correctOptionId),
              };
            }),
          };
        }

        let answeredCount = 0;
        let gradedCount = 0;
        let pendingCount = 0;
        let marksSum = 0;
        for (const att of submittedWithAnswers) {
          const text = (att.writtenAnswers?.[q.id] ?? "").trim();
          if (text) answeredCount += 1;
          const wg = att.writtenGrades?.[q.id];
          if (wg && wg.status === "graded" && typeof wg.marksAwarded === "number") {
            gradedCount += 1;
            marksSum += wg.marksAwarded;
          } else {
            pendingCount += 1;
          }
        }
        const denom = submittedWithAnswers.length;
        const avgMarks = gradedCount > 0 ? marksSum / gradedCount : null;
        return {
          questionId: q.id,
          orderNumber: idx + 1,
          type: "written",
          label: `Q${idx + 1}`,
          text: q.text,
          maxMarks,
          totalSubmittedAttempts: denom,
          answeredCount,
          unansweredCount: Math.max(0, denom - answeredCount),
          correctCount: 0,
          wrongCount: 0,
          correctOrGradedCount: gradedCount,
        accuracyPercent:
          avgMarks !== null && maxMarks > 0
            ? round1((avgMarks / maxMarks) * 100)
            : null,
        averageMarks: avgMarks !== null ? round1(avgMarks) : null,
        pendingCount,
      };
    }
  );

  // Security event counts by category (authorized teacher view only)
  const categoryMap = new Map<string, number>();
  let totalSecurityEvents = 0;
  for (const att of deduped) {
    for (const ev of att.securityEvents ?? []) {
      const cat = ev.label || ev.category || "Event";
      categoryMap.set(cat, (categoryMap.get(cat) ?? 0) + 1);
      totalSecurityEvents += 1;
    }
  }
  const securityByCategory = Array.from(categoryMap.entries())
    .map(([category, count]) => ({ category, count }))
    .sort((a, b) => b.count - a.count);

  return {
    totalAssigned,
    totalAttempted: uniqueStudentsAttempted,
    notAttempted: Math.max(0, totalAssigned - uniqueStudentsAttempted),
    inProgressCount: inProgress.length,
    awaitingGradingCount: awaiting.length,
    finalizedCount: finalized.length,
    participationRatePercent,
    gradingCompletionPercent,
    provisionalMcqAverage:
      mcqPcts.length > 0
        ? round1(mcqPcts.reduce((s, v) => s + v, 0) / mcqPcts.length)
        : null,
    finalizedAverage:
      finalPcts.length > 0
        ? round1(finalPcts.reduce((s, v) => s + v, 0) / finalPcts.length)
        : null,
    passRatePercent:
      finalized.length > 0 ? round1((passedCount / finalized.length) * 100) : null,
    mcqScoreDistribution: bucketPercentages(mcqPcts),
    finalScoreDistribution: bucketPercentages(finalPcts),
    questionAccuracy,
    securityByCategory,
    totalSecurityEvents,
  };
}

/**
/**
 * Selects the latest finalized attempt per (studentId, examId) pair for cohort rollups.
 */
export function selectLatestFinalizedAttemptsPerStudentExam(
  attempts: PortalAttempt[],
  examMap?: Map<string, PortalExam>
): PortalAttempt[] {
  const latestMap = new Map<string, PortalAttempt>();
  for (const att of deduplicateAttempts(attempts)) {
    if (!isAttemptFinalized(att)) continue;
    const key = `${att.studentId}::${att.examId}`;
    const existing = latestMap.get(key);
    if (!existing) {
      latestMap.set(key, att);
      continue;
    }
    const existingTs = getEffectiveAttemptTimestamp(existing, examMap?.get(existing.examId));
    const nextTs = getEffectiveAttemptTimestamp(att, examMap?.get(att.examId));
    const existingNo = existing.attemptNumber ?? 1;
    const nextNo = att.attemptNumber ?? 1;
    if (nextTs > existingTs || (nextTs === existingTs && nextNo >= existingNo)) {
      latestMap.set(key, att);
    }
  }
  return Array.from(latestMap.values());
}

/**
 * Shared roster summary helper guaranteeing identical math across class rosters,
 * class cards, and student Grand Report headers using latest finalized attempt per exam.
 */
export function summarizeStudentForRoster(
  studentId: string,
  attempts: PortalAttempt[],
  examMap?: Map<string, PortalExam>
): {
  attemptCount: number;
  finalizedExamCount: number;
  awaitingCount: number;
  averageFinalPercent: number | null;
} {
  const stuAttempts = deduplicateAttempts(attempts).filter((a) => a.studentId === studentId);
  const latestFinalized = selectLatestFinalizedAttemptsPerStudentExam(stuAttempts, examMap);
  const finalizedExamIds = new Set(latestFinalized.map((a) => a.examId));
  const awaiting = stuAttempts.filter(
    (a) =>
      isAttemptSubmittedOrEnded(a) &&
      !isAttemptFinalized(a) &&
      !finalizedExamIds.has(a.examId)
  );
  const pcts = latestFinalized
    .map((a) => a.finalPercentage)
    .filter((n): n is number => typeof n === "number" && Number.isFinite(n));
  const averageFinalPercent =
    pcts.length > 0
      ? round1(pcts.reduce((s, v) => s + v, 0) / pcts.length)
      : null;

  return {
    attemptCount: stuAttempts.length,
    finalizedExamCount: latestFinalized.length,
    awaitingCount: awaiting.length,
    averageFinalPercent,
  };
}

/**
 * Shared Cohort / Class Analytics for Admin & Teacher Grand Records pages.
 */
export function computeCohortAnalytics({
  studentsCount,
  exams,
  attempts,
  filters,
}: {
  studentsCount: number;
  exams: PortalExam[];
  attempts: PortalAttempt[];
  filters?: AnalyticsFilterOptions;
}): CohortAnalyticsResult {
  const nowMs = filters?.nowMs ?? Date.now();
  const subjectFilter = filters?.subject && filters.subject !== "all" ? filters.subject : null;
  const cutoffMs = getDateRangeCutoffMs(filters?.dateRange, nowMs);

  const examMap = new Map<string, PortalExam>();
  for (const e of exams) examMap.set(e.id, e);

  const filteredExams = exams.filter((e) => {
    if (subjectFilter && (e.subject || "General") !== subjectFilter) return false;
    return true;
  });
  const allowedExamIds = new Set(filteredExams.map((e) => e.id));

  const deduped = deduplicateAttempts(attempts).filter((a) => {
    if (subjectFilter && !allowedExamIds.has(a.examId)) return false;
    if (cutoffMs !== null) {
      const ts = getEffectiveAttemptTimestamp(a, examMap.get(a.examId));
      if (ts > 0 && ts < cutoffMs) return false;
    }
    return true;
  });

  const inProgress = deduped.filter((a) => a.status === "in_progress");
  const submitted = deduped.filter((a) => isAttemptSubmittedOrEnded(a));
  const finalized = selectLatestFinalizedAttemptsPerStudentExam(submitted, examMap);
  const finalizedPairSet = new Set(finalized.map((a) => `${a.studentId}::${a.examId}`));
  const awaiting = submitted.filter(
    (a) => !isAttemptFinalized(a) && !finalizedPairSet.has(`${a.studentId}::${a.examId}`)
  );

  const finalPcts = finalized
    .map((a) => a.finalPercentage as number)
    .filter((n) => Number.isFinite(n));

  const studentsAwaitingGrading = new Set(awaiting.map((a) => a.studentId)).size;

  // Chronological average per exam for cohort trend (using latest finalized per student+exam)
  const byExam = new Map<string, { ts: number; exam: PortalExam | undefined; pcts: number[] }>();
  for (const att of finalized) {
    const exam = examMap.get(att.examId);
    const ts = getEffectiveAttemptTimestamp(att, exam);
    const cur = byExam.get(att.examId) ?? { ts, exam, pcts: [] };
    cur.pcts.push(att.finalPercentage as number);
    if (ts > cur.ts) cur.ts = ts;
    byExam.set(att.examId, cur);
  }
  const trendPoints: StudentTrendPoint[] = Array.from(byExam.entries())
    .sort(([, a], [, b]) => a.ts - b.ts)
    .map(([examId, data]) => {
      const title = data.exam?.title || "Examination";
      const avgPct = round1(
        data.pcts.reduce((s, v) => s + v, 0) / data.pcts.length
      );
      return {
        id: examId,
        attemptId: examId,
        examId,
        title,
        shortLabel: truncateLabel(title, 16),
        dateLabel: data.ts > 0 ? formatShortDate(data.ts) : "—",
        timestamp: data.ts,
        subject: data.exam?.subject || "General",
        percentage: avgPct,
        scoreObtained: avgPct,
        scoreMax: 100,
        passingPercent: data.exam?.passingScorePercent ?? 50,
      };
    });

  // Subject bars (normalized latest-finalized average %)
  const subjMap = new Map<string, { pcts: number[]; pendingCount: number }>();
  for (const att of finalized) {
    const subj = examMap.get(att.examId)?.subject || "General";
    const entry = subjMap.get(subj) ?? { pcts: [], pendingCount: 0 };
    entry.pcts.push(att.finalPercentage as number);
    subjMap.set(subj, entry);
  }
  for (const att of awaiting) {
    const subj = examMap.get(att.examId)?.subject || "General";
    const entry = subjMap.get(subj) ?? { pcts: [], pendingCount: 0 };
    entry.pendingCount += 1;
    subjMap.set(subj, entry);
  }
  const subjectBars: SubjectPerformanceDatum[] = Array.from(subjMap.entries())
    .filter(([, s]) => s.pcts.length > 0)
    .map(([subject, s]) => ({
      subject,
      averagePercent: round1(s.pcts.reduce((acc, v) => acc + v, 0) / s.pcts.length),
      finalizedCount: s.pcts.length,
      pendingCount: s.pendingCount,
    }))
    .sort((a, b) => b.averagePercent - a.averagePercent);

  const uniqueStudentExamAttempts = new Set(
    deduped.map((a) => `${a.studentId}::${a.examId}`)
  ).size;
  const expectedAssignments = studentsCount * filteredExams.length;

  return {
    totalStudents: studentsCount,
    examsAdministered: filteredExams.length,
    totalAttempts: deduped.length,
    finalizedCount: finalized.length,
    awaitingGradingCount: awaiting.length,
    inProgressCount: inProgress.length,
    gradingCompletionPercent:
      finalized.length + awaiting.length > 0
        ? round1((finalized.length / (finalized.length + awaiting.length)) * 100)
        : null,
    averageFinalizedPercent:
      finalPcts.length > 0
        ? round1(finalPcts.reduce((s, v) => s + v, 0) / finalPcts.length)
        : null,
    studentsAwaitingGrading,
    trendPoints,
    subjectBars,
    participation: {
      assignedNotAttempted: Math.max(0, expectedAssignments - uniqueStudentExamAttempts),
      inProgress: inProgress.length,
      awaitingGrading: awaiting.length,
      finalized: finalized.length,
    },
  };
}
