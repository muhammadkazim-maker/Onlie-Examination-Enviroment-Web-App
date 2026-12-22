import * as React from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface ErrorStateProps {
  title?: string;
  description: string;
  onRetry?: () => void;
  retryLabel?: string;
  className?: string;
}

export function ErrorState({
  title = "Unable to load data",
  description,
  onRetry,
  retryLabel = "Try again",
  className,
}: ErrorStateProps) {
  return (
    <div
      role="alert" className={cn(
      "flex flex-col items-start gap-3 rounded-[14px] border border-danger-border bg-danger-soft p-4 sm:flex-row sm:items-center sm:justify-between",
        className
      )}
    >
      <div className="flex items-start gap-3 min-w-0">
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-danger-text" aria-hidden="true"/>
        <div className="min-w-0 space-y-0.5">
          <p className="text-sm font-semibold text-danger-text">{title}</p>
          <p className="text-xs leading-relaxed text-foreground/85 break-words">
            {description}
          </p>
        </div>
      </div>
      {onRetry ? (
        <Button type="button" variant="outline" size="sm" onClick={onRetry} className="shrink-0">
          <RefreshCw className="h-3.5 w-3.5" />
          {retryLabel}
        </Button>
      ) : null}
    </div>
  );
}
