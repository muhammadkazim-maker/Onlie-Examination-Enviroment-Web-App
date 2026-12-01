"use client";

import { AlertTriangle, ExternalLink } from "lucide-react";

export function SetupBanner() {
  return (
    <div className="rounded-2xl border border-amber-300/80 bg-amber-50 p-4 text-sm text-amber-950 shadow-xs dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-200">
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
        <div className="space-y-1.5">
          <p className="font-semibold">
            Firebase Environment Configuration Required
          </p>
          <p className="text-xs leading-relaxed text-amber-800 dark:text-amber-300">
            Copy{" "}
            <code className="rounded bg-amber-200/70 px-1.5 py-0.5 font-mono text-[11px] dark:bg-amber-900/70">
              .env.local.example
            </code>{" "}
            to{" "}
            <code className="rounded bg-amber-200/70 px-1.5 py-0.5 font-mono text-[11px] dark:bg-amber-900/70">
              .env.local
            </code>{" "}
            and add your{" "}
            <code className="font-mono text-[11px]">NEXT_PUBLIC_FIREBASE_*</code>,{" "}
            <code className="font-mono text-[11px]">GEMINI_API_KEY</code>, and{" "}
            <code className="font-mono text-[11px]">LIVEKIT_*</code> keys, then
            restart the Next.js server.
          </p>
          <a
            href="https://console.firebase.google.com/"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-xs font-medium text-amber-900 underline underline-offset-4 hover:text-amber-700 dark:text-amber-200"
          >
            Open Firebase Console
            <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      </div>
    </div>
  );
}
