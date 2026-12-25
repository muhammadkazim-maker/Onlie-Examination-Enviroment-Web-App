"use client";

import * as React from "react";
import { Check, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

export interface AnimatedSelectOption {
  value: string;
  label: string;
  count?: number;
  group?: string;
  disabled?: boolean;
  description?: string;
}

export interface AnimatedSelectProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  options: AnimatedSelectOption[];
  placeholder?: string;
  icon?: React.ReactNode;
  ariaLabel?: string;
  disabled?: boolean;
  className?: string;
  triggerClassName?: string;
  menuClassName?: string;
  size?: "sm" | "md";
  align?: "left" | "right";
  fullWidth?: boolean;
  /** Optional override for the trigger's displayed label text. */
  selectedLabelOverride?: string;
  /** Show count badge inside the trigger button when selected option has a count. */
  showSelectedCount?: boolean;
  /** Highlights the trigger border and sets aria-invalid for required/validation errors. */
  error?: boolean;
  /** Sets aria-required on the combobox trigger. */
  required?: boolean;
}

/**
 * Reusable pure React + Tailwind CSS animated dropdown styled for the HES
 * Design System (Light Mode + Jet-Black #000000 Dark Mode).
 * Zero heavy dependencies; hydration-safe (window/document listeners only inside useEffect).
 */
export function AnimatedSelect({
  id,
  value,
  onChange,
  options,
  placeholder = "Select option...",
  icon,
  ariaLabel,
  disabled = false,
  className,
  triggerClassName,
  menuClassName,
  size = "md",
  align = "left",
  fullWidth = false,
  selectedLabelOverride,
  showSelectedCount = true,
  error = false,
  required = false,
}: AnimatedSelectProps) {
  const [open, setOpen] = React.useState(false);
  const [activeIndex, setActiveIndex] = React.useState<number>(-1);
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const listRef = React.useRef<HTMLDivElement | null>(null);
  const optionRefs = React.useRef<Array<HTMLButtonElement | null>>([]);
  const generatedId = React.useId();
  const listboxId = `${id || generatedId}-listbox`;

  const selectedOption = React.useMemo(
    () => options.find((opt) => opt.value === value),
    [options, value]
  );

  // Preserve option order while inserting subtle headers whenever `group` changes
  const renderedEntries = React.useMemo(() => {
    const entries: Array<
      | { kind: "header"; key: string; label: string }
      | { kind: "option"; option: AnimatedSelectOption; index: number }
    > = [];
    let lastGroup: string | undefined;
    options.forEach((option, index) => {
      if (option.group && option.group !== lastGroup) {
        entries.push({
          kind: "header",
          key: `grp-${option.group}-${index}`,
          label: option.group,
        });
        lastGroup = option.group;
      } else if (!option.group && lastGroup) {
        lastGroup = undefined;
      }
      entries.push({ kind: "option", option, index });
    });
    return entries;
  }, [options]);

  const closeMenu = React.useCallback(() => {
    setOpen(false);
    setActiveIndex(-1);
  }, []);

  const toggleMenu = () => {
    if (disabled) return;
    setOpen((prev) => {
      if (!prev) {
        const idx = options.findIndex((o) => o.value === value && !o.disabled);
        setActiveIndex(idx >= 0 ? idx : options.findIndex((o) => !o.disabled));
        return true;
      }
      setActiveIndex(-1);
      return false;
    });
  };

  const handleSelect = (opt: AnimatedSelectOption) => {
    if (opt.disabled) return;
    onChange(opt.value);
    closeMenu();
  };

  // Click-outside & Escape handling strictly inside useEffect (SSR safe)
  React.useEffect(() => {
    if (!open) return;

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (containerRef.current && target && !containerRef.current.contains(target)) {
        closeMenu();
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeMenu();
      }
    };

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, closeMenu]);

  // Keep highlighted option scrolled into view during keyboard nav
  React.useEffect(() => {
    if (!open || activeIndex < 0) return;
    const el = optionRefs.current[activeIndex];
    el?.scrollIntoView({ block: "nearest" });
  }, [open, activeIndex]);

  const moveFocus = (dir: 1 | -1) => {
    if (options.length === 0) return;
    let next = activeIndex;
    for (let step = 0; step < options.length; step += 1) {
      next = (next + dir + options.length) % options.length;
      if (!options[next]?.disabled) {
        setActiveIndex(next);
        return;
      }
    }
  };

  const handleTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open) {
        toggleMenu();
      } else {
        moveFocus(1);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) {
        toggleMenu();
      } else {
        moveFocus(-1);
      }
    } else if (e.key === "Enter" || e.key === " ") {
      if (open && activeIndex >= 0 && options[activeIndex]) {
        e.preventDefault();
        handleSelect(options[activeIndex]);
      } else if (!open) {
        e.preventDefault();
        toggleMenu();
      }
    } else if (e.key === "Home" && open) {
      e.preventDefault();
      const first = options.findIndex((o) => !o.disabled);
      if (first >= 0) setActiveIndex(first);
    } else if (e.key === "End" && open) {
      e.preventDefault();
      for (let i = options.length - 1; i >= 0; i -= 1) {
        if (!options[i]?.disabled) {
          setActiveIndex(i);
          break;
        }
      }
    } else if (e.key === "Tab" && open) {
      closeMenu();
    }
  };

  const displayLabel = selectedLabelOverride ?? selectedOption?.label ?? placeholder;
  const displayCount =
    showSelectedCount && typeof selectedOption?.count === "number"
      ? selectedOption.count
      : undefined;

  return (
    <div
      ref={containerRef}
      className={cn(
        "relative min-w-0",
        fullWidth ? "w-full" : "inline-flex w-full sm:w-auto",
        open && "z-50",
        className
      )}
    >
      <button
        id={id}
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={listboxId}
        aria-label={ariaLabel || placeholder}
        aria-invalid={error || undefined}
        aria-required={required || undefined}
        disabled={disabled}
        onClick={toggleMenu}
        onKeyDown={handleTriggerKeyDown}
        className={cn(
          "group flex w-full items-center justify-between gap-2.5 rounded-xl border border-slate-200 bg-white text-left font-medium text-slate-800 shadow-xs transition-[border-color,box-shadow,background-color] duration-200 hover:border-blue-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/30 focus-visible:border-blue-500 disabled:cursor-not-allowed disabled:opacity-55 dark:border-white/[0.12] dark:bg-[#0a0a0a] dark:text-slate-100 dark:hover:border-blue-500/50 cursor-pointer touch-manipulation",
          size === "sm"
            ? "min-h-[40px] sm:min-h-[36px] px-3 py-1.5 text-xs"
            : "min-h-[44px] sm:min-h-[40px] px-3.5 py-2 text-sm",
          open && !error && "border-blue-500 ring-2 ring-blue-500/30 dark:border-blue-500/70",
          error && "border-rose-500 ring-2 ring-rose-500/20 hover:border-rose-500 focus-visible:border-rose-500 focus-visible:ring-rose-500/25 dark:border-rose-500/70",
          triggerClassName
        )}
      >
        <span className="flex min-w-0 flex-1 items-center gap-2">
          {icon && (
            <span className="shrink-0 text-slate-400 transition-colors duration-200 group-hover:text-blue-600 dark:text-slate-400 dark:group-hover:text-sky-400">
              {icon}
            </span>
          )}
          <span
            className={cn(
              "truncate",
              !selectedOption && !selectedLabelOverride && "text-slate-400 dark:text-slate-500"
            )}
          >
            {displayLabel}
          </span>
        </span>

        <span className="flex shrink-0 items-center gap-2">
          {typeof displayCount === "number" && (
            <span className="inline-flex min-w-[22px] items-center justify-center rounded-md bg-blue-50 px-1.5 py-0.5 text-[11px] font-semibold text-blue-700 tabular-nums dark:bg-blue-500/15 dark:text-sky-300">
              {displayCount}
            </span>
          )}
          <ChevronDown
            className={cn(
              "h-4 w-4 text-slate-400 transition-transform duration-200 ease-out dark:text-slate-400",
              open && "rotate-180 text-blue-600 dark:text-sky-400"
            )}
          />
        </span>
      </button>

      {/* GPU-accelerated pure CSS open/close popover */}
      <div
        ref={listRef}
        id={listboxId}
        role="listbox"
        aria-label={ariaLabel || placeholder}
        aria-hidden={!open}
        className={cn(
          "absolute top-[calc(100%+6px)] z-50 w-full min-w-[220px] max-w-[min(360px,calc(100vw-2rem))] overflow-hidden rounded-xl border border-slate-200/90 bg-white/95 shadow-xl shadow-slate-900/10 backdrop-blur-md transition-[opacity,transform] duration-200 ease-out origin-top dark:border-white/[0.14] dark:bg-[#0a0a0a]/95 dark:shadow-black/60",
          align === "right" ? "right-0" : "left-0",
          open
            ? "pointer-events-auto opacity-100 scale-100 translate-y-0"
            : "pointer-events-none opacity-0 scale-95 -translate-y-1 invisible",
          menuClassName
        )}
      >
        <div className="max-h-72 overflow-y-auto overscroll-contain p-1.5 [scrollbar-width:thin] [scrollbar-color:rgba(100,116,139,0.35)_transparent]">
          {options.length === 0 ? (
            <div className="px-3 py-4 text-center text-xs text-slate-500 dark:text-slate-400">
              No options available
            </div>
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

              const { option, index } = entry;
              const isSelected = option.value === value;
              const isActive = index === activeIndex;

              return (
                <button
                  key={`${option.value}-${index}`}
                  ref={(el) => {
                    optionRefs.current[index] = el;
                  }}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  disabled={option.disabled}
                  tabIndex={-1}
                  onMouseEnter={() => {
                    if (!option.disabled) setActiveIndex(index);
                  }}
                  onClick={() => handleSelect(option)}
                  className={cn(
                    "flex w-full min-h-[42px] sm:min-h-[36px] items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs sm:text-[13px] transition-colors duration-150 cursor-pointer disabled:cursor-not-allowed disabled:opacity-45",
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
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{option.label}</span>
                      {option.description && (
                        <span className="block truncate text-[11px] font-normal text-slate-400 dark:text-slate-500">
                          {option.description}
                        </span>
                      )}
                    </span>
                  </span>

                  {typeof option.count === "number" && (
                    <span
                      className={cn(
                        "inline-flex min-w-[24px] shrink-0 items-center justify-center rounded-md px-1.5 py-0.5 text-[11px] font-semibold tabular-nums",
                        isSelected
                          ? "bg-blue-600/15 text-blue-700 dark:bg-sky-400/20 dark:text-sky-200"
                          : "bg-slate-100 text-slate-600 dark:bg-white/[0.08] dark:text-slate-300"
                      )}
                    >
                      {option.count}
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
