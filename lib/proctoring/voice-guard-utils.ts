export interface ProctoringQuestionContext {
  text: string;
  options: string[];
}

export interface ParsedSpeechCheckResult {
  isViolation: boolean;
  transcript: string;
  matchedTerms: string[];
  confidence: number;
  reason: string;
  violationReason?: string;
}

const HTML_ENTITY_MAP: Record<string, string> = {
  "&nbsp;": " ",
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&apos;": "'",
};

/**
 * Strips HTML tags and decodes common HTML entities so rich-text exam questions
 * and options never pollute keyword extraction or matching.
 */
export function stripHtmlForVoiceGuard(raw: string): string {
  if (!raw) return "";
  return raw
    .replace(/<[^>]*>/g, " ")
    .replace(/&(nbsp|amp|lt|gt|quot|#39|apos);/gi, (m) => {
      return HTML_ENTITY_MAP[m.toLowerCase()] ?? " ";
    })
    .replace(/\s+/g, " ")
    .trim();
}

function extractOptionText(opt: unknown): string {
  if (typeof opt === "string") {
    return stripHtmlForVoiceGuard(opt);
  }
  if (opt && typeof opt === "object") {
    const rec = opt as Record<string, unknown>;
    const candidate = rec.text ?? rec.label ?? rec.value ?? rec.optionText;
    if (typeof candidate === "string") {
      return stripHtmlForVoiceGuard(candidate);
    }
  }
  return "";
}

/**
 * Safely extracts ONLY the displayed question prompt and option labels for
 * Voice Guard comparison. NEVER reads or returns answer keys, rubrics, or explanations.
 */
export function extractProctoringQuestionContext(
  question: unknown
): ProctoringQuestionContext | null {
  if (!question || typeof question !== "object") {
    return null;
  }
  const rec = question as Record<string, unknown>;
  const rawText =
    typeof rec.questionText === "string" && rec.questionText.trim()
      ? rec.questionText
      : typeof rec.text === "string" && rec.text.trim()
        ? rec.text
        : typeof rec.prompt === "string" && rec.prompt.trim()
          ? rec.prompt
          : typeof rec.question === "string" && rec.question.trim()
            ? rec.question
            : "";

  const rawSharedContext =
    typeof rec.sharedContext === "string" && rec.sharedContext.trim()
      ? rec.sharedContext
      : "";
  const sharedContext = stripHtmlForVoiceGuard(rawSharedContext);
  const stemText = stripHtmlForVoiceGuard(rawText);
  const text =
    sharedContext && stemText
      ? `${sharedContext}\n${stemText}`
      : sharedContext || stemText;

  const rawOptionsSource =
    Array.isArray(rec.options) && rec.options.length > 0
      ? rec.options
      : Array.isArray(rec.optionObjects) && rec.optionObjects.length > 0
        ? rec.optionObjects
        : [];

  const options: string[] = [];
  for (const item of rawOptionsSource) {
    const cleaned = extractOptionText(item);
    if (cleaned) {
      options.push(cleaned);
    }
  }

  if (!text && options.length === 0) {
    return null;
  }

  return { text, options };
}

/**
 * Strips codec parameters (e.g. `audio/webm;codecs=opus` -> `audio/webm`).
 */
export function stripAudioMimeType(
  rawMime: string | undefined | null,
  fallback = "audio/webm"
): string {
  const safeFallback =
    (fallback || "audio/webm").split(";")[0].trim().toLowerCase() ||
    "audio/webm";
  if (!rawMime || typeof rawMime !== "string") {
    return safeFallback;
  }
  const cleaned = rawMime.split(";")[0].trim().toLowerCase();
  return cleaned || safeFallback;
}

/**
 * Extracts raw base64 audio bytes and clean codec-free MIME type from either a
 * `data:audio/...;base64,...` data URL or raw base64 string.
 */
export function stripAudioDataUrlPrefix(
  input: string,
  fallbackMime = "audio/webm"
): { mimeType: string; data: string } {
  const trimmed = input.trim();
  const match = trimmed.match(/^data:(audio\/[a-zA-Z0-9.+;=,\s-]+);base64,(.+)$/i);
  if (match) {
    return {
      mimeType: stripAudioMimeType(match[1], fallbackMime),
      data: match[2],
    };
  }
  return {
    mimeType: stripAudioMimeType(fallbackMime, "audio/webm"),
    data: trimmed,
  };
}

export function normalizeSpeechConfidence(raw: unknown, fallback = 0): number {
  const num =
    typeof raw === "number"
      ? raw
      : typeof raw === "string"
        ? Number.parseFloat(raw)
        : NaN;
  if (!Number.isFinite(num)) return fallback;
  const scaled = num > 1 ? num / 100 : num;
  return Math.max(0, Math.min(1, Number(scaled.toFixed(3))));
}

/**
 * Strips optional markdown code fences before JSON.parse and normalizes fields
 * returned by `/api/proctoring/check-speech`.
 */
export function parseSpeechCheckJson(rawText: string): ParsedSpeechCheckResult {
  const cleaned = (rawText || "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  const parsed = JSON.parse(cleaned) as {
    isViolation?: unknown;
    transcript?: unknown;
    matchedContent?: unknown;
    matchedTerms?: unknown;
    confidence?: unknown;
    reason?: unknown;
    violationReason?: unknown;
  };

  const transcript =
    typeof parsed.transcript === "string" ? parsed.transcript.trim() : "";
  const rawMatched = Array.isArray(parsed.matchedContent)
    ? parsed.matchedContent
    : Array.isArray(parsed.matchedTerms)
      ? parsed.matchedTerms
      : [];
  const matchedTerms = rawMatched
    .filter((t): t is string => typeof t === "string")
    .map((t) => t.trim())
    .filter(Boolean);

  return {
    isViolation: parsed.isViolation === true,
    transcript,
    matchedTerms,
    confidence: normalizeSpeechConfidence(parsed.confidence, 0),
    reason: typeof parsed.reason === "string" ? parsed.reason.trim() : "",
    violationReason:
      typeof parsed.violationReason === "string"
        ? parsed.violationReason.trim()
        : undefined,
  };
}
