"use client";

import * as React from "react";
import type { FaceLandmarker } from "@mediapipe/tasks-vision";
import type { ObjectDetection } from "@tensorflow-models/coco-ssd";
import { recordViolation } from "@/lib/firebase-db";
import { startVoiceActivityMonitor } from "@/lib/proctoring/audio-monitor";
import { captureVideoFrameDataUrl } from "@/lib/proctoring/face-recognition";
import {
  analyzeHeadAndGaze,
  loadHeadGazeTracker,
  type GazeTelemetry,
} from "@/lib/proctoring/head-gaze-tracker";
import {
  detectProhibitedObjects,
  loadObjectDetector,
} from "@/lib/proctoring/object-detector";
import type {
  ViolationLogEntry,
  ViolationSeverity,
  ViolationType,
} from "@/types/exam";

export interface BlockedOverlayState {
  type: ViolationType;
  title: string;
  message: string;
  detail?: string;
  requiresFullscreenRestore?: boolean;
  requiresFaceCenter?: boolean;
}

export type VisionEngineStatus = "loading" | "active" | "error";

export interface MaxStrikesTerminationPayload {
  reason: string;
  strikes: number;
  violationLog: ViolationLogEntry[];
}

interface UseProctoringOptions {
  enabled: boolean;
  examId: string;
  attemptId: string;
  studentId: string;
  studentName: string;
  maxStrikes: number;
  gracePeriodSec?: number;
  gazeGracePeriod?: number;
  fullscreenSupported: boolean;
  stream: MediaStream | null;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  initialStrikes: number;
  onStrikeLogged?: (nextStrikeCount: number, type: ViolationType) => void;
  onMaxStrikesReached?: (payload: MaxStrikesTerminationPayload) => void;
}

export function useProctoring(options: UseProctoringOptions) {
  const {
    enabled,
    examId,
    attemptId,
    studentId,
    studentName,
    maxStrikes,
    gracePeriodSec,
    gazeGracePeriod,
    fullscreenSupported,
    stream,
    videoRef,
    initialStrikes,
    onStrikeLogged,
    onMaxStrikesReached,
  } = options;

  const effectiveMaxStrikes = maxStrikes > 0 ? maxStrikes : 3;
  const resolvedGraceSec =
    typeof gazeGracePeriod === "number" && gazeGracePeriod > 0
      ? gazeGracePeriod
      : typeof gracePeriodSec === "number" && gracePeriodSec > 0
        ? gracePeriodSec
        : 1.5;

  const [visionStatus, setVisionStatus] =
    React.useState<VisionEngineStatus>("loading");
  const [visionError, setVisionError] = React.useState<string | null>(null);
  const [modelsLoading, setModelsLoading] = React.useState(true);
  const [modelStatus, setModelStatus] = React.useState(
    "Preparing AI FaceLandmarker..."
  );
  const [fallbackNotices, setFallbackNotices] = React.useState<string[]>([]);
  const [gazeTelemetry, setGazeTelemetry] = React.useState<GazeTelemetry>({
    faceCount: 1,
    status: "ok",
    violationCode: null,
    reason: "Centered & attentive",
    yawDeg: 0,
    yawOffset: 0,
    pitchOffset: 0,
    irisOffset: 0,
  });
  const [micLevel, setMicLevel] = React.useState(0);
  const [gazeCountdownSec, setGazeCountdownSec] = React.useState<number | null>(
    null
  );
  const [blockedOverlay, setBlockedOverlay] =
    React.useState<BlockedOverlayState | null>(null);
  const [visionOverlay, setVisionOverlay] =
    React.useState<BlockedOverlayState | null>(null);
  const [localStrikes, setLocalStrikes] = React.useState(initialStrikes);
  const [violationLog, setViolationLog] = React.useState<ViolationLogEntry[]>(
    []
  );
  const [recentAlert, setRecentAlert] = React.useState<string | null>(null);

  const strikeCountRef = React.useRef(initialStrikes);
  const violationLogRef = React.useRef<ViolationLogEntry[]>([]);
  const cooldownMapRef = React.useRef<Record<string, number>>({});
  const lastFocusViolationAtRef = React.useRef<number>(0);

  // Grace / anti-spam episode tracking refs
  const violationStartRef = React.useRef<number | null>(null);
  const episodeStrikeCountedRef = React.useRef(false);
  const lastStrikeAtRef = React.useRef<number | null>(null);
  const okSinceRef = React.useRef<number | null>(null);

  const maxStrikeTriggeredRef = React.useRef(false);
  const landmarkerRef = React.useRef<FaceLandmarker | null>(null);
  const objectDetectorRef = React.useRef<ObjectDetection | null>(null);
  const blockedRef = React.useRef<BlockedOverlayState | null>(null);
  const visionOverlayRef = React.useRef<BlockedOverlayState | null>(null);

  const onStrikeLoggedRef = React.useRef(onStrikeLogged);
  const onMaxStrikesReachedRef = React.useRef(onMaxStrikesReached);

  React.useEffect(() => {
    onStrikeLoggedRef.current = onStrikeLogged;
  }, [onStrikeLogged]);

  React.useEffect(() => {
    onMaxStrikesReachedRef.current = onMaxStrikesReached;
  }, [onMaxStrikesReached]);

  React.useEffect(() => {
    strikeCountRef.current = Math.max(strikeCountRef.current, initialStrikes);
  }, [initialStrikes]);

  React.useEffect(() => {
    blockedRef.current = blockedOverlay;
  }, [blockedOverlay]);

  React.useEffect(() => {
    visionOverlayRef.current = visionOverlay;
  }, [visionOverlay]);

  const commitStrike = React.useCallback(
    async (params: {
      type: ViolationType;
      severity: ViolationSeverity;
      description: string;
      logType?: string;
      incrementStrike?: boolean;
      terminationReason?: string;
    }) => {
      if (!enabled || maxStrikeTriggeredRef.current) return;

      setRecentAlert(params.description);
      window.setTimeout(() => setRecentAlert(null), 5000);

      let snapshotDataUrl: string | null = null;
      if (videoRef.current && videoRef.current.readyState >= 2) {
        snapshotDataUrl = captureVideoFrameDataUrl(videoRef.current, 360, 0.68);
      }

      let nextStrikes = strikeCountRef.current;
      if (params.incrementStrike !== false) {
        nextStrikes += 1;
        strikeCountRef.current = nextStrikes;
        setLocalStrikes(nextStrikes);

        const entry: ViolationLogEntry = {
          type: params.logType ?? params.type,
          reason: params.description,
          timestamp: Date.now(),
          strikeNumber: nextStrikes,
        };
        violationLogRef.current = [...violationLogRef.current, entry];
        setViolationLog(violationLogRef.current);
        onStrikeLoggedRef.current?.(nextStrikes, params.type);
      }

      if (nextStrikes >= effectiveMaxStrikes && !maxStrikeTriggeredRef.current) {
        maxStrikeTriggeredRef.current = true;
        const finalReason =
          params.terminationReason ??
          `Exceeded ${effectiveMaxStrikes} proctoring violations (Face missing / Head turned)`;
        onMaxStrikesReachedRef.current?.({
          reason: finalReason,
          strikes: nextStrikes,
          violationLog: [...violationLogRef.current],
        });
      }

      try {
        await recordViolation({
          attemptId,
          examId,
          studentId,
          studentName,
          type: params.type,
          severity: params.severity,
          description: params.description,
          snapshotDataUrl,
          incrementStrike: params.incrementStrike !== false,
        });
      } catch (err) {
        console.warn("Failed to persist violation to Firestore:", err);
      }
    },
    [attemptId, effectiveMaxStrikes, enabled, examId, studentId, studentName, videoRef]
  );

  const triggerViolation = React.useCallback(
    async (params: {
      type: ViolationType;
      severity: ViolationSeverity;
      description: string;
      overlay?: BlockedOverlayState | null;
      cooldownMs?: number;
      incrementStrike?: boolean;
    }) => {
      if (!enabled || maxStrikeTriggeredRef.current) return;

      const now = Date.now();
      const cooldown = params.cooldownMs ?? 6000;
      const lastAt = cooldownMapRef.current[params.type] ?? 0;
      if (now - lastAt < cooldown) {
        if (params.overlay && !blockedRef.current) {
          setBlockedOverlay(params.overlay);
        }
        return;
      }
      cooldownMapRef.current[params.type] = now;

      if (params.overlay) {
        setBlockedOverlay(params.overlay);
      }

      await commitStrike({
        type: params.type,
        severity: params.severity,
        description: params.description,
        incrementStrike: params.incrementStrike,
        terminationReason: `Exceeded ${effectiveMaxStrikes} proctoring violations (Last trigger: ${params.description})`,
      });
    },
    [commitStrike, effectiveMaxStrikes, enabled]
  );

  // 1. Load FaceLandmarker immediately (unblocked by optional COCO-SSD detector)
  React.useEffect(() => {
    if (!enabled) return;
    let active = true;

    (async () => {
      setModelsLoading(true);
      setVisionStatus("loading");
      setVisionError(null);

      try {
        const landmarker = await loadHeadGazeTracker((msg) => {
          if (active) setModelStatus(msg);
        });
        if (!active) return;
        landmarkerRef.current = landmarker;
        setVisionStatus("active");
        setModelStatus("AI Proctoring Active");
      } catch (err) {
        if (!active) return;
        const msg =
          err instanceof Error
            ? err.message
            : "Unable to initialize MediaPipe FaceLandmarker.";
        console.warn("FaceLandmarker load error:", msg);
        setVisionStatus("error");
        setVisionError(msg);
        setModelStatus("AI Proctoring Error");
      } finally {
        if (active) {
          setModelsLoading(false);
        }
      }
    })();

    // Load secondary object detector completely independently in background
    (async () => {
      try {
        const detector = await loadObjectDetector();
        if (active) objectDetectorRef.current = detector;
      } catch (err) {
        console.warn("COCO-SSD object detector unavailable:", err);
        if (active) {
          setFallbackNotices(["Object scanner unavailable on this browser"]);
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [enabled]);

  // 2. Web Audio API always-on mic + VAD
  React.useEffect(() => {
    if (!enabled || !stream) return;
    const controller = startVoiceActivityMonitor({
      stream,
      onVolumeChange: (level) => setMicLevel(level),
      onSustainedSpeech: ({ peakPercent }) => {
        void triggerViolation({
          type: "voice_detected",
          severity: "medium",
          description: `Sustained speech / voice activity detected (${peakPercent}% level)`,
          cooldownMs: 10000,
        });
      },
    });
    return () => controller.stop();
  }, [enabled, stream, triggerViolation]);

  // 3. Continuous Face & Head-Turn Loop via throttled requestAnimationFrame (~160ms = ~6 FPS)
  React.useEffect(() => {
    if (!enabled || visionStatus !== "active") return;

    let cancelled = false;
    let rafId = 0;
    let lastFramePerf = 0;
    let lastMonotonicTimestamp = 0;

    const graceMs = Math.max(500, Math.round(resolvedGraceSec * 1000));
    const restoreHoldMs = 500;
    const sustainedReStrikeMs = 5000;

    const step = (nowPerf: number) => {
      if (cancelled || maxStrikeTriggeredRef.current) return;

      if (nowPerf - lastFramePerf >= 160) {
        lastFramePerf = nowPerf;
        const landmarker = landmarkerRef.current;
        const video = videoRef.current;

        if (landmarker && video && video.readyState >= 2 && video.videoWidth > 0) {
          const monotonicMs = Math.max(
            lastMonotonicTimestamp + 1,
            Math.round(nowPerf)
          );
          lastMonotonicTimestamp = monotonicMs;

          try {
            const telemetry = analyzeHeadAndGaze(landmarker, video, monotonicMs);
            setGazeTelemetry(telemetry);

            const isStep1Violation =
              telemetry.status === "no_face" || telemetry.status === "head_turn";

            if (isStep1Violation) {
              okSinceRef.current = null;
              const nowMs = Date.now();

              if (violationStartRef.current === null) {
                violationStartRef.current = nowMs;
                episodeStrikeCountedRef.current = false;
                lastStrikeAtRef.current = null;
              }

              const violationType: ViolationType =
                telemetry.status === "no_face" ? "no_face" : "head_turn";

              // Immediately blur exam question area on first violating frame
              setVisionOverlay({
                type: violationType,
                title: "Violation Detected",
                message: `Please look straight at the camera. Exam will auto-submit at ${effectiveMaxStrikes} strikes.`,
                detail: telemetry.reason,
                requiresFaceCenter: true,
              });

              if (!episodeStrikeCountedRef.current) {
                const elapsedMs = nowMs - violationStartRef.current;
                const remaining = Math.max(
                  0,
                  Number(((graceMs - elapsedMs) / 1000).toFixed(1))
                );
                setGazeCountdownSec(remaining);

                if (elapsedMs >= graceMs) {
                  episodeStrikeCountedRef.current = true;
                  lastStrikeAtRef.current = nowMs;
                  setGazeCountdownSec(null);

                  void commitStrike({
                    type: violationType,
                    logType: telemetry.violationCode ?? violationType,
                    severity: telemetry.status === "no_face" ? "high" : "high",
                    description: `${telemetry.reason} (> ${resolvedGraceSec}s)`,
                    terminationReason:
                      effectiveMaxStrikes === 3
                        ? "Exceeded 3 proctoring violations (Face missing / Head turned)"
                        : `Exceeded ${effectiveMaxStrikes} proctoring violations (Face missing / Head turned)`,
                  });
                }
              } else if (
                lastStrikeAtRef.current !== null &&
                nowMs - lastStrikeAtRef.current >= sustainedReStrikeMs
              ) {
                // Continuous prolonged violation without facing forward: count additional strike every 5s
                lastStrikeAtRef.current = nowMs;
                void commitStrike({
                  type: violationType,
                  logType: telemetry.violationCode ?? violationType,
                  severity: "critical",
                  description: `Sustained ${telemetry.reason.toLowerCase()} (> 5s continuous)`,
                  terminationReason:
                    effectiveMaxStrikes === 3
                      ? "Exceeded 3 proctoring violations (Face missing / Head turned)"
                      : `Exceeded ${effectiveMaxStrikes} proctoring violations (Face missing / Head turned)`,
                });
              }
            } else {
              // Valid face-forward state
              const nowMs = Date.now();
              if (okSinceRef.current === null) {
                okSinceRef.current = nowMs;
              }
              if (nowMs - okSinceRef.current >= restoreHoldMs) {
                violationStartRef.current = null;
                episodeStrikeCountedRef.current = false;
                lastStrikeAtRef.current = null;
                setGazeCountdownSec(null);
                if (visionOverlayRef.current) {
                  setVisionOverlay(null);
                }
                if (blockedRef.current?.requiresFaceCenter) {
                  setBlockedOverlay(null);
                }
              }
            }
          } catch (err) {
            console.warn("FaceLandmarker frame analysis error:", err);
          }
        }
      }

      rafId = window.requestAnimationFrame(step);
    };

    rafId = window.requestAnimationFrame(step);
    return () => {
      cancelled = true;
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [
    commitStrike,
    effectiveMaxStrikes,
    enabled,
    resolvedGraceSec,
    videoRef,
    visionStatus,
  ]);

  // 4. Secondary COCO-SSD Prohibited Object & Multi-Person Scan Loop
  React.useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let timerId: number | null = null;

    const scan = async () => {
      if (cancelled || maxStrikeTriggeredRef.current) return;
      const detector = objectDetectorRef.current;
      const video = videoRef.current;

      if (detector && video && video.readyState >= 2 && video.videoWidth > 0) {
        try {
          const result = await detectProhibitedObjects(detector, video);

          if (result.phoneDetected) {
            await triggerViolation({
              type: "phone_detected",
              severity: "critical",
              description: "Mobile phone detected in camera frame",
              cooldownMs: 8000,
              overlay: {
                type: "phone_detected",
                title: "Prohibited Device Detected",
                message:
                  "Remove the mobile phone from view and look directly at the camera to resume.",
                requiresFaceCenter: true,
              },
            });
          } else if (result.bookDetected) {
            await triggerViolation({
              type: "book_detected",
              severity: "high",
              description: "Book or written reference material detected",
              cooldownMs: 9000,
              overlay: {
                type: "book_detected",
                title: "Unauthorized Material Detected",
                message:
                  "Clear books or notes from your desk to resume your exam.",
                requiresFaceCenter: true,
              },
            });
          } else if (result.personCount > 1) {
            await triggerViolation({
              type: "multiple_faces",
              severity: "critical",
              description: `${result.personCount} people detected in exam area`,
              cooldownMs: 8000,
              overlay: {
                type: "multiple_faces",
                title: "Multiple People Detected",
                message:
                  "Only the registered candidate may be present during the exam.",
                requiresFaceCenter: true,
              },
            });
          }
        } catch (err) {
          console.warn("Object detection scan error:", err);
        }
      }

      if (!cancelled) {
        timerId = window.setTimeout(scan, 1800);
      }
    };

    timerId = window.setTimeout(scan, 1500);
    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [enabled, triggerViolation, videoRef]);

  // 5. Strict Browser Lockdown (Clipboard, DevTools shortcuts, Visibility, Blur, Fullscreen)
  React.useEffect(() => {
    if (!enabled) return;

    const preventDefault = (e: Event) => {
      e.preventDefault();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      const mod = e.ctrlKey || e.metaKey;
      const isBlockedShortcut =
        e.key === "F12" ||
        e.key === "PrintScreen" ||
        (mod && e.shiftKey && ["i", "j", "c"].includes(key)) ||
        (mod && ["c", "v", "x", "u", "s", "p", "a"].includes(key));

      if (isBlockedShortcut) {
        e.preventDefault();
        e.stopPropagation();
        void triggerViolation({
          type: "shortcut_blocked",
          severity: "low",
          description: `Restricted key combination blocked (${e.key})`,
          cooldownMs: 7000,
          incrementStrike: false,
        });
      }
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        lastFocusViolationAtRef.current = Date.now();
        void triggerViolation({
          type: "tab_switch",
          severity: "high",
          description: "Switched browser tab or minimized application",
          cooldownMs: 4000,
          overlay: {
            type: "tab_switch",
            title: "Tab / App Switch Detected",
            message:
              "Leaving the exam tab is strictly prohibited and has been logged as a strike.",
            requiresFullscreenRestore: fullscreenSupported,
          },
        });
      }
    };

    const handleWindowBlur = () => {
      const now = Date.now();
      if (now - lastFocusViolationAtRef.current < 1500 || document.hidden) {
        return;
      }
      lastFocusViolationAtRef.current = now;
      void triggerViolation({
        type: "window_blur",
        severity: "high",
        description: "Exam window lost focus",
        cooldownMs: 4000,
        overlay: {
          type: "window_blur",
          title: "Window Focus Lost",
          message:
            "Keep the examination window active and in focus at all times.",
          requiresFullscreenRestore: fullscreenSupported,
        },
      });
    };

    const handleFullscreenChange = () => {
      if (fullscreenSupported && !document.fullscreenElement) {
        lastFocusViolationAtRef.current = Date.now();
        void triggerViolation({
          type: "fullscreen_exit",
          severity: "high",
          description: "Exited mandatory fullscreen mode",
          cooldownMs: 3500,
          overlay: {
            type: "fullscreen_exit",
            title: "Fullscreen Mode Required",
            message:
              "You exited fullscreen mode. Re-enter fullscreen to unlock your exam.",
            requiresFullscreenRestore: true,
          },
        });
      }
    };

    document.addEventListener("contextmenu", preventDefault);
    document.addEventListener("copy", preventDefault);
    document.addEventListener("cut", preventDefault);
    document.addEventListener("paste", preventDefault);
    document.addEventListener("selectstart", preventDefault);
    document.addEventListener("dragstart", preventDefault);
    window.addEventListener("keydown", handleKeyDown, { capture: true });
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("blur", handleWindowBlur);
    document.addEventListener("fullscreenchange", handleFullscreenChange);

    return () => {
      document.removeEventListener("contextmenu", preventDefault);
      document.removeEventListener("copy", preventDefault);
      document.removeEventListener("cut", preventDefault);
      document.removeEventListener("paste", preventDefault);
      document.removeEventListener("selectstart", preventDefault);
      document.removeEventListener("dragstart", preventDefault);
      window.removeEventListener("keydown", handleKeyDown, { capture: true });
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("blur", handleWindowBlur);
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
    };
  }, [enabled, fullscreenSupported, triggerViolation]);

  const dismissOverlay = React.useCallback(async () => {
    if (fullscreenSupported && !document.fullscreenElement) {
      try {
        await document.documentElement.requestFullscreen();
      } catch {
        return;
      }
    }
    setBlockedOverlay(null);
  }, [fullscreenSupported]);

  const activeOverlay = blockedOverlay ?? visionOverlay;

  return {
    visionStatus,
    visionError,
    modelsLoading,
    modelStatus,
    fallbackNotices,
    gazeTelemetry,
    micLevel,
    gazeCountdownSec,
    blockedOverlay: activeOverlay,
    isBlurred: Boolean(activeOverlay),
    localStrikes: Math.max(initialStrikes, localStrikes),
    violationLog,
    recentAlert,
    dismissOverlay,
  };
}
