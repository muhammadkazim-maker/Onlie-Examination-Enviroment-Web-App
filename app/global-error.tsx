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
    console.warn("[HES Examination System] Global error boundary triggered:", error.message);
  }, [error]);

  return (
    <html lang="en">
      <body className="min-h-screen min-h-[100dvh] flex items-center justify-center bg-[#f4f7fc] px-4 py-12 font-sans text-[#0f172a] dark:bg-[#000000] dark:text-[#f8fafc]">
        <div className="w-full max-w-md space-y-4 rounded-[14px] border border-[#e2e8f0] bg-white p-6 text-center shadow-[0_14px_36px_-12px_rgba(37,99,235,0.15)] dark:border-[#1e293b] dark:bg-[#0a101d]">
          <h1 className="text-xl font-bold tracking-tight">Application Recovery</h1>
          <p className="text-sm leading-relaxed text-[#475569] dark:text-[#94a3b8]">
            {error.message || "HES Examination System encountered a fatal rendering issue."}
          </p>
          <div className="flex flex-col gap-2.5 sm:flex-row sm:justify-center">
            <button
              type="button"
              onClick={() => {
                if (typeof window !== "undefined") {
                  window.location.reload();
                } else {
                  reset();
                }
              }}
              className="min-h-[44px] rounded-[10px] bg-gradient-to-r from-[#2563eb] to-[#0ea5e9] px-5 py-2.5 text-sm font-semibold text-white shadow-md shadow-[#2563eb]/20 transition-opacity hover:opacity-95 cursor-pointer touch-manipulation"
            >
              Reload Page
            </button>
            <Link
              href="/"
              className="inline-flex min-h-[44px] items-center justify-center rounded-[10px] border border-[#e2e8f0] bg-white px-5 py-2.5 text-sm font-semibold text-[#0f172a] transition-colors hover:bg-[#eef3fa] dark:border-[#1e293b] dark:bg-[#0f172a] dark:text-[#f8fafc] touch-manipulation"
            >
              Return Home
            </Link>
          </div>
        </div>
      </body>
    </html>
  );
}
