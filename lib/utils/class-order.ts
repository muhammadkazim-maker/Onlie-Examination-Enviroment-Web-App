/**
 * Pure, zero-dependency single source of truth for canonical HES school class
 * ordering and dropdown grouping.
 *
 * Strictly normalizes strings for sorting/grouping only — never mutates IDs
 * or stored display names. Safe on both Cloudflare Workers / SSR and client.
 */

export function normalizeClassLabelForSort(name: string): string {
  return name
    .toLowerCase()
    .replace(/(\d+)\s+(st|nd|rd|th)\b/g, "$1$2")
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Stream priority inside a grade/section tier:
 * Arts = 1, Biology (incl. "Blology" typo) = 2, Computer / ICS = 3, Other = 4.
 */
export function getClassStreamPriority(normalizedName: string): number {
  if (/\barts?\b/i.test(normalizedName)) return 1;
  if (/\bb[il]{1,2}o(?:logy)?\b/i.test(normalizedName)) return 2;
  if (/\b(?:comp(?:uter)?|ics)\b/i.test(normalizedName)) return 3;
  return 4;
}

function getGradeSectionTier(normalizedName: string): number {
  // Check Pre 9th strictly before general 9th
  if (/\bpre\s*9(?:th)?\b/.test(normalizedName)) return 30;

  // Grade 6th & Grade 7th
  if (/\b(?:grade\s*)?6(?:th)?\b/.test(normalizedName)) return 10;
  if (/\b(?:grade\s*)?7(?:th)?\b/.test(normalizedName)) return 20;

  // 10th, 11th, 12th (checked before 9th for clarity)
  if (/\b(?:grade\s*)?10(?:th)?\b/.test(normalizedName)) return 70;
  if (/\b(?:grade\s*)?11(?:th)?\b/.test(normalizedName)) return 80;
  if (/\b(?:grade\s*)?12(?:th)?\b/.test(normalizedName)) return 90;

  // 9th A, 9th B, then general 9th (e.g. 9th Arts)
  if (/\b(?:grade\s*)?9(?:th)?\s*a\b/.test(normalizedName)) return 40;
  if (/\b(?:grade\s*)?9(?:th)?\s*b\b/.test(normalizedName)) return 50;
  if (/\b(?:grade\s*)?9(?:th)?\b/.test(normalizedName)) return 60;

  return 999;
}

/**
 * Returns the canonical sort rank for a school class name.
 * Lower numbers appear first.
 */
export function getCanonicalSchoolClassRank(name: string): number {
  const norm = normalizeClassLabelForSort(name);
  const tier = getGradeSectionTier(norm);
  if (tier === 999) return 9999;
  return tier * 10 + getClassStreamPriority(norm);
}

/**
 * Returns a clean human-readable group header for dropdown organization.
 */
export function getSchoolClassGroupLabel(name: string): string {
  const norm = normalizeClassLabelForSort(name);
  const tier = getGradeSectionTier(norm);
  if (tier === 10 || tier === 20) return "Middle School";
  if (tier === 30) return "Pre-9th";
  if (tier === 40 || tier === 50 || tier === 60) return "9th Grade";
  if (tier === 70) return "10th Grade";
  if (tier === 80) return "11th Grade";
  if (tier === 90) return "12th Grade";
  return "Other Classes";
}

/**
 * Sorts classes into the canonical HES institutional sequence without mutating
 * the input array or any class IDs/names.
 */
export function sortSchoolClasses<T extends { name: string }>(classes: readonly T[]): T[] {
  return [...classes].sort((a, b) => {
    const rankA = getCanonicalSchoolClassRank(a.name ?? "");
    const rankB = getCanonicalSchoolClassRank(b.name ?? "");
    if (rankA !== rankB) return rankA - rankB;
    return (a.name ?? "").localeCompare(b.name ?? "", undefined, {
      numeric: true,
      sensitivity: "base",
    });
  });
}
