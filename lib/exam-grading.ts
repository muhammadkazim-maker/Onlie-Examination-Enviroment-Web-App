import type {
  AttemptGradingSummary,
  ExamOptionItem,
  ExamSecuritySettings,
  GradingStatus,
  PortalQuestion,
  ResultReleaseStatus,
  WrittenResponseGrade,
} from "@/types/teacher-portal";
import { DEFAULT_SECURITY_SETTINGS } from "@/types/teacher-portal";
import type { ExamQuestion } from "@/types/exam";

/* -------------------------------------------------------------------------- */
/* Option & Question Normalization Helpers                                    */
/* -------------------------------------------------------------------------- */

export function makeStableOptionId(questionId: string, index: number): string {
  return `${questionId}_opt_${index}`;
}

export function normalizeQuestionToPortal(
  q: ExamQuestion & Partial<PortalQuestion>,
  index: number
): PortalQuestion {
  const id = q.id?.trim() || `q_${index + 1}`;
  const rawType = q.type === "written" ? "written" : "mcq";

  const optionObjects: ExamOptionItem[] =
    rawType === "mcq"
      ? Array.isArray(q.optionObjects) && q.optionObjects.length > 0
        ? q.optionObjects.map((opt, optIdx) => ({
            id: opt.id?.trim() || makeStableOptionId(id, optIdx),
            text: String(opt.text ?? "").trim(),
          }))
        : (Array.isArray(q.options) ? q.options : []).map((text, optIdx) => ({
            id: makeStableOptionId(id, optIdx),
            text: String(text ?? "").trim(),
          }))
      : [];

  const options = optionObjects.map((o) => o.text);

  let correctOptionId: string | null = null;
  let correctOptionIndex = -1;

  if (rawType === "mcq" && optionObjects.length > 0) {
    if (typeof q.correctOptionId === "string" && q.correctOptionId.trim()) {
      const foundIdx = optionObjects.findIndex((o) => o.id === q.correctOptionId);
      if (foundIdx >= 0) {
        correctOptionId = optionObjects[foundIdx].id;
        correctOptionIndex = foundIdx;
      }
    }
    if (
      correctOptionId === null &&
      typeof q.correctOptionIndex === "number" &&
      Number.isInteger(q.correctOptionIndex) &&
      q.correctOptionIndex >= 0 &&
      q.correctOptionIndex < optionObjects.length
    ) {
      correctOptionId = optionObjects[q.correctOptionIndex].id;
      correctOptionIndex = q.correctOptionIndex;
    }
  }

  const rawMarks = typeof q.marks === "number" && Number.isFinite(q.marks) ? q.marks : 1;
  const marks = Math.max(0.5, roundMarks(rawMarks));

  const explicitReviewStatus = q.reviewStatus;
  const reviewStatus: "verified" | "needs_review" =
    explicitReviewStatus === "needs_review"
      ? "needs_review"
      : rawType === "mcq" && (!correctOptionId || optionObjects.length < 2)
        ? "needs_review"
        : "verified";

  return {
    id,
    text: String(q.text ?? "").trim(),
    type: rawType,
    order: typeof q.order === "number" && Number.isFinite(q.order) ? q.order : index + 1,
    marks,
    options,
    optionObjects,
    correctOptionIndex,
    correctOptionId,
    explanation: q.explanation ?? "",
    section: q.section ?? undefined,
    markingRubric: q.markingRubric ?? "",
    expectedAnswer: q.expectedAnswer ?? "",
    reviewStatus,
    reviewNotes: q.reviewNotes ?? undefined,
    sourcePage: q.sourcePage,
  };
}

export function roundMarks(value: number): number {
  return Math.round(value * 100) / 100;
}

export function roundPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(Math.max(0, Math.min(100, value)) * 10) / 10;
}

/* -------------------------------------------------------------------------- */
/* Exam Totals & Pre-Publish Validation                                       */
/* -------------------------------------------------------------------------- */

export interface ExamTotalsSummary {
  totalQuestions: number;
  mcqCount: number;
  writtenCount: number;
  mcqMarks: number;
  writtenMarks: number;
  totalMarks: number;
  needsReviewCount: number;
}

export function calculateExamTotals(questions: PortalQuestion[]): ExamTotalsSummary {
  let mcqCount = 0;
  let writtenCount = 0;
  let mcqMarks = 0;
  let writtenMarks = 0;
  let needsReviewCount = 0;

  for (const q of questions) {
    const m = typeof q.marks === "number" && Number.isFinite(q.marks) && q.marks > 0 ? q.marks : 0;
    if (q.type === "written") {
      writtenCount += 1;
      writtenMarks += m;
    } else {
      mcqCount += 1;
      mcqMarks += m;
    }
    if (q.reviewStatus === "needs_review") {
      needsReviewCount += 1;
    }
  }

  return {
    totalQuestions: questions.length,
    mcqCount,
    writtenCount,
    mcqMarks: roundMarks(mcqMarks),
    writtenMarks: roundMarks(writtenMarks),
    totalMarks: roundMarks(mcqMarks + writtenMarks),
    needsReviewCount,
  };
}

export interface ExamValidationResult {
  valid: boolean;
  blockingErrors: string[];
  warnings: string[];
  questionErrors: Record<string, string[]>;
}

export function validateExamForPublish(exam: {
  title: string;
  subject?: string;
  durationMinutes: number;
  passingScorePercent: number;
  questions: PortalQuestion[];
}): ExamValidationResult {
  const blockingErrors: string[] = [];
  const warnings: string[] = [];
  const questionErrors: Record<string, string[]> = {};

  if (!exam.title.trim()) {
    blockingErrors.push("Exam title is required.");
  }

  if (!Number.isFinite(exam.durationMinutes) || exam.durationMinutes < 1) {
    blockingErrors.push("Duration must be at least 1 minute.");
  } else if (exam.durationMinutes > 600) {
    blockingErrors.push("Duration cannot exceed 600 minutes (10 hours).");
  }

  if (
    !Number.isFinite(exam.passingScorePercent) ||
    exam.passingScorePercent < 0 ||
    exam.passingScorePercent > 100
  ) {
    blockingErrors.push("Passing score must be between 0% and 100%.");
  }

  if (!exam.subject?.trim()) {
    warnings.push("Subject is not set. Adding a subject improves Grand Records filtering.");
  }

  if (exam.questions.length === 0) {
    blockingErrors.push("Add at least one question before publishing.");
  }

  exam.questions.forEach((q, idx) => {
    const errs: string[] = [];
    const label = `Q${idx + 1}`;
    if (!q.text.trim()) {
      errs.push(`${label}: Question text cannot be empty.`);
    }
    if (!Number.isFinite(q.marks) || q.marks <= 0) {
      errs.push(`${label}: Marks must be greater than 0.`);
    }
    if (q.type === "mcq") {
      const nonEmptyOptions = q.optionObjects.filter((o) => o.text.trim().length > 0);
      if (nonEmptyOptions.length < 2) {
        errs.push(`${label}: MCQ requires at least 2 non-empty options.`);
      }
      const hasValidKey =
        Boolean(q.correctOptionId) &&
        q.optionObjects.some((o) => o.id === q.correctOptionId && o.text.trim().length > 0);
      if (!hasValidKey) {
        errs.push(`${label}: Select a verified correct answer key before publishing.`);
      }
      if (q.reviewStatus === "needs_review") {
        errs.push(`${label}: Flagged as "Needs Review" — verify the question and answer key.`);
      }
    } else if (q.reviewStatus === "needs_review") {
      warnings.push(`${label} (Written): Marked "Needs Review" — confirm wording and marks.`);
    }

    if (errs.length > 0) {
      questionErrors[q.id] = errs;
      blockingErrors.push(...errs);
    }
  });

  return {
    valid: blockingErrors.length === 0,
    blockingErrors,
    warnings,
    questionErrors,
  };
}

export function validateWrittenGradeInput(
  rawValue: string | number,
  maxMarks: number
): { valid: boolean; value: number | null; error: string | null } {
  if (!Number.isFinite(maxMarks) || maxMarks < 0) {
    return { valid: false, value: null, error: "Invalid maximum marks for this question." };
  }
  const str = String(rawValue ?? "").trim();
  if (!str) {
    return { valid: false, value: null, error: "Enter awarded marks." };
  }
  const num = Number(str);
  if (!Number.isFinite(num) || Number.isNaN(num)) {
    return { valid: false, value: null, error: "Marks must be a valid number." };
  }
  if (num < 0) {
    return { valid: false, value: null, error: "Marks cannot be negative." };
  }
  if (num > maxMarks) {
    return {
      valid: false,
      value: null,
      error: `Marks cannot exceed maximum (${maxMarks}).`,
    };
  }
  return { valid: true, value: roundMarks(num), error: null };
}

/* -------------------------------------------------------------------------- */
/* Option-ID-Safe Shuffling                                                   */
/* -------------------------------------------------------------------------- */

export function deterministicShuffle<T>(items: T[], seedStr: string): T[] {
  const result = [...items];
  let seed = 2166136261;
  for (let i = 0; i < seedStr.length; i += 1) {
    seed ^= seedStr.charCodeAt(i);
    seed = Math.imul(seed, 16777619);
  }
  const rand = () => {
    seed += 0x6d2b79f5;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/**
 * Generates stable per-attempt question order and MCQ option order arrays.
 * Because MCQ answers are evaluated by stable optionId, shuffling never corrupts grading.
 */
export function buildAttemptShuffleOrders(
  questions: PortalQuestion[],
  attemptSeed: string,
  shuffleQuestions: boolean,
  shuffleOptions: boolean
): {
  questionOrder: string[];
  optionOrders: Record<string, number[]>;
} {
  const ids = questions.map((q) => q.id);
  const questionOrder = shuffleQuestions
    ? deterministicShuffle(ids, `${attemptSeed}_q`)
    : ids;

  const optionOrders: Record<string, number[]> = {};
  for (const q of questions) {
    if (q.type !== "mcq") continue;
    const indices = q.optionObjects.map((_, idx) => idx);
    optionOrders[q.id] = shuffleOptions
      ? deterministicShuffle(indices, `${attemptSeed}_opt_${q.id}`)
      : indices;
  }

  return { questionOrder, optionOrders };
}

/* -------------------------------------------------------------------------- */
/* Single Source of Truth: Two-Stage Evaluation & Grading Engine              */
/* -------------------------------------------------------------------------- */

export interface EvaluateAttemptInput {
  questions: PortalQuestion[];
  /** Preferred: stable optionId selected by the student for each MCQ questionId */
  answersByOptionId?: Record<string, string>;
  /** Backwards-compatible fallback: original unshuffled option index per MCQ questionId */
  answersByIndex?: Record<string, number>;
  /** Student's typed answers for written-response questions */
  writtenAnswers?: Record<string, string>;
  /** Persisted teacher written-response grades */
  writtenGrades?: Record<string, WrittenResponseGrade>;
  /** Exam passing percentage (0..100) */
  passingScorePercent: number;
  /** Whether the teacher has explicitly released/finalized this mixed exam */
  isExplicitlyFinalized?: boolean;
  /** Policy for MCQ-only vs mixed exams */
  releasePolicy?: "mcq_immediate_final_manual" | "auto_when_complete";
}

export function resolveSelectedOptionId(
  q: PortalQuestion,
  answersByOptionId?: Record<string, string>,
  answersByIndex?: Record<string, number>
): string | null {
  if (q.type !== "mcq") return null;
  const byId = answersByOptionId?.[q.id];
  if (typeof byId === "string" && byId.trim()) {
    return byId.trim();
  }
  const byIdx = answersByIndex?.[q.id];
  if (
    typeof byIdx === "number" &&
    Number.isInteger(byIdx) &&
    byIdx >= 0 &&
    byIdx < q.optionObjects.length
  ) {
    return q.optionObjects[byIdx].id;
  }
  return null;
}

export function isMcqSelectionCorrect(
  q: PortalQuestion,
  selectedOptionId: string | null
): boolean {
  if (q.type !== "mcq" || !selectedOptionId) return false;
  if (q.correctOptionId) {
    return selectedOptionId === q.correctOptionId;
  }
  if (
    typeof q.correctOptionIndex === "number" &&
    q.correctOptionIndex >= 0 &&
    q.correctOptionIndex < q.optionObjects.length
  ) {
    return selectedOptionId === q.optionObjects[q.correctOptionIndex].id;
  }
  return false;
}

/**
 * Pure two-stage evaluation engine shared by:
 * - Student submission (Stage 1: MCQ auto-evaluation)
 * - Teacher written-response grading (Stage 2: manual marks + finalization)
 * - Attempt Detail Ring Chart & Statistics
 * - Grand Records finalized analytics
 */
export function evaluateAttempt(input: EvaluateAttemptInput): AttemptGradingSummary {
  const normalizedQuestions = input.questions.map((q, idx) =>
    normalizeQuestionToPortal(q, idx)
  );
  const passingThreshold =
    Number.isFinite(input.passingScorePercent) && input.passingScorePercent >= 0
      ? Math.min(100, input.passingScorePercent)
      : 50;

  let mcqCount = 0;
  let writtenCount = 0;
  let mcqCorrectCount = 0;
  let mcqIncorrectCount = 0;
  let unansweredCount = 0;
  let writtenGradedCount = 0;
  let writtenPendingCount = 0;
  let mcqScore = 0;
  let mcqMaxMarks = 0;
  let writtenMarksAwarded = 0;
  let writtenMaxMarks = 0;

  for (const q of normalizedQuestions) {
    if (q.type === "mcq") {
      mcqCount += 1;
      mcqMaxMarks += q.marks;
      const selectedOptId = resolveSelectedOptionId(
        q,
        input.answersByOptionId,
        input.answersByIndex
      );
      if (!selectedOptId) {
        unansweredCount += 1;
      } else if (isMcqSelectionCorrect(q, selectedOptId)) {
        mcqCorrectCount += 1;
        mcqScore += q.marks;
      } else {
        mcqIncorrectCount += 1;
      }
    } else {
      writtenCount += 1;
      writtenMaxMarks += q.marks;
      const responseText = (input.writtenAnswers?.[q.id] ?? "").trim();
      const grade = input.writtenGrades?.[q.id];
      const hasValidGrade =
        grade &&
        grade.status === "graded" &&
        typeof grade.marksAwarded === "number" &&
        Number.isFinite(grade.marksAwarded) &&
        grade.marksAwarded >= 0 &&
        grade.marksAwarded <= q.marks;

      if (!responseText) {
        unansweredCount += 1;
      }
      if (hasValidGrade) {
        writtenGradedCount += 1;
        writtenMarksAwarded += grade.marksAwarded as number;
      } else {
        writtenPendingCount += 1;
      }
    }
  }

  mcqScore = roundMarks(mcqScore);
  mcqMaxMarks = roundMarks(mcqMaxMarks);
  writtenMarksAwarded = roundMarks(writtenMarksAwarded);
  writtenMaxMarks = roundMarks(writtenMaxMarks);

  const totalMaxMarks = roundMarks(mcqMaxMarks + writtenMaxMarks);
  const mcqPercentage = mcqMaxMarks > 0 ? roundPercent((mcqScore / mcqMaxMarks) * 100) : 0;
  const hasWrittenQuestions = writtenCount > 0;

  let gradingStatus: GradingStatus;
  let resultReleaseStatus: ResultReleaseStatus;
  let finalScore: number | null = null;
  let finalPercentage: number | null = null;
  let passed: boolean | null = null;
  let canFinalize = false;

  if (normalizedQuestions.length === 0) {
    gradingStatus = "mcq_available";
    resultReleaseStatus = "pending";
  } else if (!hasWrittenQuestions) {
    // MCQ-only exam: finalize immediately upon submission
    gradingStatus = "finalized";
    resultReleaseStatus = "released";
    finalScore = mcqScore;
    finalPercentage = mcqPercentage;
    passed = finalPercentage >= passingThreshold;
    canFinalize = false;
  } else if (writtenPendingCount > 0) {
    // Mixed exam with ungraded written responses: strictly keep final score null
    gradingStatus =
      writtenGradedCount > 0 ? "partially_graded" : "awaiting_manual_grading";
    resultReleaseStatus = "pending";
    finalScore = null;
    finalPercentage = null;
    passed = null;
    canFinalize = false;
  } else {
    // All written responses graded
    canFinalize = !input.isExplicitlyFinalized;
    const shouldFinalizeNow =
      Boolean(input.isExplicitlyFinalized) ||
      input.releasePolicy === "auto_when_complete";

    if (shouldFinalizeNow) {
      gradingStatus = "finalized";
      resultReleaseStatus = "released";
      finalScore = roundMarks(mcqScore + writtenMarksAwarded);
      finalPercentage =
        totalMaxMarks > 0 ? roundPercent((finalScore / totalMaxMarks) * 100) : 0;
      passed = finalPercentage >= passingThreshold;
      canFinalize = false;
    } else {
      // Phase 1 confirmed policy: manual teacher finalization button
      gradingStatus = "ready_for_finalization";
      resultReleaseStatus = "pending";
      finalScore = null;
      finalPercentage = null;
      passed = null;
      canFinalize = true;
    }
  }

  return {
    gradingStatus,
    resultReleaseStatus,
    hasWrittenQuestions,
    mcqCount,
    writtenCount,
    mcqCorrectCount,
    mcqIncorrectCount,
    unansweredCount,
    writtenGradedCount,
    writtenPendingCount,
    mcqScore,
    mcqMaxMarks,
    mcqPercentage,
    writtenMarksAwarded,
    writtenMaxMarks,
    totalMaxMarks,
    finalScore,
    finalPercentage,
    passed,
    passingScorePercent: passingThreshold,
    canFinalize,
  };
}

export function getGradingStatusLabel(status: GradingStatus): string {
  switch (status) {
    case "mcq_available":
      return "MCQ Result Available";
    case "awaiting_manual_grading":
      return "Awaiting Manual Grading";
    case "partially_graded":
      return "Partially Graded";
    case "ready_for_finalization":
      return "Ready for Finalization";
    case "finalized":
      return "Final Result Released";
  }
}

export function getSecuritySettingsFromExam(
  exam?: { securitySettings?: Partial<ExamSecuritySettings> | null } | null
): ExamSecuritySettings {
  const s = exam?.securitySettings;
  if (!s || typeof s !== "object") {
    return { ...DEFAULT_SECURITY_SETTINGS };
  }
  return {
    enableVoiceDetection:
      typeof s.enableVoiceDetection === "boolean" ? s.enableVoiceDetection : true,
    enableInFrameFace:
      typeof s.enableInFrameFace === "boolean" ? s.enableInFrameFace : true,
    enableFaceTurn: typeof s.enableFaceTurn === "boolean" ? s.enableFaceTurn : true,
    enableMultiplePeople:
      typeof s.enableMultiplePeople === "boolean" ? s.enableMultiplePeople : true,
    enableUnauthorizedAccess:
      typeof s.enableUnauthorizedAccess === "boolean"
        ? s.enableUnauthorizedAccess
        : true,
  };
}

export function formatDurationReadable(totalMinutes: number): string {
  const mins = Math.max(0, Math.round(totalMinutes || 0));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h === 0) return `${m} min`;
  if (m === 0) return `${h} hr${h > 1 ? "s" : ""}`;
  return `${h} hr${h > 1 ? "s" : ""} ${m} min`;
}
