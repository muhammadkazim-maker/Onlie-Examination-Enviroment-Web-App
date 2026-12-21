export const EXIT_ATTEMPT_MAX_STRIKES = 2;
export const EXIT_ATTEMPT_DEBOUNCE_MS = 1500;
export const EXIT_TERMINATION_REASON_CODE = "exam_exit_master_violation";
export const EXIT_TERMINATED_MESSAGE =
  "Exam Terminated — 2nd attempt to close or exit the examination";

export function getExitAttemptStorageKey(
  examId: string,
  attemptId: string
): string {
  return `examExitStrikes_${examId}_${attemptId}`;
}

export function readStoredExitAttemptStrikes(
  examId: string,
  attemptId: string
): number {
  if (typeof window === "undefined") return 0;
  try {
    const raw = window.localStorage.getItem(
      getExitAttemptStorageKey(examId, attemptId)
    );
    const parsed = raw ? Number.parseInt(raw, 10) : 0;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

export function writeStoredExitAttemptStrikes(
  examId: string,
  attemptId: string,
  strikes: number
): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      getExitAttemptStorageKey(examId, attemptId),
      String(Math.max(0, Math.floor(strikes)))
    );
  } catch {
    // Ignore storage quota or private-browsing errors
  }
}

export function clearStoredExitAttemptStrikes(
  examId: string,
  attemptId: string
): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(getExitAttemptStorageKey(examId, attemptId));
  } catch {
    // Ignore storage access errors
  }
}

export interface ExitAttemptEvaluation {
  nextStrikes: number;
  isFinalWarning: boolean;
  isTerminated: boolean;
  strikeLabel: string;
}

export function evaluateExitAttemptStrike(
  previousStrikes: number
): ExitAttemptEvaluation {
  const safePrev =
    Number.isFinite(previousStrikes) && previousStrikes > 0
      ? Math.floor(previousStrikes)
      : 0;
  const nextStrikes = Math.min(EXIT_ATTEMPT_MAX_STRIKES, safePrev + 1);
  const isTerminated = nextStrikes >= EXIT_ATTEMPT_MAX_STRIKES;
  return {
    nextStrikes,
    isFinalWarning: !isTerminated,
    isTerminated,
    strikeLabel: isTerminated
      ? `Strike ${EXIT_ATTEMPT_MAX_STRIKES} of ${EXIT_ATTEMPT_MAX_STRIKES} — Exam Terminated`
      : `Strike ${nextStrikes} of ${EXIT_ATTEMPT_MAX_STRIKES} — Final Warning`,
  };
}

export interface AnswerableQuestionShape {
  id: string;
  type?: string;
}

export function isQuestionAnswered(
  question: AnswerableQuestionShape | null | undefined,
  mcqAnswers: Record<string, number>,
  writtenAnswers: Record<string, string>
): boolean {
  if (!question) return false;
  if (question.type === "written") {
    return (writtenAnswers[question.id] ?? "").trim().length > 0;
  }
  return mcqAnswers[question.id] !== undefined;
}

export function shouldLockQuestionOnLeave(
  question: AnswerableQuestionShape | null | undefined,
  mcqAnswers: Record<string, number>,
  writtenAnswers: Record<string, string>
): boolean {
  return isQuestionAnswered(question, mcqAnswers, writtenAnswers);
}

export function addLockedQuestionId(
  currentLockedIds: ReadonlyArray<string>,
  questionId: string
): string[] {
  if (!questionId || currentLockedIds.includes(questionId)) {
    return Array.isArray(currentLockedIds)
      ? [...currentLockedIds]
      : Array.from(currentLockedIds);
  }
  return [...currentLockedIds, questionId];
}

export function isElementInsideHelpSupport(target: EventTarget | null): boolean {
  if (!target || typeof Element === "undefined") return false;
  if (!(target instanceof Element)) return false;
  return Boolean(target.closest('[data-help-support="true"]'));
}
