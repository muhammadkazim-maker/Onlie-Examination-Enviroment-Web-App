"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  updateProfile,
} from "firebase/auth";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  KeyRound,
  Loader2,
  Lock,
  ShieldCheck,
  UserPlus,
} from "lucide-react";
import { getPostAuthDestination, useAuth } from "@/components/providers/auth-provider";
import { PasswordInput } from "@/components/shared/password-input";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { getFirebaseAuth } from "@/lib/firebase";
import { formatAuthError } from "@/lib/firebase-db";

interface BootstrapStatus {
  configured: boolean;
  hasAdmin: boolean;
  bootstrapLocked: boolean;
  secretRequired: boolean;
}

export default function AdminBootstrapSetupPage() {
  const router = useRouter();
  const { profile, loading: authLoading, refreshProfile } = useAuth();

  const [status, setStatus] = React.useState<BootstrapStatus | null>(null);
  const [loadingStatus, setLoadingStatus] = React.useState(true);
  const [authMode, setAuthMode] = React.useState<"create" | "signin">("create");
  const [name, setName] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [bootstrapSecret, setBootstrapSecret] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [success, setSuccess] = React.useState<string | null>(null);

  React.useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch("/api/admin/bootstrap", { cache: "no-store" });
        const json = (await res.json()) as BootstrapStatus;
        if (active) setStatus(json);
      } catch {
        if (active) {
          setStatus({
            configured: false,
            hasAdmin: false,
            bootstrapLocked: false,
            secretRequired: false,
          });
        }
      } finally {
        if (active) setLoadingStatus(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  React.useEffect(() => {
    if (!authLoading && profile && profile.role === "admin") {
      router.replace("/admin");
    }
  }, [authLoading, profile, router]);

  const handleBootstrap = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    setSuccess(null);
    setSubmitting(true);

    try {
      const auth = getFirebaseAuth();
      let currentUser = auth.currentUser;

      if (!currentUser) {
        if (!email.trim() || !password) {
          throw new Error("Please enter email and password.");
        }
        if (authMode === "create") {
          if (!name.trim() || name.trim().length < 2) {
            throw new Error("Administrator full name must be at least 2 characters.");
          }
          const cred = await createUserWithEmailAndPassword(
            auth,
            email.trim().toLowerCase(),
            password
          );
          await updateProfile(cred.user, { displayName: name.trim() });
          currentUser = cred.user;
        } else {
          const cred = await signInWithEmailAndPassword(
            auth,
            email.trim().toLowerCase(),
            password
          );
          currentUser = cred.user;
        }
      }

      const token = await currentUser.getIdToken(true);
      const res = await fetch("/api/admin/bootstrap", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          name: name.trim() || currentUser.displayName || undefined,
          bootstrapSecret: bootstrapSecret.trim() || undefined,
        }),
      });

      const body = (await res.json().catch(() => ({}))) as {
        profile?: typeof profile;
        error?: string;
      };
      if (!res.ok || !body.profile) {
        throw new Error(body.error || "Administrator bootstrap failed.");
      }

      const refreshed = await refreshProfile();
      setSuccess("Administrator governance enabled. Redirecting to console...");
      router.replace(refreshed ? getPostAuthDestination(refreshed) : "/admin");
    } catch (err) {
      setError(formatAuthError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const permanentlyLocked = Boolean(
    status?.bootstrapLocked || status?.hasAdmin
  );

  return (
    <div className="min-h-[100dvh] bg-slate-50 px-4 py-8 text-slate-900 dark:bg-black dark:text-zinc-50 flex flex-col justify-center">
      <div className="mx-auto w-full max-w-lg space-y-5">
        <div className="flex items-center justify-between">
          <Link
            href="/"
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg px-2 text-xs font-semibold text-slate-600 transition-[transform,colors] duration-150 hover:text-indigo-600 active:scale-[0.97] dark:text-slate-300 dark:hover:text-indigo-400"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to Sign In
          </Link>
          <ThemeToggle className="h-9 w-9 rounded-xl" />
        </div>

        <Card className="border-slate-200/90 shadow-lg dark:border-white/[0.12] dark:bg-[#0A0A0E]">
          <CardHeader className="space-y-2 pb-4">
            <div className="flex items-center gap-2 text-xs font-semibold text-amber-600 dark:text-amber-400">
              <ShieldCheck className="h-4 w-4" />
              First-Run Administrator Governance Setup
            </div>
            <CardTitle className="portal-display text-2xl font-bold">
              Administrator Bootstrap
            </CardTitle>
            <CardDescription className="text-xs leading-relaxed">
              Provision the initial school administrator account. Once an administrator
              is active, public bootstrap locks permanently unless authorized with the
              server-side bootstrap credential.
            </CardDescription>
          </CardHeader>

          <CardContent className="space-y-4">
            {loadingStatus ? (
              <div className="flex items-center justify-center py-10">
                <Loader2 className="h-7 w-7 animate-spin text-indigo-600" />
              </div>
            ) : !status?.configured ? (
              <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-800 dark:border-rose-500/30 dark:bg-rose-950/30 dark:text-rose-200">
                Server database credentials are not configured yet. Set Supabase environment
                variables before bootstrapping an administrator account.
              </div>
            ) : permanentlyLocked ? (
              <div className="space-y-4">
                <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-200">
                  <Lock className="mt-0.5 h-4 w-4 shrink-0" />
                  <div>
                    <p className="font-semibold">Bootstrap Permanently Locked</p>
                    <p className="mt-1">
                      An administrator account already exists for this deployment. Sign in
                      from the main portal with your administrator credentials to manage users.
                    </p>
                  </div>
                </div>
                <Button asChild className="w-full min-h-[44px]">
                  <Link href="/">Return to Portal Sign In</Link>
                </Button>
              </div>
            ) : (
              <form onSubmit={handleBootstrap} className="space-y-4">
                {profile && (
                  <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3 text-xs text-indigo-900 dark:border-indigo-500/30 dark:bg-indigo-950/30 dark:text-indigo-200">
                    Signed in as <strong>{profile.email}</strong>. Submitting will upgrade
                    this verified session to Administrator.
                  </div>
                )}

                {!profile && (
                  <>
                    <div className="grid grid-cols-2 gap-2 rounded-xl bg-slate-100 p-1 dark:bg-[#12121A]">
                      <button
                        type="button"
                        onClick={() => setAuthMode("create")}
                        className={`min-h-[38px] rounded-lg text-xs font-semibold transition-[transform,colors] duration-150 active:scale-[0.97] cursor-pointer ${
                          authMode === "create"
                            ? "bg-white text-slate-900 shadow-xs dark:bg-[#1D1D29] dark:text-white"
                            : "text-slate-600 dark:text-slate-400"
                        }`}
                      >
                        Create Admin Account
                      </button>
                      <button
                        type="button"
                        onClick={() => setAuthMode("signin")}
                        className={`min-h-[38px] rounded-lg text-xs font-semibold transition-[transform,colors] duration-150 active:scale-[0.97] cursor-pointer ${
                          authMode === "signin"
                            ? "bg-white text-slate-900 shadow-xs dark:bg-[#1D1D29] dark:text-white"
                            : "text-slate-600 dark:text-slate-400"
                        }`}
                      >
                        Use Existing Account
                      </button>
                    </div>

                    {authMode === "create" && (
                      <div className="space-y-1.5">
                        <Label htmlFor="admin-setup-name" className="text-xs font-semibold">
                          Administrator Full Name *
                        </Label>
                        <Input
                          id="admin-setup-name"
                          required
                          placeholder="e.g. Principal Tariq Mahmood"
                          value={name}
                          onChange={(e) => setName(e.target.value)}
                        />
                      </div>
                    )}

                    <div className="space-y-1.5">
                      <Label htmlFor="admin-setup-email" className="text-xs font-semibold">
                        Administrator Email *
                      </Label>
                      <Input
                        id="admin-setup-email"
                        type="email"
                        required
                        placeholder="admin@institution.edu"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                      />
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="admin-setup-password" className="text-xs font-semibold">
                        Password *
                      </Label>
                      <PasswordInput
                        id="admin-setup-password"
                        required
                        minLength={6}
                        placeholder="Minimum 6 characters"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                      />
                    </div>
                  </>
                )}

                {status.secretRequired && (
                  <div className="space-y-1.5">
                    <Label htmlFor="admin-setup-secret" className="text-xs font-semibold flex items-center gap-1.5">
                      <KeyRound className="h-3.5 w-3.5 text-amber-500" />
                      Server Bootstrap Secret *
                    </Label>
                    <PasswordInput
                      id="admin-setup-secret"
                      required
                      placeholder="Enter ADMIN_BOOTSTRAP_SECRET"
                      value={bootstrapSecret}
                      onChange={(e) => setBootstrapSecret(e.target.value)}
                    />
                  </div>
                )}

                {error && (
                  <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-950/30 dark:text-rose-200">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{error}</span>
                  </div>
                )}

                {success && (
                  <div className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-950/30 dark:text-emerald-200">
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{success}</span>
                  </div>
                )}

                <Button
                  type="submit"
                  disabled={submitting}
                  className="w-full min-h-[46px] bg-indigo-600 text-white hover:bg-indigo-700"
                >
                  {submitting ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <UserPlus className="h-4 w-4" />
                  )}
                  {submitting
                    ? "Provisioning Administrator..."
                    : "Claim Administrator Console"}
                </Button>
              </form>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
