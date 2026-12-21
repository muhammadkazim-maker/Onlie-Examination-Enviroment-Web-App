"use client";

import * as React from "react";
import { AlertTriangle, Loader2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { PortalExam } from "@/types/teacher-portal";

export function DeleteExamDialog({
  exam,
  attemptCount,
  loadingAttemptCount = false,
  deleting = false,
  error = null,
  onClose,
  onConfirm,
}: {
  exam: PortalExam | null;
  attemptCount: number;
  loadingAttemptCount?: boolean;
  deleting?: boolean;
  error?: string | null;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog
      open={Boolean(exam)}
      onOpenChange={(open) => {
        if (!open && !deleting) onClose();
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <div className="mb-1 flex h-11 w-11 items-center justify-center rounded-xl border border-rose-200/90 bg-rose-50 text-rose-600 dark:border-rose-500/30 dark:bg-rose-950/50 dark:text-rose-400">
            <AlertTriangle className="h-5 w-5" aria-hidden="true" />
          </div>
          <DialogTitle className="pr-8">Delete Examination?</DialogTitle>
          <DialogDescription className="break-words text-slate-600 dark:text-zinc-300">
            You are about to permanently delete{" "}
            <strong className="font-semibold text-slate-900 dark:text-white">
              {exam?.title}
            </strong>
            {exam?.subject ? (
              <>
                {" "}
                <span className="text-slate-500 dark:text-zinc-400">
                  ({exam.subject})
                </span>
              </>
            ) : null}
            . This action cannot be undone.
          </DialogDescription>
        </DialogHeader>

        {loadingAttemptCount ? (
          <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600 dark:border-white/10 dark:bg-[#12121A] dark:text-zinc-300">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-500 shrink-0" />
            Checking recorded student attempts...
          </div>
        ) : attemptCount > 0 ? (
          <div className="rounded-xl border border-amber-300/80 bg-amber-50 px-3.5 py-3 text-xs leading-relaxed text-amber-900 dark:border-amber-500/35 dark:bg-amber-950/35 dark:text-amber-200">
            <p className="font-semibold tabular-nums">
              Warning: {attemptCount} recorded student attempt
              {attemptCount === 1 ? "" : "s"} will also be permanently deleted
            </p>
            <p className="mt-0.5 text-amber-800/90 dark:text-amber-200/80">
              All associated grades, finalized scores, and proctoring violation
              logs for this exam will be removed.
            </p>
          </div>
        ) : (
          <div className="rounded-xl border border-slate-200/90 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600 dark:border-white/10 dark:bg-[#12121A] dark:text-zinc-300">
            No student attempts are recorded for this exam yet.
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="rounded-xl border border-rose-300/80 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800 dark:border-rose-500/35 dark:bg-rose-950/40 dark:text-rose-200 break-words"
          >
            {error}
          </div>
        )}

        <DialogFooter className="gap-2 pt-1">
          <Button
            type="button"
            variant="outline"
            disabled={deleting}
            onClick={onClose}
            className="min-h-[44px] w-full sm:w-auto"
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={deleting || loadingAttemptCount}
            onClick={onConfirm}
            className="min-h-[44px] w-full sm:w-auto"
          >
            {deleting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Deleting...
              </>
            ) : (
              <>
                <Trash2 className="h-4 w-4" />
                Delete Exam
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
