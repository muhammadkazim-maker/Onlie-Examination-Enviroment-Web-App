/**
 * Sanitizes environment variable strings and safely unwraps Markdown link
 * formatting (e.g. `[https://project.supabase.co](https://project.supabase.co)`)
 * that can accidentally be pasted into environment dashboards.
 */
export function cleanEnvString(raw?: string): string {
  if (!raw || typeof raw !== "string") return "";
  let cleaned = raw.trim().replace(/^['"]+|['"]+$/g, "").trim();
  if (
    !cleaned ||
    cleaned === "undefined" ||
    cleaned === "null" ||
    cleaned.toLowerCase().startsWith("your_")
  ) {
    return "";
  }

  // Unwrap Markdown link `[label](url)` or `<https://...>`
  const mdLinkMatch = /^\[[^\]]*\]\((https?:\/\/[^)\s]+)\)$/i.exec(cleaned);
  if (mdLinkMatch?.[1]) {
    cleaned = mdLinkMatch[1].trim();
  } else if (/^<https?:\/\/[^>\s]+>$/i.test(cleaned)) {
    cleaned = cleaned.slice(1, -1).trim();
  }

  return cleaned;
}

export function isValidHttpUrl(candidate: string): boolean {
  if (!/^https?:\/\//i.test(candidate)) return false;
  try {
    const parsed = new URL(candidate);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      Boolean(parsed.hostname)
    );
  } catch {
    return false;
  }
}

export function normalizeSupabaseUrl(raw?: string): string {
  const cleaned = cleanEnvString(raw).replace(/\/+$/, "");
  if (!cleaned) return "";

  // Handle wrapped markdown inside prefix/suffix or trailing path
  const embeddedMd = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)(.*)$/i.exec(cleaned);
  const candidate = embeddedMd?.[2]
    ? `${embeddedMd[2].replace(/\/+$/, "")}${embeddedMd[3] ?? ""}`
    : cleaned;

  if (isValidHttpUrl(candidate)) {
    return candidate.replace(/\/+$/, "");
  }
  if (/^[a-z0-9-]+\.supabase\.co(\/.*)?$/i.test(candidate)) {
    const withHttps = `https://${candidate}`.replace(/\/+$/, "");
    if (isValidHttpUrl(withHttps)) return withHttps;
  }
  return "";
}
