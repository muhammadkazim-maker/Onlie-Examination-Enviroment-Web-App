"use client";

import * as React from "react";
import { BookOpenText, ChevronDown, ChevronRight, Link2, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { buildContextGroupId, cleanScenarioTitle } from "@/lib/utils/shared-context";

export interface SharedContextEditorProps {
  contextTitle?: string;
  sharedContext?: string;
  contextGroupId?: string;
  /** How many questions in the exam currently share this contextGroupId. */
  groupSize: number;
  /** How many questions follow this question in the exam (for "Apply to next N"). */
  remainingCount: number;
  onChange: (
    next: {
      sharedContext?: string;
      contextTitle?: string;
      contextGroupId?: string;
    },
    syncGroup: boolean
  ) => void;
  onApplyToNext: (
    count: number,
    payload: {
      sharedContext: string;
      contextTitle: string;
      contextGroupId: string;
    }
  ) => void;
  onClear: (syncGroup: boolean) => void;
}

export function SharedContextEditor({
  contextTitle,
  sharedContext,
  contextGroupId,
  groupSize,
  remainingCount,
  onChange,
  onApplyToNext,
  onClear,
}: SharedContextEditorProps) {
  const hasContext = Boolean(sharedContext && sharedContext.trim().length > 0);
  const [userExpanded, setUserExpanded] = React.useState<boolean | null>(null);
  const expanded = userExpanded ?? hasContext;
  const setExpanded = React.useCallback(
    (updater: (prev: boolean) => boolean) => {
      setUserExpanded((prev) => updater(prev ?? hasContext));
    },
    [hasContext]
  );
  const [syncGroup, setSyncGroup] = React.useState(true);
  const [applyCount, setApplyCount] = React.useState(() =>
    Math.min(Math.max(1, remainingCount), 3)
  );
  const [appliedFlash, setAppliedFlash] = React.useState(false);

  const effectiveTitle = contextTitle ?? (hasContext ? "Shared Scenario" : "");
  const effectiveValue = sharedContext ?? "";
  const isGrouped = groupSize > 1;

  const handleTextChange = (nextText: string) => {
    const trimmed = nextText.trim();
    const nextGroupId =
      contextGroupId || (trimmed ? buildContextGroupId(trimmed) : undefined);
    onChange(
      {
        sharedContext: nextText,
        contextTitle: effectiveTitle || (trimmed ? "Shared Scenario" : ""),
        contextGroupId: nextGroupId,
      },
      isGrouped && syncGroup
    );
  };

  const handleTitleChange = (nextTitle: string) => {
    const nextGroupId =
      contextGroupId ||
      (effectiveValue.trim() ? buildContextGroupId(effectiveValue) : undefined);
    onChange(
      {
        sharedContext: effectiveValue,
        contextTitle: nextTitle,
        contextGroupId: nextGroupId,
      },
      isGrouped && syncGroup
    );
  };

  const handleApplyNext = () => {
    const cleanedText = effectiveValue.trim();
    if (!cleanedText || remainingCount <= 0) return;
    const clamped = Math.max(1, Math.min(remainingCount, Math.trunc(applyCount) || 1));
    const cleanedTitle = cleanScenarioTitle(effectiveTitle);
    const gid = contextGroupId || buildContextGroupId(cleanedText);
    onApplyToNext(clamped, {
      sharedContext: effectiveValue,
      contextTitle: cleanedTitle,
      contextGroupId: gid,
    });
    setAppliedFlash(true);
    window.setTimeout(() => setAppliedFlash(false), 1800);
  };

  return (
    <div
      className={`rounded-xl border transition-colors ${
        hasContext
          ? "border-primary/30 bg-primary/[0.04] dark:border-primary/40 dark:bg-primary/10"
          : "border-slate-200/80 bg-slate-50/60 dark:border-slate-800 dark:bg-slate-900/40"
      }`}
    >
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-semibold text-slate-700 hover:text-slate-900 dark:text-slate-200 dark:hover:text-white cursor-pointer"
      >
        <span className="flex min-w-0 items-center gap-2">
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-primary" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          )}
          <BookOpenText className="h-3.5 w-3.5 shrink-0 text-primary" />
          <span className="truncate">
            Shared Scenario / Main Question Context (Optional)
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          {hasContext && (
            <Badge variant="default" className="text-[11px] font-medium">
              {isGrouped
                ? `Grouped • ${cleanScenarioTitle(effectiveTitle)}`
                : cleanScenarioTitle(effectiveTitle)}
            </Badge>
          )}
          {isGrouped && (
            <Badge variant="secondary" className="text-[11px] tabular-nums">
              <Link2 className="mr-1 h-3 w-3" />
              {groupSize} linked
            </Badge>
          )}
        </span>
      </button>

      {expanded && (
        <div className="space-y-3 border-t border-slate-200/70 px-3 pb-3 pt-2.5 dark:border-slate-800/80">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <div className="space-y-1 sm:col-span-1">
              <Label className="text-[11px] text-slate-600 dark:text-slate-400">
                Context Label
              </Label>
              <Input
                value={effectiveTitle}
                onChange={(e) => handleTitleChange(e.target.value)}
                placeholder="Shared Scenario"
                className="h-8 bg-white text-xs dark:bg-slate-950"
              />
            </div>
            <div className="flex flex-wrap items-end justify-between gap-2 sm:col-span-2">
              {isGrouped ? (
                <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={syncGroup}
                    onChange={(e) => setSyncGroup(e.target.checked)}
                    className="h-3.5 w-3.5 accent-primary"
                  />
                  <span>
                    Sync edits to all <strong>{groupSize}</strong> linked questions
                  </span>
                </label>
              ) : (
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  Shown above this question (and any linked sub-questions) in the student exam.
                </span>
              )}
              {hasContext && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => onClear(isGrouped && syncGroup)}
                  className="h-7 px-2 text-[11px] text-rose-600 hover:bg-rose-50 hover:text-rose-700 dark:text-rose-400 dark:hover:bg-rose-950/40"
                >
                  <Trash2 className="mr-1 h-3 w-3" />
                  {isGrouped && syncGroup ? "Clear Group" : "Remove"}
                </Button>
              )}
            </div>
          </div>

          <Textarea
            rows={3}
            value={effectiveValue}
            onChange={(e) => handleTextChange(e.target.value)}
            placeholder="Paste shared scenario, reading passage, poem/stanza, case study, data table, equation/reaction, code snippet, or directions. Preserves line breaks, spacing, Urdu/English text, and symbols (±, Ω, °, μ, ×, ÷, ≤, ≥)."
            className="bg-white text-xs leading-relaxed dark:bg-slate-950"
          />

          {hasContext && remainingCount > 0 && (
            <div className="flex flex-wrap items-center gap-2 pt-0.5 text-xs">
              <span className="text-slate-600 dark:text-slate-400">
                Apply scenario to next
              </span>
              <input
                type="number"
                min={1}
                max={remainingCount}
                value={Math.min(applyCount, remainingCount)}
                onChange={(e) =>
                  setApplyCount(
                    Math.max(
                      1,
                      Math.min(remainingCount, Number.parseInt(e.target.value, 10) || 1)
                    )
                  )
                }
                className="h-7 w-14 rounded-lg border border-slate-200 bg-white px-2 text-center text-xs font-semibold tabular-nums dark:border-slate-700 dark:bg-slate-950"
              />
              <span className="text-slate-600 dark:text-slate-400">
                question{Math.min(applyCount, remainingCount) === 1 ? "" : "s"}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleApplyNext}
                className="h-7 px-2.5 text-[11px]"
              >
                {appliedFlash ? "Applied!" : "Apply & Link Group"}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
