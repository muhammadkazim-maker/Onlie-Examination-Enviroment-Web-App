import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold leading-tight tracking-[-0.005em] transition-colors [&>svg]:h-3 [&>svg]:w-3 [&>svg]:shrink-0",
  {
    variants: {
      variant: {
        default:
          "border-indigo-200/90 bg-indigo-50/90 text-indigo-700 shadow-[inset_0_1px_0_rgba(255,255,255,0.75)] dark:border-indigo-500/30 dark:bg-indigo-500/15 dark:text-indigo-200 dark:shadow-none",
        secondary:
          "border-slate-200/90 bg-slate-100/90 text-slate-700 shadow-[inset_0_1px_0_rgba(255,255,255,0.7)] dark:border-slate-700/80 dark:bg-slate-800/85 dark:text-slate-200 dark:shadow-none",
        success:
          "border-emerald-200/90 bg-emerald-50/90 text-emerald-700 shadow-[inset_0_1px_0_rgba(255,255,255,0.75)] dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-200 dark:shadow-none",
        warning:
          "border-amber-200/90 bg-amber-50/90 text-amber-800 shadow-[inset_0_1px_0_rgba(255,255,255,0.75)] dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-200 dark:shadow-none",
        destructive:
          "border-rose-200/90 bg-rose-50/90 text-rose-700 shadow-[inset_0_1px_0_rgba(255,255,255,0.75)] dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-200 dark:shadow-none",
        outline:
          "border-slate-200/95 bg-white/80 text-slate-700 dark:border-slate-700 dark:bg-slate-900/70 dark:text-slate-200",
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
