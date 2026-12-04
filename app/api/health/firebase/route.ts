import { NextResponse } from "next/server";
import { isSupabaseConfigured, supabase, supabaseUrl } from "@/lib/supabase";

export const dynamic = "force-dynamic";

async function pingFirebaseAuthRest(apiKey: string): Promise<{
  reachable: boolean;
  httpStatus: number | null;
  latencyMs: number;
  detail: string;
}> {
  const started = Date.now();
  try {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(
        apiKey
      )}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idToken: "diagnostic-probe-token" }),
        cache: "no-store",
        signal: AbortSignal.timeout(6000),
      }
    );
    const latencyMs = Date.now() - started;
    let message = `HTTP ${res.status}`;
    try {
      const json = (await res.json()) as { error?: { message?: string } };
      if (json?.error?.message) message = json.error.message;
    } catch {
      // Ignore parse failure
    }
    const reachable =
      res.status === 200 ||
      (res.status === 400 && !message.includes("API_KEY_INVALID"));
    return {
      reachable,
      httpStatus: res.status,
      latencyMs,
      detail: message,
    };
  } catch (err) {
    return {
      reachable: false,
      httpStatus: null,
      latencyMs: Date.now() - started,
      detail: err instanceof Error ? err.message : "Auth request failed",
    };
  }
}

async function pingSupabaseTable(): Promise<{
  reachable: boolean;
  latencyMs: number;
  detail: string;
}> {
  const started = Date.now();
  if (!isSupabaseConfigured) {
    return {
      reachable: false,
      latencyMs: 0,
      detail:
        "Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_ANON_KEY in environment.",
    };
  }
  try {
    const { error } = await supabase
      .from("exams")
      .select("id")
      .limit(1);

    const latencyMs = Date.now() - started;
    if (error) {
      return {
        reachable: false,
        latencyMs,
        detail: `${error.code ? `[${error.code}] ` : ""}${error.message}`,
      };
    }
    return {
      reachable: true,
      latencyMs,
      detail: `Connected to Supabase (${supabaseUrl}) in ${latencyMs}ms`,
    };
  } catch (err) {
    return {
      reachable: false,
      latencyMs: Date.now() - started,
      detail: err instanceof Error ? err.message : "Supabase query failed",
    };
  }
}

export async function GET() {
  const apiKey = process.env.NEXT_PUBLIC_FIREBASE_API_KEY?.trim() ?? "";
  const projectId = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID?.trim() ?? "";
  const authDomain = process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN?.trim() ?? "";

  const [auth, supabaseHealth] = await Promise.all([
    apiKey && !apiKey.startsWith("your_")
      ? pingFirebaseAuthRest(apiKey)
      : Promise.resolve({
          reachable: false,
          httpStatus: null,
          latencyMs: 0,
          detail: "Firebase Auth API key missing",
        }),
    pingSupabaseTable(),
  ]);

  const ok = auth.reachable && supabaseHealth.reachable;
  const diagnosis = ok
    ? "OK"
    : !supabaseHealth.reachable
      ? "SUPABASE_UNREACHABLE"
      : "FIREBASE_AUTH_UNREACHABLE";

  const actionRequired = !supabaseHealth.reachable
    ? "Verify NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY are configured and public.exams exists."
    : !auth.reachable
      ? "Verify NEXT_PUBLIC_FIREBASE_API_KEY and Firebase Authentication setup."
      : null;

  return NextResponse.json({
    ok,
    diagnosis,
    actionRequired,
    projectId,
    authDomain,
    supabaseUrl,
    auth,
    supabase: supabaseHealth,
    checkedAt: new Date().toISOString(),
  });
}
