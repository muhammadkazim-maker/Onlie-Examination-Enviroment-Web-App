"use client";

import * as React from "react";
import {
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Shuffle,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export interface DirectPasswordResetTarget {
  uid: string;
  name: string;
  email: string;
  role?: string | null;
}

function generateTemporaryPassword(length = 10): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  const randomBytes = new Uint8Array(length);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(randomBytes);
  } else {
    for (let i = 0; i < length; i += 1) {
      randomBytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let out = "Hes";
  for (let i = 0; i < length - 3; i += 1) {
    out += chars[randomBytes[i] % chars.length];
  }
  return out;
}

export function DirectPasswordResetModal({
  target,
  getIdToken,
  onClose,
  onSuccess,
}: {
  target: DirectPasswordResetTarget | null;
  getIdToken: () => Promise<string | null>;
  onClose: () => void;
  onSuccess?: (message: string) => void;
}) {
  if (!target) return null;

  return (
    <DirectPasswordResetDialog
      key={`${target.uid}:${target.email}`}
      target={target}
      getIdToken={getIdToken}
      onClose={onClose}
      onSuccess={onSuccess}
    />
  );
}

function DirectPasswordResetDialog({
  target,
  getIdToken,
  onClose,
  onSuccess,
}: {
  target: DirectPasswordResetTarget;
  getIdToken: () => Promise<string | null>;
  onClose: () => void;
  onSuccess?: (message: string) => void;
}) {
  const [newPassword, setNewPassword] = React.useState("");
  const [showPassword, setShowPassword] = React.useState(true);
  const [copied, setCopied] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [updatedPassword, setUpdatedPassword] = React.useState<string | null>(null);

  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) {
        onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [submitting, onClose]);

  const handleCopy = async (text: string) => {
    if (!text) return;
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (!ok) {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "true");
        ta.style.position = "fixed";
        ta.style.left = "-9999px";
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand("copy");
        document.body.removeChild(ta);
      } catch {
        ok = false;
      }
    }
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const trimmed = newPassword.trim();
    if (trimmed.length < 6) {
      setError("Password must be at least 6 characters long.");
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const token = await getIdToken();
      if (!token) throw new Error("Your admin session expired. Please sign in again.");

      const res = await fetch("/api/admin/users/direct-reset-password", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          userId: target.uid,
          email: target.email,
          newPassword: trimmed,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
      };
      if (!res.ok || !json.ok) {
        throw new Error(json.error || "Failed to update password.");
      }

      setUpdatedPassword(trimmed);
      onSuccess?.(`Password updated instantly for ${target.name || target.email}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update password.");
    } finally {
      setSubmitting(false);
    }
  };

  const roleLabel = target.role
    ? target.role.charAt(0).toUpperCase() + target.role.slice(1)
    : "User";

  return (
    <div
      className="fixed inset-0 z-[98] flex items-center justify-center bg-black/75 p-3 sm:p-4"
      onClick={() => {
        if (!submitting) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="direct-reset-modal-title"
        onClick={(e) => e.stopPropagation()}
        className="modal-enter w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-white/[0.12] dark:bg-[#0D0D12] sm:p-6"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-100 text-blue-600 dark:bg-blue-500/20 dark:text-sky-400">
              <KeyRound className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2
                id="direct-reset-modal-title"
                className="portal-display text-base font-bold text-slate-900 dark:text-white sm:text-lg"
              >
                Set New Password
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Instant update — no reset email required
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={submitting}
            aria-label="Close password reset dialog"
            onClick={onClose}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40 dark:hover:bg-white/10 dark:hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50/80 px-4 py-3 text-sm dark:border-white/[0.10] dark:bg-black">
          <p className="font-bold text-slate-900 dark:text-white break-words">
            {target.name || "Account"}
          </p>
          <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300 break-all">
            {target.email}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Role: <span className="font-semibold text-slate-800 dark:text-slate-200">{roleLabel}</span>
          </p>
        </div>

        {updatedPassword ? (
          <div className="mt-4 space-y-4">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900 dark:border-emerald-500/30 dark:bg-emerald-950/40 dark:text-emerald-200">
              <div className="flex items-center gap-2 font-bold">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                Password Updated Instantly!
              </div>
              <p className="mt-1 text-xs opacity-90">
                Share this password with the user so they can sign in right away.
              </p>
              <div className="mt-3 flex items-center justify-between gap-2 rounded-lg border border-emerald-300/70 bg-white px-3 py-2 font-mono text-sm font-semibold text-slate-900 dark:border-emerald-500/40 dark:bg-black dark:text-white">
                <span className="truncate">{updatedPassword}</span>
                <button
                  type="button"
                  onClick={() => void handleCopy(updatedPassword)}
                  className="inline-flex min-h-[34px] shrink-0 items-center gap-1 rounded-md bg-emerald-600 px-2.5 text-xs font-semibold text-white hover:bg-emerald-700 cursor-pointer"
                >
                  {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {copied ? "Copied!" : "Copy"}
                </button>
              </div>
            </div>

            <Button type="button" onClick={onClose} className="min-h-[44px] w-full">
              Done
            </Button>
          </div>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="admin-direct-new-password">Temporary Password</Label>
                <button
                  type="button"
                  onClick={() => {
                    setNewPassword(generateTemporaryPassword());
                    setShowPassword(true);
                    setError(null);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-blue-600 hover:bg-blue-50 dark:text-sky-400 dark:hover:bg-blue-500/10 cursor-pointer"
                >
                  <Shuffle className="h-3.5 w-3.5" />
                  Generate
                </button>
              </div>

              <div className="flex items-center gap-2">
                <div className="relative flex-1 min-w-0">
                  <Input
                    id="admin-direct-new-password"
                    type={showPassword ? "text" : "password"}
                    value={newPassword}
                    onChange={(e) => {
                      setNewPassword(e.target.value);
                      setError(null);
                    }}
                    placeholder="Enter at least 6 characters..."
                    autoComplete="new-password"
                    className="pr-10 font-mono text-sm min-h-[44px] dark:bg-black"
                    required
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>

                <Button
                  type="button"
                  variant="outline"
                  disabled={!newPassword.trim()}
                  onClick={() => void handleCopy(newPassword.trim())}
                  className="min-h-[44px] shrink-0 px-3"
                  aria-label="Copy password"
                >
                  {copied ? (
                    <Check className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <Copy className="h-4 w-4" />
                  )}
                </Button>
              </div>
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700 dark:border-rose-500/30 dark:bg-rose-950/40 dark:text-rose-200"
              >
                {error}
              </div>
            )}

            <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
              <Button
                type="button"
                variant="outline"
                disabled={submitting}
                onClick={onClose}
                className="min-h-[44px] w-full sm:w-auto"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={submitting || newPassword.trim().length < 6}
                className="min-h-[44px] w-full sm:w-auto"
              >
                {submitting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Updating...
                  </>
                ) : (
                  <>
                    <KeyRound className="h-4 w-4" />
                    Update Password Instantly
                  </>
                )}
              </Button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
