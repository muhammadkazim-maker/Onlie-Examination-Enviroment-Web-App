export interface SpeechMatchResult {
  matched: boolean;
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
  "was",
  "were",
  "be",
  "been",
  "of",
  "in",
  "to",
  "and",
  "or",
  "for",
  "on",
  "at",
  "by",
  "with",
  "from",
  "as",
  "that",
  "this",
  "it",
  "its",
  "which",
  "what",
  "who",
  "whom",
  "whose",
  "when",
  "where",
  "why",
  "how",
  "not",
  "no",
  "yes",
  "do",
  "does",
  "did",
]);

export function normalizeExamSpeechTokens(text: string): string[] {
  if (!text) return [];
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
}

export function doesSpeechMatchActiveQuestion(
  transcript: string,
  questionText: string,
  options: string[]
): SpeechMatchResult {
  const spokenTokens = new Set(normalizeExamSpeechTokens(transcript));
  if (spokenTokens.size === 0) {
    return { matched: false, matchedWords: [], matchRatio: 0 };
  }

  const targetWords = Array.from(
    new Set(
      normalizeExamSpeechTokens(`${questionText} ${options.join(" ")}`)
    )
  );
  if (targetWords.length === 0) {
    return { matched: false, matchedWords: [], matchRatio: 0 };
  }

  const matchedWords = targetWords.filter((w) => spokenTokens.has(w));
  const matchRatio = matchedWords.length / targetWords.length;
  const matched =
    matchedWords.length >= 3 ||
    (targetWords.length <= 8 && matchedWords.length >= 2 && matchRatio >= 0.3);

  return { matched, matchedWords, matchRatio };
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
  let rollingTranscript = "";
  let restartTimer: number | null = null;
  let recognition: BrowserSpeechRecognition | null = null;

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
        if (!chunk.trim()) return;
        rollingTranscript = `${rollingTranscript} ${chunk}`
          .trim()
          .slice(-450);

        const q = params.getActiveQuestion();
        if (!q) return;
        const match = doesSpeechMatchActiveQuestion(
          rollingTranscript,
          q.text,
          q.options
        );
        if (match.matched) {
          const matchedText = rollingTranscript;
          rollingTranscript = "";
          params.onQuestionReadAloud({
            ...match,
            transcript: matchedText,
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
        }, 250);
      };

      recognition = rec;
      rec.start();
    } catch {
      // Ignore start race errors
    }
  };

  startInstance();

  return {
    supported: true,
    pause: () => {
      paused = true;
      rollingTranscript = "";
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
      rollingTranscript = "";
      startInstance();
    },
    clearBuffer: () => {
      rollingTranscript = "";
    },
    stop: () => {
      stopped = true;
      paused = true;
      rollingTranscript = "";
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
