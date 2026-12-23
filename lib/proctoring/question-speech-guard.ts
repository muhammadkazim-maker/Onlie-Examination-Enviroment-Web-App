export type QuestionSpeechGuardStatus =
  | "starting"
  | "listening"
  | "paused"
  | "unsupported"
  | "permission_denied"
  | "error";

export type QuestionSpeechMatchKind = "phrase" | "exact_word" | "fuzzy_word" | "option_keyword";

export interface QuestionSpeechMatchResult {
  matched: boolean;
  matchedTerm: string;
  spokenToken: string;
  transcript: string;
  source: "question" | "option" | null;
  kind: QuestionSpeechMatchKind | null;
}

export interface QuestionSpeechInput {
  text: string;
  options: string[];
}

export interface QuestionSpeechIndex {
  signature: string;
  distinctiveWords: Map<string, "question" | "option">;
  fuzzyWords: Array<{ word: string; source: "question" | "option" }>;
  phrases: Map<string, "question" | "option">;
  keywordCount: number;
}

export interface QuestionSpeechGuardController {
  supported: boolean;
  updateActiveQuestion: (question: QuestionSpeechInput | null) => void;
  pause: () => void;
  resume: () => void;
  reArmFromUserGesture: () => void;
  clearDeduplication: () => void;
  getKeywordCount: () => number;
  getStatus: () => QuestionSpeechGuardStatus;
  stop: () => void;
}

export const QUESTION_SPEECH_COOLDOWN_MS = 4000;
const RESTART_BACKOFF_MIN_MS = 280;
const RESTART_BACKOFF_MAX_MS = 500;
const MAX_CONSECUTIVE_PERM_ERRORS = 1;

/**
 * Strict English stop-word exclusion set preventing false positives from
 * unrelated conversation, family voices, or casual filler speech.
 */
export const QUESTION_SPEECH_STOP_WORDS = new Set<string>([
  "a",
  "an",
  "the",
  "is",
  "are",
  "was",
  "were",
  "am",
  "be",
  "been",
  "being",
  "in",
  "on",
  "at",
  "to",
  "of",
  "for",
  "by",
  "with",
  "about",
  "into",
  "through",
  "during",
  "before",
  "after",
  "above",
  "below",
  "from",
  "up",
  "down",
  "out",
  "off",
  "over",
  "under",
  "and",
  "or",
  "but",
  "nor",
  "so",
  "yet",
  "not",
  "no",
  "yes",
  "it",
  "its",
  "this",
  "that",
  "these",
  "those",
  "i",
  "you",
  "he",
  "she",
  "we",
  "they",
  "me",
  "him",
  "her",
  "us",
  "them",
  "my",
  "your",
  "his",
  "our",
  "their",
  "what",
  "which",
  "who",
  "whom",
  "whose",
  "where",
  "when",
  "why",
  "how",
  "do",
  "does",
  "did",
  "done",
  "have",
  "has",
  "had",
  "can",
  "could",
  "will",
  "would",
  "shall",
  "should",
  "may",
  "might",
  "must",
  "very",
  "just",
  "only",
  "also",
  "too",
  "more",
  "most",
  "some",
  "any",
  "all",
  "each",
  "few",
  "many",
  "much",
  "other",
  "such",
  "than",
  "then",
  "there",
  "here",
  "now",
  "well",
  "ok",
  "okay",
  "hello",
  "hi",
  "hey",
  "wait",
  "please",
  "sorry",
  "one",
  "two",
  "three",
]);

/**
 * Important short academic / scientific tokens allowed when they explicitly
 * appear in the currently active exam question or its options.
 */
export const ALLOWED_SHORT_ACADEMIC_TOKENS = new Set<string>([
  "ph",
  "dna",
  "rna",
  "atp",
  "cpu",
  "ram",
  "rom",
  "sql",
  "co2",
  "h2o",
  "nacl",
  "lan",
  "wan",
  "url",
  "api",
  "ohm",
  "ion",
  "emf",
  "kpa",
  "ac",
  "dc",
  "uv",
  "ir",
  "sin",
  "cos",
  "tan",
  "log",
  "gcd",
  "lcm",
]);

/**
 * Multi-word exam template phrases allowed even when composed mostly of stop words.
 */
const ALLOWED_STOPWORD_PHRASES = new Set<string>([
  "all of the above",
  "none of the above",
  "all of these",
  "none of these",
  "which of the following",
  "both a and b",
  "both of these",
  "both of them",
  "none of them",
  "all of them",
]);

const CONTRACTION_REPLACEMENTS: Array<[RegExp, string]> = [
  [/\bwhat's\b/g, "what is"],
  [/\bwho's\b/g, "who is"],
  [/\bwhere's\b/g, "where is"],
  [/\bwhen's\b/g, "when is"],
  [/\bwhy's\b/g, "why is"],
  [/\bhow's\b/g, "how is"],
  [/\bit's\b/g, "it is"],
  [/\bthat's\b/g, "that is"],
  [/\bthere's\b/g, "there is"],
  [/\bisn't\b/g, "is not"],
  [/\baren't\b/g, "are not"],
  [/\bwasn't\b/g, "was not"],
  [/\bweren't\b/g, "were not"],
  [/\bdon't\b/g, "do not"],
  [/\bdoesn't\b/g, "does not"],
  [/\bdidn't\b/g, "did not"],
  [/\bcan't\b/g, "cannot"],
  [/\bwon't\b/g, "will not"],
  [/\bshouldn't\b/g, "should not"],
  [/\bwouldn't\b/g, "would not"],
  [/\bcouldn't\b/g, "could not"],
  [/\bhaven't\b/g, "have not"],
  [/\bhasn't\b/g, "has not"],
  [/\bhadn't\b/g, "had not"],
  [/\bthey're\b/g, "they are"],
  [/\bwe're\b/g, "we are"],
  [/\byou're\b/g, "you are"],
  [/\bi'm\b/g, "i am"],
];

/**
 * Strips HTML tags, LaTeX commands/delimiters, punctuation, normalizes contractions,
 * lowercases, and collapses whitespace into clean searchable tokens.
 */
export function normalizeSpeechText(raw: string): string {
  if (!raw) return "";
  let s = raw.toLowerCase();
  // Strip HTML tags
  s = s.replace(/<[^>]*>/g, " ");
  // Strip common HTML entities
  s = s.replace(/&nbsp;/g, " ").replace(/&[a-z0-9#]+;/g, " ");
  // Unwrap simple LaTeX commands while keeping inner text (e.g. \text{force} -> force)
  s = s.replace(/\\[a-zA-Z]+\{([^}]*)\}/g, " $1 ");
  s = s.replace(/\\[a-zA-Z]+/g, " ");
  // Replace curly/typographic apostrophes with standard apostrophe for contraction rules
  s = s.replace(/[\u2018\u2019`]/g, "'");
  for (const [pattern, replacement] of CONTRACTION_REPLACEMENTS) {
    s = s.replace(pattern, replacement);
  }
  // Remove remaining punctuation & math/LaTeX delimiters while keeping letters, digits, spaces
  s = s.replace(/[^a-z0-9\s]/g, " ");
  // Collapse whitespace
  return s.replace(/\s+/g, " ").trim();
}

function tokenizeNormalized(normalized: string): string[] {
  if (!normalized) return [];
  return normalized.split(" ").filter(Boolean);
}

/**
 * Fast bounded Levenshtein edit distance (exits early once min row > maxDist).
 */
export function levenshteinWithin(a: string, b: string, maxDist = 1): number {
  if (a === b) return 0;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > maxDist) return maxDist + 1;
  if (la === 0) return lb;
  if (lb === 0) return la;

  let prev = new Array<number>(lb + 1);
  let curr = new Array<number>(lb + 1);
  for (let j = 0; j <= lb; j += 1) {
    prev[j] = j;
  }

  for (let i = 1; i <= la; i += 1) {
    curr[0] = i;
    let rowMin = curr[0];
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= lb; j += 1) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const val = Math.min(
        (prev[j] ?? maxDist + 1) + 1,
        (curr[j - 1] ?? maxDist + 1) + 1,
        (prev[j - 1] ?? maxDist + 1) + cost
      );
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  return prev[lb] ?? maxDist + 1;
}

function isPurelyStopWords(tokens: string[]): boolean {
  return tokens.every((t) => QUESTION_SPEECH_STOP_WORDS.has(t));
}

function isAllowedStandaloneOptionWord(word: string): boolean {
  return word === "true" || word === "false";
}

function indexPhraseNgrams(
  tokens: string[],
  source: "question" | "option",
  phrases: Map<string, "question" | "option">
): void {
  if (tokens.length < 2) return;

  for (let n = 2; n <= 3; n += 1) {
    if (tokens.length < n) continue;
    for (let i = 0; i <= tokens.length - n; i += 1) {
      const slice = tokens.slice(i, i + n);
      const phrase = slice.join(" ");
      // Only allow pure stop-word phrases when they are known exam option/stem templates
      if (isPurelyStopWords(slice)) {
        if (!ALLOWED_STOPWORD_PHRASES.has(phrase)) continue;
      } else {
        // Require at least one meaningful word >= 3 chars or allowed academic token
        const hasAnchor = slice.some(
          (t) =>
            !QUESTION_SPEECH_STOP_WORDS.has(t) &&
            (t.length >= 3 || ALLOWED_SHORT_ACADEMIC_TOKENS.has(t))
        );
        if (!hasAnchor) continue;
      }
      if (!phrases.has(phrase)) {
        phrases.set(phrase, source);
      }
    }
  }

  // Also explicitly include full normalized exam template phrases (e.g. 4-word "all of the above")
  const joined = tokens.join(" ");
  for (const template of ALLOWED_STOPWORD_PHRASES) {
    if (joined.includes(template) && !phrases.has(template)) {
      phrases.set(template, source);
    }
  }
}

/**
 * Builds an optimized lookup index for the currently displayed exam question
 * and all of its answer options.
 */
export function buildQuestionSpeechIndex(
  question: QuestionSpeechInput | null
): QuestionSpeechIndex {
  const distinctiveWords = new Map<string, "question" | "option">();
  const fuzzyWords: Array<{ word: string; source: "question" | "option" }> = [];
  const fuzzySeen = new Set<string>();
  const phrases = new Map<string, "question" | "option">();

  if (!question) {
    return {
      signature: "",
      distinctiveWords,
      fuzzyWords,
      phrases,
      keywordCount: 0,
    };
  }

  const options = Array.isArray(question.options) ? question.options : [];
  const signature = `${question.text || ""}\u0000${options.join("\u0001")}`;

  const addWord = (word: string, source: "question" | "option") => {
    if (!word) return;
    if (!distinctiveWords.has(word)) {
      distinctiveWords.set(word, source);
    }
    if (word.length >= 6 && !fuzzySeen.has(word)) {
      fuzzySeen.add(word);
      fuzzyWords.push({ word, source });
    }
  };

  // Index question stem
  const stemNorm = normalizeSpeechText(question.text || "");
  const stemTokens = tokenizeNormalized(stemNorm);
  for (const token of stemTokens) {
    if (QUESTION_SPEECH_STOP_WORDS.has(token)) continue;
    if (token.length >= 4 || ALLOWED_SHORT_ACADEMIC_TOKENS.has(token)) {
      addWord(token, "question");
    }
  }
  indexPhraseNgrams(stemTokens, "question", phrases);

  // Index every option
  for (const optRaw of options) {
    const optNorm = normalizeSpeechText(optRaw || "");
    const optTokens = tokenizeNormalized(optNorm);
    const isSingleWordOption = optTokens.length === 1;

    for (const token of optTokens) {
      if (isSingleWordOption && isAllowedStandaloneOptionWord(token)) {
        addWord(token, "option");
        continue;
      }
      if (QUESTION_SPEECH_STOP_WORDS.has(token)) continue;
      if (token.length >= 4 || ALLOWED_SHORT_ACADEMIC_TOKENS.has(token)) {
        addWord(token, "option");
      }
    }
    indexPhraseNgrams(optTokens, "option", phrases);
  }

  return {
    signature,
    distinctiveWords,
    fuzzyWords,
    phrases,
    keywordCount: distinctiveWords.size + phrases.size,
  };
}

/**
 * Matches a single spoken transcript string against the active question/option index.
 * Strictly ignores unrelated chatter, stop-word-only phrases, and ambient noise.
 */
export function matchTranscriptAgainstQuestionIndex(
  transcript: string,
  index: QuestionSpeechIndex
): QuestionSpeechMatchResult {
  const empty: QuestionSpeechMatchResult = {
    matched: false,
    matchedTerm: "",
    spokenToken: "",
    transcript,
    source: null,
    kind: null,
  };

  if (!transcript || index.keywordCount === 0) return empty;

  const norm = normalizeSpeechText(transcript);
  if (!norm) return empty;
  const tokens = tokenizeNormalized(norm);
  if (tokens.length === 0) return empty;

  // 1) Check multi-word phrases / spoken lines first (2-word, 3-word, or 4-word templates)
  if (tokens.length >= 2 && index.phrases.size > 0) {
    const padded = ` ${norm} `;
    for (const [phrase, source] of index.phrases.entries()) {
      if (padded.includes(` ${phrase} `)) {
        return {
          matched: true,
          matchedTerm: phrase,
          spokenToken: phrase,
          transcript,
          source,
          kind: "phrase",
        };
      }
    }
  }

  // 2) Exact distinctive content word / short academic token / standalone option word match
  for (const token of tokens) {
    const src = index.distinctiveWords.get(token);
    if (src) {
      return {
        matched: true,
        matchedTerm: token,
        spokenToken: token,
        transcript,
        source: src,
        kind: isAllowedStandaloneOptionWord(token) ? "option_keyword" : "exact_word",
      };
    }
  }

  // 3) Accent-tolerant fuzzy match (Levenshtein distance <= 1 for words >= 6 chars)
  if (index.fuzzyWords.length > 0) {
    for (const token of tokens) {
      if (token.length < 6 || QUESTION_SPEECH_STOP_WORDS.has(token)) continue;
      for (const entry of index.fuzzyWords) {
        if (Math.abs(token.length - entry.word.length) > 1) continue;
        if (levenshteinWithin(token, entry.word, 1) <= 1) {
          return {
            matched: true,
            matchedTerm: entry.word,
            spokenToken: token,
            transcript,
            source: entry.source,
            kind: "fuzzy_word",
          };
        }
      }
    }
  }

  return empty;
}

interface BrowserSpeechRecognitionAlternative {
  transcript: string;
  confidence?: number;
}

interface BrowserSpeechRecognitionResult {
  isFinal: boolean;
  length: number;
  [index: number]: BrowserSpeechRecognitionAlternative;
}

interface BrowserSpeechRecognitionEvent extends Event {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: BrowserSpeechRecognitionResult;
  };
}

interface BrowserSpeechRecognitionErrorEvent extends Event {
  error: string;
  message?: string;
}

interface BrowserSpeechRecognitionInstance extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  lang: string;
  onstart: ((this: BrowserSpeechRecognitionInstance, ev: Event) => unknown) | null;
  onresult:
    | ((this: BrowserSpeechRecognitionInstance, ev: BrowserSpeechRecognitionEvent) => unknown)
    | null;
  onerror:
    | ((this: BrowserSpeechRecognitionInstance, ev: BrowserSpeechRecognitionErrorEvent) => unknown)
    | null;
  onend: ((this: BrowserSpeechRecognitionInstance, ev: Event) => unknown) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => BrowserSpeechRecognitionInstance;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function isQuestionSpeechRecognitionSupported(): boolean {
  return getSpeechRecognitionCtor() !== null;
}

/**
 * Starts the dedicated Question & Option Speech Guard powered solely by
 * Web Speech API (`SpeechRecognition` / `webkitSpeechRecognition`).
 * - Evaluates `interimResults` immediately across `maxAlternatives = 3`.
 * - Ignores unrelated voices, stop words, ambient room chatter, and noise.
 * - Deduplicates matched result indices & enforces a 4000ms cooldown.
 * - Auto-restarts smoothly on `onend` / transient `no-speech` / `network` errors.
 * - Never infinite-loops on permission denial or unsupported browsers.
 */
export function startQuestionSpeechGuard(params: {
  lang?: string;
  cooldownMs?: number;
  getActiveQuestion: () => QuestionSpeechInput | null;
  onMatch: (match: QuestionSpeechMatchResult) => void;
  onStatusChange?: (status: QuestionSpeechGuardStatus, detail?: string) => void;
  onTranscriptHeard?: (transcript: string) => void;
}): QuestionSpeechGuardController {
  const Ctor = getSpeechRecognitionCtor();
  const cooldownMs = params.cooldownMs ?? QUESTION_SPEECH_COOLDOWN_MS;
  let currentIndex = buildQuestionSpeechIndex(params.getActiveQuestion());
  let currentStatus: QuestionSpeechGuardStatus = Ctor ? "starting" : "unsupported";

  const emitStatus = (next: QuestionSpeechGuardStatus, detail?: string) => {
    if (currentStatus !== next || detail) {
      currentStatus = next;
      params.onStatusChange?.(next, detail);
    }
  };

  if (!Ctor) {
    emitStatus("unsupported", "Voice Guard Unavailable in this browser.");
    return {
      supported: false,
      updateActiveQuestion: (q) => {
        currentIndex = buildQuestionSpeechIndex(q);
      },
      pause: () => {},
      resume: () => {},
      reArmFromUserGesture: () => {},
      clearDeduplication: () => {},
      getKeywordCount: () => currentIndex.keywordCount,
      getStatus: () => "unsupported",
      stop: () => {},
    };
  }

  let recognition: BrowserSpeechRecognitionInstance | null = null;
  let stopped = false;
  let paused = false;
  let running = false;
  let permissionDenied = false;
  let consecutivePermErrors = 0;
  let restartTimer: number | null = null;
  let restartAttempt = 0;
  let lastTriggerAtMs = 0;
  const triggeredResultKeys = new Set<string>();

  const clearRestartTimer = () => {
    if (restartTimer !== null) {
      window.clearTimeout(restartTimer);
      restartTimer = null;
    }
  };

  const scheduleRestart = (delayMs?: number) => {
    clearRestartTimer();
    if (stopped || paused || permissionDenied) return;
    if (typeof document !== "undefined" && document.hidden) return;
    const baseDelay =
      delayMs ??
      Math.min(
        RESTART_BACKOFF_MAX_MS,
        RESTART_BACKOFF_MIN_MS + restartAttempt * 75
      );
    restartTimer = window.setTimeout(() => {
      restartTimer = null;
      startInstance();
    }, baseDelay);
  };

  const destroyInstance = () => {
    if (!recognition) return;
    const inst = recognition;
    recognition = null;
    running = false;
    inst.onstart = null;
    inst.onresult = null;
    inst.onerror = null;
    inst.onend = null;
    try {
      inst.abort();
    } catch {
      // Ignore abort errors on teardown
    }
  };

  const startInstance = () => {
    if (stopped || paused || permissionDenied || running) return;
    if (typeof document !== "undefined" && document.hidden) return;

    destroyInstance();

    let inst: BrowserSpeechRecognitionInstance;
    try {
      inst = new Ctor();
    } catch {
      emitStatus("error", "Voice Guard could not start.");
      return;
    }

    recognition = inst;
    inst.continuous = true;
    inst.interimResults = true;
    inst.maxAlternatives = 3;
    inst.lang = params.lang ?? "en-US";

    inst.onstart = () => {
      if (stopped || paused) {
        try {
          inst.abort();
        } catch {
          // Ignore
        }
        return;
      }
      running = true;
      restartAttempt = 0;
      consecutivePermErrors = 0;
      emitStatus("listening");
    };

    inst.onresult = (event) => {
      if (stopped || paused) return;

      // Refresh index defensively if active question changed before effect ran
      const liveQ = params.getActiveQuestion();
      const liveSig = liveQ
        ? `${liveQ.text || ""}\u0000${(liveQ.options ?? []).join("\u0001")}`
        : "";
      if (liveSig !== currentIndex.signature) {
        currentIndex = buildQuestionSpeechIndex(liveQ);
        triggeredResultKeys.clear();
      }
      if (currentIndex.keywordCount === 0) return;

      const startIdx = Math.max(0, event.resultIndex ?? 0);
      const totalResults = event.results?.length ?? 0;

      for (let i = startIdx; i < totalResults; i += 1) {
        const result = event.results[i];
        if (!result || result.length === 0) continue;
        const slotKey = `${currentIndex.signature}::slot::${i}`;
        if (triggeredResultKeys.has(slotKey)) continue;

        const altLimit = Math.min(3, result.length);
        for (let altIdx = 0; altIdx < altLimit; altIdx += 1) {
          const transcript = (result[altIdx]?.transcript ?? "").trim();
          if (!transcript) continue;

          if (altIdx === 0) {
            params.onTranscriptHeard?.(transcript);
          }

          const match = matchTranscriptAgainstQuestionIndex(
            transcript,
            currentIndex
          );
          if (!match.matched) continue;

          const dedupKey = `${currentIndex.signature}::${i}::${match.matchedTerm}`;
          if (triggeredResultKeys.has(dedupKey)) {
            break;
          }

          const now = Date.now();
          if (now - lastTriggerAtMs < cooldownMs) {
            break;
          }

          lastTriggerAtMs = now;
          triggeredResultKeys.add(dedupKey);
          triggeredResultKeys.add(slotKey);

          params.onMatch(match);
          return;
        }
      }
    };

    inst.onerror = (event) => {
      if (stopped) return;
      const errCode = String(event.error || "").toLowerCase();

      if (errCode === "not-allowed" || errCode === "service-not-allowed") {
        consecutivePermErrors += 1;
        if (consecutivePermErrors >= MAX_CONSECUTIVE_PERM_ERRORS) {
          permissionDenied = true;
          clearRestartTimer();
          emitStatus(
            "permission_denied",
            "Mic Permission Required — enable microphone access for Question Voice Guard."
          );
        }
        return;
      }

      if (errCode === "no-speech" || errCode === "aborted") {
        // Expected transient events; onend will smoothly restart with small backoff
        return;
      }

      if (errCode === "network" || errCode === "audio-capture") {
        restartAttempt = Math.min(4, restartAttempt + 1);
        emitStatus("starting");
        return;
      }

      restartAttempt = Math.min(4, restartAttempt + 1);
      emitStatus("error", `Speech guard paused (${errCode || "unknown"}).`);
    };

    inst.onend = () => {
      running = false;
      recognition = null;
      if (stopped || paused || permissionDenied) return;
      scheduleRestart();
    };

    try {
      emitStatus("starting");
      inst.start();
    } catch {
      running = false;
      recognition = null;
      restartAttempt = Math.min(4, restartAttempt + 1);
      scheduleRestart(RESTART_BACKOFF_MAX_MS);
    }
  };

  // Start immediately (safe when invoked inside Start Exam user gesture)
  startInstance();

  const onVisibilityChange = () => {
    if (stopped) return;
    if (typeof document !== "undefined" && document.hidden) {
      clearRestartTimer();
      destroyInstance();
    } else if (!paused && !permissionDenied) {
      scheduleRestart(RESTART_BACKOFF_MIN_MS);
    }
  };
  document.addEventListener("visibilitychange", onVisibilityChange);

  // Clean one-time gesture recovery in case mobile browser blocks initial auto-start
  const onFirstInteraction = () => {
    if (stopped || paused || running) return;
    if (permissionDenied) return;
    startInstance();
  };
  document.addEventListener("pointerdown", onFirstInteraction, { passive: true });
  document.addEventListener("keydown", onFirstInteraction, { passive: true });

  return {
    supported: true,
    updateActiveQuestion: (question) => {
      const next = buildQuestionSpeechIndex(question);
      if (next.signature !== currentIndex.signature) {
        currentIndex = next;
        triggeredResultKeys.clear();
        lastTriggerAtMs = 0;
      }
    },
    pause: () => {
      paused = true;
      clearRestartTimer();
      destroyInstance();
      if (!permissionDenied) {
        emitStatus("paused");
      }
    },
    resume: () => {
      paused = false;
      if (!stopped && !permissionDenied) {
        startInstance();
      }
    },
    reArmFromUserGesture: () => {
      if (stopped) return;
      permissionDenied = false;
      consecutivePermErrors = 0;
      restartAttempt = 0;
      paused = false;
      clearRestartTimer();
      if (!running) {
        startInstance();
      }
    },
    clearDeduplication: () => {
      triggeredResultKeys.clear();
    },
    getKeywordCount: () => currentIndex.keywordCount,
    getStatus: () => currentStatus,
    stop: () => {
      stopped = true;
      clearRestartTimer();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      document.removeEventListener("pointerdown", onFirstInteraction);
      document.removeEventListener("keydown", onFirstInteraction);
      destroyInstance();
    },
  };
}
