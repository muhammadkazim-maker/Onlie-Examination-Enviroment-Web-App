/**
 * Pure, zero-dependency helpers for detecting probable duplicate student accounts,
 * deduplicating student lists by ID, and selecting the preferred record during merges.
 * Safe for both client bundles and server route handlers.
 */

import {
  areTypoDomainPair,
  isTypoEmailDomain,
  normalizeEmail,
  splitEmailParts,
} from "@/lib/utils/email-validation";

export function dedupeById<T extends { id: string }>(items: readonly T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    const id = item?.id?.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(item);
  }
  return out;
}

export function dedupeByUid<T extends { uid: string }>(items: readonly T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    const uid = item?.uid?.trim();
    if (!uid || seen.has(uid)) continue;
    seen.add(uid);
    out.push(item);
  }
  return out;
}

export function normalizePersonName(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeClassKey(
  classId?: string | null,
  className?: string | null
): string {
  const id = (classId ?? "").trim().toLowerCase();
  if (id) return `id:${id}`;
  const name = (className ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  if (name && name !== "unassigned") return `name:${name}`;
  return "";
}

/**
 * Standard Levenshtein edit distance with optional early exit when length diff exceeds maxDist.
 */
export function levenshteinDistance(
  a: string,
  b: string,
  maxDist?: number
): number {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  if (typeof maxDist === "number" && Math.abs(m - n) > maxDist) {
    return maxDist + 1;
  }

  let prev = new Array<number>(n + 1);
  let curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j += 1) prev[j] = j;

  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    let rowMin = curr[0];
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j += 1) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const val = Math.min(
        prev[j] + 1,
        curr[j - 1] + 1,
        prev[j - 1] + cost
      );
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (typeof maxDist === "number" && rowMin > maxDist) {
      return maxDist + 1;
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  return prev[n];
}

export interface DuplicateCandidateStudent {
  id: string;
  joinNumber?: number;
  name: string;
  email: string;
  classId?: string | null;
  className?: string | null;
  studentCode?: string | null;
  photoUrl?: string | null;
  createdAt?: string | number | null;
}

export interface DuplicateMatchPair {
  aId: string;
  bId: string;
  reasons: string[];
}

export interface DuplicateStudentGroup<
  T extends DuplicateCandidateStudent = DuplicateCandidateStudent,
> {
  groupKey: string;
  members: T[];
  recommendedPrimaryId: string;
  reasons: string[];
}

function parseCreatedAtMs(raw: string | number | null | undefined): number {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string" && raw.trim()) {
    const ms = Date.parse(raw);
    if (Number.isFinite(ms)) return ms;
  }
  return Number.MAX_SAFE_INTEGER;
}

function emailQualityScore(email: string): number {
  const parts = splitEmailParts(email);
  if (!parts) return 0;
  if (isTypoEmailDomain(parts.domain)) return 0;
  if (parts.domain === "gmail.com") return 3;
  return 2;
}

/**
 * Recommends which student profile should be kept as Primary:
 * 1. Valid non-typo email domain (favoring `@gmail.com`)
 * 2. Earlier joined date (`createdAt`)
 * 3. Lower join number if present
 * 4. Has enrolled profile photo
 */
export function comparePreferredPrimary(
  a: DuplicateCandidateStudent,
  b: DuplicateCandidateStudent
): number {
  const emailScoreDiff = emailQualityScore(b.email) - emailQualityScore(a.email);
  if (emailScoreDiff !== 0) return emailScoreDiff;

  const createdDiff = parseCreatedAtMs(a.createdAt) - parseCreatedAtMs(b.createdAt);
  if (createdDiff !== 0) return createdDiff;

  if (typeof a.joinNumber === "number" && typeof b.joinNumber === "number") {
    if (a.joinNumber !== b.joinNumber) return a.joinNumber - b.joinNumber;
  }

  const photoDiff = (b.photoUrl ? 1 : 0) - (a.photoUrl ? 1 : 0);
  if (photoDiff !== 0) return photoDiff;

  return a.id.localeCompare(b.id);
}

export function evaluateDuplicatePair(
  a: DuplicateCandidateStudent,
  b: DuplicateCandidateStudent
): string[] {
  if (!a.id || !b.id || a.id === b.id) return [];

  const reasons: string[] = [];
  const emailA = normalizeEmail(a.email || "");
  const emailB = normalizeEmail(b.email || "");
  const partsA = splitEmailParts(emailA);
  const partsB = splitEmailParts(emailB);

  if (emailA && emailB) {
    if (emailA === emailB) {
      reasons.push("Identical email address");
    } else if (partsA && partsB && partsA.local === partsB.local && areTypoDomainPair(partsA.domain, partsB.domain)) {
      reasons.push(`Same email prefix with typo domain (@${partsA.domain} / @${partsB.domain})`);
    } else if (emailA.length >= 6 && emailB.length >= 6) {
      const dist = levenshteinDistance(emailA, emailB, 2);
      if (dist <= 2) {
        reasons.push(`Email differs by only ${dist} character${dist === 1 ? "" : "s"}`);
      }
    }
  }

  const nameA = normalizePersonName(a.name);
  const nameB = normalizePersonName(b.name);
  if (nameA && nameA.length >= 3 && nameA === nameB) {
    const classKeyA = normalizeClassKey(a.classId, a.className);
    const classKeyB = normalizeClassKey(b.classId, b.className);
    const classNameA = (a.className ?? "").trim().toLowerCase().replace(/\s+/g, " ");
    const classNameB = (b.className ?? "").trim().toLowerCase().replace(/\s+/g, " ");
    const sameClass =
      (classKeyA && classKeyB && classKeyA === classKeyB) ||
      (classNameA &&
        classNameB &&
        classNameA !== "unassigned" &&
        classNameA === classNameB);
    if (sameClass) {
      reasons.push(`Same name in ${a.className || b.className || "same class"}`);
    }
  }

  return reasons;
}

/**
 * Groups probable duplicate student accounts using Union-Find so transitive pairs
 * (e.g. A~B and B~C) stay in a single group.
 */
export function findDuplicateStudentGroups<T extends DuplicateCandidateStudent>(
  students: readonly T[]
): DuplicateStudentGroup<T>[] {
  const unique = dedupeById(students);
  const n = unique.length;
  if (n < 2) return [];

  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x: number): number => {
    let curr = x;
    while (parent[curr] !== curr) {
      parent[curr] = parent[parent[curr]];
      curr = parent[curr];
    }
    return curr;
  };
  const union = (x: number, y: number): void => {
    const rx = find(x);
    const ry = find(y);
    if (rx !== ry) parent[ry] = rx;
  };

  const pairReasonsByRoot = new Map<number, Set<string>>();
  const pairs: Array<{ i: number; j: number; reasons: string[] }> = [];

  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      const reasons = evaluateDuplicatePair(unique[i], unique[j]);
      if (reasons.length > 0) {
        union(i, j);
        pairs.push({ i, j, reasons });
      }
    }
  }

  if (pairs.length === 0) return [];

  for (const p of pairs) {
    const root = find(p.i);
    let set = pairReasonsByRoot.get(root);
    if (!set) {
      set = new Set<string>();
      pairReasonsByRoot.set(root, set);
    }
    for (const r of p.reasons) set.add(r);
  }

  const groupsMap = new Map<number, T[]>();
  for (let i = 0; i < n; i += 1) {
    const root = find(i);
    if (!pairReasonsByRoot.has(root)) continue;
    const arr = groupsMap.get(root) ?? [];
    arr.push(unique[i]);
    groupsMap.set(root, arr);
  }

  const groups: DuplicateStudentGroup<T>[] = [];
  for (const [root, members] of groupsMap.entries()) {
    if (members.length < 2) continue;
    const sortedMembers = [...members].sort(comparePreferredPrimary);
    const reasons = Array.from(pairReasonsByRoot.get(root) ?? []);
    groups.push({
      groupKey: sortedMembers.map((m) => m.id).sort().join("__"),
      members: sortedMembers,
      recommendedPrimaryId: sortedMembers[0].id,
      reasons,
    });
  }

  groups.sort((a, b) =>
    comparePreferredPrimary(a.members[0], b.members[0])
  );

  return groups;
}

export interface AttemptComparisonRow {
  id: string;
  status?: string | null;
  score?: number | null;
  submitted_at?: string | number | null;
  started_at?: string | number | null;
  updated_at?: string | number | null;
}

function attemptStatusRank(status: string | null | undefined): number {
  const s = (status ?? "").toLowerCase();
  if (s === "submitted" || s === "auto_submitted" || s === "graded") return 3;
  if (s === "in_progress") return 2;
  if (s === "terminated" || s === "disqualified") return 1;
  return 0;
}

function attemptTimestampMs(row: AttemptComparisonRow): number {
  const raw = row.submitted_at ?? row.updated_at ?? row.started_at;
  return parseCreatedAtMs(raw) === Number.MAX_SAFE_INTEGER
    ? 0
    : parseCreatedAtMs(raw);
}

/**
 * Picks which attempt to keep when both primary and duplicate profiles attempted the same exam.
 * Prefers submitted/auto-submitted over in-progress/terminated, then higher numeric score,
 * then more recent submission/update timestamp.
 */
export function pickPreferredAttempt<T extends AttemptComparisonRow>(
  primaryAttempt: T,
  duplicateAttempt: T
): { keep: T; drop: T; keepSource: "primary" | "duplicate" } {
  const rankA = attemptStatusRank(primaryAttempt.status);
  const rankB = attemptStatusRank(duplicateAttempt.status);
  if (rankA !== rankB) {
    return rankA > rankB
      ? { keep: primaryAttempt, drop: duplicateAttempt, keepSource: "primary" }
      : { keep: duplicateAttempt, drop: primaryAttempt, keepSource: "duplicate" };
  }

  const scoreA =
    typeof primaryAttempt.score === "number" && Number.isFinite(primaryAttempt.score)
      ? primaryAttempt.score
      : -1;
  const scoreB =
    typeof duplicateAttempt.score === "number" && Number.isFinite(duplicateAttempt.score)
      ? duplicateAttempt.score
      : -1;
  if (scoreA !== scoreB) {
    return scoreA > scoreB
      ? { keep: primaryAttempt, drop: duplicateAttempt, keepSource: "primary" }
      : { keep: duplicateAttempt, drop: primaryAttempt, keepSource: "duplicate" };
  }

  const tsA = attemptTimestampMs(primaryAttempt);
  const tsB = attemptTimestampMs(duplicateAttempt);
  if (tsB > tsA) {
    return { keep: duplicateAttempt, drop: primaryAttempt, keepSource: "duplicate" };
  }

  return { keep: primaryAttempt, drop: duplicateAttempt, keepSource: "primary" };
}

/**
 * Computes Euclidean distance between two finite equal-length biometric vectors (>= 16-D).
 * Returns null if either vector is missing, mismatched length, or contains non-finite values.
 */
export function computeEuclideanDistance(
  a: readonly number[] | null | undefined,
  b: readonly number[] | null | undefined
): number | null {
  if (!Array.isArray(a) || !Array.isArray(b)) return null;
  if (a.length < 16 || a.length !== b.length) return null;
  let sumSq = 0;
  for (let i = 0; i < a.length; i += 1) {
    const va = a[i];
    const vb = b[i];
    if (!Number.isFinite(va) || !Number.isFinite(vb)) return null;
    const diff = va - vb;
    sumSq += diff * diff;
  }
  return Math.sqrt(sumSq);
}
