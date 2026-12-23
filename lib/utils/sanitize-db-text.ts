/**
 * Deep sanitizer for strings and JSON payloads destined for PostgreSQL / Supabase.
 *
 * Prevents PostgreSQL error 22P05 (`\u0000 cannot be converted to text` / unsupported
 * Unicode escape sequence) as well as invalid lone UTF-16 surrogates and unsafe
 * C0/DEL control characters commonly produced by PDF text extraction and clipboard
 * pastes from Word/PDF documents.
 *
 * Preserves:
 * - Standard whitespace: newlines (\n, \r) and tabs (\t)
 * - Mathematical symbols, punctuation, emojis (valid surrogate pairs)
 * - Full Unicode scripts including Urdu, Arabic, and RTL formatting marks
 */

// Removes C0 control chars except \t (0x09), \n (0x0A), \r (0x0D), plus DEL (0x7F).
const UNSAFE_CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

// Matches valid surrogate pairs OR invalid lone high/low UTF-16 surrogates.
const SURROGATE_RE = /[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g;

/**
 * Strips null bytes, unsafe non-printing control characters, and replaces
 * any invalid lone UTF-16 surrogates with the Unicode replacement character.
 */
export function sanitizeDbString(value: string): string {
  if (!value) return value;

  // Strip null bytes and unsafe control characters first.
  const withoutControls = value.replace(UNSAFE_CONTROL_CHARS_RE, "");

  // Fast path: if no surrogate code units exist at all, skip surrogate scan.
  if (!/[\uD800-\uDFFF]/.test(withoutControls)) {
    return withoutControls;
  }

  // Keep valid surrogate pairs (e.g. emojis, math alphanumeric symbols) intact,
  // and replace only orphaned high/low surrogates.
  return withoutControls.replace(SURROGATE_RE, (match) =>
    match.length === 2 ? match : "\uFFFD"
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Recursively sanitizes all string values and object keys in arrays and plain
 * objects for safe PostgreSQL text/jsonb storage.
 *
 * Leaves numbers, booleans, null, undefined, Date instances, and non-plain
 * objects (e.g., RegExp, TypedArray, Blob, File) untouched.
 */
export function sanitizeForPostgres<T>(payload: T, seen = new WeakSet<object>()): T {
  if (typeof payload === "string") {
    return sanitizeDbString(payload) as unknown as T;
  }

  if (
    payload === null ||
    payload === undefined ||
    typeof payload !== "object" ||
    payload instanceof Date
  ) {
    return payload;
  }

  if (seen.has(payload as object)) {
    return payload;
  }

  if (Array.isArray(payload)) {
    seen.add(payload);
    const out = payload.map((item) => sanitizeForPostgres(item, seen));
    seen.delete(payload);
    return out as unknown as T;
  }

  if (isPlainObject(payload)) {
    seen.add(payload);
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(payload)) {
      const safeKey = sanitizeDbString(key);
      out[safeKey] = sanitizeForPostgres(value, seen);
    }
    seen.delete(payload);
    return out as T;
  }

  return payload;
}
