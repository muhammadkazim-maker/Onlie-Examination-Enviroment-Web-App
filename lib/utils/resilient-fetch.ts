/**
 * Zero-dependency resilient fetch helper compatible with browsers and Cloudflare Workers.
 *
 * Strictly retries safe read methods (GET / HEAD) on transient network errors,
 * timeouts, and transient upstream statuses (408, 429, 502, 503, 504).
 * Never retries mutations (POST / PUT / PATCH / DELETE) or client/auth errors (400/401/403/404).
 */

export interface ResilientFetchOptions extends RequestInit {
  /** Per-attempt timeout in milliseconds. Defaults to 20000ms. */
  timeoutMs?: number;
  /** Number of automatic retries for GET/HEAD requests. Defaults to 2. */
  retries?: number;
  /** Backoff delays in milliseconds between retries. Defaults to [400, 1000]. */
  retryDelaysMs?: number[];
}

export const TRANSIENT_HTTP_STATUSES = new Set<number>([408, 429, 502, 503, 504]);
const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_RETRY_DELAYS_MS = [400, 1000];
const DEFAULT_MAX_RETRIES = 2;

function getRequestMethod(input: RequestInfo | URL, init?: RequestInit): string {
  if (init?.method) return init.method.toUpperCase();
  if (typeof Request !== "undefined" && input instanceof Request && input.method) {
    return input.method.toUpperCase();
  }
  return "GET";
}

export function isRetryableMethod(method: string): boolean {
  const upper = method.toUpperCase();
  return upper === "GET" || upper === "HEAD";
}

export function isTransientHttpStatus(status: number): boolean {
  return TRANSIENT_HTTP_STATUSES.has(status);
}

/**
 * Returns true when an error came from an intentional caller AbortController abort
 * (as opposed to an internal timeout or transient network failure).
 */
export function isIntentionalAbortError(
  err: unknown,
  callerSignal?: AbortSignal | null
): boolean {
  if (callerSignal?.aborted) return true;
  if (!err || typeof err !== "object") return false;
  const name = "name" in err ? String((err as { name?: unknown }).name ?? "") : "";
  return name === "AbortError" && !callerSignal;
}

function isRetryableNetworkOrTimeoutError(
  err: unknown,
  callerSignal?: AbortSignal | null,
  didTimeout = false
): boolean {
  // Never retry if caller explicitly aborted the request
  if (callerSignal?.aborted) return false;
  if (didTimeout) return true;
  if (!err || typeof err !== "object") return false;

  const name = "name" in err ? String((err as { name?: unknown }).name ?? "") : "";
  const message =
    "message" in err ? String((err as { message?: unknown }).message ?? "") : "";

  if (name === "TimeoutError") return true;
  if (name === "AbortError") {
    // Only retry AbortError when no caller signal existed and it looks like a timeout
    return !callerSignal && /timeout|timed out/i.test(message);
  }
  // Standard Fetch API network failures surface as TypeError (e.g. Failed to fetch, Load failed, NetworkError)
  if (name === "TypeError") return true;
  if (/failed to fetch|networkerror|load failed|fetch failed|econnreset|socket hang up/i.test(message)) {
    return true;
  }
  return false;
}

function sleep(ms: number, signal?: AbortSignal | null): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? createAbortError());
      return;
    }
    const timer = setTimeout(() => {
      if (signal && onAbort) {
        signal.removeEventListener("abort", onAbort);
      }
      resolve();
    }, ms);
    const onAbort = signal
      ? () => {
          clearTimeout(timer);
          reject(signal.reason ?? createAbortError());
        }
      : null;
    if (signal && onAbort) {
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

function createAbortError(message = "The operation was aborted."): Error {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

function createTimeoutError(timeoutMs: number): Error {
  const err = new Error(`Request timed out after ${timeoutMs}ms.`);
  err.name = "TimeoutError";
  return err;
}

export async function resilientFetch(
  input: RequestInfo | URL,
  init: ResilientFetchOptions = {}
): Promise<Response> {
  const {
    timeoutMs = DEFAULT_TIMEOUT_MS,
    retries,
    retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
    signal: callerSignal,
    ...restInit
  } = init;

  const method = getRequestMethod(input, restInit);
  const maxRetries = isRetryableMethod(method)
    ? Math.max(0, retries ?? DEFAULT_MAX_RETRIES)
    : 0;

  let lastError: unknown = null;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (callerSignal?.aborted) {
      throw callerSignal.reason ?? createAbortError();
    }

    const attemptController = new AbortController();
    let didTimeout = false;

    const onCallerAbort = () => {
      attemptController.abort(callerSignal?.reason ?? createAbortError());
    };
    if (callerSignal) {
      callerSignal.addEventListener("abort", onCallerAbort, { once: true });
    }

    const timer =
      timeoutMs > 0 && Number.isFinite(timeoutMs)
        ? setTimeout(() => {
            didTimeout = true;
            attemptController.abort(createTimeoutError(timeoutMs));
          }, timeoutMs)
        : null;

    try {
      const response = await fetch(input, {
        ...restInit,
        signal: attemptController.signal,
      });

      if (
        attempt < maxRetries &&
        isRetryableMethod(method) &&
        isTransientHttpStatus(response.status)
      ) {
        // Release body stream if possible before retrying so Workers do not leak connections
        try {
          await response.body?.cancel();
        } catch {
          // Ignore cancel errors on already-closed bodies
        }
        const delay = retryDelaysMs[attempt] ?? retryDelaysMs[retryDelaysMs.length - 1] ?? 400;
        await sleep(delay, callerSignal);
        continue;
      }

      return response;
    } catch (err) {
      // Immediately surface caller-initiated aborts without retrying
      if (callerSignal?.aborted) {
        throw callerSignal.reason ?? createAbortError();
      }
      if (didTimeout) {
        lastError = createTimeoutError(timeoutMs);
      } else if (isIntentionalAbortError(err, callerSignal)) {
        throw err;
      } else {
        lastError = err;
      }

      const canRetry =
        attempt < maxRetries &&
        isRetryableMethod(method) &&
        isRetryableNetworkOrTimeoutError(lastError, callerSignal, didTimeout);

      if (!canRetry) {
        throw lastError;
      }

      const delay = retryDelaysMs[attempt] ?? retryDelaysMs[retryDelaysMs.length - 1] ?? 400;
      await sleep(delay, callerSignal);
    } finally {
      if (timer !== null) clearTimeout(timer);
      if (callerSignal) {
        callerSignal.removeEventListener("abort", onCallerAbort);
      }
    }
  }

  throw lastError ?? new Error("Network request failed.");
}

/**
 * Formats a user-calm error message for exhausted initial read failures.
 */
export function formatResilientFetchError(
  err: unknown,
  fallback = "Unable to load data right now. Please try again."
): string {
  if (!err) return fallback;
  if (typeof err === "object" && "name" in err) {
    const name = String((err as { name?: unknown }).name ?? "");
    if (name === "TimeoutError") {
      return "The server took too long to respond. Please tap Retry.";
    }
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (/failed to fetch|load failed|networkerror|fetch failed/i.test(msg)) {
    return "Connection interrupted while loading data. Please tap Retry.";
  }
  return msg.trim() || fallback;
}
