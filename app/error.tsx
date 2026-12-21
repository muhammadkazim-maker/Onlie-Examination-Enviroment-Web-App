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
    console.warn("[Online Examination System] Recovered page error:", error.message);
  }, [error]);

  return (
    <div className="min-h-[100dvh] flex items-center justify-center bg-slate-50 px-4 py-12 portal-safe-top portal-safe-bottom dark:bg-[#020617]">
      <div className="w-full max-w-md space-y-5 rounded-2xl border border-slate-200/90 bg-white p-6 text-center shadow-[0_12px_40px_-16px_rgba(15,23,42,0.2)] dark:border-slate-800/90 dark:bg-slate-900/95">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-rose-200/80 bg-gradient-to-br from-rose-50 to-red-100/80 text-rose-600 shadow-xs dark:border-rose-500/25 dark:from-rose-500/15 dark:to-red-500/10 dark:text-rose-400">
          <AlertTriangle className="h-7 w-7" />
        </div>
        <div className="space-y-2">
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">
            Something went wrong
          </h1>
          <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
            {error.message || "An unexpected error occurred while rendering this view."}
          </p>
        </div>
        <div className="flex flex-col gap-2.5 sm:flex-row">
          <Button
            type="button"
            onClick={() => reset()}
            className="min-h-[44px] flex-1"
          >
            <RotateCcw className="h-4 w-4" />
            Try Again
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
