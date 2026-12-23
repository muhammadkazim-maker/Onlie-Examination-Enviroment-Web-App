"use client";

import * as React from "react";
import { Award, BookOpen, GraduationCap, PenTool, ShieldCheck, Sparkles } from "lucide-react";

const SPLASH_SESSION_KEY = "hes_splash_shown";
const LINE_1 = "Welcome to";
const LINE_2 = "Hadi Education System";
const LINE_3 = "Exam Environment System";
const TOTAL_CHARS = LINE_1.length + LINE_2.length + LINE_3.length;

function removePrePaintCover() {
  if (typeof document === "undefined") return;
  document.documentElement.classList.remove("hes-splash-pending");
}

function markSplashShown() {
  try {
    window.sessionStorage.setItem(SPLASH_SESSION_KEY, "1");
  } catch {
    // Ignore restricted storage contexts
  }
}

export function AppSplashScreen() {
  // Always start null on SSR and first client render to avoid hydration mismatch.
  // The tiny <head> pre-paint class keeps the viewport Midnight Navy on eligible cold launches
  // so there is zero white flash underneath before this overlay mounts.
  const [visible, setVisible] = React.useState(false);
  const [exiting, setExiting] = React.useState(false);
  const [typedCount, setTypedCount] = React.useState(0);
  const [typingDone, setTypingDone] = React.useState(false);
  const [reducedMotion, setReducedMotion] = React.useState(false);

  const timersRef = React.useRef<number[]>([]);
  const exitedRef = React.useRef(false);

  const clearAllTimers = React.useCallback(() => {
    for (const id of timersRef.current) {
      window.clearTimeout(id);
      window.clearInterval(id);
    }
    timersRef.current = [];
  }, []);

  const triggerExit = React.useCallback(() => {
    if (exitedRef.current) return;
    exitedRef.current = true;
    clearAllTimers();
    markSplashShown();
    removePrePaintCover();
    setExiting(true);

    const unmountId = window.setTimeout(() => {
      setVisible(false);
    }, 420);
    timersRef.current.push(unmountId);
  }, [clearAllTimers]);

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

    if (isActiveExamRoute || alreadyShown) {
      removePrePaintCover();
      return;
    }

    const prefersReduced =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    let coverRafId: number | null = null;
    const activateId = window.setTimeout(() => {
      setReducedMotion(prefersReduced);
      setVisible(true);

      coverRafId = window.requestAnimationFrame(() => {
        removePrePaintCover();
      });

      if (prefersReduced) {
        setTypedCount(TOTAL_CHARS);
        setTypingDone(true);
        const quickExit = window.setTimeout(() => {
          triggerExit();
        }, 650);
        timersRef.current.push(quickExit);
        return;
      }

      // Smooth sequential typewriter timing (~2.0s typing + ~0.55s hold = ~2.55s total)
      let count = 0;
      const stepMs = 36;
      const startDelayId = window.setTimeout(() => {
        const intervalId = window.setInterval(() => {
          count += 1;
          setTypedCount(count);
          if (count >= TOTAL_CHARS) {
            window.clearInterval(intervalId);
            setTypingDone(true);
            const holdId = window.setTimeout(() => {
              triggerExit();
            }, 560);
            timersRef.current.push(holdId);
          }
        }, stepMs);
        timersRef.current.push(intervalId);
      }, 180);

      timersRef.current.push(startDelayId);
    }, 0);

    timersRef.current.push(activateId);

    // Safety hard cap so the splash can never linger
    const hardCapId = window.setTimeout(() => {
      triggerExit();
    }, 3200);
    timersRef.current.push(hardCapId);

    return () => {
      if (coverRafId !== null) {
        window.cancelAnimationFrame(coverRafId);
      }
      clearAllTimers();
      removePrePaintCover();
    };
  }, [clearAllTimers, triggerExit]);

  if (!visible) return null;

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
      role="dialog"
      aria-modal="true"
      aria-label="Hadi Education System Exam Environment launch screen"
      onClick={triggerExit}
      className={`hes-splash-overlay fixed inset-0 z-[9999] flex min-h-[100dvh] w-full cursor-pointer select-none flex-col items-center justify-between overflow-hidden px-6 pt-[calc(env(safe-area-inset-top,0px)+1.5rem)] pb-[calc(env(safe-area-inset-bottom,0px)+1.5rem)] transition-[opacity,transform] duration-[400ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
        exiting ? "pointer-events-none opacity-0 scale-[1.03]" : "opacity-100 scale-100"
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

      {/* Ambient Sky Cyan & Gold radial glows harmonizing with HES logo */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute left-1/2 top-[42%] h-[360px] w-[360px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#38BDF8]/18 blur-[90px] sm:h-[460px] sm:w-[460px]"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute left-1/2 top-[40%] h-[220px] w-[220px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#F59E0B]/14 blur-[70px] sm:h-[280px] sm:w-[280px]"
      />

      {/* Faint drifting academic & exam vector silhouettes (6%–10% opacity) */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
        <BookOpen className="hes-splash-float-1 absolute left-[8%] top-[16%] h-12 w-12 text-sky-300/[0.08] sm:h-16 sm:w-16" />
        <GraduationCap className="hes-splash-float-2 absolute right-[9%] top-[14%] h-14 w-14 text-amber-300/[0.09] sm:h-20 sm:w-20" />
        <ShieldCheck className="hes-splash-float-3 absolute left-[11%] bottom-[22%] h-12 w-12 text-blue-300/[0.08] sm:h-16 sm:w-16" />
        <PenTool className="hes-splash-float-2 absolute right-[12%] bottom-[26%] h-10 w-10 text-sky-300/[0.08] sm:h-14 sm:w-14" />
        <Award className="hes-splash-float-1 absolute right-[24%] top-[38%] hidden h-11 w-11 text-amber-200/[0.06] sm:block" />
      </div>

      {/* Top row: subtle Skip control */}
      <div className="relative z-10 flex w-full max-w-5xl items-center justify-end">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            triggerExit();
          }}
          className="rounded-full border border-white/15 bg-white/5 px-3.5 py-1.5 text-xs font-medium tracking-wide text-slate-200/85 backdrop-blur-md transition-colors hover:border-sky-300/40 hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
        >
          Skip
        </button>
      </div>

      {/* Center HES Crest + Sequential Typewriter Stack */}
      <div className="relative z-10 flex w-full max-w-xl flex-col items-center justify-center text-center">
        {/* Elevated white crest with rotating blue-to-gold halo ring */}
        <div className="hes-splash-crest relative mb-7 flex h-28 w-28 items-center justify-center sm:mb-8 sm:h-32 sm:w-32">
          <div
            aria-hidden="true"
            className="hes-splash-halo absolute -inset-2.5 rounded-full p-[2.5px] opacity-85"
            style={{
              background:
                "conic-gradient(from 0deg, #38BDF8, #2563EB, #F59E0B, #FCD34D, #38BDF8)",
              WebkitMask:
                "linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0)",
              WebkitMaskComposite: "xor",
              maskComposite: "exclude",
            }}
          />
          <div className="relative flex h-full w-full items-center justify-center overflow-hidden rounded-full bg-white p-2.5 shadow-2xl shadow-blue-500/30 ring-2 ring-amber-400/45 sm:p-3">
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
          <p className="min-h-[1.5rem] text-sm font-medium uppercase tracking-[0.22em] text-[#7DD3FC] sm:text-base">
            <span>{line1Text}</span>
            {activeLine === 1 && !reducedMotion && (
              <span
                aria-hidden="true"
                className="hes-splash-cursor ml-0.5 inline-block h-[1em] w-[2px] align-[-0.14em] bg-sky-300"
              />
            )}
          </p>

          {/* Line 2: Hadi Education System */}
          <h1
            className="portal-display min-h-[2.25rem] text-2xl font-extrabold leading-tight tracking-[-0.02em] text-white sm:min-h-[2.85rem] sm:text-4xl"
            style={{
              textShadow: "0 4px 28px rgba(56, 189, 248, 0.28)",
            }}
          >
            <span>{line2Text}</span>
            {activeLine === 2 && !reducedMotion && (
              <span
                aria-hidden="true"
                className="hes-splash-cursor ml-1 inline-block h-[0.95em] w-[3px] rounded-full align-[-0.12em] bg-amber-300"
              />
            )}
          </h1>

          {/* Line 3: Exam Environment System */}
          <p className="min-h-[1.75rem] bg-gradient-to-r from-[#7DD3FC] via-[#E0F2FE] to-[#FCD34D] bg-clip-text text-base font-semibold tracking-wide text-transparent sm:min-h-[2rem] sm:text-xl">
            <span>{line3Text}</span>
            {activeLine === 3 && !reducedMotion && (
              <span
                aria-hidden="true"
                className="hes-splash-cursor ml-0.5 inline-block h-[0.95em] w-[2px] align-[-0.12em] bg-amber-300"
              />
            )}
          </p>
        </div>

        {/* Sleek Blue-to-Gold Shimmer Progress Bar */}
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
        className={`relative z-10 flex flex-col items-center gap-2 transition-opacity duration-500 ${
          typingDone || typedCount > LINE_1.length + 4 ? "opacity-100" : "opacity-0"
        }`}
      >
        <div className="flex items-center gap-2.5">
          <span
            aria-hidden="true"
            className="h-px w-10 bg-gradient-to-r from-transparent to-amber-300/65"
          />
          <Sparkles className="h-3.5 w-3.5 text-amber-300/90" aria-hidden="true" />
          <span
            aria-hidden="true"
            className="h-px w-10 bg-gradient-to-l from-transparent to-sky-300/65"
          />
        </div>
        <p className="text-xs font-medium tracking-[0.14em] text-slate-300/90 sm:text-sm">
          by HES Development Team
        </p>
      </footer>
    </div>
  );
}
