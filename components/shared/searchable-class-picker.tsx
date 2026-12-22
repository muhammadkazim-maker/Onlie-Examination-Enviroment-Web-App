"use client";

import * as React from "react";
import { Check, ChevronDown, GraduationCap, Loader2, Search, X } from "lucide-react";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { filterSchoolClasses } from "@/lib/validation";

export interface ClassPickerOption {
  id: string;
  name: string;
  section?: string;
  academicYear?: string;
}

interface SearchableClassPickerProps {
  id?: string;
  label?: string;
  classes: ClassPickerOption[];
  loading?: boolean;
  value: string;
  onChange: (classId: string) => void;
  required?: boolean;
}

function formatClassLabel(cls: ClassPickerOption): string {
  const sec = cls.section?.trim() ? ` — ${cls.section.trim()}` : "";
  const yr = cls.academicYear?.trim() ? ` (${cls.academicYear.trim()})` : "";
  return `${cls.name}${sec}${yr}`;
}

export function SearchableClassPicker({
  id = "reg-student-class",
  label = "Student Class",
  classes,
  loading = false,
  value,
  onChange,
  required = true,
}: SearchableClassPickerProps) {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const searchInputRef = React.useRef<HTMLInputElement | null>(null);

  const selected = React.useMemo(
    () => classes.find((c) => c.id === value) ?? null,
    [classes, value]
  );

  const filtered = React.useMemo(
    () => filterSchoolClasses(classes, query),
    [classes, query]
  );

  React.useEffect(() => {
    if (!open) return;
    const raf = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
    const onPointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      window.cancelAnimationFrame(raf);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="relative space-y-1.5">
      <Label htmlFor={id} className="text-xs font-semibold text-slate-700 dark:text-slate-200">
        {label}
        {required && <span className="ml-0.5 text-rose-500">*</span>}
      </Label>

      {loading ? (
        <div className="flex h-11 items-center gap-2 rounded-xl border border-slate-200 px-3 text-xs text-slate-500 dark:border-white/[0.12] dark:text-zinc-400">
          <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
          <span>Loading available classes...</span>
        </div>
      ) : classes.length === 0 ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-200">
          No classes have been created yet. Ask an administrator to create a class in the Admin Portal before registering.
        </div>
      ) : (
        <>
          <button
            id={id}
            type="button"
            aria-haspopup="listbox"
            aria-expanded={open}
            onClick={() => setOpen((prev) => !prev)}
            className={cn(
              "flex min-h-[44px] w-full items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 text-left text-sm shadow-xs outline-none transition-[transform,border-color,box-shadow] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.985] focus-visible:border-indigo-500 focus-visible:ring-2 focus-visible:ring-indigo-500/20 dark:border-white/[0.12] dark:bg-[#121624] cursor-pointer touch-manipulation",
              selected
                ? "text-slate-900 dark:text-zinc-100"
                : "text-slate-500 dark:text-zinc-400"
            )}
          >
            <span className="flex min-w-0 items-center gap-2">
              <GraduationCap className="h-4 w-4 shrink-0 text-slate-400" />
              <span className="truncate">
                {selected ? formatClassLabel(selected) : "Select your assigned class..."}
              </span>
            </span>
            <ChevronDown
              className={cn(
                "h-4 w-4 shrink-0 text-slate-400 transition-transform duration-150",
                open && "rotate-180"
              )}
            />
          </button>

          {open && (
            <div
              role="listbox"
              aria-label="Available classes"
              className="popover-enter mt-1.5 w-full rounded-xl border border-slate-200 bg-white p-2 shadow-xl dark:border-white/[0.14] dark:bg-[#0D101B] dark:shadow-[0_18px_40px_-14px_rgba(0,0,0,0.95)]"
            >
              <div className="relative mb-2">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search class, section, or year..."
                  className="h-10 w-full rounded-lg border border-slate-200 bg-slate-50 pl-8 pr-8 text-xs text-slate-900 outline-none focus:border-indigo-500 focus:bg-white dark:border-white/[0.12] dark:bg-[#141827] dark:text-zinc-100 dark:focus:bg-[#171C2D]"
                />
                {query && (
                  <button
                    type="button"
                    aria-label="Clear class search"
                    onClick={() => setQuery("")}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 flex h-7 w-7 items-center justify-center rounded-md text-slate-400 transition-[transform,colors] duration-150 hover:bg-slate-200/70 hover:text-slate-700 active:scale-90 dark:hover:bg-white/10 dark:hover:text-white cursor-pointer touch-manipulation"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              <div className="max-h-56 overflow-y-auto overscroll-y-contain space-y-1">
                {filtered.length === 0 ? (
                  <p className="px-3 py-4 text-center text-xs text-slate-500 dark:text-zinc-400">
                    No classes match &ldquo;{query.trim()}&rdquo;.
                  </p>
                ) : (
                  filtered.map((cls) => {
                    const isSelected = cls.id === value;
                    return (
                      <button
                        key={cls.id}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        onClick={() => {
                          onChange(cls.id);
                          setOpen(false);
                          setQuery("");
                        }}
                        className={cn(
                          "flex min-h-[42px] w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs transition-[transform,colors] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.97] cursor-pointer touch-manipulation",
                          isSelected
                            ? "bg-indigo-50 font-semibold text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-200"
                            : "text-slate-700 hover:bg-slate-100 dark:text-zinc-200 dark:hover:bg-white/[0.06]"
                        )}
                      >
                        <span className="min-w-0 truncate">{formatClassLabel(cls)}</span>
                        {isSelected && (
                          <Check className="h-3.5 w-3.5 shrink-0 text-indigo-600 dark:text-indigo-300" />
                        )}
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
