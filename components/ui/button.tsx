import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { Loader2 } from "lucide-react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
 "relative inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-[10px] text-sm font-semibold tracking-[-0.005em] transition-[transform,background-color,border-color,color,box-shadow] duration-[160ms] ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-50 disabled:shadow-none active:scale-[0.97] active:duration-[120ms] cursor-pointer select-none touch-manipulation",
  {
    variants: {
      variant: {
        default:
          "border border-transparent bg-gradient-to-r from-blue-600 to-sky-500 text-white shadow-md shadow-blue-600/20 hover:from-blue-700 hover:to-sky-600",
        primary:
          "border border-transparent bg-gradient-to-r from-blue-600 to-sky-500 text-white shadow-md shadow-blue-600/20 hover:from-blue-700 hover:to-sky-600",
        destructive:
        "border border-transparent bg-danger text-danger-foreground shadow-[var(--shadow-resting)] hover:opacity-92",
        outline:
        "border border-border bg-card text-foreground hover:bg-muted hover:border-input/70",
        secondary:
        "border border-border bg-muted text-foreground hover:bg-muted/75",
        soft:
        "border border-primary-border bg-primary-soft text-primary hover:bg-primary-soft/80",
        ghost:
        "border border-transparent text-muted-foreground hover:bg-muted hover:text-foreground",
        link: "text-primary underline-offset-4 hover:underline shadow-none",
        success:
        "border border-transparent bg-success text-success-foreground shadow-[var(--shadow-resting)] hover:opacity-92",
      },
      size: {
        default: "min-h-[44px] sm:min-h-0 sm:h-10 px-4 py-2",
        sm: "min-h-[40px] sm:min-h-0 sm:h-8.5 rounded-[8px] px-3 text-xs",
        lg: "min-h-[46px] h-11 rounded-[10px] px-5 text-[15px]",
        icon: "min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 sm:h-10 sm:w-10 active:scale-95",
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
            <Loader2 className="absolute h-4 w-4 animate-spin" aria-hidden="true"/>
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
