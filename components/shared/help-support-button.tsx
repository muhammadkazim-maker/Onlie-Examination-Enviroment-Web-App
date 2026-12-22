"use client";

import * as React from "react";
import { usePathname } from "next/navigation";
import { HelpCircle, PhoneCall, X } from "lucide-react";
import { AnchoredPortalOverlay } from "@/components/shared/anchored-portal-overlay";
import { cn } from "@/lib/utils";

const SUPPORT_TEL_HREF = "tel:+923209761440";
const SUPPORT_WHATSAPP_HREF = "https://wa.me/923209761440";

function WhatsAppIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38c1.45.79 3.08 1.21 4.74 1.21 5.46 0 9.91-4.45 9.91-9.91C21.95 6.45 17.5 2 12.04 2zm5.82 14.01c-.24.68-1.41 1.3-1.95 1.38-.5.07-1.13.11-1.82-.11-.42-.13-.96-.31-1.65-.61-2.9-1.25-4.79-4.18-4.93-4.38-.15-.19-1.18-1.57-1.18-2.99 0-1.42.74-2.12 1.01-2.41.26-.29.58-.36.77-.36.19 0 .39 0 .55.01.18.01.42-.07.65.5.24.58.82 2 .89 2.14.07.15.12.31.02.5-.1.19-.15.31-.29.48-.14.17-.3.38-.43.51-.14.14-.29.3-.13.58.17.29.74 1.22 1.59 1.98 1.09.97 2.01 1.27 2.3 1.42.29.14.46.12.63-.07.17-.19.72-.84.91-1.13.19-.29.39-.24.65-.14.26.1 1.68.79 1.97.94.29.14.48.22.55.34.07.12.07.69-.17 1.37z" />
    </svg>
  );
}

export function HelpSupportButton({
  className,
  align = "right",
  open: controlledOpen,
  onOpenChange,
}: {
  className?: string;
  align?: "left" | "right";
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const pathname = usePathname();
  const [openPath, setOpenPath] = React.useState<string | null>(null);
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);

  const isControlled = typeof controlledOpen === "boolean";
  const open = isControlled ? controlledOpen : openPath === pathname;

  const setOpen = React.useCallback(
    (next: boolean) => {
      if (!isControlled) {
        setOpenPath(next ? pathname : null);
      }
      onOpenChange?.(next);
    },
    [isControlled, onOpenChange, pathname]
  );

  return (
    <div data-help-support="true" className={cn("relative shrink-0", className)}>
      <button
        ref={triggerRef}
        type="button"
        data-help-support="true"
        onClick={() => setOpen(!open)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Help"
        className="inline-flex h-10 w-10 min-h-[40px] min-w-[40px] sm:h-9 sm:w-auto sm:min-h-[36px] sm:min-w-0 sm:px-3.5 items-center justify-center gap-1.5 whitespace-nowrap rounded-full border border-slate-200/90 bg-white/90 text-xs font-semibold text-slate-800 shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_1px_3px_rgba(15,23,42,0.06)] transition-[transform,box-shadow,border-color,background-color,color] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] [@media(hover:hover)]:hover:-translate-y-px hover:border-indigo-300/80 hover:bg-indigo-50/60 hover:text-indigo-700 active:translate-y-0 active:scale-[0.94] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:border-zinc-700/80 dark:bg-zinc-900/90 dark:text-zinc-100 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_2px_8px_rgba(0,0,0,0.55)] dark:hover:border-indigo-500/50 dark:hover:bg-zinc-800/90 dark:hover:text-white cursor-pointer select-none touch-manipulation"
      >
        <HelpCircle
          className="h-[18px] w-[18px] sm:h-4 sm:w-4 shrink-0 text-indigo-600 dark:text-indigo-400"
          aria-hidden="true"
        />
        <span className="hidden sm:inline">Help</span>
      </button>

      <AnchoredPortalOverlay
        open={open}
        onClose={() => setOpen(false)}
        triggerRef={triggerRef}
        align={align}
        ariaLabel="Helpline"
        desktopWidthPx={232}
        dataHelpSupport
        className="rounded-3xl p-5"
      >
        <div
          data-help-support="true"
          className="relative flex flex-col items-center gap-4 text-center"
        >
          <button
            type="button"
            data-help-support="true"
            onClick={() => setOpen(false)}
            aria-label="Close Helpline"
            className="absolute -right-2 -top-2 flex h-9 w-9 items-center justify-center rounded-full text-slate-400 transition-[transform,background-color,color] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] hover:bg-slate-100 hover:text-slate-700 active:scale-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:text-zinc-500 dark:hover:bg-zinc-800 dark:hover:text-zinc-100 cursor-pointer touch-manipulation"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>

          <h2 className="portal-display pt-1 text-base font-bold tracking-tight text-slate-900 dark:text-zinc-50">
            Helpline
          </h2>

          <div
            data-help-support="true"
            className="flex items-center justify-center gap-4 pb-1"
          >
            <a
              href={SUPPORT_TEL_HREF}
              data-help-support="true"
              aria-label="Call Helpline"
              className="flex h-14 w-14 items-center justify-center rounded-full border border-indigo-700/20 bg-gradient-to-b from-indigo-500 via-indigo-600 to-violet-600 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.3),0_8px_20px_-6px_rgba(79,70,229,0.55)] transition-[transform,box-shadow,filter] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] [@media(hover:hover)]:hover:-translate-y-0.5 [@media(hover:hover)]:hover:brightness-105 [@media(hover:hover)]:hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.36),0_12px_24px_-6px_rgba(79,70,229,0.62)] active:translate-y-0 active:scale-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#0E0E14] touch-manipulation"
            >
              <PhoneCall className="h-6 w-6 shrink-0" aria-hidden="true" />
            </a>
            <a
              href={SUPPORT_WHATSAPP_HREF}
              target="_blank"
              rel="noopener noreferrer"
              data-help-support="true"
              aria-label="WhatsApp Helpline"
              className="flex h-14 w-14 items-center justify-center rounded-full border border-emerald-700/25 bg-gradient-to-b from-[#25D366] to-[#16A34A] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.3),0_8px_20px_-6px_rgba(22,163,74,0.52)] transition-[transform,box-shadow,filter] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] [@media(hover:hover)]:hover:-translate-y-0.5 [@media(hover:hover)]:hover:brightness-105 [@media(hover:hover)]:hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.36),0_12px_24px_-6px_rgba(22,163,74,0.6)] active:translate-y-0 active:scale-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#0E0E14] touch-manipulation"
            >
              <WhatsAppIcon className="h-6 w-6 shrink-0" />
            </a>
          </div>
        </div>
      </AnchoredPortalOverlay>
    </div>
  );
}
