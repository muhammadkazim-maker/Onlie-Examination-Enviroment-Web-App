"use client";

import * as React from "react";
import {
  Award,
  BookOpen,
  GraduationCap,
  PenTool,
  ShieldCheck,
  Sparkles,
} from "lucide-react";

const SPLASH_SESSION_KEY = "hes_splash_shown";
const LINE_1 = "Welcome to";
const LINE_2 = "Hadi Education System";
const LINE_3 = "Exam Environment System";
const TOTAL_CHARS = LINE_1.length + LINE_2.length + LINE_3.length;

const CREST_ENTRANCE_MS = 350;
const TYPE_STEP_MS = 36;
const HOLD_AFTER_COMPLETE_MS = 2000;
const EXIT_DURATION_MS = 450;

function markSplashDone() {
  try {
    window.sessionStorage.setItem(SPLASH_SESSION_KEY, "1");
  } catch {
    // Ignore restricted storage contexts
  }
  if (typeof document !== "undefined") {
    document.documentElement.dataset.hesSplash = "done";
    document.documentElement.style.backgroundColor = "";
  }
}

export function AppSplashScreen() {
  // Always render the overlay on SSR and initial hydration so frame 1 paints
  // Midnight Navy (#061024) immediately with zero white or underlying UI flash.
  // The synchronous <head> script sets html[data-hes-splash="active" | "done"]
  // before first paint so repeat sessions and /student/exams/* hide it at 0ms.
  const [unmounted, setUnmounted] = React.useState(false);
  const [exiting, setExiting] = React.useState(false);
  const [typedCount, setTypedCount] = React.useState(0);
  const [typingDone, setTypingDone] = React.useState(false);
  const [reducedMotion, setReducedMotion] = React.useState(false);

  const timeoutsRef = React.useRef<number[]>([]);
  const intervalsRef = React.useRef<number[]>([]);
  const exitedRef = React.useRef(false);

  const clearAllTimers = React.useCallback(() => {
    for (const id of timeoutsRef.current) {
      window.clearTimeout(id);
    }
    for (const id of intervalsRef.current) {
      window.clearInterval(id);
    }
    timeoutsRef.current = [];
    intervalsRef.current = [];
  }, []);

  const scheduleTimeout = React.useCallback((fn: () => void, ms: number) => {
    const id = window.setTimeout(fn, ms);
    timeoutsRef.current.push(id);
    return id;
  }, []);

  const triggerExit = React.useCallback(() => {
    if (exitedRef.current) return;
    exitedRef.current = true;
    setExiting(true);

    scheduleTimeout(() => {
      markSplashDone();
      setUnmounted(true);
    }, EXIT_DURATION_MS);
  }, [scheduleTimeout]);

  React.useEffect(() => {
    if (typeof window === "undefined") return;

    const pathname = window.location.pathname || "";
    const isActiveExamRoute = pathname.startsWith("/student/exams/");
    let alreadyShown = false;
    try {
      alreadyShown = window.sessionStorage.getItem(SPLASH_SESSION_KEY) === "1";
    } catch {
      alreadyShown = false;
    }

    const attrState = document.documentElement.dataset.hesSplash;
    if (isActiveExamRoute || alreadyShown || attrState === "done") {
      markSplashDone();
      scheduleTimeout(() => {
        setUnmounted(true);
      }, 0);
      return () => {
        clearAllTimers();
      };
    }

    // Ensure root attribute stays locked active while sequence plays
    document.documentElement.dataset.hesSplash = "active";
    document.documentElement.style.backgroundColor = "#061024";

    const prefersReduced =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (prefersReduced) {
      scheduleTimeout(() => {
        setReducedMotion(true);
        setTypedCount(TOTAL_CHARS);
        setTypingDone(true);

        // Hold full static splash cleanly for exactly 2000ms before fading out
        scheduleTimeout(() => {
          triggerExit();
        }, HOLD_AFTER_COMPLETE_MS);
      }, 0);

      return () => {
        clearAllTimers();
      };
    }

    // 1. Wait for crest entrance (~350ms), then type all 3 lines sequentially (~1.94s)
    // 2. Immediately reveal footer + hide blinking cursor on completion
    // 3. Hold for exactly 2000ms (2 full seconds) with ambient shimmer alive
    // 4. Exit smoothly over 450ms and unmount completely
    let count = 0;
    scheduleTimeout(() => {
      const intervalId = window.setInterval(() => {
        count += 1;
        setTypedCount(count);
        if (count >= TOTAL_CHARS) {
          window.clearInterval(intervalId);
          setTypingDone(true);

          scheduleTimeout(() => {
            triggerExit();
          }, HOLD_AFTER_COMPLETE_MS);
        }
      }, TYPE_STEP_MS);
      intervalsRef.current.push(intervalId);
    }, CREST_ENTRANCE_MS);

    return () => {
      clearAllTimers();
    };
  }, [clearAllTimers, scheduleTimeout, triggerExit]);

  if (unmounted) return null;

  const line1Text = LINE_1.slice(0, Math.min(typedCount, LINE_1.length));
  const line2Count = Math.max(0, typedCount - LINE_1.length);
  const line2Text = LINE_2.slice(0, Math.min(line2Count, LINE_2.length));
  const line3Count = Math.max(0, typedCount - LINE_1.length - LINE_2.length);
  const line3Text = LINE_3.slice(0, Math.min(line3Count, LINE_3.length));

  const activeLine =
    typedCount < LINE_1.length
      ? 1
      : typedCount < LINE_1.length + LINE_2.length
        ? 2
        : typedCount < TOTAL_CHARS
          ? 3
          : 0;

  const progressPct = Math.min(100, Math.round((typedCount / TOTAL_CHARS) * 100));

  return (
    <div
      role="status"
      aria-live="off"
      aria-label="Hadi Education System Exam Environment launch screen"
      data-exiting={exiting ? "true" : "false"}
      className={`hes-splash-root fixed inset-0 z-[99999] flex min-h-[100dvh] w-full select-none flex-col items-center justify-between overflow-hidden px-6 pt-[calc(env(safe-area-inset-top,0px)+1.5rem)] pb-[calc(env(safe-area-inset-bottom,0px)+1.5rem)] transition-[opacity,transform] duration-[450ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
        exiting ? "pointer-events-none opacity-0 scale-[1.02]" : "opacity-100 scale-100"
      }`}
      style={{
        background:
          "linear-gradient(155deg, #061024 0%, #0B1F44 50%, #0F2B5B 100%)",
      }}
    >
      {/* Subtle geometric dot-grid motif */}
      <div
        aria-hidden="true"
        className="hes-splash-grid pointer-events-none absolute inset-0"
      />

      {/* Ambient Sky Cyan & Warm Gold radial glow behind the center emblem */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute left-1/2 top-[43%] h-[360px] w-[360px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#38BDF8]/18 blur-[90px] sm:h-[460px] sm:w-[460px]"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute left-1/2 top-[41%] h-[220px] w-[220px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#F59E0B]/15 blur-[70px] sm:h-[280px] sm:w-[280px]"
      />

      {/* Faint drifting academic & exam vector silhouettes (6%–10% opacity) */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 overflow-hidden"
      >
        <BookOpen className="hes-splash-float-1 absolute left-[8%] top-[16%] h-12 w-12 text-sky-300/[0.08] sm:h-16 sm:w-16" />
        <GraduationCap className="hes-splash-float-2 absolute right-[9%] top-[14%] h-14 w-14 text-amber-300/[0.09] sm:h-20 sm:w-20" />
        <ShieldCheck className="hes-splash-float-3 absolute left-[11%] bottom-[22%] h-12 w-12 text-blue-300/[0.08] sm:h-16 sm:w-16" />
        <PenTool className="hes-splash-float-2 absolute right-[12%] bottom-[26%] h-10 w-10 text-sky-300/[0.08] sm:h-14 sm:w-14" />
        <Award className="hes-splash-float-1 absolute right-[24%] top-[38%] hidden h-11 w-11 text-amber-200/[0.06] sm:block" />
      </div>

      {/* Top safe spacer to keep emblem centered symmetrically (no Skip button) */}
      <div aria-hidden="true" className="h-4 w-full" />

      {/* Center HES Pure-White Circular Crest + Sequential Typewriter Stack */}
      <div className="relative z-10 flex w-full max-w-xl flex-col items-center justify-center text-center">
        <div className="hes-splash-crest relative mb-7 flex h-28 w-28 items-center justify-center sm:mb-8 sm:h-32 sm:w-32">
          <div
            aria-hidden="true"
            className="hes-splash-halo absolute -inset-2.5 rounded-full p-[2.5px] opacity-90"
            style={{
              background:
                "conic-gradient(from 0deg, #38BDF8, #2563EB, #F59E0B, #FCD34D, #38BDF8)",
              WebkitMask:
                "linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0)",
              WebkitMaskComposite: "xor",
              maskComposite: "exclude",
            }}
          />
          <div className="relative flex h-full w-full items-center justify-center overflow-hidden rounded-full bg-white p-2.5 shadow-2xl shadow-blue-500/30 ring-2 ring-amber-400/50 sm:p-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/assets/exam-logo.jpg"
              alt="Hadi Education System emblem"
              width={112}
              height={112}
              className="h-full w-full rounded-full object-contain"
            />
          </div>
        </div>

        {/* Sequential Typewriter Copy */}
        <div className="flex min-h-[124px] w-full flex-col items-center justify-start gap-2 sm:min-h-[144px] sm:gap-2.5">
          {/* Line 1: Welcome to */}
          <p className="min-h-[1.5rem] text-sm font-medium tracking-wide text-[#7DD3FC] sm:text-base">
            <span>{line1Text}</span>
            {activeLine === 1 && !reducedMotion && !typingDone && (
              <span
                aria-hidden="true"
                className="hes-splash-cursor ml-0.5 inline-block h-[1em] w-[2px] align-[-0.14em] bg-sky-300"
              />
            )}
          </p>

          {/* Line 2: Hadi Education System */}
          <h1
            className="portal-display min-h-[2.25rem] text-2xl font-extrabold leading-tight tracking-[-0.02em] text-[#FFFFFF] sm:min-h-[2.85rem] sm:text-4xl"
            style={{
              textShadow: "0 4px 28px rgba(56, 189, 248, 0.3)",
            }}
          >
            <span>{line2Text}</span>
            {activeLine === 2 && !reducedMotion && !typingDone && (
              <span
                aria-hidden="true"
                className="hes-splash-cursor ml-1 inline-block h-[0.95em] w-[3px] rounded-full align-[-0.12em] bg-amber-300"
              />
            )}
          </h1>

          {/* Line 3: Exam Environment System (Sky-to-Gold gradient) */}
          <p className="min-h-[1.75rem] bg-gradient-to-r from-[#7DD3FC] via-[#E0F2FE] to-[#FCD34D] bg-clip-text text-base font-semibold tracking-wide text-transparent sm:min-h-[2rem] sm:text-xl">
            <span>{line3Text}</span>
            {activeLine === 3 && !reducedMotion && !typingDone && (
              <span
                aria-hidden="true"
                className="hes-splash-cursor ml-0.5 inline-block h-[0.95em] w-[2px] align-[-0.12em] bg-amber-300"
              />
            )}
          </p>
        </div>

        {/* Sleek Blue-to-Gold Ambient Shimmer Progress Bar */}
        <div
          aria-hidden="true"
          className="relative mt-6 h-1 w-48 overflow-hidden rounded-full bg-white/12 sm:mt-7 sm:w-56"
        >
          <div
            className="hes-splash-shimmer h-full rounded-full transition-[width] duration-150 ease-out"
            style={{
              width: `${progressPct}%`,
              background:
                "linear-gradient(90deg, #2563EB 0%, #38BDF8 45%, #F59E0B 80%, #FCD34D 100%)",
            }}
          />
        </div>
      </div>

      {/* Bottom Credit Footer */}
      <footer
        className={`relative z-10 flex flex-col items-center gap-2 transition-opacity duration-300 ${
          typingDone ? "opacity-100" : "opacity-0"
        }`}
      >
        <div className="flex items-center gap-2.5">
          <span
            aria-hidden="true"
            className="h-px w-10 bg-gradient-to-r from-transparent to-amber-300/70"
          />
          <Sparkles className="h-3.5 w-3.5 text-amber-300/90" aria-hidden="true" />
          <span
            aria-hidden="true"
            className="h-px w-10 bg-gradient-to-l from-transparent to-sky-300/70"
          />
        </div>
        <p className="text-xs font-medium tracking-wider text-slate-200/90 sm:text-sm">
          by HES Development Team
        </p>
      </footer>
    </div>
  );
}
