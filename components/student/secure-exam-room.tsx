"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Bookmark,
  BookOpenText,
  Camera,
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
  Maximize2,
  Mic,
  Radio,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Sun,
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
import {
  useProctoring,
  CATEGORY_STRIKE_LIMIT,
  PROCTORING_CATEGORY_TITLES,
  type ActiveViolationCardState,
  type CategoryStrikeMap,
  type ProctoringCategoryKey,
  type ProctoringReminderUiState,
} from "@/hooks/use-proctoring";
import {
  dismissTeacherWarning,
  finalizeAttempt,
  flushExamOfflineQueue,
  recordViolation,
  subscribeAttempt,
  syncAttemptProgress,
} from "@/lib/firebase-db";
import { loadLocalEnrolledFace } from "@/lib/fast-face-engine";
import { getFirebaseAuth } from "@/lib/firebase";
import { formatPktDateTime, parseIsoTimestampMs } from "@/lib/exam-availability";
import {
  evaluateAttempt,
  getSecuritySettingsFromExam,
  resolveExamReminderSettings,
  normalizeQuestionToPortal,
} from "@/lib/exam-grading";
import {
  buildAntiPatternSessionLayout,
  enforceTwoPhaseOnSavedOrder,
  resolveDisplayedOptionIndices,
} from "@/lib/mcq-randomizer";
import {
  addLockedQuestionId,
  clearStoredExitAttemptStrikes,
  evaluateExitAttemptStrike,
  EXIT_ATTEMPT_DEBOUNCE_MS,
  EXIT_ATTEMPT_MAX_STRIKES,
  EXIT_TERMINATED_MESSAGE,
  EXIT_TERMINATION_REASON_CODE,
  isElementInsideHelpSupport,
  readStoredExitAttemptStrikes,
  shouldLockQuestionOnLeave,
  writeStoredExitAttemptStrikes,
} from "@/lib/proctoring/exam-session-guards";
import {
  addFullscreenChangeListener,
  clearStoredFullscreenExits,
  exitBrowserFullscreen,
  FULLSCREEN_EXIT_DEBOUNCE_MS,
  FULLSCREEN_EXIT_MAX_STRIKES,
  FULLSCREEN_TERMINATED_MESSAGE,
  FULLSCREEN_TERMINATION_REASON_CODE,
  isDocumentInFullscreen,
  isFullscreenApiSupported,
  readStoredFullscreenExits,
  requestBrowserFullscreen,
  writeStoredFullscreenExits,
} from "@/lib/proctoring/fullscreen";
import {
  applyMobileInlineVideoAttributes,
  isWithinMobileBootGrace,
  MOBILE_BOOT_GRACE_MS,
  shouldIgnoreExamLifecycleEvent,
  shouldUseMobileSecureMode,
} from "@/lib/proctoring/mobile-exam-safety";
import { extractProctoringQuestionContext } from "@/lib/proctoring/voice-guard-utils";
import type { GazeTelemetry } from "@/lib/proctoring/head-gaze-tracker";
import {
  clearOfflineQueue,
  enqueueOfflineMutation,
  readOfflineQueue,
} from "@/lib/resilient-network";
import { formatDuration, generateId, toEpochMs } from "@/lib/utils";
import { normalizeReadableExamText } from "@/lib/utils/shared-context";
import {
  evaluateRetakeEligibility,
  formatStudentRetakeActionLabel,
  resolveExamRetakePolicy,
  type RetakeEligibilityResult,
} from "@/lib/utils/retake-policy";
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
  preFlightFaceSnapshot?: string | null;
  onRetake?: () => void;
}

interface LocalExamBackup {
  answers: Record<string, number>;
  answersByOptionId?: Record<string, string>;
  writtenAnswers?: Record<string, string>;
  currentIndex: number;
  markedForReview: string[];
  lockedQuestionIds?: string[];
  remainingSec: number;
  strikes: number;
  faceStrikes: number;
  audioStrikes: number;
  deviceStrikes: number;
  locationStrikes: number;
  identityStrikes: number;
  questionOrder?: string[];
  optionOrders?: Record<string, number[]>;
  optionOrderByQuestionId?: Record<string, string[]>;
  categoryStrikes?: Partial<CategoryStrikeMap>;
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
        answersByOptionId:
          parsed.answersByOptionId && typeof parsed.answersByOptionId === "object"
            ? parsed.answersByOptionId
            : {},
        writtenAnswers:
          parsed.writtenAnswers && typeof parsed.writtenAnswers === "object"
            ? parsed.writtenAnswers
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
        lockedQuestionIds: Array.isArray(parsed.lockedQuestionIds)
          ? parsed.lockedQuestionIds.filter(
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
        categoryStrikes:
          parsed.categoryStrikes && typeof parsed.categoryStrikes === "object"
            ? parsed.categoryStrikes
            : undefined,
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
  backupRemainingSec: number | null,
  scheduledEndMs: number | null = null
): number {
  const durationEndMs = startedAtMs + durationMinutes * 60_000;
  const effectiveEndMs =
    scheduledEndMs !== null && Number.isFinite(scheduledEndMs)
      ? Math.min(durationEndMs, scheduledEndMs)
      : durationEndMs;
  const serverLeft = Math.max(0, Math.floor((effectiveEndMs - Date.now()) / 1000));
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
  scheduledEndMs?: number | null;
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
  scheduledEndMs = null,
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
      initialBackupRemainingSec,
      scheduledEndMs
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
      initialBackupRemainingSec,
      scheduledEndMs
    );
    const targetEndMs = Date.now() + initialLeft * 1000;
    let tickCount = 0;

    if (isPrimary) {
      onTickRef.current?.(initialLeft);
      if (initialLeft === 0) {
        onExpireRef.current?.();
        return;
      }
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
    scheduledEndMs,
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
  subscribeGazeTelemetry,
}: {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  subscribeGazeTelemetry: (cb: (telemetry: GazeTelemetry) => void) => () => void;
}) {
  const dotRef = React.useRef<HTMLSpanElement | null>(null);

  React.useEffect(() => {
    const resumeIfPaused = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      const v = videoRef.current;
      if (v && v.srcObject && v.paused) {
        void v.play().catch(() => {});
      }
    };
    document.addEventListener("visibilitychange", resumeIfPaused);
    window.addEventListener("orientationchange", resumeIfPaused);
    window.addEventListener("resize", resumeIfPaused);
    return () => {
      document.removeEventListener("visibilitychange", resumeIfPaused);
      window.removeEventListener("orientationchange", resumeIfPaused);
      window.removeEventListener("resize", resumeIfPaused);
    };
  }, [videoRef]);

  React.useEffect(() => {
    return subscribeGazeTelemetry((telemetry) => {
      if (!dotRef.current) return;
      dotRef.current.className = `absolute right-1 top-1 h-2 w-2 rounded-full ${
        telemetry.status === "ok"
          ? "bg-emerald-400"
          : "bg-red-500 animate-ping"
      }`;
    });
  }, [subscribeGazeTelemetry]);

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
        ref={dotRef}
        className="absolute right-1 top-1 h-2 w-2 rounded-full bg-emerald-400"
      />
    </div>
  );
});

/**
 * LAYER 1:
 * 1. Pre-Mounted Zero-Latency DOM-Ref Blackout Curtain (`position: fixed; inset: 0; z-index: 99999; background: #020617; display: none;`)
 * 2. Anti-Tampering `MutationObserver` Watchdog scoped strictly to the blackout curtain node.
 */
const ForensicWatermarkAndBlackoutShield = React.memo(
  function ForensicWatermarkAndBlackoutShield({
    hostContainerRef,
    blackoutRef,
    isInternalOverlayUpdateRef,
    isBlackoutActiveRef,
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
    const isRestoringRef = React.useRef(false);
    const onTamperingRef = React.useRef(onTamperingDetected);

    React.useEffect(() => {
      onTamperingRef.current = onTamperingDetected;
    }, [onTamperingDetected]);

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

    // Anti-Tampering MutationObserver Watchdog (strictly scoped to blackout curtain node only)
    React.useEffect(() => {
      if (typeof MutationObserver === "undefined") return;
      const host = hostContainerRef.current;
      if (!host) return;

      const enforceSecurityOverlayIntegrity = () => {
        if (isRestoringRef.current || isInternalOverlayUpdateRef.current) {
          return;
        }
        try {
          const bo = blackoutRef.current;
          let tamperedReason: string | null = null;
          const bodyContainsHost =
            typeof document !== "undefined" &&
            document.body &&
            document.body.contains(host);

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
        const bo = blackoutRef.current;

        let touchesProtectedNode = false;
        for (let i = 0; i < mutations.length; i += 1) {
          const m = mutations[i];
          if (m.type === "attributes") {
            if (m.target === bo) {
              touchesProtectedNode = true;
              break;
            }
          } else if (m.type === "childList" && m.removedNodes.length > 0) {
            for (let j = 0; j < m.removedNodes.length; j += 1) {
              const removed = m.removedNodes[j];
              if (
                removed === bo ||
                (removed instanceof Element && bo && removed.contains(bo))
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

    return (
      /* LAYER 1: Pre-Mounted Zero-Latency DOM-Ref Blackout Curtain (< 1ms direct display flip) */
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
            capture overlays are strictly prohibited during HES Examination System and
            are logged immediately to the Proctor War Room.
          </p>
        </div>
      </div>
    );
  }
);

const ViolationOverlayCard = React.memo(function ViolationOverlayCard({
  card,
  onAcknowledge,
  onViewSubmission,
}: {
  card: ActiveViolationCardState | null;
  onAcknowledge: () => void;
  onViewSubmission: () => void;
}) {
  if (!card) return null;

  const isMasterExit = card.violationType === "exam_exit_attempt";
  const isTerminated = card.isTerminated || card.strikeNumber >= card.maxStrikes;
  const slotArray = Array.from(
    { length: Math.max(1, card.maxStrikes) },
    (_, i) => i + 1
  );
  const isVoiceGuard = card.category === "voice_context";
  const isFaceOutOfFrame = card.category === "face_out_of_frame";
  const strikeStatusText = isMasterExit
    ? isTerminated
      ? `Strike ${card.maxStrikes} of ${card.maxStrikes} — Exam Terminated`
      : `Strike ${card.strikeNumber} of ${card.maxStrikes} — Final Warning`
    : isFaceOutOfFrame
      ? isTerminated
        ? `Strike ${card.maxStrikes} of ${card.maxStrikes} — Face Out of Frame (Exam Terminated)`
        : `Strike ${card.strikeNumber} of ${card.maxStrikes} — Face Out of Frame`
      : isVoiceGuard
        ? isTerminated
          ? `Strike ${card.maxStrikes} of ${card.maxStrikes} — Voice Guard (Exam Terminated)`
          : `Strike ${card.strikeNumber} of ${card.maxStrikes} — Voice Guard`
        : card.strikeNumber <= 1
          ? `Strike 1 of ${card.maxStrikes} — 2 chances remaining for this violation`
          : card.strikeNumber === 2
            ? `Strike 2 of ${card.maxStrikes} — Final warning (1 chance remaining)`
            : `Strike ${card.maxStrikes} of ${card.maxStrikes} — Exam Terminated`;

  return (
    <div
      data-sentinel-violation-card="true"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="sentinel-violation-card-title"
      style={{
        position: "fixed",
        inset: 0,
        backdropFilter: "blur(14px)",
        WebkitBackdropFilter: "blur(14px)",
        background: isMasterExit ? "rgba(18, 0, 4, 0.80)" : "rgba(0, 0, 0, 0.76)",
      }}
      className="z-[80] flex items-center justify-center p-4 select-none"
    >
      <div
        className={`w-[min(92vw,380px)] aspect-square rounded-2xl border-2 p-5 sm:p-6 text-center text-white flex flex-col items-center justify-between ${
          isMasterExit
            ? "border-rose-500 bg-[#14060A]/98 shadow-[0_0_64px_rgba(225,29,72,0.52)]"
            : "border-red-500/80 bg-nav shadow-[0_0_55px_rgba(239,68,68,0.38)]"
        }`}
      >
        {/* 1. Prominent Violation Sign */}
        <div className="flex flex-col items-center gap-2">
          <div className="flex h-14 w-14 sm:h-16 sm:w-16 items-center justify-center rounded-full bg-red-500/20 text-red-400 ring-2 ring-red-500/60 shadow-[0_0_24px_rgba(239,68,68,0.4)]">
            {isTerminated ? (
              <ShieldAlert className="h-8 w-8 sm:h-9 sm:w-9 text-red-400" />
            ) : (
              <AlertTriangle className="h-8 w-8 sm:h-9 sm:w-9 text-red-400" />
            )}
          </div>

          {/* 2. Violation Category Title */}
          <h2
            id="sentinel-violation-card-title"
            className="text-base sm:text-lg font-extrabold tracking-tight text-white leading-snug"
          >
            {card.categoryTitle}
          </h2>
        </div>

        {/* 3. Exact Violation Details */}
        <div className="w-full rounded-xl border border-red-500/40 bg-black/75 px-3 py-2.5 text-xs sm:text-sm font-medium text-zinc-100 leading-snug line-clamp-4">
          {card.detail}
        </div>

        {/* 4. Per-Category Strike Meter */}
        <div className="w-full space-y-2">
          <div
            className={`grid gap-2 px-2 ${
              slotArray.length === 2 ? "grid-cols-2" : "grid-cols-3"
            }`}
          >
            {slotArray.map((slot) => {
              const filled = slot <= card.strikeNumber;
              return (
                <div
                  key={slot}
                  className={`h-2.5 rounded-full transition-colors ${
                    filled
                      ? "bg-red-500 shadow-[0_0_12px_rgba(239,68,68,0.75)]"
                      : "bg-white/15"
                  }`}
                />
              );
            })}
          </div>
          <p
            className={`text-xs sm:text-xs font-bold ${
              isTerminated || isMasterExit ? "text-red-300" : "text-amber-300"
            }`}
          >
            {strikeStatusText}
          </p>
        </div>

        {/* 5. Action Footer */}
        <div className="w-full pt-1">
          {isTerminated ? (
            <div className="space-y-2">
              <p className="text-xs leading-tight text-red-200/90">
                {isMasterExit
                  ? "Your 2nd exit attempt triggered immediate termination. Answered responses were saved and submitted."
                  : "Maximum 3/3 violations reached in this category. Your answers have been saved and the exam has ended."}
              </p>
              <Button
                type="button"
                size="lg"
                variant="destructive"
                onClick={onViewSubmission}
                className="min-h-[44px] w-full font-bold cursor-pointer"
              >
                View Submission / Exit Exam
              </Button>
            </div>
          ) : (
            <Button
              type="button"
              size="lg"
              variant="destructive"
              onClick={onAcknowledge}
              className="min-h-[44px] w-full font-bold cursor-pointer"
            >
              Acknowledge &amp; Resume Exam
            </Button>
          )}
        </div>
      </div>
    </div>
  );
});

const BlockingReminderOverlay = React.memo(function BlockingReminderOverlay({
  reminderState,
  stream,
  onOkay,
}: {
  reminderState: ProctoringReminderUiState;
  stream: MediaStream | null;
  onOkay: () => void;
}) {
  const miniVideoRef = React.useRef<HTMLVideoElement | null>(null);

  React.useEffect(() => {
    const el = miniVideoRef.current;
    if (!el || !stream || !reminderState.isBlockingBlurActive) return;
    if (el.srcObject !== stream) {
      el.srcObject = stream;
    }
    void el.play().catch(() => {});
  }, [reminderState.isBlockingBlurActive, stream]);

  if (!reminderState.isBlockingBlurActive) return null;

  const isEscalated = reminderState.stage === "ESCALATED_BLUR_MODAL";
  const hasLightingOnly =
    reminderState.activeIssues.length > 0 &&
    reminderState.activeIssues.every(
      (issue) => issue === "low_light" || issue === "dark_identity"
    );

  return (
    <div
      data-sentinel-reminder-modal="true"
      role="dialog"
      aria-modal="true"
      aria-labelledby="hes-reminder-modal-title"
      className="fixed inset-0 z-[75] flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-md select-none"
    >
      <div className="w-full max-w-md rounded-2xl border-2 border-amber-400/80 bg-white p-5 text-slate-900 shadow-2xl sm:p-6 dark:border-amber-500/60 dark:bg-zinc-950 dark:text-zinc-50">
        <div className="flex flex-col items-center text-center gap-3">
          <div
            className={`flex h-12 w-12 items-center justify-center rounded-full ring-2 ${
              isEscalated
                ? "bg-amber-500/15 text-amber-600 ring-amber-500/60 dark:text-amber-400"
                : "bg-amber-100 text-amber-600 ring-amber-300 dark:bg-amber-500/15 dark:text-amber-400 dark:ring-amber-500/40"
            }`}
          >
            {isEscalated ? (
              <AlertTriangle className="h-6 w-6" />
            ) : hasLightingOnly ? (
              <Sun className="h-6 w-6" />
            ) : (
              <Camera className="h-6 w-6" />
            )}
          </div>

          <h2
            id="hes-reminder-modal-title"
            className="text-base font-extrabold tracking-tight text-slate-900 sm:text-lg dark:text-zinc-50"
          >
            {reminderState.title || "Camera Alignment & Lighting Reminder"}
          </h2>

          {/* Crisp UNBLURRED live mini-camera mirror so the student can immediately fix alignment/lighting */}
          <div className="relative h-32 w-44 overflow-hidden rounded-xl border-2 border-amber-400/75 bg-black shadow-inner sm:h-36 sm:w-52">
            <video
              ref={miniVideoRef}
              autoPlay
              playsInline
              muted
              disablePictureInPicture
              controlsList="nodownload nofullscreen noremoteplayback"
              onContextMenu={(e) => e.preventDefault()}
              className="h-full w-full -scale-x-100 object-cover"
            />
            <span className="absolute bottom-1.5 left-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
              Live Camera Preview
            </span>
          </div>

          <p className="w-full rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-medium leading-relaxed text-amber-950 sm:text-sm dark:border-amber-500/30 dark:bg-amber-950/50 dark:text-amber-100">
            {reminderState.message}
          </p>

          <p className="text-xs font-medium text-slate-600 dark:text-zinc-400">
            No violation is being counted while this reminder is open. Fix the issue or click OK to return to your exam.
          </p>

          <Button
            type="button"
            size="lg"
            onClick={onOkay}
            className="min-h-[48px] w-full bg-amber-500 text-slate-950 font-bold hover:bg-amber-400 dark:bg-amber-400 dark:text-slate-950 dark:hover:bg-amber-300 cursor-pointer"
          >
            OK
          </Button>
        </div>
      </div>
    </div>
  );
});

const ProctoringStatusBar = React.memo(function ProctoringStatusBar({
  visionStatus,
  categoryStrikes,
  micStatus,
  speechGuardStatus,
  contextKeywordCount,
  hasSpokenAlert,
  deviceDetectorStatus,
  hasScreenShieldAlert,
  identityGuardStatus,
  subscribeGazeTelemetry,
  subscribeIdentityMatch,
  startedAtMs,
  durationMinutes,
  scheduledEndMs = null,
  initialBackupRemainingSec,
  timerPaused,
  onTickRemainingSec,
  onFiveSecondPersist,
  onTimerExpire,
  onReArmAudioGuard,
}: {
  visionStatus: "loading" | "active" | "error";
  categoryStrikes: CategoryStrikeMap;
  micStatus: string;
  speechSupported: boolean;
  speechGuardStatus: string;
  contextKeywordCount: number;
  hasSpokenAlert: boolean;
  deviceDetectorStatus: "loading" | "active" | "error";
  hasScreenShieldAlert: boolean;
  identityGuardStatus: "verified" | "multiple_people" | "mismatch" | "unverified";
  subscribeGazeTelemetry: (cb: (telemetry: GazeTelemetry) => void) => () => void;
  subscribeIdentityMatch: (cb: (pct: number) => void) => () => void;
  startedAtMs: number;
  durationMinutes: number;
  scheduledEndMs?: number | null;
  initialBackupRemainingSec: number | null;
  timerPaused: boolean;
  onTickRemainingSec: (left: number) => void;
  onFiveSecondPersist: (left: number) => void;
  onTimerExpire: () => void;
  onReArmAudioGuard?: () => void;
}) {
  const faceCountRef = React.useRef<HTMLSpanElement | null>(null);

  React.useEffect(() => {
    return subscribeGazeTelemetry((telemetry) => {
      if (faceCountRef.current) {
        faceCountRef.current.textContent = String(telemetry.faceCount);
      }
    });
  }, [subscribeGazeTelemetry]);

  const headStrikes = categoryStrikes.head_pose ?? 0;
  const faceOutOfFrameStrikes = categoryStrikes.face_out_of_frame ?? 0;
  const multiPeopleStrikes = categoryStrikes.multiple_people ?? 0;
  const unauthPersonStrikes = categoryStrikes.unauthorized_person ?? 0;
  const voiceStrikes = categoryStrikes.voice_context ?? 0;
  const screenStrikes = categoryStrikes.screen_security ?? 0;
  const deviceStrikes = categoryStrikes.electronic_device ?? 0;

  return (
    <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 md:flex-wrap md:justify-end md:overflow-visible md:pb-0">
      <Badge
        variant={
          visionStatus === "error"
            ? "destructive"
            : visionStatus === "loading"
              ? "secondary"
              : headStrikes >= 2
                ? "destructive"
                : headStrikes > 0
                  ? "warning"
                  : "success"
        }
        className="shrink-0 gap-1.5 whitespace-nowrap"
      >
        {visionStatus === "active" && (
          <span className="h-2 w-2 rounded-full bg-success" />
        )}
        {visionStatus === "loading" && (
          <Loader2 className="h-3 w-3 animate-spin" />
        )}
        {visionStatus === "error" ? (
          <span>AI Proctoring Error</span>
        ) : visionStatus === "loading" ? (
          <span>
            AI Loading... | Head: {headStrikes}/{CATEGORY_STRIKE_LIMIT}
          </span>
        ) : (
          <span>
            <span className="hidden lg:inline">Head Pose | </span>
            Head: {headStrikes}/{CATEGORY_STRIKE_LIMIT}
          </span>
        )}
      </Badge>

      {faceOutOfFrameStrikes > 0 && (
        <Badge
          variant={faceOutOfFrameStrikes >= 2 ? "destructive" : "warning"}
          className="shrink-0 gap-1 whitespace-nowrap"
        >
          <span>
            Out of Frame: {faceOutOfFrameStrikes}/{CATEGORY_STRIKE_LIMIT}
          </span>
        </Badge>
      )}

      <Badge
        variant={
          speechGuardStatus === "unsupported"
            ? "secondary"
            : speechGuardStatus === "permission_denied" ||
                micStatus !== "active" ||
                hasSpokenAlert
              ? "destructive"
              : voiceStrikes >= 2
                ? "destructive"
                : voiceStrikes > 0 || speechGuardStatus === "error"
                  ? "warning"
                  : speechGuardStatus === "listening"
                    ? "success"
                    : "secondary"
        }
        onClick={
          speechGuardStatus === "unsupported" ? undefined : onReArmAudioGuard
        }
        className={`shrink-0 gap-1.5 whitespace-nowrap ${
          speechGuardStatus === "unsupported" ? "" : "cursor-pointer"
        }`}
        title={
          speechGuardStatus === "unsupported"
            ? "Question Voice Guard is unavailable in this browser."
            : speechGuardStatus === "permission_denied"
              ? "Tap to grant microphone access for Question Voice Guard."
              : `Question Voice Guard listening (${contextKeywordCount} active question/option terms)`
        }
      >
        {speechGuardStatus === "listening" ? (
          <span className="h-2 w-2 rounded-full bg-success animate-pulse" />
        ) : speechGuardStatus === "unsupported" ? (
          <span className="h-2 w-2 rounded-full bg-muted-foreground/60" />
        ) : speechGuardStatus === "permission_denied" || micStatus !== "active" ? (
          <span className="h-2 w-2 rounded-full bg-white" />
        ) : (
          <Loader2 className="h-3 w-3 animate-spin" />
        )}
        {speechGuardStatus === "unsupported" ? (
          <span>Voice Guard Unavailable</span>
        ) : speechGuardStatus === "permission_denied" || micStatus !== "active" ? (
          <span>Mic Permission Required</span>
        ) : speechGuardStatus === "listening" ? (
          <span>
            <span className="hidden sm:inline">Question Voice Guard: Active | </span>
            <span className="sm:hidden">Q-Voice | </span>
            {voiceStrikes}/{CATEGORY_STRIKE_LIMIT}
          </span>
        ) : (
          <span>
            <span className="hidden sm:inline">Question Voice Guard: </span>
            {speechGuardStatus === "paused" ? "Paused" : "Starting..."}
          </span>
        )}
      </Badge>

      <Badge
        variant={
          deviceDetectorStatus === "error"
            ? "destructive"
            : deviceDetectorStatus === "loading"
              ? "secondary"
              : deviceStrikes >= 2
                ? "destructive"
                : deviceStrikes > 0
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
          Device: {deviceStrikes}/{CATEGORY_STRIKE_LIMIT}
        </span>
      </Badge>

      <Badge
        variant={
          hasScreenShieldAlert || screenStrikes >= 2
            ? "destructive"
            : screenStrikes > 0
              ? "warning"
              : "success"
        }
        className="shrink-0 gap-1.5 whitespace-nowrap"
      >
        <Lock className="h-3 w-3" />
        <span>
          Screen: {screenStrikes}/{CATEGORY_STRIKE_LIMIT}
        </span>
      </Badge>

      <Badge
        variant={
          identityGuardStatus === "multiple_people" ||
          multiPeopleStrikes >= 2
            ? "destructive"
            : multiPeopleStrikes > 0
              ? "warning"
              : "success"
        }
        className="shrink-0 gap-1.5 whitespace-nowrap"
      >
        <Users className="h-3 w-3" />
        <span>
          Faces: <span ref={faceCountRef}>1</span> | People: {multiPeopleStrikes}/
          {CATEGORY_STRIKE_LIMIT}
        </span>
      </Badge>

      <Badge
        variant={
          identityGuardStatus === "mismatch" || unauthPersonStrikes >= 2
            ? "destructive"
            : unauthPersonStrikes > 0
              ? "warning"
              : "success"
        }
        className="shrink-0 gap-1.5 whitespace-nowrap"
      >
        <UserCheck className="h-3 w-3" />
        <span>
          ID (
          <IdentityMatchPercentText
            subscribeIdentityMatch={subscribeIdentityMatch}
          />
          ): {unauthPersonStrikes}/{CATEGORY_STRIKE_LIMIT}
        </span>
      </Badge>

      <ExamTimer
        startedAtMs={startedAtMs}
        durationMinutes={durationMinutes}
        scheduledEndMs={scheduledEndMs}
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
    identityGuardStatus,
    activeIdentityStrikes,
    effectiveMaxStrikes,
    subscribeGazeTelemetry,
    subscribeMicLevel,
    subscribeIdentityMatch,
    fallbackNotices,
  }: {
    livekitStatus: string;
    identityGuardStatus: "verified" | "multiple_people" | "mismatch" | "unverified";
    activeIdentityStrikes: number;
    effectiveMaxStrikes: number;
    subscribeGazeTelemetry: (
      cb: (telemetry: GazeTelemetry) => void
    ) => () => void;
    subscribeMicLevel: (cb: (level: number) => void) => () => void;
    subscribeIdentityMatch: (cb: (pct: number) => void) => () => void;
    fallbackNotices: string[];
  }) {
    const gazeReasonRef = React.useRef<HTMLSpanElement | null>(null);
    const faceCountRef = React.useRef<HTMLSpanElement | null>(null);

    React.useEffect(() => {
      return subscribeGazeTelemetry((telemetry) => {
        if (gazeReasonRef.current) {
          gazeReasonRef.current.textContent = telemetry.reason;
          gazeReasonRef.current.className = `font-semibold ${
            telemetry.status === "ok"
              ? "text-emerald-600 dark:text-emerald-400"
              : "text-amber-600 dark:text-amber-400"
          }`;
        }
        if (faceCountRef.current) {
          faceCountRef.current.textContent = String(telemetry.faceCount);
        }
      });
    }, [subscribeGazeTelemetry]);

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
              className="text-xs"
            >
              <Radio className="h-3 w-3" />
              {livekitStatus === "connected" ? "LiveKit" : "Local AI"}
            </Badge>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-xs">
          <div className="flex items-center justify-between rounded-xl bg-slate-50 p-2.5 dark:bg-slate-950">
            <span className="flex items-center gap-1.5 text-slate-500">
              <Eye className="h-3.5 w-3.5 text-primary" />
              Head &amp; Gaze
            </span>
            <span
              ref={gazeReasonRef}
              className="font-semibold text-emerald-600 dark:text-emerald-400"
            >
              Centered &amp; attentive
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
            <div className="flex items-center justify-between text-xs font-semibold">
              <span className="flex items-center gap-1.5">
                {identityGuardStatus === "multiple_people" ? (
                  <Users className="h-3.5 w-3.5 text-red-500" />
                ) : (
                  <UserCheck className="h-3.5 w-3.5 text-emerald-500" />
                )}
                Identity &amp; Crowd Guard
              </span>
            </div>
            <p className="font-mono text-xs font-bold">
              Faces: <span ref={faceCountRef}>1</span> |{" "}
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
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-2.5 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-950/70 dark:text-slate-300">
              WebRTC video stream unavailable — local AI proctoring &amp;
              violation snapshots remain fully active.
            </div>
          )}

          {fallbackNotices.length > 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-300">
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
  phaseLabel,
  submitting,
  onPrev,
  onNext,
  onRequestSubmit,
}: {
  currentIndex: number;
  totalQuestions: number;
  phaseLabel?: string;
  submitting: boolean;
  onPrev: () => void;
  onNext: () => void;
  onRequestSubmit: () => void;
}) {
  return (
    <nav
      aria-label="Exam question navigation"
      className="fixed bottom-0 inset-x-0 z-30 border-t border-slate-200/90 bg-white/95 glass-chrome px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6 dark:border-white/10 dark:bg-background/95"
    >
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-2 sm:gap-4">
        <Button
          type="button"
          variant="outline"
          className="min-h-[44px] min-w-[108px] sm:min-w-[132px] justify-center"
          disabled={currentIndex === 0}
          onClick={onPrev}
        >
          <ChevronLeft className="h-4 w-4" />
          Previous
        </Button>

        <div className="flex min-w-0 flex-col items-center text-center">
          <span className="text-xs font-bold tracking-tight text-slate-900 tabular-nums sm:text-sm dark:text-zinc-50">
            Q {currentIndex + 1} / {Math.max(1, totalQuestions)}
          </span>
          {phaseLabel && (
            <span className="hidden truncate text-xs font-medium text-slate-500 sm:block dark:text-zinc-400">
              {phaseLabel}
            </span>
          )}
        </div>

        {currentIndex < totalQuestions - 1 ? (
          <Button
            type="button"
            className="min-h-[44px] min-w-[108px] sm:min-w-[132px] justify-center"
            onClick={onNext}
          >
            Next
            <ChevronRight className="h-4 w-4" />
          </Button>
        ) : (
          <Button
            type="button"
            variant="success"
            className="min-h-[44px] min-w-[120px] sm:min-w-[148px] justify-center"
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
    </nav>
  );
});

interface QuestionCardPanelProps {
  question: ExamQuestion;
  questionIndex: number;
  totalQuestions: number;
  hasMcqs: boolean;
  hasWritten: boolean;
  optionOrder: number[];
  selectedOptionIndex: number | undefined;
  writtenAnswer: string;
  isMarkedForReview: boolean;
  isLocked: boolean;
  onSelectOption: (questionId: string, originalOptionIndex: number) => void;
  onChangeWrittenAnswer: (questionId: string, value: string) => void;
  onToggleMarkReview: (questionId: string) => void;
}

const QuestionCardPanel = React.memo(function QuestionCardPanel({
  question,
  questionIndex,
  totalQuestions,
  hasMcqs,
  hasWritten,
  optionOrder,
  selectedOptionIndex,
  writtenAnswer,
  isMarkedForReview,
  isLocked,
  onSelectOption,
  onChangeWrittenAnswer,
  onToggleMarkReview,
}: QuestionCardPanelProps) {
  const isWritten = question.type === "written";
  const isMixed = hasMcqs && hasWritten;
  const phaseLabel = isWritten
    ? isMixed
      ? "Phase 2 of 2 • Written Response Questions"
      : "Phase 2 • Written Response Questions"
    : isMixed
      ? "Phase 1 of 2 • Multiple Choice Questions (MCQs)"
      : "Phase 1 • Multiple Choice Questions (MCQs)";

  return (
    <Card className="flex-1 dark:border-border dark:bg-card">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-5 pt-4 pb-2.5 dark:border-white/[0.08] sm:px-6">
        <span
          className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold tracking-wide ${
            isWritten
              ? "bg-amber-50 text-amber-800 border border-amber-200/80 dark:bg-amber-500/15 dark:text-amber-200 dark:border-amber-400/30"
              : "bg-primary/10 text-primary border border-primary/25   "
          }`}
        >
          {phaseLabel}
        </span>

        {isLocked && (
          <Badge variant="success" className="shrink-0">
            <Lock className="h-3 w-3" />
            Answer Locked
          </Badge>
        )}
      </div>
      <CardHeader className="flex flex-row items-center justify-between gap-2 border-b border-slate-100 pb-4 dark:border-white/[0.08]">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="default">
            Question {questionIndex + 1} of {totalQuestions}
          </Badge>
          {typeof question.marks === "number" && (
            <Badge variant="secondary">
              {question.marks} {question.marks === 1 ? "mark" : "marks"}
            </Badge>
          )}
          {isWritten && (
            <Badge variant="secondary">Written Response</Badge>
          )}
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
          className="min-h-[44px]"
          variant={isMarkedForReview ? "secondary" : "outline"}
          onClick={() => onToggleMarkReview(question.id)}
        >
          <Bookmark className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">
            {isMarkedForReview ? "Unmark Review" : "Mark for Review"}
          </span>
        </Button>
      </CardHeader>

      <CardContent className="space-y-5 pt-6">
        {question.sharedContext && question.sharedContext.trim().length > 0 && (
          <div
            data-testid="shared-scenario-card"
            className="rounded-xl border border-primary/25 border-l-4 border-l-primary bg-primary/[0.05] px-4 py-3.5 shadow-xs dark:border-white/[0.14] dark:border-l-primary dark:bg-zinc-950"
          >
            <div className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-primary dark:text-sky-300">
              <BookOpenText className="h-4 w-4 shrink-0" />
              <span>{question.contextTitle?.trim() || "Shared Scenario"}</span>
            </div>
            <p className="whitespace-pre-wrap text-sm font-medium leading-relaxed text-slate-800 dark:text-zinc-100 sm:text-[15px]">
              {normalizeReadableExamText(question.sharedContext)}
            </p>
          </div>
        )}

        <p className="whitespace-pre-wrap text-base font-medium leading-relaxed text-slate-900 dark:text-zinc-50 sm:text-lg">
          {normalizeReadableExamText(question.text)}
        </p>

        {isWritten ? (
          <div className="space-y-2">
            <label
              htmlFor={`written-${question.id}`}
              className="text-xs font-medium text-slate-600 dark:text-zinc-400"
            >
              {isLocked
                ? "Submitted answer locked after moving to the next question."
                : "Type your response below. Your work is auto-saved as you type."}
            </label>
            <textarea
              id={`written-${question.id}`}
              value={writtenAnswer}
              readOnly={isLocked}
              disabled={isLocked}
              onChange={(e) => {
                if (isLocked) return;
                onChangeWrittenAnswer(question.id, e.target.value);
              }}
              rows={8}
              placeholder="Write a clear, structured answer..."
              className={`w-full rounded-2xl border p-4 text-base leading-relaxed transition-colors sm:text-base ${
                isLocked
                  ? "cursor-not-allowed border-emerald-300/80 bg-emerald-50/40 text-slate-700 dark:border-emerald-400/30 dark:bg-emerald-500/10 dark:text-zinc-200"
                  : "border-slate-200 bg-white text-slate-900 placeholder:text-slate-400 focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/25 dark:border-white/[0.12] dark:bg-muted dark:text-zinc-50 dark:placeholder:text-zinc-500"
              }`}
            />
            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-zinc-400">
              <span className="inline-flex items-center gap-1">
                {isLocked && (
                  <>
                    <Lock className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                    <span className="font-medium text-emerald-700 dark:text-emerald-300">
                      Read-only
                    </span>
                  </>
                )}
              </span>
              <span className="tabular-nums">
                {writtenAnswer.trim()
                  ? writtenAnswer.trim().split(/\s+/).length
                  : 0}{" "}
                words · {writtenAnswer.trim().length} characters
              </span>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {optionOrder.map((originalIdx, displayIdx) => {
              const optionText = question.options[originalIdx];
              if (optionText === undefined) return null;
              const selected = selectedOptionIndex === originalIdx;

              return (
                <button
                  key={originalIdx}
                  type="button"
                  disabled={isLocked}
                  aria-disabled={isLocked || undefined}
                  onClick={() => {
                    if (isLocked) return;
                    onSelectOption(question.id, originalIdx);
                  }}
                  className={`flex min-h-[48px] w-full items-center justify-between gap-3.5 rounded-2xl border p-4 text-left touch-manipulation ${
                    isLocked
                      ? selected
                        ? "cursor-not-allowed border-emerald-500/80 bg-emerald-50/85 text-emerald-950 ring-1 ring-emerald-500/60 dark:border-emerald-400/50 dark:bg-emerald-500/18 dark:text-emerald-100"
                        : "cursor-not-allowed border-slate-200/70 bg-slate-50/60 text-slate-400 opacity-65 dark:border-white/[0.06] dark:bg-muted/60 dark:text-zinc-500"
                      : selected
                        ? "cursor-pointer border-primary bg-primary/12 text-foreground shadow-xs ring-1 ring-primary   "
                        : "cursor-pointer border-slate-200 bg-white text-slate-800 hover:border-primary/45 hover:bg-slate-50  dark:border-white/[0.10] dark:bg-muted dark:text-zinc-200  dark:hover:bg-muted"
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-3.5">
                    <span
                      className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-xs font-bold transition-colors duration-200 ${
                        isLocked && selected
                          ? "bg-emerald-600 text-white"
                          : selected
                            ? "bg-primary text-white"
                            : "bg-slate-100 text-slate-600 dark:bg-white/[0.08] dark:text-zinc-300"
                      }`}
                    >
                      {OPTION_LETTERS[displayIdx] ?? displayIdx + 1}
                    </span>
                    <span className="text-sm font-medium leading-snug sm:text-base">
                      {optionText}
                    </span>
                  </div>
                  {isLocked && selected && (
                    <Lock
                      className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-300"
                      aria-hidden="true"
                    />
                  )}
                </button>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
});

interface QuestionPaletteCardProps {
  questions: ExamQuestion[];
  answers: Record<string, number>;
  writtenAnswers: Record<string, string>;
  markedForReview: string[];
  lockedQuestionIds: string[];
  currentIndex: number;
  submitting: boolean;
  onSelectIndex: (idx: number) => void;
  onRequestSubmit: () => void;
}

const QuestionPaletteCard = React.memo(function QuestionPaletteCard({
  questions,
  answers,
  writtenAnswers,
  markedForReview,
  lockedQuestionIds,
  currentIndex,
  submitting,
  onSelectIndex,
  onRequestSubmit,
}: QuestionPaletteCardProps) {
  const mcqEntries = React.useMemo(
    () =>
      questions
        .map((q, idx) => ({ q, idx }))
        .filter((entry) => entry.q.type !== "written"),
    [questions]
  );
  const writtenEntries = React.useMemo(
    () =>
      questions
        .map((q, idx) => ({ q, idx }))
        .filter((entry) => entry.q.type === "written"),
    [questions]
  );
  const lockedSet = React.useMemo(
    () => new Set(lockedQuestionIds),
    [lockedQuestionIds]
  );

  const renderPaletteButton = (q: ExamQuestion, idx: number) => {
    const isCurrent = idx === currentIndex;
    const isAnswered =
      q.type === "written"
        ? Boolean((writtenAnswers[q.id] ?? "").trim())
        : answers[q.id] !== undefined;
    const isMarked = markedForReview.includes(q.id);
    const isLocked = lockedSet.has(q.id);
    return (
      <button
        key={q.id}
        type="button"
        onClick={() => onSelectIndex(idx)}
        aria-label={`Question ${idx + 1}${isLocked ? " (Locked)" : isAnswered ? " (Answered)" : ""}`}
        className={`relative min-h-[44px] rounded-xl text-xs font-bold  ease-out active:scale-95 cursor-pointer flex items-center justify-center gap-0.5 tabular-nums ${
          isCurrent
            ? "bg-primary text-white ring-2 ring-ring/40 "
            : isLocked
              ? "border border-emerald-300/80 bg-emerald-100 text-emerald-800 dark:border-emerald-400/35 dark:bg-emerald-500/20 dark:text-emerald-200"
              : isMarked
                ? "border border-amber-300 bg-amber-100 text-amber-800 dark:border-amber-400/35 dark:bg-amber-500/18 dark:text-amber-200"
                : isAnswered
                  ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/18 dark:text-emerald-200"
                  : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-muted dark:text-zinc-300 dark:border dark:border-white/[0.08] dark:hover:bg-muted"
        }`}
      >
        <span>{idx + 1}</span>
        {isLocked && (
          <Lock
            className="h-2.5 w-2.5 shrink-0 opacity-85"
            aria-hidden="true"
          />
        )}
      </button>
    );
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">Question Navigation Palette</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {mcqEntries.length > 0 && (
          <div className="space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wider text-primary">
              Phase 1: MCQs ({mcqEntries.length})
            </p>
            <div className="grid grid-cols-5 gap-2">
              {mcqEntries.map(({ q, idx }) => renderPaletteButton(q, idx))}
            </div>
          </div>
        )}

        {writtenEntries.length > 0 && (
          <div
            className={`space-y-2 ${
              mcqEntries.length > 0
                ? "border-t border-slate-100 pt-3 dark:border-slate-800"
                : ""
            }`}
          >
            <p className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-300">
              Phase 2: Written Questions ({writtenEntries.length})
            </p>
            <div className="grid grid-cols-5 gap-2">
              {writtenEntries.map(({ q, idx }) => renderPaletteButton(q, idx))}
            </div>
          </div>
        )}

        <div className="flex flex-wrap gap-3 text-xs text-slate-500 dark:text-slate-400">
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
          className="min-h-[44px] w-full transition-[transform,opacity,background-color,border-color] duration-200 ease-out"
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
  preFlightFaceSnapshot = null,
  onRetake,
}: SecureExamRoomProps) {
  const router = useRouter();
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const submitLockRef = React.useRef(false);
  const examActiveRef = React.useRef(true);
  const isSubmittingRef = React.useRef(false);
  const wasInFullscreenRef = React.useRef(false);
  const fullscreenExitCountRef = React.useRef<number>(
    readStoredFullscreenExits(initialAttempt.id)
  );
  const lastFullscreenExitAtRef = React.useRef<number>(0);
  const fullscreenTerminationPendingRef = React.useRef<boolean>(false);
  const shutdownProctoringRef = React.useRef<(() => void) | null>(null);
  const [fullscreenSupportedClient, setFullscreenSupportedClient] =
    React.useState(false);
  const [fullscreenGateOpen, setFullscreenGateOpen] = React.useState(false);
  const [fullscreenWarningOpen, setFullscreenWarningOpen] = React.useState(false);

  const backupKey = `exam_state_${exam.id}_${initialAttempt.id}_${student.uid}`;
  const legacyBackupKey = `sentelexam_backup_${exam.id}_${initialAttempt.id}_${student.uid}`;

  // Hydrate initial state merging localStorage recovery backup cleanly
  const [initialLocalBackup] = React.useState<LocalExamBackup | null>(() =>
    readLocalBackup(backupKey, legacyBackupKey)
  );

  const [attempt, setAttempt] = React.useState<ExamAttempt>(initialAttempt);
  const [answers, setAnswers] = React.useState<Record<string, number>>(() => ({
    ...(initialAttempt.answers ?? {}),
    ...(initialLocalBackup?.answers ?? {}),
  }));
  const [answersByOptionId, setAnswersByOptionId] = React.useState<Record<string, string>>(() => ({
    ...(initialAttempt.answersByOptionId ?? {}),
    ...(initialLocalBackup?.answersByOptionId ?? {}),
  }));
  const [writtenAnswers, setWrittenAnswers] = React.useState<Record<string, string>>(() => ({
    ...(initialAttempt.writtenAnswers ?? {}),
    ...(initialLocalBackup?.writtenAnswers ?? {}),
  }));
  const [markedForReview, setMarkedForReview] = React.useState<string[]>(() => {
    const merged = new Set<string>([
      ...(initialAttempt.markedForReview ?? []),
      ...(initialLocalBackup?.markedForReview ?? []),
    ]);
    return Array.from(merged);
  });
  const [lockedQuestionIds, setLockedQuestionIds] = React.useState<string[]>(() => {
    const restored = initialLocalBackup?.lockedQuestionIds ?? [];
    return Array.from(new Set(restored));
  });
  const [exitViolationCard, setExitViolationCard] =
    React.useState<ActiveViolationCardState | null>(null);
  const exitStrikesRef = React.useRef<number>(
    readStoredExitAttemptStrikes(exam.id, initialAttempt.id)
  );
  const lastExitAttemptAtRef = React.useRef<number>(0);
  const exitTerminationPendingRef = React.useRef<boolean>(false);
  // Lock session layout once on mount so browser refreshes never reshuffle mid-exam
  const [lockedSessionLayout] = React.useState<{
    questionOrder: string[];
    optionOrders: Record<string, number[]>;
    optionOrderByQuestionId: Record<string, string[]>;
  }>(() => {
    const portalQuestions = exam.questions.map((q, idx) =>
      normalizeQuestionToPortal(q, idx)
    );
    const savedQuestionOrder =
      initialLocalBackup?.questionOrder && initialLocalBackup.questionOrder.length > 0
        ? initialLocalBackup.questionOrder
        : initialAttempt.questionOrder && initialAttempt.questionOrder.length > 0
          ? initialAttempt.questionOrder
          : null;

    const savedOptionOrders =
      initialLocalBackup?.optionOrders &&
      Object.keys(initialLocalBackup.optionOrders).length > 0
        ? initialLocalBackup.optionOrders
        : initialAttempt.optionOrders &&
            Object.keys(initialAttempt.optionOrders).length > 0
          ? initialAttempt.optionOrders
          : null;

    const savedOptionOrderById =
      initialLocalBackup?.optionOrderByQuestionId &&
      Object.keys(initialLocalBackup.optionOrderByQuestionId).length > 0
        ? initialLocalBackup.optionOrderByQuestionId
        : initialAttempt.optionOrderByQuestionId &&
            Object.keys(initialAttempt.optionOrderByQuestionId).length > 0
          ? initialAttempt.optionOrderByQuestionId
          : null;

    if (savedQuestionOrder && (savedOptionOrders || savedOptionOrderById)) {
      const enforcedOrder = enforceTwoPhaseOnSavedOrder(
        portalQuestions,
        savedQuestionOrder
      );
      const optionOrders: Record<string, number[]> = { ...(savedOptionOrders ?? {}) };
      const optionOrderByQuestionId: Record<string, string[]> = {
        ...(savedOptionOrderById ?? {}),
      };
      for (const q of portalQuestions) {
        if (q.type === "written") continue;
        const resolvedIdxOrder = resolveDisplayedOptionIndices(
          q,
          optionOrderByQuestionId,
          optionOrders
        );
        optionOrders[q.id] = resolvedIdxOrder;
        optionOrderByQuestionId[q.id] = resolvedIdxOrder
          .map((idx) => q.optionObjects[idx]?.id)
          .filter((id): id is string => Boolean(id));
      }
      return {
        questionOrder: enforcedOrder,
        optionOrders,
        optionOrderByQuestionId,
      };
    }

    const fresh = buildAntiPatternSessionLayout(portalQuestions, {
      shuffleQuestions: Boolean(exam.shuffleQuestions),
      shuffleOptions: Boolean(exam.shuffleOptions),
    });
    return {
      questionOrder: savedQuestionOrder
        ? enforceTwoPhaseOnSavedOrder(portalQuestions, savedQuestionOrder)
        : fresh.questionOrder,
      optionOrders: savedOptionOrders ?? fresh.optionOrders,
      optionOrderByQuestionId: savedOptionOrderById ?? fresh.optionOrderByQuestionId,
    };
  });

  const [currentIndex, setCurrentIndex] = React.useState<number>(() => {
    const rawSavedOrder =
      initialLocalBackup?.questionOrder ?? initialAttempt.questionOrder;
    const initialServerIndex =
      typeof initialAttempt.lastQuestionIndex === "number" &&
      initialAttempt.lastQuestionIndex >= 0
        ? initialAttempt.lastQuestionIndex
        : (initialAttempt.currentQuestionIndex ?? 0);
    const candidate =
      initialLocalBackup &&
      (Object.keys(initialLocalBackup.answers).length > 0 ||
        initialLocalBackup.currentIndex > 0)
        ? initialLocalBackup.currentIndex
        : initialServerIndex;
    if (
      Array.isArray(rawSavedOrder) &&
      rawSavedOrder.length > 0 &&
      rawSavedOrder[candidate]
    ) {
      const remapped = lockedSessionLayout.questionOrder.indexOf(
        rawSavedOrder[candidate]
      );
      if (remapped >= 0) return remapped;
    }
    return Math.max(0, Math.min(Math.max(0, exam.questions.length - 1), candidate));
  });

  // Brief non-blocking notice when resuming directly from a previously terminated attempt
  const resumedQuestionBannerNumber = React.useMemo(() => {
    if (
      initialAttempt.resumedFromAttemptId &&
      initialAttempt.retakeReason === "termination"
    ) {
      if (
        typeof initialAttempt.resumedFromQuestionNumber === "number" &&
        initialAttempt.resumedFromQuestionNumber > 0
      ) {
        return initialAttempt.resumedFromQuestionNumber;
      }
      const idx =
        typeof initialAttempt.lastQuestionIndex === "number" &&
        initialAttempt.lastQuestionIndex >= 0
          ? initialAttempt.lastQuestionIndex
          : (initialAttempt.currentQuestionIndex ?? 0);
      return idx + 1;
    }
    return null;
  }, [
    initialAttempt.currentQuestionIndex,
    initialAttempt.lastQuestionIndex,
    initialAttempt.resumedFromAttemptId,
    initialAttempt.resumedFromQuestionNumber,
    initialAttempt.retakeReason,
  ]);
  const [showResumedNotice, setShowResumedNotice] = React.useState<boolean>(
    () => resumedQuestionBannerNumber !== null
  );
  React.useEffect(() => {
    if (!showResumedNotice) return;
    const timer = window.setTimeout(() => setShowResumedNotice(false), 8500);
    return () => window.clearTimeout(timer);
  }, [showResumedNotice]);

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
  const [terminatedCardDismissed, setTerminatedCardDismissed] =
    React.useState(false);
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
    categoryStrikes?: CategoryStrikeMap;
    terminatedCategory?: ProctoringCategoryKey | null;
    terminatedCategoryTitle?: string | null;
    violationLog?: ViolationLogEntry[];
    saveWarning?: string | null;
    isProvisionalMixed?: boolean;
    gradingStatus?: string;
    mcqCount?: number;
    mcqCorrectCount?: number;
    mcqIncorrectCount?: number;
    unansweredMcqCount?: number;
    mcqScore?: number;
    mcqMaxMarks?: number;
    mcqPercentage?: number;
    writtenCount?: number;
    retakeEligibility?: RetakeEligibilityResult;
  } | null>(null);

  const answersRef = React.useRef(answers);
  const answersByOptionIdRef = React.useRef(answersByOptionId);
  const writtenAnswersRef = React.useRef(writtenAnswers);
  const currentIndexRef = React.useRef(currentIndex);
  const markedForReviewRef = React.useRef(markedForReview);
  const lockedQuestionIdsRef = React.useRef<Set<string>>(new Set(lockedQuestionIds));
  const remainingSecRef = React.useRef(0);
  const debouncedSyncTimerRef = React.useRef<number | null>(null);
  const lastSuccessfulDbSyncRef = React.useRef<number>(Date.now());
  const pendingProgressDirtyRef = React.useRef<boolean>(false);
  const containerRef = React.useRef<HTMLDivElement | null>(null);

  const strikesRef = React.useRef<{
    strikes: number;
    faceStrikes: number;
    audioStrikes: number;
    deviceStrikes: number;
    locationStrikes: number;
    identityStrikes: number;
    categoryStrikes?: Partial<CategoryStrikeMap>;
  }>({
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
    locationStrikes: 0,
    identityStrikes: Math.max(
      initialAttempt.identityStrikes ?? 0,
      initialLocalBackup?.identityStrikes ?? 0
    ),
    categoryStrikes:
      initialLocalBackup?.categoryStrikes ??
      (initialAttempt.categoryStrikes as Partial<CategoryStrikeMap> | undefined),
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
        answersByOptionId: answersByOptionIdRef.current,
        writtenAnswers: writtenAnswersRef.current,
        currentIndex: nextIdx,
        markedForReview: nextMarked,
        lockedQuestionIds: Array.from(lockedQuestionIdsRef.current),
        remainingSec: secLeft,
        strikes: strikesRef.current.strikes,
        faceStrikes: strikesRef.current.faceStrikes,
        audioStrikes: strikesRef.current.audioStrikes,
        deviceStrikes: strikesRef.current.deviceStrikes,
        locationStrikes: strikesRef.current.locationStrikes,
        identityStrikes: strikesRef.current.identityStrikes,
        categoryStrikes: strikesRef.current.categoryStrikes,
        questionOrder: lockedSessionLayout.questionOrder,
        optionOrders: lockedSessionLayout.optionOrders,
        optionOrderByQuestionId: lockedSessionLayout.optionOrderByQuestionId,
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
    [backupKey, lockedSessionLayout]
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

  // Strict locked two-phase shuffle layout for this session
  const effectiveShuffleOrders = lockedSessionLayout;

  // Build ordered question list strictly respecting Phase 1 (MCQs) -> Phase 2 (Written)
  const orderedQuestions = React.useMemo<ExamQuestion[]>(() => {
    const byId = new Map(exam.questions.map((q) => [q.id, q]));
    const order = effectiveShuffleOrders.questionOrder;
    if (!order || order.length === 0) {
      const enforced = enforceTwoPhaseOnSavedOrder(exam.questions, null);
      return enforced.map((id) => byId.get(id)).filter((q): q is ExamQuestion => Boolean(q));
    }
    const enforcedOrder = enforceTwoPhaseOnSavedOrder(exam.questions, order);
    return enforcedOrder
      .map((qid) => byId.get(qid))
      .filter((q): q is ExamQuestion => Boolean(q));
  }, [effectiveShuffleOrders.questionOrder, exam.questions]);

  const phaseStats = React.useMemo(() => {
    let hasMcqs = false;
    let hasWritten = false;
    for (const q of orderedQuestions) {
      if (q.type === "written") hasWritten = true;
      else hasMcqs = true;
    }
    return { hasMcqs, hasWritten };
  }, [orderedQuestions]);

  const currentQuestion = orderedQuestions[currentIndex];

  // Attach approved camera stream to preview video
  React.useEffect(() => {
    const videoEl = videoRef.current;
    if (videoEl && stream) {
      applyMobileInlineVideoAttributes(videoEl);
      if (videoEl.srcObject !== stream) {
        videoEl.srcObject = stream;
      }
      videoEl.play().catch(() => {});
    }
  }, [stream]);

  // Stop media tracks, AudioContext, proctoring loops, and exit fullscreen
  const cleanupHardware = React.useCallback(() => {
    // Disarm fullscreen exit enforcement BEFORE exiting fullscreen programmatically
    examActiveRef.current = false;
    isSubmittingRef.current = true;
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
    if (isDocumentInFullscreen()) {
      void exitBrowserFullscreen();
    }
  }, [audioContext, flushLocalSnapshotNow, stream]);

  const cleanupHardwareRef = React.useRef(cleanupHardware);
  React.useEffect(() => {
    cleanupHardwareRef.current = cleanupHardware;
  }, [cleanupHardware]);

  const flushLocalSnapshotNowRef = React.useRef(flushLocalSnapshotNow);
  React.useEffect(() => {
    flushLocalSnapshotNowRef.current = flushLocalSnapshotNow;
  }, [flushLocalSnapshotNow]);

  // Ensure hardware turns off & pending answers flush ONLY on real page unload / genuine unmount
  // (never during React 19 StrictMode simulated remounts, iOS Safari BFCache, or 1.5s mobile boot grace)
  const isRoomMountedRef = React.useRef(true);
  const roomMountedAtRef = React.useRef<number>(Date.now());
  const hardwareUnmountTimerRef = React.useRef<number | null>(null);
  React.useEffect(() => {
    isRoomMountedRef.current = true;
    roomMountedAtRef.current = Date.now();
    if (hardwareUnmountTimerRef.current !== null) {
      window.clearTimeout(hardwareUnmountTimerRef.current);
      hardwareUnmountTimerRef.current = null;
    }

    const onBeforeUnload = () => flushLocalSnapshotNowRef.current();
    const onPageHide = (event: PageTransitionEvent) => {
      if (
        shouldIgnoreExamLifecycleEvent({
          mountedAtMs: roomMountedAtRef.current,
          nowMs: Date.now(),
          isSubmitting: isSubmittingRef.current,
          eventPersisted: event.persisted,
          graceMs: MOBILE_BOOT_GRACE_MS,
        })
      ) {
        return;
      }
      cleanupHardwareRef.current();
    };
    const onPageShow = () => {
      const videoEl = videoRef.current;
      if (videoEl && videoEl.srcObject && videoEl.paused) {
        applyMobileInlineVideoAttributes(videoEl);
        videoEl.play().catch(() => {});
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);

    return () => {
      isRoomMountedRef.current = false;
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
      hardwareUnmountTimerRef.current = window.setTimeout(() => {
        hardwareUnmountTimerRef.current = null;
        if (!isRoomMountedRef.current) {
          cleanupHardwareRef.current();
        }
      }, 500);
    };
  }, []);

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
        "submitted" | "terminated" | "terminated_violation" | "auto_submitted"
      >,
      reason?: string,
      extra?: {
        strikes?: number;
        faceStrikes?: number;
        audioStrikes?: number;
        deviceStrikes?: number;
        locationStrikes?: number;
        identityStrikes?: number;
        categoryStrikes?: CategoryStrikeMap;
        terminatedCategory?: ProctoringCategoryKey | null;
        terminatedCategoryTitle?: string | null;
        terminationReason?: string | null;
        violationLog?: ViolationLogEntry[];
      }
    ) => {
      if (submitLockRef.current) return;
      // Set BEFORE any exitFullscreen() or async submit so normal submission/expiry NEVER triggers a false violation
      examActiveRef.current = false;
      isSubmittingRef.current = true;
      submitLockRef.current = true;
      setFullscreenGateOpen(false);
      setFullscreenWarningOpen(false);
      if (debouncedSyncTimerRef.current !== null) {
        window.clearTimeout(debouncedSyncTimerRef.current);
        debouncedSyncTimerRef.current = null;
      }
      setConfirmSubmitOpen(false);
      setSubmitting(true);
      setSubmitError(null);

      try {
        // Authoritative server-side MCQ grading (zero answer keys ever reach browser)
        let res:
          | (Awaited<ReturnType<typeof finalizeAttempt>> & {
              retakeEligibility?: RetakeEligibilityResult;
            })
          | null = null;
        const capturedLastQuestionIndex = Math.max(0, Math.floor(currentIndexRef.current));
        const capturedRemainingSeconds =
          typeof remainingSecRef.current === "number" &&
          Number.isFinite(remainingSecRef.current)
            ? Math.max(0, Math.floor(remainingSecRef.current))
            : undefined;
        try {
          const authToken = await getFirebaseAuth()
            .currentUser?.getIdToken()
            .catch(() => null);
          const headers: HeadersInit = { "Content-Type": "application/json" };
          if (authToken) {
            headers.Authorization = `Bearer ${authToken}`;
          }
          const apiRes = await fetch(
            `/api/student/attempts/${encodeURIComponent(attempt.id)}/submit`,
            {
              method: "POST",
              headers,
              body: JSON.stringify({
                examId: exam.id,
                studentUid: student.uid,
                answers: answersRef.current,
                answersByOptionId: answersByOptionIdRef.current,
                writtenAnswers: writtenAnswersRef.current,
                status,
                terminatedReason: reason,
                ...(extra?.terminationReason
                  ? { terminationReason: extra.terminationReason }
                  : {}),
                strikes: extra?.strikes ?? strikesRef.current.strikes,
                faceStrikes: extra?.faceStrikes ?? strikesRef.current.faceStrikes,
                audioStrikes: extra?.audioStrikes ?? strikesRef.current.audioStrikes,
                deviceStrikes: extra?.deviceStrikes ?? strikesRef.current.deviceStrikes,
                locationStrikes:
                  extra?.locationStrikes ?? strikesRef.current.locationStrikes,
                identityStrikes:
                  extra?.identityStrikes ?? strikesRef.current.identityStrikes,
                violationLog: extra?.violationLog,
                lastQuestionIndex: capturedLastQuestionIndex,
                remainingSeconds: capturedRemainingSeconds,
              }),
            }
          );
          if (apiRes.ok) {
            res = (await apiRes.json()) as Awaited<ReturnType<typeof finalizeAttempt>> & {
              retakeEligibility?: RetakeEligibilityResult;
            };
          }
        } catch {
          // Fall back below when server proxy isn't configured
        }

        if (!res) {
          res = await finalizeAttempt({
            attemptId: attempt.id,
            exam,
            answers: answersRef.current,
            answersByOptionId: answersByOptionIdRef.current,
            writtenAnswers: writtenAnswersRef.current,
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
            lastQuestionIndex: capturedLastQuestionIndex,
            remainingSeconds: capturedRemainingSeconds,
          });
        }

        const mcqCountFallback = exam.questions.filter((q) => q.type !== "written").length;
        const writtenCountFallback = exam.questions.filter((q) => q.type === "written").length;
        const hasWritten =
          typeof res.hasWrittenQuestions === "boolean"
            ? res.hasWrittenQuestions
            : writtenCountFallback > 0;
        clearLocalBackup(backupKey, legacyBackupKey);
        clearStoredExitAttemptStrikes(exam.id, attempt.id);
        clearStoredFullscreenExits(attempt.id);
        clearOfflineQueue(exam.id, student.uid);
        cleanupHardware();
        setPendingSync(null);
        setNetworkUnstable(false);
        setFinalResult({
          status,
          score: hasWritten
            ? (res.mcqPercentage ?? res.score)
            : res.score,
          correctCount: hasWritten
            ? (res.mcqCorrectCount ?? res.correctCount)
            : res.correctCount,
          totalQuestions: hasWritten
            ? (res.mcqCount ?? mcqCountFallback)
            : res.totalQuestions,
          passed: hasWritten ? false : res.passed,
          isProvisionalMixed:
            hasWritten && (res.resultReleaseStatus ?? "pending") === "pending",
          gradingStatus: res.gradingStatus ?? (hasWritten ? "awaiting_manual_grading" : "finalized"),
          mcqCount: res.mcqCount ?? mcqCountFallback,
          mcqCorrectCount: res.mcqCorrectCount ?? res.correctCount,
          mcqIncorrectCount: res.mcqIncorrectCount ?? 0,
          unansweredMcqCount: res.unansweredMcqCount ?? 0,
          mcqScore: res.mcqScore ?? res.correctCount,
          mcqMaxMarks: res.mcqMaxMarks ?? mcqCountFallback,
          mcqPercentage: res.mcqPercentage ?? res.score,
          writtenCount: res.writtenCount ?? writtenCountFallback,
          reason,
          strikes: extra?.strikes ?? strikesRef.current.strikes,
          faceStrikes: extra?.faceStrikes ?? strikesRef.current.faceStrikes,
          audioStrikes: extra?.audioStrikes ?? strikesRef.current.audioStrikes,
          deviceStrikes: extra?.deviceStrikes ?? strikesRef.current.deviceStrikes,
          locationStrikes:
            extra?.locationStrikes ?? strikesRef.current.locationStrikes,
          identityStrikes:
            extra?.identityStrikes ?? strikesRef.current.identityStrikes,
          categoryStrikes: extra?.categoryStrikes,
          terminatedCategory: extra?.terminatedCategory,
          terminatedCategoryTitle: extra?.terminatedCategoryTitle,
          violationLog: extra?.violationLog,
          retakeEligibility: res.retakeEligibility,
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
            answersByOptionId: answersByOptionIdRef.current,
            writtenAnswers: writtenAnswersRef.current,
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
          const portalQs = exam.questions.map((q, idx) =>
            normalizeQuestionToPortal(q, idx)
          );
          const fallbackEval = evaluateAttempt({
            questions: portalQs,
            answersByOptionId: answersByOptionIdRef.current,
            answersByIndex: answersRef.current,
            writtenAnswers: writtenAnswersRef.current,
            passingScorePercent: exam.passingScorePercent ?? 50,
            isExplicitlyFinalized: false,
            releasePolicy: "mcq_immediate_final_manual",
          });
          setFinalResult({
            status,
            score: fallbackEval.hasWrittenQuestions
              ? fallbackEval.mcqPercentage
              : (fallbackEval.finalPercentage ?? fallbackEval.mcqPercentage),
            correctCount: fallbackEval.mcqCorrectCount,
            totalQuestions: exam.questions.length,
            passed: fallbackEval.passed ?? false,
            reason,
            strikes: extra?.strikes,
            faceStrikes: extra?.faceStrikes,
            audioStrikes: extra?.audioStrikes,
            deviceStrikes: extra?.deviceStrikes,
            locationStrikes: extra?.locationStrikes,
            identityStrikes: extra?.identityStrikes,
            categoryStrikes: extra?.categoryStrikes,
            terminatedCategory: extra?.terminatedCategory,
            terminatedCategoryTitle: extra?.terminatedCategoryTitle,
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
      setAttempt((prev) => ({
        ...prev,
        status: liveAttempt.status,
        score: liveAttempt.score,
        strikeCount: Math.max(prev.strikeCount ?? 0, liveAttempt.strikeCount ?? 0),
        strikes: Math.max(prev.strikes ?? 0, liveAttempt.strikes ?? 0),
        identityStrikes: Math.max(prev.identityStrikes ?? 0, liveAttempt.identityStrikes ?? 0),
        teacherWarning: liveAttempt.teacherWarning ?? prev.teacherWarning,
        terminationReason: liveAttempt.terminationReason ?? prev.terminationReason,
        terminatedReason: liveAttempt.terminatedReason ?? prev.terminatedReason,
        lastHeartbeatAt: liveAttempt.lastHeartbeatAt ?? prev.lastHeartbeatAt,
        submittedAt: liveAttempt.submittedAt ?? prev.submittedAt,
      }));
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

  const effectiveDurationMinutes = React.useMemo(() => {
    if (
      attempt.resumedFromAttemptId &&
      typeof attempt.remainingSeconds === "number" &&
      attempt.remainingSeconds > 0
    ) {
      return Math.min(exam.durationMinutes, attempt.remainingSeconds / 60);
    }
    return exam.durationMinutes;
  }, [attempt.remainingSeconds, attempt.resumedFromAttemptId, exam.durationMinutes]);

  const initialBackupRemainingSec =
    initialLocalBackup && initialLocalBackup.remainingSec > 0
      ? initialLocalBackup.remainingSec
      : attempt.resumedFromAttemptId &&
          typeof attempt.remainingSeconds === "number" &&
          attempt.remainingSeconds > 0
        ? attempt.remainingSeconds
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

  const scheduledEndMs = React.useMemo(
    () => parseIsoTimestampMs(exam.scheduledEndAt),
    [exam.scheduledEndAt]
  );
  const [expiryWarningSecLeft, setExpiryWarningSecLeft] = React.useState<number | null>(
    null
  );

  const handleTimerExpire = React.useCallback(() => {
    const expiredBySchedule =
      scheduledEndMs !== null && Date.now() >= scheduledEndMs - 1500;
    void handleFinishExam(
      expiredBySchedule ? "auto_submitted" : "submitted",
      expiredBySchedule
        ? "Scheduled examination expiry reached — saved answers were automatically submitted."
        : "Exam duration expired (auto-submitted)."
    );
  }, [handleFinishExam, scheduledEndMs]);

  // Dedicated scheduled-expiry guard with 1-minute warning banner + immediate auto-submit when scheduledEndAt arrives
  React.useEffect(() => {
    if (scheduledEndMs === null || finalResult || pendingSync) {
      return;
    }

    const updateCountdown = () => {
      const msLeft = scheduledEndMs - Date.now();
      if (msLeft <= 0) {
        setExpiryWarningSecLeft(null);
        void handleFinishExam(
          "auto_submitted",
          "Scheduled examination expiry reached — saved answers were automatically submitted."
        );
        return true;
      }
      if (msLeft <= 60_000) {
        setExpiryWarningSecLeft(Math.max(1, Math.ceil(msLeft / 1000)));
      } else {
        setExpiryWarningSecLeft(null);
      }
      return false;
    };

    if (updateCountdown()) return;

    const intervalId = window.setInterval(() => {
      updateCountdown();
    }, 1000);

    const msLeft = scheduledEndMs - Date.now();
    const timeoutId = window.setTimeout(() => {
      void handleFinishExam(
        "auto_submitted",
        "Scheduled examination expiry reached — saved answers were automatically submitted."
      );
    }, Math.min(Math.max(0, msLeft), 2_147_483_647));

    return () => {
      window.clearInterval(intervalId);
      window.clearTimeout(timeoutId);
    };
  }, [scheduledEndMs, finalResult, pendingSync, handleFinishExam]);

  // Debounced / Batched Progress Sync (every 12s after edits)
  const flushProgressToDb = React.useCallback(async () => {
    if (submitLockRef.current) return;
    pendingProgressDirtyRef.current = false;
    const payload = {
      answers: answersRef.current,
      answersByOptionId: answersByOptionIdRef.current,
      writtenAnswers: writtenAnswersRef.current,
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

  const effectiveMaxStrikes = CATEGORY_STRIKE_LIMIT;

  const activeQuestionForProctoring = React.useMemo(
    () => extractProctoringQuestionContext(currentQuestion),
    [currentQuestion]
  );

  // Unified AI Proctoring Hook (zero per-frame re-renders + strict per-category 3/3 engine)
  const proctoring = useProctoring({
    enabled: !finalResult && !pendingSync,
    examId: exam.id,
    attemptId: attempt.id,
    studentId: student.uid,
    studentName: student.name,
    maxStrikes: CATEGORY_STRIKE_LIMIT,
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
    initialIdentityStrikes: Math.max(
      attempt.identityStrikes ?? 0,
      initialLocalBackup?.identityStrikes ?? 0
    ),
    initialCategoryStrikes:
      initialLocalBackup?.categoryStrikes ??
      (attempt.categoryStrikes as Partial<CategoryStrikeMap> | undefined),
    enrolledDescriptor:
      student.faceDescriptor && student.faceDescriptor.length === 128
        ? student.faceDescriptor
        : (loadLocalEnrolledFace(student.uid)?.faceDescriptor ?? null),
    enrolledPhotoUrl: student.photoUrl || preFlightFaceSnapshot || null,
    activeQuestion: activeQuestionForProctoring,
    securitySettings: getSecuritySettingsFromExam(exam),
    reminderSettings: resolveExamReminderSettings(exam),
    onNetworkUnstable: () => setNetworkUnstable(true),
    onMaxStrikesReached: ({
      reason,
      terminatedCategory,
      terminatedCategoryTitle,
      terminationReason,
      categoryStrikes,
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
        categoryStrikes,
        terminatedCategory,
        terminatedCategoryTitle,
        terminationReason:
          terminationReason ??
          (terminatedCategory === "face_out_of_frame"
            ? "face_out_of_frame_limit"
            : undefined),
        violationLog,
      });
    },
  });

  // Keep latest per-category strike counters synced into localStorage immediately
  React.useEffect(() => {
    const face = Math.max(attempt.faceStrikes ?? 0, proctoring.faceStrikes);
    const audio = Math.max(attempt.audioStrikes ?? 0, proctoring.audioStrikes);
    const device = Math.max(attempt.deviceStrikes ?? 0, proctoring.deviceStrikes);
    const location = 0;
    const identity = Math.max(
      attempt.identityStrikes ?? 0,
      proctoring.identityStrikes
    );
    const highestInSingleCategory = Math.max(
      0,
      proctoring.categoryStrikes.head_pose ?? 0,
      proctoring.categoryStrikes.face_out_of_frame ?? 0,
      proctoring.categoryStrikes.multiple_people ?? 0,
      proctoring.categoryStrikes.unauthorized_person ?? 0,
      proctoring.categoryStrikes.voice_context ?? 0,
      proctoring.categoryStrikes.screen_security ?? 0,
      proctoring.categoryStrikes.electronic_device ?? 0
    );
    strikesRef.current = {
      strikes: highestInSingleCategory,
      faceStrikes: face,
      audioStrikes: audio,
      deviceStrikes: device,
      locationStrikes: location,
      identityStrikes: identity,
      categoryStrikes: proctoring.categoryStrikes,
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
    finalResult,
    pendingSync,
    proctoring.audioStrikes,
    proctoring.categoryStrikes,
    proctoring.deviceStrikes,
    proctoring.faceStrikes,
    proctoring.identityStrikes,
    scheduleLocalSnapshot,
  ]);

  React.useEffect(() => {
    shutdownProctoringRef.current = () => proctoring.shutdownAllResources(true);
  }, [proctoring]);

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
      if (lockedQuestionIdsRef.current.has(questionId)) return;
      const targetQuestion = exam.questions.find((q) => q.id === questionId);
      const stableOptId =
        targetQuestion?.optionObjects?.[originalOptionIndex]?.id ??
        `${questionId}_opt_${originalOptionIndex}`;
      setAnswersByOptionId((prevOpt) => {
        const nextOpt = { ...prevOpt, [questionId]: stableOptId };
        answersByOptionIdRef.current = nextOpt;
        return nextOpt;
      });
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
    [exam.questions, scheduleDebouncedSync, scheduleLocalSnapshot]
  );

  const handleChangeWrittenAnswer = React.useCallback(
    (questionId: string, value: string) => {
      if (lockedQuestionIdsRef.current.has(questionId)) return;
      setWrittenAnswers((prev) => {
        const nextWritten = { ...prev, [questionId]: value };
        writtenAnswersRef.current = nextWritten;
        scheduleLocalSnapshot(
          answersRef.current,
          currentIndexRef.current,
          markedForReviewRef.current,
          remainingSecRef.current
        );
        scheduleDebouncedSync();
        return nextWritten;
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
      const prevIdx = currentIndexRef.current;
      if (clamped !== prevIdx) {
        const leavingQ = orderedQuestions[prevIdx];
        if (
          leavingQ &&
          shouldLockQuestionOnLeave(
            leavingQ,
            answersRef.current,
            writtenAnswersRef.current
          ) &&
          !lockedQuestionIdsRef.current.has(leavingQ.id)
        ) {
          lockedQuestionIdsRef.current.add(leavingQ.id);
          setLockedQuestionIds((prev) => addLockedQuestionId(prev, leavingQ.id));
        }
      }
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
    [orderedQuestions, scheduleDebouncedSync, scheduleLocalSnapshot]
  );

  const handlePrevQuestion = React.useCallback(() => {
    goToQuestion(currentIndexRef.current - 1);
  }, [goToQuestion]);

  const handleNextQuestion = React.useCallback(() => {
    goToQuestion(currentIndexRef.current + 1);
  }, [goToQuestion]);

  // 2-Strike Master Exit Violation (`exam_exit_attempt`) — only while exam is actively running
  const triggerExitAttemptViolation = React.useCallback(
    (source: "browser_back" | "in_app_nav" | "page_exit") => {
      if (finalResult || submitLockRef.current || pendingSync) return;
      const now = Date.now();
      if (now - lastExitAttemptAtRef.current < EXIT_ATTEMPT_DEBOUNCE_MS) {
        return;
      }
      lastExitAttemptAtRef.current = now;

      const evalRes = evaluateExitAttemptStrike(exitStrikesRef.current);
      exitStrikesRef.current = evalRes.nextStrikes;
      writeStoredExitAttemptStrikes(exam.id, attempt.id, evalRes.nextStrikes);

      const desc =
        source === "browser_back"
          ? "Attempted to leave active exam via browser Back navigation."
          : source === "in_app_nav"
            ? "Attempted to leave active exam via in-app navigation."
            : "Attempted to close or reload the active exam window.";

      // Async War Room log — never delays the immediate strike UI
      void recordViolation({
        attemptId: attempt.id,
        examId: exam.id,
        studentId: student.uid,
        studentName: student.name,
        type: "exam_exit_attempt",
        severity: "critical",
        description: `${evalRes.strikeLabel}: ${desc}`,
        incrementStrike: false,
        extraAttemptFields: evalRes.isTerminated
          ? { terminationReason: EXIT_TERMINATION_REASON_CODE }
          : undefined,
      }).catch(() => {});

      if (evalRes.isTerminated) {
        setExitViolationCard({
          id: `exit_${now}`,
          category: "screen_security",
          categoryTitle: "Master Violation: Attempt to Leave / Close Exam",
          detail: EXIT_TERMINATED_MESSAGE,
          violationType: "exam_exit_attempt",
          strikeNumber: EXIT_ATTEMPT_MAX_STRIKES,
          maxStrikes: EXIT_ATTEMPT_MAX_STRIKES,
          isTerminated: true,
          timestamp: now,
        });
        void handleFinishExam(
          "terminated_violation",
          EXIT_TERMINATED_MESSAGE,
          {
            terminatedCategoryTitle: EXIT_TERMINATION_REASON_CODE,
          }
        );
      } else {
        setExitViolationCard({
          id: `exit_${now}`,
          category: "screen_security",
          categoryTitle: "Master Violation: Attempt to Leave / Close Exam",
          detail:
            "Leaving, closing, or pressing Back during an active exam is strictly prohibited. One more attempt will IMMEDIATELY terminate your exam.",
          violationType: "exam_exit_attempt",
          strikeNumber: evalRes.nextStrikes,
          maxStrikes: EXIT_ATTEMPT_MAX_STRIKES,
          isTerminated: false,
          timestamp: now,
        });
      }
    },
    [attempt.id, exam.id, finalResult, handleFinishExam, pendingSync, student.name, student.uid]
  );

  const triggerExitAttemptRef = React.useRef(triggerExitAttemptViolation);
  React.useEffect(() => {
    triggerExitAttemptRef.current = triggerExitAttemptViolation;
  }, [triggerExitAttemptViolation]);

  React.useEffect(() => {
    if (finalResult || pendingSync || typeof window === "undefined") return;

    // If a student previously closed/reloaded on Strike 1 and hits reload again (now >= 2), terminate immediately.
    if (
      exitStrikesRef.current >= EXIT_ATTEMPT_MAX_STRIKES &&
      !exitTerminationPendingRef.current &&
      !submitLockRef.current
    ) {
      exitTerminationPendingRef.current = true;
      void handleFinishExam(
        "terminated_violation",
        EXIT_TERMINATED_MESSAGE,
        { terminatedCategoryTitle: EXIT_TERMINATION_REASON_CODE }
      );
      return;
    }

    // Push guard history entry AFTER the 1.5s mobile permission/boot grace window
    // so iOS Safari initial mount & permission sheets never emit a false synthetic popstate bounce.
    const historyLockTimer = window.setTimeout(() => {
      if (submitLockRef.current || !isRoomMountedRef.current) return;
      try {
        if (!window.history.state?.sentinelExamLock) {
          window.history.pushState(
            { ...(window.history.state ?? {}), sentinelExamLock: true },
            "",
            window.location.href
          );
        }
      } catch {
        // Ignore history API restrictions
      }
    }, MOBILE_BOOT_GRACE_MS);

    const onPopState = () => {
      if (
        submitLockRef.current ||
        isWithinMobileBootGrace(
          roomMountedAtRef.current,
          Date.now(),
          MOBILE_BOOT_GRACE_MS
        )
      ) {
        return;
      }
      try {
        window.history.pushState(
          { sentinelExamLock: true },
          "",
          window.location.href
        );
      } catch {
        // Ignore history API restrictions
      }
      triggerExitAttemptRef.current("browser_back");
    };

    const onBeforeUnloadWarn = (e: BeforeUnloadEvent) => {
      if (submitLockRef.current) return;
      flushLocalSnapshotNowRef.current();
      e.preventDefault();
      e.returnValue = "";
    };

    const onPageHideRecordExit = (event: PageTransitionEvent) => {
      if (
        shouldIgnoreExamLifecycleEvent({
          mountedAtMs: roomMountedAtRef.current,
          nowMs: Date.now(),
          isSubmitting: submitLockRef.current,
          eventPersisted: event.persisted,
          graceMs: MOBILE_BOOT_GRACE_MS,
        })
      ) {
        return;
      }
      // Record persisted strike only when genuinely unloading (not during StrictMode unmount or iOS boot grace)
      const evalRes = evaluateExitAttemptStrike(exitStrikesRef.current);
      const now = Date.now();
      if (now - lastExitAttemptAtRef.current >= EXIT_ATTEMPT_DEBOUNCE_MS) {
        lastExitAttemptAtRef.current = now;
        exitStrikesRef.current = evalRes.nextStrikes;
        writeStoredExitAttemptStrikes(exam.id, attempt.id, evalRes.nextStrikes);
      }
    };

    const onDocumentClickCapture = (e: MouseEvent) => {
      if (submitLockRef.current) return;
      if (isElementInsideHelpSupport(e.target)) return;
      const target = e.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest("a[href]");
      if (!anchor) return;
      const href = anchor.getAttribute("href") || "";
      if (!href || href.startsWith("#") || href.startsWith("tel:") || href.startsWith("https://wa.me/")) {
        return;
      }
      if (!href.includes(`/student/exam/${exam.id}`)) {
        e.preventDefault();
        e.stopPropagation();
        triggerExitAttemptRef.current("in_app_nav");
      }
    };

    window.addEventListener("popstate", onPopState);
    window.addEventListener("beforeunload", onBeforeUnloadWarn);
    window.addEventListener("pagehide", onPageHideRecordExit);
    document.addEventListener("click", onDocumentClickCapture, true);

    return () => {
      window.clearTimeout(historyLockTimer);
      window.removeEventListener("popstate", onPopState);
      window.removeEventListener("beforeunload", onBeforeUnloadWarn);
      window.removeEventListener("pagehide", onPageHideRecordExit);
      document.removeEventListener("click", onDocumentClickCapture, true);
    };
  }, [attempt.id, exam.id, finalResult, handleFinishExam, pendingSync]);

  // Keep examActiveRef synced cleanly without stale closures
  React.useEffect(() => {
    examActiveRef.current = !finalResult && !pendingSync && !submitLockRef.current;
  }, [finalResult, pendingSync]);

  // Authoritative 2-Strike Fullscreen Exit Guard (cross-browser, ref-safe, session-persisted)
  // 1st Exit = Logged Violation + Blocking Final Warning Modal (1 / 2)
  // 2nd Exit = Logged Violation + Immediate Auto-Termination
  const handleEnterOrResumeFullscreen = React.useCallback(async () => {
    const entered = await requestBrowserFullscreen();
    if (entered) {
      wasInFullscreenRef.current = true;
      setFullscreenGateOpen(false);
      setFullscreenWarningOpen(false);
    }
  }, []);

  React.useEffect(() => {
    if (finalResult || pendingSync || typeof document === "undefined") {
      setFullscreenGateOpen(false);
      setFullscreenWarningOpen(false);
      return;
    }

    const fsApiSupported = isFullscreenApiSupported();
    const supported =
      fullscreenSupported &&
      fsApiSupported &&
      !shouldUseMobileSecureMode({ fullscreenApiSupported: fsApiSupported });
    setFullscreenSupportedClient(supported);
    if (!supported) {
      // Skip fullscreen enforcement cleanly on browsers using Mobile Secure Mode (e.g., iPhone Safari)
      setFullscreenGateOpen(false);
      setFullscreenWarningOpen(false);
      return;
    }

    const persistedExits = readStoredFullscreenExits(attempt.id);
    if (persistedExits > fullscreenExitCountRef.current) {
      fullscreenExitCountRef.current = persistedExits;
    }

    // If student reloaded after already exiting fullscreen twice, terminate immediately
    if (
      fullscreenExitCountRef.current >= FULLSCREEN_EXIT_MAX_STRIKES &&
      !fullscreenTerminationPendingRef.current &&
      !isSubmittingRef.current &&
      !submitLockRef.current
    ) {
      fullscreenTerminationPendingRef.current = true;
      examActiveRef.current = false;
      isSubmittingRef.current = true;
      void handleFinishExam(
        "terminated_violation",
        FULLSCREEN_TERMINATED_MESSAGE,
        {
          terminatedCategoryTitle: FULLSCREEN_TERMINATION_REASON_CODE,
          terminationReason: FULLSCREEN_TERMINATION_REASON_CODE,
        }
      );
      return;
    }

    if (isDocumentInFullscreen()) {
      wasInFullscreenRef.current = true;
      setFullscreenGateOpen(false);
      setFullscreenWarningOpen(false);
    } else if (fullscreenExitCountRef.current === 1) {
      setFullscreenGateOpen(false);
      setFullscreenWarningOpen(true);
    } else {
      // Active attempt opened/reloaded outside fullscreen -> show clean entry gate first
      setFullscreenWarningOpen(false);
      setFullscreenGateOpen(true);
    }

    const handleFullscreenChange = () => {
      if (isDocumentInFullscreen()) {
        wasInFullscreenRef.current = true;
        setFullscreenGateOpen(false);
        setFullscreenWarningOpen(false);
        return;
      }

      if (
        !examActiveRef.current ||
        isSubmittingRef.current ||
        submitLockRef.current ||
        !wasInFullscreenRef.current
      ) {
        return;
      }

      const now = Date.now();
      // Debounce duplicate browser events (600ms) so one Esc key never double-counts
      if (now - lastFullscreenExitAtRef.current < FULLSCREEN_EXIT_DEBOUNCE_MS) {
        return;
      }

      wasInFullscreenRef.current = false;
      lastFullscreenExitAtRef.current = now;
      const nextCount = fullscreenExitCountRef.current + 1;
      fullscreenExitCountRef.current = nextCount;
      writeStoredFullscreenExits(attempt.id, nextCount);

      if (nextCount === 1) {
        // Strike 1: immediately log violation (bypassing generic cooldown) & block UI until fullscreen resumes
        const nextTotalStrikes = (strikesRef.current.strikes ?? 0) + 1;
        strikesRef.current = {
          ...strikesRef.current,
          strikes: nextTotalStrikes,
        };
        setAttempt((prev) => ({
          ...prev,
          strikes: Math.max(prev.strikes ?? 0, nextTotalStrikes),
          strikeCount: Math.max(prev.strikeCount ?? 0, nextTotalStrikes),
        }));

        void recordViolation({
          attemptId: attempt.id,
          examId: exam.id,
          studentId: student.uid,
          studentName: student.name,
          type: "fullscreen_exit",
          severity: "high",
          description:
            "Exited fullscreen mode (Warning 1 of 2 — next fullscreen exit will terminate the exam)",
          incrementStrike: true,
        }).catch(() => {});

        setFullscreenGateOpen(false);
        setFullscreenWarningOpen(true);
      } else {
        // Strike 2: immediately disarm exam, log second violation, and auto-terminate
        examActiveRef.current = false;
        isSubmittingRef.current = true;
        fullscreenTerminationPendingRef.current = true;

        const nextTotalStrikes = (strikesRef.current.strikes ?? 0) + 1;
        strikesRef.current = {
          ...strikesRef.current,
          strikes: nextTotalStrikes,
        };

        void recordViolation({
          attemptId: attempt.id,
          examId: exam.id,
          studentId: student.uid,
          studentName: student.name,
          type: "fullscreen_exit",
          severity: "critical",
          description:
            "Exited fullscreen mode a second time — exam automatically terminated",
          incrementStrike: true,
          extraAttemptFields: {
            terminationReason: FULLSCREEN_TERMINATION_REASON_CODE,
          },
        }).catch(() => {});

        setFullscreenGateOpen(false);
        setFullscreenWarningOpen(false);

        void handleFinishExam(
          "terminated_violation",
          FULLSCREEN_TERMINATED_MESSAGE,
          {
            terminatedCategoryTitle: FULLSCREEN_TERMINATION_REASON_CODE,
            terminationReason: FULLSCREEN_TERMINATION_REASON_CODE,
            strikes: nextTotalStrikes,
          }
        );
      }
    };

    const unsubscribe = addFullscreenChangeListener(handleFullscreenChange);
    return () => {
      unsubscribe();
    };
  }, [
    attempt.id,
    exam.id,
    finalResult,
    fullscreenSupported,
    handleFinishExam,
    pendingSync,
    student.name,
    student.uid,
  ]);

  const handleRequestSubmit = React.useCallback(() => {
    setMobilePaletteOpen(false);
    setConfirmSubmitOpen(true);
  }, []);

  const handleViewTerminatedSubmission = React.useCallback(() => {
    setTerminatedCardDismissed(true);
    proctoring.acknowledgeViolationCard();
  }, [proctoring]);

  const optionOrdersByQuestionId = React.useMemo(() => {
    const map: Record<string, number[]> = {};
    for (const q of orderedQuestions) {
      map[q.id] = resolveDisplayedOptionIndices(
        q,
        effectiveShuffleOrders.optionOrderByQuestionId,
        effectiveShuffleOrders.optionOrders
      );
    }
    return map;
  }, [
    effectiveShuffleOrders.optionOrderByQuestionId,
    effectiveShuffleOrders.optionOrders,
    orderedQuestions,
  ]);

  if (pendingSync && !finalResult) {
    return (
      <div className="min-h-[100dvh] overflow-x-hidden flex items-center justify-center bg-slate-50 px-4 py-10 dark:bg-slate-950">
        {proctoring.activeViolationCard && !terminatedCardDismissed && (
          <ViolationOverlayCard
            card={proctoring.activeViolationCard}
            onAcknowledge={proctoring.acknowledgeViolationCard}
            onViewSubmission={handleViewTerminatedSubmission}
          />
        )}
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
    const isWrittenOnly =
      (finalResult.writtenCount ?? 0) > 0 && (finalResult.mcqCount ?? 0) === 0;
    const isMixedPending =
      Boolean(finalResult.isProvisionalMixed) && !isWrittenOnly;
    const finalCategories: CategoryStrikeMap =
      finalResult.categoryStrikes ?? proctoring.categoryStrikes;
    const terminatedCatTitle =
      finalResult.terminatedCategoryTitle ??
      (finalResult.terminatedCategory
        ? PROCTORING_CATEGORY_TITLES[finalResult.terminatedCategory]
        : null);

    const isFullscreenExitTermination =
      finalResult.terminatedCategoryTitle === FULLSCREEN_TERMINATION_REASON_CODE ||
      finalResult.reason === FULLSCREEN_TERMINATED_MESSAGE;
    const isMasterExitTermination =
      finalResult.terminatedCategoryTitle === EXIT_TERMINATION_REASON_CODE ||
      finalResult.reason === EXIT_TERMINATED_MESSAGE;
    return (
      <div className="min-h-[100dvh] overflow-x-hidden flex items-center justify-center bg-slate-50 px-4 py-10 dark:bg-black transition-[transform,opacity,background-color,border-color] duration-200 ease-out">
        {/* Keep centered square ViolationOverlayCard open on Strike 3/3 or Exit Strike 2/2 until dismissed */}
        {(exitViolationCard || proctoring.activeViolationCard) && !terminatedCardDismissed && (
          <ViolationOverlayCard
            card={exitViolationCard ?? proctoring.activeViolationCard}
            onAcknowledge={() => {
              setExitViolationCard(null);
              proctoring.acknowledgeViolationCard();
            }}
            onViewSubmission={handleViewTerminatedSubmission}
          />
        )}

        <Card className="w-full max-w-lg text-center shadow-xl dark:border-white/[0.12] dark:bg-card">
          <CardHeader className="space-y-3">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-slate-100 dark:bg-muted">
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
                  : finalResult.isProvisionalMixed
                    ? "warning"
                    : finalResult.passed
                      ? "success"
                      : "secondary"
              }
              className="mx-auto"
            >
              {wasTerminated
                ? isFullscreenExitTermination
                  ? "Exam Terminated (Fullscreen Exit 2/2)"
                  : isMasterExitTermination
                    ? "Terminated (Exit Violation 2/2)"
                    : `Auto-Terminated (${terminatedCatTitle || "3/3 Category Violation"})`
                : finalResult.status === "auto_submitted"
                  ? "Auto-Submitted (Scheduled Expiry)"
                  : isWrittenOnly
                    ? "All Written Answers Submitted — Awaiting Teacher Marking"
                    : isMixedPending
                      ? "Final Result: Pending Teacher Grading"
                      : finalResult.passed
                        ? "Exam Passed"
                        : "Exam Submitted"}
            </Badge>
            <CardTitle className="text-2xl">{exam.title}</CardTitle>
            {isFullscreenExitTermination && (
              <p className="text-sm font-semibold text-red-600 dark:text-red-400">
                {FULLSCREEN_TERMINATED_MESSAGE} — your exam was automatically ended after exiting fullscreen twice.
              </p>
            )}
            {finalResult.status === "auto_submitted" && finalResult.reason && (
              <p className="text-xs font-medium text-amber-700 dark:text-amber-300">
                {finalResult.reason}
              </p>
            )}
            {finalResult.isProvisionalMixed && !wasTerminated && (
              <div className="rounded-xl border border-amber-200 bg-amber-50/90 p-3.5 text-left text-xs text-amber-900 dark:border-amber-400/30 dark:bg-amber-500/12 dark:text-amber-200 space-y-1.5">
                {isWrittenOnly ? (
                  <>
                    <p className="font-semibold">
                      All Written Answers Submitted — Awaiting Teacher Marking
                    </p>
                    <p>
                      Written Questions ({finalResult.writtenCount ?? 0}): Submitted for manual checking. Your final score and Pass/Fail outcome will appear once your teacher releases the result.
                    </p>
                  </>
                ) : (
                  <>
                    <p className="font-semibold text-foreground">
                      Instant MCQ Score: {finalResult.mcqScore ?? 0} /{" "}
                      {finalResult.mcqMaxMarks ?? 0} ({finalResult.mcqPercentage ?? 0}%)
                    </p>
                    <p className="text-slate-700 dark:text-zinc-300 tabular-nums">
                      Correct: {finalResult.mcqCorrectCount ?? finalResult.correctCount} · Incorrect: {finalResult.mcqIncorrectCount ?? 0} · Unanswered: {finalResult.unansweredMcqCount ?? 0}
                    </p>
                    <p className="font-medium">
                      Written Questions ({finalResult.writtenCount ?? 0}): Submitted — Pending Teacher Checking
                    </p>
                    <p className="font-semibold">
                      Final Result: Pending Teacher Grading
                    </p>
                  </>
                )}
              </div>
            )}
            {wasTerminated ? (
              <div className="rounded-xl border border-red-300 bg-red-50 p-3.5 text-left text-xs text-red-800 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-200">
                <p className="font-bold">
                  {isMasterExitTermination
                    ? EXIT_TERMINATED_MESSAGE
                    : `Exam Auto-Terminated — Strike 3 of 3 Reached in ${terminatedCatTitle || "Proctoring Category"}`}
                </p>
                <p className="mt-1">
                  {finalResult.reason ||
                    "Reached maximum violation strikes."}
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
                <p className="text-xs text-slate-500">
                  {isWrittenOnly
                    ? "Written"
                    : isMixedPending
                      ? "MCQ Score"
                      : "Final Score"}
                </p>
                <p className="mt-1 text-2xl font-extrabold text-primary tabular-nums">
                  {isWrittenOnly ? "Submitted" : `${finalResult.score}%`}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">
                  {finalResult.isProvisionalMixed ? "Final Result" : "Correct"}
                </p>
                <p className="mt-1 text-xl font-bold text-slate-900 dark:text-white tabular-nums">
                  {finalResult.isProvisionalMixed
                    ? "Pending"
                    : `${finalResult.correctCount}/${finalResult.totalQuestions}`}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Head Posture</p>
                <p className="mt-1 text-xl font-bold text-slate-900 dark:text-white">
                  {finalCategories.head_pose}/3
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Face Out of Frame</p>
                <p className="mt-1 text-xl font-bold text-slate-900 dark:text-white">
                  {finalCategories.face_out_of_frame ?? 0}/3
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Multiple People</p>
                <p className="mt-1 text-xl font-bold text-slate-900 dark:text-white">
                  {finalCategories.multiple_people}/3
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Identity Guard</p>
                <p className="mt-1 text-xl font-bold text-slate-900 dark:text-white">
                  {finalCategories.unauthorized_person}/3
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Voice Guard</p>
                <p className="mt-1 text-xl font-bold text-slate-900 dark:text-white">
                  {finalCategories.voice_context}/3
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Screen Security</p>
                <p className="mt-1 text-xl font-bold text-slate-900 dark:text-white">
                  {finalCategories.screen_security}/3
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Electronic Device</p>
                <p className="mt-1 text-xl font-bold text-slate-900 dark:text-white">
                  {finalCategories.electronic_device}/3
                </p>
              </div>
            </div>

            {finalResult.violationLog && finalResult.violationLog.length > 0 && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-left text-xs dark:border-slate-800 dark:bg-slate-950/60">
                <p className="font-semibold text-slate-700 dark:text-slate-200">
                  Recorded Violations (Per-Category 3/3 Limit)
                </p>
                <ul className="mt-1.5 space-y-1 text-slate-600 dark:text-slate-400">
                  {finalResult.violationLog.map((v, i) => (
                    <li key={`${v.timestamp}-${i}`}>
                      • Strike {v.strikeNumber}/3: {v.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <Button
              size="lg"
              className="min-h-[44px] w-full bg-primary text-white hover:bg-primary/100"
              onClick={() => {
                clearLocalBackup(backupKey, legacyBackupKey);
                if (wasTerminated || !finalResult.passed) {
                  clearExamSessionState(exam.id, student.uid, attempt.id);
                }
                router.push(`/student/records/attempts/${attempt.id}`);
              }}
            >
              View Result Report
            </Button>

            {(() => {
              const resolvedPolicy = resolveExamRetakePolicy(exam);
              const fallbackEligibility = evaluateRetakeEligibility(
                [
                  {
                    id: attempt.id,
                    status: finalResult.status,
                    attemptNumber: attempt.attemptNumber ?? 1,
                    terminatedReason: finalResult.reason,
                    terminationReason: finalResult.reason,
                    retakeReason: attempt.retakeReason ?? null,
                    startedAt: attempt.startedAt,
                    submittedAt: Date.now(),
                  },
                ],
                resolvedPolicy
              );
              const postEligibility =
                finalResult.retakeEligibility ?? fallbackEligibility;

              if (postEligibility.canRetake) {
                const actionLabel = formatStudentRetakeActionLabel(postEligibility);
                return (
                  <div className="space-y-2">
                    {postEligibility.shouldResumeFromTerminated && (
                      <p className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-center text-xs font-medium text-blue-800 dark:border-blue-900/60 dark:bg-blue-950/30 dark:text-blue-200">
                        You can resume from Question {currentIndex + 1} with your saved answers and remaining time (fresh 0 / 3 strikes).
                      </p>
                    )}
                    <Button
                      size="lg"
                      variant={wasTerminated ? "default" : "outline"}
                      className={
                        wasTerminated
                          ? "min-h-[44px] w-full bg-amber-600 text-white hover:bg-amber-700"
                          : "min-h-[44px] w-full"
                      }
                      onClick={() => {
                        clearLocalBackup(backupKey, legacyBackupKey);
                        clearExamSessionState(exam.id, student.uid, attempt.id);
                        if (onRetake) {
                          onRetake();
                        } else {
                          router.push(`/student/exam/${exam.id}?retake=1`);
                        }
                      }}
                    >
                      {actionLabel}
                    </Button>
                  </div>
                );
              }
              return (
                <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-center text-xs font-medium text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
                  {postEligibility.blockedReason || "No Retakes Remaining"}
                </p>
              );
            })()}

            <Button
              size="lg"
              variant="outline"
              className="min-h-[44px] w-full"
              onClick={() => {
                clearLocalBackup(backupKey, legacyBackupKey);
                if (wasTerminated || !finalResult.passed) {
                  clearExamSessionState(exam.id, student.uid, attempt.id);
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

  const answeredCount = orderedQuestions.reduce((acc, q) => {
    if (q.type === "written") {
      return acc + ((writtenAnswers[q.id] ?? "").trim().length > 0 ? 1 : 0);
    }
    return acc + (answers[q.id] !== undefined ? 1 : 0);
  }, 0);
  const activeIdentityStrikes = Math.max(
    proctoring.categoryStrikes.multiple_people,
    proctoring.categoryStrikes.unauthorized_person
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
      className="exam-lockdown-surface min-h-[100dvh] overflow-x-hidden flex flex-col bg-slate-50 dark:bg-black select-none"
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

      {/* Centered Square Violation Card with Full-Screen Blurred Backdrop (Exit 2/2 takes urgent priority) */}
      <ViolationOverlayCard
        card={exitViolationCard ?? proctoring.activeViolationCard}
        onAcknowledge={() => {
          if (exitViolationCard) {
            setExitViolationCard(null);
            return;
          }
          proctoring.acknowledgeViolationCard();
        }}
        onViewSubmission={() => {
          setExitViolationCard(null);
          handleViewTerminatedSubmission();
        }}
      />

      {/* Stage 1 & Stage 3 Non-Strike Blocking Exam-Blur Reminder Modal (unblurred live mini-preview + Okay button) */}
      {!exitViolationCard && !proctoring.activeViolationCard && !finalResult && (
        <BlockingReminderOverlay
          reminderState={proctoring.reminderState}
          stream={stream}
          onOkay={proctoring.acknowledgeReminder}
        />
      )}

      {/* Fullscreen Restore Alert Overlay (non-strike prompt when fullscreen is exited) */}
      {!proctoring.activeViolationCard && proctoring.browserOverlay && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4">
          <Card className="relative z-[70] w-full max-w-md border-primary bg-nav text-white shadow-[var(--shadow-floating)]">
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
                className="min-h-[44px] w-full bg-primary text-white hover:bg-primary/100 transition-[transform,opacity,background-color,border-color] duration-200"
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
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/65 p-4">
          <Card className="relative z-[70] w-full max-w-md border-border bg-card shadow-[var(--shadow-floating)]">
            <CardHeader className="text-center space-y-2">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-600 dark:bg-emerald-950 dark:text-emerald-400">
                <Send className="h-6 w-6" />
              </div>
              <CardTitle className="text-xl">Submit Final Exam?</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 text-center">
              <p className="text-sm text-slate-600 dark:text-slate-300">
                You have answered{" "}
                <span className="font-bold text-slate-900 dark:text-white tabular-nums">
                  {answeredCount} of {orderedQuestions.length}
                </span>{" "}
                questions ({orderedQuestions.length - answeredCount} unanswered). Once submitted, your answers are final and camera/mic monitoring stops immediately.
              </p>
              {(() => {
                const mcqQs = orderedQuestions.filter((q) => q.type !== "written");
                const writtenQs = orderedQuestions.filter((q) => q.type === "written");
                const mcqDone = mcqQs.filter((q) => answers[q.id] !== undefined).length;
                const writtenDone = writtenQs.filter(
                  (q) => (writtenAnswers[q.id] ?? "").trim().length > 0
                ).length;
                if (mcqQs.length === 0 || writtenQs.length === 0) return null;
                return (
                  <div className="grid grid-cols-2 gap-2 text-xs tabular-nums">
                    <div className="rounded-xl bg-primary/10 px-3 py-2">
                      <p className="font-semibold text-primary">
                        Phase 1 · MCQs
                      </p>
                      <p className="mt-0.5 text-slate-700 dark:text-slate-200">
                        {mcqDone} / {mcqQs.length} answered
                      </p>
                    </div>
                    <div className="rounded-xl bg-sky-50 px-3 py-2 dark:bg-sky-950/30">
                      <p className="font-semibold text-sky-700 dark:text-sky-300">
                        Phase 2 · Written
                      </p>
                      <p className="mt-0.5 text-slate-700 dark:text-slate-200">
                        {writtenDone} / {writtenQs.length} answered
                      </p>
                    </div>
                  </div>
                );
              })()}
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

      {/* 1-Minute Exam Window Expiry Warning Banner */}
      {expiryWarningSecLeft !== null && (
        <div
          role="alert"
          aria-live="assertive"
          className="sticky top-0 z-[46] border-b border-rose-500 bg-rose-600 px-4 py-2.5 text-white shadow-md"
        >
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 text-xs sm:text-sm font-semibold">
            <div className="flex items-center gap-2">
              <Clock className="h-4 w-4 shrink-0" />
              <span>
                Final 1-Minute Warning: This examination closes in{" "}
                <span className="font-mono tabular-nums underline">
                  {expiryWarningSecLeft}s
                </span>{" "}
                ({formatPktDateTime(exam.scheduledEndAt)}). All saved answers will auto-submit automatically.
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Teacher Remote Warning Banner */}
      {attempt.teacherWarning && (
        <div className="sticky top-0 z-[45] border-b border-amber-400 bg-amber-500 px-4 py-3 text-slate-950 shadow-md">
          <div className="mx-auto flex max-w-7xl items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 text-sm font-semibold">
              <AlertTriangle className="h-5 w-5 shrink-0" />
              <span>Proctor Message: {attempt.teacherWarning.message}</span>
            </div>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="min-h-[44px] sm:min-h-[36px]"
              onClick={() => void dismissTeacherWarning(attempt.id).catch(() => {})}
            >
              Acknowledge
            </Button>
          </div>
        </div>
      )}

      {/* Mobile-First Sticky Exam & Proctoring Header */}
      <header className="sticky top-0 z-40 border-b border-slate-200/85 bg-white/92 glass-chrome portal-safe-top dark:border-white/[0.10] dark:bg-background/95">
        <div className="mx-auto flex max-w-7xl flex-col gap-2 px-3 py-2 sm:px-6 sm:py-2.5 md:flex-row md:items-center md:justify-between">
          <div className="flex items-center justify-between gap-2 min-w-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <ExamVideoPreview
                videoRef={videoRef}
                subscribeGazeTelemetry={proctoring.subscribeGazeTelemetry}
              />
              <div className="min-w-0">
                <p className="truncate text-xs font-bold text-slate-900 dark:text-zinc-50 sm:text-sm">
                  {exam.title}
                </p>
                <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-zinc-400">
                  <span className="inline-flex items-center gap-1">
                    <Lock className="h-3 w-3 text-primary" />
                    Exam Session
                  </span>
                  {proctoring.modelsLoading && (
                    <span className="inline-flex items-center gap-1 text-primary">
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
                scheduledEndMs={scheduledEndMs}
                initialBackupRemainingSec={initialBackupRemainingSec}
                paused={Boolean(finalResult || pendingSync)}
                variant="mobile"
              />
              <Button
                type="button"
                size="icon"
                variant="outline"
                className="min-h-[44px] min-w-[44px]"
                onClick={() => setMobilePaletteOpen(true)}
                aria-label="Open question palette"
              >
                <Grid className="h-4 w-4" />
              </Button>
            </div>
          </div>

          <div className="flex items-center gap-2">
          <ProctoringStatusBar
            visionStatus={proctoring.visionStatus}
            categoryStrikes={proctoring.categoryStrikes}
            micStatus={proctoring.micStatus}
            speechSupported={proctoring.speechSupported}
            speechGuardStatus={proctoring.speechGuardStatus}
            contextKeywordCount={proctoring.contextKeywordCount}
            hasSpokenAlert={Boolean(proctoring.spokenAlert)}
            deviceDetectorStatus={proctoring.deviceDetectorStatus}
            hasScreenShieldAlert={Boolean(proctoring.screenShieldAlert)}
            identityGuardStatus={proctoring.identityGuardStatus}
            subscribeGazeTelemetry={proctoring.subscribeGazeTelemetry}
            subscribeIdentityMatch={proctoring.subscribeIdentityMatch}
            startedAtMs={startedAtMs}
            durationMinutes={effectiveDurationMinutes}
            scheduledEndMs={scheduledEndMs}
            initialBackupRemainingSec={initialBackupRemainingSec}
            timerPaused={Boolean(finalResult || pendingSync)}
            onTickRemainingSec={handleTimerTickRemainingSec}
            onFiveSecondPersist={handleTimerFiveSecondPersist}
            onTimerExpire={handleTimerExpire}
            onReArmAudioGuard={proctoring.reArmAudioGuardFromGesture}
          />
          </div>
        </div>

        {/* Non-blocking Resume-From-Termination Confirmation Banner */}
        {showResumedNotice &&
          resumedQuestionBannerNumber !== null &&
          !finalResult && (
            <div
              role="status"
              aria-live="polite"
              className="border-t border-blue-300/80 bg-blue-50/95 text-blue-950 dark:border-blue-500/30 dark:bg-blue-950/90 dark:text-blue-100"
            >
              <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-3 py-1.5 sm:px-6 sm:py-2">
                <p className="text-xs font-medium leading-snug sm:text-[13px]">
                  Resuming your exam from Question {resumedQuestionBannerNumber} with your previously saved answers.
                </p>
                <button
                  type="button"
                  onClick={() => setShowResumedNotice(false)}
                  className="shrink-0 rounded-md px-2 py-0.5 text-[11px] font-semibold text-blue-700 hover:bg-blue-100 dark:text-blue-300 dark:hover:bg-blue-900/50"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

        {/* Stage 2 Lightweight Unblurred Top Grace Strip (0 strikes, clean message only, auto-clears on fix, escalates only after 5 full minutes uncorrected) */}
        {proctoring.reminderState.stage === "TOP_BANNER_GRACE" &&
          proctoring.reminderState.bannerMessage &&
          !proctoring.isBlurred &&
          !finalResult && (
            <div
              role="status"
              aria-live="polite"
              className="border-t border-amber-300/80 bg-amber-50/95 text-amber-950 dark:border-amber-500/30 dark:bg-amber-950/90 dark:text-amber-100"
            >
              <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-3 py-1.5 sm:px-6 sm:py-2">
                <div className="flex items-center gap-2 min-w-0">
                  {proctoring.reminderState.activeIssues.includes("low_light") ||
                  proctoring.reminderState.activeIssues.includes(
                    "dark_identity"
                  ) ? (
                    <Sun className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                  ) : (
                    <Camera className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                  )}
                  <p className="text-xs font-medium leading-snug sm:text-[13px]">
                    {proctoring.reminderState.bannerMessage}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span
                    data-sentinel-reminder-countdown="true"
                    className="rounded-md border border-amber-400/70 bg-amber-200/80 px-2 py-0.5 text-[11px] font-bold tabular-nums text-amber-950 dark:border-amber-500/40 dark:bg-amber-500/20 dark:text-amber-200"
                    title="Time remaining before unfulfilled reminder triggers a violation strike"
                  >
                    {proctoring.reminderState.countdownLabel || "05:00"}
                  </span>
                </div>
              </div>
            </div>
          )}
      </header>

      {/* Immediate Microphone Permission Banner (only when SpeechRecognition needs permission) */}
      {proctoring.speechGuardStatus === "permission_denied" &&
        !proctoring.isBlurred && (
          <div className="mx-auto mt-3 w-full max-w-7xl px-4 sm:px-6">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-500 bg-rose-600/95 px-4 py-2.5 text-xs font-bold text-white shadow-md sm:text-sm">
              <span className="flex items-center gap-2.5">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>
                  {proctoring.micWarning ||
                    "Mic Permission Required — allow microphone access so Question Voice Guard can monitor spoken exam content."}
                </span>
              </span>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={proctoring.reArmAudioGuardFromGesture}
                className="min-h-[44px] sm:min-h-[34px] bg-white text-rose-700 hover:bg-rose-50"
              >
                Enable Mic
              </Button>
            </div>
          </div>
        )}

      {/* Spoken Question / Option Match Warning Toast */}
      {proctoring.spokenAlert && !proctoring.isBlurred && (
        <div className="mx-auto mt-3 w-full max-w-7xl px-4 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-500 bg-rose-600/95 px-4 py-2.5 text-xs font-bold text-white shadow-md sm:text-sm">
            <span className="flex items-center gap-2.5">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{proctoring.spokenAlert.message}</span>
            </span>
            <button
              type="button"
              onClick={proctoring.dismissSpokenAlert}
              className="rounded-md bg-white/20 px-2.5 py-1 text-xs font-semibold text-white hover:bg-white/30"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Blocking Fullscreen Entry Gate (before questions are shown if started/reloaded outside fullscreen) */}
      {fullscreenSupportedClient && fullscreenGateOpen && !fullscreenWarningOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="fullscreen-entry-gate-title"
          className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/95 p-4 backdrop-blur-sm"
        >
          <Card className="w-full max-w-md border-primary bg-nav text-white shadow-[var(--shadow-floating)]">
            <CardHeader className="space-y-3 text-center">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/20 text-sky-400">
                <Maximize2 className="h-8 w-8" />
              </div>
              <CardTitle id="fullscreen-entry-gate-title" className="text-xl text-white">
                Enter Fullscreen to Continue Exam
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 text-center">
              <p className="text-sm leading-relaxed text-slate-300">
                This proctored examination requires fullscreen mode before questions can be displayed.
              </p>
              <Button
                type="button"
                size="lg"
                onClick={() => void handleEnterOrResumeFullscreen()}
                className="min-h-[48px] w-full bg-primary text-white hover:bg-primary-hover"
              >
                <Maximize2 className="h-4 w-4" />
                Enter Fullscreen to Continue Exam
              </Button>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Strike 1 Blocking Final Warning Modal (covers exam so questions cannot be answered outside fullscreen) */}
      {fullscreenSupportedClient && fullscreenWarningOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="fullscreen-warning-modal-title"
          className="fixed inset-0 z-[85] flex items-center justify-center bg-slate-950/95 p-4 backdrop-blur-sm"
        >
          <Card className="w-full max-w-md border-2 border-red-500 bg-slate-950 text-white shadow-2xl">
            <CardHeader className="space-y-3 text-center">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-red-500/20 text-red-400">
                <AlertTriangle className="h-8 w-8" />
              </div>
              <Badge variant="destructive" className="mx-auto">
                Final Warning • 1 / 2
              </Badge>
              <CardTitle id="fullscreen-warning-modal-title" className="text-xl text-white">
                Fullscreen Exited — Final Warning (1 / 2)
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 text-center">
              <p className="text-sm leading-relaxed text-slate-200">
                A violation has been recorded. If you exit fullscreen one more time, your exam will be terminated and submitted immediately.
              </p>
              <Button
                type="button"
                size="lg"
                onClick={() => void handleEnterOrResumeFullscreen()}
                className="min-h-[48px] w-full bg-red-600 text-white hover:bg-red-700"
              >
                <Maximize2 className="h-4 w-4" />
                Return to Fullscreen &amp; Resume Exam
              </Button>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Stage 1 (Non-Strike) Pre-Warning Toast Banner */}
      {proctoring.yellowPreWarning && !proctoring.isBlurred && (
        <div className="mx-auto mt-3 w-full max-w-7xl px-4 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-amber-400 bg-amber-100/95 px-4 py-2.5 text-xs font-semibold text-amber-950 shadow-sm sm:text-sm dark:border-amber-600/80 dark:bg-amber-950/85 dark:text-amber-100">
            <span className="flex items-center gap-2.5">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <span>{proctoring.yellowPreWarning.message}</span>
            </span>
            <span className="rounded-md bg-amber-200/80 px-2 py-0.5 font-mono text-xs font-bold text-amber-900 dark:bg-amber-900/70 dark:text-amber-200">
              Pre-Warning • 0 Strikes Logged
            </span>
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
              className="inline-flex items-center gap-1 rounded-lg border border-amber-400/60 bg-white/70 px-2.5 py-1 text-xs font-semibold text-amber-900 hover:bg-white dark:bg-amber-900/40 dark:text-amber-100"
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
              className="min-h-[44px] sm:min-h-[36px] px-3 sm:px-2.5 text-xs"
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

      {/* Main Responsive Split Grid (cleared above fixed bottom nav bar) */}
      <main
        aria-hidden={
          proctoring.isBlurred || proctoring.reminderState.isBlockingBlurActive
            ? true
            : undefined
        }
        className={`mx-auto grid w-full max-w-7xl flex-1 grid-cols-1 gap-6 px-3 pt-4 pb-28 sm:px-6 sm:pt-6 sm:pb-32 lg:grid-cols-12 transition-[transform,opacity,background-color,border-color] duration-200 ease-out ${
          proctoring.isBlurred
            ? "blur-xl pointer-events-none select-none"
            : proctoring.reminderState.isBlockingBlurActive
              ? "blur-md pointer-events-none select-none"
              : ""
        }`}
      >
        <section className="flex flex-col justify-between gap-4 lg:col-span-8">
          {currentQuestion && (
            <QuestionCardPanel
              question={currentQuestion}
              questionIndex={currentIndex}
              totalQuestions={orderedQuestions.length}
              hasMcqs={phaseStats.hasMcqs}
              hasWritten={phaseStats.hasWritten}
              optionOrder={optionOrderForCurrent}
              selectedOptionIndex={answers[currentQuestion.id]}
              writtenAnswer={writtenAnswers[currentQuestion.id] ?? ""}
              isMarkedForReview={markedForReview.includes(currentQuestion.id)}
              isLocked={lockedQuestionIds.includes(currentQuestion.id)}
              onSelectOption={handleSelectOption}
              onChangeWrittenAnswer={handleChangeWrittenAnswer}
              onToggleMarkReview={handleToggleMarkReview}
            />
          )}
        </section>

        {/* Desktop Sidebar */}
        <aside className="hidden space-y-4 lg:col-span-4 lg:block">
          <ProctoringTelemetrySidebar
            livekitStatus={livekit.status}
            identityGuardStatus={proctoring.identityGuardStatus}
            activeIdentityStrikes={activeIdentityStrikes}
            effectiveMaxStrikes={effectiveMaxStrikes}
            subscribeGazeTelemetry={proctoring.subscribeGazeTelemetry}
            subscribeMicLevel={proctoring.subscribeMicLevel}
            subscribeIdentityMatch={proctoring.subscribeIdentityMatch}
            fallbackNotices={proctoring.fallbackNotices}
          />

          <QuestionPaletteCard
            questions={orderedQuestions}
            answers={answers}
            writtenAnswers={writtenAnswers}
            markedForReview={markedForReview}
            lockedQuestionIds={lockedQuestionIds}
            currentIndex={currentIndex}
            submitting={submitting}
            onSelectIndex={goToQuestion}
            onRequestSubmit={handleRequestSubmit}
          />
        </aside>
      </main>

      {/* Fixed Bottom Previous (Left) / Progress (Center) / Next or Submit (Right) Bar */}
      <QuestionNavControls
        currentIndex={currentIndex}
        totalQuestions={orderedQuestions.length}
        phaseLabel={
          currentQuestion?.type === "written"
            ? phaseStats.hasMcqs
              ? "Phase 2 of 2 • Written"
              : "Written Response"
            : phaseStats.hasWritten
              ? "Phase 1 of 2 • MCQs"
              : "Multiple Choice"
        }
        submitting={submitting}
        onPrev={handlePrevQuestion}
        onNext={handleNextQuestion}
        onRequestSubmit={handleRequestSubmit}
      />

      {/* Mobile Question Palette Drawer */}
      {mobilePaletteOpen && (
        <div className="fixed inset-0 z-[70] lg:hidden transition-opacity duration-200 ease-out">
          <div
            className="fixed inset-0 z-[60] bg-black/70"
            onClick={() => setMobilePaletteOpen(false)}
          />
          <div className="fixed inset-x-0 bottom-0 z-[70] rounded-t-3xl border-t border-slate-200 bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl dark:border-white/[0.12] dark:bg-card">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-zinc-50 tabular-nums">
                Question Palette ({answeredCount}/{orderedQuestions.length})
              </h3>
              <button
                type="button"
                onClick={() => setMobilePaletteOpen(false)}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-muted dark:text-zinc-300 cursor-pointer touch-manipulation"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="space-y-4 max-h-64 overflow-y-auto overscroll-y-contain pb-2">
              {phaseStats.hasMcqs && (
                <div className="space-y-2">
                  <p className="text-xs font-semibold uppercase tracking-wider text-primary">
                    Phase 1: MCQs
                  </p>
                  <div className="grid grid-cols-6 gap-2">
                    {orderedQuestions.map((q, idx) => {
                      if (q.type === "written") return null;
                      const isCurrent = idx === currentIndex;
                      const isAnswered = answers[q.id] !== undefined;
                      const isMarked = markedForReview.includes(q.id);
                      const isLocked = lockedQuestionIds.includes(q.id);
                      return (
                        <button
                          key={q.id}
                          type="button"
                          onClick={() => goToQuestion(idx)}
                          className={`min-h-[44px] rounded-xl text-xs font-bold transition-[transform,opacity,background-color,border-color] duration-200 ease-out flex items-center justify-center gap-0.5 tabular-nums touch-manipulation ${
                            isCurrent
                              ? "bg-primary text-white"
                              : isLocked
                                ? "border border-emerald-400/40 bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-200"
                                : isMarked
                                  ? "bg-amber-100 text-amber-800 dark:bg-amber-500/18 dark:text-amber-200"
                                  : isAnswered
                                    ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/18 dark:text-emerald-200"
                                    : "bg-slate-100 text-slate-600 dark:bg-muted dark:text-zinc-300"
                          }`}
                        >
                          <span>{idx + 1}</span>
                          {isLocked && <Lock className="h-2.5 w-2.5 shrink-0 opacity-85" aria-hidden="true" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              {phaseStats.hasWritten && (
                <div
                  className={`space-y-2 ${
                    phaseStats.hasMcqs
                      ? "border-t border-slate-100 pt-3 dark:border-white/[0.08]"
                      : ""
                  }`}
                >
                  <p className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-300">
                    Phase 2: Written Questions
                  </p>
                  <div className="grid grid-cols-6 gap-2">
                    {orderedQuestions.map((q, idx) => {
                      if (q.type !== "written") return null;
                      const isCurrent = idx === currentIndex;
                      const isAnswered = Boolean((writtenAnswers[q.id] ?? "").trim());
                      const isMarked = markedForReview.includes(q.id);
                      const isLocked = lockedQuestionIds.includes(q.id);
                      return (
                        <button
                          key={q.id}
                          type="button"
                          onClick={() => goToQuestion(idx)}
                          className={`min-h-[44px] rounded-xl text-xs font-bold transition-[transform,opacity,background-color,border-color] duration-200 ease-out flex items-center justify-center gap-0.5 tabular-nums touch-manipulation ${
                            isCurrent
                              ? "bg-primary text-white"
                              : isLocked
                                ? "border border-emerald-400/40 bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-200"
                                : isMarked
                                  ? "bg-amber-100 text-amber-800 dark:bg-amber-500/18 dark:text-amber-200"
                                  : isAnswered
                                    ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/18 dark:text-emerald-200"
                                    : "bg-slate-100 text-slate-600 dark:bg-muted dark:text-zinc-300"
                          }`}
                        >
                          <span>{idx + 1}</span>
                          {isLocked && <Lock className="h-2.5 w-2.5 shrink-0 opacity-85" aria-hidden="true" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
            <Button
              type="button"
              variant="success"
              className="mt-4 min-h-[44px] w-full transition-[transform,opacity,background-color,border-color] duration-200 ease-out"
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
