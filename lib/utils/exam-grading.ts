/**
 * Canonical MCQ-only exam classification, deterministic grading, and stuck-attempt
 * reconciliation helpers shared by server APIs, submission paths, and client views.
 *
 * Zero external dependencies — safe for Cloudflare Workers, Node.js, and browsers.
 */

export interface GradableOptionLike {
  id?: string | null;
  text?: string | null;
}

export interface GradableQuestionLike {
  id?: string | null;
  type?: string | null;
  marks?: number | null;
  options?: unknown;
  optionObjects?: GradableOptionLike[] | null;
  correctOptionId?: string | null;
  correctOptionIndex?: number | null;
  correctOptionLetter?: string | null;
  correctAnswerText?: string | null;
}

export interface ExamCompositionSummary {
  questionCount: number;
  mcqCount: number;
  writtenCount: number;
  isMcqOnly: boolean;
}

export interface McqGradeAttemptResult {
  mcqCount: number;
  writtenCount: number;
  isMcqOnly: boolean;
  mcqCorrectCount: number;
  mcqIncorrectCount: number;
  unansweredMcqCount: number;
  mcqScore: number;
  mcqMaxMarks: number;
  mcqPercentage: number;
  passingScorePercent: number;
  passed: boolean;
  finalScore: number;
  finalPercentage: number;
  finalPassed: boolean;
  gradingStatus: "finalized" | "awaiting_manual_grading" | "mcq_available";
  resultReleaseStatus: "released" | "pending";
}

const SUBJECTIVE_TYPES = new Set([
  "written",
  "short_answer",
  "short-answer",
  "shortanswer",
  "long_answer",
  "long-answer",
  "longanswer",
  "essay",
  "descriptive",
  "subjective",
  "open_ended",
  "open-ended",
  "paragraph",
  "text",
]);

const AUTO_GRADABLE_TYPES = new Set([
  "mcq",
  "multiple_choice",
  "multiple-choice",
  "multiplechoice",
  "objective",
  "true_false",
  "true-false",
  "truefalse",
  "single_choice",
  "single-choice",
]);

function roundMarksLocal(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

function roundPercentLocal(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(Math.max(0, Math.min(100, value)) * 10) / 10;
}

function makeFallbackOptionId(questionId: string, index: number): string {
  return `${questionId}_opt_${index}`;
}

function parseLetterIndex(rawLetter: unknown): number {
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

function countSelectableOptions(question: GradableQuestionLike): number {
  if (Array.isArray(question.optionObjects) && question.optionObjects.length > 0) {
    return question.optionObjects.filter((o) => String(o?.text ?? "").trim().length > 0).length;
  }
  if (Array.isArray(question.options) && question.options.length > 0) {
    return question.options.filter((o) => String(o ?? "").trim().length > 0).length;
  }
  return 0;
}

/**
 * Returns true if the question is an objective/auto-gradable question (MCQ, objective, true/false).
 * Strictly returns false for any subjective/written question variant.
 */
export function isAutoGradableQuestion(question: GradableQuestionLike | null | undefined): boolean {
  if (!question || typeof question !== "object") return false;
  const normalizedType = typeof question.type === "string"
    ? question.type.trim().toLowerCase()
    : "";

  if (SUBJECTIVE_TYPES.has(normalizedType)) {
    return false;
  }
  if (AUTO_GRADABLE_TYPES.has(normalizedType)) {
    return true;
  }
  // Structural fallback when legacy records omit `type`: >= 2 selectable options => MCQ
  return countSelectableOptions(question) >= 2;
}

/**
 * Returns true strictly when an exam has at least one question and EVERY question
 * is auto-gradable (zero written/subjective questions).
 */
export function isMcqOnlyExam(questions: ReadonlyArray<GradableQuestionLike> | null | undefined): boolean {
  if (!Array.isArray(questions) || questions.length === 0) return false;
  return questions.every((q) => isAutoGradableQuestion(q));
}

/**
 * Computes compact composition metadata safe to store inside `_examMeta` and return
 * on egress-optimized list endpoints without shipping full question arrays.
 */
export function classifyExamComposition(
  questions: ReadonlyArray<GradableQuestionLike> | null | undefined
): ExamCompositionSummary {
  if (!Array.isArray(questions) || questions.length === 0) {
    return {
      questionCount: 0,
      mcqCount: 0,
      writtenCount: 0,
      isMcqOnly: false,
    };
  }
  let mcqCount = 0;
  let writtenCount = 0;
  for (const q of questions) {
    if (isAutoGradableQuestion(q)) mcqCount += 1;
    else writtenCount += 1;
  }
  return {
    questionCount: questions.length,
    mcqCount,
    writtenCount,
    isMcqOnly: mcqCount > 0 && writtenCount === 0,
  };
}

/**
 * Infers whether an exam is proven MCQ-only using either full questions OR compact metadata.
 */
export function isExamProvenMcqOnly(exam: {
  questions?: ReadonlyArray<GradableQuestionLike> | null;
  mcqCount?: number | null;
  writtenCount?: number | null;
  isMcqOnly?: boolean | null;
} | null | undefined): boolean {
  if (!exam) return false;
  if (Array.isArray(exam.questions) && exam.questions.length > 0) {
    return isMcqOnlyExam(exam.questions);
  }
  if (exam.isMcqOnly === true) return true;
  if (
    typeof exam.writtenCount === "number" &&
    exam.writtenCount === 0 &&
    typeof exam.mcqCount === "number" &&
    exam.mcqCount > 0
  ) {
    return true;
  }
  return false;
}

function normalizeOptions(
  question: GradableQuestionLike,
  qId: string
): Array<{ id: string; text: string }> {
  if (Array.isArray(question.optionObjects) && question.optionObjects.length > 0) {
    return question.optionObjects.map((opt, idx) => ({
      id: typeof opt?.id === "string" && opt.id.trim()
        ? opt.id.trim()
        : makeFallbackOptionId(qId, idx),
      text: String(opt?.text ?? "").trim(),
    }));
  }
  if (Array.isArray(question.options)) {
    return question.options.map((text, idx) => ({
      id: makeFallbackOptionId(qId, idx),
      text: String(text ?? "").trim(),
    }));
  }
  return [];
}

function resolveCorrectOption(
  options: Array<{ id: string; text: string }>,
  question: GradableQuestionLike
): string | null {
  if (options.length === 0) return null;
  if (typeof question.correctOptionId === "string" && question.correctOptionId.trim()) {
    const match = options.find((o) => o.id === question.correctOptionId!.trim());
    if (match) return match.id;
  }
  if (
    typeof question.correctOptionIndex === "number" &&
    Number.isInteger(question.correctOptionIndex) &&
    question.correctOptionIndex >= 0 &&
    question.correctOptionIndex < options.length
  ) {
    return options[question.correctOptionIndex].id;
  }
  const letterIdx = parseLetterIndex(question.correctOptionLetter);
  if (letterIdx >= 0 && letterIdx < options.length) {
    return options[letterIdx].id;
  }
  if (typeof question.correctAnswerText === "string" && question.correctAnswerText.trim()) {
    const target = question.correctAnswerText
      .trim()
      .replace(/^\(?[A-Fa-f]\)?[\.\)\:\-]\s+/, "")
      .replace(/\s+/g, " ")
      .toLowerCase();
    const match = options.find(
      (o) => o.text.trim().replace(/\s+/g, " ").toLowerCase() === target
    );
    if (match) return match.id;
  }
  return null;
}

/**
 * Deterministic server-safe MCQ grader aligned with `lib/mcq-randomizer.ts`.
 * Prefers stable `answersByOptionId` and falls back to original unshuffled `answersByIndex`.
 */
export function gradeMcqAttempt(input: {
  questions: ReadonlyArray<GradableQuestionLike>;
  answersByOptionId?: Record<string, string> | null;
  answersByIndex?: Record<string, number> | null;
  passingScorePercent?: number | null;
}): McqGradeAttemptResult {
  const composition = classifyExamComposition(input.questions);
  const passingThreshold =
    typeof input.passingScorePercent === "number" &&
    Number.isFinite(input.passingScorePercent) &&
    input.passingScorePercent >= 0
      ? Math.min(100, input.passingScorePercent)
      : 50;

  let mcqCorrectCount = 0;
  let mcqIncorrectCount = 0;
  let unansweredMcqCount = 0;
  let mcqScore = 0;
  let mcqMaxMarks = 0;

  input.questions.forEach((question, idx) => {
    if (!isAutoGradableQuestion(question)) return;
    const qId =
      typeof question.id === "string" && question.id.trim()
        ? question.id.trim()
        : `q_${idx + 1}`;
    const rawMarks =
      typeof question.marks === "number" && Number.isFinite(question.marks) && question.marks > 0
        ? question.marks
        : 1;
    const marks = Math.max(0.5, roundMarksLocal(rawMarks));
    mcqMaxMarks += marks;

    const options = normalizeOptions(question, qId);
    const correctOptionId = resolveCorrectOption(options, question);

    const selectedById = input.answersByOptionId?.[qId];
    const selectedByIdx = input.answersByIndex?.[qId];
    let selectedOptionId: string | null = null;
    if (typeof selectedById === "string" && selectedById.trim()) {
      selectedOptionId = selectedById.trim();
    } else if (
      typeof selectedByIdx === "number" &&
      Number.isInteger(selectedByIdx) &&
      selectedByIdx >= 0 &&
      selectedByIdx < options.length
    ) {
      selectedOptionId = options[selectedByIdx].id;
    }

    if (!selectedOptionId) {
      unansweredMcqCount += 1;
    } else if (correctOptionId && selectedOptionId === correctOptionId) {
      mcqCorrectCount += 1;
      mcqScore += marks;
    } else {
      mcqIncorrectCount += 1;
    }
  });

  mcqScore = roundMarksLocal(mcqScore);
  mcqMaxMarks = roundMarksLocal(mcqMaxMarks);
  const mcqPercentage = mcqMaxMarks > 0 ? roundPercentLocal((mcqScore / mcqMaxMarks) * 100) : 0;
  const passed = mcqPercentage >= passingThreshold;

  if (composition.questionCount === 0) {
    return {
      ...composition,
      mcqCorrectCount,
      mcqIncorrectCount,
      unansweredMcqCount,
      mcqScore,
      mcqMaxMarks,
      mcqPercentage,
      passingScorePercent: passingThreshold,
      passed: false,
      finalScore: mcqScore,
      finalPercentage: mcqPercentage,
      finalPassed: false,
      gradingStatus: "mcq_available",
      resultReleaseStatus: "pending",
    };
  }

  return {
    ...composition,
    mcqCorrectCount,
    mcqIncorrectCount,
    unansweredMcqCount,
    mcqScore,
    mcqMaxMarks,
    mcqPercentage,
    passingScorePercent: passingThreshold,
    passed: composition.isMcqOnly ? passed : false,
    finalScore: mcqScore,
    finalPercentage: mcqPercentage,
    finalPassed: composition.isMcqOnly ? passed : false,
    gradingStatus: composition.isMcqOnly ? "finalized" : "awaiting_manual_grading",
    resultReleaseStatus: composition.isMcqOnly ? "released" : "pending",
  };
}

/**
 * Returns true when an existing completed attempt belongs to a proven MCQ-only exam,
 * has NO manually edited written grades, and is still stuck outside finalized status.
 * Safe to pass into background auto-healing without overwriting teacher edits.
 */
export function shouldAutoHealMcqAttempt(
  attempt: {
    status?: string | null;
    gradingStatus?: string | null;
    resultReleaseStatus?: string | null;
    finalScore?: number | null;
    finalPercentage?: number | null;
    writtenGrades?: Record<string, unknown> | null;
    writtenMarksAwarded?: number | null;
  },
  examMeta: {
    questions?: ReadonlyArray<GradableQuestionLike> | null;
    mcqCount?: number | null;
    writtenCount?: number | null;
    isMcqOnly?: boolean | null;
  }
): boolean {
  if (!attempt || attempt.status === "in_progress" || !attempt.status) {
    return false;
  }
  if (!isExamProvenMcqOnly(examMeta)) {
    return false;
  }
  // Never overwrite attempts that carry any teacher-entered written grade
  const hasWrittenGradesObj =
    attempt.writtenGrades !== null &&
    attempt.writtenGrades !== undefined &&
    typeof attempt.writtenGrades === "object" &&
    Object.keys(attempt.writtenGrades).length > 0;
  if (hasWrittenGradesObj || (typeof attempt.writtenMarksAwarded === "number" && attempt.writtenMarksAwarded > 0)) {
    return false;
  }
  const missingFinal =
    attempt.gradingStatus !== "finalized" ||
    attempt.resultReleaseStatus !== "released" ||
    typeof attempt.finalScore !== "number" ||
    typeof attempt.finalPercentage !== "number";

  return missingFinal;
}

/**
 * Returns true when an attempt truly belongs in "Awaiting Grading" queues/counters.
 * Completed MCQ-only attempts are NEVER awaiting grading (even if terminated).
 */
export function isAttemptAwaitingGrading(
  attempt: {
    status?: string | null;
    gradingStatus?: string | null;
  },
  examMeta?: {
    questions?: ReadonlyArray<GradableQuestionLike> | null;
    mcqCount?: number | null;
    writtenCount?: number | null;
    isMcqOnly?: boolean | null;
  } | null
): boolean {
  if (!attempt || !attempt.status || attempt.status === "in_progress") {
    return false;
  }
  if (attempt.gradingStatus === "finalized") {
    return false;
  }
  if (examMeta && isExamProvenMcqOnly(examMeta)) {
    return false;
  }
  return true;
}
