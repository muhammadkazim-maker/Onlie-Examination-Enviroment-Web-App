"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Bookmark,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  CloudOff,
  Eye,
  Flag,
  Grid,
  Loader2,
  Lock,
  MapPin,
  Maximize2,
  Mic,
  Radio,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  UserCheck,
  Users,
  WifiOff,
  X,
  XCircle,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useLiveKitPublisher } from "@/hooks/use-livekit-publisher";
import { useProctoring } from "@/hooks/use-proctoring";
import {
  dismissTeacherWarning,
  finalizeAttempt,
  flushExamOfflineQueue,
  subscribeAttempt,
  syncAttemptProgress,
} from "@/lib/firebase-db";
import { isMobileBrowser } from "@/lib/proctoring/media";
import {
  clearOfflineQueue,
  enqueueOfflineMutation,
  readOfflineQueue,
} from "@/lib/resilient-network";
import { formatDuration, generateId, toEpochMs } from "@/lib/utils";
import {
  clearExamSessionState,
  isAttemptTerminated,
  type AttemptStatus,
  type BaselineLocation,
  type ExamAttempt,
  type ExamDoc,
  type ExamQuestion,
  type UserProfile,
  type ViolationLogEntry,
} from "@/types/exam";

interface SecureExamRoomProps {
  exam: ExamDoc;
  student: UserProfile;
  initialAttempt: ExamAttempt;
  stream: MediaStream;
  audioContext?: AudioContext | null;
  initialBaselineLocation?: BaselineLocation | null;
  initialLocationDenied?: boolean;
  fullscreenSupported: boolean;
  onRetake?: () => void;
}

interface LocalExamBackup {
  answers: Record<string, number>;
  currentIndex: number;
  markedForReview: string[];
  remainingSec: number;
  strikes: number;
  faceStrikes: number;
  audioStrikes: number;
  deviceStrikes: number;
  locationStrikes: number;
  identityStrikes: number;
  updatedAt: number;
}

const OPTION_LETTERS = ["A", "B", "C", "D", "E", "F"];
const DEBOUNCED_SYNC_MS = 12_000;
const HEARTBEAT_INTERVAL_MS = 15_000;

function readLocalBackup(
  primaryKey: string,
  legacyKey?: string
): LocalExamBackup | null {
  if (typeof window === "undefined") return null;
  const keysToTry = legacyKey ? [primaryKey, legacyKey] : [primaryKey];
  for (const key of keysToTry) {
    try {
      const raw = window.localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as Partial<LocalExamBackup>;
      if (!parsed || typeof parsed !== "object") continue;
      const restored: LocalExamBackup = {
        answers:
          parsed.answers && typeof parsed.answers === "object"
            ? parsed.answers
            : {},
        currentIndex:
          typeof parsed.currentIndex === "number" && parsed.currentIndex >= 0
            ? parsed.currentIndex
            : 0,
        markedForReview: Array.isArray(parsed.markedForReview)
          ? parsed.markedForReview.filter(
              (x): x is string => typeof x === "string"
            )
          : [],
        remainingSec:
          typeof parsed.remainingSec === "number" && parsed.remainingSec >= 0
            ? parsed.remainingSec
            : -1,
        strikes:
          typeof parsed.strikes === "number" && parsed.strikes >= 0
            ? parsed.strikes
            : 0,
        faceStrikes:
          typeof parsed.faceStrikes === "number" && parsed.faceStrikes >= 0
            ? parsed.faceStrikes
            : 0,
        audioStrikes:
          typeof parsed.audioStrikes === "number" && parsed.audioStrikes >= 0
            ? parsed.audioStrikes
            : 0,
        deviceStrikes:
          typeof parsed.deviceStrikes === "number" && parsed.deviceStrikes >= 0
            ? parsed.deviceStrikes
            : 0,
        locationStrikes:
          typeof parsed.locationStrikes === "number" &&
          parsed.locationStrikes >= 0
            ? parsed.locationStrikes
            : 0,
        identityStrikes:
          typeof parsed.identityStrikes === "number" &&
          parsed.identityStrikes >= 0
            ? parsed.identityStrikes
            : 0,
        updatedAt:
          typeof parsed.updatedAt === "number" ? parsed.updatedAt : Date.now(),
      };
      return restored;
    } catch {
      // Try next fallback key
    }
  }
  return null;
}

function writeLocalBackup(key: string, payload: LocalExamBackup): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or private-browsing restrictions
  }
}

function clearLocalBackup(primaryKey: string, legacyKey?: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(primaryKey);
    if (legacyKey) {
      window.localStorage.removeItem(legacyKey);
    }
  } catch {
    // Ignore storage access errors
  }
}

/**
 * Updates live audio level bar & pulse dot directly in the DOM so audio telemetry
 * never causes parent React component re-renders.
 */
const HeaderMicStatusDot = React.memo(function HeaderMicStatusDot({
  subscribeMicLevel,
  active,
}: {
  subscribeMicLevel: (cb: (level: number) => void) => () => void;
  active: boolean;
}) {
  const dotRef = React.useRef<HTMLSpanElement | null>(null);

  React.useEffect(() => {
    if (!active) return;
    return subscribeMicLevel((level) => {
      const el = dotRef.current;
      if (!el) return;
      if (level > 15) {
        el.classList.add("animate-ping", "bg-emerald-300");
        el.classList.remove("bg-emerald-400");
      } else {
        el.classList.remove("animate-ping", "bg-emerald-300");
        el.classList.add("bg-emerald-400");
      }
    });
  }, [active, subscribeMicLevel]);

  return (
    <span
      ref={dotRef}
      className={`h-2 w-2 rounded-full ${active ? "bg-emerald-400" : "bg-red-400"}`}
    />
  );
});

const HeaderMicLevelBar = React.memo(function HeaderMicLevelBar({
  subscribeMicLevel,
}: {
  subscribeMicLevel: (cb: (level: number) => void) => () => void;
}) {
  const barRef = React.useRef<HTMLSpanElement | null>(null);

  React.useEffect(() => {
    return subscribeMicLevel((level) => {
      if (barRef.current) {
        barRef.current.style.width = `${Math.min(100, Math.max(0, level))}%`;
      }
    });
  }, [subscribeMicLevel]);

  return (
    <span
      aria-hidden="true"
      className="hidden h-1.5 w-6 overflow-hidden rounded-full bg-emerald-950/30 sm:inline-block"
    >
      <span
        ref={barRef}
        className="block h-full rounded-full bg-emerald-400 transition-[width] duration-100"
        style={{ width: "0%" }}
      />
    </span>
  );
});

const SidebarMicMeter = React.memo(function SidebarMicMeter({
  subscribeMicLevel,
}: {
  subscribeMicLevel: (cb: (level: number) => void) => () => void;
}) {
  const labelRef = React.useRef<HTMLSpanElement | null>(null);
  const fillRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    return subscribeMicLevel((level) => {
      const clamped = Math.min(100, Math.max(0, level));
      if (labelRef.current) {
        labelRef.current.textContent = `${clamped}%`;
      }
      if (fillRef.current) {
        fillRef.current.style.width = `${clamped}%`;
      }
    });
  }, [subscribeMicLevel]);

  return (
    <div className="space-y-1.5 rounded-xl bg-slate-50 p-2.5 dark:bg-slate-950">
      <div className="flex items-center justify-between text-slate-500">
        <span className="flex items-center gap-1.5">
          <Mic className="h-3.5 w-3.5 text-emerald-500" />
          Always-On Mic VAD
        </span>
        <span ref={labelRef} className="font-mono">
          0%
        </span>
      </div>
      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
        <div
          ref={fillRef}
          className="h-full rounded-full bg-emerald-500 transition-[width] duration-100"
          style={{ width: "0%" }}
        />
      </div>
    </div>
  );
});

const IdentityMatchPercentText = React.memo(function IdentityMatchPercentText({
  subscribeIdentityMatch,
}: {
  subscribeIdentityMatch: (cb: (pct: number) => void) => () => void;
}) {
  const spanRef = React.useRef<HTMLSpanElement | null>(null);

  React.useEffect(() => {
    return subscribeIdentityMatch((pct) => {
      if (spanRef.current) {
        spanRef.current.textContent = `${pct}%`;
      }
    });
  }, [subscribeIdentityMatch]);

  return <span ref={spanRef}>100%</span>;
});

function computeRemainingSecFromStart(
  startedAtMs: number,
  durationMinutes: number,
  backupRemainingSec: number | null
): number {
  const endMs = startedAtMs + durationMinutes * 60_000;
  const serverLeft = Math.max(0, Math.floor((endMs - Date.now()) / 1000));
  if (
    typeof backupRemainingSec === "number" &&
    backupRemainingSec > 0 &&
    backupRemainingSec < serverLeft
  ) {
    return backupRemainingSec;
  }
  return serverLeft;
}

interface ExamTimerProps {
  startedAtMs: number;
  durationMinutes: number;
  initialBackupRemainingSec: number | null;
  paused: boolean;
  variant: "mobile" | "desktop";
  isPrimary?: boolean;
  onTickRemainingSec?: (left: number) => void;
  onFiveSecondPersist?: (left: number) => void;
  onExpire?: () => void;
}

/**
 * Fully isolated countdown timer (`React.memo`).
 * Owns its own 1-second state so ticking never re-renders the exam page,
 * question card, option buttons, or webcam elements.
 */
const ExamTimer = React.memo(function ExamTimer({
  startedAtMs,
  durationMinutes,
  initialBackupRemainingSec,
  paused,
  variant,
  isPrimary = false,
  onTickRemainingSec,
  onFiveSecondPersist,
  onExpire,
}: ExamTimerProps) {
  const [remainingSeconds, setRemainingSeconds] = React.useState<number>(() =>
    computeRemainingSecFromStart(
      startedAtMs,
      durationMinutes,
      initialBackupRemainingSec
    )
  );

  const onTickRef = React.useRef(onTickRemainingSec);
  const onPersistRef = React.useRef(onFiveSecondPersist);
  const onExpireRef = React.useRef(onExpire);

  React.useEffect(() => {
    onTickRef.current = onTickRemainingSec;
  }, [onTickRemainingSec]);
  React.useEffect(() => {
    onPersistRef.current = onFiveSecondPersist;
  }, [onFiveSecondPersist]);
  React.useEffect(() => {
    onExpireRef.current = onExpire;
  }, [onExpire]);

  React.useEffect(() => {
    if (paused) return;
    const initialLeft = computeRemainingSecFromStart(
      startedAtMs,
      durationMinutes,
      initialBackupRemainingSec
    );
    const targetEndMs = Date.now() + initialLeft * 1000;
    let tickCount = 0;

    if (isPrimary) {
      onTickRef.current?.(initialLeft);
    }

    const interval = window.setInterval(() => {
      const left = Math.max(0, Math.floor((targetEndMs - Date.now()) / 1000));
      setRemainingSeconds(left);
      tickCount += 1;

      if (isPrimary) {
        onTickRef.current?.(left);
        if (tickCount % 5 === 0 || left === 0) {
          onPersistRef.current?.(left);
        }
        if (left === 0) {
          window.clearInterval(interval);
          onExpireRef.current?.();
        }
      } else if (left === 0) {
        window.clearInterval(interval);
      }
    }, 1000);

    return () => window.clearInterval(interval);
  }, [
    durationMinutes,
    initialBackupRemainingSec,
    isPrimary,
    paused,
    startedAtMs,
  ]);

  const urgent = remainingSeconds <= 120;
  if (variant === "mobile") {
    return (
      <div
        className={`flex items-center gap-1 rounded-xl px-2.5 py-1.5 font-mono text-xs font-bold ${
          urgent
            ? "bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300"
            : "bg-slate-100 text-slate-900 dark:bg-slate-800 dark:text-slate-100"
        }`}
      >
        <Clock className="h-3.5 w-3.5" />
        {formatDuration(remainingSeconds)}
      </div>
    );
  }

  return (
    <div
      className={`hidden md:flex items-center gap-1.5 rounded-xl px-3 py-1.5 font-mono text-sm font-bold ${
        urgent
          ? "bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300"
          : "bg-slate-100 text-slate-900 dark:bg-slate-800 dark:text-slate-100"
      }`}
    >
      <Clock className="h-3.5 w-3.5" />
      {formatDuration(remainingSeconds)}
    </div>
  );
});

const ExamVideoPreview = React.memo(function ExamVideoPreview({
  videoRef,
  gazeOk,
}: {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  gazeOk: boolean;
}) {
  return (
    <div className="relative h-10 w-13 shrink-0 overflow-hidden rounded-lg border border-slate-300 bg-slate-950 sm:h-11 sm:w-14 dark:border-slate-700">
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        disablePictureInPicture
        controlsList="nodownload nofullscreen noremoteplayback"
        onContextMenu={(e) => e.preventDefault()}
        className="h-full w-full -scale-x-100 object-cover"
      />
      <span
        className={`absolute right-1 top-1 h-2 w-2 rounded-full ${
          gazeOk ? "bg-emerald-400" : "bg-red-500 animate-ping"
        }`}
      />
    </div>
  );
});

const WATERMARK_TILE_INDICES = Array.from({ length: 28 }, (_, i) => i);

function formatLiveHHMM(date = new Date()): string {
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

/**
 * LAYER 1 & LAYER 4:
 * 1. Pre-Mounted Zero-Latency DOM-Ref Blackout Curtain (`position: fixed; inset: 0; z-index: 99999; background: #020617; display: none;`)
 * 2. Subtle Tiled Forensic Student Watermark (`z-index: 40; opacity: 0.08; pointer-events: none;`)
 *    that shifts `transform: translate(...)` every 30 seconds strictly via a DOM ref (zero React re-renders).
 * 3. Anti-Tampering `MutationObserver` Watchdog that immediately self-heals & logs `tampering_detected`
 *    if DevTools or an extension removes, hides, or alters the watermark or blackout curtain nodes.
 */
const ForensicWatermarkAndBlackoutShield = React.memo(
  function ForensicWatermarkAndBlackoutShield({
    hostContainerRef,
    blackoutRef,
    isInternalOverlayUpdateRef,
    isBlackoutActiveRef,
    studentName,
    studentIdentifier,
    shortExamId,
    onTamperingDetected,
  }: {
    hostContainerRef: React.RefObject<HTMLDivElement | null>;
    blackoutRef: React.RefObject<HTMLDivElement | null>;
    isInternalOverlayUpdateRef: React.MutableRefObject<boolean>;
    isBlackoutActiveRef: React.MutableRefObject<boolean>;
    studentName: string;
    studentIdentifier: string;
    shortExamId: string;
    onTamperingDetected: (detail: string) => void;
  }) {
    const watermarkRootRef = React.useRef<HTMLDivElement | null>(null);
    const watermarkShiftRef = React.useRef<HTMLDivElement | null>(null);
    const isRestoringRef = React.useRef(false);
    const onTamperingRef = React.useRef(onTamperingDetected);

    React.useEffect(() => {
      onTamperingRef.current = onTamperingDetected;
    }, [onTamperingDetected]);

    const [initialHHMM] = React.useState(() => formatLiveHHMM());

    const markInternalUpdate = React.useCallback(() => {
      isInternalOverlayUpdateRef.current = true;
      const clearFlag = () => {
        isInternalOverlayUpdateRef.current = false;
      };
      if (
        typeof window !== "undefined" &&
        typeof window.requestAnimationFrame === "function"
      ) {
        window.requestAnimationFrame(clearFlag);
      } else {
        setTimeout(clearFlag, 0);
      }
    }, [isInternalOverlayUpdateRef]);

    // Shift watermark position via DOM ref every 30 seconds & update live HH:MM stamp (zero React re-renders)
    React.useEffect(() => {
      let stepIdx = 0;
      const offsets: Array<[number, number]> = [
        [0, 0],
        [18, -12],
        [-16, 14],
        [12, 16],
        [-14, -10],
        [22, 8],
      ];

      const updateWatermarkDom = () => {
        try {
          markInternalUpdate();
          stepIdx = (stepIdx + 1) % offsets.length;
          const [dx, dy] = offsets[stepIdx];
          if (watermarkShiftRef.current) {
            watermarkShiftRef.current.style.transform = `translate3d(${dx}px, ${dy}px, 0) rotate(-22deg)`;
          }
          const hhmm = formatLiveHHMM();
          const root = watermarkRootRef.current;
          if (root) {
            const clockNodes = root.querySelectorAll(
              '[data-sentinel-wm-clock="true"]'
            );
            clockNodes.forEach((node) => {
              if (node.textContent !== hhmm) {
                node.textContent = hhmm;
              }
            });
          }
        } catch {
          // Never crash exam on DOM watermark shift
        }
      };

      const intervalId = window.setInterval(updateWatermarkDom, 30_000);
      return () => window.clearInterval(intervalId);
    }, [markInternalUpdate]);

    // Anti-Tampering MutationObserver Watchdog (strictly scoped to watermark & blackout nodes only; ignores internal updates & browser extensions)
    React.useEffect(() => {
      if (typeof MutationObserver === "undefined") return;
      const host = hostContainerRef.current;
      if (!host) return;

      const enforceSecurityOverlayIntegrity = () => {
        if (isRestoringRef.current || isInternalOverlayUpdateRef.current) {
          return;
        }
        try {
          const wm = watermarkRootRef.current;
          const bo = blackoutRef.current;
          let tamperedReason: string | null = null;
          const bodyContainsHost =
            typeof document !== "undefined" &&
            document.body &&
            document.body.contains(host);

          if (wm && bodyContainsHost) {
            if (!document.body.contains(wm)) {
              tamperedReason =
                "Security overlay tampering detected (forensic watermark node removed from DOM)";
            } else {
              const cs = window.getComputedStyle(wm);
              const opacityVal = Number.parseFloat(cs.opacity || "0.08");
              if (
                wm.hidden ||
                cs.display === "none" ||
                cs.visibility === "hidden" ||
                (Number.isFinite(opacityVal) && opacityVal < 0.02)
              ) {
                tamperedReason =
                  "Security overlay tampering detected (forensic watermark hidden or opacity zeroed)";
              }
            }
          }

          if (bo && bodyContainsHost) {
            if (!document.body.contains(bo)) {
              tamperedReason =
                "Security overlay tampering detected (screen blackout shield removed from DOM)";
            } else {
              const cs = window.getComputedStyle(bo);
              const opacityVal = Number.parseFloat(cs.opacity || "1");
              if (
                bo.hidden ||
                cs.visibility === "hidden" ||
                (Number.isFinite(opacityVal) && opacityVal < 0.02) ||
                (isBlackoutActiveRef.current && cs.display === "none")
              ) {
                tamperedReason =
                  "Security overlay tampering detected (screen blackout shield hidden or disabled)";
              }
            }
          }

          if (tamperedReason) {
            isRestoringRef.current = true;
            markInternalUpdate();
            if (wm) {
              if (!document.body.contains(wm) && bodyContainsHost) {
                host.appendChild(wm);
              }
              wm.hidden = false;
              wm.style.position = "fixed";
              wm.style.inset = "0";
              wm.style.zIndex = "40";
              wm.style.pointerEvents = "none";
              wm.style.display = "block";
              wm.style.visibility = "visible";
              wm.style.opacity = "0.08";
            }
            if (bo) {
              if (!document.body.contains(bo) && bodyContainsHost) {
                host.appendChild(bo);
              }
              bo.hidden = false;
              bo.style.position = "fixed";
              bo.style.inset = "0";
              bo.style.zIndex = "99999";
              bo.style.backgroundColor = "#020617";
              bo.style.visibility = "visible";
              bo.style.opacity = "1";
              bo.style.display = "flex";
              isBlackoutActiveRef.current = true;
            }

            onTamperingRef.current(tamperedReason);
            window.setTimeout(() => {
              isRestoringRef.current = false;
            }, 150);
          }
        } catch {
          isRestoringRef.current = false;
        }
      };

      const observer = new MutationObserver((mutations) => {
        if (isInternalOverlayUpdateRef.current || isRestoringRef.current) {
          return;
        }
        const wm = watermarkRootRef.current;
        const wmShift = watermarkShiftRef.current;
        const bo = blackoutRef.current;

        // Ignore all unrelated DOM mutations from React re-renders or browser extensions (Grammarly, Dark Reader, translators, password managers)
        let touchesProtectedNode = false;
        for (let i = 0; i < mutations.length; i += 1) {
          const m = mutations[i];
          if (m.type === "attributes") {
            if (
              m.target === wm ||
              m.target === wmShift ||
              m.target === bo
            ) {
              touchesProtectedNode = true;
              break;
            }
          } else if (m.type === "childList" && m.removedNodes.length > 0) {
            for (let j = 0; j < m.removedNodes.length; j += 1) {
              const removed = m.removedNodes[j];
              if (
                removed === wm ||
                removed === wmShift ||
                removed === bo ||
                (removed instanceof Element &&
                  ((wm && removed.contains(wm)) ||
                    (bo && removed.contains(bo))))
              ) {
                touchesProtectedNode = true;
                break;
              }
            }
            if (touchesProtectedNode) break;
          }
        }

        if (touchesProtectedNode) {
          enforceSecurityOverlayIntegrity();
        }
      });

      try {
        observer.observe(host, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["style", "class", "hidden"],
        });
      } catch {
        // Fallback if MutationObserver fails on older browsers
      }

      return () => {
        try {
          observer.disconnect();
        } catch {
          // Ignore disconnect errors
        }
      };
    }, [
      blackoutRef,
      hostContainerRef,
      isBlackoutActiveRef,
      isInternalOverlayUpdateRef,
      markInternalUpdate,
    ]);

    const stampPrefix = `${studentName} • ${studentIdentifier} • EXAM-${shortExamId} • `;

    return (
      <>
        {/* LAYER 1: Pre-Mounted Zero-Latency DOM-Ref Blackout Curtain (< 1ms direct display flip) */}
        <div
          ref={blackoutRef}
          data-sentinel-blackout="true"
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 99999,
            backgroundColor: "#020617",
            display: "none",
            alignItems: "center",
            justifyContent: "center",
            padding: "1.5rem",
          }}
          className="select-none text-center text-white"
        >
          <div className="max-w-md space-y-3 rounded-2xl border border-red-500/60 bg-slate-900/95 p-6 shadow-2xl">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-red-500/20 text-red-400 ring-1 ring-red-500/40">
              <ShieldAlert className="h-8 w-8" />
            </div>
            <p className="text-lg font-extrabold tracking-tight text-white">
              Protected Exam Content — Screen Capture Blocked
            </p>
            <p className="text-xs leading-relaxed text-slate-300">
              Screenshots, screen recording, snipping tools, printing, and OS
              capture overlays are strictly prohibited during SentinelExam and
              are logged immediately to the Proctor War Room.
            </p>
          </div>
        </div>

        {/* LAYER 4: Subtle Tiled Diagonal Forensic Watermark (z-index: 40, opacity: 0.08, pointer-events: none) */}
        <div
          ref={watermarkRootRef}
          data-sentinel-watermark="true"
          aria-hidden="true"
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 40,
            pointerEvents: "none",
            overflow: "hidden",
            opacity: 0.08,
            userSelect: "none",
          }}
        >
          <div
            ref={watermarkShiftRef}
            style={{
              position: "absolute",
              inset: "-35%",
              display: "grid",
              gridTemplateColumns: "repeat(4, minmax(260px, 1fr))",
              gap: "4.25rem 2.75rem",
              alignContent: "space-around",
              justifyItems: "center",
              transform: "translate3d(0px, 0px, 0) rotate(-22deg)",
              transition: "transform 600ms ease-out",
            }}
          >
            {WATERMARK_TILE_INDICES.map((idx) => (
              <div
                key={idx}
                className="whitespace-nowrap font-mono text-xs font-bold tracking-wider text-slate-900 dark:text-slate-100"
              >
                <span>{stampPrefix}</span>
                <span data-sentinel-wm-clock="true">{initialHHMM}</span>
              </div>
            ))}
          </div>
        </div>
      </>
    );
  }
);

const BackgroundReminderCountdownBadge = React.memo(
  function BackgroundReminderCountdownBadge({
    subscribeBackgroundCountdown,
  }: {
    subscribeBackgroundCountdown: (
      cb: (remainingSec: number | null) => void
    ) => () => void;
  }) {
    const spanRef = React.useRef<HTMLSpanElement | null>(null);

    React.useEffect(() => {
      return subscribeBackgroundCountdown((sec) => {
        if (!spanRef.current) return;
        if (sec === null) {
          spanRef.current.textContent = "Pre-Warning • 0 Strikes Logged";
        } else {
          spanRef.current.textContent = `Return within ${sec}s • 0 Strikes Logged`;
        }
      });
    }, [subscribeBackgroundCountdown]);

    return (
      <span
        ref={spanRef}
        className="rounded-md bg-amber-200/80 px-2 py-0.5 font-mono text-[11px] font-bold text-amber-900 dark:bg-amber-900/70 dark:text-amber-200"
      >
        Return within 3s • 0 Strikes Logged
      </span>
    );
  }
);

const ProctoringStatusBar = React.memo(function ProctoringStatusBar({
  visionStatus,
  activeFaceStrikes,
  micStatus,
  speechSupported,
  speechGuardStatus,
  contextKeywordCount,
  hasSpokenAlert,
  activeAudioStrikes,
  deviceDetectorStatus,
  hasScreenShieldAlert,
  activeDeviceStrikes,
  locationStatus,
  hasLocationAlert,
  activeLocationStrikes,
  identityGuardStatus,
  liveFaceCount,
  activeIdentityStrikes,
  effectiveMaxStrikes,
  subscribeMicLevel,
  subscribeIdentityMatch,
  startedAtMs,
  durationMinutes,
  initialBackupRemainingSec,
  timerPaused,
  onTickRemainingSec,
  onFiveSecondPersist,
  onTimerExpire,
  onReArmAudioGuard,
}: {
  visionStatus: "loading" | "active" | "error";
  activeFaceStrikes: number;
  micStatus: string;
  speechSupported: boolean;
  speechGuardStatus: string;
  contextKeywordCount: number;
  hasSpokenAlert: boolean;
  activeAudioStrikes: number;
  deviceDetectorStatus: "loading" | "active" | "error";
  hasScreenShieldAlert: boolean;
  activeDeviceStrikes: number;
  locationStatus: "calibrating" | "locked";
  hasLocationAlert: boolean;
  activeLocationStrikes: number;
  identityGuardStatus: "verified" | "multiple_people" | "mismatch" | "unverified";
  liveFaceCount: number;
  activeIdentityStrikes: number;
  effectiveMaxStrikes: number;
  subscribeMicLevel: (cb: (level: number) => void) => () => void;
  subscribeIdentityMatch: (cb: (pct: number) => void) => () => void;
  startedAtMs: number;
  durationMinutes: number;
  initialBackupRemainingSec: number | null;
  timerPaused: boolean;
  onTickRemainingSec: (left: number) => void;
  onFiveSecondPersist: (left: number) => void;
  onTimerExpire: () => void;
  onReArmAudioGuard?: () => void;
}) {
  return (
    <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 md:flex-wrap md:justify-end md:overflow-visible md:pb-0">
      <Badge
        variant={
          visionStatus === "error"
            ? "destructive"
            : visionStatus === "loading"
              ? "secondary"
              : activeFaceStrikes >= 2
                ? "destructive"
                : activeFaceStrikes > 0
                  ? "warning"
                  : "success"
        }
        className="shrink-0 gap-1.5 whitespace-nowrap"
      >
        {visionStatus === "active" && (
          <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
        )}
        {visionStatus === "loading" && (
          <Loader2 className="h-3 w-3 animate-spin" />
        )}
        {visionStatus === "error" ? (
          <span>AI Proctoring Error</span>
        ) : visionStatus === "loading" ? (
          <span>
            AI Loading... | Face: {activeFaceStrikes}/3
          </span>
        ) : (
          <span>
            <span className="hidden lg:inline">AI Proctoring Active | </span>
            Face: {activeFaceStrikes}/3
          </span>
        )}
      </Badge>

      <Badge
        variant={
          micStatus !== "active" || hasSpokenAlert
            ? "destructive"
            : activeAudioStrikes >= effectiveMaxStrikes - 1
              ? "destructive"
              : activeAudioStrikes > 0 || speechGuardStatus === "error"
                ? "warning"
                : "success"
        }
        onClick={onReArmAudioGuard}
        className="shrink-0 cursor-pointer gap-1.5 whitespace-nowrap"
        title={`Tap to ensure microphone & speech guard remain active (${contextKeywordCount} active question keywords)`}
      >
        <HeaderMicStatusDot
          subscribeMicLevel={subscribeMicLevel}
          active={micStatus === "active"}
        />
        {micStatus !== "active" ? (
          <span className="inline-flex items-center gap-1.5">
            <span>Audio Guard: Mic Blocked / Inactive</span>
            <span className="rounded bg-white/20 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
              Enable Mic
            </span>
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5">
            <span className="hidden sm:inline">
              {isMobileBrowser() ||
              !speechSupported ||
              speechGuardStatus === "unsupported" ||
              speechGuardStatus === "mic_active_fallback"
                ? "Audio Guard: Listening (AI Audio) |"
                : speechGuardStatus === "error"
                  ? "Audio Guard: Mic Blocked / Inactive (Enable Mic) |"
                  : "Audio Guard: Listening (Live Speech) |"}
            </span>
            Audio: {activeAudioStrikes}/{effectiveMaxStrikes}
            <HeaderMicLevelBar subscribeMicLevel={subscribeMicLevel} />
          </span>
        )}
      </Badge>

      <Badge
        variant={
          hasScreenShieldAlert
            ? "destructive"
            : deviceDetectorStatus === "error"
              ? "destructive"
              : deviceDetectorStatus === "loading"
                ? "secondary"
                : activeDeviceStrikes >= 2
                  ? "destructive"
                  : activeDeviceStrikes > 0
                    ? "warning"
                    : "success"
        }
        className="shrink-0 gap-1.5 whitespace-nowrap"
      >
        {deviceDetectorStatus === "loading" ? (
          <Loader2 className="h-3 w-3 animate-spin" />
        ) : (
          <Smartphone className="h-3 w-3" />
        )}
        <span>
          <span className="hidden sm:inline">Screen Shield: Active | </span>
          Device: {activeDeviceStrikes}/3
        </span>
      </Badge>

      <Badge
        variant={
          hasLocationAlert
            ? "destructive"
            : activeLocationStrikes >= 2
              ? "destructive"
              : activeLocationStrikes > 0
                ? "warning"
                : "success"
        }
        className="shrink-0 gap-1.5 whitespace-nowrap"
      >
        {locationStatus === "calibrating" ? (
          <Loader2 className="h-3 w-3 animate-spin" />
        ) : (
          <MapPin className="h-3 w-3" />
        )}
        <span>
          <span className="hidden sm:inline">
            {locationStatus === "calibrating"
              ? "Location Guard: Calibrating... | "
              : "Location Guard: Active | "}
          </span>
          Location: {activeLocationStrikes}/3
        </span>
      </Badge>

      <Badge
        variant={
          identityGuardStatus === "multiple_people" ||
          identityGuardStatus === "mismatch" ||
          activeIdentityStrikes >= 2
            ? "destructive"
            : activeIdentityStrikes > 0
              ? "warning"
              : "success"
        }
        className="shrink-0 gap-1.5 whitespace-nowrap"
      >
        {identityGuardStatus === "multiple_people" ? (
          <Users className="h-3 w-3" />
        ) : (
          <UserCheck className="h-3 w-3" />
        )}
        <span>
          Faces: {liveFaceCount} |{" "}
          {identityGuardStatus === "multiple_people" ? (
            "MULTIPLE PEOPLE!"
          ) : identityGuardStatus === "mismatch" ? (
            <>
              Identity: Mismatch (
              <IdentityMatchPercentText
                subscribeIdentityMatch={subscribeIdentityMatch}
              />
              )
            </>
          ) : (
            <>
              Identity: Verified (
              <IdentityMatchPercentText
                subscribeIdentityMatch={subscribeIdentityMatch}
              />
              )
            </>
          )}{" "}
          | Strikes: {activeIdentityStrikes}/3
        </span>
      </Badge>

      <ExamTimer
        startedAtMs={startedAtMs}
        durationMinutes={durationMinutes}
        initialBackupRemainingSec={initialBackupRemainingSec}
        paused={timerPaused}
        variant="desktop"
        isPrimary
        onTickRemainingSec={onTickRemainingSec}
        onFiveSecondPersist={onFiveSecondPersist}
        onExpire={onTimerExpire}
      />
    </div>
  );
});

const ProctoringTelemetrySidebar = React.memo(
  function ProctoringTelemetrySidebar({
    livekitStatus,
    gazeStatus,
    gazeReason,
    identityGuardStatus,
    liveFaceCount,
    activeIdentityStrikes,
    effectiveMaxStrikes,
    subscribeMicLevel,
    subscribeIdentityMatch,
    fallbackNotices,
  }: {
    livekitStatus: string;
    gazeStatus: string;
    gazeReason: string;
    identityGuardStatus: "verified" | "multiple_people" | "mismatch" | "unverified";
    liveFaceCount: number;
    activeIdentityStrikes: number;
    effectiveMaxStrikes: number;
    subscribeMicLevel: (cb: (level: number) => void) => () => void;
    subscribeIdentityMatch: (cb: (pct: number) => void) => () => void;
    fallbackNotices: string[];
  }) {
    return (
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center justify-between text-sm">
            <span className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-emerald-500" />
              Live AI Proctoring Telemetry
            </span>
            <Badge
              variant={livekitStatus === "connected" ? "success" : "secondary"}
              className="text-[10px]"
            >
              <Radio className="h-3 w-3" />
              {livekitStatus === "connected" ? "LiveKit" : "Local AI"}
            </Badge>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-xs">
          <div className="flex items-center justify-between rounded-xl bg-slate-50 p-2.5 dark:bg-slate-950">
            <span className="flex items-center gap-1.5 text-slate-500">
              <Eye className="h-3.5 w-3.5 text-indigo-500" />
              Head &amp; Gaze
            </span>
            <span
              className={`font-semibold ${
                gazeStatus === "ok"
                  ? "text-emerald-600 dark:text-emerald-400"
                  : "text-amber-600 dark:text-amber-400"
              }`}
            >
              {gazeReason}
            </span>
          </div>

          <div
            className={`space-y-1.5 rounded-xl border p-2.5 ${
              identityGuardStatus === "multiple_people" ||
              identityGuardStatus === "mismatch"
                ? "border-red-300 bg-red-50/90 text-red-900 dark:border-red-900/70 dark:bg-red-950/50 dark:text-red-200"
                : "border-emerald-200 bg-emerald-50/70 text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200"
            }`}
          >
            <div className="flex items-center justify-between text-[11px] font-semibold">
              <span className="flex items-center gap-1.5">
                {identityGuardStatus === "multiple_people" ? (
                  <Users className="h-3.5 w-3.5 text-red-500" />
                ) : (
                  <UserCheck className="h-3.5 w-3.5 text-emerald-500" />
                )}
                Identity &amp; Crowd Guard
              </span>
            </div>
            <p className="font-mono text-[11px] font-bold">
              Faces: {liveFaceCount} |{" "}
              {identityGuardStatus === "multiple_people" ? (
                "MULTIPLE PEOPLE!"
              ) : identityGuardStatus === "mismatch" ? (
                <>
                  ID: MISMATCH (
                  <IdentityMatchPercentText
                    subscribeIdentityMatch={subscribeIdentityMatch}
                  />
                  )
                </>
              ) : (
                <>
                  ID: Verified (
                  <IdentityMatchPercentText
                    subscribeIdentityMatch={subscribeIdentityMatch}
                  />
                  )
                </>
              )}{" "}
              | Strikes: {activeIdentityStrikes}/{effectiveMaxStrikes}
            </p>
          </div>

          <SidebarMicMeter subscribeMicLevel={subscribeMicLevel} />

          {(livekitStatus === "error" || livekitStatus === "unavailable") && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-2.5 text-[11px] text-slate-600 dark:border-slate-800 dark:bg-slate-950/70 dark:text-slate-300">
              WebRTC video stream unavailable — local AI proctoring &amp;
              violation snapshots remain fully active.
            </div>
          )}

          {fallbackNotices.length > 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-2.5 text-[11px] text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-300">
              {fallbackNotices.join(" • ")}
            </div>
          )}
        </CardContent>
      </Card>
    );
  }
);

const QuestionNavControls = React.memo(function QuestionNavControls({
  currentIndex,
  totalQuestions,
  answeredCount,
  submitting,
  onPrev,
  onNext,
  onRequestSubmit,
}: {
  currentIndex: number;
  totalQuestions: number;
  answeredCount: number;
  submitting: boolean;
  onPrev: () => void;
  onNext: () => void;
  onRequestSubmit: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-3 sm:p-4 dark:border-slate-800 dark:bg-slate-900">
      <Button
        type="button"
        variant="outline"
        className="min-h-[44px] transition-colors duration-150"
        disabled={currentIndex === 0}
        onClick={onPrev}
      >
        <ChevronLeft className="h-4 w-4" />
        Previous
      </Button>

      <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
        {answeredCount} / {totalQuestions} answered
      </div>

      {currentIndex < totalQuestions - 1 ? (
        <Button
          type="button"
          className="min-h-[44px] transition-colors duration-150"
          onClick={onNext}
        >
          Next
          <ChevronRight className="h-4 w-4" />
        </Button>
      ) : (
        <Button
          type="button"
          variant="success"
          className="min-h-[44px] transition-colors duration-150"
          disabled={submitting}
          onClick={onRequestSubmit}
        >
          {submitting ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Send className="h-4 w-4" />
          )}
          Submit Exam
        </Button>
      )}
    </div>
  );
});

interface QuestionCardPanelProps {
  question: ExamQuestion;
  questionIndex: number;
  totalQuestions: number;
  optionOrder: number[];
  selectedOptionIndex: number | undefined;
  isMarkedForReview: boolean;
  onSelectOption: (questionId: string, originalOptionIndex: number) => void;
  onToggleMarkReview: (questionId: string) => void;
}

const QuestionCardPanel = React.memo(function QuestionCardPanel({
  question,
  questionIndex,
  totalQuestions,
  optionOrder,
  selectedOptionIndex,
  isMarkedForReview,
  onSelectOption,
  onToggleMarkReview,
}: QuestionCardPanelProps) {
  return (
    <Card className="flex-1 transition-all duration-200 ease-out">
      <CardHeader className="flex flex-row items-center justify-between gap-2 border-b border-slate-100 pb-4 dark:border-slate-800">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="default">
            Question {questionIndex + 1} of {totalQuestions}
          </Badge>
          {isMarkedForReview && (
            <Badge variant="warning">
              <Flag className="h-3 w-3" />
              Marked for Review
            </Badge>
          )}
        </div>

        <Button
          type="button"
          size="sm"
          className="min-h-[44px] transition-all duration-200 ease-out"
          variant={isMarkedForReview ? "secondary" : "outline"}
          onClick={() => onToggleMarkReview(question.id)}
        >
          <Bookmark className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">
            {isMarkedForReview ? "Unmark Review" : "Mark for Review"}
          </span>
        </Button>
      </CardHeader>

      <CardContent className="space-y-5 pt-6 transition-all duration-200 ease-out">
        <p className="text-base font-medium leading-relaxed text-slate-900 dark:text-slate-100 sm:text-lg">
          {question.text}
        </p>

        <div className="space-y-3">
          {optionOrder.map((originalIdx, displayIdx) => {
            const optionText = question.options[originalIdx];
            if (optionText === undefined) return null;
            const selected = selectedOptionIndex === originalIdx;

            return (
              <button
                key={originalIdx}
                type="button"
                onClick={() => onSelectOption(question.id, originalIdx)}
                className={`flex min-h-[44px] w-full items-center gap-3.5 rounded-2xl border p-4 text-left transition-all duration-200 ease-out active:scale-[0.99] cursor-pointer ${
                  selected
                    ? "border-indigo-600 bg-indigo-50/90 text-indigo-950 shadow-xs ring-1 ring-indigo-600 dark:border-indigo-400 dark:bg-indigo-950/60 dark:text-indigo-100"
                    : "border-slate-200 bg-white text-slate-800 hover:border-indigo-300 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-slate-700"
                }`}
              >
                <span
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-xs font-bold transition-colors duration-200 ${
                    selected
                      ? "bg-indigo-600 text-white"
                      : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                  }`}
                >
                  {OPTION_LETTERS[displayIdx] ?? displayIdx + 1}
                </span>
                <span className="text-sm font-medium leading-snug sm:text-base">
                  {optionText}
                </span>
              </button>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
});

interface QuestionPaletteCardProps {
  questions: ExamQuestion[];
  answers: Record<string, number>;
  markedForReview: string[];
  currentIndex: number;
  submitting: boolean;
  onSelectIndex: (idx: number) => void;
  onRequestSubmit: () => void;
}

const QuestionPaletteCard = React.memo(function QuestionPaletteCard({
  questions,
  answers,
  markedForReview,
  currentIndex,
  submitting,
  onSelectIndex,
  onRequestSubmit,
}: QuestionPaletteCardProps) {
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">Question Navigation Palette</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-5 gap-2">
          {questions.map((q, idx) => {
            const isCurrent = idx === currentIndex;
            const isAnswered = answers[q.id] !== undefined;
            const isMarked = markedForReview.includes(q.id);
            return (
              <button
                key={q.id}
                type="button"
                onClick={() => onSelectIndex(idx)}
                className={`min-h-[44px] rounded-xl text-xs font-bold transition-all duration-200 ease-out active:scale-95 cursor-pointer ${
                  isCurrent
                    ? "bg-indigo-600 text-white ring-2 ring-indigo-300 dark:ring-indigo-700"
                    : isMarked
                      ? "border border-amber-300 bg-amber-100 text-amber-800 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-300"
                      : isAnswered
                        ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                        : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
                }`}
              >
                {idx + 1}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap gap-3 text-[11px] text-slate-500 dark:text-slate-400">
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-xs bg-emerald-400" />
            Answered
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-xs bg-amber-400" />
            Review
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-xs bg-slate-300 dark:bg-slate-700" />
            Unanswered
          </span>
        </div>

        <Button
          type="button"
          variant="success"
          className="min-h-[44px] w-full transition-all duration-200 ease-out"
          disabled={submitting}
          onClick={onRequestSubmit}
        >
          {submitting ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Send className="h-4 w-4" />
          )}
          Submit Final Exam
        </Button>
      </CardContent>
    </Card>
  );
});

export function SecureExamRoom({
  exam,
  student,
  initialAttempt,
  stream,
  audioContext = null,
  fullscreenSupported,
  onRetake,
}: SecureExamRoomProps) {
  const router = useRouter();
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const submitLockRef = React.useRef(false);
  const shutdownProctoringRef = React.useRef<(() => void) | null>(null);

  const backupKey = `exam_state_${exam.id}_${student.uid}`;
  const legacyBackupKey = `sentelexam_backup_${exam.id}_${student.uid}`;

  // Hydrate initial state merging localStorage recovery backup cleanly
  const [initialLocalBackup] = React.useState<LocalExamBackup | null>(() =>
    readLocalBackup(backupKey, legacyBackupKey)
  );

  const [attempt, setAttempt] = React.useState<ExamAttempt>(initialAttempt);
  const [answers, setAnswers] = React.useState<Record<string, number>>(() => ({
    ...(initialAttempt.answers ?? {}),
    ...(initialLocalBackup?.answers ?? {}),
  }));
  const [markedForReview, setMarkedForReview] = React.useState<string[]>(() => {
    const merged = new Set<string>([
      ...(initialAttempt.markedForReview ?? []),
      ...(initialLocalBackup?.markedForReview ?? []),
    ]);
    return Array.from(merged);
  });
  const [currentIndex, setCurrentIndex] = React.useState<number>(() => {
    const candidate =
      initialLocalBackup &&
      (Object.keys(initialLocalBackup.answers).length > 0 ||
        initialLocalBackup.currentIndex > 0)
        ? initialLocalBackup.currentIndex
        : (initialAttempt.currentQuestionIndex ?? 0);
    return Math.max(0, Math.min(Math.max(0, exam.questions.length - 1), candidate));
  });

  const [mobilePaletteOpen, setMobilePaletteOpen] = React.useState(false);
  const [confirmSubmitOpen, setConfirmSubmitOpen] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const [submitError, setSubmitError] = React.useState<string | null>(null);
  const [networkUnstable, setNetworkUnstable] = React.useState<boolean>(() =>
    readOfflineQueue(exam.id, student.uid).length > 0
  );
  const [isOffline, setIsOffline] = React.useState<boolean>(() =>
    typeof navigator !== "undefined" ? !navigator.onLine : false
  );
  const [pendingSync, setPendingSync] = React.useState<{
    answeredCount: number;
    totalQuestions: number;
    reason?: string;
    queuedAt: number;
    lastAttemptError?: string | null;
  } | null>(null);
  const [retryingQueue, setRetryingQueue] = React.useState(false);
  const [finalResult, setFinalResult] = React.useState<{
    status: AttemptStatus;
    score: number;
    correctCount: number;
    totalQuestions: number;
    passed: boolean;
    reason?: string;
    strikes?: number;
    faceStrikes?: number;
    audioStrikes?: number;
    deviceStrikes?: number;
    locationStrikes?: number;
    identityStrikes?: number;
    violationLog?: ViolationLogEntry[];
    saveWarning?: string | null;
  } | null>(null);

  const answersRef = React.useRef(answers);
  const currentIndexRef = React.useRef(currentIndex);
  const markedForReviewRef = React.useRef(markedForReview);
  const remainingSecRef = React.useRef(0);
  const debouncedSyncTimerRef = React.useRef<number | null>(null);
  const lastSuccessfulDbSyncRef = React.useRef<number>(Date.now());
  const pendingProgressDirtyRef = React.useRef<boolean>(false);
  const containerRef = React.useRef<HTMLDivElement | null>(null);

  const strikesRef = React.useRef({
    strikes: Math.max(
      initialAttempt.strikes ?? initialAttempt.strikeCount ?? 0,
      initialLocalBackup?.strikes ?? 0
    ),
    faceStrikes: Math.max(
      initialAttempt.faceStrikes ?? 0,
      initialLocalBackup?.faceStrikes ?? 0
    ),
    audioStrikes: Math.max(
      initialAttempt.audioStrikes ?? 0,
      initialLocalBackup?.audioStrikes ?? 0
    ),
    deviceStrikes: Math.max(
      initialAttempt.deviceStrikes ?? 0,
      initialLocalBackup?.deviceStrikes ?? 0
    ),
    locationStrikes: Math.max(
      initialAttempt.locationStrikes ?? 0,
      initialLocalBackup?.locationStrikes ?? 0
    ),
    identityStrikes: Math.max(
      initialAttempt.identityStrikes ?? 0,
      initialLocalBackup?.identityStrikes ?? 0
    ),
  });

  React.useEffect(() => {
    answersRef.current = answers;
  }, [answers]);
  React.useEffect(() => {
    currentIndexRef.current = currentIndex;
  }, [currentIndex]);
  React.useEffect(() => {
    markedForReviewRef.current = markedForReview;
  }, [markedForReview]);

  const pendingBackupPayloadRef = React.useRef<LocalExamBackup | null>(null);
  const pendingBackupHandleRef = React.useRef<{
    type: "idle" | "timeout";
    id: number;
  } | null>(null);

  const flushLocalSnapshotNow = React.useCallback(() => {
    if (pendingBackupHandleRef.current !== null && typeof window !== "undefined") {
      const handle = pendingBackupHandleRef.current;
      pendingBackupHandleRef.current = null;
      if (
        handle.type === "idle" &&
        typeof window.cancelIdleCallback === "function"
      ) {
        window.cancelIdleCallback(handle.id);
      } else {
        window.clearTimeout(handle.id);
      }
    }
    if (pendingBackupPayloadRef.current) {
      const payload = pendingBackupPayloadRef.current;
      pendingBackupPayloadRef.current = null;
      writeLocalBackup(backupKey, payload);
    }
  }, [backupKey]);

  const scheduleLocalSnapshot = React.useCallback(
    (
      nextAnswers: Record<string, number>,
      nextIdx: number,
      nextMarked: string[],
      secLeft: number
    ) => {
      pendingBackupPayloadRef.current = {
        answers: nextAnswers,
        currentIndex: nextIdx,
        markedForReview: nextMarked,
        remainingSec: secLeft,
        strikes: strikesRef.current.strikes,
        faceStrikes: strikesRef.current.faceStrikes,
        audioStrikes: strikesRef.current.audioStrikes,
        deviceStrikes: strikesRef.current.deviceStrikes,
        locationStrikes: strikesRef.current.locationStrikes,
        identityStrikes: strikesRef.current.identityStrikes,
        updatedAt: Date.now(),
      };

      if (
        typeof window === "undefined" ||
        pendingBackupHandleRef.current !== null
      ) {
        return;
      }

      const runWrite = () => {
        pendingBackupHandleRef.current = null;
        if (pendingBackupPayloadRef.current) {
          const toSave = pendingBackupPayloadRef.current;
          pendingBackupPayloadRef.current = null;
          writeLocalBackup(backupKey, toSave);
        }
      };

      if (typeof window.requestIdleCallback === "function") {
        const id = window.requestIdleCallback(runWrite, { timeout: 250 });
        pendingBackupHandleRef.current = { type: "idle", id };
      } else {
        const id = window.setTimeout(runWrite, 0);
        pendingBackupHandleRef.current = { type: "timeout", id };
      }
    },
    [backupKey]
  );

  // Sync any offline/reload-recovered answers to Supabase right away
  React.useEffect(() => {
    if (
      initialLocalBackup &&
      Object.keys(initialLocalBackup.answers).length > 0
    ) {
      const mergedAnswers = {
        ...(initialAttempt.answers ?? {}),
        ...initialLocalBackup.answers,
      };
      const mergedMarked = Array.from(
        new Set([
          ...(initialAttempt.markedForReview ?? []),
          ...initialLocalBackup.markedForReview,
        ])
      );
      void syncAttemptProgress(initialAttempt.id, {
        answers: mergedAnswers,
        markedForReview: mergedMarked,
        currentQuestionIndex: currentIndexRef.current,
      })
        .then(() => {
          lastSuccessfulDbSyncRef.current = Date.now();
        })
        .catch(() => {
          enqueueOfflineMutation(exam.id, student.uid, {
            id: generateId("qsync"),
            kind: "sync_progress",
            createdAt: Date.now(),
            attemptId: initialAttempt.id,
            updates: {
              answers: mergedAnswers,
              markedForReview: mergedMarked,
              currentQuestionIndex: currentIndexRef.current,
            },
          });
          setNetworkUnstable(true);
        });
    }
  }, [
    exam.id,
    initialAttempt.answers,
    initialAttempt.id,
    initialAttempt.markedForReview,
    initialLocalBackup,
    student.uid,
  ]);

  // Build ordered question list respecting per-attempt shuffle order
  const orderedQuestions = React.useMemo<ExamQuestion[]>(() => {
    const byId = new Map(exam.questions.map((q) => [q.id, q]));
    const order = attempt.questionOrder;
    if (!order || order.length === 0) return exam.questions;
    const list: ExamQuestion[] = [];
    for (const qid of order) {
      const q = byId.get(qid);
      if (q) list.push(q);
    }
    for (const q of exam.questions) {
      if (!order.includes(q.id)) list.push(q);
    }
    return list;
  }, [attempt.questionOrder, exam.questions]);

  const currentQuestion = orderedQuestions[currentIndex];

  // Attach approved camera stream to preview video
  React.useEffect(() => {
    if (videoRef.current && stream) {
      videoRef.current.srcObject = stream;
      videoRef.current.play().catch(() => {});
    }
  }, [stream]);

  // Stop media tracks, AudioContext, proctoring loops, and exit fullscreen
  const cleanupHardware = React.useCallback(() => {
    flushLocalSnapshotNow();
    if (debouncedSyncTimerRef.current !== null) {
      window.clearTimeout(debouncedSyncTimerRef.current);
      debouncedSyncTimerRef.current = null;
    }
    shutdownProctoringRef.current?.();
    stream.getTracks().forEach((t) => {
      try {
        t.stop();
      } catch {
        // Ignore stop errors
      }
    });
    if (audioContext && audioContext.state !== "closed") {
      audioContext.close().catch(() => {});
    }
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
  }, [audioContext, flushLocalSnapshotNow, stream]);

  // Ensure hardware turns off & pending answers flush on real page unload / StrictMode-safe unmount
  const hardwareUnmountTimerRef = React.useRef<number | null>(null);
  React.useEffect(() => {
    if (hardwareUnmountTimerRef.current !== null) {
      window.clearTimeout(hardwareUnmountTimerRef.current);
      hardwareUnmountTimerRef.current = null;
    }

    const onBeforeUnload = () => flushLocalSnapshotNow();
    const onPageHide = () => cleanupHardware();
    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("pagehide", onPageHide);

    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener("pagehide", onPageHide);
      hardwareUnmountTimerRef.current = window.setTimeout(() => {
        hardwareUnmountTimerRef.current = null;
        cleanupHardware();
      }, 80);
    };
  }, [cleanupHardware, flushLocalSnapshotNow]);

  const flushPendingOfflineOperations = React.useCallback(async () => {
    if (retryingQueue) return;
    const currentQueue = readOfflineQueue(exam.id, student.uid);
    if (currentQueue.length === 0 && !pendingSync) {
      setNetworkUnstable(false);
      return;
    }

    setRetryingQueue(true);
    try {
      const result = await flushExamOfflineQueue(exam.id, student.uid, exam);
      if (result.finalizedResult) {
        clearLocalBackup(backupKey, legacyBackupKey);
        clearOfflineQueue(exam.id, student.uid);
        cleanupHardware();
        setPendingSync(null);
        setNetworkUnstable(false);
        setFinalResult({
          ...result.finalizedResult,
          saveWarning: null,
        });
        return;
      }

      if (result.remainingCount === 0) {
        setNetworkUnstable(false);
        lastSuccessfulDbSyncRef.current = Date.now();
        // If user is on pendingSync without a finalize item in queue, submit now directly
        if (pendingSync) {
          const direct = await finalizeAttempt({
            attemptId: attempt.id,
            exam,
            answers: answersRef.current,
            status: "submitted",
            terminatedReason: pendingSync.reason,
            strikes: strikesRef.current.strikes,
            faceStrikes: strikesRef.current.faceStrikes,
            audioStrikes: strikesRef.current.audioStrikes,
            deviceStrikes: strikesRef.current.deviceStrikes,
            locationStrikes: strikesRef.current.locationStrikes,
            identityStrikes: strikesRef.current.identityStrikes,
          });
          clearLocalBackup(backupKey, legacyBackupKey);
          clearOfflineQueue(exam.id, student.uid);
          setPendingSync(null);
          setFinalResult({
            status: "submitted",
            ...direct,
            reason: pendingSync.reason,
            strikes: strikesRef.current.strikes,
            faceStrikes: strikesRef.current.faceStrikes,
            audioStrikes: strikesRef.current.audioStrikes,
            deviceStrikes: strikesRef.current.deviceStrikes,
            locationStrikes: strikesRef.current.locationStrikes,
            identityStrikes: strikesRef.current.identityStrikes,
            saveWarning: null,
          });
        }
      } else {
        setNetworkUnstable(true);
      }
    } catch (err) {
      if (pendingSync) {
        setPendingSync((prev) =>
          prev
            ? {
                ...prev,
                lastAttemptError:
                  err instanceof Error ? err.message : "Still offline — waiting to reconnect.",
              }
            : null
        );
      }
    } finally {
      setRetryingQueue(false);
    }
  }, [
    attempt.id,
    backupKey,
    cleanupHardware,
    exam,
    legacyBackupKey,
    pendingSync,
    retryingQueue,
    student.uid,
  ]);

  // Listen to browser online/offline transitions + periodic queue retry when unstable or pendingSync
  React.useEffect(() => {
    const handleOnline = () => {
      setIsOffline(false);
      void flushPendingOfflineOperations();
    };
    const handleOffline = () => {
      setIsOffline(true);
      setNetworkUnstable(true);
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [flushPendingOfflineOperations]);

  React.useEffect(() => {
    if (finalResult) return;
    if (!networkUnstable && !pendingSync) return;

    const timer = window.setInterval(() => {
      if (typeof navigator !== "undefined" && !navigator.onLine) return;
      void flushPendingOfflineOperations();
    }, pendingSync ? 6000 : 10_000);

    return () => window.clearInterval(timer);
  }, [finalResult, flushPendingOfflineOperations, networkUnstable, pendingSync]);

  const handleFinishExam = React.useCallback(
    async (
      status: Extract<
        AttemptStatus,
        "submitted" | "terminated" | "terminated_violation"
      >,
      reason?: string,
      extra?: {
        strikes?: number;
        faceStrikes?: number;
        audioStrikes?: number;
        deviceStrikes?: number;
        locationStrikes?: number;
        identityStrikes?: number;
        violationLog?: ViolationLogEntry[];
      }
    ) => {
      if (submitLockRef.current) return;
      submitLockRef.current = true;
      if (debouncedSyncTimerRef.current !== null) {
        window.clearTimeout(debouncedSyncTimerRef.current);
        debouncedSyncTimerRef.current = null;
      }
      setConfirmSubmitOpen(false);
      setSubmitting(true);
      setSubmitError(null);

      try {
        const res = await finalizeAttempt({
          attemptId: attempt.id,
          exam,
          answers: answersRef.current,
          status,
          terminatedReason: reason,
          strikes: extra?.strikes ?? strikesRef.current.strikes,
          faceStrikes: extra?.faceStrikes ?? strikesRef.current.faceStrikes,
          audioStrikes: extra?.audioStrikes ?? strikesRef.current.audioStrikes,
          deviceStrikes: extra?.deviceStrikes ?? strikesRef.current.deviceStrikes,
          locationStrikes:
            extra?.locationStrikes ?? strikesRef.current.locationStrikes,
          identityStrikes:
            extra?.identityStrikes ?? strikesRef.current.identityStrikes,
          violationLog: extra?.violationLog,
        });
        clearLocalBackup(backupKey, legacyBackupKey);
        clearOfflineQueue(exam.id, student.uid);
        cleanupHardware();
        setPendingSync(null);
        setNetworkUnstable(false);
        setFinalResult({
          status,
          score: res.score,
          correctCount: res.correctCount,
          totalQuestions: res.totalQuestions,
          passed: res.passed,
          reason,
          strikes: extra?.strikes ?? strikesRef.current.strikes,
          faceStrikes: extra?.faceStrikes ?? strikesRef.current.faceStrikes,
          audioStrikes: extra?.audioStrikes ?? strikesRef.current.audioStrikes,
          deviceStrikes: extra?.deviceStrikes ?? strikesRef.current.deviceStrikes,
          locationStrikes:
            extra?.locationStrikes ?? strikesRef.current.locationStrikes,
          identityStrikes:
            extra?.identityStrikes ?? strikesRef.current.identityStrikes,
          violationLog: extra?.violationLog,
          saveWarning: null,
        });
      } catch (err) {
        console.warn("Failed to finalize attempt:", err);
        const msg =
          err instanceof Error
            ? err.message
            : "Connection unstable — final submission queued for automatic sync.";

        enqueueOfflineMutation(exam.id, student.uid, {
          id: generateId("qfin"),
          kind: "finalize_attempt",
          createdAt: Date.now(),
          payload: {
            attemptId: attempt.id,
            questions: exam.questions,
            answers: answersRef.current,
            passingScorePercent: exam.passingScorePercent ?? 50,
            status,
            terminatedReason: reason,
            strikes: extra?.strikes ?? strikesRef.current.strikes,
            faceStrikes: extra?.faceStrikes ?? strikesRef.current.faceStrikes,
            audioStrikes: extra?.audioStrikes ?? strikesRef.current.audioStrikes,
            deviceStrikes:
              extra?.deviceStrikes ?? strikesRef.current.deviceStrikes,
            locationStrikes:
              extra?.locationStrikes ?? strikesRef.current.locationStrikes,
            identityStrikes:
              extra?.identityStrikes ?? strikesRef.current.identityStrikes,
            violationLog: extra?.violationLog,
          },
        });
        setNetworkUnstable(true);
        cleanupHardware();

        if (isAttemptTerminated(status)) {
          const totalQ = exam.questions.length;
          let correct = 0;
          for (const q of exam.questions) {
            if (answersRef.current[q.id] === q.correctOptionIndex) correct += 1;
          }
          const score = totalQ > 0 ? Math.round((correct / totalQ) * 100) : 0;
          setFinalResult({
            status,
            score,
            correctCount: correct,
            totalQuestions: totalQ,
            passed: score >= (exam.passingScorePercent ?? 50),
            reason,
            strikes: extra?.strikes,
            faceStrikes: extra?.faceStrikes,
            audioStrikes: extra?.audioStrikes,
            deviceStrikes: extra?.deviceStrikes,
            locationStrikes: extra?.locationStrikes,
            identityStrikes: extra?.identityStrikes,
            violationLog: extra?.violationLog,
            saveWarning:
              "Connection unstable — termination record saved locally and queued for sync.",
          });
        } else {
          // Lock student's answers on the dedicated Pending Sync screen and auto-submit when online
          setPendingSync({
            answeredCount: Object.keys(answersRef.current).length,
            totalQuestions: exam.questions.length,
            reason,
            queuedAt: Date.now(),
            lastAttemptError: msg,
          });
        }
      } finally {
        setSubmitting(false);
      }
    },
    [
      attempt.id,
      backupKey,
      cleanupHardware,
      exam,
      legacyBackupKey,
      student.uid,
    ]
  );

  // Subscribe to remote teacher commands & live strike sync
  React.useEffect(() => {
    const unsub = subscribeAttempt(attempt.id, (liveAttempt) => {
      if (!liveAttempt) return;
      setAttempt(liveAttempt);
      if (
        (isAttemptTerminated(liveAttempt.status) ||
          liveAttempt.status === "submitted") &&
        !submitLockRef.current
      ) {
        submitLockRef.current = true;
        clearLocalBackup(backupKey, legacyBackupKey);
        clearOfflineQueue(exam.id, student.uid);
        cleanupHardware();
        setPendingSync(null);
        setFinalResult({
          status: liveAttempt.status,
          score: liveAttempt.score ?? 0,
          correctCount: liveAttempt.correctCount ?? 0,
          totalQuestions: liveAttempt.totalQuestions ?? exam.questions.length,
          passed: Boolean(liveAttempt.passed),
          reason:
            liveAttempt.terminationReason ||
            liveAttempt.terminatedReason ||
            "Session finalized by the exam proctor.",
          strikes: liveAttempt.strikes ?? liveAttempt.strikeCount,
          faceStrikes: liveAttempt.faceStrikes,
          audioStrikes: liveAttempt.audioStrikes,
          deviceStrikes: liveAttempt.deviceStrikes,
          locationStrikes: liveAttempt.locationStrikes,
          identityStrikes: liveAttempt.identityStrikes,
          violationLog: liveAttempt.violationLog,
        });
      }
    });
    return () => unsub();
  }, [
    attempt.id,
    backupKey,
    cleanupHardware,
    exam.id,
    exam.questions.length,
    legacyBackupKey,
    student.uid,
  ]);

  // Isolated Timer Configuration (remainingSeconds is NEVER stored in SecureExamRoom state)
  const [fallbackStartMs] = React.useState(() => Date.now());
  const startedAtMs = React.useMemo(() => {
    const parsed = toEpochMs(attempt.startedAt);
    return parsed > 0 ? parsed : fallbackStartMs;
  }, [attempt.startedAt, fallbackStartMs]);

  const initialBackupRemainingSec =
    initialLocalBackup && initialLocalBackup.remainingSec > 0
      ? initialLocalBackup.remainingSec
      : null;

  const handleTimerTickRemainingSec = React.useCallback((left: number) => {
    remainingSecRef.current = left;
  }, []);

  const handleTimerFiveSecondPersist = React.useCallback(
    (left: number) => {
      remainingSecRef.current = left;
      scheduleLocalSnapshot(
        answersRef.current,
        currentIndexRef.current,
        markedForReviewRef.current,
        left
      );
    },
    [scheduleLocalSnapshot]
  );

  const handleTimerExpire = React.useCallback(() => {
    void handleFinishExam(
      "submitted",
      "Exam duration expired (auto-submitted)."
    );
  }, [handleFinishExam]);

  // Debounced / Batched Progress Sync (every 12s after edits)
  const flushProgressToDb = React.useCallback(async () => {
    if (submitLockRef.current) return;
    pendingProgressDirtyRef.current = false;
    const payload = {
      answers: answersRef.current,
      markedForReview: markedForReviewRef.current,
      currentQuestionIndex: currentIndexRef.current,
    };
    try {
      await syncAttemptProgress(attempt.id, payload);
      lastSuccessfulDbSyncRef.current = Date.now();
      if (readOfflineQueue(exam.id, student.uid).length === 0) {
        setNetworkUnstable(false);
      }
    } catch {
      enqueueOfflineMutation(exam.id, student.uid, {
        id: generateId("qsync"),
        kind: "sync_progress",
        createdAt: Date.now(),
        attemptId: attempt.id,
        updates: payload,
      });
      setNetworkUnstable(true);
    }
  }, [attempt.id, exam.id, student.uid]);

  const scheduleDebouncedSync = React.useCallback(() => {
    pendingProgressDirtyRef.current = true;
    if (debouncedSyncTimerRef.current !== null) return;
    debouncedSyncTimerRef.current = window.setTimeout(() => {
      debouncedSyncTimerRef.current = null;
      void flushProgressToDb();
    }, DEBOUNCED_SYNC_MS);
  }, [flushProgressToDb]);

  // Lightweight heartbeat every 15s (only pings if no DB sync succeeded in last 15s)
  React.useEffect(() => {
    if (finalResult || pendingSync) return;
    const timer = window.setInterval(() => {
      if (Date.now() - lastSuccessfulDbSyncRef.current < HEARTBEAT_INTERVAL_MS - 1000) {
        return;
      }
      if (pendingProgressDirtyRef.current) {
        if (debouncedSyncTimerRef.current !== null) {
          window.clearTimeout(debouncedSyncTimerRef.current);
          debouncedSyncTimerRef.current = null;
        }
        void flushProgressToDb();
        return;
      }
      syncAttemptProgress(attempt.id, {
        currentQuestionIndex: currentIndexRef.current,
      })
        .then(() => {
          lastSuccessfulDbSyncRef.current = Date.now();
        })
        .catch(() => {
          // Heartbeat failure is non-fatal; real answers are safe in localStorage
        });
    }, HEARTBEAT_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [attempt.id, finalResult, flushProgressToDb, pendingSync]);

  const effectiveMaxStrikes = exam.maxStrikes > 0 ? exam.maxStrikes : 3;

  const activeQuestionForProctoring = React.useMemo(
    () =>
      currentQuestion
        ? { text: currentQuestion.text, options: currentQuestion.options }
        : null,
    [currentQuestion]
  );

  // Unified AI Proctoring Hook (zero per-frame re-renders + unified scheduler)
  const proctoring = useProctoring({
    enabled: !finalResult && !pendingSync,
    examId: exam.id,
    attemptId: attempt.id,
    studentId: student.uid,
    studentName: student.name,
    maxStrikes: effectiveMaxStrikes,
    fullscreenSupported,
    stream,
    audioContext,
    videoRef,
    initialFaceStrikes: Math.max(
      attempt.faceStrikes ?? 0,
      initialLocalBackup?.faceStrikes ?? 0
    ),
    initialAudioStrikes: Math.max(
      attempt.audioStrikes ?? 0,
      initialLocalBackup?.audioStrikes ?? 0
    ),
    initialDeviceStrikes: Math.max(
      attempt.deviceStrikes ?? 0,
      initialLocalBackup?.deviceStrikes ?? 0
    ),
    initialLocationStrikes: Math.max(
      attempt.locationStrikes ?? 0,
      initialLocalBackup?.locationStrikes ?? 0
    ),
    initialIdentityStrikes: Math.max(
      attempt.identityStrikes ?? 0,
      initialLocalBackup?.identityStrikes ?? 0
    ),
    enrolledDescriptor: student.faceDescriptor ?? null,
    activeQuestion: activeQuestionForProctoring,
    onNetworkUnstable: () => setNetworkUnstable(true),
    onMaxStrikesReached: ({
      reason,
      strikes,
      faceStrikes,
      audioStrikes,
      deviceStrikes,
      locationStrikes,
      identityStrikes,
      violationLog,
    }) => {
      void handleFinishExam("terminated_violation", reason, {
        strikes,
        faceStrikes,
        audioStrikes,
        deviceStrikes,
        locationStrikes,
        identityStrikes,
        violationLog,
      });
    },
  });

  // Keep latest strike counters synced into localStorage immediately
  React.useEffect(() => {
    const face = Math.max(attempt.faceStrikes ?? 0, proctoring.faceStrikes);
    const audio = Math.max(attempt.audioStrikes ?? 0, proctoring.audioStrikes);
    const device = Math.max(attempt.deviceStrikes ?? 0, proctoring.deviceStrikes);
    const location = Math.max(
      attempt.locationStrikes ?? 0,
      proctoring.locationStrikes
    );
    const identity = Math.max(
      attempt.identityStrikes ?? 0,
      proctoring.identityStrikes
    );
    const total = Math.max(
      attempt.strikes ?? attempt.strikeCount ?? 0,
      face,
      audio,
      device,
      location,
      identity
    );
    strikesRef.current = {
      strikes: total,
      faceStrikes: face,
      audioStrikes: audio,
      deviceStrikes: device,
      locationStrikes: location,
      identityStrikes: identity,
    };
    if (!finalResult && !pendingSync) {
      scheduleLocalSnapshot(
        answersRef.current,
        currentIndexRef.current,
        markedForReviewRef.current,
        remainingSecRef.current
      );
    }
  }, [
    attempt.audioStrikes,
    attempt.deviceStrikes,
    attempt.faceStrikes,
    attempt.identityStrikes,
    attempt.locationStrikes,
    attempt.strikeCount,
    attempt.strikes,
    finalResult,
    pendingSync,
    proctoring.audioStrikes,
    proctoring.deviceStrikes,
    proctoring.faceStrikes,
    proctoring.identityStrikes,
    proctoring.locationStrikes,
    scheduleLocalSnapshot,
  ]);

  React.useEffect(() => {
    shutdownProctoringRef.current = proctoring.shutdownAllResources;
  }, [proctoring.shutdownAllResources]);

  // LiveKit WebRTC Stream Publisher (non-blocking if unavailable or disconnected)
  const livekit = useLiveKitPublisher({
    enabled: !finalResult && !pendingSync,
    examId: exam.id,
    attemptId: attempt.id,
    studentId: student.uid,
    studentName: student.name,
    stream,
  });

  const handleSelectOption = React.useCallback(
    (questionId: string, originalOptionIndex: number) => {
      setAnswers((prev) => {
        const nextAnswers = { ...prev, [questionId]: originalOptionIndex };
        answersRef.current = nextAnswers;
        scheduleLocalSnapshot(
          nextAnswers,
          currentIndexRef.current,
          markedForReviewRef.current,
          remainingSecRef.current
        );
        scheduleDebouncedSync();
        return nextAnswers;
      });
    },
    [scheduleDebouncedSync, scheduleLocalSnapshot]
  );

  const handleToggleMarkReview = React.useCallback(
    (questionId: string) => {
      setMarkedForReview((prev) => {
        const nextMarked = prev.includes(questionId)
          ? prev.filter((id) => id !== questionId)
          : [...prev, questionId];
        markedForReviewRef.current = nextMarked;
        scheduleLocalSnapshot(
          answersRef.current,
          currentIndexRef.current,
          nextMarked,
          remainingSecRef.current
        );
        scheduleDebouncedSync();
        return nextMarked;
      });
    },
    [scheduleDebouncedSync, scheduleLocalSnapshot]
  );

  const goToQuestion = React.useCallback(
    (idx: number) => {
      const clamped = Math.max(0, Math.min(orderedQuestions.length - 1, idx));
      setCurrentIndex(clamped);
      currentIndexRef.current = clamped;
      setMobilePaletteOpen(false);
      scheduleLocalSnapshot(
        answersRef.current,
        clamped,
        markedForReviewRef.current,
        remainingSecRef.current
      );
      scheduleDebouncedSync();
    },
    [orderedQuestions.length, scheduleDebouncedSync, scheduleLocalSnapshot]
  );

  const handlePrevQuestion = React.useCallback(() => {
    goToQuestion(currentIndexRef.current - 1);
  }, [goToQuestion]);

  const handleNextQuestion = React.useCallback(() => {
    goToQuestion(currentIndexRef.current + 1);
  }, [goToQuestion]);

  const handleRequestSubmit = React.useCallback(() => {
    setMobilePaletteOpen(false);
    setConfirmSubmitOpen(true);
  }, []);

  const optionOrdersByQuestionId = React.useMemo(() => {
    const map: Record<string, number[]> = {};
    for (const q of orderedQuestions) {
      map[q.id] =
        attempt.optionOrders?.[q.id] ?? q.options.map((_, i) => i);
    }
    return map;
  }, [attempt.optionOrders, orderedQuestions]);

  if (pendingSync && !finalResult) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 px-4 py-10 dark:bg-slate-950">
        <Card className="w-full max-w-lg text-center shadow-xl border-amber-300 dark:border-amber-800">
          <CardHeader className="space-y-3">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-amber-100 text-amber-600 dark:bg-amber-950/60 dark:text-amber-400">
              {retryingQueue ? (
                <Loader2 className="h-8 w-8 animate-spin" />
              ) : (
                <CloudOff className="h-8 w-8" />
              )}
            </div>
            <Badge variant="warning" className="mx-auto px-3 py-1">
              Submission Pending Sync • Answers Locked Safely
            </Badge>
            <CardTitle className="text-2xl">{exam.title}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
              <p className="font-semibold">
                {isOffline
                  ? "You are currently offline."
                  : "Connection unstable — waiting for server confirmation."}
              </p>
              <p className="mt-1.5 text-xs leading-relaxed">
                All{" "}
                <span className="font-bold">
                  {pendingSync.answeredCount} of {pendingSync.totalQuestions}
                </span>{" "}
                answered questions are locked and saved locally on this device. Do
                not clear browser data—your exam will auto-submit automatically as
                soon as connection stabilizes.
              </p>
            </div>

            {pendingSync.lastAttemptError && (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Latest sync check: {pendingSync.lastAttemptError}
              </p>
            )}

            <Button
              type="button"
              size="lg"
              className="min-h-[44px] w-full"
              disabled={retryingQueue}
              onClick={() => void flushPendingOfflineOperations()}
            >
              {retryingQueue ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Syncing Submission...
                </>
              ) : (
                <>
                  <RefreshCw className="h-4 w-4" />
                  Retry Submission Now
                </>
              )}
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (finalResult) {
    const wasTerminated = isAttemptTerminated(finalResult.status);
    const totalFaceStrikes =
      finalResult.faceStrikes ??
      Math.max(attempt.faceStrikes ?? 0, proctoring.faceStrikes);
    const totalAudioStrikes =
      finalResult.audioStrikes ??
      Math.max(attempt.audioStrikes ?? 0, proctoring.audioStrikes);
    const totalDeviceStrikes =
      finalResult.deviceStrikes ??
      Math.max(attempt.deviceStrikes ?? 0, proctoring.deviceStrikes);
    const totalLocationStrikes =
      finalResult.locationStrikes ??
      Math.max(attempt.locationStrikes ?? 0, proctoring.locationStrikes);
    const totalIdentityStrikes =
      finalResult.identityStrikes ??
      Math.max(attempt.identityStrikes ?? 0, proctoring.identityStrikes);
    const totalLoggedStrikes =
      finalResult.strikes ??
      Math.max(
        totalFaceStrikes,
        totalAudioStrikes,
        totalDeviceStrikes,
        totalLocationStrikes,
        totalIdentityStrikes
      );

    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 px-4 py-10 dark:bg-slate-950 transition-all duration-200 ease-out">
        <Card className="w-full max-w-lg text-center shadow-xl">
          <CardHeader className="space-y-3">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-slate-100 dark:bg-slate-800">
              {wasTerminated ? (
                <XCircle className="h-9 w-9 text-red-500" />
              ) : (
                <CheckCircle2 className="h-9 w-9 text-emerald-500" />
              )}
            </div>
            <Badge
              variant={
                wasTerminated
                  ? "destructive"
                  : finalResult.passed
                    ? "success"
                    : "secondary"
              }
              className="mx-auto"
            >
              {wasTerminated
                ? "Auto-Terminated (Proctoring Violations)"
                : finalResult.passed
                  ? "Exam Passed"
                  : "Exam Submitted"}
            </Badge>
            <CardTitle className="text-2xl">{exam.title}</CardTitle>
            {wasTerminated ? (
              <div className="rounded-xl border border-red-300 bg-red-50 p-3.5 text-left text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200">
                <p className="font-bold">
                  Exam Auto-Terminated After {totalLoggedStrikes}/
                  {effectiveMaxStrikes} Proctoring Violations
                </p>
                <p className="mt-1">
                  {finalResult.reason ||
                    "Exceeded maximum allowed proctoring strikes."}
                </p>
              </div>
            ) : (
              finalResult.reason && (
                <p className="text-sm text-slate-600 dark:text-slate-300">
                  {finalResult.reason}
                </p>
              )
            )}
            {finalResult.saveWarning && (
              <p className="text-xs text-amber-600 dark:text-amber-400">
                {finalResult.saveWarning}
              </p>
            )}
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="grid grid-cols-2 gap-3 rounded-2xl bg-slate-50 p-4 sm:grid-cols-3 dark:bg-slate-950">
              <div>
                <p className="text-xs text-slate-500">Score</p>
                <p className="mt-1 text-2xl font-extrabold text-indigo-600 dark:text-indigo-400">
                  {finalResult.score}%
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Correct</p>
                <p className="mt-1 text-2xl font-bold text-slate-900 dark:text-white">
                  {finalResult.correctCount}/{finalResult.totalQuestions}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Face Strikes</p>
                <p className="mt-1 text-xl font-bold text-slate-900 dark:text-white">
                  {totalFaceStrikes}/{effectiveMaxStrikes}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Audio Strikes</p>
                <p className="mt-1 text-xl font-bold text-slate-900 dark:text-white">
                  {totalAudioStrikes}/{effectiveMaxStrikes}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Device Strikes</p>
                <p className="mt-1 text-xl font-bold text-slate-900 dark:text-white">
                  {totalDeviceStrikes}/{effectiveMaxStrikes}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Location Strikes</p>
                <p className="mt-1 text-xl font-bold text-slate-900 dark:text-white">
                  {totalLocationStrikes}/{effectiveMaxStrikes}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Identity Strikes</p>
                <p className="mt-1 text-xl font-bold text-slate-900 dark:text-white">
                  {totalIdentityStrikes}/{effectiveMaxStrikes}
                </p>
              </div>
            </div>

            {finalResult.violationLog && finalResult.violationLog.length > 0 && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-left text-xs dark:border-slate-800 dark:bg-slate-950/60">
                <p className="font-semibold text-slate-700 dark:text-slate-200">
                  Recorded Violations
                </p>
                <ul className="mt-1.5 space-y-1 text-slate-600 dark:text-slate-400">
                  {finalResult.violationLog.map((v, i) => (
                    <li key={`${v.timestamp}-${i}`}>
                      • Strike {v.strikeNumber}: {v.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {(!finalResult.passed || wasTerminated) && (
              <Button
                size="lg"
                className="min-h-[44px] w-full bg-indigo-600 text-white hover:bg-indigo-500"
                onClick={() => {
                  clearLocalBackup(backupKey, legacyBackupKey);
                  clearExamSessionState(exam.id, student.uid);
                  if (onRetake) {
                    onRetake();
                  } else {
                    router.push(`/student/exam/${exam.id}?retake=1`);
                  }
                }}
              >
                Retake Exam
              </Button>
            )}

            <Button
              size="lg"
              variant={!finalResult.passed || wasTerminated ? "outline" : "default"}
              className="min-h-[44px] w-full"
              onClick={() => {
                clearLocalBackup(backupKey, legacyBackupKey);
                if (wasTerminated || !finalResult.passed) {
                  clearExamSessionState(exam.id, student.uid);
                }
                router.push("/student");
              }}
            >
              Return to Home
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const answeredCount = Object.keys(answers).length;
  const activeFaceStrikes = Math.max(
    attempt.faceStrikes ?? 0,
    proctoring.faceStrikes
  );
  const activeAudioStrikes = Math.max(
    attempt.audioStrikes ?? 0,
    proctoring.audioStrikes
  );
  const activeDeviceStrikes = Math.max(
    attempt.deviceStrikes ?? 0,
    proctoring.deviceStrikes
  );
  const activeLocationStrikes = Math.max(
    attempt.locationStrikes ?? 0,
    proctoring.locationStrikes
  );
  const activeIdentityStrikes = Math.max(
    attempt.identityStrikes ?? 0,
    proctoring.identityStrikes
  );
  const optionOrderForCurrent =
    (currentQuestion && optionOrdersByQuestionId[currentQuestion.id]) || [];

  const studentWatermarkIdentifier =
    student.email?.trim() || student.uid.slice(0, 10);
  const shortExamWatermarkCode = exam.id.slice(0, 6).toUpperCase();

  return (
    <div
      ref={containerRef}
      onPointerDown={proctoring.reArmAudioGuardFromGesture}
      onContextMenu={(e) => e.preventDefault()}
      onCopy={(e) => e.preventDefault()}
      onCut={(e) => e.preventDefault()}
      onDragStart={(e) => e.preventDefault()}
      className="exam-lockdown-surface min-h-screen flex flex-col bg-slate-50 dark:bg-slate-950 select-none"
    >
      {/* Layer 1 & Layer 4: Pre-Mounted < 1ms Blackout Curtain + Dynamic Tiled Forensic Watermark + MutationObserver */}
      <ForensicWatermarkAndBlackoutShield
        hostContainerRef={containerRef}
        blackoutRef={proctoring.blackoutRef}
        isInternalOverlayUpdateRef={proctoring.isInternalOverlayUpdateRef}
        isBlackoutActiveRef={proctoring.isBlackoutActiveRef}
        studentName={student.name || "Student"}
        studentIdentifier={studentWatermarkIdentifier}
        shortExamId={shortExamWatermarkCode}
        onTamperingDetected={proctoring.reportTamperingViolation}
      />

      {/* Step 1: Smooth Face Violation Overlay */}
      {proctoring.faceOverlay && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-sm transition-all duration-200 ease-out">
          <Card className="w-full max-w-md border-amber-500/70 bg-slate-900/95 text-white shadow-2xl transition-all duration-200 ease-out">
            <CardHeader className="text-center space-y-3">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-red-500/20 text-red-400 ring-1 ring-red-500/40">
                <ShieldAlert className="h-8 w-8" />
              </div>
              <Badge variant="destructive" className="mx-auto px-3 py-1">
                Face Violation {proctoring.faceOverlay.strikeNumber} of{" "}
                {proctoring.faceOverlay.maxStrikes}
              </Badge>
              <CardTitle className="text-xl text-white">
                {proctoring.faceOverlay.title}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 text-center">
              <p className="text-sm leading-relaxed text-slate-200">
                {proctoring.faceOverlay.message}
              </p>

              <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-3 text-xs text-slate-300">
                Reason:{" "}
                <span className="font-semibold text-amber-300">
                  {proctoring.faceOverlay.detail}
                </span>
              </div>

              <Button
                type="button"
                size="lg"
                onClick={proctoring.continueFromFaceViolation}
                className="min-h-[44px] w-full bg-indigo-600 text-white hover:bg-indigo-500 transition-all duration-200"
              >
                <Eye className="h-4 w-4" />
                Continue Exam
              </Button>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Step 2: Smooth Audio Violation Overlay */}
      {!proctoring.faceOverlay && proctoring.audioOverlay && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-sm transition-all duration-200 ease-out">
          <Card className="w-full max-w-md border-amber-500/70 bg-slate-900/95 text-white shadow-2xl transition-all duration-200 ease-out">
            <CardHeader className="text-center space-y-3">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-red-500/20 text-red-400 ring-1 ring-red-500/40">
                <Mic className="h-8 w-8" />
              </div>
              <Badge variant="destructive" className="mx-auto px-3 py-1">
                Audio Violation {proctoring.audioOverlay.strikeNumber} of{" "}
                {proctoring.audioOverlay.maxStrikes}
              </Badge>
              <CardTitle className="text-xl text-white">
                {proctoring.audioOverlay.title}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 text-center">
              <p className="text-sm leading-relaxed text-slate-200">
                {proctoring.audioOverlay.message}
              </p>

              <div className="rounded-xl border border-red-500/40 bg-red-950/50 p-3 text-xs text-slate-200 space-y-1.5">
                <div>
                  Detected:{" "}
                  <span className="font-semibold text-amber-300">
                    {proctoring.audioOverlay.detail}
                  </span>
                </div>
                {proctoring.audioOverlay.matchedPhrase && (
                  <div className="rounded-lg bg-red-900/60 px-2.5 py-1.5 font-mono text-[11px] text-red-100 border border-red-500/30">
                    Matched speech: &ldquo;{proctoring.audioOverlay.matchedPhrase}&rdquo;
                  </div>
                )}
              </div>

              <Button
                type="button"
                size="lg"
                onClick={proctoring.continueFromAudioViolation}
                className="min-h-[44px] w-full bg-indigo-600 text-white hover:bg-indigo-500 transition-all duration-200"
              >
                <Mic className="h-4 w-4" />
                Continue Exam
              </Button>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Step 3 Feature A: Prohibited Device Overlay */}
      {!proctoring.faceOverlay &&
        !proctoring.audioOverlay &&
        proctoring.deviceOverlay && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-sm transition-all duration-200 ease-out">
            <Card className="w-full max-w-md border-amber-500/70 bg-slate-900/95 text-white shadow-2xl transition-all duration-200 ease-out">
              <CardHeader className="text-center space-y-3">
                <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-red-500/20 text-red-400 ring-1 ring-red-500/40">
                  <Smartphone className="h-8 w-8" />
                </div>
                <Badge variant="destructive" className="mx-auto px-3 py-1">
                  Device Violation {proctoring.deviceOverlay.strikeNumber} of{" "}
                  {proctoring.deviceOverlay.maxStrikes}
                </Badge>
                <CardTitle className="text-xl text-white">
                  {proctoring.deviceOverlay.title}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4 text-center">
                <p className="text-sm leading-relaxed text-slate-200">
                  {proctoring.deviceOverlay.message}
                </p>

                <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-3 text-xs text-slate-300">
                  Detected:{" "}
                  <span className="font-semibold text-amber-300">
                    {proctoring.deviceOverlay.detail}
                  </span>
                </div>

                <Button
                  type="button"
                  size="lg"
                  onClick={proctoring.continueFromDeviceViolation}
                  className="min-h-[44px] w-full bg-indigo-600 text-white hover:bg-indigo-500 transition-all duration-200"
                >
                  <Smartphone className="h-4 w-4" />
                  Continue Exam
                </Button>
              </CardContent>
            </Card>
          </div>
        )}

      {/* Step 4 Identity & Crowd Violation Overlay */}
      {!proctoring.faceOverlay &&
        !proctoring.audioOverlay &&
        !proctoring.deviceOverlay &&
        proctoring.identityOverlay && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-sm transition-all duration-200 ease-out">
            <Card className="w-full max-w-md border-amber-500/70 bg-slate-900/95 text-white shadow-2xl transition-all duration-200 ease-out">
              <CardHeader className="text-center space-y-3">
                <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-red-500/20 text-red-400 ring-1 ring-red-500/40">
                  {proctoring.identityOverlay.reason === "multiple_people" ? (
                    <Users className="h-8 w-8" />
                  ) : (
                    <ShieldAlert className="h-8 w-8" />
                  )}
                </div>
                <Badge variant="destructive" className="mx-auto px-3 py-1">
                  Identity Violation {proctoring.identityOverlay.strikeNumber}{" "}
                  of {proctoring.identityOverlay.maxStrikes}
                </Badge>
                <CardTitle className="text-xl text-white">
                  {proctoring.identityOverlay.title}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4 text-center">
                <p className="text-sm leading-relaxed text-slate-200">
                  {proctoring.identityOverlay.message}
                </p>

                <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-3 text-xs text-slate-300">
                  Detail:{" "}
                  <span className="font-semibold text-amber-300">
                    {proctoring.identityOverlay.detail}
                  </span>
                </div>

                <Button
                  type="button"
                  size="lg"
                  onClick={proctoring.continueFromIdentityViolation}
                  className="min-h-[44px] w-full bg-indigo-600 text-white hover:bg-indigo-500 transition-all duration-200"
                >
                  <UserCheck className="h-4 w-4" />
                  Continue Exam
                </Button>
              </CardContent>
            </Card>
          </div>
        )}

      {/* Browser / Fullscreen Alert Overlay */}
      {!proctoring.faceOverlay &&
        !proctoring.audioOverlay &&
        !proctoring.deviceOverlay &&
        !proctoring.identityOverlay &&
        proctoring.browserOverlay && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-sm transition-all duration-200 ease-out">
            <Card className="w-full max-w-md border-indigo-500/60 bg-slate-900/95 text-white shadow-2xl transition-all duration-200 ease-out">
              <CardHeader className="text-center space-y-3">
                <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-500/20 text-amber-400">
                  <AlertTriangle className="h-8 w-8" />
                </div>
                <Badge variant="warning" className="mx-auto">
                  Environment Alert
                </Badge>
                <CardTitle className="text-xl text-white">
                  {proctoring.browserOverlay.title}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4 text-center">
                <p className="text-sm leading-relaxed text-slate-300">
                  {proctoring.browserOverlay.message}
                </p>
                <Button
                  type="button"
                  size="lg"
                  onClick={proctoring.dismissBrowserOverlay}
                  className="min-h-[44px] w-full bg-indigo-600 text-white hover:bg-indigo-500 transition-all duration-200"
                >
                  {proctoring.browserOverlay.requiresFullscreenRestore ? (
                    <>
                      <Maximize2 className="h-4 w-4" />
                      Re-enter Fullscreen &amp; Continue
                    </>
                  ) : (
                    <>
                      <Eye className="h-4 w-4" />
                      Continue Exam
                    </>
                  )}
                </Button>
              </CardContent>
            </Card>
          </div>
        )}

      {/* Non-blocking In-App Submit Confirmation Modal (avoids window.confirm fullscreen exit) */}
      {confirmSubmitOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-sm transition-all duration-200 ease-out">
          <Card className="w-full max-w-md border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900 transition-all duration-200 ease-out">
            <CardHeader className="text-center space-y-2">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-600 dark:bg-emerald-950 dark:text-emerald-400">
                <Send className="h-6 w-6" />
              </div>
              <CardTitle className="text-xl">Submit Final Exam?</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 text-center">
              <p className="text-sm text-slate-600 dark:text-slate-300">
                You have answered{" "}
                <span className="font-bold text-slate-900 dark:text-white">
                  {answeredCount} of {orderedQuestions.length}
                </span>{" "}
                questions. Once submitted, your answers are final and camera/mic monitoring stops immediately.
              </p>
              <div className="flex flex-col gap-2.5 sm:flex-row">
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-[44px] flex-1"
                  disabled={submitting}
                  onClick={() => setConfirmSubmitOpen(false)}
                >
                  Continue Answering
                </Button>
                <Button
                  type="button"
                  variant="success"
                  className="min-h-[44px] flex-1"
                  disabled={submitting}
                  onClick={() => void handleFinishExam("submitted")}
                >
                  {submitting ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Send className="h-4 w-4" />
                  )}
                  Confirm &amp; Submit
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Teacher Remote Warning Banner */}
      {attempt.teacherWarning && (
        <div className="sticky top-0 z-40 border-b border-amber-400 bg-amber-500 px-4 py-3 text-slate-950 shadow-md">
          <div className="mx-auto flex max-w-7xl items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 text-sm font-semibold">
              <AlertTriangle className="h-5 w-5 shrink-0" />
              <span>Proctor Message: {attempt.teacherWarning.message}</span>
            </div>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="min-h-[36px]"
              onClick={() => void dismissTeacherWarning(attempt.id).catch(() => {})}
            >
              Acknowledge
            </Button>
          </div>
        </div>
      )}

      {/* Mobile-First Sticky Exam & Proctoring Header */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-md dark:border-slate-800 dark:bg-slate-900/95">
        <div className="mx-auto flex max-w-7xl flex-col gap-2 px-3 py-2 sm:px-6 sm:py-2.5 md:flex-row md:items-center md:justify-between">
          <div className="flex items-center justify-between gap-2 min-w-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <ExamVideoPreview
                videoRef={videoRef}
                gazeOk={proctoring.gazeTelemetry.status === "ok"}
              />
              <div className="min-w-0">
                <p className="truncate text-xs font-bold text-slate-900 dark:text-white sm:text-sm">
                  {exam.title}
                </p>
                <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                  <span className="inline-flex items-center gap-1">
                    <Lock className="h-3 w-3 text-indigo-500" />
                    Exam Session
                  </span>
                  {proctoring.modelsLoading && (
                    <span className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400">
                      <Loader2 className="h-3 w-3 animate-spin" />
                      <span className="hidden sm:inline">
                        {proctoring.modelStatus}
                      </span>
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Timer + Palette toggle stay pinned & accessible right on mobile top row */}
            <div className="flex items-center gap-1.5 md:hidden">
              <ExamTimer
                startedAtMs={startedAtMs}
                durationMinutes={exam.durationMinutes}
                initialBackupRemainingSec={initialBackupRemainingSec}
                paused={Boolean(finalResult || pendingSync)}
                variant="mobile"
              />
              <Button
                type="button"
                size="icon"
                variant="outline"
                className="min-h-[40px] min-w-[40px]"
                onClick={() => setMobilePaletteOpen(true)}
                aria-label="Open question palette"
              >
                <Grid className="h-4 w-4" />
              </Button>
            </div>
          </div>

          <ProctoringStatusBar
            visionStatus={proctoring.visionStatus}
            activeFaceStrikes={activeFaceStrikes}
            micStatus={proctoring.micStatus}
            speechSupported={proctoring.speechSupported}
            speechGuardStatus={proctoring.speechGuardStatus}
            contextKeywordCount={proctoring.contextKeywordCount}
            hasSpokenAlert={Boolean(proctoring.spokenAlert)}
            activeAudioStrikes={activeAudioStrikes}
            deviceDetectorStatus={proctoring.deviceDetectorStatus}
            hasScreenShieldAlert={Boolean(proctoring.screenShieldAlert)}
            activeDeviceStrikes={activeDeviceStrikes}
            locationStatus={proctoring.locationStatus}
            hasLocationAlert={Boolean(proctoring.locationAlert)}
            activeLocationStrikes={activeLocationStrikes}
            identityGuardStatus={proctoring.identityGuardStatus}
            liveFaceCount={proctoring.liveFaceCount}
            activeIdentityStrikes={activeIdentityStrikes}
            effectiveMaxStrikes={effectiveMaxStrikes}
            subscribeMicLevel={proctoring.subscribeMicLevel}
            subscribeIdentityMatch={proctoring.subscribeIdentityMatch}
            startedAtMs={startedAtMs}
            durationMinutes={exam.durationMinutes}
            initialBackupRemainingSec={initialBackupRemainingSec}
            timerPaused={Boolean(finalResult || pendingSync)}
            onTickRemainingSec={handleTimerTickRemainingSec}
            onFiveSecondPersist={handleTimerFiveSecondPersist}
            onTimerExpire={handleTimerExpire}
            onReArmAudioGuard={proctoring.reArmAudioGuardFromGesture}
          />
        </div>
      </header>

      {/* Desktop Fullscreen Return Prompt Banner */}
      {proctoring.isFullscreenExited && !proctoring.isBlurred && (
        <div className="mx-auto mt-3 w-full max-w-7xl px-4 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500 bg-amber-500/95 px-4 py-2.5 text-xs font-bold text-slate-950 shadow-md sm:text-sm">
            <span className="flex items-center gap-2.5">
              <Maximize2 className="h-4 w-4 shrink-0" />
              <span>
                Fullscreen mode exited — please keep your exam window in
                fullscreen mode at all times.
              </span>
            </span>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => void proctoring.returnToFullscreen()}
              className="min-h-[34px] bg-slate-950 text-white hover:bg-slate-800"
            >
              <Maximize2 className="h-3.5 w-3.5" />
              Return to Fullscreen
            </Button>
          </div>
        </div>
      )}

      {/* Stage 1 (Non-Strike) Yellow Pre-Warning Toast Banner */}
      {proctoring.yellowPreWarning && !proctoring.isBlurred && (
        <div className="mx-auto mt-3 w-full max-w-7xl px-4 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-amber-400 bg-amber-100/95 px-4 py-2.5 text-xs font-semibold text-amber-950 shadow-sm sm:text-sm dark:border-amber-600/80 dark:bg-amber-950/85 dark:text-amber-100">
            <span className="flex items-center gap-2.5">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <span>{proctoring.yellowPreWarning.message}</span>
            </span>
            {proctoring.yellowPreWarning.category === "location_shift" ? (
              <BackgroundReminderCountdownBadge
                subscribeBackgroundCountdown={
                  proctoring.subscribeBackgroundCountdown
                }
              />
            ) : (
              <span className="rounded-md bg-amber-200/80 px-2 py-0.5 font-mono text-[11px] font-bold text-amber-900 dark:bg-amber-900/70 dark:text-amber-200">
                Pre-Warning • 0 Strikes Logged
              </span>
            )}
          </div>
        </div>
      )}

      {/* Non-Blocking Red Warning Banner for Head Turn/Pitch (>1s), Multiple People (<1s), and Unauthorized Person (<1s, 3 Chances) */}
      {proctoring.faceAlert && (
        <div className="mx-auto mt-3 w-full max-w-7xl px-4 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-500 bg-red-600 px-4 py-3 text-xs sm:text-sm font-bold text-white shadow-lg">
            <span className="flex items-center gap-2.5">
              {proctoring.faceAlert.type === "multiple_faces" ? (
                <Users className="h-5 w-5 shrink-0 animate-pulse" />
              ) : (
                <AlertTriangle className="h-5 w-5 shrink-0 animate-pulse" />
              )}
              <span>{proctoring.faceAlert.message}</span>
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <span className="rounded-lg bg-red-800/80 px-2.5 py-1 font-mono text-xs">
                Strike {proctoring.faceAlert.strikeNumber}/
                {proctoring.faceAlert.maxChances} (
                {proctoring.faceAlert.remainingChances} left)
              </span>
              <button
                type="button"
                onClick={proctoring.dismissFaceAlert}
                className="rounded-lg bg-white/15 px-2 py-1 text-xs font-semibold hover:bg-white/25"
              >
                Dismiss
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Immediate Red Warning Alert Banner on Screenshot / Screen Capture / AI Electronic Device (3 Chances) / Tampering */}
      {proctoring.screenShieldAlert && (
        <div className="mx-auto mt-3 w-full max-w-7xl px-4 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-500 bg-red-600 px-4 py-3 text-xs sm:text-sm font-bold text-white shadow-lg">
            <span className="flex items-center gap-2.5">
              <Smartphone className="h-5 w-5 shrink-0 animate-pulse" />
              <span>{proctoring.screenShieldAlert.message}</span>
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <span className="rounded-lg bg-red-800/80 px-2.5 py-1 font-mono text-xs">
                Device Strike {proctoring.screenShieldAlert.strikeNumber}/
                {proctoring.screenShieldAlert.maxChances} (
                {proctoring.screenShieldAlert.remainingChances} left)
              </span>
              <button
                type="button"
                onClick={proctoring.dismissScreenShieldAlert}
                className="rounded-lg bg-white/15 px-2 py-1 text-xs font-semibold hover:bg-white/25"
              >
                Dismiss
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Immediate Red Warning Alert Banner on Identity Mismatch */}
      {proctoring.identityGuardStatus === "mismatch" && !proctoring.faceAlert && (
        <div className="mx-auto mt-3 w-full max-w-7xl px-4 sm:px-6">
          <div className="flex items-center justify-between gap-3 rounded-xl border border-red-500 bg-red-600 px-4 py-3 text-xs sm:text-sm font-bold text-white shadow-lg">
            <span className="flex items-center gap-2.5">
              <AlertTriangle className="h-5 w-5 shrink-0 animate-bounce" />
              <span>
                UNAUTHORIZED PERSON DETECTED: Live face does not match registered student (
                <IdentityMatchPercentText
                  subscribeIdentityMatch={proctoring.subscribeIdentityMatch}
                />{" "}
                match). Violation recorded &amp; sent to Proctor War Room!
              </span>
            </span>
            <span className="shrink-0 rounded-lg bg-red-800/80 px-2.5 py-1 font-mono text-xs">
              Strike {activeIdentityStrikes}/3
            </span>
          </div>
        </div>
      )}

      {/* Immediate Red Warning Alert Banner on Spoken Exam Content / Voice Assistant */}
      {proctoring.spokenAlert && (
        <div className="mx-auto mt-3 w-full max-w-7xl px-4 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-500 bg-red-600 px-4 py-3 text-xs sm:text-sm font-bold text-white shadow-lg">
            <span className="flex items-center gap-2.5">
              <Mic className="h-5 w-5 shrink-0 animate-pulse" />
              <span>{proctoring.spokenAlert.message}</span>
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <span className="rounded-lg bg-red-800/80 px-2.5 py-1 font-mono text-xs">
                Audio Strike {activeAudioStrikes}/{effectiveMaxStrikes}
              </span>
              <button
                type="button"
                onClick={proctoring.dismissSpokenAlert}
                className="rounded-lg bg-white/15 px-2 py-1 text-xs font-semibold hover:bg-white/25"
              >
                Dismiss
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Immediate Red Warning Alert Banner on Background Change / Relocation (3 Chances) */}
      {proctoring.locationAlert && (
        <div className="mx-auto mt-3 w-full max-w-7xl px-4 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-500 bg-red-600 px-4 py-3 text-xs sm:text-sm font-bold text-white shadow-lg">
            <span className="flex items-center gap-2.5">
              <MapPin className="h-5 w-5 shrink-0 animate-pulse" />
              <span>
                {proctoring.locationAlert.message} —{" "}
                <span className="font-normal text-red-100">
                  {proctoring.locationAlert.detail}
                </span>
              </span>
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <span className="rounded-lg bg-red-800/80 px-2.5 py-1 font-mono text-xs">
                Location Strike {proctoring.locationAlert.strikeNumber}/
                {proctoring.locationAlert.maxChances} (
                {proctoring.locationAlert.remainingChances} left)
              </span>
              <button
                type="button"
                onClick={proctoring.dismissLocationAlert}
                className="rounded-lg bg-white/15 px-2 py-1 text-xs font-semibold hover:bg-white/25"
              >
                Dismiss
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Non-blocking Live Alert Toasts */}
      {(networkUnstable || isOffline) && (
        <div className="mx-auto mt-3 w-full max-w-7xl px-4 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
            <span className="flex items-center gap-2">
              <WifiOff className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <span>
                Connection unstable — answers saved locally, retrying...
              </span>
            </span>
            <button
              type="button"
              onClick={() => void flushPendingOfflineOperations()}
              disabled={retryingQueue}
              className="inline-flex items-center gap-1 rounded-lg border border-amber-400/60 bg-white/70 px-2.5 py-1 text-[11px] font-semibold text-amber-900 hover:bg-white dark:bg-amber-900/40 dark:text-amber-100"
            >
              <RefreshCw
                className={`h-3 w-3 ${retryingQueue ? "animate-spin" : ""}`}
              />
              {retryingQueue ? "Retrying..." : "Retry Now"}
            </button>
          </div>
        </div>
      )}
      {submitError && (
        <div className="mx-auto mt-3 w-full max-w-7xl px-4 sm:px-6">
          <div className="flex items-center justify-between gap-2 rounded-xl border border-red-300 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
            <span className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              {submitError}
            </span>
            <button
              type="button"
              onClick={() => setSubmitError(null)}
              className="font-semibold underline"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}
      {proctoring.visionError && (
        <div className="mx-auto mt-3 w-full max-w-7xl px-4 sm:px-6">
          <div className="flex items-center gap-2 rounded-xl border border-red-300 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>
              AI Proctoring Model Failed to Load: {proctoring.visionError}
            </span>
          </div>
        </div>
      )}
      {proctoring.deviceDetectorError && (
        <div className="mx-auto mt-3 w-full max-w-7xl px-4 sm:px-6">
          <div className="flex items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300">
            <Smartphone className="h-4 w-4 shrink-0" />
            <span>
              AI Device Scanner Failed to Load: {proctoring.deviceDetectorError}
            </span>
          </div>
        </div>
      )}

      {proctoring.micWarning && (
        <div className="mx-auto mt-3 w-full max-w-7xl px-4 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-300 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
            <span className="flex items-center gap-2">
              <Mic className="h-4 w-4 shrink-0" />
              {proctoring.micWarning}
            </span>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              onClick={proctoring.reEnableMicrophone}
              className="min-h-[36px] px-2.5 text-xs"
            >
              Re-enable Microphone
            </Button>
          </div>
        </div>
      )}
      {proctoring.recentAlert && !proctoring.isBlurred && (
        <div className="mx-auto mt-3 w-full max-w-7xl px-4 sm:px-6">
          <div className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-medium text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>Proctor Event Logged: {proctoring.recentAlert}</span>
          </div>
        </div>
      )}

      {/* Main Responsive Split Grid */}
      <main
        className={`mx-auto grid w-full max-w-7xl flex-1 grid-cols-1 gap-6 px-3 py-4 sm:px-6 sm:py-6 lg:grid-cols-12 transition-all duration-200 ease-out ${
          proctoring.isBlurred ? "blur-xl pointer-events-none select-none" : ""
        }`}
      >
        <section className="flex flex-col justify-between gap-4 lg:col-span-8">
          {currentQuestion && (
            <QuestionCardPanel
              question={currentQuestion}
              questionIndex={currentIndex}
              totalQuestions={orderedQuestions.length}
              optionOrder={optionOrderForCurrent}
              selectedOptionIndex={answers[currentQuestion.id]}
              isMarkedForReview={markedForReview.includes(currentQuestion.id)}
              onSelectOption={handleSelectOption}
              onToggleMarkReview={handleToggleMarkReview}
            />
          )}

          {/* Thumb-Friendly Bottom Controls */}
          <QuestionNavControls
            currentIndex={currentIndex}
            totalQuestions={orderedQuestions.length}
            answeredCount={answeredCount}
            submitting={submitting}
            onPrev={handlePrevQuestion}
            onNext={handleNextQuestion}
            onRequestSubmit={handleRequestSubmit}
          />
        </section>

        {/* Desktop Sidebar */}
        <aside className="hidden space-y-4 lg:col-span-4 lg:block">
          <ProctoringTelemetrySidebar
            livekitStatus={livekit.status}
            gazeStatus={proctoring.gazeTelemetry.status}
            gazeReason={proctoring.gazeTelemetry.reason}
            identityGuardStatus={proctoring.identityGuardStatus}
            liveFaceCount={proctoring.liveFaceCount}
            activeIdentityStrikes={activeIdentityStrikes}
            effectiveMaxStrikes={effectiveMaxStrikes}
            subscribeMicLevel={proctoring.subscribeMicLevel}
            subscribeIdentityMatch={proctoring.subscribeIdentityMatch}
            fallbackNotices={proctoring.fallbackNotices}
          />

          <QuestionPaletteCard
            questions={orderedQuestions}
            answers={answers}
            markedForReview={markedForReview}
            currentIndex={currentIndex}
            submitting={submitting}
            onSelectIndex={goToQuestion}
            onRequestSubmit={handleRequestSubmit}
          />
        </aside>
      </main>

      {/* Mobile Question Palette Drawer */}
      {mobilePaletteOpen && (
        <div className="fixed inset-0 z-50 lg:hidden transition-all duration-200 ease-out">
          <div
            className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs"
            onClick={() => setMobilePaletteOpen(false)}
          />
          <div className="fixed inset-x-0 bottom-0 rounded-t-3xl border-t border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-800 dark:bg-slate-900">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                Question Palette ({answeredCount}/{orderedQuestions.length})
              </h3>
              <button
                type="button"
                onClick={() => setMobilePaletteOpen(false)}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-slate-500"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="grid grid-cols-6 gap-2 max-h-64 overflow-y-auto pb-2">
              {orderedQuestions.map((q, idx) => {
                const isCurrent = idx === currentIndex;
                const isAnswered = answers[q.id] !== undefined;
                const isMarked = markedForReview.includes(q.id);
                return (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() => goToQuestion(idx)}
                    className={`min-h-[44px] rounded-xl text-xs font-bold transition-all duration-200 ease-out ${
                      isCurrent
                        ? "bg-indigo-600 text-white"
                        : isMarked
                          ? "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                          : isAnswered
                            ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                            : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                    }`}
                  >
                    {idx + 1}
                  </button>
                );
              })}
            </div>
            <Button
              type="button"
              variant="success"
              className="mt-4 min-h-[44px] w-full transition-all duration-200 ease-out"
              disabled={submitting}
              onClick={handleRequestSubmit}
            >
              <Send className="h-4 w-4" />
              Submit Exam
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
