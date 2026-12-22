"use client";

import * as React from "react";
import { usePathname } from "next/navigation";
import { HelpCircle, PhoneCall, X } from "lucide-react";
import { AnchoredPortalOverlay } from "@/components/shared/anchored-portal-overlay";
import { cn } from "@/lib/utils";

const SUPPORT_DISPLAY_NUMBER = "0320-9761440";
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
        aria-label="Help and Support"
        className="inline-flex h-11 w-11 sm:h-10 sm:w-auto sm:px-3 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-slate-200/95 bg-gradient-to-b from-white to-slate-50 text-xs font-semibold text-slate-800 shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_1px_2px_rgba(15,23,42,0.06)] transition-[transform,box-shadow,border-color,background-color] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] [@media(hover:hover)]:hover:-translate-y-px hover:border-indigo-300/80 hover:text-indigo-700 active:translate-y-0 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:border-white/15 dark:from-[#1C1C26] dark:to-[#12121A] dark:text-zinc-100 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_2px_8px_rgba(0,0,0,0.6)] dark:hover:border-indigo-500/45 dark:hover:text-white cursor-pointer select-none touch-manipulation"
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
        ariaLabel="Contact Support"
        desktopWidthPx={304}
        dataHelpSupport
        className="p-4"
      >
        <div
          data-help-support="true"
          className="flex items-start justify-between gap-3"
        >
          <div data-help-support="true" className="min-w-0">
            <p className="text-sm font-bold tracking-tight text-slate-900 dark:text-zinc-50">
              Need Help? Contact Support
            </p>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-zinc-400">
              Direct exam &amp; technical assistance
            </p>
          </div>
          <button
            type="button"
            data-help-support="true"
            onClick={() => setOpen(false)}
            aria-label="Close support popover"
            className="flex h-11 w-11 sm:h-9 sm:w-9 -mr-2 -mt-2 sm:-mr-1 sm:-mt-1 shrink-0 items-center justify-center rounded-xl text-slate-400 transition-[transform,colors] duration-150 hover:bg-slate-100 hover:text-slate-700 active:scale-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:hover:bg-white/10 dark:hover:text-zinc-100 cursor-pointer touch-manipulation"
          >
            <X className="h-5 w-5 sm:h-4 sm:w-4" />
          </button>
        </div>

        <div
          data-help-support="true"
          className="mt-3 rounded-xl border border-slate-200/85 bg-slate-50 px-3.5 py-3 text-center dark:border-white/10 dark:bg-[#12121A]"
        >
          <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-zinc-400">
            Support Hotline
          </p>
          <p className="mt-0.5 text-xl sm:text-lg font-extrabold tracking-tight text-slate-900 tabular-nums dark:text-zinc-50">
            {SUPPORT_DISPLAY_NUMBER}
          </p>
        </div>

        <div
          data-help-support="true"
          className="mt-3 grid grid-cols-2 gap-2.5"
        >
          <a
            href={SUPPORT_TEL_HREF}
            data-help-support="true"
            className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-indigo-700/20 bg-gradient-to-b from-indigo-500 via-indigo-600 to-violet-600 px-3 text-xs font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.28),0_6px_18px_-4px_rgba(99,102,241,0.45)] transition-[transform,filter] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] [@media(hover:hover)]:hover:-translate-y-px [@media(hover:hover)]:hover:brightness-105 active:translate-y-0 active:scale-[0.97] touch-manipulation"
          >
            <PhoneCall className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Call</span>
          </a>
          <a
            href={SUPPORT_WHATSAPP_HREF}
            target="_blank"
            rel="noopener noreferrer"
            data-help-support="true"
            className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-emerald-700/25 bg-gradient-to-b from-[#25D366] to-[#16A34A] px-3 text-xs font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.28),0_6px_18px_-4px_rgba(22,163,74,0.42)] transition-[transform,filter] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] [@media(hover:hover)]:hover:-translate-y-px [@media(hover:hover)]:hover:brightness-105 active:translate-y-0 active:scale-[0.97] touch-manipulation"
          >
            <WhatsAppIcon className="h-4 w-4 shrink-0" />
            <span>WhatsApp</span>
          </a>
        </div>
      </AnchoredPortalOverlay>
    </div>
  );
}
