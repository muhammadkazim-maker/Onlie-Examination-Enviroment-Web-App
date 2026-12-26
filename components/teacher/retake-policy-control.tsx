"use client";

import * as React from "react";
import { RotateCcw, ShieldAlert } from "lucide-react";
import { Input } from "@/components/ui/input";
import {
  clampRetakeCount,
  formatRetakePolicySummary,
  MAX_RETAKES_LIMIT,
  resolveExamRetakePolicy,
} from "@/lib/utils/retake-policy";

export interface RetakePolicyValue {
  allowRetakes: boolean;
  /** Derived legacy compatibility field: 1 = no retakes, 2..21 = limited retakes, null = legacy unlimited */
  maxAttempts: number | null;
  /** Maximum retakes allowed after a normal exam completion/submission (0..20) */
  completionRetakesAllowed: number;
  /** Maximum retakes allowed specifically after a proctoring termination (0..20) */
  terminationRetakesAllowed: number;
  /** When true, a termination retake resumes from the exact terminated question with saved answers & remaining time */
  resumeFromTerminatedQuestion: boolean;
}

export function buildRetakePolicyValue(input: {
  completionRetakesAllowed?: number | null;
  terminationRetakesAllowed?: number | null;
  resumeFromTerminatedQuestion?: boolean | null;
  allowRetake?: boolean | null;
  allowRetakes?: boolean | null;
  maxAttempts?: number | null;
}): RetakePolicyValue {
  const resolved = resolveExamRetakePolicy(input);
  return {
    allowRetakes: resolved.allowRetakes,
    maxAttempts: resolved.maxAttempts,
    completionRetakesAllowed: resolved.completionRetakesAllowed,
    terminationRetakesAllowed: resolved.terminationRetakesAllowed,
    resumeFromTerminatedQuestion: resolved.resumeFromTerminatedQuestion,
  };
}

export function RetakePolicyControl({
  value,
  onChange,
}: {
  value: RetakePolicyValue;
  onChange: (next: RetakePolicyValue) => void;
}) {
  const resolved = resolveExamRetakePolicy(value);
  const summary = formatRetakePolicySummary(resolved);

  const emitUpdate = (
    nextCompletion: number,
    nextTermination: number,
    nextResume: boolean
  ) => {
    const completion = clampRetakeCount(nextCompletion, 0);
    const termination = clampRetakeCount(nextTermination, 0);
    const cap = Math.max(completion, termination);
    onChange({
      allowRetakes: cap > 0,
      maxAttempts: 1 + cap,
      completionRetakesAllowed: completion,
      terminationRetakesAllowed: termination,
      resumeFromTerminatedQuestion: Boolean(nextResume),
    });
  };

  const handleNumericChange = (
    field: "completion" | "termination",
    raw: string
  ) => {
    const trimmed = raw.trim();
    const parsed = trimmed === "" ? 0 : Math.floor(Number(trimmed));
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.min(MAX_RETAKES_LIMIT, Math.max(0, parsed));
    if (field === "completion") {
      emitUpdate(
        clamped,
        resolved.terminationRetakesAllowed,
        resolved.resumeFromTerminatedQuestion
      );
    } else {
      emitUpdate(
        resolved.completionRetakesAllowed,
        clamped,
        resolved.resumeFromTerminatedQuestion
      );
    }
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-4 dark:border-slate-800 dark:bg-slate-900/50">
      <div className="flex items-start gap-2.5 min-w-0">
        <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-primary">
          <RotateCcw className="h-4 w-4" />
        </div>
        <div className="min-w-0">
          <p className="text-sm font-semibold text-slate-900 dark:text-white">
            Retake &amp; Terminated-Exam Resume Policy
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Configure separate retake limits after normal completion and after proctoring termination. Termination retakes count toward the shared retake cap.
          </p>
        </div>
      </div>

      {/* Side-by-side dual retake inputs */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="space-y-1.5 rounded-lg border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-950">
          <label
            htmlFor="retakes-after-completion"
            className="block text-xs font-semibold text-slate-800 dark:text-slate-100"
          >
            Retakes After Completion
          </label>
          <Input
            id="retakes-after-completion"
            type="number"
            inputMode="numeric"
            min={0}
            max={MAX_RETAKES_LIMIT}
            step={1}
            value={String(resolved.completionRetakesAllowed)}
            onChange={(e) => handleNumericChange("completion", e.target.value)}
            className="h-11 bg-white dark:bg-slate-900 tabular-nums"
            placeholder="0"
          />
          <p className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
            Max retakes allowed after a student normally submits the exam (0 to {MAX_RETAKES_LIMIT}).
          </p>
        </div>

        <div className="space-y-1.5 rounded-lg border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-950">
          <label
            htmlFor="retakes-after-termination"
            className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100"
          >
            <ShieldAlert className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
            <span>Retakes After Termination</span>
          </label>
          <Input
            id="retakes-after-termination"
            type="number"
            inputMode="numeric"
            min={0}
            max={MAX_RETAKES_LIMIT}
            step={1}
            value={String(resolved.terminationRetakesAllowed)}
            onChange={(e) => handleNumericChange("termination", e.target.value)}
            className="h-11 bg-white dark:bg-slate-900 tabular-nums"
            placeholder="0"
          />
          <p className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
            Max retakes allowed after proctoring violation termination (0 to {MAX_RETAKES_LIMIT}).
          </p>
        </div>
      </div>

      {/* Directly below: Resume from terminated question checkbox */}
      <label
        htmlFor="resume-from-terminated-question"
        className="flex min-h-[48px] cursor-pointer items-start gap-3 rounded-lg border border-slate-200 bg-white p-3.5 transition-colors hover:border-primary/40 dark:border-slate-800 dark:bg-slate-950"
      >
        <input
          id="resume-from-terminated-question"
          type="checkbox"
          checked={resolved.resumeFromTerminatedQuestion}
          onChange={(e) =>
            emitUpdate(
              resolved.completionRetakesAllowed,
              resolved.terminationRetakesAllowed,
              e.target.checked
            )
          }
          className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300 text-primary focus:ring-ring"
        />
        <div className="min-w-0 space-y-0.5">
          <p className="text-xs font-semibold text-slate-900 dark:text-white">
            Resume from the terminated question on retake
          </p>
          <p className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
            When enabled, a retake after proctoring termination resumes at the exact question where the student was terminated with their previously saved answers, remaining exam time, and fresh 0 / 3 strikes. Normal completion retakes always start fresh from Question 1.
          </p>
        </div>
      </label>

      <div className="rounded-lg border border-primary/25 bg-primary/10 px-3.5 py-2.5 text-xs font-medium text-primary">
        <span className="font-semibold">{summary.shortBadge}:</span>{" "}
        {summary.summaryText}
      </div>
    </div>
  );
}
