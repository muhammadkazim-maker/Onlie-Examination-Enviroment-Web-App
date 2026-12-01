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
import type { ViolationSeverity, ViolationType } from "@/types/exam";

export interface BlockedOverlayState {
  type: ViolationType;
  title: string;
  message: string;
  requiresFullscreenRestore?: boolean;
  requiresFaceCenter?: boolean;
}

interface UseProctoringOptions {
  enabled: boolean;
  examId: string;
  attemptId: string;
  studentId: string;
  studentName: string;
  maxStrikes: number;
  gracePeriodSec: number;
  fullscreenSupported: boolean;
  stream: MediaStream | null;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  initialStrikes: number;
  onStrikeLogged?: (nextStrikeCount: number, type: ViolationType) => void;
  onMaxStrikesReached?: (reason: string) => void;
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
    fullscreenSupported,
    stream,
    videoRef,
    initialStrikes,
    onStrikeLogged,
    onMaxStrikesReached,
  } = options;

  const [modelsLoading, setModelsLoading] = React.useState(true);
  const [modelStatus, setModelStatus] = React.useState(
    "Preparing AI proctoring engines..."
  );
  const [fallbackNotices, setFallbackNotices] = React.useState<string[]>([]);
  const [gazeTelemetry, setGazeTelemetry] = React.useState<GazeTelemetry>({
    faceCount: 1,
    status: "ok",
    reason: "Centered",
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
  const [localStrikes, setLocalStrikes] = React.useState(initialStrikes);
  const [recentAlert, setRecentAlert] = React.useState<string | null>(null);

  const strikeCountRef = React.useRef(initialStrikes);
  const cooldownMapRef = React.useRef<Record<string, number>>({});
  const lastFocusViolationAtRef = React.useRef<number>(0);
  const offGazeStartRef = React.useRef<number | null>(null);
  const maxStrikeTriggeredRef = React.useRef(false);
  const landmarkerRef = React.useRef<FaceLandmarker | null>(null);
  const objectDetectorRef = React.useRef<ObjectDetection | null>(null);
  const blockedRef = React.useRef<BlockedOverlayState | null>(null);

  React.useEffect(() => {
    strikeCountRef.current = Math.max(strikeCountRef.current, initialStrikes);
  }, [initialStrikes]);

  React.useEffect(() => {
    blockedRef.current = blockedOverlay;
  }, [blockedOverlay]);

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
      setRecentAlert(params.description);
      window.setTimeout(() => setRecentAlert(null), 5000);

      let snapshotDataUrl: string | null = null;
      if (videoRef.current && videoRef.current.readyState >= 2) {
        snapshotDataUrl = captureVideoFrameDataUrl(videoRef.current, 480, 0.72);
      }

      let nextStrikes = strikeCountRef.current;
      if (params.incrementStrike !== false) {
        nextStrikes += 1;
        strikeCountRef.current = nextStrikes;
        setLocalStrikes(nextStrikes);
        onStrikeLogged?.(nextStrikes, params.type);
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
        console.error("Failed to record violation:", err);
      }

      if (nextStrikes >= maxStrikes && !maxStrikeTriggeredRef.current) {
        maxStrikeTriggeredRef.current = true;
        onMaxStrikesReached?.(
          `Maximum cheating strikes (${maxStrikes}) exceeded. Last trigger: ${params.description}`
        );
      }
    },
    [
      attemptId,
      enabled,
      examId,
      maxStrikes,
      onMaxStrikesReached,
      onStrikeLogged,
      studentId,
      studentName,
      videoRef,
    ]
  );

  // 1. Load MediaPipe Face Landmarker & TensorFlow COCO-SSD asynchronously
  React.useEffect(() => {
    if (!enabled) return;
    let active = true;

    (async () => {
      setModelsLoading(true);
      const notices: string[] = [];

      try {
        const landmarker = await loadHeadGazeTracker((msg) => {
          if (active) setModelStatus(msg);
        });
        if (active) landmarkerRef.current = landmarker;
      } catch (err) {
        console.warn("MediaPipe Face Landmarker fallback:", err);
        notices.push("Head/gaze vision degraded on this device");
      }

      try {
        const detector = await loadObjectDetector((msg) => {
          if (active) setModelStatus(msg);
        });
        if (active) objectDetectorRef.current = detector;
      } catch (err) {
        console.warn("COCO-SSD object detector fallback:", err);
        notices.push("Object scanner unavailable on this GPU/browser");
      }

      if (active) {
        setFallbackNotices(notices);
        setModelsLoading(false);
        setModelStatus(
          notices.length > 0
            ? "AI Proctoring active (with fallback)"
            : "All AI Proctoring Engines Active"
        );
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
        triggerViolation({
          type: "voice_detected",
          severity: "medium",
          description: `Sustained speech / voice activity detected (${peakPercent}% level)`,
          cooldownMs: 10000,
        });
      },
    });
    return () => controller.stop();
  }, [enabled, stream, triggerViolation]);

  // 3. Head Pose & Gaze Tracking Loop (MediaPipe Face Landmarker)
  React.useEffect(() => {
    if (!enabled || modelsLoading) return;
    let cancelled = false;
    let timerId: number | null = null;
    let lastTimestamp = 0;

    const tick = () => {
      if (cancelled) return;
      const landmarker = landmarkerRef.current;
      const video = videoRef.current;

      if (landmarker && video && video.readyState >= 2 && video.videoWidth > 0) {
        const nowPerf = Math.max(lastTimestamp + 1, performance.now());
        lastTimestamp = nowPerf;
        try {
          const telemetry = analyzeHeadAndGaze(landmarker, video, nowPerf);
          setGazeTelemetry(telemetry);

          if (telemetry.status === "multiple_faces") {
            offGazeStartRef.current = null;
            setGazeCountdownSec(null);
            triggerViolation({
              type: "multiple_faces",
              severity: "critical",
              description: telemetry.reason,
              cooldownMs: 8000,
              overlay: {
                type: "multiple_faces",
                title: "Multiple Faces Detected",
                message:
                  "Ensure you are alone in the room and only your face is visible.",
                requiresFaceCenter: true,
              },
            });
          } else if (telemetry.status === "ok") {
            offGazeStartRef.current = null;
            setGazeCountdownSec(null);
            if (blockedRef.current?.requiresFaceCenter) {
              setBlockedOverlay(null);
            }
          } else {
            // look_away, head_turn, or no_face -> enforce configurable grace period
            const now = Date.now();
            if (offGazeStartRef.current === null) {
              offGazeStartRef.current = now;
            }
            const elapsedMs = now - offGazeStartRef.current;
            const graceMs = Math.max(1000, gracePeriodSec * 1000);
            const remaining = Math.max(
              0,
              Math.ceil((graceMs - elapsedMs) / 1000)
            );
            setGazeCountdownSec(remaining);

            if (elapsedMs >= graceMs) {
              offGazeStartRef.current = now;
              const violationType: ViolationType =
                telemetry.status === "head_turn"
                  ? "head_turn"
                  : telemetry.status === "no_face"
                    ? "no_face"
                    : "look_away";

              triggerViolation({
                type: violationType,
                severity: telemetry.status === "no_face" ? "high" : "medium",
                description: `${telemetry.reason} for > ${gracePeriodSec}s`,
                cooldownMs: 6000,
                overlay: {
                  type: violationType,
                  title: "Attention Check Required",
                  message: "Look directly at the camera to resume your exam.",
                  requiresFaceCenter: true,
                },
              });
            }
          }
        } catch (err) {
          console.warn("Gaze tracking frame error:", err);
        }
      }

      timerId = window.setTimeout(tick, 240);
    };

    timerId = window.setTimeout(tick, 400);
    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [enabled, gracePeriodSec, modelsLoading, triggerViolation, videoRef]);

  // 4. COCO-SSD Prohibited Object & Multi-Person Scan Loop
  React.useEffect(() => {
    if (!enabled || modelsLoading) return;
    let cancelled = false;
    let timerId: number | null = null;

    const scan = async () => {
      if (cancelled) return;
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
          } else if (result.personCount === 0 && !landmarkerRef.current) {
            await triggerViolation({
              type: "no_face",
              severity: "high",
              description: "Candidate not visible in camera frame",
              cooldownMs: 8000,
              overlay: {
                type: "no_face",
                title: "Candidate Out of Frame",
                message: "Return in front of the camera to resume your exam.",
                requiresFaceCenter: true,
              },
            });
          }
        } catch (err) {
          console.warn("Object detection scan error:", err);
        }
      }

      if (!cancelled) {
        timerId = window.setTimeout(scan, 1600);
      }
    };

    timerId = window.setTimeout(scan, 1200);
    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [enabled, modelsLoading, triggerViolation, videoRef]);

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
        triggerViolation({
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
        triggerViolation({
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
      triggerViolation({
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
        triggerViolation({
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
        // Keep overlay if fullscreen request fails
        return;
      }
    }
    setBlockedOverlay(null);
  }, [fullscreenSupported]);

  return {
    modelsLoading,
    modelStatus,
    fallbackNotices,
    gazeTelemetry,
    micLevel,
    gazeCountdownSec,
    blockedOverlay,
    localStrikes: Math.max(initialStrikes, localStrikes),
    recentAlert,
    dismissOverlay,
  };
}
