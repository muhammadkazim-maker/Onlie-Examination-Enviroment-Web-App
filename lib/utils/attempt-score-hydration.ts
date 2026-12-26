import { isExamOwnedByTeacher } from "@/lib/exam-scheduling";
import { isExamProvenMcqOnly } from "@/lib/utils/exam-grading";
import type { ExamAttempt, ExamDoc } from "@/types/exam";
import type {
  GradingStatus,
  PortalExam,
  ResultReleaseStatus,
} from "@/types/teacher-portal";

export interface SavedAttemptFinalizationLike {
  mcqScore?: number;
  mcqMaxMarks?: number;
  mcqPercentage?: number;
  writtenMarksAwarded?: number;
  writtenMaxMarks?: number;
  gradingStatus?: GradingStatus;
  resultReleaseStatus?: ResultReleaseStatus;
  finalScore?: number | null;
  finalPercentage?: number | null;
  finalPassed?: boolean | null;
  finalizedBy?: string | null;
  finalizedByName?: string | null;
  finalizedAt?: string | null;
}

export interface PreservedServerScoreResult {
  mcqScore: number;
  mcqMaxMarks: number;
  mcqPercentage: number;
  mcqCorrectCount: number;
  mcqIncorrectCount: number;
  unansweredMcqCount: number;
  writtenMarksAwarded: number;
  writtenMaxMarks: number;
  gradingStatus: GradingStatus;
  resultReleaseStatus: ResultReleaseStatus;
  finalScore: number | null;
  finalPercentage: number | null;
  finalPassed: boolean | null;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function hasAnyPopulatedAnswers(attempt: ExamAttempt): boolean {
  if (attempt.answers && Object.keys(attempt.answers).length > 0) return true;
  if (
    attempt.answersByOptionId &&
    Object.keys(attempt.answersByOptionId).length > 0
  ) {
    return true;
  }
  if (
    attempt.writtenAnswers &&
    Object.values(attempt.writtenAnswers).some((v) =>
      typeof v === "string" ? v.trim().length > 0 : Boolean(v)
    )
  ) {
    return true;
  }
  return false;
}

/**
 * Deterministically detects whether an ExamAttempt came from an egress-optimized
 * slim list/summary query where raw `answers` JSONB was intentionally omitted.
 *
 * - `answersLoaded === false` -> ALWAYS true (never recompute 0 from empty `{}`).
 * - `answersLoaded === true`  -> ALWAYS false (full attempt answers were loaded).
 * - `answersLoaded === undefined` (legacy callers) -> true when all answer maps
 *   are empty AND persisted scalar/meta score fields exist on the attempt.
 */
export function isSlimAttemptWithoutAnswers(attempt: ExamAttempt): boolean {
  if (attempt.answersLoaded === false) return true;
  if (attempt.answersLoaded === true) return false;
  if (hasAnyPopulatedAnswers(attempt)) return false;

  return (
    typeof attempt.mcqScore === "number" ||
    typeof attempt.mcqPercentage === "number" ||
    typeof attempt.finalScore === "number" ||
    typeof attempt.finalPercentage === "number" ||
    (typeof attempt.score === "number" && attempt.score > 0) ||
    (typeof attempt.correctCount === "number" && attempt.correctCount > 0) ||
    attempt.gradingStatus !== undefined
  );
}

/**
 * Pure RBAC helper for exam-level attempt list & summary endpoints:
 * - Admin can view ALL active & expired exams across all teachers.
 * - Teacher can view ONLY exams they own (strict cross-teacher isolation).
 * - All other roles (student/unknown) are denied.
 */
export function canUserViewExamAttempts(params: {
  role: string | null | undefined;
  uid: string | null | undefined;
  exam: Pick<ExamDoc, "createdBy" | "ownerTeacherId">;
}): boolean {
  if (params.role === "admin") return true;
  if (params.role === "teacher" && params.uid) {
    return isExamOwnedByTeacher(params.exam, params.uid);
  }
  return false;
}

/**
 * Determines whether a finished attempt row loaded from a slim summary query
 * is missing authoritative score metadata (e.g., legacy submission before
 * `_meta.mcqScore` was written, or PostgREST scalar fallback) and requires
 * a bounded server-side fetch of `answers` JSONB to derive its true score.
 */
export function needsServerScoreRecomputation(
  attempt: ExamAttempt,
  exam: Pick<
    ExamDoc,
    "questions" | "mcqCount" | "writtenCount" | "isMcqOnly" | "totalMarks"
  >
): boolean {
  if (!attempt.status || attempt.status === "in_progress") return false;

  const hasMcqScore =
    typeof attempt.mcqScore === "number" && Number.isFinite(attempt.mcqScore);
  const hasMcqMax =
    typeof attempt.mcqMaxMarks === "number" &&
    Number.isFinite(attempt.mcqMaxMarks) &&
    attempt.mcqMaxMarks > 0;
  const hasMcqPct =
    typeof attempt.mcqPercentage === "number" &&
    Number.isFinite(attempt.mcqPercentage);

  // If scalar MCQ metadata is missing completely, compute from answers server-side
  if (!hasMcqScore || !hasMcqPct) {
    return true;
  }

  const provenMcqOnly = isExamProvenMcqOnly(exam);
  if (provenMcqOnly) {
    if (!hasMcqMax) return true;
    if (
      attempt.gradingStatus !== "finalized" ||
      typeof attempt.finalScore !== "number" ||
      typeof attempt.finalPercentage !== "number"
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Resolves authoritative persisted scores for slim list attempts or sanitized
 * views WITHOUT ever conflating the scalar percentage `attempt.score` column
 * with raw obtained marks (e.g. 76% on a 50-mark exam resolves to 38/50, not
 * 76/50 and never 0/50).
 */
export function resolvePreservedServerScores(params: {
  attempt: ExamAttempt;
  exam?: Partial<
    Pick<
      PortalExam,
      | "questions"
      | "mcqCount"
      | "writtenCount"
      | "totalMarks"
      | "passingScorePercent"
      | "isMcqOnly"
    >
  > | null;
  savedFin?: SavedAttemptFinalizationLike | null;
  hasManualWrittenGrades?: boolean;
}): PreservedServerScoreResult {
  const { attempt, exam, savedFin, hasManualWrittenGrades = false } = params;
  const questions = Array.isArray(exam?.questions) ? exam.questions : [];
  const mcqQs = questions.filter((q) => q.type !== "written");
  const writtenQs = questions.filter((q) => q.type === "written");

  const mcqMaxFromQuestions = mcqQs.reduce(
    (sum, q) => sum + (typeof q.marks === "number" && q.marks > 0 ? q.marks : 1),
    0
  );
  const writtenMaxFromQuestions = writtenQs.reduce(
    (sum, q) => sum + (typeof q.marks === "number" && q.marks > 0 ? q.marks : 5),
    0
  );

  const provenMcqOnly = exam
    ? isExamProvenMcqOnly({
        questions,
        mcqCount: exam.mcqCount,
        writtenCount: exam.writtenCount,
        isMcqOnly: exam.isMcqOnly,
      })
    : false;

  const examMcqCount =
    typeof exam?.mcqCount === "number" && exam.mcqCount > 0
      ? exam.mcqCount
      : mcqQs.length;
  const examWrittenCount =
    typeof exam?.writtenCount === "number" && exam.writtenCount >= 0
      ? exam.writtenCount
      : writtenQs.length;

  const serverMcqMax =
    savedFin?.mcqMaxMarks ??
    (typeof attempt.mcqMaxMarks === "number" && attempt.mcqMaxMarks > 0
      ? attempt.mcqMaxMarks
      : mcqMaxFromQuestions > 0
        ? mcqMaxFromQuestions
        : examMcqCount > 0
          ? examMcqCount
          : provenMcqOnly &&
              typeof exam?.totalMarks === "number" &&
              exam.totalMarks > 0
            ? exam.totalMarks
            : typeof attempt.totalQuestions === "number" &&
                attempt.totalQuestions > 0
              ? attempt.totalQuestions
              : 0);

  const serverWrittenMax =
    savedFin?.writtenMaxMarks ??
    (typeof attempt.writtenMaxMarks === "number" && attempt.writtenMaxMarks >= 0
      ? attempt.writtenMaxMarks
      : writtenMaxFromQuestions > 0
        ? writtenMaxFromQuestions
        : examWrittenCount > 0
          ? examWrittenCount
          : 0);

  const rawScorePct =
    typeof attempt.score === "number" && Number.isFinite(attempt.score)
      ? Math.max(0, Math.min(100, attempt.score))
      : 0;

  let serverMcqPct =
    savedFin?.mcqPercentage ??
    (typeof attempt.mcqPercentage === "number" &&
    Number.isFinite(attempt.mcqPercentage)
      ? attempt.mcqPercentage
      : rawScorePct);

  let serverMcqScore: number;
  if (typeof savedFin?.mcqScore === "number" && Number.isFinite(savedFin.mcqScore)) {
    serverMcqScore = savedFin.mcqScore;
  } else if (
    typeof attempt.mcqScore === "number" &&
    Number.isFinite(attempt.mcqScore)
  ) {
    serverMcqScore = attempt.mcqScore;
  } else if (
    typeof attempt.mcqCorrectCount === "number" &&
    Number.isFinite(attempt.mcqCorrectCount) &&
    (attempt.mcqCorrectCount > 0 || serverMcqPct === 0) &&
    (serverMcqMax === 0 || attempt.mcqCorrectCount <= serverMcqMax)
  ) {
    serverMcqScore = attempt.mcqCorrectCount;
  } else if (
    typeof attempt.correctCount === "number" &&
    Number.isFinite(attempt.correctCount) &&
    (attempt.correctCount > 0 || serverMcqPct === 0) &&
    (serverMcqMax === 0 || attempt.correctCount <= serverMcqMax)
  ) {
    serverMcqScore = attempt.correctCount;
  } else if (serverMcqMax > 0 && serverMcqPct > 0) {
    // Derive obtained marks cleanly from percentage (e.g., 76% of 50 = 38)
    serverMcqScore = round1((serverMcqPct / 100) * serverMcqMax);
  } else {
    serverMcqScore = 0;
  }

  // If mcqPercentage was missing/0 while mcqScore > 0 and mcqMax > 0, compute accurate percentage
  if (
    savedFin?.mcqPercentage === undefined &&
    attempt.mcqPercentage === undefined &&
    serverMcqPct === 0 &&
    serverMcqScore > 0 &&
    serverMcqMax > 0
  ) {
    serverMcqPct = round1((serverMcqScore / serverMcqMax) * 100);
  }

  const serverWrittenAwarded =
    savedFin?.writtenMarksAwarded ?? attempt.writtenMarksAwarded ?? 0;

  const isCompleted = Boolean(attempt.status && attempt.status !== "in_progress");
  const shouldSurfaceFinalizedMcq =
    isCompleted && provenMcqOnly && !hasManualWrittenGrades;

  const resolvedGradingStatus: GradingStatus =
    savedFin?.gradingStatus ??
    (attempt.gradingStatus === "finalized"
      ? "finalized"
      : shouldSurfaceFinalizedMcq
        ? "finalized"
        : attempt.gradingStatus ?? "mcq_available");

  const resolvedReleaseStatus: ResultReleaseStatus =
    savedFin?.resultReleaseStatus ??
    (resolvedGradingStatus === "finalized"
      ? "released"
      : attempt.resultReleaseStatus ?? "pending");

  const totalMaxMarks = serverMcqMax + serverWrittenMax;
  const combinedScore = round1(serverMcqScore + serverWrittenAwarded);
  const combinedPct =
    totalMaxMarks > 0
      ? round1((combinedScore / totalMaxMarks) * 100)
      : serverMcqPct;

  const resolvedFinalScore: number | null =
    savedFin?.finalScore !== undefined
      ? savedFin.finalScore
      : attempt.finalScore !== undefined
        ? attempt.finalScore
        : resolvedGradingStatus === "finalized"
          ? provenMcqOnly
            ? serverMcqScore
            : combinedScore
          : null;

  const resolvedFinalPercentage: number | null =
    savedFin?.finalPercentage !== undefined
      ? savedFin.finalPercentage
      : attempt.finalPercentage !== undefined
        ? attempt.finalPercentage
        : resolvedGradingStatus === "finalized"
          ? provenMcqOnly
            ? serverMcqPct
            : combinedPct
          : null;

  const passThreshold = exam?.passingScorePercent ?? 50;
  const resolvedFinalPassed: boolean | null =
    savedFin?.finalPassed !== undefined
      ? savedFin.finalPassed
      : attempt.finalPassed !== undefined
        ? attempt.finalPassed
        : resolvedGradingStatus === "finalized" && resolvedFinalPercentage !== null
          ? resolvedFinalPercentage >= passThreshold
          : null;

  const derivedCorrectCount =
    typeof attempt.mcqCorrectCount === "number"
      ? attempt.mcqCorrectCount
      : typeof attempt.correctCount === "number" &&
          (attempt.correctCount > 0 || serverMcqScore === 0)
        ? attempt.correctCount
        : examMcqCount > 0 && serverMcqMax === examMcqCount
          ? Math.round(serverMcqScore)
          : 0;

  const derivedIncorrectCount =
    typeof attempt.mcqIncorrectCount === "number"
      ? attempt.mcqIncorrectCount
      : 0;

  const derivedUnansweredCount =
    typeof attempt.unansweredMcqCount === "number"
      ? attempt.unansweredMcqCount
      : Math.max(0, examMcqCount - derivedCorrectCount - derivedIncorrectCount);

  return {
    mcqScore: serverMcqScore,
    mcqMaxMarks: serverMcqMax,
    mcqPercentage: serverMcqPct,
    mcqCorrectCount: derivedCorrectCount,
    mcqIncorrectCount: derivedIncorrectCount,
    unansweredMcqCount: derivedUnansweredCount,
    writtenMarksAwarded: serverWrittenAwarded,
    writtenMaxMarks: serverWrittenMax,
    gradingStatus: resolvedGradingStatus,
    resultReleaseStatus: resolvedReleaseStatus,
    finalScore: resolvedFinalScore,
    finalPercentage: resolvedFinalPercentage,
    finalPassed: resolvedFinalPassed,
  };
}
