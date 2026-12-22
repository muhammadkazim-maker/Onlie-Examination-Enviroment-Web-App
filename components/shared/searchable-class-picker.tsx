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
      <Label htmlFor={id} className="text-xs font-semibold text-foreground">
        {label}
        {required && <span className="ml-0.5 text-danger">*</span>}
      </Label>

      {loading ? (
        <div className="flex h-11 items-center gap-2 rounded-[10px] border border-border px-3 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0"/>
          <span>Loading available classes...</span>
        </div>
      ) : classes.length === 0 ? (
        <div className="rounded-[10px] border border-warning-border bg-warning-soft p-3 text-xs leading-relaxed text-warning-text">
          No classes have been created yet. Ask an administrator to create a class in the Admin Portal before registering.
        </div>
      ) : (
        <>
          <button
            id={id}
            type="button" aria-haspopup="listbox" aria-expanded={open}
            onClick={() => setOpen((prev) => !prev)}
            className={cn(
            "flex min-h-[44px] w-full items-center justify-between gap-2 rounded-[10px] border border-border bg-card px-3 text-left text-sm shadow-xs outline-none transition-[transform,border-color,box-shadow] duration-160 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.985] focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-ring/25 cursor-pointer touch-manipulation",
              selected ? "text-foreground" : "text-muted-foreground")}
          >
            <span className="flex min-w-0 items-center gap-2">
              <GraduationCap className="h-4 w-4 shrink-0 text-muted-foreground"/>
              <span className="truncate">
                {selected ? formatClassLabel(selected) : "Select your assigned class..."}
              </span>
            </span>
            <ChevronDown
              className={cn(
              "h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-160",
                open && "rotate-180")}
            />
          </button>

          {open && (
            <div
              role="listbox" aria-label="Available classes" className="popover-enter mt-1.5 w-full rounded-[14px] border border-border bg-popover p-2 shadow-[var(--shadow-floating)]">
              <div className="relative mb-2">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"/>
                <input
                  ref={searchInputRef}
                  type="text" value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search class, section, or year..." className="h-10 w-full rounded-[8px] border border-border bg-muted pl-8 pr-8 text-xs text-foreground outline-none focus:border-primary focus:bg-card"/>
                {query && (
                  <button
                    type="button" aria-label="Clear class search" onClick={() => setQuery("")}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-[transform,colors] duration-160 hover:bg-card hover:text-foreground active:scale-90 cursor-pointer touch-manipulation">
                    <X className="h-3.5 w-3.5"/>
                  </button>
                )}
              </div>

              <div className="max-h-56 overflow-y-auto overscroll-y-contain space-y-1">
                {filtered.length === 0 ? (
                  <p className="px-3 py-4 text-center text-xs text-muted-foreground">
                    No classes match &ldquo;{query.trim()}&rdquo;.
                  </p>
                ) : (
                  filtered.map((cls) => {
                    const isSelected = cls.id === value;
                    return (
                      <button
                        key={cls.id}
                        type="button" role="option" aria-selected={isSelected}
                        onClick={() => {
                          onChange(cls.id);
                          setOpen(false);
                          setQuery("");
                        }}
                        className={cn(
                        "flex min-h-[42px] w-full items-center justify-between gap-2 rounded-[8px] px-3 py-2 text-left text-xs transition-[transform,colors] duration-160 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.97] cursor-pointer touch-manipulation",
                          isSelected
                            ? "bg-primary/10 font-semibold text-primary" : "text-foreground hover:bg-muted")}
                      >
                        <span className="min-w-0 truncate">{formatClassLabel(cls)}</span>
                        {isSelected && (
                          <Check className="h-3.5 w-3.5 shrink-0 text-primary" />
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
