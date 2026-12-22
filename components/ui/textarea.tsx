import * as React from "react";
import { cn } from "@/lib/utils";

const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.ComponentProps<"textarea">
>(({ className, ...props }, ref) => {
  return (
    <textarea
      className={cn(
      "flex min-h-[88px] w-full rounded-[10px] border border-input bg-card px-3.5 py-2.5 text-base sm:text-sm leading-relaxed text-foreground transition-[border-color,box-shadow,background-color] duration-[160ms] placeholder:text-muted-foreground/75 hover:border-foreground/50 focus-visible:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/25 disabled:cursor-not-allowed disabled:opacity-50",
        className
      )}
      ref={ref}
      {...props}
    />
  );
});
Textarea.displayName = "Textarea";

export { Textarea };
