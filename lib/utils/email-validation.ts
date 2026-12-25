/**
 * Pure, zero-dependency email normalization, masking, malformed/double-domain
 * detection, and common provider typo detection.
 * Safe for both client bundles and server route handlers.
 */

export const COMMON_TYPO_DOMAINS: Readonly<Record<string, string>> = {
  // Gmail typos
  "gmil.com": "gmail.com",
  "gmial.com": "gmail.com",
  "gmal.com": "gmail.com",
  "gnail.com": "gmail.com",
  "gmai.com": "gmail.com",
  "gmail.con": "gmail.com",
  "gmail.co": "gmail.com",
  "gmail.cm": "gmail.com",
  "gmail.om": "gmail.com",
  "gmail.c": "gmail.com",
  "gmail.comm": "gmail.com",
  "gamil.com": "gmail.com",
  "gmaill.com": "gmail.com",
  "gimail.com": "gmail.com",
  "gmeil.com": "gmail.com",
  "gmaul.com": "gmail.com",
  "g-mail.com": "gmail.com",
  "gmaik.com": "gmail.com",
  "gmailo.com": "gmail.com",
  "ggmail.com": "gmail.com",
  "hmail.com": "gmail.com",
  // Yahoo typos
  "yaho.com": "yahoo.com",
  "yahooo.com": "yahoo.com",
  "yhoo.com": "yahoo.com",
  "yahoo.con": "yahoo.com",
  "yaho.con": "yahoo.com",
  "yahho.com": "yahoo.com",
  "yaoo.com": "yahoo.com",
  // Hotmail typos
  "hotmal.com": "hotmail.com",
  "hotmial.com": "hotmail.com",
  "hotmail.con": "hotmail.com",
  "htmail.com": "hotmail.com",
  "hotmaill.com": "hotmail.com",
  "homail.com": "hotmail.com",
  // Outlook typos
  "outlok.com": "outlook.com",
  "outllok.com": "outlook.com",
  "outlook.con": "outlook.com",
  "otlook.com": "outlook.com",
  "outloook.com": "outlook.com",
  // iCloud / Live / Proton typos
  "iclod.com": "icloud.com",
  "icoud.com": "icloud.com",
  "icloud.con": "icloud.com",
  "live.con": "live.com",
  "msn.con": "msn.com",
  "protonmail.con": "protonmail.com",
};

const KNOWN_CONSUMER_DOMAINS = [
  "gmail.com",
  "googlemail.com",
  "yahoo.com",
  "hotmail.com",
  "outlook.com",
  "icloud.com",
  "live.com",
  "protonmail.com",
];

// Matches standard ASCII email structure with no whitespace and a TLD >= 2 letters
const BASIC_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[a-zA-Z]{2,}$/;

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function splitEmailParts(
  email: string
): { local: string; domain: string } | null {
  const normalized = normalizeEmail(email);
  const atIndex = normalized.indexOf("@");
  if (atIndex <= 0) return null;
  if (normalized.indexOf("@", atIndex + 1) !== -1) return null;
  const local = normalized.slice(0, atIndex);
  const domain = normalized.slice(atIndex + 1);
  if (!local || !domain) return null;
  return { local, domain };
}

export function isTypoEmailDomain(domain: string): boolean {
  const d = domain.trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(COMMON_TYPO_DOMAINS, d);
}

export function getCanonicalEmailDomain(domain: string): string {
  const d = domain.trim().toLowerCase();
  return COMMON_TYPO_DOMAINS[d] ?? d;
}

export function areTypoDomainPair(domainA: string, domainB: string): boolean {
  const a = domainA.trim().toLowerCase();
  const b = domainB.trim().toLowerCase();
  if (!a || !b || a === b) return false;
  return getCanonicalEmailDomain(a) === getCanonicalEmailDomain(b);
}

/**
 * Detects malformed emails where a user pasted/typed a domain inside the local part
 * (e.g. `zahraadeeba46gmail.com@gmail.com` or `ali.gmil.com@gmail.com`).
 */
export function detectEmbeddedDomainInLocal(
  local: string,
  domain: string
): { embedded: string; cleanedLocal: string } | null {
  const candidates = [
    ...KNOWN_CONSUMER_DOMAINS,
    ...Object.keys(COMMON_TYPO_DOMAINS),
    domain,
  ];
  const uniqueCandidates = Array.from(new Set(candidates.filter((c) => c.includes("."))));
  // Check longest first so `googlemail.com` matches before `mail.com`
  uniqueCandidates.sort((a, b) => b.length - a.length);

  for (const cand of uniqueCandidates) {
    if (local.length <= cand.length) continue;
    if (local.endsWith(cand)) {
      const stripped = local.slice(0, local.length - cand.length).replace(/[._-]+$/, "");
      if (stripped.length >= 2) {
        return { embedded: cand, cleanedLocal: stripped };
      }
      return { embedded: cand, cleanedLocal: "" };
    }
  }
  return null;
}

export type EmailValidationReason =
  | "empty"
  | "spaces"
  | "format"
  | "double_domain"
  | "typo_domain";

export interface EmailValidationResult {
  valid: boolean;
  normalized: string;
  reason?: EmailValidationReason;
  error?: string;
  typoDomain?: string;
  suggestedDomain?: string;
  suggestedEmail?: string;
}

export function validateAndCheckEmailTypo(raw: string): EmailValidationResult {
  const trimmed = raw.trim();
  const normalized = trimmed.toLowerCase();

  if (!normalized) {
    return {
      valid: false,
      normalized: "",
      reason: "empty",
      error: "Please enter an email address.",
    };
  }

  if (/\s/.test(trimmed)) {
    return {
      valid: false,
      normalized,
      reason: "spaces",
      error: "Email address cannot contain spaces.",
    };
  }

  if (!BASIC_EMAIL_RE.test(normalized)) {
    return {
      valid: false,
      normalized,
      reason: "format",
      error: "Please enter a valid email address (for example, name@gmail.com).",
    };
  }

  const parts = splitEmailParts(normalized);
  if (!parts) {
    return {
      valid: false,
      normalized,
      reason: "format",
      error: "Please enter a valid email address.",
    };
  }

  const { local, domain } = parts;

  // Reject consecutive dots, leading/trailing dots in local or domain
  if (
    local.startsWith(".") ||
    local.endsWith(".") ||
    local.includes("..") ||
    domain.startsWith(".") ||
    domain.endsWith(".") ||
    domain.includes("..")
  ) {
    return {
      valid: false,
      normalized,
      reason: "format",
      error: "Please enter a valid email address without extra dots.",
    };
  }

  // Reject double-domain typos like `zahraadeeba46gmail.com@gmail.com`
  const embedded = detectEmbeddedDomainInLocal(local, domain);
  if (embedded) {
    const canonicalDomain = getCanonicalEmailDomain(domain);
    const suggestedEmail = embedded.cleanedLocal
      ? `${embedded.cleanedLocal}@${canonicalDomain}`
      : undefined;
    return {
      valid: false,
      normalized,
      reason: "double_domain",
      typoDomain: domain,
      suggestedDomain: canonicalDomain,
      suggestedEmail,
      error: suggestedEmail
        ? `This email looks malformed ('${embedded.embedded}' is repeated). Did you mean '${suggestedEmail}'?`
        : "This email looks malformed because a domain appears twice before '@'.",
    };
  }

  // Reject common provider domain typos like `@gmil.com`
  if (isTypoEmailDomain(domain)) {
    const suggestedDomain = COMMON_TYPO_DOMAINS[domain];
    const suggestedEmail = `${local}@${suggestedDomain}`;
    return {
      valid: false,
      normalized,
      reason: "typo_domain",
      typoDomain: domain,
      suggestedDomain,
      suggestedEmail,
      error: `Invalid email domain '@${domain}' — did you mean '@${suggestedDomain}'?`,
    };
  }

  return {
    valid: true,
    normalized,
  };
}

/**
 * Masks an email address so unauthenticated duplicate checks never expose full PII.
 * Example: `hussainhashi1214@gmail.com` -> `hu***14@gmail.com`
 */
export function maskEmail(email: string): string {
  const parts = splitEmailParts(email);
  if (!parts) return "***";
  const { local, domain } = parts;
  if (local.length <= 2) {
    return `${local[0] ?? "*"}***@${domain}`;
  }
  if (local.length <= 4) {
    return `${local.slice(0, 1)}***${local.slice(-1)}@${domain}`;
  }
  return `${local.slice(0, 2)}***${local.slice(-2)}@${domain}`;
}
