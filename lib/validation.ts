import {
  getCountries,
  getCountryCallingCode,
  parsePhoneNumberFromString,
  type CountryCode,
} from "libphonenumber-js";

export interface CountryDialOption {
  code: CountryCode;
  name: string;
  dialCode: string;
}

const REGION_DISPLAY_NAMES =
  typeof Intl !== "undefined" && typeof Intl.DisplayNames === "function"
    ? new Intl.DisplayNames(["en"], { type: "region" })
    : null;

const POPULAR_COUNTRIES: CountryCode[] = [
  "PK",
  "US",
  "GB",
  "AE",
  "SA",
  "IN",
  "CA",
  "AU",
  "DE",
  "SG",
];

let cachedCountryOptions: CountryDialOption[] | null = null;

export function getCountryDialOptions(): CountryDialOption[] {
  if (cachedCountryOptions) return cachedCountryOptions;

  const all = getCountries();
  const prioritySet = new Set<CountryCode>(POPULAR_COUNTRIES);
  const ordered = [
    ...POPULAR_COUNTRIES.filter((c) => all.includes(c)),
    ...all
      .filter((c) => !prioritySet.has(c))
      .sort((a, b) => {
        const na = REGION_DISPLAY_NAMES?.of(a) ?? a;
        const nb = REGION_DISPLAY_NAMES?.of(b) ?? b;
        return na.localeCompare(nb);
      }),
  ];

  cachedCountryOptions = ordered.map((code) => ({
    code,
    name: REGION_DISPLAY_NAMES?.of(code) ?? code,
    dialCode: `+${getCountryCallingCode(code)}`,
  }));
  return cachedCountryOptions;
}

export interface NormalizedPhoneResult {
  valid: boolean;
  e164: string | null;
  international: string;
  country?: string;
  error?: string;
}

/**
 * Validates and normalizes any international phone input to E.164 (e.g. +923001234567).
 * Uses strict `isValid()` parsing so fabricated short numbers or malformed digits fail cleanly.
 */
export function normalizePhoneToE164(
  rawInput: string,
  defaultCountry: CountryCode = "PK"
): NormalizedPhoneResult {
  const trimmed = (rawInput ?? "").trim();
  if (!trimmed) {
    return {
      valid: false,
      e164: null,
      international: "",
      error: "Phone number is required.",
    };
  }

  // Convert leading 00 international prefix to + cleanly
  const normalizedRaw = trimmed.startsWith("00")
    ? `+${trimmed.slice(2)}`
    : trimmed;

  const parsed = normalizedRaw.startsWith("+")
    ? parsePhoneNumberFromString(normalizedRaw)
    : parsePhoneNumberFromString(normalizedRaw, defaultCountry);

  if (!parsed || !parsed.isValid()) {
    return {
      valid: false,
      e164: null,
      international: trimmed,
      error:
        "Enter a valid phone number with country code (e.g. +92 300 1234567 or +1 415 555 0100).",
    };
  }

  return {
    valid: true,
    e164: parsed.number,
    international: parsed.formatInternational(),
    country: parsed.country,
  };
}

export interface DateOfBirthValidation {
  valid: boolean;
  isoDate: string | null;
  error?: string;
}

/**
 * Validates a calendar Date of Birth (YYYY-MM-DD) without timezone shifting.
 * Rejects malformed formats, non-existent calendar dates (e.g. Feb 30), future dates,
 * and ages younger than 4 years or older than 110 years.
 */
export function validateDateOfBirth(
  rawDob: string,
  nowDate: Date = new Date()
): DateOfBirthValidation {
  const trimmed = (rawDob ?? "").trim();
  if (!trimmed) {
    return {
      valid: false,
      isoDate: null,
      error: "Date of birth is required.",
    };
  }

  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) {
    return {
      valid: false,
      isoDate: null,
      error: "Enter a valid date of birth (YYYY-MM-DD).",
    };
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return {
      valid: false,
      isoDate: null,
      error: "Date of birth contains an invalid month or day.",
    };
  }

  // Verify calendar accuracy strictly in UTC calendar coordinates (zero local TZ drift)
  const utcCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    utcCheck.getUTCFullYear() !== year ||
    utcCheck.getUTCMonth() !== month - 1 ||
    utcCheck.getUTCDate() !== day
  ) {
    return {
      valid: false,
      isoDate: null,
      error: "That calendar date does not exist.",
    };
  }

  const todayY = nowDate.getUTCFullYear();
  const todayM = nowDate.getUTCMonth() + 1;
  const todayD = nowDate.getUTCDate();

  if (
    year > todayY ||
    (year === todayY && month > todayM) ||
    (year === todayY && month === todayM && day > todayD)
  ) {
    return {
      valid: false,
      isoDate: null,
      error: "Date of birth cannot be in the future.",
    };
  }

  let age = todayY - year;
  if (todayM < month || (todayM === month && todayD < day)) {
    age -= 1;
  }

  if (age < 4) {
    return {
      valid: false,
      isoDate: null,
      error: "Student must be at least 4 years old.",
    };
  }
  if (age > 110) {
    return {
      valid: false,
      isoDate: null,
      error: "Enter a valid date of birth.",
    };
  }

  return {
    valid: true,
    isoDate: trimmed,
  };
}

/**
 * Formats a stored YYYY-MM-DD calendar date safely for display without UTC off-by-one shifts.
 */
export function formatCalendarDate(dob?: string | null): string {
  if (!dob || typeof dob !== "string") return "Not set";
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(dob.trim());
  if (!match) return dob;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  const monthLabel = months[month - 1];
  if (!monthLabel) return dob;
  return `${day} ${monthLabel} ${year}`;
}

/**
 * Normalizes and deduplicates a teacher subject list case-insensitively while preserving
 * clean display capitalization.
 */
export function normalizeSubjectList(rawSubjects: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const item of rawSubjects) {
    if (typeof item !== "string") continue;
    const cleaned = item.replace(/\s+/g, " ").trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
  }

  return result;
}

export function isValidEmailFormat(email: string): boolean {
  const trimmed = (email ?? "").trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed);
}

/**
 * Infers the CountryCode from a stored E.164 phone string so profile forms
 * preselect the right dial code without manual user guesswork.
 */
export function inferPhoneCountryAndLocal(
  rawPhone?: string | null,
  fallback: CountryCode = "PK"
): { country: CountryCode; value: string } {
  const trimmed = (rawPhone ?? "").trim();
  if (!trimmed) return { country: fallback, value: "" };

  const parsed = trimmed.startsWith("+")
    ? parsePhoneNumberFromString(trimmed)
    : parsePhoneNumberFromString(trimmed, fallback);

  if (parsed?.country) {
    return {
      country: parsed.country,
      value: parsed.nationalNumber ? String(parsed.nationalNumber) : trimmed,
    };
  }
  return { country: fallback, value: trimmed };
}

/**
 * Filters school class options case-insensitively across name, section, and academic year.
 */
export function filterSchoolClasses<
  T extends { id: string; name: string; section?: string; academicYear?: string },
>(classes: T[], rawQuery: string): T[] {
  const q = (rawQuery ?? "").trim().toLowerCase();
  if (!q) return classes;
  return classes.filter((cls) => {
    const haystack = [cls.name, cls.section ?? "", cls.academicYear ?? ""]
      .join(" ")
      .toLowerCase();
    return haystack.includes(q);
  });
}

