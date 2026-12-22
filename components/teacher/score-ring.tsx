"use client";

import * as React from "react";

export const ScoreRingChart = React.memo(function ScoreRingChart({
  percentage,
  label,
  sublabel,
  tone = "indigo",
  size = 168,
  strokeWidth = 14,
  onDark = false,
}: {
  percentage: number | null;
  label: string;
  sublabel?: string;
  tone?: "emerald" | "indigo" | "amber" | "rose";
  size?: number;
  strokeWidth?: number;
  onDark?: boolean;
}) {
  const [displayPct, setDisplayPct] = React.useState(0);
  const targetPct =
    percentage !== null && Number.isFinite(percentage)
      ? Math.max(0, Math.min(100, percentage))
      : 0;

  React.useEffect(() => {
    let rafId = 0;

    if (percentage === null) {
      rafId = window.requestAnimationFrame(() => setDisplayPct(0));
      return () => window.cancelAnimationFrame(rafId);
    }

    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    if (prefersReduced) {
      rafId = window.requestAnimationFrame(() => setDisplayPct(targetPct));
      return () => window.cancelAnimationFrame(rafId);
    }

    const durationMs = 900;
    const startTime = performance.now();

    const step = (now: number) => {
      const elapsed = now - startTime;
      const t = Math.min(1, elapsed / durationMs);
      // Smooth cubic ease-out clockwise animation
      const eased = 1 - Math.pow(1 - t, 3);
      setDisplayPct(targetPct * eased);
      if (t < 1) {
        rafId = window.requestAnimationFrame(step);
      } else {
        setDisplayPct(targetPct);
      }
    };

    rafId = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(rafId);
  }, [percentage, targetPct]);

  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference - (displayPct / 100) * circumference;

  const strokeColor =
    tone === "emerald"
      ? "#10b981"
      : tone === "amber"
        ? "#d97706"
        : tone === "rose"
          ? "#e11d48"
          : "#6366f1";

  const formattedDisplay =
    percentage === null
      ? "—"
      : displayPct >= targetPct - 0.05
        ? `${Number.isInteger(Math.round(targetPct * 10) / 10) ? Math.round(targetPct) : (Math.round(targetPct * 10) / 10).toFixed(1)}%`
        : `${Math.round(displayPct)}%`;

  return (
    <div
      className="relative inline-flex w-full aspect-square items-center justify-center"
      style={{ maxWidth: size }}
    >
      <svg
        viewBox={`0 0 ${size} ${size}`}
        role="img"
        aria-label={
          percentage !== null
            ? `${label}: ${Math.round(targetPct * 10) / 10}%`
            : `${label}: No Finalized Results Yet`
        }
        className="h-full w-full -rotate-90"
      >
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth={strokeWidth}
          strokeDasharray={percentage === null ? "4 5" : undefined}
          className={onDark ? "text-white/20" : "text-slate-200 dark:text-white/[0.12]"}
        />
        {percentage !== null && (
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke={strokeColor}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
          />
        )}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center px-3 text-center">
        <span
          className={`portal-display font-bold tracking-tight tabular-nums ${
            size <= 126 ? "text-xl sm:text-2xl" : "text-3xl"
          } ${onDark ? "text-white" : "text-slate-900 dark:text-white"}`}
        >
          {formattedDisplay}
        </span>
        <span
          className={`mt-0.5 text-[11px] font-semibold leading-tight ${
            onDark ? "text-indigo-100" : "text-slate-700 dark:text-slate-200"
          }`}
        >
          {label}
        </span>
        {sublabel && (
          <span
            className={`mt-0.5 text-[10px] leading-tight ${
              onDark ? "text-indigo-200/80" : "text-slate-500 dark:text-slate-400"
            }`}
          >
            {sublabel}
          </span>
        )}
      </div>
    </div>
  );
});
