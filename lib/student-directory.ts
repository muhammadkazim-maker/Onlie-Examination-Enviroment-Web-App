export interface DirectoryClassOption {
  id: string;
  name: string;
  section?: string;
  studentCount?: number;
}

export interface StudentDirectoryItem {
  id: string;
  studentCode: string | null;
  name: string;
  email: string;
  classId: string;
  className: string;
  photoUrl: string | null;
  createdAt: string;
  /** Immutable 1-based school enrollment sequence across all students. */
  joinNumber: number;
  /** Optional admin-only display fields (omitted by teacher endpoint if unneeded). */
  approvalStatus?: string;
  phoneVerified?: boolean;
  searchExtra?: string;
}

/** Canonical HES grade ordering shared across Teacher and Admin directories. */
export const HES_CANONICAL_CLASS_ORDER = [
  "grade 6th",
  "grade 7th",
  "pre 9th",
  "9th a",
  "9th b",
  "10th",
  "11th",
  "12th",
] as const;

export function getCanonicalClassRank(name: string): number {
  const norm = name.toLowerCase().replace(/\s+/g, " ").trim();
  const exactIdx = HES_CANONICAL_CLASS_ORDER.indexOf(
    norm as (typeof HES_CANONICAL_CLASS_ORDER)[number]
  );
  if (exactIdx >= 0) return exactIdx;
  const fuzzyIdx = HES_CANONICAL_CLASS_ORDER.findIndex(
    (label) => norm === label || norm.startsWith(label) || norm.includes(label)
  );
  return fuzzyIdx >= 0 ? fuzzyIdx : HES_CANONICAL_CLASS_ORDER.length + 100;
}

export function sortClassesCanonically<T extends { name: string }>(classes: T[]): T[] {
  return [...classes].sort((a, b) => {
    const rankA = getCanonicalClassRank(a.name);
    const rankB = getCanonicalClassRank(b.name);
    if (rankA !== rankB) return rankA - rankB;
    return a.name.localeCompare(b.name);
  });
}

export function parseJoinTimestamp(value: string | number | null | undefined): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const asNum = Number(value);
    if (Number.isFinite(asNum) && asNum > 1_000_000_000) {
      return asNum < 10_000_000_000 ? asNum * 1000 : asNum;
    }
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Number.MAX_SAFE_INTEGER;
}

/**
 * Strictly orders students oldest-to-newest (`createdAt ASC`, tie-breaker `id ASC`)
 * so `#1`, `#2`, ... always reflect school join order.
 */
export function sortStudentsByJoinOrder<
  T extends { id: string; createdAt?: string | number | null }
>(students: T[]): T[] {
  return [...students].sort((a, b) => {
    const tA = parseJoinTimestamp(a.createdAt);
    const tB = parseJoinTimestamp(b.createdAt);
    if (tA !== tB) return tA - tB;
    return a.id.localeCompare(b.id);
  });
}

/** Assigns permanent 1-based overall school join numbers after chronological sorting. */
export function assignJoinNumbers<
  T extends { id: string; createdAt?: string | number | null }
>(students: T[]): Array<T & { joinNumber: number }> {
  return sortStudentsByJoinOrder(students).map((student, index) => ({
    ...student,
    joinNumber: index + 1,
  }));
}

export function getStudentInitials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "ST";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] ?? ""}${parts[parts.length - 1][0] ?? ""}`.toUpperCase();
}

export function formatJoinDate(value: string | number | null | undefined): string {
  const ts = parseJoinTimestamp(value);
  if (!Number.isFinite(ts) || ts === Number.MAX_SAFE_INTEGER) return "—";
  try {
    return new Intl.DateTimeFormat("en-GB", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    }).format(new Date(ts));
  } catch {
    return "—";
  }
}

export function matchesStudentDirectoryQuery(
  student: StudentDirectoryItem,
  rawQuery: string
): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  const hay = [
    student.name,
    student.email,
    student.studentCode ?? "",
    student.className,
    `#${student.joinNumber}`,
    student.searchExtra ?? "",
  ]
    .join(" ")
    .toLowerCase();
  return hay.includes(q);
}
