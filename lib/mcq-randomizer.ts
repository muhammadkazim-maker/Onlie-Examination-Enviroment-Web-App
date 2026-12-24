import type { ExamOptionItem, PortalQuestion } from "@/types/teacher-portal";
import type { ExamQuestion } from "@/types/exam";
import { makeStableOptionId } from "@/lib/exam-grading";
import {
  partitionIntoAtomicBlocks,
  resolveAtomicContextGroupKey,
} from "@/lib/utils/shared-context";

/* -------------------------------------------------------------------------- */
/* Cryptographically Fresh Randomness (Safe Fallback)                         */
/* -------------------------------------------------------------------------- */

function getCryptoRandomUint32(): number {
  const g = typeof globalThis !== "undefined" ? globalThis : undefined;
  const cryptoObj = g?.crypto;
  if (cryptoObj && typeof cryptoObj.getRandomValues === "function") {
    const arr = new Uint32Array(1);
    cryptoObj.getRandomValues(arr);
    return arr[0];
  }
  // Safe fallback for exotic non-WebCrypto runtimes
  return Math.floor(Math.random() * 0x1_0000_0000);
}

/**
 * Unbiased integer in [0, maxExclusive - 1] using rejection sampling on uint32.
 */
export function cryptoRandomInt(maxExclusive: number): number {
  if (maxExclusive <= 1) return 0;
  const range = 0x1_0000_0000;
  const limit = range - (range % maxExclusive);
  let r = getCryptoRandomUint32();
  while (r >= limit) {
    r = getCryptoRandomUint32();
  }
  return r % maxExclusive;
}

/**
 * Fresh Fisher-Yates shuffle using crypto.getRandomValues (returns a new array).
 */
export function cryptoFisherYatesShuffle<T>(items: readonly T[]): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = cryptoRandomInt(i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/**
 * Creates a deterministic seeded PRNG in [0, 1) (FNV-1a hash + Mulberry32).
 * Used when an explicit seed is provided (e.g., deterministic multi-seed verification);
 * omitted seeds continue using cryptographically fresh `crypto.getRandomValues`.
 */
export function createSeededRng(seedStr: string): () => number {
  let seed = 0x811c9dc5;
  for (let i = 0; i < seedStr.length; i += 1) {
    seed ^= seedStr.charCodeAt(i);
    seed = Math.imul(seed, 0x01000193);
  }
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomInt(maxExclusive: number, rng?: () => number): number {
  if (maxExclusive <= 1) return 0;
  if (!rng) return cryptoRandomInt(maxExclusive);
  return Math.floor(rng() * maxExclusive);
}

function shuffleWithOptionalRng<T>(
  items: readonly T[],
  rng?: () => number
): T[] {
  if (!rng) return cryptoFisherYatesShuffle(items);
  const result = [...items];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/* -------------------------------------------------------------------------- */
/* Part 1: Strict Two-Phase Question Partitioning & Ordering                  */
/* -------------------------------------------------------------------------- */

type QuestionLike = Pick<ExamQuestion, "id" | "type"> & {
  contextGroupId?: string;
  sharedContext?: string;
};

/**
 * Shuffles questions in atomic contiguous blocks so sub-questions sharing the same
 * `contextGroupId` (or identical normalized `sharedContext` when `contextGroupId` is missing)
 * stay together in exact original sequential order while blocks and standalone questions
 * shuffle relative to each other.
 */
export function shufflePreservingContextBlocks<T extends QuestionLike>(
  items: readonly T[],
  rng?: () => number
): T[] {
  if (items.length <= 1) return [...items];
  const blocks = partitionIntoAtomicBlocks(items);
  return shuffleWithOptionalRng(blocks, rng).flat();
}

/**
 * Pulls any previously split shared-context sub-questions back into contiguous blocks
 * anchored at the first occurrence of that block in `savedPhaseItems`, restoring the
 * canonical sequential order from `canonicalPhaseItems` inside each block.
 */
function regroupSplitContextBlocks<T extends QuestionLike>(
  savedPhaseItems: readonly T[],
  canonicalPhaseItems: readonly T[]
): T[] {
  if (savedPhaseItems.length <= 1) return [...savedPhaseItems];

  const canonicalMembersByKey = new Map<string, T[]>();
  for (const item of canonicalPhaseItems) {
    const key = resolveAtomicContextGroupKey(item);
    if (!key) continue;
    const list = canonicalMembersByKey.get(key) ?? [];
    list.push(item);
    canonicalMembersByKey.set(key, list);
  }

  const emittedKeys = new Set<string>();
  const emittedIds = new Set<string>();
  const savedSet = new Set(savedPhaseItems.map((x) => x.id));
  const result: T[] = [];

  for (const item of savedPhaseItems) {
    if (emittedIds.has(item.id)) continue;
    const key = resolveAtomicContextGroupKey(item);
    if (!key) {
      emittedIds.add(item.id);
      result.push(item);
      continue;
    }
    if (emittedKeys.has(key)) continue;
    emittedKeys.add(key);

    const canonicalGroup = canonicalMembersByKey.get(key) ?? [item];
    for (const member of canonicalGroup) {
      if (savedSet.has(member.id) && !emittedIds.has(member.id)) {
        emittedIds.add(member.id);
        result.push(member);
      }
    }
  }

  return result;
}

export interface TwoPhasePartition<T extends QuestionLike = QuestionLike> {
  mcqs: T[];
  written: T[];
  ordered: T[];
  hasMcqs: boolean;
  hasWritten: boolean;
  isMixed: boolean;
  totalPhases: 1 | 2;
}

/**
 * Hard structural rule:
 * Phase 1 (MCQs) ALWAYS precedes Phase 2 (Written Questions).
 * Never interleaves MCQs and Written questions.
 */
export function partitionQuestionsTwoPhase<T extends QuestionLike>(
  questions: readonly T[]
): TwoPhasePartition<T> {
  const mcqs: T[] = [];
  const written: T[] = [];
  for (const q of questions) {
    if (q.type === "written") {
      written.push(q);
    } else {
      mcqs.push(q);
    }
  }
  const hasMcqs = mcqs.length > 0;
  const hasWritten = written.length > 0;
  const isMixed = hasMcqs && hasWritten;
  return {
    mcqs,
    written,
    ordered: [...mcqs, ...written],
    hasMcqs,
    hasWritten,
    isMixed,
    totalPhases: isMixed ? 2 : 1,
  };
}

/**
 * Orders questions strictly into Phase 1 (MCQs) -> Phase 2 (Written).
 * When shuffleQuestions is true, shuffles each phase independently while keeping
 * linked shared-scenario/passage groups contiguous in exact sequential order.
 * Optional `seed` produces deterministic results for verification; otherwise uses CSPRNG.
 */
export function orderQuestionsTwoPhase<T extends QuestionLike>(
  questions: readonly T[],
  shuffleQuestions: boolean,
  seed?: string
): T[] {
  const { mcqs, written } = partitionQuestionsTwoPhase(questions);
  if (!shuffleQuestions) {
    return [
      ...regroupSplitContextBlocks(mcqs, mcqs),
      ...regroupSplitContextBlocks(written, written),
    ];
  }
  const mcqRng = seed ? createSeededRng(`${seed}_q_mcq`) : undefined;
  const writtenRng = seed ? createSeededRng(`${seed}_q_written`) : undefined;
  return [
    ...shufflePreservingContextBlocks(mcqs, mcqRng),
    ...shufflePreservingContextBlocks(written, writtenRng),
  ];
}

/**
 * Re-partitions an existing saved questionOrder (e.g. a legacy interleaved active attempt)
 * strictly into [...mcqsInSavedOrder, ...writtenInSavedOrder] while regrouping any split
 * shared-scenario blocks back into canonical sequential order and appending newly present items.
 */
export function enforceTwoPhaseOnSavedOrder<T extends QuestionLike>(
  questions: readonly T[],
  savedOrder?: readonly string[] | null
): string[] {
  const byId = new Map<string, T>();
  for (const q of questions) {
    byId.set(q.id, q);
  }
  const seen = new Set<string>();
  const orderedQuestions: T[] = [];

  if (Array.isArray(savedOrder)) {
    for (const qid of savedOrder) {
      if (seen.has(qid)) continue;
      const found = byId.get(qid);
      if (found) {
        seen.add(qid);
        orderedQuestions.push(found);
      }
    }
  }
  for (const q of questions) {
    if (!seen.has(q.id)) {
      seen.add(q.id);
      orderedQuestions.push(q);
    }
  }

  const canonicalPartition = partitionQuestionsTwoPhase(questions);
  const savedPartition = partitionQuestionsTwoPhase(orderedQuestions);
  const regroupedMcqs = regroupSplitContextBlocks(
    savedPartition.mcqs,
    canonicalPartition.mcqs
  );
  const regroupedWritten = regroupSplitContextBlocks(
    savedPartition.written,
    canonicalPartition.written
  );

  return [...regroupedMcqs, ...regroupedWritten].map((q) => q.id);
}

/* -------------------------------------------------------------------------- */
/* Part 2: Semantic Integrity Guards                                          */
/* -------------------------------------------------------------------------- */

const POSITIONAL_ANCHOR_RE =
  /^(all|none)\s+of\s+(the\s+above|these|the\s+following)\.?$/i;

const CROSS_LETTER_REF_PATTERNS: RegExp[] = [
  // "both A and B", "both (a) and (b)", "both A & C"
  /\bboth\s+\(?[a-f]\)?\s*(?:and|&)\s*\(?[a-f]\)?\b/i,
  // "only A and B", "only (b) & (c)"
  /\bonly\s+\(?[a-f]\)?\s*(?:and|&|or)\s*\(?[a-f]\)?\b/i,
  // "either A or B", "neither A nor B"
  /\b(?:either|neither)\s+\(?[a-f]\)?\s*(?:or|nor)\s*\(?[a-f]\)?\b/i,
  // "A and B", "A & C", "(a) and (b)"
  /(?:^|[\s,(])(?:\([a-f]\)|[A-F])\s*(?:and|&)\s*(?:\([a-f]\)|[A-F])(?=$|[\s,.)!?;:])/,
  // "option A", "options A and B"
  /\boptions?\s+\(?[a-f]\)?(?:\s*(?:,|and|&|or)\s*\(?[a-f]\)?)*\b/i,
  // "(a) only", "A only"
  /^(?:\([a-f]\)|[A-F])\s+only\.?$/i,
  // "all of A, B, C" / "none of A, B"
  /\b(?:all|none)\s+of\s+\(?[a-f]\)?\s*,/i,
  // Explicit single-letter reference at standalone position like "Both (A) and (B)"
  /\b[A-F]\s*,\s*[A-F]\s*(?:,?\s*(?:and|&|or)\s*[A-F])\b/,
];

export function isPositionalAnchorOption(text: string): boolean {
  const cleaned = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return POSITIONAL_ANCHOR_RE.test(cleaned);
}

export function hasCrossLetterReference(optionTexts: readonly string[]): boolean {
  for (const raw of optionTexts) {
    const text = String(raw ?? "")
      .replace(/\s+/g, " ")
      .trim();
    if (!text) continue;
    for (const re of CROSS_LETTER_REF_PATTERNS) {
      if (re.test(text)) return true;
    }
  }
  return false;
}

export interface McqSemanticAnalysis {
  lockOptionOrder: boolean;
  /** Original indices of positional anchor options (e.g. "All of the above") pinned to end */
  pinnedAnchorIndices: number[];
  /** Original indices eligible to be shuffled */
  movableIndices: number[];
}

export function analyzeMcqSemantics(optionTexts: readonly string[]): McqSemanticAnalysis {
  if (optionTexts.length <= 1 || hasCrossLetterReference(optionTexts)) {
    return {
      lockOptionOrder: true,
      pinnedAnchorIndices: [],
      movableIndices: [],
    };
  }

  const pinnedAnchorIndices: number[] = [];
  const movableIndices: number[] = [];

  for (let i = 0; i < optionTexts.length; i += 1) {
    if (isPositionalAnchorOption(optionTexts[i])) {
      pinnedAnchorIndices.push(i);
    } else {
      movableIndices.push(i);
    }
  }

  // If fewer than 2 movable options remain, order is effectively locked
  if (movableIndices.length < 2) {
    return {
      lockOptionOrder: true,
      pinnedAnchorIndices,
      movableIndices: [],
    };
  }

  return {
    lockOptionOrder: false,
    pinnedAnchorIndices,
    movableIndices,
  };
}

/* -------------------------------------------------------------------------- */
/* Anti-Pattern Quality Validator (Rules 1 - 5)                               */
/* -------------------------------------------------------------------------- */

export interface AntiPatternReport {
  valid: boolean;
  hasTripleRun: boolean;
  hasModularCycle: boolean;
  hasAlternation: boolean;
  hasPairedBlocks: boolean;
  hasSectionalBias: boolean;
  violations: string[];
}

/**
 * Checks a correct-answer slot sequence S = [c_0, c_1, ..., c_{M-1}] against
 * all 5 anti-pattern rules:
 *  - Rule 1: No 3+ consecutive identical answers (A, A, A)
 *  - Rule 2: No 4+ length constant modular step cycle (A,B,C,D | D,C,B,A | A,C,A,C)
 *  - Rule 3: No 5+ length X,Y,X,Y,X alternation
 *  - Rule 4: No 3 consecutive double-pairs (A,A,B,B,C,C)
 *  - Rule 5: For M >= 12, no single letter > 50% of first, middle, or final third
 */
export function validateAnswerSequencePatterns(
  sequence: readonly number[],
  optionsMod = 4
): AntiPatternReport {
  const n = sequence.length;
  const violations: string[] = [];
  let hasTripleRun = false;
  let hasModularCycle = false;
  let hasAlternation = false;
  let hasPairedBlocks = false;
  let hasSectionalBias = false;

  // Rule 1: No 3+ consecutive identical answers
  for (let i = 0; i <= n - 3; i += 1) {
    const a = sequence[i];
    if (a >= 0 && a === sequence[i + 1] && a === sequence[i + 2]) {
      hasTripleRun = true;
      violations.push(`triple_run@${i}`);
      break;
    }
  }

  // Rule 2: No 4+ length constant modular step sequence (step !== 0)
  const mod = Math.max(2, optionsMod);
  for (let i = 0; i <= n - 4; i += 1) {
    const a = sequence[i];
    const b = sequence[i + 1];
    const c = sequence[i + 2];
    const d = sequence[i + 3];
    if (a < 0 || b < 0 || c < 0 || d < 0) continue;
    const s1 = (b - a + mod * 4) % mod;
    const s2 = (c - b + mod * 4) % mod;
    const s3 = (d - c + mod * 4) % mod;
    if (s1 !== 0 && s1 === s2 && s2 === s3) {
      hasModularCycle = true;
      violations.push(`modular_cycle@${i}(step=${s1})`);
      break;
    }
  }

  // Rule 3: No 5+ length X, Y, X, Y, X alternation (X !== Y)
  for (let i = 0; i <= n - 5; i += 1) {
    const a = sequence[i];
    const b = sequence[i + 1];
    if (
      a >= 0 &&
      b >= 0 &&
      a !== b &&
      sequence[i + 2] === a &&
      sequence[i + 3] === b &&
      sequence[i + 4] === a
    ) {
      hasAlternation = true;
      violations.push(`alternation@${i}`);
      break;
    }
  }

  // Rule 4: No 3 consecutive double-pairs (X, X, Y, Y, Z, Z)
  for (let i = 0; i <= n - 6; i += 1) {
    const x = sequence[i];
    const y = sequence[i + 2];
    const z = sequence[i + 4];
    if (
      x >= 0 &&
      y >= 0 &&
      z >= 0 &&
      x !== y &&
      y !== z &&
      sequence[i + 1] === x &&
      sequence[i + 3] === y &&
      sequence[i + 5] === z
    ) {
      hasPairedBlocks = true;
      violations.push(`paired_blocks@${i}`);
      break;
    }
  }

  // Rule 5: No sectional concentration bias for M >= 12
  if (n >= 12) {
    const t1 = Math.floor(n / 3);
    const t2 = Math.floor((2 * n) / 3);
    const thirds: Array<[number, number, string]> = [
      [0, t1, "first"],
      [t1, t2, "middle"],
      [t2, n, "final"],
    ];
    for (const [start, end, label] of thirds) {
      const len = end - start;
      if (len <= 0) continue;
      const counts = new Map<number, number>();
      for (let i = start; i < end; i += 1) {
        const v = sequence[i];
        if (v < 0) continue;
        counts.set(v, (counts.get(v) ?? 0) + 1);
      }
      for (const [, count] of counts) {
        if (count / len > 0.5) {
          hasSectionalBias = true;
          violations.push(`sectional_bias_${label}`);
          break;
        }
      }
      if (hasSectionalBias) break;
    }
  }

  return {
    valid: violations.length === 0,
    hasTripleRun,
    hasModularCycle,
    hasAlternation,
    hasPairedBlocks,
    hasSectionalBias,
    violations,
  };
}

/**
 * Checks whether two numeric sequences are identical or a constant cyclic shift (+k mod mod).
 */
export function isCyclicShiftOf(
  a: readonly number[],
  b: readonly number[],
  mod = 4
): boolean {
  if (a.length !== b.length || a.length < 2) return false;
  const shift = ((b[0] - a[0]) % mod + mod) % mod;
  for (let i = 1; i < a.length; i += 1) {
    if (((b[i] - a[i]) % mod + mod) % mod !== shift) {
      return false;
    }
  }
  return true;
}

/* -------------------------------------------------------------------------- */
/* Balanced Target Slot Builder + Rejection Sampling + Local Swap Repair      */
/* -------------------------------------------------------------------------- */

function buildBalancedFourOptionPool(
  shuffleableCount: number,
  fixedCounts: number[],
  rng?: () => number
): number[] {
  const counts = [
    fixedCounts[0] ?? 0,
    fixedCounts[1] ?? 0,
    fixedCounts[2] ?? 0,
    fixedCounts[3] ?? 0,
  ];
  const pool: number[] = [];

  for (let step = 0; step < shuffleableCount; step += 1) {
    const minCount = Math.min(...counts);
    const candidates: number[] = [];
    for (let opt = 0; opt < 4; opt += 1) {
      if (counts[opt] === minCount) candidates.push(opt);
    }
    const chosen = candidates[randomInt(candidates.length, rng)];
    pool.push(chosen);
    counts[chosen] += 1;
  }

  return pool;
}

function attemptLocalSwapRepair(
  seq: number[],
  fixedMask: readonly boolean[],
  allowedMax: readonly number[],
  rng?: () => number
): boolean {
  const editableIndices: number[] = [];
  for (let i = 0; i < seq.length; i += 1) {
    if (!fixedMask[i] && allowedMax[i] === 4) {
      editableIndices.push(i);
    }
  }
  if (editableIndices.length < 2) {
    return validateAnswerSequencePatterns(seq, 4).valid;
  }

  for (let pass = 0; pass < 300; pass += 1) {
    const report = validateAnswerSequencePatterns(seq, 4);
    if (report.valid) return true;

    // Pick a random pair of editable indices with different values and swap if it reduces violations
    const ia = editableIndices[randomInt(editableIndices.length, rng)];
    const ib = editableIndices[randomInt(editableIndices.length, rng)];
    if (ia === ib || seq[ia] === seq[ib]) continue;

    [seq[ia], seq[ib]] = [seq[ib], seq[ia]];
    const nextReport = validateAnswerSequencePatterns(seq, 4);
    if (nextReport.valid) return true;

    if (nextReport.violations.length > report.violations.length) {
      // Revert swap if strictly worse
      [seq[ia], seq[ib]] = [seq[ib], seq[ia]];
    }
  }

  return validateAnswerSequencePatterns(seq, 4).valid;
}

/* -------------------------------------------------------------------------- */
/* Full Exam Session Randomization (Two-Phase + Anti-Pattern Options)         */
/* -------------------------------------------------------------------------- */

export interface RandomizedSessionLayout {
  /** Strictly Phase 1 (MCQs) -> Phase 2 (Written) */
  questionOrder: string[];
  /** Original-index permutation per MCQ questionId (backwards-compatible) */
  optionOrders: Record<string, number[]>;
  /** Exact ordered stable option IDs per MCQ questionId */
  optionOrderByQuestionId: Record<string, string[]>;
}

interface NormalizedMcqEntry {
  question: ExamQuestion | PortalQuestion;
  optionObjects: ExamOptionItem[];
  correctOriginalIndex: number;
  semantics: McqSemanticAnalysis;
  /** Non-negative when locked or pinned-correct; null when freely assignable */
  fixedTargetIndex: number | null;
  /** Upper bound (exclusive) for target correct index among movable slots */
  movableCount: number;
}

function getNormalizedOptionObjects(
  q: Pick<ExamQuestion | PortalQuestion, "id" | "options" | "optionObjects">
): ExamOptionItem[] {
  if (Array.isArray(q.optionObjects) && q.optionObjects.length > 0) {
    return q.optionObjects.map((o, idx) => ({
      id: o.id?.trim() || makeStableOptionId(q.id, idx),
      text: String(o.text ?? ""),
    }));
  }
  const rawOpts = Array.isArray(q.options) ? q.options : [];
  return rawOpts.map((text, idx) => ({
    id: makeStableOptionId(q.id, idx),
    text: String(text ?? ""),
  }));
}

function getCorrectOriginalIndex(
  q: ExamQuestion | PortalQuestion,
  optionObjects: readonly ExamOptionItem[]
): number {
  if (optionObjects.length === 0) return -1;
  if (typeof q.correctOptionId === "string" && q.correctOptionId.trim()) {
    const idx = optionObjects.findIndex((o) => o.id === q.correctOptionId!.trim());
    if (idx >= 0) return idx;
  }
  if (
    typeof q.correctOptionIndex === "number" &&
    Number.isInteger(q.correctOptionIndex) &&
    q.correctOptionIndex >= 0 &&
    q.correctOptionIndex < optionObjects.length
  ) {
    return q.correctOptionIndex;
  }
  return -1;
}

function buildOptionPermutationForTarget(
  entry: NormalizedMcqEntry,
  targetCorrectPos: number,
  rng?: () => number
): number[] {
  const { optionObjects, correctOriginalIndex, semantics } = entry;

  // Case 1: Fully locked due to cross-letter references or <= 1 movable option
  if (semantics.lockOptionOrder) {
    return optionObjects.map((_, idx) => idx);
  }

  // Case 2: Shuffle movable indices while keeping pinned anchors strictly at the end
  const pinnedTail = semantics.pinnedAnchorIndices;
  const movable = semantics.movableIndices;

  // If the correct answer is one of the pinned anchors (e.g. "All of the above"),
  // simply shuffle the movable options and keep pinned anchors strictly at the end.
  if (
    correctOriginalIndex < 0 ||
    pinnedTail.includes(correctOriginalIndex)
  ) {
    return [...shuffleWithOptionalRng(movable, rng), ...pinnedTail];
  }

  // Place the true correct option at the clamped target position within movable range
  const clampedTarget = Math.max(0, Math.min(movable.length - 1, targetCorrectPos));
  const distractors = shuffleWithOptionalRng(
    movable.filter((idx) => idx !== correctOriginalIndex),
    rng
  );
  const arrangedMovable = new Array<number>(movable.length);
  arrangedMovable[clampedTarget] = correctOriginalIndex;
  let dCursor = 0;
  for (let slot = 0; slot < arrangedMovable.length; slot += 1) {
    if (slot === clampedTarget) continue;
    arrangedMovable[slot] = distractors[dCursor];
    dCursor += 1;
  }

  return [...arrangedMovable, ...pinnedTail];
}

/**
 * Primary entry point for generating a fresh, cryptographically independent exam layout.
 * - Strictly enforces Phase 1 (All MCQs) -> Phase 2 (All Written Questions).
 * - Keeps linked shared-scenario/passage groups atomic in exact sequential order.
 * - When shuffleOptions is true, shuffles options independently per MCQ (including inside
 *   scenario blocks) with semantic integrity protection, balanced A/B/C/D target pooling,
 *   and multi-rule anti-pattern rejection sampling + swap repair.
 * - Returns both optionOrders (original index arrays) and optionOrderByQuestionId (stable IDs).
 */
export function buildAntiPatternSessionLayout(
  questions: readonly (ExamQuestion | PortalQuestion)[],
  options: {
    shuffleQuestions: boolean;
    shuffleOptions: boolean;
    /** Optional deterministic seed for reproducible tests; defaults to CSPRNG when omitted. */
    seed?: string;
  }
): RandomizedSessionLayout {
  const orderedQuestions = orderQuestionsTwoPhase(
    questions,
    options.shuffleQuestions,
    options.seed
  );
  const questionOrder = orderedQuestions.map((q) => q.id);
  const optRng = options.seed ? createSeededRng(`${options.seed}_opt`) : undefined;

  const optionOrders: Record<string, number[]> = {};
  const optionOrderByQuestionId: Record<string, string[]> = {};

  const orderedMcqs = orderedQuestions.filter((q) => q.type !== "written");

  if (!options.shuffleOptions) {
    for (const q of orderedMcqs) {
      const optObjs = getNormalizedOptionObjects(q);
      optionOrders[q.id] = optObjs.map((_, idx) => idx);
      optionOrderByQuestionId[q.id] = optObjs.map((o) => o.id);
    }
    return { questionOrder, optionOrders, optionOrderByQuestionId };
  }

  // Analyze semantics for every MCQ in Phase 1
  const entries: NormalizedMcqEntry[] = orderedMcqs.map((q) => {
    const optionObjects = getNormalizedOptionObjects(q);
    const correctOriginalIndex = getCorrectOriginalIndex(q, optionObjects);
    const semantics = analyzeMcqSemantics(optionObjects.map((o) => o.text));

    let fixedTargetIndex: number | null = null;
    if (semantics.lockOptionOrder) {
      fixedTargetIndex = correctOriginalIndex >= 0 ? correctOriginalIndex : -1;
    } else if (semantics.pinnedAnchorIndices.includes(correctOriginalIndex)) {
      const tailPos =
        semantics.movableIndices.length +
        semantics.pinnedAnchorIndices.indexOf(correctOriginalIndex);
      fixedTargetIndex = tailPos;
    } else if (correctOriginalIndex < 0) {
      fixedTargetIndex = -1;
    }

    return {
      question: q,
      optionObjects,
      correctOriginalIndex,
      semantics,
      fixedTargetIndex,
      movableCount: semantics.lockOptionOrder
        ? optionObjects.length
        : semantics.movableIndices.length,
    };
  });

  const n = entries.length;
  const fixedMask = entries.map((e) => e.fixedTargetIndex !== null);
  const allowedMax = entries.map((e) => e.movableCount);

  // Count fixed positions in [0..3] so freely shuffleable 4-option MCQs balance the whole paper
  const fixedFourCounts = [0, 0, 0, 0];
  let shuffleableFourCount = 0;
  const otherShuffleableCounts = new Map<number, number[]>();

  for (let i = 0; i < n; i += 1) {
    const e = entries[i];
    if (e.fixedTargetIndex !== null) {
      if (e.fixedTargetIndex >= 0 && e.fixedTargetIndex < 4) {
        fixedFourCounts[e.fixedTargetIndex] += 1;
      }
      continue;
    }
    if (e.movableCount === 4) {
      shuffleableFourCount += 1;
    } else {
      if (!otherShuffleableCounts.has(e.movableCount)) {
        otherShuffleableCounts.set(e.movableCount, new Array(e.movableCount).fill(0));
      }
    }
  }

  // Generate balanced target pool for freely shuffleable 4-option MCQs
  const fourPool = buildBalancedFourOptionPool(
    shuffleableFourCount,
    fixedFourCounts,
    optRng
  );

  const pickNonFourSlot = (k: number): number => {
    const counts = otherShuffleableCounts.get(k) ?? new Array(k).fill(0);
    const min = Math.min(...counts);
    const cands: number[] = [];
    for (let idx = 0; idx < k; idx += 1) {
      if (counts[idx] === min) cands.push(idx);
    }
    const chosen = cands[randomInt(cands.length, optRng)];
    counts[chosen] += 1;
    otherShuffleableCounts.set(k, counts);
    return chosen;
  };

  // Up to 400 fast rejection-sampling attempts
  let bestSequence: number[] = new Array<number>(n).fill(-1);
  let bestViolations = Number.POSITIVE_INFINITY;

  const MAX_ATTEMPTS = 400;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const shuffledFour = shuffleWithOptionalRng(fourPool, optRng);
    let fourCursor = 0;
    const candidate = new Array<number>(n);

    // Reset non-4 counts per candidate attempt
    for (const [k] of otherShuffleableCounts) {
      otherShuffleableCounts.set(k, new Array(k).fill(0));
    }

    for (let i = 0; i < n; i += 1) {
      const e = entries[i];
      if (e.fixedTargetIndex !== null) {
        candidate[i] = e.fixedTargetIndex;
      } else if (e.movableCount === 4) {
        candidate[i] = shuffledFour[fourCursor];
        fourCursor += 1;
      } else {
        candidate[i] = pickNonFourSlot(e.movableCount);
      }
    }

    const report = validateAnswerSequencePatterns(candidate, 4);
    if (report.valid) {
      bestSequence = candidate;
      bestViolations = 0;
      break;
    }

    if (report.violations.length < bestViolations) {
      bestViolations = report.violations.length;
      bestSequence = candidate;
    }
  }

  // Targeted local swap repair if rejection sampling didn't reach 0 violations
  if (bestViolations > 0) {
    attemptLocalSwapRepair(bestSequence, fixedMask, allowedMax, optRng);
  }

  // Apply target slots to each MCQ's options
  for (let i = 0; i < n; i += 1) {
    const e = entries[i];
    const targetIdx = bestSequence[i];
    const perm = buildOptionPermutationForTarget(e, targetIdx, optRng);
    optionOrders[e.question.id] = perm;
    optionOrderByQuestionId[e.question.id] = perm
      .map((origIdx) => e.optionObjects[origIdx]?.id)
      .filter((id): id is string => Boolean(id));
  }

  return {
    questionOrder,
    optionOrders,
    optionOrderByQuestionId,
  };
}

/**
 * Helper to resolve the exact displayed option order for an MCQ from persisted attempt metadata.
 * Prefers stable optionOrderByQuestionId, falls back to optionOrders index array, then canonical order.
 */
export function resolveDisplayedOptionIndices(
  question: Pick<ExamQuestion | PortalQuestion, "id" | "options" | "optionObjects">,
  optionOrderByQuestionId?: Record<string, string[]> | null,
  optionOrders?: Record<string, number[]> | null
): number[] {
  const optObjs = getNormalizedOptionObjects(question);
  const total = optObjs.length;
  if (total === 0) return [];

  const byIdOrder = optionOrderByQuestionId?.[question.id];
  if (Array.isArray(byIdOrder) && byIdOrder.length > 0) {
    const idToIdx = new Map<string, number>();
    optObjs.forEach((o, idx) => idToIdx.set(o.id, idx));
    const resolved: number[] = [];
    const used = new Set<number>();
    for (const optId of byIdOrder) {
      const idx = idToIdx.get(optId);
      if (idx !== undefined && !used.has(idx)) {
        used.add(idx);
        resolved.push(idx);
      }
    }
    for (let i = 0; i < total; i += 1) {
      if (!used.has(i)) resolved.push(i);
    }
    return resolved;
  }

  const byIdxOrder = optionOrders?.[question.id];
  if (Array.isArray(byIdxOrder) && byIdxOrder.length > 0) {
    const resolved: number[] = [];
    const used = new Set<number>();
    for (const idx of byIdxOrder) {
      if (Number.isInteger(idx) && idx >= 0 && idx < total && !used.has(idx)) {
        used.add(idx);
        resolved.push(idx);
      }
    }
    for (let i = 0; i < total; i += 1) {
      if (!used.has(i)) resolved.push(i);
    }
    return resolved;
  }

  return optObjs.map((_, idx) => idx);
}
