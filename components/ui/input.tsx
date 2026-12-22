import * as React from "react";
import { cn } from "@/lib/utils";

const Input = React.forwardRef<HTMLInputElement, React.ComponentProps<"input">>(
  ({ className, type, ...props }, ref) => {
    return (
      <input
        type={type}
        className={cn(
        "flex min-h-[44px] sm:min-h-0 h-10 w-full rounded-[10px] border border-input bg-card px-3.5 py-2 text-base sm:text-sm text-foreground transition-[border-color,box-shadow,background-color] duration-[160ms] placeholder:text-muted-foreground/75 hover:border-foreground/50 focus-visible:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/25 disabled:cursor-not-allowed disabled:opacity-50",
          className
        )}
        ref={ref}
        {...props}
      />
    );
  }
);
Input.displayName = "Input";

export { Input };
