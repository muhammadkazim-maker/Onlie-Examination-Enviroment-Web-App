"use client";

import * as React from "react";
import Link from "next/link";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Database,
  Loader2,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { useAuth } from "@/components/providers/auth-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { isFirebaseConfigured } from "@/lib/firebase";
import { getUserProfile, saveUserProfile } from "@/lib/firebase-db";
import { isSupabaseConfigured, supabase, supabaseUrl } from "@/lib/supabase";
import type { UserRole } from "@/types/exam";

interface HealthApiResponse {
  ok: boolean;
  diagnosis: string;
  actionRequired: string | null;
  projectId: string;
  authDomain: string;
  supabaseUrl: string;
  auth: {
    reachable: boolean;
    httpStatus: number | null;
    latencyMs: number;
    detail: string;
  };
  supabase: {
    reachable: boolean;
    latencyMs: number;
    detail: string;
  };
  checkedAt: string;
}

interface SdkCheckResult {
  status: "idle" | "running" | "success" | "warning" | "error";
  latencyMs: number | null;
  summary: string;
  detail: string;
}

async function collectConnectivityDiagnostics(
  userId: string | null,
  userEmail: string | null,
  userName: string | null,
  userRole: UserRole | null
): Promise<{
  serverHealth: HealthApiResponse | null;
  serverError: string | null;
  sdkRead: SdkCheckResult;
  sdkWrite: SdkCheckResult;
}> {
  let serverHealth: HealthApiResponse | null = null;
  let serverError: string | null = null;

  try {
    const res = await fetch("/api/health/firebase", { cache: "no-store" });
    serverHealth = (await res.json()) as HealthApiResponse;
  } catch (err) {
    serverError =
      err instanceof Error ? err.message : "Failed to call /api/health/firebase";
  }

  if (!isSupabaseConfigured) {
    return {
      serverHealth,
      serverError,
      sdkRead: {
        status: "error",
        latencyMs: null,
        summary: "Supabase env config missing",
        detail:
          "Populate NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY in environment variables.",
      },
      sdkWrite: {
        status: "warning",
        latencyMs: null,
        summary: "Skipped while Supabase is unconfigured",
        detail: "",
      },
    };
  }

  let sdkRead: SdkCheckResult;
  const started = performance.now();
  try {
    if (userId) {
      await getUserProfile(userId);
    } else {
      const { error } = await supabase.from("exams").select("id").limit(1);
      if (error) throw error;
    }
    const latencyMs = Math.round(performance.now() - started);
    sdkRead = {
      status: "success",
      latencyMs,
      summary: `Supabase read succeeded in ${latencyMs}ms`,
      detail: userId
        ? `Queried public.student_profiles for uid=${userId} cleanly.`
        : `Queried public.exams directly in ${latencyMs}ms.`,
    };
  } catch (err) {
    const latencyMs = Math.round(performance.now() - started);
    const message = err instanceof Error ? err.message : String(err);
    sdkRead = {
      status: "error",
      latencyMs,
      summary: `Supabase read failed (${latencyMs}ms)`,
      detail: message,
    };
  }

  let sdkWrite: SdkCheckResult;
  if (userId && userRole) {
    const writeStart = performance.now();
    try {
      const existing = await getUserProfile(userId);
      await saveUserProfile({
        uid: userId,
        name: existing?.name || userName || "User",
        email: existing?.email || userEmail || "",
        role: existing?.role || userRole,
        photoUrl: existing?.photoUrl ?? null,
        faceDescriptor: existing?.faceDescriptor ?? null,
        instituteId: existing?.instituteId ?? null,
      });
      const writeLatency = Math.round(performance.now() - writeStart);
      sdkWrite = {
        status: "success",
        latencyMs: writeLatency,
        summary: `Supabase upsert succeeded in ${writeLatency}ms`,
        detail: `Upserted public.student_profiles row for uid=${userId}.`,
      };
    } catch (err) {
      const writeLatency = Math.round(performance.now() - writeStart);
      sdkWrite = {
        status: "error",
        latencyMs: writeLatency,
        summary: `Supabase write failed (${writeLatency}ms)`,
        detail: err instanceof Error ? err.message : String(err),
      };
    }
  } else {
    sdkWrite = {
      status: "warning",
      latencyMs: null,
      summary: isFirebaseConfigured
        ? "Sign in on / to benchmark profile upsert"
        : "Firebase Auth not configured",
      detail: "Authenticated profile upserts write to public.student_profiles.",
    };
  }

  return { serverHealth, serverError, sdkRead, sdkWrite };
}

export default function DebugFirebasePage() {
  const { firebaseUser: user, profile } = useAuth();
  const [serverHealth, setServerHealth] = React.useState<HealthApiResponse | null>(
    null
  );
  const [serverError, setServerError] = React.useState<string | null>(null);
  const [running, setRunning] = React.useState(true);
  const [sdkRead, setSdkRead] = React.useState<SdkCheckResult>({
    status: "idle",
    latencyMs: null,
    summary: "Pending...",
    detail: "",
  });
  const [sdkWrite, setSdkWrite] = React.useState<SdkCheckResult>({
    status: "idle",
    latencyMs: null,
    summary: "Sign in to test authenticated profile write",
    detail: "",
  });

  const userId = user?.uid ?? null;
  const userEmail = user?.email ?? null;
  const userName = user?.displayName ?? null;
  const userRole = profile?.role ?? null;

  const runDiagnostics = async () => {
    setRunning(true);
    setServerError(null);
    const res = await collectConnectivityDiagnostics(
      userId,
      userEmail,
      userName,
      userRole
    );
    setServerHealth(res.serverHealth);
    setServerError(res.serverError);
    setSdkRead(res.sdkRead);
    setSdkWrite(res.sdkWrite);
    setRunning(false);
  };

  React.useEffect(() => {
    let cancelled = false;
    void collectConnectivityDiagnostics(
      userId,
      userEmail,
      userName,
      userRole
    ).then((res) => {
      if (cancelled) return;
      setServerHealth(res.serverHealth);
      setServerError(res.serverError);
      setSdkRead(res.sdkRead);
      setSdkWrite(res.sdkWrite);
      setRunning(false);
    });
    return () => {
      cancelled = true;
    };
  }, [userId, userEmail, userName, userRole]);

  return (
    <div className="min-h-[100dvh] bg-slate-50 dark:bg-[#020617]">
      <header className="sticky top-0 z-20 border-b border-slate-200/80 bg-white/85 glass-chrome portal-safe-top dark:border-slate-800/80 dark:bg-slate-950/85">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-2 px-3 py-2.5 sm:px-6">
          <div className="flex min-w-0 items-center gap-2">
            <Button asChild variant="ghost" size="default" className="min-h-[42px] shrink-0 px-2.5">
              <Link href="/">
                <ArrowLeft className="h-4 w-4" />
                Portal
              </Link>
            </Button>
            <div className="flex min-w-0 items-center gap-1.5">
              <Activity className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400 sm:h-5 sm:w-5" />
              <span className="truncate text-sm font-bold text-slate-900 dark:text-white sm:text-base">
                <span className="hidden sm:inline">Firebase Auth & Supabase </span>
                Diagnostic
              </span>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            <Button
              size="default"
              variant="outline"
              className="min-h-[42px] px-3"
              onClick={() => void runDiagnostics()}
              disabled={running}
            >
              {running ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <RefreshCw className="h-4 w-4" />
              )}
              <span>
                Re-run<span className="hidden sm:inline"> Checks</span>
              </span>
            </Button>
            <ThemeToggle />
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-6 px-4 py-8 sm:px-6">
        {serverError && (
          <div className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
            <XCircle className="h-5 w-5 shrink-0" />
            <span>{serverError}</span>
          </div>
        )}

        {serverHealth?.actionRequired && (
          <div className="flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
            <AlertTriangle className="h-5 w-5 shrink-0" />
            <div>
              <p className="font-semibold">
                Action Required ({serverHealth.diagnosis})
              </p>
              <p className="mt-1">{serverHealth.actionRequired}</p>
            </div>
          </div>
        )}

        <div className="grid gap-4 md:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center justify-between text-base">
                <span className="flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-indigo-600" />
                  Firebase Authentication
                </span>
                {serverHealth?.auth.reachable ? (
                  <Badge variant="success">Reachable</Badge>
                ) : (
                  <Badge variant="secondary">Checking</Badge>
                )}
              </CardTitle>
              <CardDescription>
                Server-side REST verification against identitytoolkit.googleapis.com
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">Project ID</span>
                <span className="font-mono font-semibold text-slate-900 dark:text-white">
                  {serverHealth?.projectId ?? "..."}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">Auth Latency</span>
                <span className="font-mono">
                  {serverHealth
                    ? `${serverHealth.auth.latencyMs}ms (HTTP ${serverHealth.auth.httpStatus})`
                    : "..."}
                </span>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center justify-between text-base">
                <span className="flex items-center gap-2">
                  <Database className="h-4 w-4 text-emerald-600" />
                  Supabase PostgreSQL & Realtime
                </span>
                {serverHealth?.supabase.reachable ? (
                  <Badge variant="success">Connected</Badge>
                ) : serverHealth ? (
                  <Badge variant="destructive">{serverHealth.diagnosis}</Badge>
                ) : (
                  <Badge variant="secondary">Running</Badge>
                )}
              </CardTitle>
              <CardDescription>
                Direct PostgreSQL & Realtime Engine ({supabaseUrl || "unconfigured"})
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">Latency</span>
                <span className="font-mono">
                  {serverHealth ? `${serverHealth.supabase.latencyMs}ms` : "..."}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {serverHealth?.supabase.detail ?? "Checking public.exams table..."}
              </p>
            </CardContent>
          </Card>
        </div>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              Browser Client Supabase SDK Connectivity
            </CardTitle>
            <CardDescription>
              Tables: <code>exams</code>, <code>student_profiles</code>, <code>attempts</code>, <code>violations</code>
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 md:grid-cols-2">
            {[
              { title: "Supabase Read Probe", item: sdkRead },
              { title: "Authenticated Profile Upsert Probe", item: sdkWrite },
            ].map(({ title, item }) => (
              <div
                key={title}
                className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900/60"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-slate-900 dark:text-white">
                    {title}
                  </span>
                  {item.status === "success" && (
                    <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                  )}
                  {item.status === "error" && (
                    <XCircle className="h-4 w-4 text-red-500" />
                  )}
                  {item.status === "warning" && (
                    <AlertTriangle className="h-4 w-4 text-amber-500" />
                  )}
                  {item.status === "running" && (
                    <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
                  )}
                </div>
                <p className="mt-1.5 text-sm font-medium text-slate-700 dark:text-slate-200">
                  {item.summary}
                </p>
                {item.detail && (
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    {item.detail}
                  </p>
                )}
              </div>
            ))}
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
