export type SpeechGuardStatus =
  | "listening"
  | "paused"
  | "unsupported"
  | "error";

export interface SpeechMatchResult {
  matched: boolean;
  reason: "question" | "option" | "assistant" | null;
  matchedWords: string[];
  matchedSnippet: string;
  matchRatio: number;
}

export interface SpeechMonitorController {
  supported: boolean;
  pause: () => void;
  resume: () => void;
  clearBuffer: () => void;
  stop: () => void;
}

const STOP_WORDS = new Set([
  "a",
  "an",
  "the",
  "is",
  "are",
  "am",
  "was",
  "were",
  "be",
  "been",
  "being",
  "of",
  "and",
  "or",
  "in",
  "to",
  "what",
  "which",
  "that",
  "for",
  "with",
  "by",
  "on",
  "at",
  "as",
  "it",
  "its",
  "from",
  "this",
  "these",
  "those",
  "can",
  "could",
  "do",
  "does",
  "did",
  "has",
  "have",
  "had",
  "not",
  "but",
  "if",
  "so",
  "than",
  "then",
  "how",
  "why",
  "when",
  "where",
  "who",
  "whom",
  "whose",
  "you",
  "your",
  "we",
  "our",
  "they",
  "their",
  "he",
  "she",
  "his",
  "her",
  "all",
  "any",
  "each",
  "some",
  "no",
  "yes",
  "into",
  "over",
  "under",
  "about",
  "up",
  "down",
  "out",
]);

/**
 * Common >=7-char filler words frequently found in everyday speech or exam stems
 * that should NOT trigger a violation on their own (they still count toward >=2 keyword matches).
 */
const GENERIC_LONG_WORDS = new Set([
  "following",
  "correct",
  "incorrect",
  "statement",
  "statements",
  "question",
  "questions",
  "because",
  "between",
  "example",
  "examples",
  "another",
  "through",
  "without",
  "actually",
  "something",
  "nothing",
  "anything",
  "everything",
  "someone",
  "everyone",
  "different",
  "important",
  "general",
  "usually",
  "already",
  "however",
  "although",
  "describe",
  "describes",
  "explain",
  "explains",
  "identify",
  "select",
  "choose",
  "answer",
  "answers",
  "option",
  "options",
]);

const NUMBER_WORD_MAP: Record<string, string> = {
  zero: "0",
  one: "1",
  two: "2",
  three: "3",
  four: "4",
  five: "5",
  six: "6",
  seven: "7",
  eight: "8",
  nine: "9",
  ten: "10",
};

const ASSISTANT_WAKE_PHRASES = [
  "hey siri",
  "ok google",
  "okay google",
  "hey google",
  "alexa",
  "hey chatgpt",
  "hey gemini",
];

// Sliding transcript buffer window (~9 seconds, within 8-10s requirement)
const ROLLING_WINDOW_MS = 9000;
const MIN_FINAL_CONFIDENCE = 0.55;
const DISTINCTIVE_WORD_MIN_LENGTH = 7;

export function normalizePlainText(text: string): string {
  if (!text) return "";
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .map((w) => NUMBER_WORD_MAP[w] ?? w)
    .filter(Boolean)
    .join(" ");
}

function stripPunctuationWords(text: string): string[] {
  if (!text) return [];
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .map((w) => w.trim())
    .filter(Boolean);
}

function normalizeToken(word: string): string {
  const mapped = NUMBER_WORD_MAP[word] ?? word;
  if (mapped.length >= 4 && mapped.endsWith("s") && !mapped.endsWith("ss")) {
    return mapped.slice(0, -1);
  }
  return mapped;
}

export function normalizeExamSpeechTokens(text: string): string[] {
  const rawWords = stripPunctuationWords(text);
  const result: string[] = [];
  for (const w of rawWords) {
    if (STOP_WORDS.has(w)) continue;
    const norm = normalizeToken(w);
    if (norm.length >= 2 && !STOP_WORDS.has(norm)) {
      result.push(norm);
    }
  }
  return result;
}

interface KeywordEntry {
  raw: string;
  normalized: string;
  source: "question" | "option";
}

function extractDistinctKeywords(
  text: string,
  source: "question" | "option"
): KeywordEntry[] {
  const rawWords = stripPunctuationWords(text);
  const seen = new Set<string>();
  const entries: KeywordEntry[] = [];

  for (const raw of rawWords) {
    if (STOP_WORDS.has(raw)) continue;
    const normalized = normalizeToken(raw);
    if (normalized.length < 2 || STOP_WORDS.has(normalized)) continue;
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    entries.push({ raw, normalized, source });
  }
  return entries;
}

function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > 1) return 2;
  const dp: number[] = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i += 1) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j += 1) {
      const temp = dp[j];
      if (a[i - 1] === b[j - 1]) {
        dp[j] = prev;
      } else {
        dp[j] = 1 + Math.min(prev, dp[j], dp[j - 1]);
      }
      prev = temp;
    }
  }
  return dp[n];
}

function tokensMatch(target: string, spoken: string): boolean {
  if (target === spoken) return true;
  if (target.length >= 6 && spoken.length >= 6) {
    if (target.includes(spoken) || spoken.includes(target)) return true;
    if (levenshteinDistance(target, spoken) <= 1) return true;
  }
  return false;
}

function extractCompactSnippet(
  transcript: string,
  matchedWords: string[]
): string {
  const cleaned = transcript.replace(/\s+/g, " ").trim();
  if (!cleaned) return matchedWords.join(" ");
  if (cleaned.length <= 72) return cleaned;

  const lower = cleaned.toLowerCase();
  for (const word of matchedWords) {
    const idx = lower.indexOf(word.toLowerCase());
    if (idx >= 0) {
      const start = Math.max(0, idx - 22);
      const end = Math.min(cleaned.length, idx + 50);
      const prefix = start > 0 ? "..." : "";
      const suffix = end < cleaned.length ? "..." : "";
      return `${prefix}${cleaned.slice(start, end).trim()}${suffix}`;
    }
  }

  return `...${cleaned.slice(-68).trim()}`;
}

export function doesSpeechMatchActiveQuestion(
  transcript: string,
  questionText: string,
  options: string[]
): SpeechMatchResult {
  const plainTranscript = normalizePlainText(transcript);
  if (!plainTranscript) {
    return {
      matched: false,
      reason: null,
      matchedWords: [],
      matchedSnippet: "",
      matchRatio: 0,
    };
  }

  // Condition 2: Voice-Assistant Wake Word
  for (const phrase of ASSISTANT_WAKE_PHRASES) {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(`(?:^|\\s)${escaped}(?:$|\\s)`, "i");
    if (regex.test(plainTranscript)) {
      return {
        matched: true,
        reason: "assistant",
        matchedWords: [phrase],
        matchedSnippet: phrase,
        matchRatio: 1,
      };
    }
  }

  const spokenTokens = Array.from(
    new Set(normalizeExamSpeechTokens(transcript))
  );
  if (spokenTokens.length === 0) {
    return {
      matched: false,
      reason: null,
      matchedWords: [],
      matchedSnippet: "",
      matchRatio: 0,
    };
  }

  // Build combined distinct meaningful keyword dictionary from active question + all options
  const combinedMap = new Map<string, KeywordEntry>();
  for (const entry of extractDistinctKeywords(questionText, "question")) {
    combinedMap.set(entry.normalized, entry);
  }
  for (const opt of options) {
    for (const entry of extractDistinctKeywords(opt, "option")) {
      if (!combinedMap.has(entry.normalized)) {
        combinedMap.set(entry.normalized, entry);
      }
    }
  }

  const allKeywords = Array.from(combinedMap.values());
  if (allKeywords.length === 0) {
    return {
      matched: false,
      reason: null,
      matchedWords: [],
      matchedSnippet: "",
      matchRatio: 0,
    };
  }

  const matchedEntries: KeywordEntry[] = [];
  for (const kw of allKeywords) {
    if (spokenTokens.some((sw) => tokensMatch(kw.normalized, sw))) {
      matchedEntries.push(kw);
    }
  }

  if (matchedEntries.length === 0) {
    return {
      matched: false,
      reason: null,
      matchedWords: [],
      matchedSnippet: "",
      matchRatio: 0,
    };
  }

  // Condition 1A: At least 2 distinct meaningful keywords from active question/options
  if (matchedEntries.length >= 2) {
    const matchedWords = matchedEntries.map((e) => e.raw);
    const hasQuestionWord = matchedEntries.some((e) => e.source === "question");
    return {
      matched: true,
      reason: hasQuestionWord ? "question" : "option",
      matchedWords,
      matchedSnippet: extractCompactSnippet(transcript, matchedWords),
      matchRatio: matchedEntries.length / allKeywords.length,
    };
  }

  // Condition 1B: At least 1 distinctive technical/long keyword >= 7 characters
  const distinctiveEntry = matchedEntries.find(
    (e) =>
      e.raw.length >= DISTINCTIVE_WORD_MIN_LENGTH &&
      !GENERIC_LONG_WORDS.has(e.raw) &&
      !GENERIC_LONG_WORDS.has(e.normalized)
  );
  if (distinctiveEntry) {
    const matchedWords = [distinctiveEntry.raw];
    return {
      matched: true,
      reason: distinctiveEntry.source,
      matchedWords,
      matchedSnippet: extractCompactSnippet(transcript, matchedWords),
      matchRatio: 1 / allKeywords.length,
    };
  }

  return {
    matched: false,
    reason: null,
    matchedWords: [],
    matchedSnippet: "",
    matchRatio: 0,
  };
}

interface SpeechRecognitionAlternativeLike {
  transcript?: string;
  confidence?: number;
}

interface SpeechRecognitionResultLike {
  readonly length: number;
  readonly isFinal?: boolean;
  [index: number]: SpeechRecognitionAlternativeLike | undefined;
}

interface SpeechRecognitionResultEvent {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface BrowserSpeechRecognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart?: (() => void) | null;
  onresult: ((event: SpeechRecognitionResultEvent) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort?: () => void;
}

type SpeechRecognitionCtor = new () => BrowserSpeechRecognition;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export function isSpeechRecognitionSupported(): boolean {
  return getSpeechRecognitionCtor() !== null;
}

export function startQuestionAwareSpeechMonitor(params: {
  getActiveQuestion: () => { text: string; options: string[] } | null;
  onQuestionReadAloud: (
    result: SpeechMatchResult & { transcript: string }
  ) => void;
  onStatusChange?: (status: SpeechGuardStatus) => void;
}): SpeechMonitorController {
  const Ctor = getSpeechRecognitionCtor();
  if (!Ctor) {
    params.onStatusChange?.("unsupported");
    return {
      supported: false,
      pause: () => {},
      resume: () => {},
      clearBuffer: () => {},
      stop: () => {},
    };
  }

  let stopped = false;
  let paused = false;
  let fatalError = false;
  let finalChunks: Array<{ text: string; ts: number }> = [];
  let latestInterim = "";
  let latestInterimTs = 0;
  let restartTimer: number | null = null;
  let recognition: BrowserSpeechRecognition | null = null;

  const buildSlidingTranscript = (now: number): string => {
    finalChunks = finalChunks.filter((c) => now - c.ts <= ROLLING_WINDOW_MS);
    const parts = finalChunks.map((c) => c.text);
    if (latestInterim && now - latestInterimTs <= ROLLING_WINDOW_MS) {
      parts.push(latestInterim);
    }
    return parts.join(" ").replace(/\s+/g, " ").trim();
  };

  const startInstance = () => {
    if (stopped || paused || fatalError) return;
    try {
      const rec = new Ctor();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = "en-US";

      rec.onstart = () => {
        if (!stopped && !paused) {
          params.onStatusChange?.("listening");
        }
      };

      rec.onresult = (event) => {
        if (stopped || paused) return;

        const now = Date.now();
        let nextInterim = "";
        let addedAny = false;

        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const result = event.results[i];
          const alt = result?.[0];
          const transcript = alt?.transcript?.trim() ?? "";
          if (!transcript) continue;

          if (result?.isFinal) {
            const confidence = alt?.confidence;
            // Ignore low-confidence final transcripts (confidence > 0 && confidence < 0.55)
            if (
              typeof confidence === "number" &&
              confidence > 0 &&
              confidence < MIN_FINAL_CONFIDENCE
            ) {
              continue;
            }
            finalChunks.push({ text: transcript, ts: now });
            addedAny = true;
          } else {
            nextInterim = nextInterim
              ? `${nextInterim} ${transcript}`
              : transcript;
            addedAny = true;
          }
        }

        if (!addedAny) return;
        latestInterim = nextInterim;
        latestInterimTs = nextInterim ? now : 0;

        const slidingTranscript = buildSlidingTranscript(now);
        if (!slidingTranscript) return;

        const q = params.getActiveQuestion();
        const match = doesSpeechMatchActiveQuestion(
          slidingTranscript,
          q?.text ?? "",
          q?.options ?? []
        );

        if (match.matched) {
          finalChunks = [];
          latestInterim = "";
          latestInterimTs = 0;
          params.onQuestionReadAloud({
            ...match,
            transcript: slidingTranscript,
          });
        }
      };

      rec.onerror = (event) => {
        const code = event?.error ?? "";
        if (code === "not-allowed" || code === "service-not-allowed") {
          fatalError = true;
          params.onStatusChange?.("error");
        }
        // Ignore transient no-speech / network / aborted errors; onend restarts cleanly
      };

      rec.onend = () => {
        if (stopped || paused || fatalError) return;
        if (restartTimer !== null) window.clearTimeout(restartTimer);
        restartTimer = window.setTimeout(() => {
          restartTimer = null;
          startInstance();
        }, 350);
      };

      recognition = rec;
      rec.start();
    } catch {
      // Ignore InvalidStateError / start race; retry shortly if still active
      if (!stopped && !paused && !fatalError && restartTimer === null) {
        restartTimer = window.setTimeout(() => {
          restartTimer = null;
          startInstance();
        }, 600);
      }
    }
  };

  startInstance();

  return {
    supported: true,
    pause: () => {
      paused = true;
      finalChunks = [];
      latestInterim = "";
      latestInterimTs = 0;
      params.onStatusChange?.("paused");
      if (restartTimer !== null) {
        window.clearTimeout(restartTimer);
        restartTimer = null;
      }
      try {
        recognition?.stop();
      } catch {
        // Ignore stop race
      }
    },
    resume: () => {
      if (stopped || fatalError) return;
      paused = false;
      finalChunks = [];
      latestInterim = "";
      latestInterimTs = 0;
      startInstance();
    },
    clearBuffer: () => {
      finalChunks = [];
      latestInterim = "";
      latestInterimTs = 0;
    },
    stop: () => {
      stopped = true;
      paused = true;
      finalChunks = [];
      latestInterim = "";
      latestInterimTs = 0;
      if (restartTimer !== null) {
        window.clearTimeout(restartTimer);
        restartTimer = null;
      }
      try {
        recognition?.abort?.();
        recognition?.stop();
      } catch {
        // Ignore abort/stop race
      }
      recognition = null;
    },
  };
}
