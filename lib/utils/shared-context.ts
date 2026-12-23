import { sanitizeDbString } from "@/lib/utils/sanitize-db-text";

export interface DetectedScenarioBlock {
  /** Normalized clean title with original question numbers stripped (e.g., "Shared Scenario"). */
  contextTitle: string;
  /** Full scenario / passage / instruction text preserving math & science symbols. */
  sharedContext: string;
  /** Inclusive start question number if printed (e.g., 29). */
  rangeStart?: number;
  /** Inclusive end question number if printed (e.g., 32). */
  rangeEnd?: number;
  /** Stable group key derived from normalized title + text signature. */
  contextGroupId: string;
}

const SCENARIO_HEADER_RE =
  /^\s*(?:(?:read\s+(?:the\s+)?following\s+(?:passage|scenario|case\s+study|text|data|information|excerpt|paragraph|extract|table)\b[^:\n]*)|(?:use\s+(?:the\s+)?(?:information|data|passage|scenario|table|graph|diagram)\s+(?:below|given\s+below|provided)\b[^:\n]*)|(?:directions?\s*(?:\([^)]*\))?\s*(?:for\s+[^:\n]+)?)|(?:scenario\s+(?:for|based\s+on)\s+[^:\n]+)|(?:case\s+study\s*(?:\d+|[A-Z])?\s*(?:for\s+[^:\n]+)?)|(?:passage\s*(?:\d+|[A-Z])?\s*(?:for\s+[^:\n]+)?)|(?:comprehension\s*(?:passage)?\s*(?:for\s+[^:\n]+)?)|(?:main\s+question\s*(?:for\s+[^:\n]+)?))\s*[:\-–—]?\s*(.*)$/i;

const RANGE_EXTRACT_RE =
  /(?:mcqs?|questions?|q\.?|items?|problems?|nos?\.?)\s*#?\s*(\d{1,4})\s*(?:to|through|thru|[-–—&])\s*(?:q\.?\s*)?#?\s*(\d{1,4})/i;

const PAREN_RANGE_RE = /\(\s*(?:q\.?\s*|questions?\s*|mcqs?\s*)?#?\s*(\d{1,4})\s*(?:to|[-–—])\s*(?:q\.?\s*)?#?\s*(\d{1,4})\s*\)/i;

const QUESTION_LINE_RE = /^\s*(?:Q\.?\s*|Question\s*)?(\d{1,4})\s*[.):]\s+\S/i;

/**
 * Strips hardcoded question ranges/numbers (e.g. "# 29 to 32", "(Q.10-14)") from a scenario
 * header so the title stays accurate even if questions are shuffled per student.
 */
export function cleanScenarioTitle(rawTitle?: string | null): string {
  const cleaned = sanitizeDbString(String(rawTitle ?? ""))
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "Shared Scenario";

  const lower = cleaned.toLowerCase();
  if (lower.includes("case study")) return "Case Study";
  if (lower.includes("passage") || lower.includes("comprehension")) return "Reading Passage";
  if (lower.includes("direction") || lower.includes("instruction")) return "Directions";
  if (lower.includes("main question")) return "Main Question";
  if (lower.includes("scenario")) return "Shared Scenario";

  // Strip trailing numbering clauses like "for MCQs # 29 to 32", "(Q.1-4)", "#12–15", trailing colons
  const stripped = cleaned
    .replace(/\(\s*(?:mcqs?|questions?|q\.?|items?)\s*#?\s*\d{1,4}\s*(?:to|[-–—&])\s*(?:q\.?\s*)?#?\s*\d{1,4}\s*\)/gi, "")
    .replace(/\bfor\s+(?:mcqs?|questions?|q\.?|items?|problems?)\s*#?\s*\d{1,4}\s*(?:to|through|thru|[-–—&])\s*(?:q\.?\s*)?#?\s*\d{1,4}/gi, "")
    .replace(/#?\s*\d{1,4}\s*(?:to|through|thru|[-–—])\s*\d{1,4}/gi, "")
    .replace(/[:\-–—]+\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();

  return stripped || "Shared Scenario";
}

export function buildContextGroupId(
  sharedContext: string,
  rangeStart?: number,
  rangeEnd?: number
): string {
  const normalized = sanitizeDbString(sharedContext)
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
  // Deterministic lightweight FNV-1a 32-bit hash (works identically on browser & edge)
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const hex = (hash >>> 0).toString(36);
  if (
    typeof rangeStart === "number" &&
    typeof rangeEnd === "number" &&
    rangeEnd >= rangeStart
  ) {
    return `ctx_${rangeStart}_${rangeEnd}_${hex}`;
  }
  return `ctx_${hex}`;
}

export function extractScenarioRange(text: string): {
  rangeStart?: number;
  rangeEnd?: number;
} {
  const m = text.match(RANGE_EXTRACT_RE) || text.match(PAREN_RANGE_RE);
  if (!m) return {};
  const start = Number.parseInt(m[1], 10);
  const end = Number.parseInt(m[2], 10);
  if (
    Number.isInteger(start) &&
    Number.isInteger(end) &&
    start >= 1 &&
    end >= start &&
    end - start <= 50
  ) {
    return { rangeStart: start, rangeEnd: end };
  }
  return {};
}

/**
 * Scans a PDF text chunk to find the most recent shared scenario/passage/directions block
 * that is still active at the end of the chunk (so it can be carried over into the next chunk).
 */
export function findTrailingActiveScenario(
  chunkText: string
): DetectedScenarioBlock | null {
  const lines = sanitizeDbString(chunkText).replace(/\r\n/g, "\n").split("\n");
  let lastScenario: DetectedScenarioBlock | null = null;
  let lastQuestionNumber: number | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;

    const headerMatch = line.match(SCENARIO_HEADER_RE);
    if (headerMatch) {
      const range = extractScenarioRange(line);
      const contextTitle = cleanScenarioTitle(line);
      const bodyParts: string[] = [];
      const inlineRemainder = (headerMatch[1] ?? "").trim();
      if (inlineRemainder) bodyParts.push(inlineRemainder);

      // Collect following lines until a numbered question begins (max 25 lines / 2200 chars)
      let j = i + 1;
      let totalLen = inlineRemainder.length;
      while (j < lines.length && j - i <= 25 && totalLen < 2200) {
        const nextLine = lines[j].trim();
        if (!nextLine) {
          if (bodyParts.length > 0 && j + 1 < lines.length && QUESTION_LINE_RE.test(lines[j + 1].trim())) {
            break;
          }
          j += 1;
          continue;
        }
        if (QUESTION_LINE_RE.test(nextLine) || SCENARIO_HEADER_RE.test(nextLine)) {
          break;
        }
        bodyParts.push(nextLine);
        totalLen += nextLine.length + 1;
        j += 1;
      }

      const sharedContext = sanitizeDbString(bodyParts.join("\n")).trim();
      if (sharedContext.length >= 20) {
        lastScenario = {
          contextTitle,
          sharedContext,
          rangeStart: range.rangeStart,
          rangeEnd: range.rangeEnd,
          contextGroupId: buildContextGroupId(
            sharedContext,
            range.rangeStart,
            range.rangeEnd
          ),
        };
      }
      continue;
    }

    const qMatch = line.match(QUESTION_LINE_RE);
    if (qMatch) {
      const num = Number.parseInt(qMatch[1], 10);
      if (Number.isInteger(num) && num >= 1) {
        lastQuestionNumber = num;
      }
    }
  }

  if (!lastScenario) return null;

  // Carry over ONLY if the scenario range extends past the last question in this chunk,
  // OR if the scenario appeared at the very end of the chunk with no questions after it yet.
  if (
    typeof lastScenario.rangeEnd === "number" &&
    lastQuestionNumber !== null &&
    lastQuestionNumber >= lastScenario.rangeEnd
  ) {
    return null;
  }

  return lastScenario;
}

/**
 * Normalizes question-level shared context fields cleanly for storage and UI rendering.
 */
export function normalizeSharedContextFields(input: {
  sharedContext?: string | null;
  contextTitle?: string | null;
  contextGroupId?: string | null;
}): {
  sharedContext?: string;
  contextTitle?: string;
  contextGroupId?: string;
} {
  const sharedContext = sanitizeDbString(String(input.sharedContext ?? "")).trim();
  if (!sharedContext) {
    return {};
  }
  const contextTitle = cleanScenarioTitle(input.contextTitle);
  const rawGroupId = sanitizeDbString(String(input.contextGroupId ?? "")).trim();
  const contextGroupId = rawGroupId || buildContextGroupId(sharedContext);
  return { sharedContext, contextTitle, contextGroupId };
}
