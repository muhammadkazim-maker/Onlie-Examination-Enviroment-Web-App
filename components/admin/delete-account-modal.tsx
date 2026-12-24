"use client";

import * as React from "react";
import { AlertTriangle, Loader2, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";

export interface DeleteAccountTarget {
  uid: string;
  name: string;
  email: string;
  role: "student" | "teacher" | "admin";
}

export function DeleteAccountModal({
  target,
  deleting,
  error,
  onCancel,
  onConfirm,
}: {
  target: DeleteAccountTarget | null;
  deleting: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  React.useEffect(() => {
    if (!target) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !deleting) {
        onCancel();
      }
    };
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, [target, deleting, onCancel]);

  if (!target) return null;

  const roleLabel =
    target.role === "teacher"
      ? "Teacher"
      : target.role === "admin"
        ? "Administrator"
        : "Student";

  return (
    <div
      className="fixed inset-0 z-[95] flex items-center justify-center bg-black/75 p-4"
      onClick={() => {
        if (!deleting) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="delete-account-modal-title"
        onClick={(e) => e.stopPropagation()}
        className="modal-enter w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 shadow-2xl dark:border-white/[0.12] dark:bg-[#0D0D12]"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-rose-100 text-rose-600 dark:bg-rose-950/60 dark:text-rose-400">
              <AlertTriangle className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2
                id="delete-account-modal-title"
                className="portal-display text-base sm:text-lg font-bold text-slate-900 dark:text-white"
              >
                Delete {roleLabel} Account
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Permanent administrator action
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={deleting}
            aria-label="Close confirmation dialog"
            onClick={onCancel}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40 dark:hover:bg-white/10 dark:hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 space-y-3">
          <div className="rounded-xl border border-slate-200 bg-slate-50/80 px-4 py-3 text-sm dark:border-white/[0.10] dark:bg-[#14141B]">
            <p className="font-bold text-slate-900 dark:text-white break-words">
              {target.name}
            </p>
            <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300 break-all">
              {target.email}
            </p>
            <p className="mt-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">
              Role: <span className="font-semibold text-slate-800 dark:text-slate-200">{roleLabel}</span>
            </p>
          </div>

          <p className="text-sm leading-relaxed text-slate-700 dark:text-slate-200">
            This will permanently delete this account, login access, exam attempts,
            and records from the entire system. This action cannot be undone.
          </p>

          {target.role === "teacher" && (
            <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
              Exams previously authored by this teacher will remain preserved with
              their ownership detached so historical student results stay intact.
            </p>
          )}

          {error && (
            <div
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700 dark:border-rose-500/30 dark:bg-rose-950/40 dark:text-rose-200"
            >
              {error}
            </div>
          )}
        </div>

        <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button
            type="button"
            variant="outline"
            disabled={deleting}
            onClick={onCancel}
            className="min-h-[42px] w-full sm:w-auto"
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={deleting}
            onClick={onConfirm}
            className="min-h-[42px] w-full sm:w-auto gap-1.5 bg-rose-600 text-white hover:bg-rose-700"
          >
            {deleting ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Trash2 className="h-4 w-4" />
            )}
            {deleting ? "Deleting..." : "Permanently Delete Account"}
          </Button>
        </div>
      </div>
    </div>
  );
}
