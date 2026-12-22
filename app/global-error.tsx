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
    console.warn("[SentinelExam] Global error boundary triggered:", error.message);
  }, [error]);

  return (
    <html lang="en">
      <body className="min-h-[100dvh] flex items-center justify-center bg-[#f5f7f4] px-4 py-12 font-sans text-[#13262b] dark:bg-[#0a1214] dark:text-[#e8f0ee]">
        <div className="w-full max-w-md space-y-4 rounded-[14px] border border-[#dce4e1] bg-white p-6 text-center shadow-[0_12px_32px_-10px_rgba(12,31,36,0.2)] dark:border-[#24363a] dark:bg-[#111c1f]">
          <h1 className="text-xl font-bold tracking-tight">Application Recovery</h1>
          <p className="text-sm leading-relaxed text-[#52646a] dark:text-[#9db0b2]">
            {error.message || "SentinelExam encountered a fatal rendering issue."}
          </p>
          <div className="flex flex-col gap-2.5 sm:flex-row sm:justify-center">
            <button
              type="button" onClick={() => reset()}
              className="min-h-[44px] rounded-[10px] bg-[#0f6b63] px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#0b564f] dark:bg-[#4fc3b5] dark:text-[#05201d] dark:hover:bg-[#6fd3c6] cursor-pointer touch-manipulation">
              Reload View
            </button>
            <Link
              href="/" className="inline-flex min-h-[44px] items-center justify-center rounded-[10px] border border-[#dce4e1] bg-white px-5 py-2.5 text-sm font-semibold text-[#13262b] transition-colors hover:bg-[#eaf0ed] dark:border-[#24363a] dark:bg-[#17262a] dark:text-[#e8f0ee] touch-manipulation"
            >
              Return Home
            </Link>
          </div>
        </div>
      </body>
    </html>
  );
}
