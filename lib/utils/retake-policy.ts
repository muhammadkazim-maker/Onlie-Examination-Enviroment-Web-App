/**
 * Dual Exam Retake Policy & Terminated-Exam Resume Engine
 *
 * Deterministic, pure, zero-dependency, SSR-safe helpers shared across:
 * - Server authoritative attempt start & grading (Cloudflare Workers / Next.js API routes)
 * - Teacher & Admin exam publish/edit controls
 * - Student exam cards, details, post-termination screen, and exam room hydration
 *
 * Shared Retake Budget Formula (Authoritative):
 *   Given ordered finished attempts (ignoring Attempt #1, counting only retakes):
 *     terminationRetakesUsed = retakes started immediately after a terminated attempt
 *     completionRetakesUsed  = retakes started immediately after a completed attempt
 *     totalRetakesUsed       = terminationRetakesUsed + completionRetakesUsed
 *     overallRetakeCap       = Math.max(completionRetakesAllowed, terminationRetakesAllowed)
 *
 *   If latest finished attempt was TERMINATED:
 *     eligible iff terminationRetakesUsed < terminationRetakesAllowed
 *                  && totalRetakesUsed < overallRetakeCap
 *     remainingTerminationRetakes = Math.min(
 *       Math.max(0, terminationRetakesAllowed - terminationRetakesUsed),
 *       Math.max(0, overallRetakeCap - totalRetakesUsed)
 *     )
 *
 *   If latest finished attempt was COMPLETED (normal submission / timer expiry):
 *     eligible iff totalRetakesUsed < completionRetakesAllowed
 *     remainingCompletionRetakes = Math.max(0, completionRetakesAllowed - totalRetakesUsed)
 */

export const MAX_RETAKES_LIMIT = 20;
export const MIN_RESUMED_REMAINING_SECONDS = 60;

export type RetakeReason = "completion" | "termination";

export interface ExamRetakePolicyInput {
  completionRetakesAllowed?: number | null;
  terminationRetakesAllowed?: number | null;
  resumeFromTerminatedQuestion?: boolean | null;
  // Optional snake_case support for raw SQL row unpacking
  completion_retakes_allowed?: number | null;
  termination_retakes_allowed?: number | null;
  resume_from_terminated_question?: boolean | null;
  // Legacy backward-compatibility fields
  allowRetake?: boolean | null;
  allowRetakes?: boolean | null;
  maxAttempts?: number | null;
}

export interface ExamRetakePolicyConfig {
  completionRetakesAllowed: number;
  terminationRetakesAllowed: number;
  resumeFromTerminatedQuestion: boolean;
  overallRetakeCap: number;
  legacyUnlimited: boolean;
  /** Derived legacy compatibility fields */
  allowRetakes: boolean;
  maxAttempts: number | null;
}

export interface RetakeAttemptSnapshot {
  id: string;
  status: string;
  attemptNumber?: number | null;
  startedAt?: unknown;
  submittedAt?: unknown;
  terminatedReason?: string | null;
  terminationReason?: string | null;
  retakeReason?: RetakeReason | string | null;
  lastQuestionIndex?: number | null;
  currentQuestionIndex?: number | null;
  remainingSeconds?: number | null;
  resumedFromAttemptId?: string | null;
}

export interface RetakeEligibilityResult {
  /** True when the student has zero finished attempts and can start Attempt #1 */
  isFirstAttempt: boolean;
  /** True when the student has at least one finished attempt and is eligible to start a retake */
  canRetake: boolean;
  /** Whether the upcoming retake is a completion retake or a termination retake */
  retakeType: RetakeReason | null;
  /** Whether the latest finished attempt was terminated due to proctoring violations/strikes */
  latestFinishedAttemptWasTerminated: boolean;
  /** Retakes remaining if continuing after a normal completion (null = legacy unlimited) */
  remainingCompletionRetakes: number | null;
  /** Retakes remaining if continuing after a termination (null = legacy unlimited) */
  remainingTerminationRetakes: number | null;
  /** Retakes remaining for the student's current state (null = legacy unlimited) */
  remainingRetakesForCurrentState: number | null;
  /** Total retakes already consumed (excludes Attempt #1) */
  totalRetakesUsed: number;
  /** Retakes started after a terminated attempt */
  terminationRetakesUsed: number;
  /** Retakes started after a normally completed attempt */
  completionRetakesUsed: number;
  /** Shared overall retake cap = max(completionRetakesAllowed, terminationRetakesAllowed) */
  overallRetakeCap: number;
  /** True iff latest finished attempt was terminated, retake is allowed, and exam enables resume */
  shouldResumeFromTerminated: boolean;
  /** Attempt ID of the terminated attempt to hydrate answers/index/time from (server-verified) */
  resumeSourceAttemptId: string | null;
  /** Human-readable denial reason when !isFirstAttempt && !canRetake */
  blockedReason: string | null;
  /** Latest finished attempt id, if any */
  latestFinishedAttemptId: string | null;
}

export function clampRetakeCount(value: unknown, fallback = 0): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.min(MAX_RETAKES_LIMIT, Math.max(0, Math.floor(value)));
  }
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return Math.min(MAX_RETAKES_LIMIT, Math.max(0, Math.floor(parsed)));
    }
  }
  return Math.min(MAX_RETAKES_LIMIT, Math.max(0, Math.floor(fallback)));
}

function toSortableTimestamp(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (value && typeof value === "object" && "toMillis" in value) {
    try {
      const ms = Number((value as { toMillis: () => number }).toMillis());
      if (Number.isFinite(ms)) return ms;
    } catch {
      return 0;
    }
  }
  return 0;
}

/**
 * Determines whether a finished attempt ended due to proctoring violation/termination
 * (as opposed to normal submission or normal duration/schedule expiry).
 */
export function isAttemptTerminatedForRetake(
  attempt: Pick<RetakeAttemptSnapshot, "status" | "terminatedReason" | "terminationReason"> | null | undefined
): boolean {
  if (!attempt) return false;
  const status = String(attempt.status || "").trim().toLowerCase();
  if (status === "in_progress") return false;

  if (
    status === "terminated" ||
    status === "terminated_violation" ||
    status === "forced_submit"
  ) {
    return true;
  }

  const reason = String(
    attempt.terminationReason ?? attempt.terminatedReason ?? ""
  )
    .trim()
    .toLowerCase();

  if (!reason) {
    return false;
  }

  const looksLikeTimerExpiry =
    (reason.includes("timer") ||
      reason.includes("time expired") ||
      reason.includes("time's up") ||
      reason.includes("expiry window") ||
      reason.includes("duration expired") ||
      reason.includes("exam ended")) &&
    !reason.includes("violation") &&
    !reason.includes("strike") &&
    !reason.includes("terminat") &&
    !reason.includes("proctor") &&
    !reason.includes("cheat");

  if (looksLikeTimerExpiry) {
    return false;
  }

  if (
    reason.includes("violation") ||
    reason.includes("strike") ||
    reason.includes("terminat") ||
    reason.includes("proctor") ||
    reason.includes("disqualif") ||
    reason.includes("cheat") ||
    reason.includes("unauthorized") ||
    reason.includes("forced")
  ) {
    return true;
  }

  return false;
}

/**
 * Normalizes dual retake fields with clean backward compatibility for legacy exams:
 * - If completionRetakesAllowed or terminationRetakesAllowed is present -> use explicit dual counts.
 * - Otherwise map legacy maxAttempts / allowRetakes to BOTH completion and termination retakes.
 */
export function resolveExamRetakePolicy(
  exam: ExamRetakePolicyInput | null | undefined
): ExamRetakePolicyConfig {
  if (!exam) {
    return {
      completionRetakesAllowed: 0,
      terminationRetakesAllowed: 0,
      resumeFromTerminatedQuestion: false,
      overallRetakeCap: 0,
      legacyUnlimited: false,
      allowRetakes: false,
      maxAttempts: 1,
    };
  }

  const rawCompletion =
    exam.completionRetakesAllowed !== undefined && exam.completionRetakesAllowed !== null
      ? exam.completionRetakesAllowed
      : exam.completion_retakes_allowed;
  const rawTermination =
    exam.terminationRetakesAllowed !== undefined && exam.terminationRetakesAllowed !== null
      ? exam.terminationRetakesAllowed
      : exam.termination_retakes_allowed;
  const hasExplicitDual =
    (typeof rawCompletion === "number" && Number.isFinite(rawCompletion)) ||
    (typeof rawTermination === "number" && Number.isFinite(rawTermination));

  const resumeFromTerminatedQuestion = Boolean(
    exam.resumeFromTerminatedQuestion ?? exam.resume_from_terminated_question ?? false
  );

  if (hasExplicitDual) {
    const completionRetakesAllowed = clampRetakeCount(rawCompletion, 0);
    const terminationRetakesAllowed = clampRetakeCount(rawTermination, 0);
    const overallRetakeCap = Math.max(completionRetakesAllowed, terminationRetakesAllowed);
    return {
      completionRetakesAllowed,
      terminationRetakesAllowed,
      resumeFromTerminatedQuestion,
      overallRetakeCap,
      legacyUnlimited: false,
      allowRetakes: overallRetakeCap > 0,
      maxAttempts: 1 + overallRetakeCap,
    };
  }

  // Legacy backward compatibility: apply existing retake count to BOTH completion & termination
  if (exam.maxAttempts === null && exam.allowRetakes === true) {
    return {
      completionRetakesAllowed: MAX_RETAKES_LIMIT,
      terminationRetakesAllowed: MAX_RETAKES_LIMIT,
      resumeFromTerminatedQuestion,
      overallRetakeCap: MAX_RETAKES_LIMIT,
      legacyUnlimited: true,
      allowRetakes: true,
      maxAttempts: null,
    };
  }

  if (typeof exam.maxAttempts === "number" && Number.isFinite(exam.maxAttempts)) {
    const legacyRetakes = clampRetakeCount(Math.floor(exam.maxAttempts) - 1, 0);
    return {
      completionRetakesAllowed: legacyRetakes,
      terminationRetakesAllowed: legacyRetakes,
      resumeFromTerminatedQuestion,
      overallRetakeCap: legacyRetakes,
      legacyUnlimited: false,
      allowRetakes: legacyRetakes > 0,
      maxAttempts: 1 + legacyRetakes,
    };
  }

  if (exam.allowRetakes === true || exam.allowRetake === true) {
    return {
      completionRetakesAllowed: MAX_RETAKES_LIMIT,
      terminationRetakesAllowed: MAX_RETAKES_LIMIT,
      resumeFromTerminatedQuestion,
      overallRetakeCap: MAX_RETAKES_LIMIT,
      legacyUnlimited: true,
      allowRetakes: true,
      maxAttempts: null,
    };
  }

  return {
    completionRetakesAllowed: 0,
    terminationRetakesAllowed: 0,
    resumeFromTerminatedQuestion,
    overallRetakeCap: 0,
    legacyUnlimited: false,
    allowRetakes: false,
    maxAttempts: 1,
  };
}

/**
 * Sorts finished attempts chronologically ascending (Attempt #1 first, latest last).
 */
export function sortFinishedAttemptsChronologically<T extends RetakeAttemptSnapshot>(
  attempts: T[]
): T[] {
  return attempts
    .map((attempt, index) => ({ attempt, index }))
    .filter(({ attempt }) => attempt && String(attempt.status || "") !== "in_progress")
    .sort((a, b) => {
      const numA =
        typeof a.attempt.attemptNumber === "number" && a.attempt.attemptNumber > 0
          ? a.attempt.attemptNumber
          : null;
      const numB =
        typeof b.attempt.attemptNumber === "number" && b.attempt.attemptNumber > 0
          ? b.attempt.attemptNumber
          : null;
      if (numA !== null && numB !== null && numA !== numB) {
        return numA - numB;
      }
      const startA = toSortableTimestamp(a.attempt.startedAt);
      const startB = toSortableTimestamp(b.attempt.startedAt);
      if (startA !== startB) return startA - startB;
      const subA = toSortableTimestamp(a.attempt.submittedAt);
      const subB = toSortableTimestamp(b.attempt.submittedAt);
      if (subA !== subB) return subA - subB;
      return a.index - b.index;
    })
    .map(({ attempt }) => attempt);
}

/**
 * Pure, deterministic evaluation of student retake eligibility using the shared retake budget rule.
 */
export function evaluateRetakeEligibility(
  attempts: RetakeAttemptSnapshot[],
  policyInput: ExamRetakePolicyConfig | ExamRetakePolicyInput
): RetakeEligibilityResult {
  const policy: ExamRetakePolicyConfig =
    "overallRetakeCap" in policyInput && "legacyUnlimited" in policyInput
      ? policyInput
      : resolveExamRetakePolicy(policyInput);

  const finished = sortFinishedAttemptsChronologically(attempts);

  if (finished.length === 0) {
    return {
      isFirstAttempt: true,
      canRetake: false,
      retakeType: null,
      latestFinishedAttemptWasTerminated: false,
      remainingCompletionRetakes: policy.legacyUnlimited
        ? null
        : policy.completionRetakesAllowed,
      remainingTerminationRetakes: policy.legacyUnlimited
        ? null
        : policy.terminationRetakesAllowed,
      remainingRetakesForCurrentState: policy.legacyUnlimited
        ? null
        : policy.overallRetakeCap,
      totalRetakesUsed: 0,
      terminationRetakesUsed: 0,
      completionRetakesUsed: 0,
      overallRetakeCap: policy.overallRetakeCap,
      shouldResumeFromTerminated: false,
      resumeSourceAttemptId: null,
      blockedReason: null,
      latestFinishedAttemptId: null,
    };
  }

  // Count retakes strictly from Attempt #2 onward (ignoring initial Attempt #1 at index 0)
  let terminationRetakesUsed = 0;
  let completionRetakesUsed = 0;

  for (let i = 1; i < finished.length; i += 1) {
    const current = finished[i];
    const previous = finished[i - 1];
    const explicitReason =
      typeof current.retakeReason === "string"
        ? current.retakeReason.trim().toLowerCase()
        : "";

    if (explicitReason === "termination") {
      terminationRetakesUsed += 1;
    } else if (explicitReason === "completion") {
      completionRetakesUsed += 1;
    } else if (isAttemptTerminatedForRetake(previous)) {
      terminationRetakesUsed += 1;
    } else {
      completionRetakesUsed += 1;
    }
  }

  const totalRetakesUsed = terminationRetakesUsed + completionRetakesUsed;
  const overallRetakeCap = Math.max(
    policy.completionRetakesAllowed,
    policy.terminationRetakesAllowed
  );
  const latestFinished = finished[finished.length - 1];
  const latestFinishedWasTerminated = isAttemptTerminatedForRetake(latestFinished);

  if (policy.legacyUnlimited) {
    const retakeType: RetakeReason = latestFinishedWasTerminated
      ? "termination"
      : "completion";
    return {
      isFirstAttempt: false,
      canRetake: true,
      retakeType,
      latestFinishedAttemptWasTerminated: latestFinishedWasTerminated,
      remainingCompletionRetakes: null,
      remainingTerminationRetakes: null,
      remainingRetakesForCurrentState: null,
      totalRetakesUsed,
      terminationRetakesUsed,
      completionRetakesUsed,
      overallRetakeCap,
      shouldResumeFromTerminated:
        latestFinishedWasTerminated && policy.resumeFromTerminatedQuestion,
      resumeSourceAttemptId: latestFinishedWasTerminated ? latestFinished.id : null,
      blockedReason: null,
      latestFinishedAttemptId: latestFinished.id,
    };
  }

  const remainingCompletionRetakes = Math.max(
    0,
    policy.completionRetakesAllowed - totalRetakesUsed
  );
  const remainingTerminationRetakes = Math.min(
    Math.max(0, policy.terminationRetakesAllowed - terminationRetakesUsed),
    Math.max(0, overallRetakeCap - totalRetakesUsed)
  );

  if (latestFinishedWasTerminated) {
    const canRetake =
      terminationRetakesUsed < policy.terminationRetakesAllowed &&
      totalRetakesUsed < overallRetakeCap;
    const shouldResume = canRetake && policy.resumeFromTerminatedQuestion;

    let blockedReason: string | null = null;
    if (!canRetake) {
      if (policy.terminationRetakesAllowed <= 0) {
        blockedReason = "No retakes after termination are allowed for this exam.";
      } else if (terminationRetakesUsed >= policy.terminationRetakesAllowed) {
        blockedReason =
          "You have used all allowed retakes after termination for this exam.";
      } else {
        blockedReason =
          "You have reached the maximum number of retakes allowed for this exam.";
      }
    }

    return {
      isFirstAttempt: false,
      canRetake,
      retakeType: canRetake ? "termination" : null,
      latestFinishedAttemptWasTerminated: true,
      remainingCompletionRetakes,
      remainingTerminationRetakes,
      remainingRetakesForCurrentState: remainingTerminationRetakes,
      totalRetakesUsed,
      terminationRetakesUsed,
      completionRetakesUsed,
      overallRetakeCap,
      shouldResumeFromTerminated: shouldResume,
      resumeSourceAttemptId: shouldResume ? latestFinished.id : null,
      blockedReason,
      latestFinishedAttemptId: latestFinished.id,
    };
  }

  // Latest finished attempt was normally completed / submitted / graded
  const canRetake = totalRetakesUsed < policy.completionRetakesAllowed;
  let blockedReason: string | null = null;
  if (!canRetake) {
    if (policy.completionRetakesAllowed <= 0) {
      blockedReason = "Retakes after completion are not allowed for this exam.";
    } else {
      blockedReason =
        "You have reached the maximum number of retakes allowed for this exam.";
    }
  }

  return {
    isFirstAttempt: false,
    canRetake,
    retakeType: canRetake ? "completion" : null,
    latestFinishedAttemptWasTerminated: false,
    remainingCompletionRetakes,
    remainingTerminationRetakes,
    remainingRetakesForCurrentState: remainingCompletionRetakes,
    totalRetakesUsed,
    terminationRetakesUsed,
    completionRetakesUsed,
    overallRetakeCap,
    shouldResumeFromTerminated: false,
    resumeSourceAttemptId: null,
    blockedReason,
    latestFinishedAttemptId: latestFinished.id,
  };
}

/**
 * Resolves the remaining countdown seconds when resuming a terminated attempt.
 * - Uses saved remaining seconds if valid and positive (clamped to full exam duration).
 * - If saved remaining seconds is missing/null -> falls back to full exam duration.
 * - If saved remaining seconds <= 0 and not a timer expiry -> grants safe minimum 60s so student can continue.
 */
export function resolveResumedRemainingSeconds(
  savedRemainingSeconds: number | null | undefined,
  durationMinutes: number
): number {
  const fullDurationSec = Math.max(60, Math.round(Math.max(1, durationMinutes) * 60));
  if (typeof savedRemainingSeconds !== "number" || !Number.isFinite(savedRemainingSeconds)) {
    return fullDurationSec;
  }
  const rounded = Math.floor(savedRemainingSeconds);
  if (rounded <= 0) {
    return Math.min(fullDurationSec, MIN_RESUMED_REMAINING_SECONDS);
  }
  return Math.min(fullDurationSec, rounded);
}

/**
 * Clamps the saved 0-based question index to the valid range of questions in the exam.
 */
export function clampResumedQuestionIndex(
  savedIndex: number | null | undefined,
  questionCount: number
): number {
  if (questionCount <= 0) return 0;
  if (typeof savedIndex !== "number" || !Number.isFinite(savedIndex)) return 0;
  return Math.min(questionCount - 1, Math.max(0, Math.floor(savedIndex)));
}

/**
 * Produces human-readable summary & badge copy for Teacher/Admin/Student policy displays.
 */
export function formatRetakePolicySummary(policy: ExamRetakePolicyConfig): {
  summaryText: string;
  shortBadge: string;
} {
  if (policy.legacyUnlimited) {
    return {
      summaryText: policy.resumeFromTerminatedQuestion
        ? "Unlimited retakes allowed (resumes from terminated question after violation)."
        : "Students can retake this exam unlimited times.",
      shortBadge: "Unlimited Retakes",
    };
  }

  const c = policy.completionRetakesAllowed;
  const t = policy.terminationRetakesAllowed;

  if (c === 0 && t === 0) {
    return {
      summaryText: "1 attempt only (0 retakes after completion or termination).",
      shortBadge: "1 Attempt Only",
    };
  }

  const parts: string[] = [];
  if (c > 0) {
    parts.push(`${c} after completion`);
  } else {
    parts.push("0 after completion");
  }
  if (t > 0) {
    parts.push(`${t} after termination`);
  } else {
    parts.push("0 after termination");
  }

  const resumeNote =
    t > 0 && policy.resumeFromTerminatedQuestion
      ? " • Resumes from terminated question"
      : "";

  const shortBadge =
    c === t
      ? `Up to ${c} ${c === 1 ? "Retake" : "Retakes"}`
      : `Retakes: ${c} Comp / ${t} Term`;

  return {
    summaryText: `Shared retake cap: ${policy.overallRetakeCap} (${parts.join(", ")})${resumeNote}.`,
    shortBadge,
  };
}

/**
 * Formats the primary student CTA label based on current retake eligibility.
 */
export function formatStudentRetakeActionLabel(
  eligibility: RetakeEligibilityResult
): string {
  if (eligibility.isFirstAttempt) {
    return "Start Examination";
  }
  if (!eligibility.canRetake) {
    return "No Retakes Remaining";
  }

  const rem = eligibility.remainingRetakesForCurrentState;
  if (eligibility.retakeType === "termination") {
    const verb = eligibility.shouldResumeFromTerminated ? "Resume Exam" : "Retake Exam";
    if (rem === null) {
      return verb;
    }
    return `${verb} (${rem} Termination ${rem === 1 ? "Retake" : "Retakes"} Left)`;
  }

  if (rem === null) {
    return "Retake Exam";
  }
  return `Retake Exam (${rem} ${rem === 1 ? "Retake" : "Retakes"} Left)`;
}
