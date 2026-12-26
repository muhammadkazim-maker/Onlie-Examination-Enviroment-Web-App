import {
  isMcqSelectionCorrect,
  normalizeQuestionToPortal,
  resolveSelectedOptionId,
} from "@/lib/exam-grading";
import type { ExamQuestion } from "@/types/exam";
import type { PortalQuestion, WrittenResponseGrade } from "@/types/teacher-portal";

export interface QuestionOptionDistributionItem {
  optionId: string;
  optionIndex: number;
  optionLabel: string;
  optionText: string;
  count: number;
  percentage: number;
  isCorrect: boolean;
}

export interface ServerQuestionAnalyticsItem {
  questionId: string;
  orderNumber: number;
  type: "mcq" | "written";
  label: string;
  text: string;
  maxMarks: number;
  totalSubmittedAttempts: number;
  answeredCount: number;
  unansweredCount: number;
  correctCount: number;
  wrongCount: number;
  correctOrGradedCount: number;
  accuracyPercent: number | null;
  averageMarks: number | null;
  pendingCount: number;
  optionDistribution?: QuestionOptionDistributionItem[];
}

export interface ServerAttemptAnswersInput {
  attemptId: string;
  status: string;
  rawAnswers: Record<string, unknown> | null | undefined;
}

const FINISHED_STATUSES = new Set([
  "submitted",
  "graded",
  "terminated",
  "terminated_violation",
  "auto_submitted",
  "completed",
]);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function optionIndexToLabel(idx: number): string {
  if (idx >= 0 && idx < 26) {
    return String.fromCharCode(65 + idx);
  }
  return `O${idx + 1}`;
}

function compactPreview(text: string | null | undefined, maxLen: number): string {
  const cleaned = (text ?? "").replace(/\s+/g, " ").trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1)}…`;
}

export function isFinishedAttemptStatus(status: string | null | undefined): boolean {
  if (!status) return false;
  return FINISHED_STATUSES.has(status.trim().toLowerCase());
}

/**
 * Extracts normalized MCQ/written answer structures from a raw Supabase `attempts.answers` JSONB object
 * strictly on the server so raw JSONB is NEVER serialized over the wire to Teacher/Admin browsers.
 */
function extractAnswersFromRaw(rawAnswers: Record<string, unknown> | null | undefined): {
  answersByIndex: Record<string, number>;
  answersByOptionId?: Record<string, string>;
  writtenAnswers?: Record<string, string>;
  writtenGrades?: Record<string, WrittenResponseGrade>;
} {
  const answersByIndex: Record<string, number> = {};
  if (!isPlainObject(rawAnswers)) {
    return { answersByIndex };
  }

  for (const [k, v] of Object.entries(rawAnswers)) {
    if (k === "_meta") continue;
    if (typeof v === "number" && Number.isFinite(v)) {
      answersByIndex[k] = v;
    } else if (typeof v === "string" && /^\d+$/.test(v.trim())) {
      answersByIndex[k] = Number(v.trim());
    }
  }

  const meta = isPlainObject(rawAnswers._meta) ? rawAnswers._meta : null;
  const answersByOptionId =
    meta && isPlainObject(meta.answersByOptionId)
      ? (meta.answersByOptionId as Record<string, string>)
      : undefined;
  const writtenAnswers =
    meta && isPlainObject(meta.writtenAnswers)
      ? (meta.writtenAnswers as Record<string, string>)
      : undefined;
  const writtenGrades =
    meta && isPlainObject(meta.writtenGrades)
      ? (meta.writtenGrades as Record<string, WrittenResponseGrade>)
      : undefined;

  return {
    answersByIndex,
    answersByOptionId,
    writtenAnswers,
    writtenGrades,
  };
}

/**
 * Pure, server-side per-question breakdown calculator (egress-locked).
 * Computes answered counts, correct/wrong counts, accuracy %, average marks, pending counts,
 * and A/B/C/D option distributions across all finished attempts for an examination.
 */
export function computeServerQuestionAnalytics(params: {
  questions: Array<ExamQuestion | PortalQuestion>;
  attemptAnswers: ServerAttemptAnswersInput[];
}): ServerQuestionAnalyticsItem[] {
  const normalizedQuestions: PortalQuestion[] = (params.questions ?? []).map(
    (q, idx) => normalizeQuestionToPortal(q, idx)
  );
  if (normalizedQuestions.length === 0) return [];

  const finishedInputs = (params.attemptAnswers ?? []).filter((a) =>
    isFinishedAttemptStatus(a.status)
  );
  const parsedAttempts = finishedInputs.map((a) =>
    extractAnswersFromRaw(a.rawAnswers)
  );
  const totalSubmittedAttempts = parsedAttempts.length;

  return normalizedQuestions.map((q, idx) => {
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
      for (const opt of options) {
        optionCounts.set(opt.id, 0);
      }

      let answeredCount = 0;
      let correctCount = 0;

      for (const parsed of parsedAttempts) {
        const selectedId = resolveSelectedOptionId(
          q,
          parsed.answersByOptionId,
          parsed.answersByIndex
        );
        if (selectedId) {
          answeredCount += 1;
          optionCounts.set(selectedId, (optionCounts.get(selectedId) ?? 0) + 1);
          if (isMcqSelectionCorrect(q, selectedId)) {
            correctCount += 1;
          }
        }
      }

      const unansweredCount = Math.max(0, totalSubmittedAttempts - answeredCount);
      const wrongCount = Math.max(0, answeredCount - correctCount);
      const optionDistribution: QuestionOptionDistributionItem[] = options.map(
        (opt, optIdx) => {
          const count = optionCounts.get(opt.id) ?? 0;
          const pct =
            totalSubmittedAttempts > 0
              ? round1((count / totalSubmittedAttempts) * 100)
              : 0;
          return {
            optionId: opt.id,
            optionIndex: optIdx,
            optionLabel: optionIndexToLabel(optIdx),
            optionText: compactPreview(opt.text, 60),
            count,
            percentage: pct,
            isCorrect: Boolean(q.correctOptionId && opt.id === q.correctOptionId),
          };
        }
      );

      return {
        questionId: q.id,
        orderNumber: idx + 1,
        type: "mcq",
        label: `Q${idx + 1}`,
        text: compactPreview(q.text, 160),
        maxMarks,
        totalSubmittedAttempts,
        answeredCount,
        unansweredCount,
        correctCount,
        wrongCount,
        correctOrGradedCount: correctCount,
        accuracyPercent:
          totalSubmittedAttempts > 0
            ? round1((correctCount / totalSubmittedAttempts) * 100)
            : null,
        averageMarks:
          totalSubmittedAttempts > 0
            ? round1((correctCount * maxMarks) / totalSubmittedAttempts)
            : null,
        pendingCount: 0,
        optionDistribution,
      };
    }

    // Written question aggregation
    let answeredCount = 0;
    let gradedCount = 0;
    let pendingCount = 0;
    let marksSum = 0;

    for (const parsed of parsedAttempts) {
      const responseText = (parsed.writtenAnswers?.[q.id] ?? "").trim();
      if (responseText.length > 0) {
        answeredCount += 1;
      }
      const wg = parsed.writtenGrades?.[q.id];
      if (wg && wg.status === "graded" && typeof wg.marksAwarded === "number") {
        gradedCount += 1;
        marksSum += wg.marksAwarded;
      } else {
        pendingCount += 1;
      }
    }

    const unansweredCount = Math.max(0, totalSubmittedAttempts - answeredCount);
    const avgMarks = gradedCount > 0 ? marksSum / gradedCount : null;

    return {
      questionId: q.id,
      orderNumber: idx + 1,
      type: "written",
      label: `Q${idx + 1}`,
      text: compactPreview(q.text, 160),
      maxMarks,
      totalSubmittedAttempts,
      answeredCount,
      unansweredCount,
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
  });
}
