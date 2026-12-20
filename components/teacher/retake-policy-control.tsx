"use client";

import * as React from "react";
import { RotateCcw } from "lucide-react";
import { normalizeExamRetakePolicy } from "@/lib/academic-analytics";
import { Input } from "@/components/ui/input";

export interface RetakePolicyValue {
  allowRetakes: boolean;
  /** 1 = no retakes, 2..21 = limited retakes, null = unlimited retakes */
  maxAttempts: number | null;
}

const QUICK_PICKS: { label: string; allowRetakes: boolean; maxAttempts: number | null }[] = [
  { label: "No Retakes (1 Attempt)", allowRetakes: false, maxAttempts: 1 },
  { label: "1 Retake (2 Attempts)", allowRetakes: true, maxAttempts: 2 },
  { label: "2 Retakes (3 Attempts)", allowRetakes: true, maxAttempts: 3 },
  { label: "3 Retakes (4 Attempts)", allowRetakes: true, maxAttempts: 4 },
  { label: "Unlimited", allowRetakes: true, maxAttempts: null },
];

export function RetakePolicyControl({
  value,
  onChange,
}: {
  value: RetakePolicyValue;
  onChange: (next: RetakePolicyValue) => void;
}) {
  const policy = normalizeExamRetakePolicy({
    allowRetakes: value.allowRetakes,
    maxAttempts: value.maxAttempts,
  });

  const allowedRetakesInput =
    value.maxAttempts === null ? "" : String(Math.max(0, value.maxAttempts - 1));

  const handleToggle = (enabled: boolean) => {
    if (!enabled) {
      onChange({ allowRetakes: false, maxAttempts: 1 });
    } else {
      onChange({
        allowRetakes: true,
        maxAttempts: value.maxAttempts === null ? null : Math.max(2, value.maxAttempts),
      });
    }
  };

  const handleRetakeNumberChange = (raw: string) => {
    const trimmed = raw.trim();
    if (trimmed === "") {
      onChange({ allowRetakes: false, maxAttempts: 1 });
      return;
    }
    const parsed = Math.floor(Number(trimmed));
    if (!Number.isFinite(parsed)) return;
    const clampedRetakes = Math.min(20, Math.max(0, parsed));
    onChange({
      allowRetakes: clampedRetakes > 0,
      maxAttempts: clampedRetakes + 1,
    });
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-4 dark:border-slate-800 dark:bg-slate-900/50">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-2.5 min-w-0">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-100 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
            <RotateCcw className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-slate-900 dark:text-white">
              Retake &amp; Re-Attempt Policy
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Control whether students can re-attempt this examination.
            </p>
          </div>
        </div>

        <label className="inline-flex min-h-[44px] shrink-0 cursor-pointer items-center gap-2.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100">
          <input
            type="checkbox"
            checked={policy.allowRetakes}
            onChange={(e) => handleToggle(e.target.checked)}
            className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
          />
          <span>Allow Exam Retakes?</span>
        </label>
      </div>

      <div className="space-y-3">
        <p className="text-xs font-medium text-slate-700 dark:text-slate-300">
          How many times can a student attempt / re-attempt this exam?
        </p>

        <div className="flex flex-wrap gap-2">
          {QUICK_PICKS.map((pick) => {
            const isActive =
              policy.allowRetakes === pick.allowRetakes &&
              policy.maxAttempts === pick.maxAttempts;
            return (
              <button
                key={pick.label}
                type="button"
                onClick={() =>
                  onChange({
                    allowRetakes: pick.allowRetakes,
                    maxAttempts: pick.maxAttempts,
                  })
                }
                className={`min-h-[44px] rounded-lg border px-3 py-2 text-xs font-semibold transition-colors cursor-pointer ${
                  isActive
                    ? "border-indigo-600 bg-indigo-600 text-white shadow-xs"
                    : "border-slate-200 bg-white text-slate-700 hover:border-indigo-300 hover:bg-indigo-50/50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:border-indigo-700"
                }`}
              >
                {pick.label}
              </button>
            );
          })}
        </div>

        {policy.maxAttempts !== null && (
          <div className="flex flex-col gap-1.5 sm:max-w-xs">
            <label
              htmlFor="allowed-retakes-input"
              className="text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              Allowed Retakes (0 to 20)
            </label>
            <Input
              id="allowed-retakes-input"
              type="number"
              inputMode="numeric"
              min={0}
              max={20}
              step={1}
              value={allowedRetakesInput}
              onChange={(e) => handleRetakeNumberChange(e.target.value)}
              className="h-11 bg-white dark:bg-slate-950 tabular-nums"
              placeholder="0"
            />
          </div>
        )}

        <div className="rounded-lg border border-indigo-200/80 bg-indigo-50/70 px-3.5 py-2.5 text-xs font-medium text-indigo-900 dark:border-indigo-900/60 dark:bg-indigo-950/40 dark:text-indigo-200">
          {policy.summaryText}
        </div>
      </div>
    </div>
  );
}
