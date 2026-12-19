"use client";

import type {
  AttemptStatus,
  ExamDoc,
  ExamQuestion,
  ViolationLogEntry,
  ViolationSeverity,
  ViolationType,
} from "@/types/exam";

/* -------------------------------------------------------------------------- */
/* 1. Resilient Retry with Exponential Backoff (3 retries: 1s, 2s, 4s)        */
/* -------------------------------------------------------------------------- */

export const DEFAULT_RETRY_DELAYS_MS = [1000, 2000, 4000] as const;

export function isTransientNetworkError(err: unknown): boolean {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return true;
  }
  const msg = (
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : typeof err === "object" && err !== null && "message" in err
          ? String((err as { message?: unknown }).message ?? "")
          : ""
  ).toLowerCase();

  // Never retry obvious client validation / auth permission errors
  if (
    msg.includes("permission denied") ||
    msg.includes("row-level security") ||
    msg.includes("invalid input syntax") ||
    msg.includes("violates foreign key") ||
    msg.includes("duplicate key") ||
    msg.includes("400") ||
    msg.includes("401") ||
    msg.includes("403") ||
    msg.includes("404")
  ) {
    return false;
  }

  return (
    msg.includes("failed to fetch") ||
    msg.includes("network") ||
    msg.includes("timeout") ||
    msg.includes("timed out") ||
    msg.includes("aborted") ||
    msg.includes("econn") ||
    msg.includes("502") ||
    msg.includes("503") ||
    msg.includes("504") ||
    msg.includes("429") ||
    msg.includes("upstream") ||
    msg.includes("load failed") ||
    msg.includes("fetch") ||
    msg.length === 0
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function withExponentialBackoff<T>(
  operation: () => Promise<T>,
  options?: {
    delaysMs?: readonly number[];
    shouldRetry?: (err: unknown) => boolean;
    onRetry?: (attempt: number, delayMs: number, err: unknown) => void;
  }
): Promise<T> {
  const delays = options?.delaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const shouldRetry = options?.shouldRetry ?? isTransientNetworkError;

  let lastError: unknown;
  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    try {
      return await operation();
    } catch (err) {
      lastError = err;
      if (attempt >= delays.length || !shouldRetry(err)) {
        throw err;
      }
      const delay = delays[attempt];
      options?.onRetry?.(attempt + 1, delay, err);
      await sleep(delay);
    }
  }
  throw lastError;
}

/* -------------------------------------------------------------------------- */
/* 2. Exam Fetch-Once Memory + sessionStorage Cache                           */
/* -------------------------------------------------------------------------- */

const EXAM_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const memoryExamCache = new Map<string, { exam: ExamDoc; cachedAt: number }>();

function examSessionKey(examId: string): string {
  return `sentelexam_exam_cache_${examId}`;
}

export function getCachedExam(examId: string): ExamDoc | null {
  if (!examId) return null;
  const now = Date.now();

  const memHit = memoryExamCache.get(examId);
  if (memHit && now - memHit.cachedAt <= EXAM_CACHE_TTL_MS) {
    return memHit.exam;
  }

  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(examSessionKey(examId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { exam?: ExamDoc; cachedAt?: number };
    if (
      parsed?.exam &&
      typeof parsed.cachedAt === "number" &&
      now - parsed.cachedAt <= EXAM_CACHE_TTL_MS
    ) {
      memoryExamCache.set(examId, {
        exam: parsed.exam,
        cachedAt: parsed.cachedAt,
      });
      return parsed.exam;
    }
  } catch {
    // Ignore storage read errors
  }
  return null;
}

export function setCachedExam(exam: ExamDoc): void {
  if (!exam?.id) return;
  const entry = { exam, cachedAt: Date.now() };
  memoryExamCache.set(exam.id, entry);
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(examSessionKey(exam.id), JSON.stringify(entry));
  } catch {
    // Ignore sessionStorage quota issues
  }
}

export function invalidateCachedExam(examId: string): void {
  if (!examId) return;
  memoryExamCache.delete(examId);
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(examSessionKey(examId));
  } catch {
    // Ignore
  }
}

/* -------------------------------------------------------------------------- */
/* 3. Persistent Offline Mutation Retry Queue (localStorage)                  */
/* -------------------------------------------------------------------------- */

export type QueuedMutation =
  | {
      id: string;
      kind: "sync_progress";
      createdAt: number;
      attemptId: string;
      updates: {
        answers?: Record<string, number>;
        currentQuestionIndex?: number;
        markedForReview?: string[];
      };
    }
  | {
      id: string;
      kind: "record_violation";
      createdAt: number;
      payload: {
        attemptId: string;
        examId: string;
        studentId: string;
        studentName: string;
        type: ViolationType;
        severity: ViolationSeverity;
        description: string;
        snapshotDataUrl?: string | null;
        incrementStrike?: boolean;
        extraAttemptFields?: Record<string, unknown>;
      };
    }
  | {
      id: string;
      kind: "finalize_attempt";
      createdAt: number;
      payload: {
        attemptId: string;
        questions: ExamQuestion[];
        answers: Record<string, number>;
        answersByOptionId?: Record<string, string>;
        writtenAnswers?: Record<string, string>;
        passingScorePercent: number;
        status: AttemptStatus;
        terminatedReason?: string;
        strikes?: number;
        faceStrikes?: number;
        audioStrikes?: number;
        deviceStrikes?: number;
        locationStrikes?: number;
        identityStrikes?: number;
        violationLog?: ViolationLogEntry[];
      };
    };

export function getOfflineQueueStorageKey(
  examId: string,
  userId: string
): string {
  return `exam_offline_queue_${examId}_${userId}`;
}

export function readOfflineQueue(
  examId: string,
  userId: string
): QueuedMutation[] {
  if (typeof window === "undefined" || !examId || !userId) return [];
  try {
    const raw = window.localStorage.getItem(
      getOfflineQueueStorageKey(examId, userId)
    );
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as QueuedMutation[]) : [];
  } catch {
    return [];
  }
}

export function writeOfflineQueue(
  examId: string,
  userId: string,
  items: QueuedMutation[]
): void {
  if (typeof window === "undefined" || !examId || !userId) return;
  const key = getOfflineQueueStorageKey(examId, userId);
  try {
    if (items.length === 0) {
      window.localStorage.removeItem(key);
    } else {
      // Cap queue size defensively so localStorage never overflows
      window.localStorage.setItem(key, JSON.stringify(items.slice(-40)));
    }
  } catch {
    // If quota exceeded (e.g. due to queued snapshots), retry saving without snapshots
    try {
      const stripped = items.slice(-25).map((item) =>
        item.kind === "record_violation"
          ? {
              ...item,
              payload: { ...item.payload, snapshotDataUrl: null },
            }
          : item
      );
      window.localStorage.setItem(key, JSON.stringify(stripped));
    } catch {
      // Ignore unrecoverable quota error
    }
  }
}

export function enqueueOfflineMutation(
  examId: string,
  userId: string,
  mutation: QueuedMutation
): QueuedMutation[] {
  const existing = readOfflineQueue(examId, userId);
  let next: QueuedMutation[];

  if (mutation.kind === "sync_progress") {
    // Coalesce multiple pending progress syncs into the latest snapshot
    next = [
      ...existing.filter((item) => item.kind !== "sync_progress"),
      mutation,
    ];
  } else if (mutation.kind === "finalize_attempt") {
    // Keep only the latest finalization payload
    next = [
      ...existing.filter((item) => item.kind !== "finalize_attempt"),
      mutation,
    ];
  } else {
    next = [...existing, mutation];
  }

  writeOfflineQueue(examId, userId, next);
  return next;
}

export function clearOfflineQueue(examId: string, userId: string): void {
  writeOfflineQueue(examId, userId, []);
}
