import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  cleanEnvString,
  isValidHttpUrl,
  normalizeSupabaseUrl,
} from "@/lib/env-sanitize";

const FALLBACK_URL = "https://placeholder.supabase.co";
const FALLBACK_ANON_KEY = "placeholder-anon-key";

export const supabaseUrl = normalizeSupabaseUrl(
  process.env.NEXT_PUBLIC_SUPABASE_URL
);
export const supabaseAnonKey = cleanEnvString(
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
  const serverUrl = normalizeSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL);
  return isValidHttpUrl(serverUrl) ? serverUrl : FALLBACK_URL;
}

async function firebaseAuthedBrowserFetch(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  if (typeof window === "undefined") {
    return fetch(input, init);
  }
  const headers = new Headers(init?.headers);
  if (!headers.has("x-firebase-auth")) {
    try {
      const { getFirebaseAuth, isFirebaseConfigured } = await import(
        "@/lib/firebase"
      );
      if (isFirebaseConfigured) {
        const currentUser = getFirebaseAuth().currentUser;
        if (currentUser) {
          const token = await currentUser.getIdToken();
          if (token) {
            headers.set("x-firebase-auth", token);
          }
        }
      }
    } catch {
      // Proceed without token if Firebase Auth is not initialized yet
    }
  }
  if (init?.signal) {
    return fetch(input, { ...init, headers });
  }
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, 15_000);
  try {
    return await fetch(input, { ...init, headers, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export function getSupabaseClient(): SupabaseClient {
  const currentKey = cleanEnvString(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);

  const targetUrl = resolveClientSupabaseUrl();
  const targetKey = currentKey || FALLBACK_ANON_KEY;

  const clientOptions =
    typeof window !== "undefined"
      ? {
          ...CLIENT_OPTIONS,
          global: {
            fetch: firebaseAuthedBrowserFetch,
          },
        }
      : CLIENT_OPTIONS;

  if (
    !globalForSupabase.__sentinelSupabase ||
    globalForSupabase.__sentinelSupabaseUrl !== targetUrl
  ) {
    try {
      globalForSupabase.__sentinelSupabase = createClient(
        targetUrl,
        targetKey,
        clientOptions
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
