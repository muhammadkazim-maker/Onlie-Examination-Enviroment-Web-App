import type {
  AttemptGradingSummary,
  ExamOptionItem,
  ExamReminderSettings,
  ExamSecuritySettings,
  GradingStatus,
  PortalQuestion,
  ResultReleaseStatus,
  WrittenResponseGrade,
} from "@/types/teacher-portal";
import {
  DEFAULT_REMINDER_SETTINGS,
  DEFAULT_SECURITY_SETTINGS,
} from "@/types/teacher-portal";
import type { ExamQuestion } from "@/types/exam";
import {
  normalizeSharedContextFields,
  partitionIntoAtomicBlocks,
} from "@/lib/utils/shared-context";
import { isAutoGradableQuestion } from "@/lib/utils/exam-grading";

/* -------------------------------------------------------------------------- */
/* Option & Question Normalization Helpers                                    */
/* -------------------------------------------------------------------------- */

export function makeStableOptionId(questionId: string, index: number): string {
  return `${questionId}_opt_${index}`;
}

export function sanitizeOptionTexts(rawOptions: unknown): string[] {
  if (!Array.isArray(rawOptions)) return [];
  return rawOptions
    .map((o) =>
      String(o ?? "")
        .replace(/\s+/g, " ")
        .trim()
    )
    .filter((s) => s.length > 0);
}

/**
 * Hard structural classification guardrail:
 * - >= 2 non-empty selectable options -> ALWAYS "mcq"
 * - < 2 non-empty selectable options  -> ALWAYS "written"
 */
export function enforceStrictQuestionType(cleanOptions: string[]): "mcq" | "written" {
  return cleanOptions.length >= 2 ? "mcq" : "written";
}

export function parseOptionLetterToIndex(rawLetter: unknown): number {
  if (typeof rawLetter !== "string") return -1;
  const cleaned = rawLetter
    .trim()
    .replace(/^option\s+/i, "")
    .replace(/[^a-zA-Z]/g, "")
    .toUpperCase();
  if (cleaned.length !== 1) return -1;
  const code = cleaned.charCodeAt(0) - 65;
  return code >= 0 && code <= 5 ? code : -1;
}

/**
 * Bulletproof multi-fallback resolver mapping Gemini/PDF answer hints to an exact option ID.
 * Priority:
 *  1) Valid integer correctOptionIndex
 *  2) Valid correctOptionLetter (e.g. "B", "(b)", "B.")
 *  3) Exact trimmed case-insensitive option text match
 */
export function resolveCorrectOptionId(
  optionObjects: ExamOptionItem[],
  hints: {
    correctOptionId?: string | null;
    correctOptionIndex?: number | null;
    correctOptionLetter?: string | null;
    correctAnswerText?: string | null;
  }
): { correctOptionId: string | null; correctOptionIndex: number } {
  if (!Array.isArray(optionObjects) || optionObjects.length === 0) {
    return { correctOptionId: null, correctOptionIndex: -1 };
  }

  // 0) Existing valid matching ID
  if (typeof hints.correctOptionId === "string" && hints.correctOptionId.trim()) {
    const idIdx = optionObjects.findIndex((o) => o.id === hints.correctOptionId!.trim());
    if (idIdx >= 0) {
      return { correctOptionId: optionObjects[idIdx].id, correctOptionIndex: idIdx };
    }
  }

  // 1) Valid integer index
  if (
    typeof hints.correctOptionIndex === "number" &&
    Number.isInteger(hints.correctOptionIndex) &&
    hints.correctOptionIndex >= 0 &&
    hints.correctOptionIndex < optionObjects.length
  ) {
    return {
      correctOptionId: optionObjects[hints.correctOptionIndex].id,
      correctOptionIndex: hints.correctOptionIndex,
    };
  }

  // 2) Valid option letter (strips punctuation like "(b)", "B.", "b)")
  const letterIdx = parseOptionLetterToIndex(hints.correctOptionLetter);
  if (letterIdx >= 0 && letterIdx < optionObjects.length) {
    return {
      correctOptionId: optionObjects[letterIdx].id,
      correctOptionIndex: letterIdx,
    };
  }

  // 3) Trimmed case-insensitive option text match
  if (typeof hints.correctAnswerText === "string" && hints.correctAnswerText.trim()) {
    const target = hints.correctAnswerText
      .trim()
      .replace(/^\(?[A-Fa-f]\)?[\.\)\:\-]\s+/, "")
      .replace(/\s+/g, " ")
      .toLowerCase();
    const textIdx = optionObjects.findIndex(
      (o) => o.text.trim().replace(/\s+/g, " ").toLowerCase() === target
    );
    if (textIdx >= 0) {
      return { correctOptionId: optionObjects[textIdx].id, correctOptionIndex: textIdx };
    }
  }

  return { correctOptionId: null, correctOptionIndex: -1 };
}

export function normalizeQuestionToPortal(
  q: ExamQuestion &
    Partial<PortalQuestion> & {
      correctOptionLetter?: string | null;
      correctAnswerText?: string | null;
    },
  index: number
): PortalQuestion {
  const id = q.id?.trim() || `q_${index + 1}`;
  const rawType = isAutoGradableQuestion(q) ? "mcq" : "written";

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
    const resolved = resolveCorrectOptionId(optionObjects, {
      correctOptionId: q.correctOptionId,
      correctOptionIndex: q.correctOptionIndex,
      correctOptionLetter: q.correctOptionLetter,
      correctAnswerText: q.correctAnswerText,
    });
    correctOptionId = resolved.correctOptionId;
    correctOptionIndex = resolved.correctOptionIndex;
  }

  const rawMarks = typeof q.marks === "number" && Number.isFinite(q.marks) ? q.marks : 1;
  const marks = Math.max(0.5, roundMarks(rawMarks));

  const answerSource: PortalQuestion["answerSource"] =
    rawType === "mcq"
      ? q.answerSource === "pdf_key" ||
        q.answerSource === "ai_solved" ||
        q.answerSource === "manual"
        ? q.answerSource
        : correctOptionId
          ? "manual"
          : undefined
      : undefined;

  // Never flag a valid AI-solved MCQ as needs_review merely because it lacked a printed key
  const explicitNeedsReview = q.needsReview === true;
  const reviewStatus: "verified" | "needs_review" =
    rawType === "mcq"
      ? !correctOptionId || optionObjects.length < 2
        ? "needs_review"
        : explicitNeedsReview
          ? "needs_review"
          : q.reviewStatus === "needs_review" && answerSource !== "ai_solved" && answerSource !== "pdf_key"
            ? "needs_review"
            : "verified"
      : q.reviewStatus === "needs_review" && explicitNeedsReview
        ? "needs_review"
        : "verified";

  const sharedFields = normalizeSharedContextFields({
    sharedContext: q.sharedContext,
    contextTitle: q.contextTitle,
    contextGroupId: q.contextGroupId,
  });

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
    answerSource,
    needsReview: explicitNeedsReview,
    sourcePage: q.sourcePage,
    ...sharedFields,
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
        errs.push(`${label}: Select a valid correct answer option before publishing.`);
      } else if (q.reviewStatus === "needs_review" && q.needsReview === true) {
        warnings.push(`${label} (MCQ): Flagged as ambiguous in PDF — double-check the selected option.`);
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
 * STRICT TWO-PHASE RULE:
 *  - Phase 1: All MCQs (shuffled independently when shuffleQuestions=true)
 *  - Phase 2: All Written Questions (shuffled independently when shuffleQuestions=true)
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
  const mcqItems = questions.filter((q) => q.type !== "written");
  const writtenItems = questions.filter((q) => q.type === "written");
  const orderedMcqIds = shuffleQuestions
    ? deterministicShuffle(
        partitionIntoAtomicBlocks(mcqItems),
        `${attemptSeed}_q_mcq`
      )
        .flat()
        .map((q) => q.id)
    : mcqItems.map((q) => q.id);
  const orderedWrittenIds = shuffleQuestions
    ? deterministicShuffle(
        partitionIntoAtomicBlocks(writtenItems),
        `${attemptSeed}_q_written`
      )
        .flat()
        .map((q) => q.id)
    : writtenItems.map((q) => q.id);
  const questionOrder = [...orderedMcqIds, ...orderedWrittenIds];

  const optionOrders: Record<string, number[]> = {};
  for (const q of questions) {
    if (q.type === "written") continue;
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
  let unansweredMcqCount = 0;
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
        unansweredMcqCount += 1;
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
    unansweredMcqCount,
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
  exam?: {
    securitySettings?:
      | (Partial<ExamSecuritySettings> & {
          voiceViolationDetection?: boolean;
          voiceMonitoring?: boolean;
        })
      | null;
  } | null
): ExamSecuritySettings {
  const s = exam?.securitySettings;
  if (!s || typeof s !== "object") {
    return { ...DEFAULT_SECURITY_SETTINGS };
  }
  const resolvedVoice =
    typeof s.enableVoiceDetection === "boolean"
      ? s.enableVoiceDetection
      : typeof s.voiceViolationDetection === "boolean"
        ? s.voiceViolationDetection
        : typeof s.voiceMonitoring === "boolean"
          ? s.voiceMonitoring
          : true;
  return {
    enableVoiceDetection: resolvedVoice,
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

/**
 * Pure per-exam reminder settings resolver.
 * Guarantees 100% backward compatibility: every existing/legacy exam with missing
 * or partial `reminderSettings` automatically defaults ALL reminders to `true` (active).
 */
export function resolveExamReminderSettings(
  exam?: {
    reminderSettings?: Partial<ExamReminderSettings> | null;
  } | null
): ExamReminderSettings {
  const r = exam?.reminderSettings;
  if (!r || typeof r !== "object") {
    return { ...DEFAULT_REMINDER_SETTINGS };
  }
  return {
    enableReminders:
      typeof r.enableReminders === "boolean" ? r.enableReminders : true,
    lightingReminder:
      typeof r.lightingReminder === "boolean" ? r.lightingReminder : true,
    headTurnReminder:
      typeof r.headTurnReminder === "boolean" ? r.headTurnReminder : true,
    frameCenterReminder:
      typeof r.frameCenterReminder === "boolean" ? r.frameCenterReminder : true,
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
