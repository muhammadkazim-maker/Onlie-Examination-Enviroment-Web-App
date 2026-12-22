"use client";

import { AlertTriangle, ExternalLink } from "lucide-react";
import { isFirebaseConfigured } from "@/lib/firebase";

export function SetupBanner() {
  if (isFirebaseConfigured) {
    return null;
  }

  return (
    <div className="rounded-[14px] border border-warning-border bg-warning-soft p-4 text-sm text-warning-text">
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0"/>
        <div className="space-y-1.5">
          <p className="font-semibold">
            Firebase Environment Configuration Required
          </p>
          <p className="text-xs leading-relaxed text-foreground/85">
            Add your public Firebase web configuration keys (
            <code className="font-mono text-xs">
              NEXT_PUBLIC_FIREBASE_API_KEY
            </code>
            ,{" "}
            <code className="font-mono text-xs">
              NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN
            </code>
            ,{" "}
            <code className="font-mono text-xs">
              NEXT_PUBLIC_FIREBASE_PROJECT_ID
            </code>
            , and{" "}
            <code className="font-mono text-xs">
              NEXT_PUBLIC_FIREBASE_APP_ID
            </code>
            ) to your environment variables and redeploy or restart the server.
          </p>
          <a
            href="https://console.firebase.google.com/" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-semibold text-warning-text underline underline-offset-4 hover:opacity-80">
            Open Firebase Console
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </div>
      </div>
    </div>
  );
}
