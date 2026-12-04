import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export const supabaseUrl =
  process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? "";
export const supabaseAnonKey =
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ?? "";

export const isSupabaseConfigured = Boolean(
  supabaseUrl &&
    supabaseAnonKey &&
    !supabaseUrl.startsWith("your_") &&
    !supabaseAnonKey.startsWith("your_")
);

const FALLBACK_URL = "https://placeholder-project.supabase.co";
const FALLBACK_ANON_KEY = "placeholder-anon-key";

const globalForSupabase = globalThis as unknown as {
  __sentinelSupabase?: SupabaseClient;
  __sentinelSupabaseUrl?: string;
};

export const supabase: SupabaseClient = (() => {
  const targetUrl = supabaseUrl || FALLBACK_URL;
  const targetKey = supabaseAnonKey || FALLBACK_ANON_KEY;

  if (
    !globalForSupabase.__sentinelSupabase ||
    globalForSupabase.__sentinelSupabaseUrl !== targetUrl
  ) {
    globalForSupabase.__sentinelSupabase = createClient(targetUrl, targetKey, {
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
    });
    globalForSupabase.__sentinelSupabaseUrl = targetUrl;
  }

  return globalForSupabase.__sentinelSupabase;
})();

export function getSupabaseClient(): SupabaseClient {
  if (!isSupabaseConfigured) {
    console.warn(
      "[Supabase] NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_ANON_KEY is not configured in environment variables."
    );
  }
  return supabase;
}
