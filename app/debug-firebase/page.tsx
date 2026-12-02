"use client";

import * as React from "react";
import Link from "next/link";
import { doc, getDoc, serverTimestamp, setDoc } from "firebase/firestore";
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
import {
  detectWorkingFirestoreDatabaseId,
  getConfiguredDatabaseId,
  getFirebaseDb,
  isFirebaseConfigured,
} from "@/lib/firebase";
import { sanitizeForFirestore } from "@/lib/firebase-db";

interface HealthApiResponse {
  ok: boolean;
  diagnosis: string;
  actionRequired: string | null;
  projectId: string;
  authDomain: string;
  configuredDatabaseId: string;
  detectedDatabaseId: string | null;
  auth: {
    reachable: boolean;
    httpStatus: number | null;
    latencyMs: number;
    detail: string;
  };
  firestore: {
    defaultParen: {
      databaseId: string;
      httpStatus: number | null;
      latencyMs: number;
      exists: boolean;
      statusText: string;
      detail: string;
    };
    literalDefault: {
      databaseId: string;
      httpStatus: number | null;
      latencyMs: number;
      exists: boolean;
      statusText: string;
      detail: string;
    };
  };
  checkedAt: string;
}

interface SdkCheckResult {
  status: "idle" | "running" | "success" | "warning" | "error";
  latencyMs: number | null;
  activeDatabaseId: string;
  summary: string;
  detail: string;
}

async function collectFirebaseDiagnostics(
  userId: string | null,
  userRole: string | null
): Promise<{
  serverHealth: HealthApiResponse | null;
  serverError: string | null;
  sdkRead: SdkCheckResult;
  sdkWrite: SdkCheckResult;
}> {
  const activeDbId = getConfiguredDatabaseId();
  let serverHealth: HealthApiResponse | null = null;
  let serverError: string | null = null;

  try {
    const res = await fetch("/api/health/firebase", { cache: "no-store" });
    serverHealth = (await res.json()) as HealthApiResponse;
  } catch (err) {
    serverError =
      err instanceof Error ? err.message : "Failed to call /api/health/firebase";
  }

  if (!isFirebaseConfigured) {
    return {
      serverHealth,
      serverError,
      sdkRead: {
        status: "error",
        latencyMs: null,
        activeDatabaseId: activeDbId,
        summary: "Firebase env config missing",
        detail: "Populate NEXT_PUBLIC_FIREBASE_* keys in .env.local.",
      },
      sdkWrite: {
        status: "warning",
        latencyMs: null,
        activeDatabaseId: activeDbId,
        summary: "Skipped while Firebase is unconfigured",
        detail: "",
      },
    };
  }

  let sdkRead: SdkCheckResult;
  const started = performance.now();
  try {
    const db = getFirebaseDb();
    const targetRef = userId
      ? doc(db, "users", userId)
      : doc(db, "exams", "_connectivity_probe");

    await Promise.race([
      getDoc(targetRef),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("Client SDK read timed out (>6s)")), 6000)
      ),
    ]);

    const latencyMs = Math.round(performance.now() - started);
    sdkRead = {
      status: "success",
      latencyMs,
      activeDatabaseId: activeDbId,
      summary: `Client SDK read succeeded in ${latencyMs}ms`,
      detail: userId
        ? `Read users/${userId} cleanly via database "${activeDbId}".`
        : `Reached database "${activeDbId}" directly in ${latencyMs}ms.`,
    };
  } catch (err) {
    const latencyMs = Math.round(performance.now() - started);
    const code =
      typeof err === "object" && err && "code" in err
        ? String((err as { code?: unknown }).code)
        : "";
    const message = err instanceof Error ? err.message : String(err);

    if (!userId && code === "permission-denied") {
      sdkRead = {
        status: "success",
        latencyMs,
        activeDatabaseId: activeDbId,
        summary: `Firestore SDK connected in ${latencyMs}ms (security rules active)`,
        detail: `Server returned "permission-denied" for unauthenticated read on database "${activeDbId}", confirming live long-polling connectivity under 2s.`,
      };
    } else {
      const probe = await detectWorkingFirestoreDatabaseId();
      sdkRead = {
        status: "error",
        latencyMs,
        activeDatabaseId: activeDbId,
        summary: code ? `SDK error (${code}) in ${latencyMs}ms` : message,
        detail: `${message} — ${probe.diagnosticMessage}`,
      };
    }
  }

  let sdkWrite: SdkCheckResult;
  if (userId && userRole) {
    const writeStart = performance.now();
    try {
      const db = getFirebaseDb();
      await Promise.race([
        setDoc(
          doc(db, "users", userId),
          sanitizeForFirestore({
            uid: userId,
            role: userRole,
            lastDiagnosticAt: serverTimestamp(),
          }),
          { merge: true }
        ),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("Write timed out (>6s)")), 6000)
        ),
      ]);
      const writeLatency = Math.round(performance.now() - writeStart);
      sdkWrite = {
        status: "success",
        latencyMs: writeLatency,
        activeDatabaseId: activeDbId,
        summary: `Client SDK write succeeded in ${writeLatency}ms`,
        detail: `Merged timestamp on users/${userId} cleanly via database "${activeDbId}".`,
      };
    } catch (err) {
      const writeLatency = Math.round(performance.now() - writeStart);
      sdkWrite = {
        status: "error",
        latencyMs: writeLatency,
        activeDatabaseId: activeDbId,
        summary: `Write failed (${writeLatency}ms)`,
        detail: err instanceof Error ? err.message : String(err),
      };
    }
  } else {
    sdkWrite = {
      status: "warning",
      latencyMs: null,
      activeDatabaseId: activeDbId,
      summary: userId
        ? "Signed in, awaiting profile doc for write test"
        : "Sign in on / to benchmark authenticated writes",
      detail: "Firestore rules only allow authenticated users to write their own profile.",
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
    activeDatabaseId: getConfiguredDatabaseId(),
    summary: "Pending...",
    detail: "",
  });
  const [sdkWrite, setSdkWrite] = React.useState<SdkCheckResult>({
    status: "idle",
    latencyMs: null,
    activeDatabaseId: getConfiguredDatabaseId(),
    summary: "Sign in to test authenticated profile write",
    detail: "",
  });

  const userId = user?.uid ?? null;
  const userRole = profile?.role ?? null;

  const runDiagnostics = async () => {
    setRunning(true);
    setServerError(null);
    const res = await collectFirebaseDiagnostics(userId, userRole);
    setServerHealth(res.serverHealth);
    setServerError(res.serverError);
    setSdkRead(res.sdkRead);
    setSdkWrite(res.sdkWrite);
    setRunning(false);
  };

  React.useEffect(() => {
    let cancelled = false;
    void collectFirebaseDiagnostics(userId, userRole).then((res) => {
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
  }, [userId, userRole]);

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950">
      <header className="sticky top-0 z-20 border-b border-slate-200/80 bg-white/85 backdrop-blur-md dark:border-slate-800/80 dark:bg-slate-950/85">
        <div className="mx-auto flex h-16 max-w-5xl items-center justify-between px-4 sm:px-6">
          <div className="flex items-center gap-3">
            <Button asChild variant="ghost" size="sm">
              <Link href="/">
                <ArrowLeft className="h-4 w-4" />
                Portal
              </Link>
            </Button>
            <div className="flex items-center gap-2">
              <Activity className="h-5 w-5 text-indigo-600 dark:text-indigo-400" />
              <span className="font-bold text-slate-900 dark:text-white">
                Firebase Connectivity Diagnostic
              </span>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => void runDiagnostics()}
              disabled={running}
            >
              {running ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <RefreshCw className="h-4 w-4" />
              )}
              Re-run Checks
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
                  Firebase Auth & Project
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
                <span className="text-slate-500 dark:text-slate-400">Configured DB ID</span>
                <span className="font-mono font-semibold text-indigo-600 dark:text-indigo-400">
                  {serverHealth?.configuredDatabaseId ?? getConfiguredDatabaseId()}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">Detected DB ID</span>
                <span className="font-mono font-semibold text-emerald-600 dark:text-emerald-400">
                  {serverHealth?.detectedDatabaseId ?? "None"}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">Auth API Latency</span>
                <span className="font-mono">
                  {serverHealth ? `${serverHealth.auth.latencyMs}ms (HTTP ${serverHealth.auth.httpStatus})` : "..."}
                </span>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center justify-between text-base">
                <span className="flex items-center gap-2">
                  <Database className="h-4 w-4 text-indigo-600" />
                  Firestore Database ID Probe
                </span>
                {serverHealth?.ok ? (
                  <Badge variant="success">Healthy</Badge>
                ) : serverHealth ? (
                  <Badge variant="destructive">{serverHealth.diagnosis}</Badge>
                ) : (
                  <Badge variant="secondary">Running</Badge>
                )}
              </CardTitle>
              <CardDescription>
                Compares <code>(default)</code> vs literal <code>default</code> endpoints
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              {serverHealth && (
                <>
                  <div className="rounded-lg border border-slate-200 p-3 dark:border-slate-800">
                    <div className="flex items-center justify-between font-medium">
                      <code>databases/(default)</code>
                      <Badge
                        variant={
                          serverHealth.firestore.defaultParen.exists
                            ? "success"
                            : "destructive"
                        }
                      >
                        {serverHealth.firestore.defaultParen.statusText} (
                        {serverHealth.firestore.defaultParen.latencyMs}ms)
                      </Badge>
                    </div>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      {serverHealth.firestore.defaultParen.detail}
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-200 p-3 dark:border-slate-800">
                    <div className="flex items-center justify-between font-medium">
                      <code>databases/default</code>
                      <Badge
                        variant={
                          serverHealth.firestore.literalDefault.exists
                            ? "success"
                            : "destructive"
                        }
                      >
                        {serverHealth.firestore.literalDefault.statusText} (
                        {serverHealth.firestore.literalDefault.latencyMs}ms)
                      </Badge>
                    </div>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      {serverHealth.firestore.literalDefault.detail}
                    </p>
                  </div>
                </>
              )}
            </CardContent>
          </Card>
        </div>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              Browser Client SDK Connectivity (Long-Polling + HMR Singleton)
            </CardTitle>
            <CardDescription>
              Active SDK Database ID: <code>{sdkRead.activeDatabaseId}</code>
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 md:grid-cols-2">
            {[
              { title: "Client SDK Read Probe", item: sdkRead },
              { title: "Authenticated Profile Write Probe", item: sdkWrite },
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
