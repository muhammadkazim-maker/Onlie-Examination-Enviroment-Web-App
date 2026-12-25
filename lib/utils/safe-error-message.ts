export type SafeErrorContext = "face" | "exam" | "auth" | "general";

const CONTEXT_FALLBACK_MESSAGES: Record<SafeErrorContext, string> = {
  face: "Face verification could not be completed. Please move to a well-lit area where your face is clearly visible and try again.",
  exam: "We could not load this step right now. Please check your connection and tap Retry.",
  auth: "Unable to verify your account right now. Please check your details and try again.",
  general: "Something went wrong. Please try again in a moment.",
};

const MAX_SAFE_ERROR_LENGTH = 180;

const TECHNICAL_ERROR_PATTERN =
  /(\{|\}|https?:\/\/|gemini|google|aistudio|quota|rate[\s_-]?limit|resource_exhausted|supabase|firebase|postgres|model:|api[\s_-]?key|generativelanguage|sqlstate|pgrst|stack trace|econnrefused|enotfound|fetch failed|status\s*code\s*\d{3}|vertex)/i;

function extractRawMessage(rawError: unknown): string {
  if (typeof rawError === "string") {
    return rawError.trim();
  }
  if (rawError instanceof Error) {
    return (rawError.message || "").trim();
  }
  if (rawError && typeof rawError === "object") {
    const record = rawError as Record<string, unknown>;
    if (typeof record.message === "string" && record.message.trim()) {
      return record.message.trim();
    }
    if (typeof record.error === "string" && record.error.trim()) {
      return record.error.trim();
    }
  }
  return "";
}

/**
 * Ensures no technical payloads, stack traces, URLs, quota errors, or AI/database
 * vendor names are ever displayed to students or teachers.
 */
export function sanitizeUserError(
  rawError: unknown,
  context: SafeErrorContext = "general"
): string {
  const fallback =
    CONTEXT_FALLBACK_MESSAGES[context] ?? CONTEXT_FALLBACK_MESSAGES.general;
  const raw = extractRawMessage(rawError);

  if (!raw) {
    return fallback;
  }

  if (raw.length > MAX_SAFE_ERROR_LENGTH) {
    return fallback;
  }

  if (TECHNICAL_ERROR_PATTERN.test(raw)) {
    return fallback;
  }

  // Collapse stray control characters or newlines into single spaces
  const cleaned = raw.replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim();
  if (!cleaned || cleaned.length > MAX_SAFE_ERROR_LENGTH) {
    return fallback;
  }

  return cleaned;
}

export function isUnsafeTechnicalError(rawError: unknown): boolean {
  const raw = extractRawMessage(rawError);
  if (!raw) return false;
  return raw.length > MAX_SAFE_ERROR_LENGTH || TECHNICAL_ERROR_PATTERN.test(raw);
}
