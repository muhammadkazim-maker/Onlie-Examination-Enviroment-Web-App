import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
 "inline-flex items-center gap-1.5 rounded-[8px] border px-2.5 py-0.5 text-xs font-semibold leading-tight transition-colors duration-[160ms] [&>svg]:h-3.5 [&>svg]:w-3.5 [&>svg]:shrink-0",
  {
    variants: {
      variant: {
        default:
          "border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-500/30 dark:bg-blue-500/15 dark:text-sky-300",
        secondary:
        "border-border bg-muted text-foreground",
        success:
        "border-success-border bg-success-soft text-success-text",
        warning:
        "border-warning-border bg-warning-soft text-warning-text",
        destructive:
        "border-danger-border bg-danger-soft text-danger-text",
        info:
        "border-info-border bg-info-soft text-info-text",
        accent:
        "border-accent-border bg-accent-soft text-accent-foreground dark:text-accent",
        outline:
        "border-border bg-card text-foreground",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
  return <div className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export { Badge, badgeVariants };
