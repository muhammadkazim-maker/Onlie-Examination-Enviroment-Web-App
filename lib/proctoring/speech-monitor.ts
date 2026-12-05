export type SpeechGuardStatus =
  | "starting"
  | "listening"
  | "paused"
  | "unsupported"
  | "error";

export type SpeechMatchReason =
  | "question"
  | "option"
  | "assistant"
  | "general_speech";

export interface SpeechMatchResult {
  matched: boolean;
  reason: SpeechMatchReason | null;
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
  "from",
  "this",
  "these",
  "those",
  "does",
  "do",
  "did",
  "have",
  "has",
  "had",
  "not",
  "can",
  "could",
  "will",
  "would",
  "should",
  "as",
  "it",
  "its",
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
  "just",
  "very",
  "also",
  "only",
  "such",
  "more",
  "most",
  "same",
  "like",
  "here",
  "there",
  "them",
  "been",
]);

/**
 * Common cheating / help / voice-assistant phrases (English + Romanized Urdu).
 */
const CHEAT_AND_ASSISTANT_PHRASES = [
  "hey siri",
  "ok google",
  "okay google",
  "hey google",
  "alexa",
  "hey chatgpt",
  "chatgpt",
  "chat gpt",
  "hey gemini",
  "google",
  "tell me",
  "what is",
  "answer",
  "option",
  "help",
  "batao",
  "bata do",
  "kya hai",
  "kya h",
];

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

const ROLLING_WINDOW_MS = 10_000; // Last 10 seconds of recognized speech
const DISTINCTIVE_WORD_MIN_LENGTH = 4; // Even 1 distinctive >= 4-char question/option keyword triggers
const GENERAL_SPEECH_MIN_WORDS = 3; // Any sustained spoken phrase of 3+ words triggers voice_detected
const SPEECH_RESTART_DELAY_MS = 300; // Guarded 300ms restart on onend
const SPEECH_WATCHDOG_INTERVAL_MS = 5000; // 5000ms watchdog interval to auto-heal silent Chrome stalls
const SPEECH_SILENT_STALL_RESET_MS = 45_000; // Soft refresh if no recognition lifecycle event for 45s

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

  if (target.length >= 5 && spoken.length >= 5) {
    if (target.slice(0, 5) === spoken.slice(0, 5)) return true;
    if (target.startsWith(spoken) || spoken.startsWith(target)) return true;
  }

  if (
    (target.length >= 4 && spoken.length >= 6 && spoken.startsWith(target)) ||
    (spoken.length >= 4 && target.length >= 6 && target.startsWith(spoken))
  ) {
    return true;
  }

  if (
    (target === "ion" && spoken.startsWith("ion")) ||
    (spoken === "ion" && target.startsWith("ion"))
  ) {
    return true;
  }

  if (target.length >= 6 && spoken.length >= 6) {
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

  // Condition 1: Common cheating / help / voice-assistant phrases (English + Urdu)
  for (const phrase of CHEAT_AND_ASSISTANT_PHRASES) {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(`(?:^|\\s)${escaped}(?:$|\\s)`, "i");
    if (regex.test(plainTranscript)) {
      return {
        matched: true,
        reason: "assistant",
        matchedWords: [phrase],
        matchedSnippet: extractCompactSnippet(transcript, [phrase]),
        matchRatio: 1,
      };
    }
  }

  const spokenTokens = Array.from(
    new Set(normalizeExamSpeechTokens(transcript))
  );

  // Condition 2: Active exam question / options keyword matching
  if (spokenTokens.length > 0) {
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
    if (allKeywords.length > 0) {
      const matchedEntries: KeywordEntry[] = [];
      for (const kw of allKeywords) {
        if (spokenTokens.some((sw) => tokensMatch(kw.normalized, sw))) {
          matchedEntries.push(kw);
        }
      }

      if (matchedEntries.length >= 2) {
        const allMatchedWords = matchedEntries.map((e) => e.raw);
        const hasQuestionWord = matchedEntries.some(
          (e) => e.source === "question"
        );
        return {
          matched: true,
          reason: hasQuestionWord ? "question" : "option",
          matchedWords: allMatchedWords,
          matchedSnippet: extractCompactSnippet(transcript, allMatchedWords),
          matchRatio: matchedEntries.length / allKeywords.length,
        };
      }

      // Match even 1 distinctive keyword (length >= 4, excluding stop words)
      const distinctiveEntry = matchedEntries.find(
        (e) =>
          e.raw.length >= DISTINCTIVE_WORD_MIN_LENGTH &&
          !STOP_WORDS.has(e.raw) &&
          !STOP_WORDS.has(e.normalized)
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
    }
  }

  // Condition 3: Any sustained spoken phrase of 3+ words triggers voice_detected
  const rawSpokenWords = stripPunctuationWords(transcript);
  if (rawSpokenWords.length >= GENERAL_SPEECH_MIN_WORDS) {
    const snippet = extractCompactSnippet(transcript, rawSpokenWords.slice(0, 4));
    return {
      matched: true,
      reason: "general_speech",
      matchedWords: rawSpokenWords.slice(0, 6),
      matchedSnippet: snippet,
      matchRatio: 0,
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
  maxAlternatives: number;
  lang: string;
  onstart?: (() => void) | null;
  onaudiostart?: (() => void) | null;
  onspeechstart?: (() => void) | null;
  onresult: ((event: SpeechRecognitionResultEvent) => void) | null;
  onerror: ((event: { error?: string; message?: string }) => void) | null;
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
  lang?: string;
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

  let isMounted = true;
  let paused = false;
  let isRunning = false;
  let lastErrorCode: string | null = null;
  let lastActivityAt = Date.now();
  let finalChunks: Array<{ text: string; ts: number }> = [];
  let latestInterim = "";
  let latestInterimTs = 0;
  let restartTimer: number | null = null;
  let watchdogTimer: number | null = null;
  let recognition: BrowserSpeechRecognition | null = null;

  const clearRestartTimer = () => {
    if (restartTimer !== null) {
      window.clearTimeout(restartTimer);
      restartTimer = null;
    }
  };

  const buildSlidingTranscript = (now: number): string => {
    finalChunks = finalChunks.filter((c) => now - c.ts <= ROLLING_WINDOW_MS);
    const parts = finalChunks.map((c) => c.text);
    if (latestInterim && now - latestInterimTs <= ROLLING_WINDOW_MS) {
      parts.push(latestInterim);
    }
    return parts.join(" ").replace(/\s+/g, " ").trim();
  };

  const scheduleRestart = (delayMs: number) => {
    if (!isMounted || paused) return;
    clearRestartTimer();
    restartTimer = window.setTimeout(() => {
      restartTimer = null;
      if (!isMounted || paused || isRunning) return;
      startInstance();
    }, delayMs);
  };

  const startInstance = () => {
    if (!isMounted || paused || isRunning) return;
    clearRestartTimer();

    try {
      const rec = new Ctor();
      rec.continuous = true;
      rec.interimResults = true;
      rec.maxAlternatives = 1;
      rec.lang = params.lang ?? "en-IN";
      recognition = rec;
      isRunning = true;
      lastErrorCode = null;
      lastActivityAt = Date.now();
      params.onStatusChange?.("starting");

      rec.onstart = () => {
        if (recognition !== rec || !isMounted || paused) return;
        lastActivityAt = Date.now();
        params.onStatusChange?.("listening");
      };

      rec.onaudiostart = () => {
        if (recognition !== rec || !isMounted) return;
        lastActivityAt = Date.now();
      };

      rec.onspeechstart = () => {
        if (recognition !== rec || !isMounted) return;
        lastActivityAt = Date.now();
      };

      rec.onresult = (event) => {
        try {
          if (recognition !== rec || !isMounted || paused) return;

          const now = Date.now();
          lastActivityAt = now;
          let nextInterim = "";
          let sawAnyTranscript = false;
          const startIdx = Math.max(0, event.resultIndex ?? 0);

          for (let i = startIdx; i < event.results.length; i += 1) {
            const result = event.results[i];
            const alt = result?.[0];
            const transcript = alt?.transcript?.trim() ?? "";
            if (!transcript) continue;

            if (result?.isFinal) {
              finalChunks.push({ text: transcript, ts: now });
              sawAnyTranscript = true;
            } else {
              nextInterim = nextInterim
                ? `${nextInterim} ${transcript}`
                : transcript;
              sawAnyTranscript = true;
            }
          }

          if (!sawAnyTranscript) return;
          latestInterim = nextInterim;
          latestInterimTs = nextInterim ? now : 0;

          const slidingTranscript = buildSlidingTranscript(now);
          if (!slidingTranscript) return;

          const activeQ = params.getActiveQuestion();
          const match = doesSpeechMatchActiveQuestion(
            slidingTranscript,
            activeQ?.text ?? "",
            activeQ?.options ?? []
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
        } catch {
          // Never crash exam on transient recognition event parsing
        }
      };

      rec.onerror = (event) => {
        if (recognition !== rec) return;
        const code = event?.error ?? "unknown";
        lastErrorCode = code;
        // Silently ignore harmless no-speech and aborted events
        if (code === "no-speech" || code === "aborted") {
          lastActivityAt = Date.now();
          return;
        }
        if (code === "not-allowed" || code === "service-not-allowed") {
          params.onStatusChange?.("error");
        }
      };

      rec.onend = () => {
        if (recognition !== rec) return;
        isRunning = false;
        recognition = null;
        if (!isMounted || paused) return;

        const backoffMs =
          lastErrorCode === "not-allowed" ||
          lastErrorCode === "service-not-allowed"
            ? 3000
            : lastErrorCode === "audio-capture" || lastErrorCode === "network"
              ? 1200
              : SPEECH_RESTART_DELAY_MS;
        scheduleRestart(backoffMs);
      };

      rec.start();
    } catch {
      isRunning = false;
      recognition = null;
      scheduleRestart(800);
    }
  };

  startInstance();

  // 5000ms unbreakable watchdog: restarts Chrome SpeechRecognition if silently killed or stalled
  watchdogTimer = window.setInterval(() => {
    try {
      if (!isMounted || paused) return;
      if (typeof document !== "undefined" && document.hidden) return;

      if (!isRunning && restartTimer === null) {
        startInstance();
        return;
      }

      if (
        isRunning &&
        recognition &&
        Date.now() - lastActivityAt > SPEECH_SILENT_STALL_RESET_MS
      ) {
        const staleRec = recognition;
        isRunning = false;
        recognition = null;
        try {
          staleRec.abort?.();
          staleRec.stop();
        } catch {
          // Ignore abort race
        }
        scheduleRestart(SPEECH_RESTART_DELAY_MS);
      }
    } catch {
      // Watchdog must never throw
    }
  }, SPEECH_WATCHDOG_INTERVAL_MS);

  return {
    supported: true,
    pause: () => {
      if (paused) return;
      paused = true;
      finalChunks = [];
      latestInterim = "";
      latestInterimTs = 0;
      clearRestartTimer();
      params.onStatusChange?.("paused");
      const activeRec = recognition;
      isRunning = false;
      recognition = null;
      try {
        activeRec?.stop();
      } catch {
        // Ignore stop race
      }
    },
    resume: () => {
      if (!isMounted) return;
      if (!paused && isRunning) return;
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
      isMounted = false;
      paused = true;
      isRunning = false;
      finalChunks = [];
      latestInterim = "";
      latestInterimTs = 0;
      clearRestartTimer();
      if (watchdogTimer !== null) {
        window.clearInterval(watchdogTimer);
        watchdogTimer = null;
      }
      const activeRec = recognition;
      recognition = null;
      try {
        activeRec?.abort?.();
        activeRec?.stop();
      } catch {
        // Ignore abort/stop race
      }
    },
  };
}
