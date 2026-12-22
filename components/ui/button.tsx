import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { Loader2 } from "lucide-react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "relative inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-xl text-sm font-semibold tracking-[-0.01em] transition-[transform,box-shadow,background-color,border-color,filter] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-indigo-400 dark:focus-visible:ring-offset-black disabled:pointer-events-none disabled:opacity-55 disabled:shadow-none active:translate-y-0 active:scale-[0.96] cursor-pointer select-none touch-manipulation",
  {
    variants: {
      variant: {
        default:
          "border border-indigo-700/20 bg-gradient-to-b from-indigo-500 via-indigo-600 to-violet-600 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.28),0_1px_2px_rgba(79,70,229,0.26),0_6px_16px_-4px_rgba(79,70,229,0.36)] [@media(hover:hover)]:hover:-translate-y-px [@media(hover:hover)]:hover:brightness-105 hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.34),0_2px_6px_rgba(79,70,229,0.3),0_10px_22px_-6px_rgba(99,102,241,0.46)] dark:border-indigo-400/30 dark:from-indigo-500 dark:via-indigo-600 dark:to-violet-600 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.28),0_6px_20px_-4px_rgba(99,102,241,0.45)]",
        primary:
          "border border-indigo-700/20 bg-gradient-to-b from-indigo-500 via-indigo-600 to-violet-600 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.28),0_1px_2px_rgba(79,70,229,0.26),0_6px_16px_-4px_rgba(79,70,229,0.36)] [@media(hover:hover)]:hover:-translate-y-px [@media(hover:hover)]:hover:brightness-105 hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.34),0_2px_6px_rgba(79,70,229,0.3),0_10px_22px_-6px_rgba(99,102,241,0.46)] dark:border-indigo-400/30 dark:from-indigo-500 dark:via-indigo-600 dark:to-violet-600 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.28),0_6px_20px_-4px_rgba(99,102,241,0.45)]",
        destructive:
          "border border-red-700/20 bg-gradient-to-b from-rose-500 via-rose-600 to-red-600 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.26),0_1px_2px_rgba(225,29,72,0.24),0_6px_16px_-4px_rgba(225,29,72,0.34)] [@media(hover:hover)]:hover:-translate-y-px [@media(hover:hover)]:hover:brightness-105 hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.32),0_2px_6px_rgba(225,29,72,0.28),0_10px_20px_-6px_rgba(225,29,72,0.42)] dark:border-rose-400/30 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.24),0_6px_20px_-4px_rgba(244,63,94,0.45)]",
        outline:
          "border border-slate-200/95 bg-gradient-to-b from-white to-slate-50/90 text-slate-800 shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_1px_2px_rgba(15,23,42,0.06),0_3px_8px_-3px_rgba(15,23,42,0.06)] [@media(hover:hover)]:hover:-translate-y-px hover:border-slate-300 hover:from-white hover:to-slate-100/90 hover:shadow-[inset_0_1px_0_rgba(255,255,255,1),0_3px_10px_-3px_rgba(15,23,42,0.1)] dark:border-white/15 dark:from-[#1C1C26] dark:to-[#12121A] dark:text-zinc-100 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_2px_8px_rgba(0,0,0,0.6)] dark:hover:border-indigo-500/40 dark:hover:from-[#232330] dark:hover:to-[#171722]",
        secondary:
          "border border-slate-200/80 bg-gradient-to-b from-slate-100 to-slate-200/75 text-slate-800 shadow-[inset_0_1px_0_rgba(255,255,255,0.7),0_1px_2px_rgba(15,23,42,0.05)] [@media(hover:hover)]:hover:-translate-y-px hover:from-slate-100 hover:to-slate-200 dark:border-white/15 dark:from-[#1C1C26] dark:to-[#12121A] dark:text-zinc-100 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.07),0_2px_6px_rgba(0,0,0,0.55)] dark:hover:border-indigo-500/35 dark:hover:from-[#232330] dark:hover:to-[#181822]",
        soft:
          "border border-indigo-200/80 bg-gradient-to-b from-indigo-50 to-violet-50/80 text-indigo-700 shadow-[inset_0_1px_0_rgba(255,255,255,0.85),0_1px_2px_rgba(79,70,229,0.08)] [@media(hover:hover)]:hover:-translate-y-px hover:border-indigo-300/80 hover:from-indigo-50 hover:to-indigo-100/80 dark:border-indigo-400/25 dark:from-indigo-500/18 dark:to-violet-500/12 dark:text-indigo-200 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] dark:hover:from-indigo-500/26 dark:hover:to-violet-500/18",
        ghost:
          "border border-transparent text-slate-700 hover:bg-slate-100/90 hover:text-slate-900 dark:text-zinc-300 dark:hover:bg-[#191924] dark:hover:text-zinc-50",
        link: "text-indigo-600 underline-offset-4 hover:underline dark:text-indigo-400 shadow-none",
        success:
          "border border-emerald-700/20 bg-gradient-to-b from-emerald-500 via-emerald-600 to-teal-600 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.28),0_1px_2px_rgba(5,150,105,0.24),0_6px_16px_-4px_rgba(5,150,105,0.34)] [@media(hover:hover)]:hover:-translate-y-px [@media(hover:hover)]:hover:brightness-105 hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.34),0_2px_6px_rgba(5,150,105,0.28),0_10px_22px_-6px_rgba(16,185,129,0.42)] dark:border-emerald-400/30 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.24),0_6px_20px_-4px_rgba(16,185,129,0.42)]",
      },
      size: {
        default: "min-h-[44px] sm:min-h-0 sm:h-10 px-4 py-2",
        sm: "min-h-[44px] sm:min-h-0 sm:h-8.5 rounded-lg px-3.5 sm:px-3 text-xs",
        lg: "min-h-[46px] h-11 rounded-xl px-6 text-[15px]",
        icon: "min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 sm:h-10 sm:w-10 active:scale-90",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
  loading?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    { className, variant, size, asChild = false, loading = false, disabled, children, ...props },
    ref
  ) => {
    const Comp = asChild ? Slot : "button";
    return (
      <Comp
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        disabled={asChild ? disabled : disabled || loading}
        aria-busy={loading || undefined}
        {...props}
      >
        {asChild ? (
          children
        ) : loading ? (
          <>
            <span className="inline-flex items-center justify-center gap-2 opacity-0">
              {children}
            </span>
            <Loader2 className="absolute h-4 w-4 animate-spin" aria-hidden="true" />
          </>
        ) : (
          children
        )}
      </Comp>
    );
  }
);
Button.displayName = "Button";

export { Button, buttonVariants };
