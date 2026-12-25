"use client";

import * as React from "react";
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  GraduationCap,
  Hash,
  Loader2,
  Mail,
  Merge,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  formatJoinDate,
  getStudentInitials,
  type StudentDirectoryItem,
} from "@/lib/student-directory";
import { cn } from "@/lib/utils";

function MergeCardAvatar({
  src,
  name,
}: {
  src: string | null | undefined;
  name: string;
}) {
  const [failedSrc, setFailedSrc] = React.useState<string | null>(null);
  const showImage = Boolean(src) && failedSrc !== src;

  if (showImage && src) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={src}
        alt={`${name} profile photo`}
        referrerPolicy="no-referrer"
        onError={() => setFailedSrc(src)}
        className="h-14 w-14 shrink-0 rounded-full object-cover ring-2 ring-blue-100 dark:ring-blue-500/30 bg-slate-100 dark:bg-slate-900"
      />
    );
  }

  return (
    <div
      aria-label={`${name} initials avatar`}
      className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-blue-700 via-blue-600 to-sky-500 text-base font-bold text-white ring-2 ring-blue-100 dark:ring-blue-500/30 select-none"
    >
      {getStudentInitials(name)}
    </div>
  );
}

export interface MergeStudentsModalProps {
  open: boolean;
  members: StudentDirectoryItem[];
  recommendedPrimaryId: string;
  reasons: string[];
  merging: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: (primaryUserId: string, duplicateUserId: string) => void;
}

export function MergeStudentsModal({
  open,
  members,
  recommendedPrimaryId,
  reasons,
  merging,
  error,
  onCancel,
  onConfirm,
}: MergeStudentsModalProps) {
  const memberKey = members.map((m) => m.id).join("|");
  const [selection, setSelection] = React.useState<{
    key: string;
    primaryId: string;
    duplicateId: string;
  } | null>(null);

  React.useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !merging) {
        onCancel();
      }
    };
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, [open, merging, onCancel]);

  if (!open || members.length < 2) return null;

  const defaultPrimary = members.some((m) => m.id === recommendedPrimaryId)
    ? recommendedPrimaryId
    : members[0].id;
  const defaultDuplicate =
    members.find((m) => m.id !== defaultPrimary)?.id ?? members[1].id;

  const activeSelection =
    selection && selection.key === memberKey
      ? selection
      : { key: memberKey, primaryId: defaultPrimary, duplicateId: defaultDuplicate };

  const displayedPair = members.slice(0, 2);
  const selectedPrimary =
    members.find((m) => m.id === activeSelection.primaryId) ?? displayedPair[0];
  const selectedDuplicate =
    members.find(
      (m) => m.id === activeSelection.duplicateId && m.id !== selectedPrimary.id
    ) ??
    members.find((m) => m.id !== selectedPrimary.id) ??
    displayedPair[1];

  const handleSelectPrimary = (candidateId: string) => {
    if (merging || candidateId === selectedPrimary.id) return;
    const other =
      members.find((m) => m.id === selectedPrimary.id) ??
      members.find((m) => m.id !== candidateId);
    setSelection({
      key: memberKey,
      primaryId: candidateId,
      duplicateId: other?.id ?? defaultDuplicate,
    });
  };

  return (
    <div
      className="fixed inset-0 z-[95] flex items-center justify-center bg-black/75 p-3 sm:p-4"
      onClick={() => {
        if (!merging) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="merge-students-modal-title"
        onClick={(e) => e.stopPropagation()}
        className="modal-enter flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-white/[0.12] dark:bg-[#0D0D12]"
      >
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-white/[0.08] sm:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300">
              <Merge className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2
                id="merge-students-modal-title"
                className="portal-display text-base sm:text-lg font-bold text-slate-900 dark:text-white"
              >
                Merge Student Profiles
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Choose the primary account to keep. All records from the duplicate will be moved safely into it.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={merging}
            aria-label="Close merge modal"
            onClick={onCancel}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40 dark:hover:bg-white/10 dark:hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 sm:px-6">
          {reasons.length > 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-200">
              <span className="font-semibold">Why these matched: </span>
              {reasons.join(" · ")}
            </div>
          )}

          {members.length > 2 && (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <label className="space-y-1 text-xs font-medium text-slate-600 dark:text-slate-300">
                <span>Primary Profile (KEEP)</span>
                <select
                  value={selectedPrimary.id}
                  disabled={merging}
                  onChange={(e) => {
                    const nextPrimary = e.target.value;
                    const nextDup =
                      nextPrimary === selectedDuplicate.id
                        ? members.find((m) => m.id !== nextPrimary)?.id ??
                          defaultDuplicate
                        : selectedDuplicate.id;
                    setSelection({
                      key: memberKey,
                      primaryId: nextPrimary,
                      duplicateId: nextDup,
                    });
                  }}
                  className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-900 dark:border-white/[0.12] dark:bg-[#14141B] dark:text-white"
                >
                  {members.map((m) => (
                    <option key={m.id} value={m.id}>
                      #{m.joinNumber} {m.name} ({m.email})
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-xs font-medium text-slate-600 dark:text-slate-300">
                <span>Duplicate Profile (MERGE &amp; DELETE)</span>
                <select
                  value={selectedDuplicate.id}
                  disabled={merging}
                  onChange={(e) =>
                    setSelection({
                      key: memberKey,
                      primaryId: selectedPrimary.id,
                      duplicateId: e.target.value,
                    })
                  }
                  className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-900 dark:border-white/[0.12] dark:bg-[#14141B] dark:text-white"
                >
                  {members
                    .filter((m) => m.id !== selectedPrimary.id)
                    .map((m) => (
                      <option key={m.id} value={m.id}>
                        #{m.joinNumber} {m.name} ({m.email})
                      </option>
                    ))}
                </select>
              </label>
            </div>
          )}

          {/* Side-by-side comparison */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {[selectedPrimary, selectedDuplicate].map((student) => {
              const isPrimary = student.id === selectedPrimary.id;
              const isRecommended = student.id === recommendedPrimaryId;
              return (
                <button
                  key={student.id}
                  type="button"
                  disabled={merging}
                  onClick={() => handleSelectPrimary(student.id)}
                  aria-pressed={isPrimary}
                  className={cn(
                    "relative flex flex-col rounded-2xl border-2 p-4 text-left transition-colors cursor-pointer disabled:cursor-default",
                    isPrimary
                      ? "border-primary bg-blue-50/50 dark:bg-blue-950/25"
                      : "border-slate-200 bg-slate-50/60 hover:border-amber-300 dark:border-white/[0.10] dark:bg-[#14141B] dark:hover:border-amber-500/40"
                  )}
                >
                  <div className="flex items-center justify-between gap-2 mb-3">
                    <span className="font-mono text-[11px] font-semibold text-slate-600 dark:text-slate-300 tabular-nums">
                      #{student.joinNumber}
                      {isRecommended ? " · Recommended" : ""}
                    </span>
                    <span
                      className={cn(
                        "inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide",
                        isPrimary
                          ? "bg-primary text-white"
                          : "bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                      )}
                    >
                      {isPrimary ? (
                        <>
                          <CheckCircle2 className="h-3 w-3" />
                          Keep Primary
                        </>
                      ) : (
                        "Will Be Merged"
                      )}
                    </span>
                  </div>

                  <div className="flex items-center gap-3 min-w-0">
                    <MergeCardAvatar src={student.photoUrl} name={student.name} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-bold text-slate-900 dark:text-white">
                        {student.name}
                      </p>
                      <p className="mt-0.5 flex items-center gap-1 text-xs font-medium text-blue-700 dark:text-sky-300 truncate">
                        <GraduationCap className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">
                          {student.className || "Unassigned"}
                        </span>
                      </p>
                    </div>
                  </div>

                  <div className="mt-3 space-y-1.5 border-t border-slate-200/80 pt-3 text-xs text-slate-600 dark:border-white/[0.08] dark:text-slate-300">
                    <p className="flex items-center gap-1.5 min-w-0">
                      <Hash className="h-3 w-3 shrink-0 text-slate-400" />
                      <span className="font-mono truncate">
                        {student.studentCode || student.id}
                      </span>
                    </p>
                    <p className="flex items-center gap-1.5 min-w-0">
                      <Mail className="h-3 w-3 shrink-0 text-slate-400" />
                      <span className="truncate">{student.email}</span>
                    </p>
                    <p className="flex items-center gap-1.5 tabular-nums">
                      <Calendar className="h-3 w-3 shrink-0 text-slate-400" />
                      <span>Joined {formatJoinDate(student.createdAt)}</span>
                    </p>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50/70 px-3.5 py-3 text-xs leading-relaxed text-rose-800 dark:border-rose-500/30 dark:bg-rose-950/30 dark:text-rose-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <p>
              All exam attempts, proctoring violations, and class transfer requests
              from <strong>{selectedDuplicate.email}</strong> will be moved into{" "}
              <strong>{selectedPrimary.email}</strong>. Missing profile photo, face
              data, or roll code will be backfilled without overwriting existing
              primary details. If both accounts took the same exam, the submitted
              or higher-scoring attempt is kept. The duplicate account will then be{" "}
              <strong>permanently deleted</strong>.
            </p>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700 dark:border-rose-500/30 dark:bg-rose-950/40 dark:text-rose-200"
            >
              {error}
            </div>
          )}
        </div>

        <div className="flex shrink-0 flex-col-reverse gap-2 border-t border-slate-200 px-5 py-4 dark:border-white/[0.08] sm:flex-row sm:justify-end sm:px-6">
          <Button
            type="button"
            variant="outline"
            disabled={merging}
            onClick={onCancel}
            className="min-h-[42px] w-full sm:w-auto"
          >
            Cancel
          </Button>
          <Button
            type="button"
            disabled={merging || selectedPrimary.id === selectedDuplicate.id}
            onClick={() => onConfirm(selectedPrimary.id, selectedDuplicate.id)}
            className="min-h-[42px] w-full sm:w-auto gap-1.5 bg-primary text-white hover:bg-primary-hover"
          >
            {merging ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Merge className="h-4 w-4" />
            )}
            {merging ? "Merging Accounts..." : "Confirm Merge & Delete Duplicate"}
          </Button>
        </div>
      </div>
    </div>
  );
}
