import { isMobileBrowser } from "@/lib/proctoring/media";

export type SpeechGuardStatus =
  | "starting"
  | "listening"
  | "paused"
  | "mic_active_fallback"
  | "unsupported"
  | "error";

export type SpeechMatchReason =
  | "question"
  | "option"
  | "asking_for_help"
  | "external_voice_answering";

export type WhisperMatchLayer =
  | "Layer 0 (Help-Seeking/Assistant)"
  | "Layer 1 (Exact Word)"
  | "Layer 2 (Exact Option/Formula)"
  | "Layer 3 (Split Whisper)"
  | "Layer 4 (Fuzzy/Prefix)"
  | "Layer 5 (Phonetic Whisper)";

export interface SpeechMatchResult {
  matched: boolean;
  reason: SpeechMatchReason | null;
  matchedWord: string;
  spokenToken: string;
  matchedWords: string[];
  matchedSnippet: string;
  matchType:
    | "cheating_phrase"
    | "exact_word"
    | "exact_option"
    | "split_whisper"
    | "fuzzy_whisper"
    | "phonetic_whisper"
    | null;
  matchLayer: WhisperMatchLayer | null;
}

export interface KeywordContextEntry {
  raw: string;
  normalized: string;
  source: SpeechMatchReason;
  phoneticCode: string;
}

export interface ExactOptionTarget {
  raw: string;
  normalized: string;
  regex: RegExp;
}

export interface ActiveQuestionDictionary {
  signature: string;
  keywordCount: number;
  distinctiveWords: Map<string, KeywordContextEntry>;
  exactOptions: ExactOptionTarget[];
  fuzzyCandidates: KeywordContextEntry[];
  phoneticMap: Map<string, KeywordContextEntry[]>;
}

export interface SpeechMonitorController {
  supported: boolean;
  pause: () => void;
  resume: () => void;
  reArmFromUserGesture: () => void;
  clearBuffer: () => void;
  updateActiveQuestion: (
    question: { text: string; options: string[] } | null
  ) => void;
  getKeywordCount: () => number;
  stop: () => void;
}

/**
 * Ultra-minimal bare English glue words.
 * Every other word in the active question stem or MCQ options is locked in as an
 * active trigger keyword.
 * CRITICAL EXCEPTION: If a word is the ENTIRE text of an MCQ option (e.g., "No", "In", "At", "2", "0", "C"),
 * it is NEVER excluded.
 */
const GLUE_STOP_WORDS = new Set([
  "the",
  "is",
  "are",
  "was",
  "were",
  "a",
  "an",
  "of",
  "to",
  "in",
  "on",
  "at",
  "for",
  "by",
  "with",
  "from",
  "that",
  "this",
  "it",
  "and",
  "or",
  "not",
  "be",
  "as",
  "do",
  "does",
  "did",
  // Pure non-exam hesitation/filler sounds
  "hmm",
  "huh",
  "uh",
  "um",
  "erm",
  "ah",
  "oh",
  "ok",
  "okay",
  "yeah",
  "yep",
  "nope",
  "wait",
  "please",
  "thanks",
  "thank",
  "cough",
  "sigh",
]);

const OPTION_OR_ANSWER_CUE_PHRASES: ReadonlyArray<{
  phrase: string;
  reason: SpeechMatchReason;
}> = [
  { phrase: "option a", reason: "option" },
  { phrase: "option b", reason: "option" },
  { phrase: "option c", reason: "option" },
  { phrase: "option d", reason: "option" },
  { phrase: "number a", reason: "option" },
  { phrase: "number b", reason: "option" },
  { phrase: "number c", reason: "option" },
  { phrase: "number d", reason: "option" },
  { phrase: "answer is", reason: "option" },
  { phrase: "what is the answer", reason: "asking_for_help" },
  { phrase: "whats the answer", reason: "asking_for_help" },
  { phrase: "what s the answer", reason: "asking_for_help" },
  { phrase: "tell me", reason: "asking_for_help" },
];

const CHEATING_OR_ASSISTANT_PHRASES: ReadonlyArray<string> = [
  "what is the answer",
  "whats the answer",
  "what s the answer",
  "tell me the answer",
  "give me the answer",
  "which option",
  "what option",
  "option a",
  "option b",
  "option c",
  "option d",
  "number a",
  "number b",
  "number c",
  "number d",
  "answer is",
  "tell me",
  "hey google",
  "ok google",
  "hey siri",
  "alexa",
  "chatgpt",
  "chat gpt",
  "gemini",
];

/**
 * Detects explicit cheating, help-seeking, or AI-assistant wake phrases.
 */
export function detectCheatingOrAssistantPhrase(
  transcript: string
): { phrase: string; reason: SpeechMatchReason } | null {
  const plain = normalizePlainText(transcript);
  if (!plain) return null;
  for (const phrase of CHEATING_OR_ASSISTANT_PHRASES) {
    if (buildWholeWordRegex(phrase).test(plain)) {
      return {
        phrase,
        reason: "asking_for_help",
      };
    }
  }
  return null;
}

/**
 * Digit -> spoken word & whisper-homophone expansions.
 * E.g. "4" -> ["4", "four", "for"], "2" -> ["2", "two", "to"], "0" -> ["0", "zero"].
 */
const NUMBER_TO_SPOKEN_EXPANSIONS: Record<string, string[]> = {
  "0": ["0", "zero", "oh"],
  "1": ["1", "one", "won"],
  "2": ["2", "two", "to", "too"],
  "3": ["3", "three"],
  "4": ["4", "four", "for"],
  "5": ["5", "five"],
  "6": ["6", "six"],
  "7": ["7", "seven"],
  "8": ["8", "eight", "ate"],
  "9": ["9", "nine"],
  "10": ["10", "ten"],
  "11": ["11", "eleven"],
  "12": ["12", "twelve"],
  "13": ["13", "thirteen"],
  "14": ["14", "fourteen"],
  "15": ["15", "fifteen"],
  "16": ["16", "sixteen"],
  "17": ["17", "seventeen"],
  "18": ["18", "eighteen"],
  "19": ["19", "nineteen"],
  "20": ["20", "twenty"],
  "30": ["30", "thirty"],
  "40": ["40", "forty"],
  "50": ["50", "fifty"],
  "60": ["60", "sixty"],
  "70": ["70", "seventy"],
  "80": ["80", "eighty"],
  "90": ["90", "ninety"],
  "100": ["100", "hundred", "one hundred"],
  "1000": ["1000", "thousand", "one thousand"],
};

const SPOKEN_NUMBER_TO_DIGIT: Record<string, string> = {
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
  eleven: "11",
  twelve: "12",
  thirteen: "13",
  fourteen: "14",
  fifteen: "15",
  sixteen: "16",
  seventeen: "17",
  eighteen: "18",
  nineteen: "19",
  twenty: "20",
  thirty: "30",
  forty: "40",
  fifty: "50",
  sixty: "60",
  seventy: "70",
  eighty: "80",
  ninety: "90",
  hundred: "100",
  thousand: "1000",
};

const SPEECH_MAX_ALTERNATIVES = 10; // Inspect ALL returned alternatives (0..9) on every interim & final tick
const SPEECH_DESKTOP_RESTART_DELAY_MS = 250; // Guarded 250ms auto-restart on desktop
const SPEECH_MOBILE_RESTART_DELAY_MS = 250; // Guarded 250ms auto-restart on mobile
const SPEECH_BACKOFF_STEPS_MS = [400, 900, 1800]; // Backoff for consecutive audio-capture / network / aborted errors
const SPEECH_MAX_CONSECUTIVE_FAILURES = 3; // Auto-switch to Gemini AI Audio fallback after 3 consecutive failures
const SPEECH_ROLLING_DEDUP_COOLDOWN_MS = 6000; // 6s rolling normalized transcript dedup window (resets on question change)
const SPEECH_WATCHDOG_INTERVAL_MS = 3000; // 3000ms watchdog interval to heal silent SpeechRecognition stalls
const SPEECH_SILENT_STALL_RESET_MS = 30_000; // Refresh recognition if completely idle for 30s

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildWholeWordRegex(normalizedPhrase: string): RegExp {
  const escaped = escapeRegExp(normalizedPhrase);
  return new RegExp(`(?:^|\\s)${escaped}(?:$|\\s)`, "i");
}

/**
 * Normalizes text while preserving decimal points inside numbers (e.g. "9.8")
 * and expanding symbols like "%" -> "percent".
 */
export function normalizePlainText(text: string): string {
  if (!text) return "";
  return text
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .toLowerCase()
    .replace(/%/g, " percent ")
    .replace(/°c|℃/g, " celsius ")
    .replace(/°f|℉/g, " fahrenheit ")
    .replace(/(\d)\.(\d)/g, "$1dot$2")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .map((w) => w.replace(/(\d)dot(\d)/g, "$1.$2"))
    .filter(Boolean)
    .join(" ");
}

function tokenizeWords(text: string): string[] {
  const plain = normalizePlainText(text);
  if (!plain) return [];
  return plain.split(/\s+/).filter(Boolean);
}

function normalizeWordStem(word: string): string {
  if (
    word.length >= 5 &&
    word.endsWith("s") &&
    !word.endsWith("ss") &&
    !word.endsWith("us") &&
    !word.endsWith("is")
  ) {
    return word.slice(0, -1);
  }
  return word;
}

/**
 * Fast, zero-dependency Metaphone-lite phonetic encoder for catching soft,
 * slightly misheard whispers (e.g., "cobalent" -> "covalent", "fotosynthesis" -> "photosynthesis").
 */
export function computePhoneticCode(word: string): string {
  const clean = word.toLowerCase().replace(/[^a-z]/g, "");
  if (clean.length < 2) return clean;

  let s = clean
    .replace(/^(kn|gn|pn|ae|wr)/, (m) => m.slice(1))
    .replace(/^wh/, "w")
    .replace(/^x/, "s")
    .replace(/mb$/, "m")
    .replace(/ph/g, "f")
    .replace(/dge|dgi|dgy/g, "j")
    .replace(/ck|q/g, "k")
    .replace(/c(?=[eiy])/g, "s")
    .replace(/c/g, "k")
    .replace(/g(?=[eiy])/g, "j")
    .replace(/gh/g, "g")
    .replace(/sh|ch/g, "x")
    .replace(/th/g, "t")
    .replace(/x/g, "ks")
    .replace(/v/g, "f")
    .replace(/z/g, "s");

  // Collapse adjacent duplicate characters
  s = s.replace(/(.)\1+/g, "$1");
  if (s.length <= 1) return s;

  // Keep leading character, strip internal vowels
  const first = s[0];
  const rest = s.slice(1).replace(/[aeiouy]/g, "");
  return first + rest;
}

/**
 * Levenshtein edit distance with early exit at maxDist + 1.
 */
export function levenshteinDistance(
  a: string,
  b: string,
  maxDist = 2
): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > maxDist) return maxDist + 1;
  const dp: number[] = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i += 1) {
    let prev = dp[0];
    dp[0] = i;
    let rowMin = dp[0];
    for (let j = 1; j <= n; j += 1) {
      const temp = dp[j];
      if (a[i - 1] === b[j - 1]) {
        dp[j] = prev;
      } else {
        dp[j] = 1 + Math.min(prev, dp[j], dp[j - 1]);
      }
      if (dp[j] < rowMin) rowMin = dp[j];
      prev = temp;
    }
    if (rowMin > maxDist) return maxDist + 1;
  }
  return dp[n];
}

/**
 * Expands chemical formulas, alphanumeric symbols, decimals, and numbers into
 * all spoken equivalents that Chrome SpeechRecognition may output.
 * Examples:
 * - "CO2" -> ["co2", "c o 2", "co 2", "c o two", "co two"]
 * - "H2O" -> ["h2o", "h 2 o", "h two o"]
 * - "4" -> ["4", "four", "for"]
 * - "9.8" -> ["9.8", "9 point 8", "nine point eight"]
 */
function expandFormulaAndNumberVariants(rawTokenOrPhrase: string): string[] {
  const norm = normalizePlainText(rawTokenOrPhrase);
  if (!norm) return [];

  const variants = new Set<string>([norm]);

  // 1. Direct number expansion ("4" -> "4", "four", "for")
  if (NUMBER_TO_SPOKEN_EXPANSIONS[norm]) {
    for (const v of NUMBER_TO_SPOKEN_EXPANSIONS[norm]) {
      variants.add(v);
    }
  }
  if (SPOKEN_NUMBER_TO_DIGIT[norm]) {
    const digit = SPOKEN_NUMBER_TO_DIGIT[norm];
    variants.add(digit);
    for (const v of NUMBER_TO_SPOKEN_EXPANSIONS[digit] ?? []) {
      variants.add(v);
    }
  }

  // 2. Decimal expansion ("9.8" -> "9 point 8", "nine point eight")
  if (/^\d+\.\d+$/.test(norm)) {
    const [intPart, decPart] = norm.split(".");
    variants.add(`${intPart} point ${decPart}`);
    const spokenInt = NUMBER_TO_SPOKEN_EXPANSIONS[intPart]?.[1] ?? intPart;
    const spokenDecDigits = decPart
      .split("")
      .map((d) => NUMBER_TO_SPOKEN_EXPANSIONS[d]?.[1] ?? d)
      .join(" ");
    variants.add(`${spokenInt} point ${spokenDecDigits}`);
  }

  // 3. Alphanumeric formula expansion ("co2", "h2o", "b12", "nacl", "h2so4")
  if (/^[a-z0-9]{2,8}$/.test(norm) && /[a-z]/.test(norm) && /\d/.test(norm)) {
    // Split letter runs and digit runs: "co2" -> "co 2"
    const runSplit = norm
      .replace(/([a-z]+)(\d+)/g, "$1 $2 ")
      .replace(/(\d+)([a-z]+)/g, "$1 $2 ")
      .trim()
      .replace(/\s+/g, " ");
    variants.add(runSplit);

    // Split every character: "co2" -> "c o 2", "h2o" -> "h 2 o"
    const charSplit = norm.split("").join(" ");
    variants.add(charSplit);

    // Also replace digits with spoken number words in both splits
    const replaceDigitsWithWords = (s: string) =>
      s
        .split(/\s+/)
        .map((part) => NUMBER_TO_SPOKEN_EXPANSIONS[part]?.[1] ?? part)
        .join(" ");
    variants.add(replaceDigitsWithWords(runSplit));
    variants.add(replaceDigitsWithWords(charSplit));
  }

  // 4. Short acronym letter-by-letter expansion ("dna" -> "d n a", "atp" -> "a t p", "ph" -> "p h")
  if (/^[a-z]{2,4}$/.test(norm) && !GLUE_STOP_WORDS.has(norm)) {
    variants.add(norm.split("").join(" "));
  }

  return Array.from(variants);
}

/**
 * Precomputes the `ActiveQuestionDictionary` (`QuestionContextMatcher`) once
 * whenever the active question changes. Never recomputed inside `onresult`.
 */
export function precomputeActiveQuestionDictionary(
  questionText: string,
  options: string[]
): ActiveQuestionDictionary {
  const signature = `${questionText}\u0000${options.join("\u0001")}`;
  const distinctiveWords = new Map<string, KeywordContextEntry>();
  const exactOptions: ExactOptionTarget[] = [];
  const seenOptionRegexNorms = new Set<string>();
  const phoneticMap = new Map<string, KeywordContextEntry[]>();

  // Track exact normalized full option strings so we NEVER exclude a word that IS an entire option
  const exactOptionNormalizedSet = new Set<string>();
  for (const opt of options) {
    const normOpt = normalizePlainText((opt ?? "").trim());
    if (normOpt) {
      exactOptionNormalizedSet.add(normOpt);
    }
  }

  const addExactOptionTarget = (rawLabel: string, normalizedVariant: string) => {
    const clean = normalizedVariant.trim();
    if (!clean || seenOptionRegexNorms.has(clean)) return;
    seenOptionRegexNorms.add(clean);
    exactOptions.push({
      raw: rawLabel,
      normalized: clean,
      regex: buildWholeWordRegex(clean),
    });
  };

  const registerKeywordToken = (
    rawDisplay: string,
    token: string,
    source: SpeechMatchReason,
    forceInclude = false
  ) => {
    if (!token) return;
    const isExactFullOption = exactOptionNormalizedSet.has(token);
    if (!forceInclude && !isExactFullOption) {
      if (GLUE_STOP_WORDS.has(token)) return;
      // Single letters/digits inside a long sentence (unless it's a number or option) are skipped
      if (token.length < 2 && !/^\d+$/.test(token)) return;
    }

    const stem = normalizeWordStem(token);
    const phoneticCode = token.length >= 5 ? computePhoneticCode(token) : "";

    const entry: KeywordContextEntry = {
      raw: rawDisplay,
      normalized: token,
      source,
      phoneticCode,
    };

    if (!distinctiveWords.has(token)) {
      distinctiveWords.set(token, entry);
    }
    if (
      stem !== token &&
      (!GLUE_STOP_WORDS.has(stem) || isExactFullOption || forceInclude) &&
      !distinctiveWords.has(stem)
    ) {
      distinctiveWords.set(stem, {
        raw: rawDisplay,
        normalized: stem,
        source,
        phoneticCode: stem.length >= 5 ? computePhoneticCode(stem) : "",
      });
    }

    if (phoneticCode.length >= 3 && token.length >= 5) {
      const list = phoneticMap.get(phoneticCode) ?? [];
      if (!list.some((item) => item.normalized === token)) {
        list.push(entry);
        phoneticMap.set(phoneticCode, list);
      }
    }
  };

  const indexSourceText = (
    rawText: string,
    source: SpeechMatchReason,
    isEntireOptionText = false
  ) => {
    // Check if "%" appears in rawText before stripping
    if (rawText.includes("%")) {
      registerKeywordToken("%", "percent", source, true);
      if (isEntireOptionText) {
        addExactOptionTarget(rawText.trim(), "percent");
      }
    }

    const tokens = tokenizeWords(rawText);
    for (const token of tokens) {
      const isFullOpt = isEntireOptionText && tokens.length === 1;
      registerKeywordToken(token, token, source, isFullOpt);

      // Expand numbers, decimals, and chemical/math formulas found in question or options
      const variants = expandFormulaAndNumberVariants(token);
      for (const variant of variants) {
        if (!variant.includes(" ")) {
          // Single-token spoken expansion (e.g. "4" -> "four", "for")
          // Only include homophones like "for"/"to" when the digit itself is present in this question/option
          const allowHomophone = Boolean(NUMBER_TO_SPOKEN_EXPANSIONS[token]);
          registerKeywordToken(
            token,
            variant,
            source,
            isFullOpt || allowHomophone
          );
        } else {
          // Multi-token formula/number expansion (e.g. "c o 2", "h 2 o", "9 point 8")
          addExactOptionTarget(token, variant);
        }
      }
    }
  };

  // 1. Index active question stem
  indexSourceText(questionText, "question", false);

  // 2. Index all MCQ options (preserving even 1-char or stopword options like "No", "In", "At", "Na", "2", "0", "pH", "C")
  for (const opt of options) {
    const rawTrimmed = (opt ?? "").trim();
    if (!rawTrimmed) continue;

    indexSourceText(rawTrimmed, "option", true);

    const normalizedOpt = normalizePlainText(rawTrimmed);
    if (normalizedOpt.length >= 1) {
      addExactOptionTarget(rawTrimmed, normalizedOpt);
      for (const variant of expandFormulaAndNumberVariants(rawTrimmed)) {
        addExactOptionTarget(rawTrimmed, variant);
      }
    }
  }

  // 3. Collect fuzzy candidates (keywords of length >= 4 for Layer 4)
  const fuzzyCandidates: KeywordContextEntry[] = [];
  const seenFuzzy = new Set<string>();
  for (const entry of distinctiveWords.values()) {
    if (
      entry.normalized.length >= 4 &&
      !/^\d+$/.test(entry.normalized) &&
      !seenFuzzy.has(entry.normalized)
    ) {
      seenFuzzy.add(entry.normalized);
      fuzzyCandidates.push(entry);
    }
  }

  return {
    signature,
    keywordCount: distinctiveWords.size,
    distinctiveWords,
    exactOptions,
    fuzzyCandidates,
    phoneticMap,
  };
}

/**
 * 5-Layer Whisper Matching Engine.
 * Evaluates a single transcript alternative against the precomputed `ActiveQuestionDictionary`
 * and stops on the very first match.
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
      spokenToken: "",
      matchedWords: [],
      matchedSnippet: "",
      matchType: null,
      matchLayer: null,
    };
  }

  const spokenTokens = plain.split(/\s+/).filter(Boolean);

  // Condition 3 (Option / Answer Choice Cue): trigger immediately on explicit spoken choice/answer cues
  for (const cue of OPTION_OR_ANSWER_CUE_PHRASES) {
    if (buildWholeWordRegex(cue.phrase).test(plain)) {
      return {
        matched: true,
        reason: cue.reason,
        matchedWord: cue.phrase,
        spokenToken: cue.phrase,
        matchedWords: [cue.phrase],
        matchedSnippet: transcript.trim(),
        matchType: "cheating_phrase",
        matchLayer: "Layer 0 (Help-Seeking/Assistant)",
      };
    }
  }

  const distinctHits = new Map<
    string,
    {
      reason: SpeechMatchReason;
      raw: string;
      token: string;
      matchType: NonNullable<SpeechMatchResult["matchType"]>;
      matchLayer: NonNullable<SpeechMatchResult["matchLayer"]>;
    }
  >();

  const recordMeaningfulHit = (
    normalizedKey: string,
    raw: string,
    token: string,
    reason: SpeechMatchReason,
    matchType: NonNullable<SpeechMatchResult["matchType"]>,
    matchLayer: NonNullable<SpeechMatchResult["matchLayer"]>
  ): SpeechMatchResult | null => {
    const cleanKey = normalizedKey.toLowerCase();
    const isNumeric = /\d/.test(cleanKey);
    if (!isNumeric && (cleanKey.length < 3 || GLUE_STOP_WORDS.has(cleanKey))) {
      return null;
    }
    if (!distinctHits.has(cleanKey)) {
      distinctHits.set(cleanKey, { reason, raw, token, matchType, matchLayer });
    }
    // Single-Word Ultra-Sensitive Trigger: ANY single non-stopword exam token (>= 3 chars) or number fires immediately!
    if (cleanKey.length >= 3 || isNumeric) {
      return {
        matched: true,
        reason,
        matchedWord: raw,
        spokenToken: token,
        matchedWords: [raw],
        matchedSnippet: transcript.trim(),
        matchType,
        matchLayer,
      };
    }
    return null;
  };

  for (const opt of dict.exactOptions) {
    if (opt.regex.test(plain)) {
      const optClean = opt.normalized.trim();
      const isSingleLetterOrGlue =
        optClean.length < 2 || GLUE_STOP_WORDS.has(optClean) || optClean === "no" || optClean === "yes" || optClean === "all" || optClean === "none";
      const isFullUtterance = plain === optClean;
      const isNumericOrFormula = /\d/.test(optClean) || optClean.includes(" ");
      // Trigger immediately on ANY full option text:
      // - multi-word options, numeric/formula options, or any non-glue option (>= 2 chars like "Na", "pH", "iron", "gold", "cell")
      // - single-letter / glue-like options ("A", "No", "Yes", "All", "None") ONLY when spoken as the whole utterance or explicitly ("option ...")
      const explicitOptionMention =
        isSingleLetterOrGlue &&
        new RegExp(`(?:^|\\s)(?:option|answer|choice|number)\\s+(?:is\\s+)?${escapeRegExp(optClean)}(?:$|\\s)`, "i").test(plain);

      if (
        isNumericOrFormula ||
        !isSingleLetterOrGlue ||
        isFullUtterance ||
        explicitOptionMention
      ) {
        return {
          matched: true,
          reason: "option",
          matchedWord: opt.raw,
          spokenToken: opt.normalized,
          matchedWords: [opt.raw],
          matchedSnippet: transcript.trim(),
          matchType: "exact_option",
          matchLayer: "Layer 2 (Exact Option/Formula)",
        };
      }
      const hit = recordMeaningfulHit(
        optClean,
        opt.raw,
        optClean,
        "option",
        "exact_option",
        "Layer 2 (Exact Option/Formula)"
      );
      if (hit) return hit;
    }
  }

  for (const token of spokenTokens) {
    if (GLUE_STOP_WORDS.has(token)) continue;
    // Skip short conversational yes/no/all/none unless spoken as exact standalone option (handled above)
    if (token === "no" || token === "yes" || token === "all" || token === "none") continue;
    const direct = dict.distinctiveWords.get(token);
    if (direct) {
      const hit = recordMeaningfulHit(
        direct.normalized,
        direct.raw,
        token,
        direct.source,
        "exact_word",
        "Layer 1 (Exact Word)"
      );
      if (hit) return hit;
      continue;
    }
    const stem = normalizeWordStem(token);
    const stemmed = dict.distinctiveWords.get(stem);
    if (stemmed) {
      const hit = recordMeaningfulHit(
        stemmed.normalized,
        stemmed.raw,
        token,
        stemmed.source,
        "exact_word",
        "Layer 1 (Exact Word)"
      );
      if (hit) return hit;
    }
  }

  if (spokenTokens.length >= 2) {
    for (let i = 0; i < spokenTokens.length - 1; i += 1) {
      const joined = `${spokenTokens[i]}${spokenTokens[i + 1]}`;
      if (joined.length < 5) continue;
      const spokenPair = `${spokenTokens[i]} ${spokenTokens[i + 1]}`;

      const directJoined =
        dict.distinctiveWords.get(joined) ??
        dict.distinctiveWords.get(normalizeWordStem(joined));
      if (directJoined && directJoined.normalized.length >= 5) {
        const hit = recordMeaningfulHit(
          directJoined.normalized,
          directJoined.raw,
          spokenPair,
          directJoined.source,
          "split_whisper",
          "Layer 3 (Split Whisper)"
        );
        if (hit) return hit;
      }
    }
  }

  for (const token of spokenTokens) {
    if (token.length < 4 || GLUE_STOP_WORDS.has(token)) continue;
    for (const candidate of dict.fuzzyCandidates) {
      const kw = candidate.normalized;
      const kwLen = kw.length;
      if (kwLen < 4) continue;

      // Condition 2a: Exact 4+ character prefix (e.g., "photo" -> "photosynthesis", "chem" -> "chemical")
      const sharesPrefix4 =
        token.length >= 4 &&
        kwLen >= 5 &&
        token.slice(0, 4) === kw.slice(0, 4);

      if (sharesPrefix4) {
        const hit = recordMeaningfulHit(
          kw,
          candidate.raw,
          token,
          candidate.source,
          "fuzzy_whisper",
          "Layer 4 (Fuzzy/Prefix)"
        );
        if (hit) return hit;
        break;
      }

      // Condition 2b: Levenshtein edit distance <= 1 for target >= 4 chars (guard 4-char targets on first char),
      // OR edit distance <= 2 for target >= 7 chars (catches slight pronunciation/swallowed letters like "electrn" -> "electron")
      if (kwLen <= 6) {
        if (kwLen === 4 && token[0] !== kw[0]) {
          continue;
        }
        if (levenshteinDistance(token, kw, 1) <= 1) {
          const hit = recordMeaningfulHit(
            kw,
            candidate.raw,
            token,
            candidate.source,
            "fuzzy_whisper",
            "Layer 4 (Fuzzy/Prefix)"
          );
          if (hit) return hit;
          break;
        }
      } else if (levenshteinDistance(token, kw, 2) <= 2) {
        const hit = recordMeaningfulHit(
          kw,
          candidate.raw,
          token,
          candidate.source,
          "fuzzy_whisper",
          "Layer 4 (Fuzzy/Prefix)"
        );
        if (hit) return hit;
        break;
      }
    }
  }

  for (const token of spokenTokens) {
    if (token.length < 5 || GLUE_STOP_WORDS.has(token)) continue;
    const tokenPhonetic = computePhoneticCode(token);
    if (tokenPhonetic.length < 3) continue;

    const candidates = dict.phoneticMap.get(tokenPhonetic);
    if (!candidates) continue;

    for (const candidate of candidates) {
      if (
        candidate.normalized.length >= 5 &&
        Math.abs(token.length - candidate.normalized.length) <= 2 &&
        tokenPhonetic[0] === candidate.phoneticCode[0]
      ) {
        const hit = recordMeaningfulHit(
          candidate.normalized,
          candidate.raw,
          token,
          candidate.source,
          "phonetic_whisper",
          "Layer 5 (Phonetic Whisper)"
        );
        if (hit) return hit;
        break;
      }
    }
  }

  return {
    matched: false,
    reason: null,
    matchedWord: "",
    spokenToken: "",
    matchedWords: [],
    matchedSnippet: "",
    matchType: null,
    matchLayer: null,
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
  onDictionaryUpdate?: (keywordCount: number) => void;
  onFallbackToAiAudio?: (reason: string) => void;
  onTranscriptHeard?: (transcript: string, isFinal: boolean) => void;
  lang?: string;
}): SpeechMonitorController {
  const Ctor = getSpeechRecognitionCtor();
  if (!Ctor) {
    console.debug("[AudioGuard] SpeechRecognition API unavailable in browser — switching to AI Audio fallback.");
    params.onStatusChange?.("mic_active_fallback");
    params.onFallbackToAiAudio?.("speech_recognition_unsupported");
    return {
      supported: false,
      pause: () => {},
      resume: () => {},
      reArmFromUserGesture: () => {},
      clearBuffer: () => {},
      updateActiveQuestion: () => {},
      getKeywordCount: () => 0,
      stop: () => {},
    };
  }

  const isMobile = isMobileBrowser();
  const baseRestartDelayMs = isMobile
    ? SPEECH_MOBILE_RESTART_DELAY_MS
    : SPEECH_DESKTOP_RESTART_DELAY_MS;

  let isMounted = true;
  let paused = false;
  const isRunningRef = { current: false };
  let inFallbackStandby = false;
  let consecutiveFatalFailures = 0;
  let lastStartAttemptAt = 0;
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

  // Rolling normalized transcript deduplication window (`lastMatchedKeyRef` + 6s cooldown reset on question change)
  const lastMatchedKeyRef: {
    current: {
      key: string;
      normalizedTranscript: string;
      matchedAt: number;
      signature: string;
    } | null;
  } = { current: null };

  const activeQuestionDictRef: { current: ActiveQuestionDictionary | null } = {
    current: null,
  };

  const initialQ = params.getActiveQuestion();
  activeQuestionDictRef.current = initialQ
    ? precomputeActiveQuestionDictionary(initialQ.text, initialQ.options)
    : null;
  if (activeQuestionDictRef.current) {
    params.onDictionaryUpdate?.(activeQuestionDictRef.current.keywordCount);
  }

  console.info("[VoiceGuard] SpeechRecognition initialized", {
    lang: params.lang ?? "en-US",
    maxAlternatives: SPEECH_MAX_ALTERNATIVES,
    keywordCount: activeQuestionDictRef.current?.keywordCount ?? 0,
  });

  const resetRollingDedupForNewQuestion = () => {
    minValidResultIndex = latestResultCount;
    processedSegmentsForQuestion.clear();
    lastMatchedKeyRef.current = null;
  };

  const ensureLatestDictionary = (): ActiveQuestionDictionary | null => {
    const q = params.getActiveQuestion();
    if (!q || (!q.text && (!q.options || q.options.length === 0))) {
      activeQuestionDictRef.current = null;
      return null;
    }
    const sig = `${q.text}\u0000${(q.options ?? []).join("\u0001")}`;
    if (
      !activeQuestionDictRef.current ||
      activeQuestionDictRef.current.signature !== sig
    ) {
      activeQuestionDictRef.current = precomputeActiveQuestionDictionary(
        q.text,
        q.options ?? []
      );
      resetRollingDedupForNewQuestion();
      params.onDictionaryUpdate?.(activeQuestionDictRef.current.keywordCount);
    }
    return activeQuestionDictRef.current;
  };

  const clearRestartTimer = () => {
    if (restartTimer !== null) {
      window.clearTimeout(restartTimer);
      restartTimer = null;
    }
  };

  const activateAiAudioFallback = (reason: string) => {
    if (inFallbackStandby) return;
    inFallbackStandby = true;
    isRunningRef.current = false;
    clearRestartTimer();
    const activeRec = recognition;
    recognition = null;
    try {
      activeRec?.abort?.();
      activeRec?.stop();
    } catch {
      // Ignore abort race
    }
    console.debug("[AudioGuard] Switching to AI Audio fallback:", {
      reason,
      consecutiveFatalFailures,
    });
    params.onStatusChange?.("mic_active_fallback");
    params.onFallbackToAiAudio?.(reason);
  };

  const scheduleRestart = (delayMs: number) => {
    if (!isMounted || paused || inFallbackStandby) return;
    clearRestartTimer();
    restartTimer = window.setTimeout(() => {
      restartTimer = null;
      if (!isMounted || paused || isRunningRef.current || inFallbackStandby) {
        return;
      }
      startInstance();
    }, delayMs);
  };

  const startInstance = () => {
    if (!isMounted || paused || isRunningRef.current || inFallbackStandby) {
      return;
    }
    clearRestartTimer();

    try {
      const rec = new Ctor();
      rec.continuous = true;
      rec.interimResults = true;
      rec.maxAlternatives = SPEECH_MAX_ALTERNATIVES; // Inspect all top 10 alternatives (0..9), zero confidence filtering
      rec.lang = params.lang ?? "en-US";
      recognition = rec;
      isRunningRef.current = true;
      lastErrorCode = null;
      lastStartAttemptAt = Date.now();
      lastActivityAt = Date.now();
      minValidResultIndex = 0;
      latestResultCount = 0;
      params.onStatusChange?.("starting");

      rec.onstart = () => {
        if (recognition !== rec || !isMounted || paused) return;
        isRunningRef.current = true;
        lastActivityAt = Date.now();
        console.debug("[AudioGuard] SpeechRecognition onstart — actively listening (Live Speech)");
        params.onStatusChange?.("listening");
      };

      rec.onaudiostart = () => {
        if (recognition !== rec || !isMounted) return;
        lastActivityAt = Date.now();
        consecutiveFatalFailures = 0;
      };

      rec.onspeechstart = () => {
        if (recognition !== rec || !isMounted) return;
        lastActivityAt = Date.now();
        consecutiveFatalFailures = 0;
      };

      rec.onresult = (event) => {
        try {
          if (recognition !== rec || !isMounted || paused) return;

          lastActivityAt = Date.now();
          consecutiveFatalFailures = 0;
          latestResultCount = event.results.length;

          const dict = ensureLatestDictionary();
          if (!dict) return;

          const nowMs = Date.now();
          const prevMatch = lastMatchedKeyRef.current;

          // Strictly start from event.resultIndex (and never re-inspect results from an older question)
          const startIdx = Math.max(
            0,
            event.resultIndex ?? 0,
            minValidResultIndex
          );

          for (let i = startIdx; i < event.results.length; i += 1) {
            const result = event.results[i];
            if (!result) continue;

            // Inspect EVERY returned alternative (0..alternatives.length - 1, up to maxAlternatives=10).
            // NEVER filter on alt.confidence (whispers and interim transcripts have confidence 0 or very low).
            const altCount = Math.min(
              SPEECH_MAX_ALTERNATIVES,
              result.length || 0
            );
            for (let altIdx = 0; altIdx < altCount; altIdx += 1) {
              const alt = result[altIdx];
              const transcript = alt?.transcript?.trim() ?? "";
              if (!transcript) continue;

              const normalizedTranscript = normalizePlainText(transcript);
              if (!normalizedTranscript) continue;

              const segKey = `${i}:${altIdx}:${normalizedTranscript}`;
              if (processedSegmentsForQuestion.has(segKey)) {
                continue;
              }
              processedSegmentsForQuestion.add(segKey);

              if (altIdx === 0) {
                params.onTranscriptHeard?.(transcript, Boolean(result.isFinal));
              }

              let textToEvaluate = transcript;
              if (
                prevMatch &&
                prevMatch.signature === dict.signature &&
                nowMs - prevMatch.matchedAt < SPEECH_ROLLING_DEDUP_COOLDOWN_MS
              ) {
                if (normalizedTranscript === prevMatch.normalizedTranscript) {
                  continue;
                }
                if (
                  prevMatch.normalizedTranscript.length >= 3 &&
                  normalizedTranscript.startsWith(prevMatch.normalizedTranscript)
                ) {
                  const remainder = normalizedTranscript
                    .slice(prevMatch.normalizedTranscript.length)
                    .trim();
                  if (!remainder) continue;
                  textToEvaluate = remainder;
                }
              }

              const match = matchAlternativeAgainstDictionary(
                textToEvaluate,
                dict
              );
              if (altIdx === 0) {
                console.info("[VoiceGuard] Local transcript", {
                  transcript,
                  isFinal: Boolean(result.isFinal),
                  matched: match.matched,
                  matchedTerms: match.matchedWords,
                });
              }
              if (match.matched) {
                const matchDedupKey = `${dict.signature}:${match.matchedWord.toLowerCase()}:${match.spokenToken.toLowerCase()}`;
                if (
                  prevMatch &&
                  prevMatch.key === matchDedupKey &&
                  nowMs - prevMatch.matchedAt < SPEECH_ROLLING_DEDUP_COOLDOWN_MS
                ) {
                  continue;
                }

                lastMatchedKeyRef.current = {
                  key: matchDedupKey,
                  normalizedTranscript,
                  matchedAt: nowMs,
                  signature: dict.signature,
                };

                if (result.isFinal) {
                  minValidResultIndex = i + 1;
                }
                processedSegmentsForQuestion.clear();
                params.onQuestionReadAloud({
                  ...match,
                  transcript,
                });
                return;
              }
            }
          }
        } catch (err) {
          console.warn(
            "[VoiceGuard] SpeechRecognition onresult error:",
            err instanceof Error ? err.message : String(err)
          );
        }
      };

      rec.onerror = (event) => {
        if (recognition !== rec) return;
        const code = event?.error ?? "unknown";
        lastErrorCode = code;

        // CRITICAL FIX: Always reset isRunningRef.current = false inside onerror so a browser
        // that fires onerror without onend can NEVER permanently block restarts!
        isRunningRef.current = false;

        if (code === "no-speech") {
          lastActivityAt = Date.now();
          consecutiveFatalFailures = 0;
          return;
        }

        console.debug("[AudioGuard] SpeechRecognition onerror:", {
          error: code,
          consecutiveFatalFailures: consecutiveFatalFailures + 1,
        });

        if (
          code === "network" ||
          code === "service-not-allowed" ||
          code === "not-allowed" ||
          code === "audio-capture"
        ) {
          consecutiveFatalFailures += 1;
          if (consecutiveFatalFailures >= SPEECH_MAX_CONSECUTIVE_FAILURES) {
            activateAiAudioFallback(code);
            return;
          }
        } else if (code === "aborted") {
          const runDurationMs = Date.now() - lastStartAttemptAt;
          if (runDurationMs < 1500) {
            consecutiveFatalFailures += 1;
            if (consecutiveFatalFailures >= SPEECH_MAX_CONSECUTIVE_FAILURES) {
              activateAiAudioFallback(code);
              return;
            }
          }
        }
      };

      rec.onend = () => {
        if (recognition !== rec) return;
        // CRITICAL FIX: Always reset isRunningRef.current = false inside onend
        isRunningRef.current = false;
        recognition = null;
        if (!isMounted || paused || inFallbackStandby) return;

        if (
          lastErrorCode === "network" ||
          lastErrorCode === "service-not-allowed" ||
          lastErrorCode === "not-allowed" ||
          lastErrorCode === "audio-capture" ||
          lastErrorCode === "aborted"
        ) {
          if (consecutiveFatalFailures >= SPEECH_MAX_CONSECUTIVE_FAILURES) {
            activateAiAudioFallback(lastErrorCode);
            return;
          }
          const backoffIdx = Math.min(
            SPEECH_BACKOFF_STEPS_MS.length - 1,
            Math.max(0, consecutiveFatalFailures - 1)
          );
          const backoffDelay = SPEECH_BACKOFF_STEPS_MS[backoffIdx];
          scheduleRestart(backoffDelay);
          return;
        }

        scheduleRestart(baseRestartDelayMs);
      };

      rec.start();
    } catch (err) {
      isRunningRef.current = false;
      recognition = null;
      consecutiveFatalFailures += 1;
      console.debug("[AudioGuard] SpeechRecognition start() exception:", {
        error: err instanceof Error ? err.message : String(err),
        consecutiveFatalFailures,
      });
      if (consecutiveFatalFailures >= SPEECH_MAX_CONSECUTIVE_FAILURES) {
        activateAiAudioFallback("start_exception");
        return;
      }
      const backoffIdx = Math.min(
        SPEECH_BACKOFF_STEPS_MS.length - 1,
        Math.max(0, consecutiveFatalFailures - 1)
      );
      scheduleRestart(SPEECH_BACKOFF_STEPS_MS[backoffIdx]);
    }
  };

  startInstance();

  // 3000ms unbreakable watchdog: restarts desktop SpeechRecognition if it stops unexpectedly while active
  watchdogTimer = window.setInterval(() => {
    try {
      if (!isMounted || paused || inFallbackStandby) return;
      if (typeof document !== "undefined" && document.hidden) return;

      if (!isRunningRef.current && restartTimer === null) {
        console.debug("[AudioGuard] 3000ms watchdog restarting idle SpeechRecognition");
        startInstance();
        return;
      }

      if (
        isRunningRef.current &&
        recognition &&
        Date.now() - lastActivityAt > SPEECH_SILENT_STALL_RESET_MS
      ) {
        const staleRec = recognition;
        isRunningRef.current = false;
        recognition = null;
        try {
          staleRec.abort?.();
          staleRec.stop();
        } catch {
          // Ignore abort race
        }
        scheduleRestart(baseRestartDelayMs);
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
      isRunningRef.current = false;
      recognition = null;
      try {
        activeRec?.stop();
      } catch {
        // Ignore stop race
      }
    },
    resume: () => {
      if (!isMounted) return;
      if (!paused && isRunningRef.current) return;
      paused = false;
      processedSegmentsForQuestion.clear();
      if (!inFallbackStandby) {
        startInstance();
      }
    },
    reArmFromUserGesture: () => {
      if (!isMounted || paused) return;
      if (isRunningRef.current && !inFallbackStandby) return;
      inFallbackStandby = false;
      consecutiveFatalFailures = 0;
      clearRestartTimer();
      startInstance();
    },
    clearBuffer: () => {
      resetRollingDedupForNewQuestion();
    },
    updateActiveQuestion: (
      question: { text: string; options: string[] } | null
    ) => {
      if (!question) {
        activeQuestionDictRef.current = null;
        params.onDictionaryUpdate?.(0);
      } else {
        activeQuestionDictRef.current = precomputeActiveQuestionDictionary(
          question.text,
          question.options ?? []
        );
        params.onDictionaryUpdate?.(activeQuestionDictRef.current.keywordCount);
      }
      resetRollingDedupForNewQuestion();
    },
    getKeywordCount: () => activeQuestionDictRef.current?.keywordCount ?? 0,
    stop: () => {
      isMounted = false;
      paused = true;
      isRunningRef.current = false;
      inFallbackStandby = false;
      processedSegmentsForQuestion.clear();
      lastMatchedKeyRef.current = null;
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
