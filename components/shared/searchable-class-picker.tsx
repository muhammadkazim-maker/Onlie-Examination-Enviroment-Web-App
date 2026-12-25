"use client";

import * as React from "react";
import { Check, ChevronDown, GraduationCap, Loader2, Search, X } from "lucide-react";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { getSchoolClassGroupLabel, sortSchoolClasses } from "@/lib/utils/class-order";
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
  disabled?: boolean;
  error?: boolean;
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
  disabled = false,
  error = false,
}: SearchableClassPickerProps) {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [activeIndex, setActiveIndex] = React.useState(-1);
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const searchInputRef = React.useRef<HTMLInputElement | null>(null);
  const optionRefs = React.useRef<Array<HTMLButtonElement | null>>([]);
  const generatedId = React.useId();
  const listboxId = `${id || generatedId}-listbox`;

  const sortedClasses = React.useMemo(
    () => sortSchoolClasses(classes),
    [classes]
  );

  const selected = React.useMemo(
    () => sortedClasses.find((c) => c.id === value) ?? null,
    [sortedClasses, value]
  );

  const filtered = React.useMemo(
    () => filterSchoolClasses(sortedClasses, query),
    [sortedClasses, query]
  );

  const renderedEntries = React.useMemo(() => {
    const entries: Array<
      | { kind: "header"; key: string; label: string }
      | { kind: "option"; cls: ClassPickerOption; index: number }
    > = [];
    let lastGroup: string | undefined;
    filtered.forEach((cls, index) => {
      const group = getSchoolClassGroupLabel(cls.name);
      if (group && group !== lastGroup) {
        entries.push({ kind: "header", key: `grp-${group}-${index}`, label: group });
        lastGroup = group;
      }
      entries.push({ kind: "option", cls, index });
    });
    return entries;
  }, [filtered]);

  const closeMenu = React.useCallback(() => {
    setOpen(false);
    setActiveIndex(-1);
  }, []);

  React.useEffect(() => {
    if (!open) return;
    const raf = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
    const onPointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        closeMenu();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeMenu();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      window.cancelAnimationFrame(raf);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, closeMenu]);

  React.useEffect(() => {
    if (!open || activeIndex < 0) return;
    optionRefs.current[activeIndex]?.scrollIntoView({ block: "nearest" });
  }, [open, activeIndex]);

  const toggleMenu = () => {
    if (disabled) return;
    setOpen((prev) => {
      if (!prev) {
        const idx = filtered.findIndex((c) => c.id === value);
        setActiveIndex(idx >= 0 ? idx : filtered.length > 0 ? 0 : -1);
        return true;
      }
      setActiveIndex(-1);
      return false;
    });
  };

  const handleSelect = (cls: ClassPickerOption) => {
    onChange(cls.id);
    setQuery("");
    closeMenu();
  };

  const handleKeyNav = (
    e: React.KeyboardEvent<HTMLButtonElement | HTMLInputElement>
  ) => {
    if (disabled) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open) {
        toggleMenu();
      } else if (filtered.length > 0) {
        setActiveIndex((prev) => (prev + 1) % filtered.length);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) {
        toggleMenu();
      } else if (filtered.length > 0) {
        setActiveIndex((prev) => (prev - 1 + filtered.length) % filtered.length);
      }
    } else if (e.key === "Enter" && open && activeIndex >= 0 && filtered[activeIndex]) {
      e.preventDefault();
      handleSelect(filtered[activeIndex]);
    } else if (e.key === "Tab" && open) {
      closeMenu();
    }
  };

  return (
    <div
      ref={containerRef}
      className={cn("relative space-y-1.5 min-w-0", open && "z-50")}
    >
      <Label htmlFor={id} className="text-xs font-semibold text-foreground">
        {label}
        {required && <span className="ml-0.5 text-danger">*</span>}
      </Label>

      {loading ? (
        <div className="flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 text-xs text-slate-500 dark:border-white/[0.12] dark:bg-[#0a0a0a] dark:text-slate-400">
          <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0 text-blue-600 dark:text-sky-400" />
          <span>Loading available classes...</span>
        </div>
      ) : sortedClasses.length === 0 ? (
        <div className="rounded-xl border border-warning-border bg-warning-soft p-3 text-xs leading-relaxed text-warning-text">
          No classes have been created yet. Ask an administrator to create a class in the Admin Portal before registering.
        </div>
      ) : (
        <div className="relative">
          <button
            id={id}
            type="button"
            role="combobox"
            aria-haspopup="listbox"
            aria-expanded={open}
            aria-controls={listboxId}
            aria-required={required || undefined}
            aria-invalid={error || undefined}
            disabled={disabled}
            onClick={toggleMenu}
            onKeyDown={handleKeyNav}
            className={cn(
              "group flex min-h-[44px] w-full items-center justify-between gap-2.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-left text-sm font-medium shadow-xs transition-[border-color,box-shadow,background-color] duration-200 hover:border-blue-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/30 focus-visible:border-blue-500 disabled:cursor-not-allowed disabled:opacity-55 dark:border-white/[0.12] dark:bg-[#0a0a0a] dark:hover:border-blue-500/50 cursor-pointer touch-manipulation",
              selected
                ? "text-slate-800 dark:text-slate-100"
                : "text-slate-400 dark:text-slate-500",
              open && !error && "border-blue-500 ring-2 ring-blue-500/30 dark:border-blue-500/70",
              error && "border-rose-500 ring-2 ring-rose-500/20 hover:border-rose-500 focus-visible:border-rose-500 focus-visible:ring-rose-500/25 dark:border-rose-500/70"
            )}
          >
            <span className="flex min-w-0 flex-1 items-center gap-2">
              <GraduationCap className="h-4 w-4 shrink-0 text-slate-400 transition-colors duration-200 group-hover:text-blue-600 dark:text-slate-400 dark:group-hover:text-sky-400" />
              <span className="truncate">
                {selected ? formatClassLabel(selected) : "Select your assigned class..."}
              </span>
            </span>
            <ChevronDown
              className={cn(
                "h-4 w-4 shrink-0 text-slate-400 transition-transform duration-200 ease-out dark:text-slate-400",
                open && "rotate-180 text-blue-600 dark:text-sky-400"
              )}
            />
          </button>

          {/* GPU-accelerated pure CSS popover matching AnimatedSelect */}
          <div
            id={listboxId}
            role="listbox"
            aria-label="Available classes"
            aria-hidden={!open}
            className={cn(
              "mt-1.5 w-full overflow-hidden rounded-xl border border-slate-200/90 bg-white/95 shadow-xl shadow-slate-900/10 backdrop-blur-md transition-[opacity,transform] duration-200 ease-out origin-top dark:border-white/[0.14] dark:bg-[#0a0a0a]/95 dark:shadow-black/60 sm:absolute sm:top-[calc(100%+6px)] sm:left-0 sm:mt-0 sm:z-50",
              open
                ? "relative z-50 pointer-events-auto opacity-100 scale-100 translate-y-0"
                : "hidden sm:block pointer-events-none opacity-0 scale-95 -translate-y-1 invisible"
            )}
          >
            <div className="border-b border-slate-100 p-2 dark:border-white/[0.08]">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setActiveIndex(0);
                  }}
                  onKeyDown={handleKeyNav}
                  placeholder="Search class, section, or year..."
                  className="h-10 w-full rounded-lg border border-slate-200 bg-slate-50 pl-8 pr-8 text-xs text-slate-800 outline-none transition-colors focus:border-blue-500 focus:bg-white dark:border-white/[0.1] dark:bg-black dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-500/70"
                />
                {query && (
                  <button
                    type="button"
                    aria-label="Clear class search"
                    onClick={() => {
                      setQuery("");
                      setActiveIndex(0);
                      searchInputRef.current?.focus();
                    }}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 flex h-7 w-7 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-white/[0.08] dark:hover:text-slate-200 cursor-pointer touch-manipulation"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            <div className="max-h-72 overflow-y-auto overscroll-contain p-1.5 [scrollbar-width:thin] [scrollbar-color:rgba(100,116,139,0.35)_transparent]">
              {filtered.length === 0 ? (
                <p className="px-3 py-4 text-center text-xs text-slate-500 dark:text-slate-400">
                  No classes match &ldquo;{query.trim()}&rdquo;.
                </p>
              ) : (
                renderedEntries.map((entry) => {
                  if (entry.kind === "header") {
                    return (
                      <div
                        key={entry.key}
                        role="presentation"
                        className="mt-1.5 first:mt-0 border-t border-slate-100 first:border-t-0 px-2.5 pt-2 pb-1 text-[11px] font-semibold tracking-wide text-slate-400 dark:border-white/[0.08] dark:text-slate-500"
                      >
                        {entry.label}
                      </div>
                    );
                  }

                  const { cls, index } = entry;
                  const isSelected = cls.id === value;
                  const isActive = index === activeIndex;

                  return (
                    <button
                      key={cls.id}
                      ref={(el) => {
                        optionRefs.current[index] = el;
                      }}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      tabIndex={-1}
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={() => handleSelect(cls)}
                      className={cn(
                        "flex w-full min-h-[44px] sm:min-h-[38px] items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs sm:text-[13px] transition-colors duration-150 cursor-pointer touch-manipulation",
                        isSelected
                          ? "bg-blue-50 font-semibold text-blue-700 dark:bg-blue-500/20 dark:text-sky-300"
                          : isActive
                            ? "bg-slate-100 text-slate-900 dark:bg-white/[0.08] dark:text-white"
                            : "text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/[0.07]"
                      )}
                    >
                      <span className="flex min-w-0 flex-1 items-center gap-2">
                        <span
                          className={cn(
                            "flex h-4 w-4 shrink-0 items-center justify-center",
                            isSelected ? "text-blue-600 dark:text-sky-400" : "opacity-0"
                          )}
                        >
                          <Check className="h-3.5 w-3.5" />
                        </span>
                        <span className="min-w-0 truncate">{formatClassLabel(cls)}</span>
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
