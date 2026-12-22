import * as React from "react";
import { cn } from "@/lib/utils";

export type StatTone = "neutral"| "primary"| "success"| "warning"| "danger"| "info";

const toneStyles: Record<StatTone, string> = {
  neutral: "border-border bg-muted text-foreground",
  primary: "border-primary-border bg-primary-soft text-primary",
  success: "border-success-border bg-success-soft text-success-text",
  warning: "border-warning-border bg-warning-soft text-warning-text",
  danger: "border-danger-border bg-danger-soft text-danger-text",
  info: "border-info-border bg-info-soft text-info-text",
};

export interface StatCardProps {
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  icon?: React.ReactNode;
  tone?: StatTone;
  className?: string;
}

export function StatCard({
  label,
  value,
  hint,
  icon,
  tone = "neutral",
  className,
}: StatCardProps) {
  return (
    <div
      className={cn(
      "flex h-full flex-col justify-between gap-3 rounded-[14px] border border-border bg-card p-5 shadow-[var(--shadow-resting)]",
        className
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {label}
        </p>
        {icon ? (
          <div
            className={cn(
            "flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] border [&>svg]:h-4 [&>svg]:w-4",
              toneStyles[tone]
            )}
            aria-hidden="true">
            {icon}
          </div>
        ) : null}
      </div>
      <div className="space-y-1">
        <div className="portal-display font-mono text-2xl sm:text-[28px] font-bold leading-none tracking-[-0.02em] text-foreground tabular-nums">
          {value}
        </div>
        {hint ? (
          <p className="text-xs leading-relaxed text-muted-foreground">{hint}</p>
        ) : null}
      </div>
    </div>
  );
}
