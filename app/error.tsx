"use client";

import * as React from "react";
import Link from "next/link";
import { AlertTriangle, Home, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function AppErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  React.useEffect(() => {
    console.warn("[HES Examination System] Recovered page error:", error.message);
  }, [error]);

  return (
    <div className="min-h-screen min-h-[100dvh] flex items-center justify-center bg-background px-4 py-12 portal-safe-top portal-safe-bottom text-foreground">
      <div className="w-full max-w-md space-y-5 rounded-[14px] border border-border bg-card p-6 text-center shadow-[var(--shadow-floating)]">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-[14px] border border-danger-border bg-danger-soft text-danger-text">
          <AlertTriangle className="h-6 w-6"/>
        </div>
        <div className="space-y-2">
          <h1 className="portal-display text-xl font-bold text-foreground">
            Something went wrong
          </h1>
          <p className="text-sm leading-relaxed text-muted-foreground">
            {error.message || "An unexpected error occurred while rendering this view."}
          </p>
        </div>
        <div className="flex flex-col gap-2.5 sm:flex-row">
          <Button
            type="button" onClick={() => {
              if (typeof window !== "undefined") {
                window.location.reload();
              } else {
                reset();
              }
            }}
            className="min-h-[44px] flex-1">
            <RotateCcw className="h-4 w-4"/>
            Reload Page
          </Button>
          <Button asChild variant="outline" className="min-h-[44px] flex-1">
            <Link href="/">
              <Home className="h-4 w-4" />
              Portal Home
            </Link>
          </Button>
        </div>
      </div>
    </div>
  );
}
