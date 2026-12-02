"use client";

import * as React from "react";
import type { FaceLandmarker } from "@mediapipe/tasks-vision";
import type { ObjectDetection } from "@tensorflow-models/coco-ssd";
import { recordViolation } from "@/lib/firebase-db";
import {
  startVoiceActivityMonitor,
  type AudioMonitorController,
  type MicStreamStatus,
} from "@/lib/proctoring/audio-monitor";
import { captureVideoFrameDataUrl } from "@/lib/proctoring/face-recognition";
import {
  analyzeHeadAndGaze,
  loadHeadGazeTracker,
  type GazeTelemetry,
  type Step1ViolationCode,
} from "@/lib/proctoring/head-gaze-tracker";
import { requestMicrophoneStream } from "@/lib/proctoring/media";
import {
  detectProhibitedObjects,
  loadObjectDetector,
} from "@/lib/proctoring/object-detector";
import type {
  ViolationLogEntry,
  ViolationSeverity,
  ViolationType,
} from "@/types/exam";

export interface FaceViolationOverlayState {
  strikeNumber: number;
  maxStrikes: number;
  type: Step1ViolationCode;
  title: string;
  message: string;
  detail: string;
}

export interface AudioViolationOverlayState {
  strikeNumber: number;
  maxStrikes: number;
  title: string;
  message: string;
  detail: string;
}

export interface BrowserOverlayState {
  type: ViolationType;
  title: string;
  message: string;
  requiresFullscreenRestore?: boolean;
}

export type VisionEngineStatus = "loading" | "active" | "error";

export interface MaxStrikesTerminationPayload {
  reason: string;
  strikes: number;
  faceStrikes: number;
  audioStrikes: number;
  violationLog: ViolationLogEntry[];
}

interface UseProctoringOptions {
  enabled: boolean;
  examId: string;
  attemptId: string;
  studentId: string;
  studentName: string;
  maxStrikes?: number;
  fullscreenSupported: boolean;
  stream: MediaStream | null;
  audioContext?: AudioContext | null;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  initialFaceStrikes?: number;
  initialAudioStrikes?: number;
  onFaceStrikeLogged?: (nextFaceStrikes: number, code: Step1ViolationCode) => void;
  onAudioStrikeLogged?: (nextAudioStrikes: number) => void;
  onMaxStrikesReached?: (payload: MaxStrikesTerminationPayload) => void;
}

const DETECTION_INTERVAL_MS = 100; // ~10 FPS
const VIOLATION_CONTINUOUS_MS = 1000; // 1.0 second sustained violation
const CONSECUTIVE_OK_RESET_FRAMES = 2; // 2 consecutive valid centered frames
const CONTINUE_COOLDOWN_MS = 1500; // 1.5s cooldown after Continue Exam
const FULLSCREEN_STARTUP_GRACE_MS = 2500; // 2.5s startup grace for fullscreen transition

export function useProctoring(options: UseProctoringOptions) {
  const {
    enabled,
    examId,
    attemptId,
    studentId,
    studentName,
    maxStrikes = 3,
    fullscreenSupported,
    stream,
    audioContext = null,
    videoRef,
    initialFaceStrikes = 0,
    initialAudioStrikes = 0,
    onFaceStrikeLogged,
    onAudioStrikeLogged,
    onMaxStrikesReached,
  } = options;

  const effectiveMaxStrikes = maxStrikes > 0 ? maxStrikes : 3;

  const [visionStatus, setVisionStatus] =
    React.useState<VisionEngineStatus>("loading");
  const [visionError, setVisionError] = React.useState<string | null>(null);
  const [modelsLoading, setModelsLoading] = React.useState(true);
  const [modelStatus, setModelStatus] = React.useState(
    "Loading AI FaceLandmarker..."
  );
  const [fallbackNotices, setFallbackNotices] = React.useState<string[]>([]);
  const [gazeTelemetry, setGazeTelemetry] = React.useState<GazeTelemetry>({
    faceCount: 1,
    status: "ok",
    violationCode: null,
    reason: "Centered & attentive",
    noseRatio: 0.5,
    yawOffset: 0,
  });

  // Mic & Audio proctoring state
  const [micLevel, setMicLevel] = React.useState(0);
  const [micStatus, setMicStatus] = React.useState<MicStreamStatus>("active");
  const [micWarning, setMicWarning] = React.useState<string | null>(null);
  const [audioCalibrating, setAudioCalibrating] = React.useState(true);
  const [micEpoch, setMicEpoch] = React.useState(0);

  // Strictly isolated strike counters & overlays
  const [faceStrikes, setFaceStrikes] = React.useState(initialFaceStrikes);
  const [audioStrikes, setAudioStrikes] = React.useState(initialAudioStrikes);
  const [faceOverlay, setFaceOverlay] =
    React.useState<FaceViolationOverlayState | null>(null);
  const [audioOverlay, setAudioOverlay] =
    React.useState<AudioViolationOverlayState | null>(null);
  const [browserOverlay, setBrowserOverlay] =
    React.useState<BrowserOverlayState | null>(null);
  const [violationLog, setViolationLog] = React.useState<ViolationLogEntry[]>(
    []
  );
  const [recentAlert, setRecentAlert] = React.useState<string | null>(null);

  const faceStrikeCountRef = React.useRef(initialFaceStrikes);
  const audioStrikeCountRef = React.useRef(initialAudioStrikes);
  const violationLogRef = React.useRef<ViolationLogEntry[]>([]);
  const cooldownMapRef = React.useRef<Record<string, number>>({});
  const examStartedAtRef = React.useRef<number>(0);
  const lastFocusViolationAtRef = React.useRef<number>(0);

  const violationStartTimeRef = React.useRef<number | null>(null);
  const consecutiveOkFramesRef = React.useRef<number>(0);
  const continueCooldownUntilRef = React.useRef<number>(0);
  const maxStrikeTriggeredRef = React.useRef(false);

  const landmarkerRef = React.useRef<FaceLandmarker | null>(null);
  const objectDetectorRef = React.useRef<ObjectDetection | null>(null);
  const audioControllerRef = React.useRef<AudioMonitorController | null>(null);
  const faceOverlayRef = React.useRef<FaceViolationOverlayState | null>(null);
  const audioOverlayRef = React.useRef<AudioViolationOverlayState | null>(null);
  const browserOverlayRef = React.useRef<BrowserOverlayState | null>(null);

  const onFaceStrikeLoggedRef = React.useRef(onFaceStrikeLogged);
  const onAudioStrikeLoggedRef = React.useRef(onAudioStrikeLogged);
  const onMaxStrikesReachedRef = React.useRef(onMaxStrikesReached);

  React.useEffect(() => {
    onFaceStrikeLoggedRef.current = onFaceStrikeLogged;
  }, [onFaceStrikeLogged]);

  React.useEffect(() => {
    onAudioStrikeLoggedRef.current = onAudioStrikeLogged;
  }, [onAudioStrikeLogged]);

  React.useEffect(() => {
    onMaxStrikesReachedRef.current = onMaxStrikesReached;
  }, [onMaxStrikesReached]);

  React.useEffect(() => {
    faceStrikeCountRef.current = Math.max(
      faceStrikeCountRef.current,
      initialFaceStrikes
    );
  }, [initialFaceStrikes]);

  React.useEffect(() => {
    audioStrikeCountRef.current = Math.max(
      audioStrikeCountRef.current,
      initialAudioStrikes
    );
  }, [initialAudioStrikes]);

  React.useEffect(() => {
    faceOverlayRef.current = faceOverlay;
  }, [faceOverlay]);

  React.useEffect(() => {
    audioOverlayRef.current = audioOverlay;
  }, [audioOverlay]);

  React.useEffect(() => {
    browserOverlayRef.current = browserOverlay;
  }, [browserOverlay]);

  // Pause audio monitoring whenever any violation overlay is open
  React.useEffect(() => {
    audioControllerRef.current?.setPaused(
      Boolean(faceOverlay || audioOverlay || browserOverlay)
    );
  }, [audioOverlay, browserOverlay, faceOverlay]);

  React.useEffect(() => {
    if (enabled) {
      examStartedAtRef.current = Date.now();
    }
  }, [enabled]);

  // Non-face/non-audio browser & device warnings (strictly separate from 3-strike counters)
  const logBrowserEvent = React.useCallback(
    async (params: {
      type: ViolationType;
      severity: ViolationSeverity;
      description: string;
      overlay?: BrowserOverlayState | null;
      cooldownMs?: number;
    }) => {
      if (!enabled || maxStrikeTriggeredRef.current) return;

      const now = Date.now();
      const cooldown = params.cooldownMs ?? 6000;
      const lastAt = cooldownMapRef.current[params.type] ?? 0;
      if (now - lastAt < cooldown) {
        if (params.overlay && !browserOverlayRef.current) {
          setBrowserOverlay(params.overlay);
        }
        return;
      }
      cooldownMapRef.current[params.type] = now;

      if (params.overlay) {
        setBrowserOverlay(params.overlay);
      }
      setRecentAlert(params.description);
      window.setTimeout(() => setRecentAlert(null), 5000);

      let snapshotDataUrl: string | null = null;
      if (
        videoRef.current &&
        videoRef.current.readyState >= 2 &&
        videoRef.current.videoWidth > 0
      ) {
        snapshotDataUrl = captureVideoFrameDataUrl(videoRef.current, 360, 0.68);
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
          incrementStrike: false,
        });
      } catch (err) {
        console.warn("Failed to log browser proctoring event:", err);
      }
    },
    [attemptId, enabled, examId, studentId, studentName, videoRef]
  );

  // Record Step 1 Face violation strike (0..3)
  const recordFaceViolationStrike = React.useCallback(
    async (telemetry: GazeTelemetry) => {
      if (!enabled || maxStrikeTriggeredRef.current) return;

      const code: Step1ViolationCode =
        telemetry.violationCode ??
        (telemetry.status === "head_turn" ? "HEAD_TURNED" : "FACE_MISSING");
      const violationType: ViolationType =
        code === "HEAD_TURNED" ? "head_turn" : "no_face";

      const nextFaceStrikes = faceStrikeCountRef.current + 1;
      faceStrikeCountRef.current = nextFaceStrikes;
      setFaceStrikes(nextFaceStrikes);

      const entry: ViolationLogEntry = {
        type: code,
        reason: telemetry.reason,
        timestamp: Date.now(),
        strikeNumber: nextFaceStrikes,
      };
      violationLogRef.current = [...violationLogRef.current, entry];
      setViolationLog(violationLogRef.current);
      onFaceStrikeLoggedRef.current?.(nextFaceStrikes, code);

      let snapshotDataUrl: string | null = null;
      if (
        videoRef.current &&
        videoRef.current.readyState >= 2 &&
        videoRef.current.videoWidth > 0
      ) {
        snapshotDataUrl = captureVideoFrameDataUrl(videoRef.current, 360, 0.68);
      }

      if (nextFaceStrikes >= effectiveMaxStrikes) {
        maxStrikeTriggeredRef.current = true;
        audioControllerRef.current?.stop();
        setFaceOverlay(null);
        setAudioOverlay(null);
        setBrowserOverlay(null);
        onMaxStrikesReachedRef.current?.({
          reason: `Exceeded ${effectiveMaxStrikes} face proctoring violations (Face out of frame / Head turned)`,
          strikes: nextFaceStrikes,
          faceStrikes: nextFaceStrikes,
          audioStrikes: audioStrikeCountRef.current,
          violationLog: [...violationLogRef.current],
        });
      } else {
        setFaceOverlay({
          strikeNumber: nextFaceStrikes,
          maxStrikes: effectiveMaxStrikes,
          type: code,
          title: "Face Proctoring Violation",
          message:
            "Your face moved out of frame or turned sideways. Please center your face and look straight at the camera.",
          detail: telemetry.reason,
        });
      }

      try {
        await recordViolation({
          attemptId,
          examId,
          studentId,
          studentName,
          type: violationType,
          severity: "high",
          description: telemetry.reason,
          snapshotDataUrl,
          incrementStrike: true,
        });
      } catch (err) {
        console.warn("Failed to persist face violation to Firestore:", err);
      }
    },
    [attemptId, effectiveMaxStrikes, enabled, examId, studentId, studentName, videoRef]
  );

  // Record Step 2 Audio/Voice violation strike (0..3, completely isolated from faceStrikes)
  const recordAudioViolationStrike = React.useCallback(
    async (details: { peakPercent: number; durationMs: number }) => {
      if (
        !enabled ||
        maxStrikeTriggeredRef.current ||
        audioOverlayRef.current ||
        faceOverlayRef.current ||
        browserOverlayRef.current
      ) {
        return;
      }

      const nextAudioStrikes = audioStrikeCountRef.current + 1;
      audioStrikeCountRef.current = nextAudioStrikes;
      setAudioStrikes(nextAudioStrikes);

      const description = `Sustained speech / voice detected (${details.peakPercent}% speech level for ${(details.durationMs / 1000).toFixed(1)}s)`;

      const entry: ViolationLogEntry = {
        type: "AUDIO_SPEECH_DETECTED",
        reason: description,
        timestamp: Date.now(),
        strikeNumber: nextAudioStrikes,
      };
      violationLogRef.current = [...violationLogRef.current, entry];
      setViolationLog(violationLogRef.current);
      onAudioStrikeLoggedRef.current?.(nextAudioStrikes);

      let snapshotDataUrl: string | null = null;
      if (
        videoRef.current &&
        videoRef.current.readyState >= 2 &&
        videoRef.current.videoWidth > 0
      ) {
        snapshotDataUrl = captureVideoFrameDataUrl(videoRef.current, 360, 0.68);
      }

      if (nextAudioStrikes >= effectiveMaxStrikes) {
        maxStrikeTriggeredRef.current = true;
        audioControllerRef.current?.stop();
        setFaceOverlay(null);
        setAudioOverlay(null);
        setBrowserOverlay(null);
        onMaxStrikesReachedRef.current?.({
          reason: "Exceeded 3 audio/microphone proctoring violations",
          strikes: Math.max(nextAudioStrikes, faceStrikeCountRef.current),
          faceStrikes: faceStrikeCountRef.current,
          audioStrikes: nextAudioStrikes,
          violationLog: [...violationLogRef.current],
        });
      } else {
        setAudioOverlay({
          strikeNumber: nextAudioStrikes,
          maxStrikes: effectiveMaxStrikes,
          title: "Audio Proctoring Violation",
          message:
            "Talking or sustained background voice was detected. Please remain silent during the exam.",
          detail: description,
        });
      }

      try {
        await recordViolation({
          attemptId,
          examId,
          studentId,
          studentName,
          type: "voice_detected",
          severity: "high",
          description,
          snapshotDataUrl,
          incrementStrike: true,
        });
      } catch (err) {
        console.warn("Failed to persist audio violation to Firestore:", err);
      }
    },
    [attemptId, effectiveMaxStrikes, enabled, examId, studentId, studentName, videoRef]
  );

  // 1. Load FaceLandmarker immediately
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

  // 2. Step 2 Web Audio API Continuous Mic Monitor (2s calibration, 100ms sampling, 1s continuous voice trigger)
  React.useEffect(() => {
    if (!enabled || !stream) return;
    const controller = startVoiceActivityMonitor({
      stream,
      existingAudioContext: audioContext,
      onVolumeChange: (level) => setMicLevel(level),
      onCalibrationChange: (cal) => setAudioCalibrating(cal),
      onMicStatusChange: (status, reason) => {
        setMicStatus(status);
        setMicWarning(status === "active" ? null : (reason ?? "Microphone unavailable."));
      },
      onSustainedSpeech: (details) => {
        void recordAudioViolationStrike(details);
      },
    });
    audioControllerRef.current = controller;
    controller.setPaused(
      Boolean(faceOverlayRef.current || audioOverlayRef.current || browserOverlayRef.current)
    );

    return () => {
      audioControllerRef.current = null;
      controller.stop();
    };
  }, [audioContext, enabled, micEpoch, recordAudioViolationStrike, stream]);

  // 3. Step 1 Continuous ~10 FPS (100ms) Face & Cheek-Turn Detection Loop
  React.useEffect(() => {
    if (!enabled || visionStatus !== "active") return;

    let cancelled = false;
    let rafId = 0;
    let lastFramePerf = 0;
    let lastMonotonicTimestamp = 0;

    const step = (nowPerf: number) => {
      if (cancelled || maxStrikeTriggeredRef.current) return;

      if (nowPerf - lastFramePerf >= DETECTION_INTERVAL_MS) {
        lastFramePerf = nowPerf;

        // Pause detection while Face or Audio overlay is open
        if (faceOverlayRef.current !== null || audioOverlayRef.current !== null) {
          violationStartTimeRef.current = null;
          consecutiveOkFramesRef.current = 0;
          rafId = window.requestAnimationFrame(step);
          return;
        }

        const nowMs = Date.now();
        if (nowMs < continueCooldownUntilRef.current) {
          violationStartTimeRef.current = null;
          consecutiveOkFramesRef.current = 0;
          rafId = window.requestAnimationFrame(step);
          return;
        }

        const landmarker = landmarkerRef.current;
        const video = videoRef.current;

        if (
          landmarker &&
          video &&
          video.readyState >= 2 &&
          video.videoWidth > 0 &&
          video.videoHeight > 0
        ) {
          const monotonicMs = Math.max(
            lastMonotonicTimestamp + 1,
            Math.round(nowPerf)
          );
          lastMonotonicTimestamp = monotonicMs;

          try {
            const telemetry = analyzeHeadAndGaze(landmarker, video, monotonicMs);
            setGazeTelemetry(telemetry);

            if (
              telemetry.status === "no_face" ||
              telemetry.status === "head_turn"
            ) {
              consecutiveOkFramesRef.current = 0;
              if (violationStartTimeRef.current === null) {
                violationStartTimeRef.current = nowMs;
              }
              const elapsedMs = nowMs - violationStartTimeRef.current;
              if (elapsedMs >= VIOLATION_CONTINUOUS_MS) {
                violationStartTimeRef.current = null;
                void recordFaceViolationStrike(telemetry);
              }
            } else {
              consecutiveOkFramesRef.current += 1;
              if (
                consecutiveOkFramesRef.current >= CONSECUTIVE_OK_RESET_FRAMES
              ) {
                violationStartTimeRef.current = null;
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
  }, [enabled, recordFaceViolationStrike, videoRef, visionStatus]);

  // 4. Secondary COCO-SSD Prohibited Object Scan Loop
  React.useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let timerId: number | null = null;

    const scan = async () => {
      if (cancelled || maxStrikeTriggeredRef.current) return;
      const detector = objectDetectorRef.current;
      const video = videoRef.current;

      if (
        detector &&
        video &&
        video.readyState >= 2 &&
        video.videoWidth > 0 &&
        video.videoHeight > 0
      ) {
        try {
          const result = await detectProhibitedObjects(detector, video);
          if (result.phoneDetected) {
            await logBrowserEvent({
              type: "phone_detected",
              severity: "critical",
              description: "Mobile phone detected in camera frame",
              cooldownMs: 8000,
              overlay: {
                type: "phone_detected",
                title: "Prohibited Device Detected",
                message: "Remove the mobile phone from view to continue.",
              },
            });
          } else if (result.bookDetected) {
            await logBrowserEvent({
              type: "book_detected",
              severity: "high",
              description: "Book or written reference material detected",
              cooldownMs: 9000,
              overlay: {
                type: "book_detected",
                title: "Unauthorized Material Detected",
                message: "Clear books or notes from your desk to continue.",
              },
            });
          } else if (result.personCount > 1) {
            await logBrowserEvent({
              type: "multiple_faces",
              severity: "critical",
              description: `${result.personCount} people detected in exam area`,
              cooldownMs: 8000,
              overlay: {
                type: "multiple_faces",
                title: "Multiple People Detected",
                message:
                  "Only the registered candidate may be visible during the exam.",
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
  }, [enabled, logBrowserEvent, videoRef]);

  // 5. Fullscreen & Browser Lockdown with 2.5s Startup Grace Period
  React.useEffect(() => {
    if (!enabled) return;

    const isWithinStartupGrace = () =>
      Date.now() - examStartedAtRef.current < FULLSCREEN_STARTUP_GRACE_MS;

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
        void logBrowserEvent({
          type: "shortcut_blocked",
          severity: "low",
          description: `Restricted key combination blocked (${e.key})`,
          cooldownMs: 7000,
        });
      }
    };

    const handleVisibilityChange = () => {
      if (isWithinStartupGrace()) return;
      if (document.hidden) {
        lastFocusViolationAtRef.current = Date.now();
        void logBrowserEvent({
          type: "tab_switch",
          severity: "high",
          description: "Switched browser tab or minimized application",
          cooldownMs: 4000,
          overlay: {
            type: "tab_switch",
            title: "Tab Switch Detected",
            message:
              "Leaving the exam tab is prohibited and has been logged for your proctor.",
            requiresFullscreenRestore: fullscreenSupported,
          },
        });
      }
    };

    const handleWindowBlur = () => {
      if (isWithinStartupGrace()) return;
      const now = Date.now();
      if (now - lastFocusViolationAtRef.current < 1500 || document.hidden) {
        return;
      }
      lastFocusViolationAtRef.current = now;
      void logBrowserEvent({
        type: "window_blur",
        severity: "high",
        description: "Exam window lost focus",
        cooldownMs: 4000,
        overlay: {
          type: "window_blur",
          title: "Window Focus Lost",
          message: "Keep the examination window active and focused.",
          requiresFullscreenRestore: fullscreenSupported,
        },
      });
    };

    const handleFullscreenChange = () => {
      if (isWithinStartupGrace()) return;
      if (fullscreenSupported && !document.fullscreenElement) {
        lastFocusViolationAtRef.current = Date.now();
        void logBrowserEvent({
          type: "fullscreen_exit",
          severity: "high",
          description: "Exited fullscreen mode during exam",
          cooldownMs: 3500,
          overlay: {
            type: "fullscreen_exit",
            title: "Fullscreen Mode Required",
            message:
              "You exited fullscreen mode. Re-enter fullscreen to resume your exam.",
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
  }, [enabled, fullscreenSupported, logBrowserEvent]);

  // Continue Exam from Face Violation with 1.5s cooldown
  const continueFromFaceViolation = React.useCallback(() => {
    violationStartTimeRef.current = null;
    consecutiveOkFramesRef.current = 0;
    continueCooldownUntilRef.current = Date.now() + CONTINUE_COOLDOWN_MS;
    audioControllerRef.current?.applyCooldown(CONTINUE_COOLDOWN_MS);
    setFaceOverlay(null);
  }, []);

  // Continue Exam from Audio Violation with 1.5s cooldown
  const continueFromAudioViolation = React.useCallback(() => {
    violationStartTimeRef.current = null;
    consecutiveOkFramesRef.current = 0;
    continueCooldownUntilRef.current = Date.now() + CONTINUE_COOLDOWN_MS;
    audioControllerRef.current?.applyCooldown(CONTINUE_COOLDOWN_MS);
    setAudioOverlay(null);
  }, []);

  const dismissBrowserOverlay = React.useCallback(async () => {
    if (fullscreenSupported && !document.fullscreenElement) {
      try {
        await document.documentElement.requestFullscreen();
      } catch {
        return;
      }
    }
    setBrowserOverlay(null);
  }, [fullscreenSupported]);

  // Allow student to re-enable microphone if muted or unplugged mid-exam
  const reEnableMicrophone = React.useCallback(async () => {
    if (!stream) return;
    try {
      const existingTracks = stream.getAudioTracks();
      for (const t of existingTracks) {
        if (t.readyState === "live") {
          t.enabled = true;
        }
      }
      const hasLiveUnmuted = stream
        .getAudioTracks()
        .some((t) => t.readyState === "live" && t.enabled && !t.muted);

      if (!hasLiveUnmuted) {
        const freshAudio = await requestMicrophoneStream();
        for (const oldTrack of existingTracks) {
          oldTrack.stop();
          stream.removeTrack(oldTrack);
        }
        for (const newTrack of freshAudio.getAudioTracks()) {
          stream.addTrack(newTrack);
        }
      }
      setMicStatus("active");
      setMicWarning(null);
      setMicEpoch((e) => e + 1);
    } catch (err) {
      setMicWarning(
        err instanceof Error
          ? err.message
          : "Unable to re-enable microphone. Check browser mic permissions."
      );
    }
  }, [stream]);

  return {
    visionStatus,
    visionError,
    modelsLoading,
    modelStatus,
    fallbackNotices,
    gazeTelemetry,
    micLevel,
    micStatus,
    micWarning,
    audioCalibrating,
    faceStrikes: Math.max(initialFaceStrikes, faceStrikes),
    audioStrikes: Math.max(initialAudioStrikes, audioStrikes),
    faceOverlay,
    audioOverlay,
    browserOverlay,
    isBlurred: Boolean(faceOverlay || audioOverlay || browserOverlay),
    violationLog,
    recentAlert,
    continueFromFaceViolation,
    continueFromAudioViolation,
    dismissBrowserOverlay,
    reEnableMicrophone,
  };
}
