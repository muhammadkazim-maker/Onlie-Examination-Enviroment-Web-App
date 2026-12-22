"use client";

import * as React from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { normalizeSubjectList } from "@/lib/validation";

const DEFAULT_SUGGESTED_SUBJECTS = [
 "Mathematics",
 "Physics",
 "Chemistry",
 "Biology",
 "Computer Science",
 "English",
 "Economics",
 "Accounting",
];

interface SubjectChipInputProps {
  id?: string;
  label?: string;
  subjects: string[];
  suggestions?: string[];
  onChange: (next: string[]) => void;
  required?: boolean;
}

export function SubjectChipInput({
  id = "teacher-subjects-input",
  label = "Subjects",
  subjects,
  suggestions = [],
  onChange,
  required = true,
}: SubjectChipInputProps) {
  const [draft, setDraft] = React.useState("");

  const addSubject = React.useCallback(
    (raw: string) => {
      const parts = raw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (parts.length === 0) return;
      const merged = normalizeSubjectList([...subjects, ...parts]);
      onChange(merged);
      setDraft("");
    },
    [subjects, onChange]
  );

  const removeSubject = (target: string) => {
    onChange(subjects.filter((s) => s.toLowerCase() !== target.toLowerCase()));
  };

  const mergedPool = React.useMemo(
    () => normalizeSubjectList([...suggestions, ...DEFAULT_SUGGESTED_SUBJECTS]),
    [suggestions]
  );

  const remainingSuggestions = mergedPool.filter(
    (s) => !subjects.some((cur) => cur.toLowerCase() === s.toLowerCase())
  );

  return (
    <div className="space-y-2">
      <Label
        htmlFor={id}
        className="text-xs font-semibold text-foreground">
        {label}
        {required && <span className="ml-0.5 text-danger">*</span>}
      </Label>

      <div className="flex flex-col gap-2 sm:flex-row">
        <Input
          id={id}
          type="text" placeholder="Type any subject & press Enter" value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === ",") {
              e.preventDefault();
              addSubject(draft);
            }
          }}
        />
        <Button
          type="button" variant="outline" onClick={() => addSubject(draft)}
          className="min-h-[44px] shrink-0 whitespace-nowrap">
          <Plus className="h-4 w-4"/>
          Add Subject
        </Button>
      </div>

      {subjects.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-0.5">
          {subjects.map((sub) => (
            <span
              key={sub}
              className="inline-flex items-center gap-1.5 rounded-[8px] border border-primary/25 bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary">
              <span>{sub}</span>
              <button
                type="button" onClick={() => removeSubject(sub)}
                aria-label={`Remove ${sub}`}
                className="flex h-6 w-6 items-center justify-center rounded transition-[transform,colors] duration-160 hover:bg-primary/20 active:scale-90 cursor-pointer touch-manipulation">
                <X className="h-3 w-3"/>
              </button>
            </span>
          ))}
        </div>
      )}

      {remainingSuggestions.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <span className="text-xs text-muted-foreground">
            School subjects:
          </span>
          {remainingSuggestions.slice(0, 6).map((sub) => (
            <button
              key={sub}
              type="button" onClick={() => addSubject(sub)}
              className="min-h-[32px] rounded-[8px] border border-border bg-muted px-2.5 py-1 text-xs font-medium text-foreground transition-[transform,colors] duration-160 ease-[cubic-bezier(0.22,1,0.36,1)] hover:border-primary/40 hover:bg-primary/10 hover:text-primary active:scale-[0.97] cursor-pointer touch-manipulation"
            >
              + {sub}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
