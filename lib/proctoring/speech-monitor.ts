export interface SpeechMatchResult {
  matched: boolean;
  reason: "question" | "option" | "assistant" | null;
  matchedWords: string[];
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
  "of",
  "in",
  "to",
  "for",
  "and",
  "or",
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

const ASSISTANT_PHRASES = [
  "hey siri",
  "ok google",
  "hey google",
  "alexa",
  "chatgpt",
  "gemini tell me",
  "what is the answer",
];

const ROLLING_WINDOW_MS = 8000;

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

function normalizeToken(word: string): string {
  const mapped = NUMBER_WORD_MAP[word] ?? word;
  if (mapped.length >= 4 && mapped.endsWith("s") && !mapped.endsWith("ss")) {
    return mapped.slice(0, -1);
  }
  return mapped;
}

export function normalizeExamSpeechTokens(text: string): string[] {
  if (!text) return [];
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .map((w) => normalizeToken(w.trim()))
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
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

function tokensFuzzyMatch(target: string, spoken: string): boolean {
  if (target === spoken) return true;
  if (target.length >= 5 && spoken.length >= 5) {
    if (target.includes(spoken) || spoken.includes(target)) return true;
    if (levenshteinDistance(target, spoken) <= 1) return true;
  }
  return false;
}

function countFuzzyMatches(targetWords: string[], spokenWords: string[]): string[] {
  const matched: string[] = [];
  for (const tw of targetWords) {
    if (spokenWords.some((sw) => tokensFuzzyMatch(tw, sw))) {
      matched.push(tw);
    }
  }
  return matched;
}

export function doesSpeechMatchActiveQuestion(
  transcript: string,
  questionText: string,
  options: string[]
): SpeechMatchResult {
  const plainTranscript = normalizePlainText(transcript);
  if (!plainTranscript) {
    return { matched: false, reason: null, matchedWords: [], matchRatio: 0 };
  }

  // Rule 3: Direct AI Assistant Wake/Query Phrases
  for (const phrase of ASSISTANT_PHRASES) {
    if (plainTranscript.includes(phrase)) {
      return {
        matched: true,
        reason: "assistant",
        matchedWords: [phrase],
        matchRatio: 1,
      };
    }
  }

  const spokenTokens = Array.from(new Set(normalizeExamSpeechTokens(transcript)));
  if (spokenTokens.length === 0) {
    return { matched: false, reason: null, matchedWords: [], matchRatio: 0 };
  }

  // Rule 1: Reading the Question Aloud
  const questionTokens = Array.from(
    new Set(normalizeExamSpeechTokens(questionText))
  );
  if (questionTokens.length > 0) {
    const qMatched = countFuzzyMatches(questionTokens, spokenTokens);
    const qRatio = qMatched.length / questionTokens.length;
    if (
      qMatched.length >= 3 ||
      (questionTokens.length <= 6 && qMatched.length >= 2 && qRatio >= 0.35)
    ) {
      return {
        matched: true,
        reason: "question",
        matchedWords: qMatched,
        matchRatio: qRatio,
      };
    }
  }

  // Rule 2: Reading Any Answer Option (A-D) Aloud
  for (const opt of options) {
    const optTokens = Array.from(new Set(normalizeExamSpeechTokens(opt)));
    if (optTokens.length === 0) continue;

    if (optTokens.length <= 2) {
      const normalizedOptPhrase = optTokens.join(" ");
      const normalizedSpokenPhrase = spokenTokens.join(" ");
      if (
        normalizedOptPhrase.length >= 3 &&
        normalizedSpokenPhrase.includes(normalizedOptPhrase)
      ) {
        return {
          matched: true,
          reason: "option",
          matchedWords: optTokens,
          matchRatio: 1,
        };
      }
    } else {
      const optMatched = countFuzzyMatches(optTokens, spokenTokens);
      const optRatio = optMatched.length / optTokens.length;
      if (optMatched.length >= 2 || optRatio >= 0.5) {
        return {
          matched: true,
          reason: "option",
          matchedWords: optMatched,
          matchRatio: optRatio,
        };
      }
    }
  }

  return { matched: false, reason: null, matchedWords: [], matchRatio: 0 };
}

interface BrowserSpeechRecognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionResultEvent) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort?: () => void;
}

interface SpeechRecognitionResultEvent {
  resultIndex: number;
  results: ArrayLike<
    ArrayLike<{ transcript?: string }> & { isFinal?: boolean }
  >;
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
  onQuestionReadAloud: (result: SpeechMatchResult & { transcript: string }) => void;
}): SpeechMonitorController {
  const Ctor = getSpeechRecognitionCtor();
  if (!Ctor) {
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
  let rollingChunks: Array<{ text: string; ts: number }> = [];
  let restartTimer: number | null = null;
  let recognition: BrowserSpeechRecognition | null = null;

  const pruneAndJoinBuffer = (now: number): string => {
    rollingChunks = rollingChunks.filter(
      (c) => now - c.ts <= ROLLING_WINDOW_MS
    );
    return rollingChunks.map((c) => c.text).join(" ");
  };

  const startInstance = () => {
    if (stopped || paused) return;
    try {
      const rec = new Ctor();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = "en-US";

      rec.onresult = (event) => {
        if (stopped || paused) return;
        let chunk = "";
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const item = event.results[i]?.[0]?.transcript;
          if (item) chunk += ` ${item}`;
        }
        const trimmed = chunk.trim();
        if (!trimmed) return;

        const now = Date.now();
        rollingChunks.push({ text: trimmed, ts: now });
        const rollingTranscript = pruneAndJoinBuffer(now);

        const q = params.getActiveQuestion();
        if (!q) return;
        const match = doesSpeechMatchActiveQuestion(
          rollingTranscript,
          q.text,
          q.options
        );
        if (match.matched) {
          rollingChunks = [];
          params.onQuestionReadAloud({
            ...match,
            transcript: rollingTranscript,
          });
        }
      };

      rec.onerror = () => {
        // Ignore transient no-speech/network errors; onend handles restart
      };

      rec.onend = () => {
        if (stopped || paused) return;
        if (restartTimer !== null) window.clearTimeout(restartTimer);
        restartTimer = window.setTimeout(() => {
          restartTimer = null;
          startInstance();
        }, 300);
      };

      recognition = rec;
      rec.start();
    } catch {
      // Ignore InvalidStateError / start race
    }
  };

  startInstance();

  return {
    supported: true,
    pause: () => {
      paused = true;
      rollingChunks = [];
      if (restartTimer !== null) {
        window.clearTimeout(restartTimer);
        restartTimer = null;
      }
      try {
        recognition?.stop();
      } catch {
        // Ignore
      }
    },
    resume: () => {
      if (stopped) return;
      paused = false;
      rollingChunks = [];
      startInstance();
    },
    clearBuffer: () => {
      rollingChunks = [];
    },
    stop: () => {
      stopped = true;
      paused = true;
      rollingChunks = [];
      if (restartTimer !== null) {
        window.clearTimeout(restartTimer);
        restartTimer = null;
      }
      try {
        recognition?.abort?.();
        recognition?.stop();
      } catch {
        // Ignore
      }
      recognition = null;
    },
  };
}
