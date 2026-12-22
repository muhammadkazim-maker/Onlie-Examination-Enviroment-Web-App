import * as React from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Info,
  XCircle,
} from "lucide-react";
import { cn } from "@/lib/utils";

export type StatusTone = "success"| "warning"| "danger"| "info"| "neutral";

const statusMap: Record<
  StatusTone,
  {
    wrapper: string;
    Icon: React.ComponentType<{ className?: string }>;
  }
> = {
  success: {
    wrapper: "border-success-border bg-success-soft text-success-text",
    Icon: CheckCircle2,
  },
  warning: {
    wrapper: "border-warning-border bg-warning-soft text-warning-text",
    Icon: AlertTriangle,
  },
  danger: {
    wrapper: "border-danger-border bg-danger-soft text-danger-text",
    Icon: XCircle,
  },
  info: {
    wrapper: "border-info-border bg-info-soft text-info-text",
    Icon: Info,
  },
  neutral: {
    wrapper: "border-border bg-muted text-foreground",
    Icon: Clock,
  },
};

export interface StatusBadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: StatusTone;
  label: React.ReactNode;
  icon?: React.ReactNode;
}

export function StatusBadge({
  tone = "neutral",
  label,
  icon,
  className,
  ...props
}: StatusBadgeProps) {
  const { wrapper, Icon } = statusMap[tone];
  return (
    <span
      className={cn(
      "inline-flex items-center gap-1.5 rounded-[8px] border px-2.5 py-0.5 text-xs font-semibold leading-tight whitespace-nowrap [&>svg]:h-3.5 [&>svg]:w-3.5 [&>svg]:shrink-0",
        wrapper,
        className
      )}
      {...props}
    >
      {icon ?? <Icon aria-hidden="true" />}
      <span>{label}</span>
    </span>
  );
}
