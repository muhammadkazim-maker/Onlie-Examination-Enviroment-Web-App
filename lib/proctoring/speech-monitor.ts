export type SpeechGuardStatus =
  | "starting"
  | "listening"
  | "paused"
  | "unsupported"
  | "error";

export type SpeechMatchReason = "question" | "option";

export interface SpeechMatchResult {
  matched: boolean;
  reason: SpeechMatchReason | null;
  matchedWord: string;
  matchedWords: string[];
  matchedSnippet: string;
  matchType: "exact_word" | "exact_option" | "phrase" | "fuzzy_whisper" | null;
}

export interface ActiveQuestionDictionary {
  signature: string;
  distinctiveWords: Map<
    string,
    { raw: string; normalized: string; source: SpeechMatchReason }
  >;
  exactOptions: Array<{
    raw: string;
    normalized: string;
    regex: RegExp;
  }>;
  phrases: Array<{
    raw: string;
    normalized: string;
    source: SpeechMatchReason;
    regex: RegExp;
  }>;
  fuzzyCandidates: Array<{
    raw: string;
    normalized: string;
    source: SpeechMatchReason;
  }>;
}

export interface SpeechMonitorController {
  supported: boolean;
  pause: () => void;
  resume: () => void;
  clearBuffer: () => void;
  updateActiveQuestion: (
    question: { text: string; options: string[] } | null
  ) => void;
  stop: () => void;
}

const STOP_WORDS = new Set([
  "a",
  "an",
  "the",
  "and",
  "for",
  "are",
  "but",
  "not",
  "you",
  "all",
  "can",
  "had",
  "her",
  "was",
  "one",
  "our",
  "out",
  "has",
  "his",
  "how",
  "its",
  "may",
  "new",
  "now",
  "old",
  "see",
  "two",
  "way",
  "who",
  "did",
  "get",
  "let",
  "put",
  "say",
  "she",
  "too",
  "use",
  "what",
  "when",
  "where",
  "which",
  "while",
  "with",
  "from",
  "that",
  "this",
  "these",
  "those",
  "have",
  "been",
  "were",
  "will",
  "into",
  "your",
  "than",
  "then",
  "them",
  "they",
  "their",
  "there",
  "about",
  "would",
  "could",
  "should",
  "does",
  "only",
  "some",
  "very",
  "also",
  "most",
  "such",
  "each",
  "more",
  "here",
  "much",
  "both",
  "other",
  "between",
  "under",
  "after",
  "before",
  "during",
  "above",
  "below",
  "through",
  "following",
  "correct",
  "choose",
  "select",
  "statement",
  "option",
  "answer",
  "question",
  "is",
  "am",
  "be",
  "being",
  "of",
  "or",
  "in",
  "to",
  "by",
  "on",
  "at",
  "do",
  "as",
  "it",
  "if",
  "so",
  "why",
  "whom",
  "whose",
  "we",
  "he",
  "any",
  "no",
  "yes",
  "over",
  "up",
  "down",
  "just",
  "same",
  "like",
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

const DISTINCTIVE_WORD_MIN_LENGTH = 3; // Words >= 3 chars (excluding stop words)
const FUZZY_WHISPER_MIN_LENGTH = 6; // Words >= 6 chars allow Levenshtein distance <= 1
const SPEECH_RESTART_DELAY_MS = 200; // Guarded 200ms auto-restart on onend
const SPEECH_WATCHDOG_INTERVAL_MS = 3000; // 3000ms watchdog interval so Chrome never silently dies
const SPEECH_SILENT_STALL_RESET_MS = 35_000; // Refresh recognition if completely idle for 35s

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildWholeWordRegex(normalizedPhrase: string): RegExp {
  const escaped = escapeRegExp(normalizedPhrase);
  return new RegExp(`(?:^|\\s)${escaped}(?:$|\\s)`, "i");
}

/**
 * Normalizes text while preserving decimal points inside numbers (e.g. "9.8")
 * and alphanumeric symbols (e.g. "co2", "na", "ph").
 */
export function normalizePlainText(text: string): string {
  if (!text) return "";
  return text
    .toLowerCase()
    .replace(/(\d)\.(\d)/g, "$1dot$2")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .map((w) => {
      const restored = w.replace(/(\d)dot(\d)/g, "$1.$2");
      return NUMBER_WORD_MAP[restored] ?? restored;
    })
    .filter(Boolean)
    .join(" ");
}

function tokenizeWords(text: string): string[] {
  const plain = normalizePlainText(text);
  if (!plain) return [];
  return plain.split(/\s+/).filter(Boolean);
}

function normalizeWordStem(word: string): string {
  const mapped = NUMBER_WORD_MAP[word] ?? word;
  if (
    mapped.length >= 5 &&
    mapped.endsWith("s") &&
    !mapped.endsWith("ss") &&
    !mapped.endsWith("us") &&
    !mapped.endsWith("is")
  ) {
    return mapped.slice(0, -1);
  }
  return mapped;
}

export function levenshteinDistance(a: string, b: string): number {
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

/**
 * Precomputes an instant lookup dictionary for the currently active question stem
 * and all MCQ options (A, B, C, D):
 * 1. Distinctive words (length >= 3, excluding stop words)
 * 2. Exact full option answers (including short words/symbols/numbers like "Na", "CO2", "pH", "9.8", "100")
 * 3. Multi-word 2-3 word phrases from stem and options
 * 4. Fuzzy whisper candidates (length >= 6 for Levenshtein distance <= 1)
 */
export function precomputeActiveQuestionDictionary(
  questionText: string,
  options: string[]
): ActiveQuestionDictionary {
  const signature = `${questionText}\u0000${options.join("\u0001")}`;
  const distinctiveWords = new Map<
    string,
    { raw: string; normalized: string; source: SpeechMatchReason }
  >();
  const exactOptions: ActiveQuestionDictionary["exactOptions"] = [];
  const phrases: ActiveQuestionDictionary["phrases"] = [];
  const seenPhrases = new Set<string>();

  const indexSourceWordsAndPhrases = (
    rawText: string,
    source: SpeechMatchReason
  ) => {
    const tokens = tokenizeWords(rawText);
    for (const token of tokens) {
      if (STOP_WORDS.has(token)) continue;
      const stem = normalizeWordStem(token);
      if (
        token.length >= DISTINCTIVE_WORD_MIN_LENGTH &&
        !STOP_WORDS.has(stem)
      ) {
        if (!distinctiveWords.has(token)) {
          distinctiveWords.set(token, {
            raw: token,
            normalized: stem,
            source,
          });
        }
        if (stem !== token && !distinctiveWords.has(stem)) {
          distinctiveWords.set(stem, {
            raw: token,
            normalized: stem,
            source,
          });
        }
      }
    }

    // Index 2-word and 3-word phrases where at least one word is non-stop
    for (let windowSize = 2; windowSize <= 3; windowSize += 1) {
      for (let i = 0; i + windowSize <= tokens.length; i += 1) {
        const slice = tokens.slice(i, i + windowSize);
        const hasMeaningful = slice.some(
          (w) => !STOP_WORDS.has(w) && w.length >= 3
        );
        if (!hasMeaningful) continue;
        const phraseNorm = slice.join(" ");
        if (phraseNorm.length < 5 || seenPhrases.has(phraseNorm)) continue;
        seenPhrases.add(phraseNorm);
        phrases.push({
          raw: phraseNorm,
          normalized: phraseNorm,
          source,
          regex: buildWholeWordRegex(phraseNorm),
        });
      }
    }
  };

  indexSourceWordsAndPhrases(questionText, "question");

  for (const opt of options) {
    const rawTrimmed = (opt ?? "").trim();
    if (!rawTrimmed) continue;
    indexSourceWordsAndPhrases(rawTrimmed, "option");

    const normalizedOpt = normalizePlainText(rawTrimmed);
    if (normalizedOpt.length >= 1) {
      exactOptions.push({
        raw: rawTrimmed,
        normalized: normalizedOpt,
        regex: buildWholeWordRegex(normalizedOpt),
      });

      // Also index decimal spoken form e.g. "9.8" -> "9 point 8"
      if (/\d+\.\d+/.test(normalizedOpt)) {
        const spokenDecimal = normalizedOpt.replace(
          /(\d+)\.(\d+)/g,
          "$1 point $2"
        );
        exactOptions.push({
          raw: rawTrimmed,
          normalized: spokenDecimal,
          regex: buildWholeWordRegex(spokenDecimal),
        });
      }
    }
  }

  const fuzzyCandidates: ActiveQuestionDictionary["fuzzyCandidates"] = [];
  const seenFuzzy = new Set<string>();
  for (const entry of distinctiveWords.values()) {
    if (
      entry.raw.length >= FUZZY_WHISPER_MIN_LENGTH &&
      !seenFuzzy.has(entry.raw)
    ) {
      seenFuzzy.add(entry.raw);
      fuzzyCandidates.push(entry);
    }
  }

  return {
    signature,
    distinctiveWords,
    exactOptions,
    phrases,
    fuzzyCandidates,
  };
}

/**
 * Matches a single normalized or raw transcript alternative against a precomputed
 * ActiveQuestionDictionary. Never matches general unrelated speech.
 */
export function matchAlternativeAgainstDictionary(
  transcript: string,
  dict: ActiveQuestionDictionary
): SpeechMatchResult {
  const plain = normalizePlainText(transcript);
  if (!plain) {
    return {
      matched: false,
      reason: null,
      matchedWord: "",
      matchedWords: [],
      matchedSnippet: "",
      matchType: null,
    };
  }

  // 1. Check exact full MCQ option values (including short answers like "Na", "CO2", "pH", "9.8", "100")
  for (const opt of dict.exactOptions) {
    if (opt.regex.test(plain)) {
      return {
        matched: true,
        reason: "option",
        matchedWord: opt.raw,
        matchedWords: [opt.raw],
        matchedSnippet: opt.raw,
        matchType: "exact_option",
      };
    }
  }

  // 2. Check 2-3 word phrases from active question stem or options
  for (const phrase of dict.phrases) {
    if (phrase.regex.test(plain)) {
      return {
        matched: true,
        reason: phrase.source,
        matchedWord: phrase.raw,
        matchedWords: [phrase.raw],
        matchedSnippet: phrase.raw,
        matchType: "phrase",
      };
    }
  }

  const spokenTokens = plain.split(/\s+/).filter(Boolean);

  // 3. Exact word-boundary match on ANY single distinctive word (>= 3 chars) from question or options
  for (const token of spokenTokens) {
    const direct = dict.distinctiveWords.get(token);
    if (direct) {
      return {
        matched: true,
        reason: direct.source,
        matchedWord: direct.raw,
        matchedWords: [direct.raw],
        matchedSnippet: direct.raw,
        matchType: "exact_word",
      };
    }
    const stem = normalizeWordStem(token);
    const stemmed = dict.distinctiveWords.get(stem);
    if (stemmed) {
      return {
        matched: true,
        reason: stemmed.source,
        matchedWord: stemmed.raw,
        matchedWords: [stemmed.raw],
        matchedSnippet: stemmed.raw,
        matchType: "exact_word",
      };
    }
  }

  // 4. Fuzzy Whisper Match: For distinctive words of length >= 6, allow Levenshtein distance <= 1
  for (const token of spokenTokens) {
    if (token.length < FUZZY_WHISPER_MIN_LENGTH - 1) continue;
    if (STOP_WORDS.has(token)) continue;
    for (const candidate of dict.fuzzyCandidates) {
      if (
        levenshteinDistance(token, candidate.raw) <= 1 ||
        levenshteinDistance(token, candidate.normalized) <= 1
      ) {
        return {
          matched: true,
          reason: candidate.source,
          matchedWord: candidate.raw,
          matchedWords: [candidate.raw],
          matchedSnippet: candidate.raw,
          matchType: "fuzzy_whisper",
        };
      }
    }
  }

  return {
    matched: false,
    reason: null,
    matchedWord: "",
    matchedWords: [],
    matchedSnippet: "",
    matchType: null,
  };
}

export function doesSpeechMatchActiveQuestion(
  transcript: string,
  questionText: string,
  options: string[]
): SpeechMatchResult {
  const dict = precomputeActiveQuestionDictionary(questionText, options);
  return matchAlternativeAgainstDictionary(transcript, dict);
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
      updateActiveQuestion: () => {},
      stop: () => {},
    };
  }

  let isMounted = true;
  let paused = false;
  let isRunning = false;
  let lastErrorCode: string | null = null;
  let lastActivityAt = Date.now();
  let restartTimer: number | null = null;
  let watchdogTimer: number | null = null;
  let recognition: BrowserSpeechRecognition | null = null;

  // Track the result index baseline when the active question changes so old
  // speech segments from a previous question never re-trigger on navigation.
  let minValidResultIndex = 0;
  let latestResultCount = 0;
  const processedSegmentsForQuestion = new Set<string>();

  const initialQ = params.getActiveQuestion();
  let cachedDict: ActiveQuestionDictionary | null = initialQ
    ? precomputeActiveQuestionDictionary(initialQ.text, initialQ.options)
    : null;

  const ensureLatestDictionary = (): ActiveQuestionDictionary | null => {
    const q = params.getActiveQuestion();
    if (!q || (!q.text && (!q.options || q.options.length === 0))) {
      cachedDict = null;
      return null;
    }
    const sig = `${q.text}\u0000${(q.options ?? []).join("\u0001")}`;
    if (!cachedDict || cachedDict.signature !== sig) {
      cachedDict = precomputeActiveQuestionDictionary(q.text, q.options ?? []);
      minValidResultIndex = latestResultCount;
      processedSegmentsForQuestion.clear();
    }
    return cachedDict;
  };

  const clearRestartTimer = () => {
    if (restartTimer !== null) {
      window.clearTimeout(restartTimer);
      restartTimer = null;
    }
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
      rec.maxAlternatives = 5; // Inspect all top 5 alternatives 0..4 for whisper sensitivity
      rec.lang = params.lang ?? "en-IN";
      recognition = rec;
      isRunning = true;
      lastErrorCode = null;
      lastActivityAt = Date.now();
      minValidResultIndex = 0;
      latestResultCount = 0;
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

          lastActivityAt = Date.now();
          latestResultCount = event.results.length;

          const dict = ensureLatestDictionary();
          if (!dict) return;

          // Strictly start from event.resultIndex (and never re-inspect results from an older question)
          const startIdx = Math.max(
            0,
            event.resultIndex ?? 0,
            minValidResultIndex
          );

          for (let i = startIdx; i < event.results.length; i += 1) {
            const result = event.results[i];
            if (!result) continue;

            const altCount = Math.min(5, result.length || 0);
            for (let altIdx = 0; altIdx < altCount; altIdx += 1) {
              const alt = result[altIdx];
              const transcript = alt?.transcript?.trim() ?? "";
              if (!transcript) continue;

              const segKey = `${i}:${altIdx}:${transcript.toLowerCase()}`;
              if (processedSegmentsForQuestion.has(segKey)) {
                continue;
              }
              processedSegmentsForQuestion.add(segKey);

              const match = matchAlternativeAgainstDictionary(transcript, dict);
              if (match.matched) {
                // Advance minValidResultIndex past this matched segment so we don't double-fire on the same utterance
                minValidResultIndex = i + 1;
                processedSegmentsForQuestion.clear();
                params.onQuestionReadAloud({
                  ...match,
                  transcript,
                });
                return;
              }
            }
          }
        } catch {
          // Never crash exam on transient recognition event parsing
        }
      };

      rec.onerror = (event) => {
        if (recognition !== rec) return;
        const code = event?.error ?? "unknown";
        lastErrorCode = code;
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
              ? 1000
              : SPEECH_RESTART_DELAY_MS;
        scheduleRestart(backoffMs);
      };

      rec.start();
    } catch {
      isRunning = false;
      recognition = null;
      scheduleRestart(600);
    }
  };

  startInstance();

  // 3000ms unbreakable watchdog: restarts Chrome SpeechRecognition if silently killed or stalled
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
      processedSegmentsForQuestion.clear();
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
      processedSegmentsForQuestion.clear();
      startInstance();
    },
    clearBuffer: () => {
      minValidResultIndex = latestResultCount;
      processedSegmentsForQuestion.clear();
    },
    updateActiveQuestion: (
      question: { text: string; options: string[] } | null
    ) => {
      if (!question) {
        cachedDict = null;
      } else {
        cachedDict = precomputeActiveQuestionDictionary(
          question.text,
          question.options ?? []
        );
      }
      minValidResultIndex = latestResultCount;
      processedSegmentsForQuestion.clear();
    },
    stop: () => {
      isMounted = false;
      paused = true;
      isRunning = false;
      processedSegmentsForQuestion.clear();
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
