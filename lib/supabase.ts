import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const FALLBACK_URL = "https://placeholder.supabase.co";
const FALLBACK_ANON_KEY = "placeholder-anon-key";

function cleanEnvValue(raw?: string): string {
  if (!raw || typeof raw !== "string") return "";
  const cleaned = raw.trim().replace(/^["']+|["']+$/g, "").trim();
  if (
    !cleaned ||
    cleaned === "undefined" ||
    cleaned === "null" ||
    cleaned.toLowerCase().startsWith("your_")
  ) {
    return "";
  }
  return cleaned;
}

function isValidHttpUrl(candidate: string): boolean {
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

function resolveSupabaseUrl(): string {
  const cleaned = cleanEnvValue(process.env.NEXT_PUBLIC_SUPABASE_URL);
  if (!cleaned) return "";
  if (isValidHttpUrl(cleaned)) return cleaned;
  if (/^[a-z0-9-]+\.supabase\.co(\/.*)?$/i.test(cleaned)) {
    const withHttps = `https://${cleaned}`;
    if (isValidHttpUrl(withHttps)) return withHttps;
  }
  return "";
}

export const supabaseUrl = resolveSupabaseUrl();
export const supabaseAnonKey = cleanEnvValue(
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
);

export const isSupabaseConfigured = Boolean(
  supabaseUrl && supabaseAnonKey && isValidHttpUrl(supabaseUrl)
);

const globalForSupabase = globalThis as unknown as {
  __sentinelSupabase?: SupabaseClient;
  __sentinelSupabaseUrl?: string;
};

const CLIENT_OPTIONS = {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
    detectSessionInUrl: false,
  },
  realtime: {
    params: {
      eventsPerSecond: 10,
    },
  },
};

function resolveClientSupabaseUrl(): string {
  // In the browser, route all Supabase traffic through our same-origin Next.js API proxy
  // so local ISPs blocking *.supabase.co cannot break teacher/student requests.
  if (typeof window !== "undefined") {
    const origin = window.location?.origin;
    if (origin && isValidHttpUrl(origin)) {
      return `${origin.replace(/\/+$/, "")}/api/supabase`;
    }
  }

  // On the server (Cloudflare Workers / Node), talk directly to Supabase to avoid self-loops.
  const serverUrl = resolveSupabaseUrl();
  return isValidHttpUrl(serverUrl) ? serverUrl : FALLBACK_URL;
}

export function getSupabaseClient(): SupabaseClient {
  const currentKey = cleanEnvValue(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);

  const targetUrl = resolveClientSupabaseUrl();
  const targetKey = currentKey || FALLBACK_ANON_KEY;

  if (
    !globalForSupabase.__sentinelSupabase ||
    globalForSupabase.__sentinelSupabaseUrl !== targetUrl
  ) {
    try {
      globalForSupabase.__sentinelSupabase = createClient(
        targetUrl,
        targetKey,
        CLIENT_OPTIONS
      );
      globalForSupabase.__sentinelSupabaseUrl = targetUrl;
    } catch {
      globalForSupabase.__sentinelSupabase = createClient(
        FALLBACK_URL,
        FALLBACK_ANON_KEY,
        CLIENT_OPTIONS
      );
      globalForSupabase.__sentinelSupabaseUrl = FALLBACK_URL;
    }
  }

  return globalForSupabase.__sentinelSupabase;
}

/**
 * Lazy Proxy so `createClient` is never executed during top-level module
 * evaluation at `next build` time.
 */
export const supabase: SupabaseClient = new Proxy({} as SupabaseClient, {
  get(_target, prop) {
    const client = getSupabaseClient();
    const value = Reflect.get(client as object, prop, client);
    return typeof value === "function" ? value.bind(client) : value;
  },
});
