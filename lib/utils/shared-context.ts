import { sanitizeDbString } from "@/lib/utils/sanitize-db-text";

export interface DetectedScenarioBlock {
  /** Normalized clean title with original question numbers stripped (e.g., "Shared Scenario"). */
  contextTitle: string;
  /** Full verbatim scenario / main statement / passage text preserving math & science symbols. */
  sharedContext: string;
  /** Inclusive start question number if printed (e.g., 35). */
  rangeStart?: number;
  /** Inclusive end question number if printed (e.g., 38). */
  rangeEnd?: number;
  /** Remaining start question number when carrying over across a chunk boundary (e.g., 37 for 37..38). */
  remainingStart?: number;
  /** Stable group key derived from range + text signature. */
  contextGroupId: string;
}

export interface ExplicitScenarioRange extends DetectedScenarioBlock {
  rangeStart: number;
  rangeEnd: number;
  /** Original full-range group ID (preserved across chunk splits). */
  contextGroupId: string;
}

const SCENARIO_HEADER_RE =
  /^\s*(?:(?:read\s+(?:the\s+)?following\s+(?:(?:reading|comprehension|short|english|urdu)\s+)?(?:passage|scenario|case\s+study|statement|text|data|information|excerpt|paragraph|extract|table|poem|stanza|article|story|experiment|code|equation|formula|reaction)\b[^:\n]*)|(?:use\s+(?:the\s+)?(?:(?:shared|given|following|experimental|chemical|data|numerical)\s+)*(?:information|data|passage|scenario|statement|table|graph|diagram|code|equation|formula|reaction|readings?)\s+(?:below|given\s+below|provided|shown)\b[^:\n]*)|(?:directions?\s*(?:\([^)]*\))?\s*(?:for\s+[^:\n]+)?)|(?:instructions?\s*(?:\([^)]*\))?\s*(?:for\s+[^:\n]+)?)|(?:cloze\s*(?:passage|text|context)?\s*(?:\([^)]*\)|for\s+[^:\n]+)?)|(?:scenario\s*(?:for|based\s+on|\([^)]*\))?\s*[^:\n]*)|(?:statement\s*(?:for|based\s+on|\([^)]*\))\s*[^:\n]*)|(?:case\s+study\s*(?:\d+|[A-Z])?\s*(?:for\s+[^:\n]+|\([^)]*\))?)|(?:experiment(?:al)?\s*(?:setup|readings?)?\s*(?:\d+|[A-Z])?\s*(?:for\s+[^:\n]+|\([^)]*\))?)|(?:(?:reading\s+|comprehension\s+)?passage\s*(?:\d+|[A-Z])?\s*(?:for\s+[^:\n]+|\([^)]*\))?)|(?:(?:stanza|poem|extract|excerpt)\s*(?:\d+|[A-Z])?\s*(?:for\s+[^:\n]+|\([^)]*\))?)|(?:(?:shared|experimental|chemical|numerical)?\s*(?:data\s*table|data|table|readings?|equations?|formulas?|reactions?|code(?:\s+snippet)?)\s*(?:\d+|[A-Z])?\s*(?:for\s+[^:\n]+|\([^)]*\))?)|(?:main\s+(?:question|statement)\s*(?:for\s+[^:\n]+|\([^)]*\))?))\s*[:\-–—]?\s*(.*)$/i;

const RANGE_HEADER_START_RE =
  /^(?:read\s+(?:the\s+)?following\s+(?:(?:reading|comprehension|short|english|urdu)\s+)?(?:passage|scenario|case\s+study|statement|text|data|information|excerpt|paragraph|extract|table|poem|stanza|article|story|experiment|code|equation|formula|reaction)|use\s+(?:the\s+)?(?:(?:shared|given|following|experimental|chemical|data|numerical)\s+)*(?:information|data|passage|scenario|statement|table|graph|diagram|code|equation|formula|reaction|readings?)\s+(?:below|given\s+below|provided|shown)|directions?|instructions?|cloze|scenario|statement|case\s+study|experiment(?:al)?|(?:reading\s+)?passage|comprehension|stanza|poem|extract|excerpt|(?:(?:shared|experimental|chemical|numerical)\s+)*(?:data\s*table|data|table|readings?|equations?|formulas?|reactions?|code(?:\s+snippet)?)|main\s+(?:question|statement))/i;

const CONTINUED_BLOCK_RE =
  /\[CONTINUED SHARED CONTEXT\s*[—\-]\s*Title:\s*"([^"]+)"\s*\|\s*Group ID:\s*"([^"]+)"(?:\s*\|\s*Range:\s*Q?(\d{1,4})\s*(?:to|through|[-–—])\s*Q?(\d{1,4}))?\s*\]:\s*\n([\s\S]*?)\n\[END CONTINUED SHARED CONTEXT\]/gi;

const RANGE_EXTRACT_RE =
  /(?:mcqs?|questions?|q\.?|items?|problems?|nos?\.?|#)\s*#?\s*(\d{1,4})\s*(?:to|through|thru|[-–—&])\s*(?:q\.?\s*)?#?\s*(\d{1,4})/i;

const PAREN_RANGE_RE =
  /\(\s*(?:q\.?\s*|questions?\s*|mcqs?\s*)?#?\s*(\d{1,4})\s*(?:to|[-–—])\s*(?:q\.?\s*)?#?\s*(\d{1,4})\s*\)/i;

const QUESTION_LINE_RE = /^\s*(?:Q\.?\s*|Question\s*)?(\d{1,4})\s*[.):]\s+\S/i;

/**
 * Strips hardcoded question ranges/numbers (e.g. "# 35 to 38", "(Q.10-14)") from a
 * shared-context header and maps it to a clean canonical label so numbering stays
 * accurate even when questions are shuffled per student.
 */
export function cleanScenarioTitle(rawTitle?: string | null): string {
  const cleaned = sanitizeDbString(String(rawTitle ?? ""))
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "Shared Scenario";

  const lower = cleaned.toLowerCase();
  if (lower.includes("case study")) return "Case Study";
  if (
    lower.includes("direction") ||
    lower.includes("instruction") ||
    lower.includes("cloze")
  ) {
    return "Directions";
  }
  if (
    lower.includes("passage") ||
    lower.includes("comprehension") ||
    lower.includes("stanza") ||
    lower.includes("poem") ||
    lower.includes("excerpt") ||
    lower.includes("extract") ||
    lower.includes("article") ||
    lower.includes("story") ||
    lower.includes("paragraph")
  ) {
    return "Reading Passage";
  }
  if (
    lower.includes("data") ||
    lower.includes("table") ||
    lower.includes("reading") ||
    lower.includes("graph") ||
    lower.includes("diagram") ||
    lower.includes("equation") ||
    lower.includes("formula") ||
    lower.includes("reaction") ||
    lower.includes("code")
  ) {
    return "Shared Data / Table";
  }
  if (lower.includes("main question")) return "Main Question";
  if (lower.includes("main statement") || lower.includes("statement")) {
    return "Main Statement";
  }
  if (lower.includes("scenario") || lower.includes("experiment")) {
    return "Shared Scenario";
  }

  const stripped = cleaned
    .replace(
      /\(\s*(?:mcqs?|questions?|q\.?|items?)\s*#?\s*\d{1,4}\s*(?:to|[-–—&])\s*(?:q\.?\s*)?#?\s*\d{1,4}\s*\)/gi,
      ""
    )
    .replace(
      /\bfor\s+(?:mcqs?|questions?|q\.?|items?|problems?)\s*#?\s*\d{1,4}\s*(?:to|through|thru|[-–—&])\s*(?:q\.?\s*)?#?\s*\d{1,4}/gi,
      ""
    )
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
  // Deterministic FNV-1a 32-bit hash (identical in browser, Node, and Cloudflare edge)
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

function normalizeForMatch(text: string): string {
  return sanitizeDbString(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isLikelyScenarioHeaderLine(line: string): boolean {
  if (!RANGE_HEADER_START_RE.test(line)) return false;
  // Require either a printed question range OR a colon/dash marker OR an explicit
  // multi-question intro phrase so normal prose sentences aren't misclassified as headers.
  const hasRange = Boolean(extractScenarioRange(line).rangeStart);
  const hasHeaderPunctuation = /[:\-–—]/.test(line);
  const isReadOrUse =
    /^(?:read\s+(?:the\s+)?following|use\s+(?:the\s+)?(?:information|data|passage|scenario|statement|table|graph|diagram|code|equation|formula|reaction|readings?)|case\s+study|directions?|instructions?|cloze|comprehension|main\s+(?:question|statement))/i.test(
      line
    );
  return hasRange || isReadOrUse || hasHeaderPunctuation;
}

/**
 * Splits a matched scenario header line into its header label and inline body text
 * without losing scientific/math notation after the colon (e.g., "10¹¹", "10⁻¹⁵", "°C").
 */
function splitHeaderAndInlineBody(line: string): {
  headerPart: string;
  inlineBody: string;
} {
  const colonIdx = line.indexOf(":");
  if (colonIdx > 0 && colonIdx < 160) {
    return {
      headerPart: line.slice(0, colonIdx).trim(),
      inlineBody: line.slice(colonIdx + 1).trim(),
    };
  }
  const m = line.match(SCENARIO_HEADER_RE);
  if (m) {
    const inlineBody = (m[1] ?? "").trim();
    const headerPart = inlineBody
      ? line.slice(0, line.length - inlineBody.length).trim()
      : line.trim();
    return { headerPart, inlineBody };
  }
  return { headerPart: line.trim(), inlineBody: "" };
}

/**
 * Deterministically parses ALL explicit ranged scenario / main-statement / passage /
 * case-study / directions blocks from raw PDF or chunk text (including carried-over headers).
 */
export function extractExplicitScenarioRanges(
  rawText: string
): ExplicitScenarioRange[] {
  const sanitized = sanitizeDbString(rawText).replace(/\r\n/g, "\n");
  if (!sanitized.trim()) return [];

  const results: ExplicitScenarioRange[] = [];

  // 1) Parse any carried-over continued scenario blocks synthesized by the chunker
  CONTINUED_BLOCK_RE.lastIndex = 0;
  let contMatch: RegExpExecArray | null = null;
  while ((contMatch = CONTINUED_BLOCK_RE.exec(sanitized)) !== null) {
    const contextTitle = cleanScenarioTitle(contMatch[1]);
    const contextGroupId = sanitizeDbString(contMatch[2]).trim();
    const startRaw = contMatch[3] ? Number.parseInt(contMatch[3], 10) : NaN;
    const endRaw = contMatch[4] ? Number.parseInt(contMatch[4], 10) : NaN;
    const sharedContext = sanitizeDbString(contMatch[5] ?? "").trim();
    if (
      sharedContext.length >= 15 &&
      Number.isInteger(startRaw) &&
      Number.isInteger(endRaw) &&
      startRaw >= 1 &&
      endRaw >= startRaw
    ) {
      results.push({
        contextTitle,
        sharedContext,
        rangeStart: startRaw,
        rangeEnd: endRaw,
        contextGroupId:
          contextGroupId || buildContextGroupId(sharedContext, startRaw, endRaw),
      });
    }
  }

  // Strip continued block wrappers before line scanning so they are never double-parsed
  const bodyWithoutContinued = sanitized.replace(CONTINUED_BLOCK_RE, "\n");
  const lines = bodyWithoutContinued.split("\n");

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line || !isLikelyScenarioHeaderLine(line)) continue;

    const { headerPart, inlineBody } = splitHeaderAndInlineBody(line);
    const range = extractScenarioRange(headerPart);
    if (
      typeof range.rangeStart !== "number" ||
      typeof range.rangeEnd !== "number"
    ) {
      continue;
    }

    const bodyParts: string[] = [];
    if (inlineBody) bodyParts.push(inlineBody);

    let j = i + 1;
    let totalLen = inlineBody.length;
    while (j < lines.length && j - i <= 35 && totalLen < 3200) {
      const nextLine = lines[j].trim();
      if (!nextLine) {
        if (
          bodyParts.length > 0 &&
          j + 1 < lines.length &&
          (QUESTION_LINE_RE.test(lines[j + 1].trim()) ||
            isLikelyScenarioHeaderLine(lines[j + 1].trim()))
        ) {
          break;
        }
        j += 1;
        continue;
      }
      if (
        QUESTION_LINE_RE.test(nextLine) ||
        isLikelyScenarioHeaderLine(nextLine)
      ) {
        break;
      }
      bodyParts.push(nextLine);
      totalLen += nextLine.length + 1;
      j += 1;
    }

    const sharedContext = sanitizeDbString(bodyParts.join("\n")).trim();
    if (sharedContext.length >= 15) {
      const contextTitle = cleanScenarioTitle(headerPart);
      results.push({
        contextTitle,
        sharedContext,
        rangeStart: range.rangeStart,
        rangeEnd: range.rangeEnd,
        contextGroupId: buildContextGroupId(
          sharedContext,
          range.rangeStart,
          range.rangeEnd
        ),
      });
    }
    i = Math.max(i, j - 1);
  }

  // Deduplicate identical ranges (keep the fullest body text)
  const byRangeKey = new Map<string, ExplicitScenarioRange>();
  for (const r of results) {
    const key = `${r.rangeStart}_${r.rangeEnd}`;
    const existing = byRangeKey.get(key);
    if (!existing || r.sharedContext.length > existing.sharedContext.length) {
      byRangeKey.set(key, r);
    }
  }

  return Array.from(byRangeKey.values()).sort(
    (a, b) => a.rangeStart - b.rangeStart || a.rangeEnd - b.rangeEnd
  );
}

/**
 * Deterministic Layer-2 safety net run after AI extraction.
 * - For every explicit range [startNum .. endNum] found in rawSourceText:
 *   ALWAYS enforces the exact verbatim PDF statement, clean title (no hardcoded numbers),
 *   and shared contextGroupId on EVERY question whose printed number falls in [startNum .. endNum].
 * - Prevents cross-scenario leakage: if a question outside every explicit range carries
 *   an explicit scenario's text or group ID, strips it cleanly.
 * - Preserves conservative AI-detected implicit shared statements untouched.
 */
export function applyDeterministicScenarioRanges<
  T extends {
    number?: number;
    sharedContext?: string;
    contextTitle?: string;
    contextGroupId?: string;
  },
>(questions: readonly T[], rawSourceText?: string | null): T[] {
  if (!rawSourceText || questions.length === 0) {
    return [...questions];
  }

  const explicitRanges = extractExplicitScenarioRanges(rawSourceText);
  if (explicitRanges.length === 0) {
    return [...questions];
  }

  const explicitGroupIds = new Set(explicitRanges.map((r) => r.contextGroupId));
  const explicitPrefixes = explicitRanges
    .map((r) => normalizeForMatch(r.sharedContext).slice(0, 60))
    .filter((p) => p.length >= 20);

  return questions.map((q) => {
    const qNum =
      typeof q.number === "number" && Number.isInteger(q.number) && q.number >= 1
        ? q.number
        : null;

    if (qNum !== null) {
      // Find the most specific matching explicit range (smallest span if nested)
      let matched: ExplicitScenarioRange | null = null;
      for (const range of explicitRanges) {
        if (qNum >= range.rangeStart && qNum <= range.rangeEnd) {
          if (
            !matched ||
            range.rangeEnd - range.rangeStart <
              matched.rangeEnd - matched.rangeStart
          ) {
            matched = range;
          }
        }
      }

      if (matched) {
        return {
          ...q,
          sharedContext: matched.sharedContext,
          contextTitle: matched.contextTitle,
          contextGroupId: matched.contextGroupId,
        };
      }

      // Leakage guard: question number is strictly outside every explicit range.
      // If it accidentally inherited an explicit scenario's group ID or text, strip it.
      const existingCtxNorm = q.sharedContext
        ? normalizeForMatch(q.sharedContext)
        : "";
      const leakedByGroup = Boolean(
        q.contextGroupId && explicitGroupIds.has(q.contextGroupId)
      );
      const leakedByText = Boolean(
        existingCtxNorm.length >= 20 &&
          explicitPrefixes.some(
            (prefix) =>
              existingCtxNorm.includes(prefix) ||
              prefix.includes(existingCtxNorm.slice(0, 60))
          )
      );

      if (leakedByGroup || leakedByText) {
        return {
          ...q,
          sharedContext: undefined,
          contextTitle: undefined,
          contextGroupId: undefined,
        };
      }
    }

    return q;
  });
}

/**
 * Scans a PDF text chunk to find the most recent shared scenario/passage/statement block
 * that is still active at the end of the chunk (so it can be carried over into the next chunk
 * with its remaining range, e.g. Q37..Q38 when Q35..Q36 appeared in Chunk 1).
 */
export function findTrailingActiveScenario(
  chunkText: string
): DetectedScenarioBlock | null {
  const sanitized = sanitizeDbString(chunkText).replace(/\r\n/g, "\n");
  const lines = sanitized.split("\n");
  let lastScenario: DetectedScenarioBlock | null = null;
  let lastQuestionNumber: number | null = null;

  // Seed with any continued block already prepended to this chunk
  CONTINUED_BLOCK_RE.lastIndex = 0;
  let contMatch: RegExpExecArray | null = null;
  while ((contMatch = CONTINUED_BLOCK_RE.exec(sanitized)) !== null) {
    const contextTitle = cleanScenarioTitle(contMatch[1]);
    const contextGroupId = sanitizeDbString(contMatch[2]).trim();
    const startRaw = contMatch[3] ? Number.parseInt(contMatch[3], 10) : undefined;
    const endRaw = contMatch[4] ? Number.parseInt(contMatch[4], 10) : undefined;
    const sharedContext = sanitizeDbString(contMatch[5] ?? "").trim();
    if (sharedContext.length >= 15) {
      lastScenario = {
        contextTitle,
        sharedContext,
        rangeStart: Number.isInteger(startRaw) ? startRaw : undefined,
        rangeEnd: Number.isInteger(endRaw) ? endRaw : undefined,
        contextGroupId:
          contextGroupId || buildContextGroupId(sharedContext, startRaw, endRaw),
      };
    }
  }

  const bodyLines = sanitized.replace(CONTINUED_BLOCK_RE, "\n").split("\n");
  void lines;

  for (let i = 0; i < bodyLines.length; i += 1) {
    const line = bodyLines[i].trim();
    if (!line) continue;

    if (isLikelyScenarioHeaderLine(line)) {
      const { headerPart, inlineBody } = splitHeaderAndInlineBody(line);
      const range = extractScenarioRange(headerPart);
      const contextTitle = cleanScenarioTitle(headerPart);
      const bodyParts: string[] = [];
      if (inlineBody) bodyParts.push(inlineBody);

      let j = i + 1;
      let totalLen = inlineBody.length;
      while (j < bodyLines.length && j - i <= 35 && totalLen < 3200) {
        const nextLine = bodyLines[j].trim();
        if (!nextLine) {
          if (
            bodyParts.length > 0 &&
            j + 1 < bodyLines.length &&
            (QUESTION_LINE_RE.test(bodyLines[j + 1].trim()) ||
              isLikelyScenarioHeaderLine(bodyLines[j + 1].trim()))
          ) {
            break;
          }
          j += 1;
          continue;
        }
        if (
          QUESTION_LINE_RE.test(nextLine) ||
          isLikelyScenarioHeaderLine(nextLine)
        ) {
          break;
        }
        bodyParts.push(nextLine);
        totalLen += nextLine.length + 1;
        j += 1;
      }

      const sharedContext = sanitizeDbString(bodyParts.join("\n")).trim();
      if (sharedContext.length >= 15) {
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
      i = Math.max(i, j - 1);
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
  // OR if the scenario appeared at the end of the chunk with no questions after it yet.
  if (
    typeof lastScenario.rangeEnd === "number" &&
    lastQuestionNumber !== null &&
    lastQuestionNumber >= lastScenario.rangeEnd
  ) {
    return null;
  }

  const remainingStart =
    typeof lastScenario.rangeStart === "number"
      ? lastQuestionNumber !== null && lastQuestionNumber >= lastScenario.rangeStart
        ? lastQuestionNumber + 1
        : lastScenario.rangeStart
      : undefined;

  return {
    ...lastScenario,
    remainingStart,
  };
}

/**
 * Formats a carried-over scenario header block for prepending onto the next PDF chunk,
 * preserving the original contextGroupId and remaining question range (e.g., Q37 to Q38).
 */
export function formatContinuedScenarioHeader(
  scenario: DetectedScenarioBlock
): string {
  const start = scenario.remainingStart ?? scenario.rangeStart;
  const end = scenario.rangeEnd;
  const rangePart =
    typeof start === "number" && typeof end === "number" && end >= start
      ? ` | Range: Q${start} to Q${end}`
      : "";
  return sanitizeDbString(
    `[CONTINUED SHARED CONTEXT — Title: "${cleanScenarioTitle(scenario.contextTitle)}" | Group ID: "${scenario.contextGroupId}"${rangePart}]:\n${scenario.sharedContext}\n[END CONTINUED SHARED CONTEXT]`
  );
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

/**
 * Resolves the atomic block key for a question so linked sub-questions stay grouped
 * during shuffling and resume normalization.
 * - Uses explicit `contextGroupId` when present.
 * - Falls back to a deterministic hash of normalized `sharedContext` when `contextGroupId`
 *   is missing or empty (e.g., legacy or manually edited exams).
 * - Returns "" for standalone questions.
 */
export function resolveAtomicContextGroupKey(item: {
  contextGroupId?: string | null;
  sharedContext?: string | null;
}): string {
  const rawGroupId = sanitizeDbString(String(item.contextGroupId ?? "")).trim();
  const rawContext = sanitizeDbString(String(item.sharedContext ?? "")).trim();
  if (rawGroupId) {
    return `gid:${rawGroupId}`;
  }
  if (rawContext) {
    return `ctx:${buildContextGroupId(rawContext)}`;
  }
  return "";
}

/**
 * Partitions questions into atomic units:
 * - Standalone questions become 1-element units `[q]`.
 * - Questions sharing the same `contextGroupId` (or identical normalized `sharedContext`)
 *   become one inseparable multi-question block `[q1, q2, ...]` in exact original sequential order.
 */
export function partitionIntoAtomicBlocks<
  T extends {
    contextGroupId?: string | null;
    sharedContext?: string | null;
  },
>(items: readonly T[]): T[][] {
  const blocks: T[][] = [];
  const blockIndexByKey = new Map<string, number>();

  for (const item of items) {
    const key = resolveAtomicContextGroupKey(item);
    if (!key) {
      blocks.push([item]);
      continue;
    }
    const existingIdx = blockIndexByKey.get(key);
    if (existingIdx !== undefined) {
      blocks[existingIdx].push(item);
    } else {
      blockIndexByKey.set(key, blocks.length);
      blocks.push([item]);
    }
  }

  return blocks;
}
