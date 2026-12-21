"use client";

import * as React from "react";
import Link from "next/link";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  React.useEffect(() => {
    console.warn("[Online Examination System] Global error boundary triggered:", error.message);
  }, [error]);

  return (
    <html lang="en">
      <body className="min-h-[100dvh] flex items-center justify-center bg-slate-50 px-4 py-12 font-sans text-slate-900 dark:bg-[#020617] dark:text-slate-100">
        <div className="w-full max-w-md space-y-4 rounded-2xl border border-slate-200/90 bg-white p-6 text-center shadow-[0_12px_40px_-16px_rgba(15,23,42,0.2)] dark:border-slate-800/90 dark:bg-slate-900">
          <h1 className="text-xl font-bold tracking-tight">Application Recovery</h1>
          <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-400">
            {error.message || "Online Examination System encountered a fatal rendering issue."}
          </p>
          <div className="flex flex-col gap-2.5 sm:flex-row sm:justify-center">
            <button
              type="button"
              onClick={() => reset()}
              className="min-h-[44px] rounded-xl bg-gradient-to-b from-indigo-500 via-indigo-600 to-violet-600 px-5 py-2.5 text-sm font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.28),0_6px_16px_-4px_rgba(79,70,229,0.4)] transition-[transform,box-shadow] duration-150 [@media(hover:hover)]:hover:-translate-y-px active:translate-y-0 active:scale-[0.985] cursor-pointer touch-manipulation"
            >
              Reload View
            </button>
            <Link
              href="/"
              className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-slate-200/90 bg-gradient-to-b from-white to-slate-50 px-5 py-2.5 text-sm font-semibold text-slate-800 shadow-[inset_0_1px_0_rgba(255,255,255,0.9),0_1px_2px_rgba(15,23,42,0.06)] transition-[transform,box-shadow,background-color] duration-150 [@media(hover:hover)]:hover:-translate-y-px dark:border-slate-700/80 dark:from-slate-800 dark:to-slate-900 dark:text-slate-100 touch-manipulation"
            >
              Return Home
            </Link>
          </div>
        </div>
      </body>
    </html>
  );
}
