"use client";

import * as React from "react";
import {
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  Loader2,
  Search,
  Trash2,
  UserSearch,
  X,
} from "lucide-react";
import type { DirectPasswordResetTarget } from "@/components/admin/direct-password-reset-modal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

interface LookupMatch {
  userId: string;
  email: string;
  profileName: string | null;
  role: string | null;
  className: string | null;
  createdAt: string | null;
  inDatabase: boolean;
  inFirebaseAuth: boolean;
  inSupabaseAuth: boolean;
  status: "ACTIVE" | "ORPHANED_AUTH" | "ORPHANED_DB";
  firebaseCheckSkipped?: boolean;
}

interface LookupProviders {
  primaryAuth: string;
  firebaseAdminConfigured: boolean;
  firebaseError: string | null;
  supabaseServiceRoleConfigured: boolean;
  supabaseAuthError: string | null;
  databaseError: string | null;
}

export function CheckStuckEmailModal({
  open,
  getIdToken,
  onClose,
  onSetNewPassword,
  onDeleted,
}: {
  open: boolean;
  getIdToken: () => Promise<string | null>;
  onClose: () => void;
  onSetNewPassword: (target: DirectPasswordResetTarget) => void;
  onDeleted?: (message: string) => void;
}) {
  const [query, setQuery] = React.useState("");
  const [loading, setLoading] = React.useState(false);
  const [searched, setSearched] = React.useState(false);
  const [matches, setMatches] = React.useState<LookupMatch[]>([]);
  const [providers, setProviders] = React.useState<LookupProviders | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [deletingKey, setDeletingKey] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !deletingKey) {
        onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, deletingKey, onClose]);

  if (!open) return null;

  const runSearch = async (searchText?: string) => {
    const q = (searchText ?? query).trim();
    if (q.length < 3) {
      setError("Enter at least 3 characters (e.g., 18@gmail.com).");
      return;
    }

    setLoading(true);
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      if (!token) throw new Error("Your admin session expired. Please sign in again.");

      const res = await fetch(
        `/api/admin/users/auth-lookup?email=${encodeURIComponent(q)}`,
        {
          method: "GET",
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        }
      );
      const json = (await res.json().catch(() => ({}))) as {
        matches?: LookupMatch[];
        providers?: LookupProviders;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(json.error || "Failed to look up email.");
      }

      setMatches(Array.isArray(json.matches) ? json.matches : []);
      setProviders(json.providers ?? null);
      setSearched(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to look up email.");
    } finally {
      setLoading(false);
    }
  };

  const handleCleanup = async (match: LookupMatch) => {
    const key = `${match.userId}:${match.email}`;
    if (deletingKey) return;
    setDeletingKey(key);
    setError(null);
    setNotice(null);
    try {
      const token = await getIdToken();
      if (!token) throw new Error("Your admin session expired. Please sign in again.");

      const qs = new URLSearchParams({ cleanup: "1" });
      if (match.email) qs.set("email", match.email);

      const res = await fetch(
        `/api/admin/users/${encodeURIComponent(match.userId)}?${qs.toString()}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        firebaseAuthNotice?: string | null;
      };
      if (!res.ok || !json.ok) {
        throw new Error(json.error || "Failed to clean up account.");
      }

      const msg = json.firebaseAuthNotice
        ? `Account cleaned up. ${json.firebaseAuthNotice}`
        : `Account ${match.email || match.userId} cleaned up from all stores. The student can register fresh now.`;
      setNotice(msg);
      onDeleted?.(msg);
      setMatches((prev) =>
        prev.filter((m) => !(m.userId === match.userId && m.email === match.email))
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to clean up account.");
    } finally {
      setDeletingKey(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[94] flex items-center justify-center bg-black/75 p-3 sm:p-4"
      onClick={() => {
        if (!deletingKey) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="check-stuck-email-title"
        onClick={(e) => e.stopPropagation()}
        className="modal-enter flex max-h-[90dvh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-white/[0.12] dark:bg-[#0D0D12]"
      >
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-white/[0.08]">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-100 text-blue-600 dark:bg-blue-500/20 dark:text-sky-400">
              <UserSearch className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2
                id="check-stuck-email-title"
                className="portal-display text-base font-bold text-slate-900 dark:text-white sm:text-lg"
              >
                Check Stuck Email
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Scan Database, Firebase Auth, and Supabase Auth for active or orphaned accounts
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={Boolean(deletingKey)}
            aria-label="Close stuck email checker"
            onClick={onClose}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40 dark:hover:bg-white/10 dark:hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void runSearch();
            }}
            className="flex flex-col gap-2 sm:flex-row"
          >
            <div className="relative flex-1 min-w-0">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <Input
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setError(null);
                }}
                placeholder="Type full or partial email (e.g. 18@gmail.com)..."
                aria-label="Email address or partial email to look up"
                className="min-h-[44px] pl-9 dark:bg-black"
              />
            </div>
            <Button
              type="submit"
              disabled={loading || query.trim().length < 3}
              className="min-h-[44px] w-full sm:w-auto shrink-0"
            >
              {loading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Checking...
                </>
              ) : (
                <>
                  <Search className="h-4 w-4" />
                  Check Email
                </>
              )}
            </Button>
          </form>

          {providers && !providers.firebaseAdminConfigured && (
            <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                <strong>Firebase Auth Admin secret not configured yet.</strong> Database and Supabase Auth were searched. Add{" "}
                <code className="rounded bg-amber-100 px-1 py-0.5 font-mono text-[11px] dark:bg-amber-900/50">
                  FIREBASE_SERVICE_ACCOUNT_JSON
                </code>{" "}
                in server secrets to enable live Firebase Auth lookup, direct resets, and full cross-provider deletion.
              </span>
            </div>
          )}

          {notice && (
            <div
              role="status"
              className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-900 dark:border-emerald-500/30 dark:bg-emerald-950/40 dark:text-emerald-200"
            >
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{notice}</span>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700 dark:border-rose-500/30 dark:bg-rose-950/40 dark:text-rose-200"
            >
              {error}
            </div>
          )}

          {searched && matches.length === 0 && !loading && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-8 text-center text-sm text-slate-600 dark:border-white/[0.10] dark:bg-black dark:text-slate-300">
              No matching records found for <span className="font-semibold">&ldquo;{query.trim()}&rdquo;</span> across the checked stores.
            </div>
          )}

          {matches.length > 0 && (
            <div className="space-y-3">
              {matches.map((match) => {
                const key = `${match.userId}:${match.email}`;
                const isDeleting = deletingKey === key;
                const statusBadgeVariant =
                  match.status === "ACTIVE"
                    ? "success"
                    : match.status === "ORPHANED_AUTH"
                      ? "warning"
                      : "destructive";
                const statusLabel =
                  match.status === "ACTIVE"
                    ? match.firebaseCheckSkipped
                      ? "IN DATABASE"
                      : "ACTIVE"
                    : match.status;

                return (
                  <div
                    key={key}
                    className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-white/[0.10] dark:bg-black"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-bold text-slate-900 dark:text-white break-words">
                          {match.profileName || "Unnamed Account"}
                        </p>
                        <p className="text-xs text-slate-600 dark:text-slate-300 break-all">
                          {match.email || "No email"}
                        </p>
                        <p className="mt-1 font-mono text-[11px] text-slate-500 dark:text-slate-400 break-all">
                          UID: {match.userId}
                          {match.role ? ` · Role: ${match.role}` : ""}
                          {match.className ? ` · Class: ${match.className}` : ""}
                        </p>
                      </div>

                      <Badge variant={statusBadgeVariant} className="shrink-0">
                        {statusLabel}
                      </Badge>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold">
                      <span
                        className={`rounded-md px-2 py-0.5 ${
                          match.inDatabase
                            ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                            : "bg-slate-200/80 text-slate-500 dark:bg-white/[0.06] dark:text-slate-400"
                        }`}
                      >
                        DB: {match.inDatabase ? "Present" : "Missing"}
                      </span>
                      <span
                        className={`rounded-md px-2 py-0.5 ${
                          match.inFirebaseAuth
                            ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                            : match.firebaseCheckSkipped
                              ? "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                              : "bg-slate-200/80 text-slate-500 dark:bg-white/[0.06] dark:text-slate-400"
                        }`}
                      >
                        Firebase Auth:{" "}
                        {match.inFirebaseAuth
                          ? "Present"
                          : match.firebaseCheckSkipped
                            ? "Not checked"
                            : "Missing"}
                      </span>
                      <span
                        className={`rounded-md px-2 py-0.5 ${
                          match.inSupabaseAuth
                            ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                            : "bg-slate-200/80 text-slate-500 dark:bg-white/[0.06] dark:text-slate-400"
                        }`}
                      >
                        Supabase Auth: {match.inSupabaseAuth ? "Present" : "Missing"}
                      </span>
                    </div>

                    <div className="flex flex-col gap-2 pt-1 sm:flex-row">
                      <Button
                        type="button"
                        size="sm"
                        disabled={isDeleting || match.role === "admin"}
                        onClick={() =>
                          onSetNewPassword({
                            uid: match.userId,
                            name: match.profileName || match.email,
                            email: match.email,
                            role: match.role,
                          })
                        }
                        className="min-h-[40px] w-full sm:w-auto"
                      >
                        <KeyRound className="h-3.5 w-3.5" />
                        Set New Password
                      </Button>

                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        disabled={isDeleting || match.role === "admin"}
                        onClick={() => void handleCleanup(match)}
                        className="min-h-[40px] w-full sm:w-auto bg-rose-600 text-white hover:bg-rose-700"
                      >
                        {isDeleting ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="h-3.5 w-3.5" />
                        )}
                        Clean Up / Delete Stuck Account
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
