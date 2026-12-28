"use client";

import * as React from "react";
import { Phone, Wrench } from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status-badge";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { MAINTENANCE_COPY } from "@/lib/maintenance-config";

function WhatsAppIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38c1.45.79 3.08 1.21 4.74 1.21 5.46 0 9.91-4.45 9.91-9.91S17.5 2 12.04 2zm5.82 14.08c-.25.7-1.45 1.34-2 1.42-.51.08-1.15.11-1.85-.11-.43-.14-.98-.32-1.69-.63-2.97-1.28-4.91-4.27-5.06-4.47-.15-.2-1.21-1.61-1.21-3.07s.77-2.18 1.04-2.48c.27-.3.6-.37.8-.37s.4 0 .57.01c.18.01.43-.07.67.51.25.6.85 2.07.92 2.22.07.15.12.32.02.52-.1.2-.15.32-.3.5-.15.17-.31.39-.45.52-.15.15-.3.31-.13.6.17.3.77 1.27 1.65 2.05 1.13 1.01 2.09 1.32 2.39 1.47.3.15.47.12.64-.07.17-.2.74-.86.94-1.16.2-.3.4-.25.67-.15.27.1 1.73.82 2.03.97.3.15.5.22.57.34.07.12.07.72-.18 1.42z" />
    </svg>
  );
}

export function PortalMaintenanceScreen() {
  return (
    <div className="relative min-h-screen min-h-[100dvh] flex flex-col bg-background text-foreground overflow-x-hidden">
      {/* Subtle ambient background glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 overflow-hidden"
      >
        <div className="absolute left-1/2 top-0 h-[340px] w-[640px] -translate-x-1/2 rounded-full bg-blue-500/[0.07] blur-3xl dark:bg-blue-500/[0.12]" />
      </div>

      <div className="relative z-10 flex w-full items-center justify-end px-4 pt-4 sm:px-6 sm:pt-5">
        <ThemeToggle className="h-11 w-11 min-h-[44px] min-w-[44px] sm:h-9 sm:w-9 sm:min-h-[36px] sm:min-w-[36px] rounded-[10px] shrink-0" />
      </div>

      <main className="relative z-10 flex flex-1 items-center justify-center px-4 pb-8 pt-2 sm:px-6 sm:pb-10">
        <Card className="relative w-full max-w-xl min-w-0 overflow-hidden border-border/90 bg-card shadow-[var(--shadow-floating)] dark:border-blue-500/20">
          {/* Top accent bar */}
          <div
            aria-hidden="true"
            className="h-1.5 w-full bg-gradient-to-r from-blue-600 via-sky-500 to-indigo-600"
          />

          <CardHeader className="items-center space-y-3.5 px-5 pb-3 pt-7 text-center sm:px-9 sm:pt-8">
            <div className="flex h-14 w-14 items-center justify-center rounded-[18px] border border-warning-border bg-warning-soft text-warning-text ring-4 ring-warning-soft/75 dark:ring-warning/15 shadow-sm">
              <Wrench className="h-7 w-7 stroke-[2.2]" aria-hidden="true" />
            </div>

            <StatusBadge tone="warning" label={MAINTENANCE_COPY.badge} />

            <div className="space-y-2">
              <CardTitle className="portal-display text-2xl font-extrabold tracking-tight text-foreground sm:text-[30px] sm:leading-tight">
                {MAINTENANCE_COPY.title}
              </CardTitle>
              <CardDescription className="mx-auto max-w-md text-[14px] font-semibold leading-relaxed text-foreground/85 sm:text-[15px]">
                {MAINTENANCE_COPY.headline}
              </CardDescription>
            </div>
          </CardHeader>

          <CardContent className="space-y-6 px-5 pb-7 pt-1 sm:px-9 sm:pb-9">
            <p className="mx-auto max-w-lg text-center text-[13.5px] leading-relaxed text-muted-foreground sm:text-sm">
              {MAINTENANCE_COPY.body}
            </p>

            {/* Dedicated Colored, Bold HESDT Helpline Support Box */}
            <section
              aria-label="HESDT Helpline Support"
              className="rounded-[18px] border border-blue-200/90 bg-gradient-to-br from-blue-50 via-indigo-50/85 to-sky-50 p-4 sm:p-5 shadow-sm shadow-blue-600/5 dark:border-blue-500/35 dark:from-blue-950/60 dark:via-slate-900/95 dark:to-indigo-950/50 dark:shadow-[0_0_28px_-10px_rgba(59,130,246,0.45)]"
            >
              <div className="text-center space-y-1">
                <p className="text-xs font-extrabold uppercase tracking-[0.14em] text-blue-900 dark:text-blue-200">
                  {MAINTENANCE_COPY.signature}
                </p>
                <p className="text-sm font-bold text-slate-800 dark:text-slate-100">
                  {MAINTENANCE_COPY.helplineLabel}
                </p>
                <p className="font-mono text-[22px] sm:text-2xl font-extrabold tracking-[0.06em] text-blue-700 dark:text-sky-300 tabular-nums select-all">
                  {MAINTENANCE_COPY.helplineNumber}
                </p>
              </div>

              <div className="mt-4 grid grid-cols-2 gap-3">
                <a
                  href={MAINTENANCE_COPY.helplineTelUrl}
                  aria-label={`Call ${MAINTENANCE_COPY.helplineLabel} at ${MAINTENANCE_COPY.helplineNumber}`}
                  className="inline-flex min-h-[52px] items-center justify-center gap-2 rounded-[14px] bg-gradient-to-r from-blue-600 to-indigo-600 px-3 py-3 text-sm sm:text-[15px] font-bold text-white shadow-md shadow-blue-600/25 transition-[transform,filter,box-shadow] duration-150 hover:brightness-105 hover:shadow-lg hover:shadow-blue-600/30 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 focus-visible:ring-offset-card touch-manipulation"
                >
                  <Phone className="h-6 w-6 shrink-0 stroke-[2.25]" aria-hidden="true" />
                  <span>Call Now</span>
                </a>

                <a
                  href={MAINTENANCE_COPY.helplineWhatsappUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`Chat on WhatsApp with ${MAINTENANCE_COPY.helplineLabel} at ${MAINTENANCE_COPY.helplineNumber}`}
                  className="inline-flex min-h-[52px] items-center justify-center gap-2 rounded-[14px] bg-gradient-to-r from-[#16A34A] to-[#15803D] px-3 py-3 text-sm sm:text-[15px] font-bold text-white shadow-md shadow-emerald-600/25 transition-[transform,filter,box-shadow] duration-150 hover:brightness-105 hover:shadow-lg hover:shadow-emerald-600/30 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2 focus-visible:ring-offset-card touch-manipulation"
                >
                  <WhatsAppIcon className="h-6 w-6 shrink-0" />
                  <span>WhatsApp</span>
                </a>
              </div>
            </section>
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
