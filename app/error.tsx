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
    <div className="min-h-screen flex items-center justify-center bg-slate-50 px-4 py-12 dark:bg-slate-950">
      <div className="w-full max-w-md space-y-5 rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-xl dark:border-slate-800 dark:bg-slate-900">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-red-100 text-red-600 dark:bg-red-950/60 dark:text-red-400">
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
