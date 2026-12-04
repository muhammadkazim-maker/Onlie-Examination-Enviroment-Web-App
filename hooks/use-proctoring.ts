"use client";

import * as React from "react";
import type { FaceLandmarker, ObjectDetector } from "@mediapipe/tasks-vision";
import {
  recordViolation,
  saveAttemptBaselineLocation,
} from "@/lib/firebase-db";
import {
  AUDIO_SAMPLE_INTERVAL_MS,
  startVoiceActivityMonitor,
  type AudioMonitorController,
  type MicStreamStatus,
} from "@/lib/proctoring/audio-monitor";
import {
  captureVideoFrameDataUrl,
  compareDualAnchorFaceDescriptors,
  extractFastFaceDescriptor,
  loadFaceApiModels,
} from "@/lib/proctoring/face-recognition";
import {
  analyzeHeadAndGaze,
  averageNumericVectors,
  closeHeadGazeTracker,
  compareAppearanceSignatures,
  compareGeometryDescriptors,
  computeFaceAppearanceSignature,
  computeMediaPipeGeometryDescriptor,
  loadHeadGazeTracker,
  type GazeTelemetry,
  type Step1ViolationCode,
} from "@/lib/proctoring/head-gaze-tracker";
import {
  captureGrayscaleSceneFrame,
  createGpsTrackerState,
  createSceneLockState,
  evaluateSceneSample,
  GPS_POLL_INTERVAL_MS,
  requestCurrentBaselineLocation,
  resetSceneMismatchWindow,
  SCENE_POLL_INTERVAL_MS,
  stepGpsConsecutiveCheck,
  type GeoCoordsReading,
} from "@/lib/proctoring/location-monitor";
import { requestMicrophoneStream } from "@/lib/proctoring/media";
import {
  isSpeechRecognitionSupported,
  startQuestionAwareSpeechMonitor,
  type SpeechMonitorController,
} from "@/lib/proctoring/speech-monitor";
import {
  closeObjectDetector,
  createDeviceConsecutiveTracker,
  detectProhibitedObjects,
  loadObjectDetector,
  stepDeviceConsecutiveTracker,
  type DetectedProhibitedDevice,
} from "@/lib/proctoring/object-detector";
import type {
  BaselineLocation,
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

export interface DeviceViolationOverlayState {
  strikeNumber: number;
  maxStrikes: number;
  deviceLabel: string;
  title: string;
  message: string;
  detail: string;
}

export interface LocationViolationOverlayState {
  strikeNumber: number;
  maxStrikes: number;
  source: "gps" | "scene";
  title: string;
  message: string;
  detail: string;
}

export interface IdentityViolationOverlayState {
  strikeNumber: number;
  maxStrikes: number;
  reason: "multiple_people" | "identity_mismatch";
  title: string;
  message: string;
  detail: string;
}

export type IdentityGuardStatus =
  | "verified"
  | "multiple_people"
  | "mismatch"
  | "unverified";

export interface BrowserOverlayState {
  type: ViolationType;
  title: string;
  message: string;
  requiresFullscreenRestore?: boolean;
}

export type VisionEngineStatus = "loading" | "active" | "error";
export type LocationLockStatus =
  | "calibrating"
  | "locked"
  | "gps_unavailable"
  | "denied";

export interface MaxStrikesTerminationPayload {
  reason: string;
  strikes: number;
  faceStrikes: number;
  audioStrikes: number;
  deviceStrikes: number;
  locationStrikes: number;
  identityStrikes?: number;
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
  initialBaselineLocation?: BaselineLocation | null;
  initialLocationDenied?: boolean;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  initialFaceStrikes?: number;
  initialAudioStrikes?: number;
  initialDeviceStrikes?: number;
  initialLocationStrikes?: number;
  initialIdentityStrikes?: number;
  enrolledDescriptor?: number[] | null;
  activeQuestion?: { text: string; options: string[] } | null;
  onFaceStrikeLogged?: (nextFaceStrikes: number, code: Step1ViolationCode) => void;
  onAudioStrikeLogged?: (nextAudioStrikes: number) => void;
  onDeviceStrikeLogged?: (nextDeviceStrikes: number) => void;
  onLocationStrikeLogged?: (nextLocationStrikes: number) => void;
  onMaxStrikesReached?: (payload: MaxStrikesTerminationPayload) => void;
}

const FACE_DETECTION_INTERVAL_MS = 120; // ~8 FPS
const OBJECT_DETECTION_INTERVAL_MS = 600; // ~1.6 FPS
const VIOLATION_CONTINUOUS_MS = 1000; // 1.0s sustained face violation
const MULTI_PERSON_CONTINUOUS_MS = 900; // 900ms sustained 2+ faces violation
const MULTI_PERSON_RESET_FRAMES = 3; // 3 consecutive frames <= 1 face required to reset timer
const IDENTITY_CHECK_INTERVAL_MS = 800; // 800ms continuous identity verification interval
const CONSECUTIVE_OK_RESET_FRAMES = 2; // 2 consecutive centered frames reset violation timer
const CONTINUE_COOLDOWN_MS = 2000; // 2.0s cooldown after clicking Continue Exam
const STARTUP_GRACE_MS = 4000; // 4.0s startup calibration & grace period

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
    activeQuestion = null,
    initialBaselineLocation = null,
    initialLocationDenied = false,
    videoRef,
    initialFaceStrikes = 0,
    initialAudioStrikes = 0,
    initialDeviceStrikes = 0,
    initialLocationStrikes = 0,
    initialIdentityStrikes = 0,
    enrolledDescriptor = null,
    onFaceStrikeLogged,
    onAudioStrikeLogged,
    onDeviceStrikeLogged,
    onLocationStrikeLogged,
    onMaxStrikesReached,
  } = options;

  const effectiveMaxStrikes = maxStrikes > 0 ? maxStrikes : 3;

  // Coarse UI status states (never updated on every video/audio frame)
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

  // Mic status (high-frequency level goes through ref + pub-sub listeners -> zero React re-renders)
  const [micStatus, setMicStatus] = React.useState<MicStreamStatus>("active");
  const [micWarning, setMicWarning] = React.useState<string | null>(null);
  const [audioCalibrating, setAudioCalibrating] = React.useState(true);
  const [micEpoch, setMicEpoch] = React.useState(0);
  const micLevelRef = React.useRef(0);
  const micLevelListenersRef = React.useRef<Set<(level: number) => void>>(
    new Set()
  );

  // Step 3 Feature A: Device Detector status
  const [deviceDetectorStatus, setDeviceDetectorStatus] =
    React.useState<VisionEngineStatus>("loading");
  const [deviceDetectorError, setDeviceDetectorError] = React.useState<
    string | null
  >(null);

  // Step 3 Feature B: Dual Location Lock status
  const [locationStatus, setLocationStatus] =
    React.useState<LocationLockStatus>(
      initialLocationDenied ? "denied" : "calibrating"
    );
  const [locationWarning, setLocationWarning] = React.useState<string | null>(
    initialLocationDenied
      ? "Location permission was denied. Please enable Location access in browser settings (Room visual lock remains active)."
      : null
  );
  const [locationEpoch, setLocationEpoch] = React.useState(0);

  // Strictly isolated strike counters & overlays
  const [faceStrikes, setFaceStrikes] = React.useState(initialFaceStrikes);
  const [audioStrikes, setAudioStrikes] = React.useState(initialAudioStrikes);
  const [deviceStrikes, setDeviceStrikes] =
    React.useState(initialDeviceStrikes);
  const [locationStrikes, setLocationStrikes] = React.useState(
    initialLocationStrikes
  );
  const [identityStrikes, setIdentityStrikes] = React.useState(
    initialIdentityStrikes
  );
  const [liveFaceCount, setLiveFaceCount] = React.useState(1);
  const [liveIdentityMatchPercent, setLiveIdentityMatchPercent] =
    React.useState<number>(100);
  const [identityGuardStatus, setIdentityGuardStatus] =
    React.useState<IdentityGuardStatus>("verified");

  const [faceOverlay, setFaceOverlay] =
    React.useState<FaceViolationOverlayState | null>(null);
  const [audioOverlay, setAudioOverlay] =
    React.useState<AudioViolationOverlayState | null>(null);
  const [deviceOverlay, setDeviceOverlay] =
    React.useState<DeviceViolationOverlayState | null>(null);
  const [locationOverlay, setLocationOverlay] =
    React.useState<LocationViolationOverlayState | null>(null);
  const [identityOverlay, setIdentityOverlay] =
    React.useState<IdentityViolationOverlayState | null>(null);
  const [browserOverlay, setBrowserOverlay] =
    React.useState<BrowserOverlayState | null>(null);

  const [violationLog, setViolationLog] = React.useState<ViolationLogEntry[]>(
    []
  );
  const [recentAlert, setRecentAlert] = React.useState<string | null>(null);

  // Synchronous strike, timer & high-frequency telemetry refs
  const faceStrikeCountRef = React.useRef(initialFaceStrikes);
  const audioStrikeCountRef = React.useRef(initialAudioStrikes);
  const deviceStrikeCountRef = React.useRef(initialDeviceStrikes);
  const locationStrikeCountRef = React.useRef(initialLocationStrikes);
  const identityStrikeCountRef = React.useRef(initialIdentityStrikes);
  const multiPersonStartTimeRef = React.useRef<number | null>(null);
  const multiPersonSingleFrameStreakRef = React.useRef<number>(0);
  const geometrySamplesRef = React.useRef<number[][]>([]);
  const baselineGeometryRef = React.useRef<number[] | null>(null);
  const baselineGeometryLockedRef = React.useRef(false);
  const appearanceSamplesRef = React.useRef<number[][]>([]);
  const baselineAppearanceRef = React.useRef<number[] | null>(null);
  const baselineAppearanceLockedRef = React.useRef(false);
  const enrolledFaceDescriptorRef = React.useRef<number[] | null>(
    enrolledDescriptor && enrolledDescriptor.length === 128
      ? enrolledDescriptor
      : null
  );
  const sessionFaceApiSamplesRef = React.useRef<number[][]>([]);
  const sessionFaceApiDescriptorRef = React.useRef<number[] | null>(null);
  const sessionFaceApiLockedRef = React.useRef(false);
  const faceApiCheckInFlightRef = React.useRef(false);
  const latestFaceApiMatchRef = React.useRef<{
    matched: boolean;
    distance: number;
    cosineSimilarity: number;
    similarityPercent: number;
    anchorUsed: "enrolled" | "session" | "none";
    updatedAt: number;
  } | null>(null);
  const identityRollingWindowRef = React.useRef<number[]>([]);
  const identityMismatchCountRef = React.useRef(0);
  const identityVerifiedStreakRef = React.useRef(0);
  const lastIdentityCheckAtRef = React.useRef(0);
  const forceImmediateIdentityCheckRef = React.useRef(false);
  const postContinueFastVerifyUntilRef = React.useRef(0);
  const violationLogRef = React.useRef<ViolationLogEntry[]>([]);
  const cooldownMapRef = React.useRef<Record<string, number>>({});
  const examStartedAtRef = React.useRef<number>(0);
  const lastFocusViolationAtRef = React.useRef<number>(0);
  const recentAlertTimerRef = React.useRef<number | null>(null);

  // High-frequency video/audio telemetry refs
  const gazeTelemetryRef = React.useRef<GazeTelemetry>({
    faceCount: 1,
    status: "ok",
    violationCode: null,
    reason: "Centered & attentive",
    noseRatio: 0.5,
    yawOffset: 0,
  });
  const violationStartTimeRef = React.useRef<number | null>(null);
  const consecutiveOkFramesRef = React.useRef<number>(0);
  const continueCooldownUntilRef = React.useRef<number>(0);
  const maxStrikeTriggeredRef = React.useRef(false);

  // Reusable offscreen canvases (allocated once, never inside loops)
  const sceneCanvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const snapshotCanvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const appearanceCanvasRef = React.useRef<HTMLCanvasElement | null>(null);

  // Step 3 refs
  const deviceTrackerRef = React.useRef(createDeviceConsecutiveTracker());
  const baselineLocationRef = React.useRef<BaselineLocation | null>(
    initialBaselineLocation
  );
  const gpsTrackerRef = React.useRef(createGpsTrackerState());
  const sceneLockRef = React.useRef(createSceneLockState(0));
  const sceneStartedWithValidVideoRef = React.useRef(false);

  // Hardware / model refs
  const visionStatusRef = React.useRef<VisionEngineStatus>("loading");
  const deviceDetectorStatusRef = React.useRef<VisionEngineStatus>("loading");
  const landmarkerRef = React.useRef<FaceLandmarker | null>(null);
  const objectDetectorRef = React.useRef<ObjectDetector | null>(null);
  const audioControllerRef = React.useRef<AudioMonitorController | null>(null);
  const speechControllerRef = React.useRef<SpeechMonitorController | null>(null);
  const stopLocationWatchersRef = React.useRef<(() => void) | null>(null);
  const unifiedRafIdRef = React.useRef<number>(0);

  // Overlay refs (synchronous checks prevent race double-fires)
  const faceOverlayRef = React.useRef<FaceViolationOverlayState | null>(null);
  const audioOverlayRef = React.useRef<AudioViolationOverlayState | null>(null);
  const deviceOverlayRef = React.useRef<DeviceViolationOverlayState | null>(null);
  const locationOverlayRef =
    React.useRef<LocationViolationOverlayState | null>(null);
  const identityOverlayRef =
    React.useRef<IdentityViolationOverlayState | null>(null);
  const browserOverlayRef = React.useRef<BrowserOverlayState | null>(null);

  const onFaceStrikeLoggedRef = React.useRef(onFaceStrikeLogged);
  const onAudioStrikeLoggedRef = React.useRef(onAudioStrikeLogged);
  const onDeviceStrikeLoggedRef = React.useRef(onDeviceStrikeLogged);
  const onLocationStrikeLoggedRef = React.useRef(onLocationStrikeLogged);
  const onMaxStrikesReachedRef = React.useRef(onMaxStrikesReached);

  React.useEffect(() => {
    onFaceStrikeLoggedRef.current = onFaceStrikeLogged;
  }, [onFaceStrikeLogged]);
  React.useEffect(() => {
    onAudioStrikeLoggedRef.current = onAudioStrikeLogged;
  }, [onAudioStrikeLogged]);
  React.useEffect(() => {
    onDeviceStrikeLoggedRef.current = onDeviceStrikeLogged;
  }, [onDeviceStrikeLogged]);
  React.useEffect(() => {
    onLocationStrikeLoggedRef.current = onLocationStrikeLogged;
  }, [onLocationStrikeLogged]);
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
    deviceStrikeCountRef.current = Math.max(
      deviceStrikeCountRef.current,
      initialDeviceStrikes
    );
  }, [initialDeviceStrikes]);
  React.useEffect(() => {
    locationStrikeCountRef.current = Math.max(
      locationStrikeCountRef.current,
      initialLocationStrikes
    );
  }, [initialLocationStrikes]);
  React.useEffect(() => {
    identityStrikeCountRef.current = Math.max(
      identityStrikeCountRef.current,
      initialIdentityStrikes
    );
  }, [initialIdentityStrikes]);
  React.useEffect(() => {
    // Lock enrolled descriptor from Firestore once loaded; never overwrite with null
    if (
      enrolledDescriptor &&
      enrolledDescriptor.length === 128 &&
      !enrolledFaceDescriptorRef.current
    ) {
      enrolledFaceDescriptorRef.current = enrolledDescriptor;
    }
  }, [enrolledDescriptor]);

  React.useEffect(() => {
    if (initialBaselineLocation && !baselineLocationRef.current) {
      baselineLocationRef.current = initialBaselineLocation;
    }
  }, [initialBaselineLocation]);

  React.useEffect(() => {
    visionStatusRef.current = visionStatus;
  }, [visionStatus]);

  React.useEffect(() => {
    deviceDetectorStatusRef.current = deviceDetectorStatus;
  }, [deviceDetectorStatus]);

  React.useEffect(() => {
    if (enabled) {
      examStartedAtRef.current = Date.now();
    }
  }, [enabled]);

  const subscribeMicLevel = React.useCallback(
    (listener: (level: number) => void) => {
      micLevelListenersRef.current.add(listener);
      listener(micLevelRef.current);
      return () => {
        micLevelListenersRef.current.delete(listener);
      };
    },
    []
  );

  const hasAnyOverlayOpen = React.useCallback(() => {
    return Boolean(
      faceOverlayRef.current ||
        audioOverlayRef.current ||
        deviceOverlayRef.current ||
        locationOverlayRef.current ||
        identityOverlayRef.current ||
        browserOverlayRef.current
    );
  }, []);

  // Sync audio pause state whenever any overlay opens/closes
  React.useEffect(() => {
    audioControllerRef.current?.setPaused(
      Boolean(
        faceOverlay ||
          audioOverlay ||
          deviceOverlay ||
          locationOverlay ||
          identityOverlay ||
          browserOverlay
      )
    );
  }, [
    audioOverlay,
    browserOverlay,
    deviceOverlay,
    faceOverlay,
    identityOverlay,
    locationOverlay,
  ]);

  // Complete teardown of rAF, timers, watchers, MediaPipe models, AudioContext & tracks
  const shutdownAllResources = React.useCallback(() => {
    maxStrikeTriggeredRef.current = true;
    if (unifiedRafIdRef.current) {
      window.cancelAnimationFrame(unifiedRafIdRef.current);
      unifiedRafIdRef.current = 0;
    }
    if (recentAlertTimerRef.current !== null) {
      window.clearTimeout(recentAlertTimerRef.current);
      recentAlertTimerRef.current = null;
    }

    audioControllerRef.current?.stop(true);
    audioControllerRef.current = null;

    speechControllerRef.current?.stop();
    speechControllerRef.current = null;

    stopLocationWatchersRef.current?.();
    stopLocationWatchersRef.current = null;

    landmarkerRef.current = null;
    objectDetectorRef.current = null;
    closeHeadGazeTracker();
    closeObjectDetector();

    if (stream) {
      stream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // Ignore track stop errors
        }
      });
    }
    if (audioContext && audioContext.state !== "closed") {
      void audioContext.close().catch(() => {});
    }

    faceOverlayRef.current = null;
    audioOverlayRef.current = null;
    deviceOverlayRef.current = null;
    locationOverlayRef.current = null;
    identityOverlayRef.current = null;
    browserOverlayRef.current = null;
    setFaceOverlay(null);
    setAudioOverlay(null);
    setDeviceOverlay(null);
    setLocationOverlay(null);
    setIdentityOverlay(null);
    setBrowserOverlay(null);
  }, [audioContext, stream]);

  // Deferred unmount cleanup (safe against React 19 StrictMode simulated unmount in dev,
  // guaranteed cleanup on actual navigation/unmount)
  const unmountCleanupTimerRef = React.useRef<number | null>(null);
  React.useEffect(() => {
    if (unmountCleanupTimerRef.current !== null) {
      window.clearTimeout(unmountCleanupTimerRef.current);
      unmountCleanupTimerRef.current = null;
    }
    return () => {
      unmountCleanupTimerRef.current = window.setTimeout(() => {
        unmountCleanupTimerRef.current = null;
        shutdownAllResources();
      }, 80);
    };
  }, [shutdownAllResources]);

  const captureSnapshot = React.useCallback(() => {
    if (
      videoRef.current &&
      videoRef.current.readyState >= 2 &&
      videoRef.current.videoWidth > 0 &&
      typeof document !== "undefined"
    ) {
      if (!snapshotCanvasRef.current) {
        snapshotCanvasRef.current = document.createElement("canvas");
      }
      return captureVideoFrameDataUrl(
        videoRef.current,
        320,
        0.6,
        snapshotCanvasRef.current
      );
    }
    return null;
  }, [videoRef]);

  const computeMaxStrikesUsed = React.useCallback(() => {
    return Math.max(
      faceStrikeCountRef.current,
      audioStrikeCountRef.current,
      deviceStrikeCountRef.current,
      locationStrikeCountRef.current,
      identityStrikeCountRef.current
    );
  }, []);

  // Non-strike browser warnings (tab switch, window blur, fullscreen exit, blocked keys)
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
          browserOverlayRef.current = params.overlay;
          setBrowserOverlay(params.overlay);
        }
        return;
      }
      cooldownMapRef.current[params.type] = now;

      if (params.overlay) {
        browserOverlayRef.current = params.overlay;
        setBrowserOverlay(params.overlay);
      }
      setRecentAlert(params.description);
      if (recentAlertTimerRef.current !== null) {
        window.clearTimeout(recentAlertTimerRef.current);
      }
      recentAlertTimerRef.current = window.setTimeout(() => {
        recentAlertTimerRef.current = null;
        setRecentAlert(null);
      }, 5000);

      try {
        await recordViolation({
          attemptId,
          examId,
          studentId,
          studentName,
          type: params.type,
          severity: params.severity,
          description: params.description,
          snapshotDataUrl: captureSnapshot(),
          incrementStrike: false,
        });
      } catch (err) {
        console.warn("Failed to log browser proctoring event:", err);
      }
    },
    [attemptId, captureSnapshot, enabled, examId, studentId, studentName]
  );

  // Step 1: Record Face violation strike (0..3)
  const recordFaceViolationStrike = React.useCallback(
    async (telemetry: GazeTelemetry) => {
      if (!enabled || maxStrikeTriggeredRef.current || hasAnyOverlayOpen()) {
        return;
      }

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

      const snapshotDataUrl = captureSnapshot();

      if (nextFaceStrikes >= effectiveMaxStrikes) {
        const finalLog = [...violationLogRef.current];
        const total = computeMaxStrikesUsed();
        shutdownAllResources();
        onMaxStrikesReachedRef.current?.({
          reason: `Exceeded ${effectiveMaxStrikes} face proctoring violations (Face out of frame / Head turned)`,
          strikes: total,
          faceStrikes: faceStrikeCountRef.current,
          audioStrikes: audioStrikeCountRef.current,
          deviceStrikes: deviceStrikeCountRef.current,
          locationStrikes: locationStrikeCountRef.current,
          identityStrikes: identityStrikeCountRef.current,
          violationLog: finalLog,
        });
      } else {
        const nextOverlay: FaceViolationOverlayState = {
          strikeNumber: nextFaceStrikes,
          maxStrikes: effectiveMaxStrikes,
          type: code,
          title: "Face Proctoring Violation",
          message:
            "Your face moved out of frame or turned sideways. Please center your face and look straight at the camera.",
          detail: telemetry.reason,
        };
        faceOverlayRef.current = nextOverlay;
        setFaceOverlay(nextOverlay);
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
          extraAttemptFields: { faceStrikes: nextFaceStrikes },
        });
      } catch (err) {
        console.warn("Failed to persist face violation to Firestore:", err);
      }
    },
    [
      attemptId,
      captureSnapshot,
      computeMaxStrikesUsed,
      effectiveMaxStrikes,
      enabled,
      examId,
      hasAnyOverlayOpen,
      shutdownAllResources,
      studentId,
      studentName,
    ]
  );

  // Step 2: Record Audio/Voice violation strike (0..3)
  const recordAudioViolationStrike = React.useCallback(
    async (details: { peakPercent: number; durationMs: number }) => {
      if (!enabled || maxStrikeTriggeredRef.current || hasAnyOverlayOpen()) {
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

      const snapshotDataUrl = captureSnapshot();

      if (nextAudioStrikes >= effectiveMaxStrikes) {
        const finalLog = [...violationLogRef.current];
        const total = computeMaxStrikesUsed();
        shutdownAllResources();
        onMaxStrikesReachedRef.current?.({
          reason: `Exceeded ${effectiveMaxStrikes} audio violations (reading questions/answers aloud)`,
          strikes: total,
          faceStrikes: faceStrikeCountRef.current,
          audioStrikes: audioStrikeCountRef.current,
          deviceStrikes: deviceStrikeCountRef.current,
          locationStrikes: locationStrikeCountRef.current,
          identityStrikes: identityStrikeCountRef.current,
          violationLog: finalLog,
        });
      } else {
        const nextOverlay: AudioViolationOverlayState = {
          strikeNumber: nextAudioStrikes,
          maxStrikes: effectiveMaxStrikes,
          title: "Audio Proctoring Violation",
          message:
            "Reading Exam Aloud Detected — Reading questions or answer options aloud is prohibited.",
          detail: description,
        };
        audioOverlayRef.current = nextOverlay;
        setAudioOverlay(nextOverlay);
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
          extraAttemptFields: { audioStrikes: nextAudioStrikes },
        });
      } catch (err) {
        console.warn("Failed to persist audio violation to Firestore:", err);
      }
    },
    [
      attemptId,
      captureSnapshot,
      computeMaxStrikesUsed,
      effectiveMaxStrikes,
      enabled,
      examId,
      hasAnyOverlayOpen,
      shutdownAllResources,
      studentId,
      studentName,
    ]
  );

  // Step 3 Feature A: Record Unauthorized Device violation strike (0..3)
  const recordDeviceViolationStrike = React.useCallback(
    async (device: DetectedProhibitedDevice) => {
      if (!enabled || maxStrikeTriggeredRef.current || hasAnyOverlayOpen()) {
        return;
      }

      const nextDeviceStrikes = deviceStrikeCountRef.current + 1;
      deviceStrikeCountRef.current = nextDeviceStrikes;
      setDeviceStrikes(nextDeviceStrikes);

      const confidencePct = Math.round(device.score * 100);
      const description = `${device.label} detected in camera view (${confidencePct}% confidence)`;

      const entry: ViolationLogEntry = {
        type: "PROHIBITED_DEVICE_DETECTED",
        reason: description,
        timestamp: Date.now(),
        strikeNumber: nextDeviceStrikes,
      };
      violationLogRef.current = [...violationLogRef.current, entry];
      setViolationLog(violationLogRef.current);
      onDeviceStrikeLoggedRef.current?.(nextDeviceStrikes);

      const snapshotDataUrl = captureSnapshot();

      if (nextDeviceStrikes >= effectiveMaxStrikes) {
        const finalLog = [...violationLogRef.current];
        const total = computeMaxStrikesUsed();
        shutdownAllResources();
        onMaxStrikesReachedRef.current?.({
          reason: `Exceeded ${effectiveMaxStrikes} unauthorized device violations (${device.label} detected)`,
          strikes: total,
          faceStrikes: faceStrikeCountRef.current,
          audioStrikes: audioStrikeCountRef.current,
          deviceStrikes: deviceStrikeCountRef.current,
          locationStrikes: locationStrikeCountRef.current,
          identityStrikes: identityStrikeCountRef.current,
          violationLog: finalLog,
        });
      } else {
        const nextOverlay: DeviceViolationOverlayState = {
          strikeNumber: nextDeviceStrikes,
          maxStrikes: effectiveMaxStrikes,
          deviceLabel: device.label,
          title: "Prohibited Device Detected",
          message:
            "An unauthorized phone, book, or secondary device was spotted on camera. Remove all helping materials immediately before continuing.",
          detail: description,
        };
        deviceOverlayRef.current = nextOverlay;
        setDeviceOverlay(nextOverlay);
      }

      try {
        await recordViolation({
          attemptId,
          examId,
          studentId,
          studentName,
          type: device.violationType,
          severity: "critical",
          description,
          snapshotDataUrl,
          incrementStrike: true,
          extraAttemptFields: { deviceStrikes: nextDeviceStrikes },
        });
      } catch (err) {
        console.warn("Failed to persist device violation to Firestore:", err);
      }
    },
    [
      attemptId,
      captureSnapshot,
      computeMaxStrikesUsed,
      effectiveMaxStrikes,
      enabled,
      examId,
      hasAnyOverlayOpen,
      shutdownAllResources,
      studentId,
      studentName,
    ]
  );

  // Step 3 Feature B: Record Location / Scene Change violation strike (0..3)
  const recordIdentityViolationStrike = React.useCallback(
    async (reason: "multiple_people" | "identity_mismatch", detail: string) => {
      if (!enabled || maxStrikeTriggeredRef.current || hasAnyOverlayOpen()) {
        return;
      }

      const nextIdentityStrikes = identityStrikeCountRef.current + 1;
      identityStrikeCountRef.current = nextIdentityStrikes;
      setIdentityStrikes(nextIdentityStrikes);
      setIdentityGuardStatus(
        reason === "multiple_people" ? "multiple_people" : "mismatch"
      );

      const title =
        reason === "multiple_people"
          ? "Multiple People Detected"
          : "Unauthorized Person Detected";
      const message =
        reason === "multiple_people"
          ? "More than one person was detected in the camera frame. Only the registered student is allowed."
          : "The face in the camera does not match the registered student. Only the logged-in student may take this exam.";

      const entry: ViolationLogEntry = {
        type:
          reason === "multiple_people"
            ? "MULTIPLE_PEOPLE_DETECTED"
            : "IDENTITY_MISMATCH",
        reason: `${title}: ${detail}`,
        timestamp: Date.now(),
        strikeNumber: nextIdentityStrikes,
      };
      violationLogRef.current = [...violationLogRef.current, entry];
      setViolationLog(violationLogRef.current);

      const snapshotDataUrl = captureSnapshot();

      if (nextIdentityStrikes >= effectiveMaxStrikes) {
        const finalLog = [...violationLogRef.current];
        const total = computeMaxStrikesUsed();
        shutdownAllResources();
        onMaxStrikesReachedRef.current?.({
          reason: `Exceeded ${effectiveMaxStrikes} identity/crowd violations (${title})`,
          strikes: total,
          faceStrikes: faceStrikeCountRef.current,
          audioStrikes: audioStrikeCountRef.current,
          deviceStrikes: deviceStrikeCountRef.current,
          locationStrikes: locationStrikeCountRef.current,
          identityStrikes: identityStrikeCountRef.current,
          violationLog: finalLog,
        });
      } else {
        const nextOverlay: IdentityViolationOverlayState = {
          strikeNumber: nextIdentityStrikes,
          maxStrikes: effectiveMaxStrikes,
          reason,
          title,
          message,
          detail,
        };
        identityOverlayRef.current = nextOverlay;
        setIdentityOverlay(nextOverlay);
      }

      try {
        await recordViolation({
          attemptId,
          examId,
          studentId,
          studentName,
          type:
            reason === "multiple_people"
              ? "multiple_faces"
              : "identity_mismatch",
          severity: nextIdentityStrikes >= effectiveMaxStrikes ? "high" : "medium",
          description: `${title}: ${detail}`,
          snapshotDataUrl: snapshotDataUrl || undefined,
          extraAttemptFields: { identityStrikes: nextIdentityStrikes },
        });
      } catch (err) {
        console.warn("Failed to record identity violation:", err);
      }
    },
    [
      attemptId,
      captureSnapshot,
      computeMaxStrikesUsed,
      effectiveMaxStrikes,
      enabled,
      examId,
      hasAnyOverlayOpen,
      shutdownAllResources,
      studentId,
      studentName,
    ]
  );

  const recordLocationViolationStrike = React.useCallback(
    async (params: { source: "gps" | "scene"; detail: string }) => {
      if (!enabled || maxStrikeTriggeredRef.current || hasAnyOverlayOpen()) {
        return;
      }

      const nextLocationStrikes = locationStrikeCountRef.current + 1;
      locationStrikeCountRef.current = nextLocationStrikes;
      setLocationStrikes(nextLocationStrikes);

      const entry: ViolationLogEntry = {
        type:
          params.source === "gps"
            ? "GPS_GEOFENCE_VIOLATION"
            : "ENVIRONMENT_SCENE_CHANGED",
        reason: params.detail,
        timestamp: Date.now(),
        strikeNumber: nextLocationStrikes,
      };
      violationLogRef.current = [...violationLogRef.current, entry];
      setViolationLog(violationLogRef.current);
      onLocationStrikeLoggedRef.current?.(nextLocationStrikes);

      const snapshotDataUrl = captureSnapshot();

      if (nextLocationStrikes >= effectiveMaxStrikes) {
        const finalLog = [...violationLogRef.current];
        const total = computeMaxStrikesUsed();
        shutdownAllResources();
        onMaxStrikesReachedRef.current?.({
          reason: `Exceeded ${effectiveMaxStrikes} location / environment lock violations (${params.detail})`,
          strikes: total,
          faceStrikes: faceStrikeCountRef.current,
          audioStrikes: audioStrikeCountRef.current,
          deviceStrikes: deviceStrikeCountRef.current,
          locationStrikes: locationStrikeCountRef.current,
          identityStrikes: identityStrikeCountRef.current,
          violationLog: finalLog,
        });
      } else {
        const nextOverlay: LocationViolationOverlayState = {
          strikeNumber: nextLocationStrikes,
          maxStrikes: effectiveMaxStrikes,
          source: params.source,
          title: "Location / Environment Change Detected",
          message:
            params.source === "gps"
              ? "Your GPS location moved away from the exam starting place. Stay in your original exam room to continue."
              : "Your room background changed significantly. Return to your original seat and keep the camera steady.",
          detail: params.detail,
        };
        locationOverlayRef.current = nextOverlay;
        setLocationOverlay(nextOverlay);
      }

      try {
        await recordViolation({
          attemptId,
          examId,
          studentId,
          studentName,
          type: "location_changed",
          severity: "critical",
          description: params.detail,
          snapshotDataUrl,
          incrementStrike: true,
          extraAttemptFields: { locationStrikes: nextLocationStrikes },
        });
      } catch (err) {
        console.warn("Failed to persist location violation to Firestore:", err);
      }
    },
    [
      attemptId,
      captureSnapshot,
      computeMaxStrikesUsed,
      effectiveMaxStrikes,
      enabled,
      examId,
      hasAnyOverlayOpen,
      shutdownAllResources,
      studentId,
      studentName,
    ]
  );

  // 1. Load FaceLandmarker + MediaPipe ObjectDetector (explicit error reporting on failure)
  React.useEffect(() => {
    if (!enabled) return;
    let active = true;

    (async () => {
      setModelsLoading(true);
      visionStatusRef.current = "loading";
      setVisionStatus("loading");
      setVisionError(null);

      try {
        const landmarker = await loadHeadGazeTracker((msg) => {
          if (active) setModelStatus(msg);
        });
        if (!active) return;
        landmarkerRef.current = landmarker;
        visionStatusRef.current = "active";
        setVisionStatus("active");
        setModelStatus("AI Proctoring Active");
      } catch (err) {
        if (!active) return;
        const msg =
          err instanceof Error
            ? err.message
            : "Unable to initialize MediaPipe FaceLandmarker.";
        console.warn("FaceLandmarker load error:", msg);
        visionStatusRef.current = "error";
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
      deviceDetectorStatusRef.current = "loading";
      setDeviceDetectorStatus("loading");
      setDeviceDetectorError(null);
      try {
        const detector = await loadObjectDetector();
        if (!active) return;
        objectDetectorRef.current = detector;
        deviceDetectorStatusRef.current = "active";
        setDeviceDetectorStatus("active");
      } catch (err) {
        if (!active) return;
        const msg =
          err instanceof Error
            ? err.message
            : "Unable to load MediaPipe ObjectDetector model.";
        console.warn("MediaPipe ObjectDetector load error:", msg);
        deviceDetectorStatusRef.current = "error";
        setDeviceDetectorStatus("error");
        setDeviceDetectorError(msg);
        setFallbackNotices((prev) =>
          prev.includes("Device AI scanner unavailable")
            ? prev
            : [...prev, "Device AI scanner unavailable"]
        );
      }
    })();

    // Preload 128-D face-api recognition models in background for continuous identity verification
    void loadFaceApiModels().catch((err) => {
      console.warn("Face-API background preload warning:", err);
    });

    return () => {
      active = false;
    };
  }, [enabled]);

  const activeQuestionRef = React.useRef(activeQuestion);
  React.useEffect(() => {
    activeQuestionRef.current = activeQuestion;
    speechControllerRef.current?.clearBuffer();
  }, [activeQuestion]);

  const [speechSupported] = React.useState(() =>
    typeof window !== "undefined" ? isSpeechRecognitionSupported() : true
  );

  // 2. Step 2 Web Audio API + Question-Aware Speech Recognition Setup
  React.useEffect(() => {
    if (!enabled || !stream) return;
    const controller = startVoiceActivityMonitor({
      stream,
      existingAudioContext: audioContext,
      useExternalScheduler: true,
      onVolumeChange: (level) => {
        if (micLevelRef.current !== level) {
          micLevelRef.current = level;
          micLevelListenersRef.current.forEach((cb) => cb(level));
        }
      },
      onCalibrationChange: (cal) => setAudioCalibrating(cal),
      onMicStatusChange: (status, reason) => {
        setMicStatus(status);
        setMicWarning(
          status === "active" ? null : (reason ?? "Microphone unavailable.")
        );
      },
      onSustainedSpeech: () => {
        // Disabled: raw room noise / RMS volume must never trigger audioStrikes.
      },
    });
    audioControllerRef.current = controller;
    controller.setPaused(hasAnyOverlayOpen());

    const speechCtrl = startQuestionAwareSpeechMonitor({
      getActiveQuestion: () => activeQuestionRef.current,
      onQuestionReadAloud: () => {
        const now = Date.now();
        if (now - examStartedAtRef.current < STARTUP_GRACE_MS) return;
        if (now < continueCooldownUntilRef.current) return;
        if (hasAnyOverlayOpen() || maxStrikeTriggeredRef.current) return;
        void recordAudioViolationStrike({
          durationMs: 1200,
          peakPercent: 60,
        });
      },
    });
    speechControllerRef.current = speechCtrl;
    if (hasAnyOverlayOpen()) {
      speechCtrl.pause();
    }

    return () => {
      audioControllerRef.current = null;
      controller.stop(false);
      speechControllerRef.current = null;
      speechCtrl.stop();
    };
  }, [
    audioContext,
    enabled,
    hasAnyOverlayOpen,
    micEpoch,
    recordAudioViolationStrike,
    stream,
  ]);

  // 3. SINGLE UNIFIED STAGGERED SCHEDULER:
  // - FaceLandmarker: every 120ms (~8 FPS)
  // - ObjectDetector: every 600ms (~1.6 FPS), offset to separate frames from FaceLandmarker
  // - Background Scene Diff: every 1500ms (reusing one offscreen canvas ref)
  // - Web Audio RMS/speech evaluation: every 120ms (never sharing a frame with heavy WASM)
  React.useEffect(() => {
    if (!enabled) return;

    let cancelled = false;
    let lastFacePerf = -FACE_DETECTION_INTERVAL_MS;
    let lastObjectPerf = -300; // staggered 300ms away from initial FaceLandmarker frame
    let lastScenePerf = 0;
    let lastAudioPerf = -60;
    let lastFaceMonoMs = 0;
    let lastObjectMonoMs = 0;

    sceneStartedWithValidVideoRef.current = false;
    sceneLockRef.current = createSceneLockState(Date.now());
    deviceTrackerRef.current = createDeviceConsecutiveTracker();

    const step = (nowPerf: number) => {
      if (cancelled || maxStrikeTriggeredRef.current) return;

      const nowMs = Date.now();
      const overlayOpen = hasAnyOverlayOpen();
      const inContinueCooldown = nowMs < continueCooldownUntilRef.current;

      if (overlayOpen) {
        violationStartTimeRef.current = null;
        consecutiveOkFramesRef.current = 0;
        deviceTrackerRef.current = createDeviceConsecutiveTracker();
        resetSceneMismatchWindow(sceneLockRef.current);
        unifiedRafIdRef.current = window.requestAnimationFrame(step);
        return;
      }

      const video = videoRef.current;
      const videoReady = Boolean(
        video &&
          video.readyState >= 2 &&
          video.videoWidth > 0 &&
          video.videoHeight > 0
      );

      let didHeavyVideoInference = false;

      // Task A: FaceLandmarker (120ms) — runs even during post-Continue cooldown so
      // seat swaps or multiple people are caught immediately upon dismissing any overlay.
      if (
        !didHeavyVideoInference &&
        videoReady &&
        video &&
        visionStatusRef.current === "active" &&
        landmarkerRef.current &&
        nowPerf - lastFacePerf >= FACE_DETECTION_INTERVAL_MS
      ) {
        lastFacePerf = nowPerf;
        didHeavyVideoInference = true;

        const monotonicMs = Math.max(lastFaceMonoMs + 1, Math.round(nowPerf));
        lastFaceMonoMs = monotonicMs;

        try {
          const telemetry = analyzeHeadAndGaze(
            landmarkerRef.current,
            video,
            monotonicMs
          );
          const prev = gazeTelemetryRef.current;
          gazeTelemetryRef.current = telemetry;

          // Update React state when visible status, reason, or faceCount changes
          if (
            prev.status !== telemetry.status ||
            prev.reason !== telemetry.reason ||
            prev.faceCount !== telemetry.faceCount
          ) {
            setGazeTelemetry(telemetry);
            setLiveFaceCount(telemetry.faceCount);
          }

          const elapsedSinceStart = nowMs - examStartedAtRef.current;
          const pastGrace = elapsedSinceStart >= STARTUP_GRACE_MS;

          // Step 4A: Multi-Person Detection (faceCount >= 2 sustained >= 900ms;
          // only resets after 3 consecutive frames with faceCount <= 1)
          if (telemetry.faceCount >= 2) {
            multiPersonSingleFrameStreakRef.current = 0;
            setIdentityGuardStatus("multiple_people");
            if (pastGrace) {
              if (multiPersonStartTimeRef.current === null) {
                multiPersonStartTimeRef.current = nowMs;
              } else if (
                nowMs - multiPersonStartTimeRef.current >=
                MULTI_PERSON_CONTINUOUS_MS
              ) {
                multiPersonStartTimeRef.current = null;
                void recordIdentityViolationStrike(
                  "multiple_people",
                  `${telemetry.faceCount} people detected simultaneously in camera frame.`
                );
              }
            }
          } else {
            multiPersonSingleFrameStreakRef.current += 1;
            if (
              multiPersonSingleFrameStreakRef.current >=
              MULTI_PERSON_RESET_FRAMES
            ) {
              multiPersonStartTimeRef.current = null;
              if (
                telemetry.faceCount === 1 &&
                identityMismatchCountRef.current === 0
              ) {
                setIdentityGuardStatus("verified");
              }
            }
          }

          // Step 4B: Lighting- & Pose-Resilient Student Identity Verification (Anti-Impersonation)
          // 1. Dual Anchor: Permanent registered Firestore 128-D embedding + 5-frame verified in-room session baseline (taking the best/higher match score)
          // 2. Pose & Quality Gate: Only judge identity when head is frontal (|yaw| <= 22° & |pitch| <= 20°), unclipped, and well-sized
          // 3. 128-D Embedding Primary Authority + 3D Pose-Normalized Geometry + Low-Weight (10%) Illumination-Normalized Appearance
          // 4. 5-Frame Rolling Window + Hysteresis: Verified if distance <= 0.58 (or rolling score >= 68%); Mismatch only if distance > 0.62 (or rolling score < 62%) for 4 consecutive frontal checks (resets after 2 consecutive verified checks)
          if (telemetry.faceCount === 1 && telemetry.primaryLandmarks) {
            const aspect =
              video.videoHeight > 0
                ? video.videoWidth / video.videoHeight
                : 1.333;
            const poseGate = telemetry.poseGate;
            const isFrontalValidFrame = Boolean(
              poseGate ? poseGate.isFrontalAndValid : telemetry.status === "ok"
            );

            const liveGeom = computeMediaPipeGeometryDescriptor(
              telemetry.primaryLandmarks,
              aspect
            );

            if (!appearanceCanvasRef.current && typeof document !== "undefined") {
              appearanceCanvasRef.current = document.createElement("canvas");
            }
            const liveApp = computeFaceAppearanceSignature(
              video,
              telemetry.primaryLandmarks,
              appearanceCanvasRef.current
            );

            // 1. Capture 5-frame frontal MediaPipe 3D pose-normalized geometry baseline in current room
            if (
              !baselineGeometryLockedRef.current &&
              liveGeom.length > 0 &&
              (isFrontalValidFrame || !baselineGeometryRef.current)
            ) {
              geometrySamplesRef.current.push(liveGeom);
              baselineGeometryRef.current = averageNumericVectors(
                geometrySamplesRef.current
              );
              if (geometrySamplesRef.current.length >= 5) {
                baselineGeometryLockedRef.current = true;
              }
            }

            // 2. Capture 5-frame frontal illumination-normalized appearance baseline in current room
            if (
              !baselineAppearanceLockedRef.current &&
              liveApp.length > 0 &&
              (isFrontalValidFrame || !baselineAppearanceRef.current)
            ) {
              appearanceSamplesRef.current.push(liveApp);
              baselineAppearanceRef.current = averageNumericVectors(
                appearanceSamplesRef.current
              );
              if (appearanceSamplesRef.current.length >= 5) {
                baselineAppearanceLockedRef.current = true;
              }
            }

            // 3. Capture 5-frame frontal 128-D in-room session baseline verified against registered Firestore embedding
            if (
              !sessionFaceApiLockedRef.current &&
              !faceApiCheckInFlightRef.current &&
              isFrontalValidFrame
            ) {
              faceApiCheckInFlightRef.current = true;
              void extractFastFaceDescriptor(video)
                .then((desc) => {
                  if (
                    desc &&
                    desc.length === 128 &&
                    !sessionFaceApiLockedRef.current
                  ) {
                    const enrolledRef = enrolledFaceDescriptorRef.current;
                    // Only admit frame into the in-room session baseline if it verifies against
                    // the registered Firestore embedding (distance <= 0.60), or if no Firestore embedding exists
                    const passesEnrolledAnchor =
                      !enrolledRef ||
                      enrolledRef.length !== 128 ||
                      compareDualAnchorFaceDescriptors({
                        liveDescriptor: desc,
                        enrolledDescriptor: enrolledRef,
                        maxDistanceThreshold: 0.6,
                      }).matched;

                    if (passesEnrolledAnchor) {
                      sessionFaceApiSamplesRef.current.push(desc);
                      sessionFaceApiDescriptorRef.current =
                        averageNumericVectors(sessionFaceApiSamplesRef.current);
                      if (sessionFaceApiSamplesRef.current.length >= 5) {
                        sessionFaceApiLockedRef.current = true;
                      }
                    }
                  }
                })
                .finally(() => {
                  faceApiCheckInFlightRef.current = false;
                });
            }

            if (
              (pastGrace || forceImmediateIdentityCheckRef.current) &&
              baselineGeometryRef.current &&
              (forceImmediateIdentityCheckRef.current ||
                nowMs - lastIdentityCheckAtRef.current >=
                  IDENTITY_CHECK_INTERVAL_MS)
            ) {
              lastIdentityCheckAtRef.current = nowMs;
              forceImmediateIdentityCheckRef.current = false;

              // Pose & Quality Gate: Skip identity judgment if the student is looking down at keyboard,
              // tilting head beyond frontal gate (|yaw| > 22° or |pitch| > 20°), or near frame edge.
              if (isFrontalValidFrame) {
                const geomSim = compareGeometryDescriptors(
                  liveGeom,
                  baselineGeometryRef.current
                );
                const appSim =
                  baselineAppearanceRef.current && liveApp.length > 0
                    ? compareAppearanceSignatures(
                        liveApp,
                        baselineAppearanceRef.current
                      )
                    : geomSim;

                // Pose-normalized 3D geometry is primary visual signal (85%), raw appearance is low-weight secondary (15%)
                const visualSim = geomSim * 0.85 + appSim * 0.15;
                const visualPct = Math.round(visualSim * 100);

                // Run non-blocking 128-D face-api check against BOTH registered Firestore anchor & verified in-room baseline,
                // taking the HIGHER (best) match score so different room lighting or camera angles never penalize the real student.
                const enrolledRef = enrolledFaceDescriptorRef.current;
                const sessionRef = sessionFaceApiDescriptorRef.current;
                if (
                  (enrolledRef || sessionRef) &&
                  !faceApiCheckInFlightRef.current
                ) {
                  faceApiCheckInFlightRef.current = true;
                  void extractFastFaceDescriptor(video)
                    .then((liveDesc) => {
                      if (!liveDesc || liveDesc.length !== 128) return;
                      const dualCmp = compareDualAnchorFaceDescriptors({
                        liveDescriptor: liveDesc,
                        enrolledDescriptor: enrolledRef,
                        sessionDescriptor: sessionRef,
                        maxDistanceThreshold: 0.58,
                      });
                      if (dualCmp.anchorUsed !== "none") {
                        latestFaceApiMatchRef.current = {
                          ...dualCmp,
                          updatedAt: Date.now(),
                        };
                      }
                    })
                    .finally(() => {
                      faceApiCheckInFlightRef.current = false;
                    });
                }

                const recentFaceApi =
                  latestFaceApiMatchRef.current &&
                  nowMs - latestFaceApiMatchRef.current.updatedAt < 5000
                    ? latestFaceApiMatchRef.current
                    : null;

                // Prioritize 128-D deep neural embedding (75% weight) over 3D geometry (20%) and appearance (5%)
                let instantScorePct = visualPct;
                if (recentFaceApi) {
                  const faceApiPct = recentFaceApi.similarityPercent;
                  const geomPct = Math.round(geomSim * 100);
                  const appPct = Math.round(appSim * 100);
                  instantScorePct = Math.round(
                    faceApiPct * 0.75 + geomPct * 0.2 + appPct * 0.05
                  );
                }
                instantScorePct = Math.max(0, Math.min(100, instantScorePct));

                // Maintain rolling window of last 5 valid frontal identity checks
                const win = identityRollingWindowRef.current;
                win.push(instantScorePct);
                if (win.length > 5) {
                  win.shift();
                }
                const rollingAvgPct = Math.round(
                  win.reduce((acc, v) => acc + v, 0) / win.length
                );
                setLiveIdentityMatchPercent(rollingAvgPct);

                // Hysteresis decision gates:
                // - Same Person (Verified): 128-D distance <= 0.58 OR rolling combined similarity >= 68%
                // - Different Person (Mismatch): clear frontal face with 128-D distance > 0.62 OR (no face-api and rolling similarity < 62%)
                const isVerifiedFrame =
                  (recentFaceApi !== null && recentFaceApi.distance <= 0.58) ||
                  rollingAvgPct >= 68;

                const isClearMismatchFrame =
                  !isVerifiedFrame &&
                  ((recentFaceApi !== null &&
                    recentFaceApi.distance > 0.62 &&
                    rollingAvgPct < 62) ||
                    (recentFaceApi === null && rollingAvgPct < 62));

                if (isClearMismatchFrame) {
                  identityVerifiedStreakRef.current = 0;
                  identityMismatchCountRef.current += 1;
                  setIdentityGuardStatus("mismatch");

                  // Require 4 consecutive frontal mismatches (~3.2 seconds) before triggering an Unauthorized Person strike
                  if (identityMismatchCountRef.current >= 4) {
                    identityMismatchCountRef.current = 0;
                    identityRollingWindowRef.current = [];
                    void recordIdentityViolationStrike(
                      "identity_mismatch",
                      `Rolling frontal identity match dropped to ${rollingAvgPct}% across 4 consecutive checks (minimum 68% required).`
                    );
                  }
                } else if (isVerifiedFrame) {
                  identityVerifiedStreakRef.current += 1;
                  // Smoothly reset mismatch streak once 2 consecutive frontal frames verify as the real student
                  if (
                    identityVerifiedStreakRef.current >= 2 ||
                    identityMismatchCountRef.current === 0
                  ) {
                    identityMismatchCountRef.current = 0;
                    setIdentityGuardStatus("verified");
                  }
                }
              }
            }
          }

          if (inContinueCooldown) {
            violationStartTimeRef.current = null;
            consecutiveOkFramesRef.current = 0;
          } else if (
            telemetry.status === "no_face" ||
            telemetry.status === "head_turn"
          ) {
            consecutiveOkFramesRef.current = 0;
            if (violationStartTimeRef.current === null) {
              violationStartTimeRef.current = nowMs;
            }
            if (nowMs - violationStartTimeRef.current >= VIOLATION_CONTINUOUS_MS) {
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

      if (inContinueCooldown) {
        deviceTrackerRef.current = createDeviceConsecutiveTracker();
        resetSceneMismatchWindow(sceneLockRef.current);
        unifiedRafIdRef.current = window.requestAnimationFrame(step);
        return;
      }

      // Task B: MediaPipe ObjectDetector (600ms, never same frame as FaceLandmarker)
      if (
        !didHeavyVideoInference &&
        videoReady &&
        video &&
        deviceDetectorStatusRef.current === "active" &&
        objectDetectorRef.current &&
        nowPerf - lastObjectPerf >= OBJECT_DETECTION_INTERVAL_MS
      ) {
        lastObjectPerf = nowPerf;
        didHeavyVideoInference = true;

        const monotonicMs = Math.max(lastObjectMonoMs + 1, Math.round(nowPerf));
        lastObjectMonoMs = monotonicMs;

        try {
          const scanResult = detectProhibitedObjects(
            objectDetectorRef.current,
            video,
            monotonicMs
          );
          const objStep = stepDeviceConsecutiveTracker(
            deviceTrackerRef.current,
            scanResult
          );
          if (objStep.triggered && objStep.device) {
            deviceTrackerRef.current = createDeviceConsecutiveTracker();
            void recordDeviceViolationStrike(objStep.device);
          }
        } catch (err) {
          console.warn("MediaPipe ObjectDetector scan error:", err);
        }
      }

      // Task C: Outer-Border Room Scene Diff (1500ms, reusing single offscreen canvas)
      if (
        !didHeavyVideoInference &&
        videoReady &&
        video &&
        nowPerf - lastScenePerf >= SCENE_POLL_INTERVAL_MS
      ) {
        lastScenePerf = nowPerf;
        didHeavyVideoInference = true;

        if (!sceneStartedWithValidVideoRef.current) {
          sceneStartedWithValidVideoRef.current = true;
          sceneLockRef.current = createSceneLockState(nowMs);
        }
        if (!sceneCanvasRef.current && typeof document !== "undefined") {
          sceneCanvasRef.current = document.createElement("canvas");
        }

        const frame = captureGrayscaleSceneFrame(video, sceneCanvasRef.current);
        if (frame) {
          const evalRes = evaluateSceneSample(
            sceneLockRef.current,
            frame,
            nowMs
          );
          if (evalRes.phase === "monitoring") {
            setLocationStatus((prev) =>
              prev === "calibrating" ? "locked" : prev
            );
          }
          if (evalRes.triggered) {
            resetSceneMismatchWindow(sceneLockRef.current);
            const shiftPct = Math.round(evalRes.diffScore * 100);
            void recordLocationViolationStrike({
              source: "scene",
              detail: `Background room scene shifted continuously for 3s+ (${shiftPct}% border change)`,
            });
          }
        }
      }

      // Task D: Web Audio RMS/speech check (120ms, deferred off heavy WASM frames)
      if (
        !didHeavyVideoInference &&
        nowPerf - lastAudioPerf >= AUDIO_SAMPLE_INTERVAL_MS
      ) {
        lastAudioPerf = nowPerf;
        audioControllerRef.current?.tick(nowMs);
      }

      unifiedRafIdRef.current = window.requestAnimationFrame(step);
    };

    unifiedRafIdRef.current = window.requestAnimationFrame(step);
    return () => {
      cancelled = true;
      if (unifiedRafIdRef.current) {
        window.cancelAnimationFrame(unifiedRafIdRef.current);
        unifiedRafIdRef.current = 0;
      }
    };
  }, [
    enabled,
    hasAnyOverlayOpen,
    recordDeviceViolationStrike,
    recordFaceViolationStrike,
    recordIdentityViolationStrike,
    recordLocationViolationStrike,
    videoRef,
  ]);

  // 4. Step 3 Feature B Layer 1: GPS Geofence Watch + 15s Fallback Poll
  React.useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let watchId: number | null = null;
    let gpsPollId: number | null = null;
    let permStatusObj: PermissionStatus | null = null;

    gpsTrackerRef.current = createGpsTrackerState();

    const persistBaselineToAttempt = (loc: BaselineLocation) => {
      void saveAttemptBaselineLocation(attemptId, loc).catch(() => {});
    };

    const handleGeoSuccess = (pos: GeolocationPosition) => {
      if (cancelled || maxStrikeTriggeredRef.current) return;

      const reading: GeoCoordsReading = {
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        accuracy: pos.coords.accuracy ?? 0,
        capturedAt: pos.timestamp || Date.now(),
      };

      if (!baselineLocationRef.current) {
        const locked: BaselineLocation = {
          lat: reading.lat,
          lng: reading.lng,
          accuracy: reading.accuracy,
          capturedAt: reading.capturedAt,
        };
        baselineLocationRef.current = locked;
        setLocationStatus("locked");
        setLocationWarning(null);
        persistBaselineToAttempt(locked);
        return;
      }

      setLocationStatus("locked");
      setLocationWarning(null);

      if (hasAnyOverlayOpen() || Date.now() < continueCooldownUntilRef.current) {
        gpsTrackerRef.current.consecutiveOutOfBounds = 0;
        return;
      }

      const gpsStep = stepGpsConsecutiveCheck(
        gpsTrackerRef.current,
        baselineLocationRef.current,
        reading
      );
      gpsTrackerRef.current = gpsStep.nextState;

      if (gpsStep.triggered) {
        gpsTrackerRef.current.consecutiveOutOfBounds = 0;
        void recordLocationViolationStrike({
          source: "gps",
          detail: `GPS moved ${Math.round(gpsStep.distanceMeters)}m from baseline (allowed ${Math.round(gpsStep.allowedMeters)}m radius)`,
        });
      }
    };

    const handleGeoError = (err: GeolocationPositionError) => {
      if (cancelled) return;
      if (err.code === 1) {
        setLocationStatus("denied");
        setLocationWarning(
          "Location permission was revoked or denied. Please allow Location access in your browser settings."
        );
      } else if (!baselineLocationRef.current) {
        setLocationStatus((prev) =>
          prev === "denied" ? "denied" : "gps_unavailable"
        );
      }
    };

    const stopWatchers = () => {
      if (
        watchId !== null &&
        typeof navigator !== "undefined" &&
        "geolocation" in navigator
      ) {
        navigator.geolocation.clearWatch(watchId);
        watchId = null;
      }
      if (gpsPollId !== null) {
        window.clearInterval(gpsPollId);
        gpsPollId = null;
      }
      if (permStatusObj) {
        permStatusObj.onchange = null;
      }
    };
    stopLocationWatchersRef.current = stopWatchers;

    if (typeof navigator !== "undefined" && "geolocation" in navigator) {
      if (!baselineLocationRef.current) {
        void requestCurrentBaselineLocation(6000).then((res) => {
          if (cancelled) return;
          if (res.location) {
            baselineLocationRef.current = res.location;
            setLocationStatus("locked");
            setLocationWarning(null);
            persistBaselineToAttempt(res.location);
          } else if (res.permissionDenied) {
            setLocationStatus("denied");
            setLocationWarning(
              "Location permission is denied. Please allow Location access (Room visual lock remains active)."
            );
          }
        });
      } else {
        queueMicrotask(() => {
          if (cancelled) return;
          setLocationStatus("locked");
          setLocationWarning(null);
        });
      }

      watchId = navigator.geolocation.watchPosition(
        handleGeoSuccess,
        handleGeoError,
        {
          enableHighAccuracy: true,
          maximumAge: 5000,
          timeout: 10000,
        }
      );

      gpsPollId = window.setInterval(() => {
        if (cancelled || maxStrikeTriggeredRef.current) return;
        navigator.geolocation.getCurrentPosition(
          handleGeoSuccess,
          handleGeoError,
          {
            enableHighAccuracy: true,
            maximumAge: 10000,
            timeout: 8000,
          }
        );
      }, GPS_POLL_INTERVAL_MS);

      try {
        navigator.permissions
          ?.query({ name: "geolocation" as PermissionName })
          .then((status) => {
            if (cancelled) return;
            permStatusObj = status;
            if (status.state === "denied") {
              setLocationStatus("denied");
              setLocationWarning(
                "Location permission is denied. Please re-enable Location access in your browser."
              );
            }
            status.onchange = () => {
              if (cancelled) return;
              if (status.state === "denied") {
                setLocationStatus("denied");
                setLocationWarning(
                  "Location permission was revoked mid-exam! Re-enable Location access in browser permissions."
                );
              } else if (status.state === "granted") {
                setLocationWarning(null);
                setLocationStatus(
                  baselineLocationRef.current ? "locked" : "calibrating"
                );
              }
            };
          })
          .catch(() => {});
      } catch {
        // Safari does not support querying 'geolocation' via Permissions API
      }
    } else {
      queueMicrotask(() => {
        if (cancelled) return;
        setLocationStatus("gps_unavailable");
      });
    }

    return () => {
      cancelled = true;
      stopWatchers();
      stopLocationWatchersRef.current = null;
    };
  }, [
    attemptId,
    enabled,
    hasAnyOverlayOpen,
    locationEpoch,
    recordLocationViolationStrike,
  ]);

  // 5. Fullscreen & Browser Lockdown with 2.5s Startup Grace Period
  React.useEffect(() => {
    if (!enabled) return;

    const isWithinStartupGrace = () =>
      Date.now() - examStartedAtRef.current < STARTUP_GRACE_MS;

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

  const applySharedContinueReset = React.useCallback(() => {
    const now = Date.now();
    violationStartTimeRef.current = null;
    consecutiveOkFramesRef.current = 0;
    deviceTrackerRef.current = createDeviceConsecutiveTracker();
    gpsTrackerRef.current.consecutiveOutOfBounds = 0;
    resetSceneMismatchWindow(sceneLockRef.current);
    multiPersonStartTimeRef.current = null;
    multiPersonSingleFrameStreakRef.current = 0;
    identityMismatchCountRef.current = 0;
    identityVerifiedStreakRef.current = 0;
    identityRollingWindowRef.current = [];
    forceImmediateIdentityCheckRef.current = true;
    postContinueFastVerifyUntilRef.current = now + 8000;
    lastIdentityCheckAtRef.current = 0;
    continueCooldownUntilRef.current = now + CONTINUE_COOLDOWN_MS;
    audioControllerRef.current?.applyCooldown(CONTINUE_COOLDOWN_MS);
    speechControllerRef.current?.clearBuffer();
    speechControllerRef.current?.resume();
  }, []);

  const continueFromFaceViolation = React.useCallback(() => {
    faceOverlayRef.current = null;
    applySharedContinueReset();
    setFaceOverlay(null);
  }, [applySharedContinueReset]);

  const continueFromAudioViolation = React.useCallback(() => {
    audioOverlayRef.current = null;
    applySharedContinueReset();
    setAudioOverlay(null);
  }, [applySharedContinueReset]);

  const continueFromDeviceViolation = React.useCallback(() => {
    deviceOverlayRef.current = null;
    applySharedContinueReset();
    setDeviceOverlay(null);
  }, [applySharedContinueReset]);

  const continueFromLocationViolation = React.useCallback(() => {
    locationOverlayRef.current = null;
    applySharedContinueReset();
    setLocationOverlay(null);
  }, [applySharedContinueReset]);

  const continueFromIdentityViolation = React.useCallback(() => {
    identityOverlayRef.current = null;
    applySharedContinueReset();
    setIdentityOverlay(null);
  }, [applySharedContinueReset]);

  const dismissBrowserOverlay = React.useCallback(async () => {
    if (fullscreenSupported && !document.fullscreenElement) {
      try {
        await document.documentElement.requestFullscreen();
      } catch {
        return;
      }
    }
    browserOverlayRef.current = null;
    applySharedContinueReset();
    setBrowserOverlay(null);
  }, [applySharedContinueReset, fullscreenSupported]);

  const retryLocationPermission = React.useCallback(async () => {
    const res = await requestCurrentBaselineLocation(6000);
    if (res.location) {
      if (!baselineLocationRef.current) {
        baselineLocationRef.current = res.location;
      }
      setLocationStatus("locked");
      setLocationWarning(null);
      setLocationEpoch((e) => e + 1);
    } else if (res.permissionDenied) {
      setLocationStatus("denied");
      setLocationWarning(
        "Location access is still blocked. Allow Location in your browser address bar settings."
      );
    }
  }, []);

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
    deviceDetectorStatus,
    deviceDetectorError,
    locationStatus,
    locationWarning,
    modelsLoading,
    modelStatus,
    fallbackNotices,
    gazeTelemetry,
    subscribeMicLevel,
    micStatus,
    micWarning,
    audioCalibrating,
    speechSupported,
    faceStrikes: Math.max(initialFaceStrikes, faceStrikes),
    audioStrikes: Math.max(initialAudioStrikes, audioStrikes),
    deviceStrikes: Math.max(initialDeviceStrikes, deviceStrikes),
    locationStrikes: Math.max(initialLocationStrikes, locationStrikes),
    identityStrikes: Math.max(initialIdentityStrikes, identityStrikes),
    identityGuardStatus,
    liveFaceCount,
    liveIdentityMatchPercent,
    faceOverlay,
    audioOverlay,
    deviceOverlay,
    locationOverlay,
    identityOverlay,
    browserOverlay,
    isBlurred: Boolean(
      faceOverlay ||
        audioOverlay ||
        deviceOverlay ||
        locationOverlay ||
        identityOverlay ||
        browserOverlay
    ),
    violationLog,
    recentAlert,
    continueFromFaceViolation,
    continueFromAudioViolation,
    continueFromDeviceViolation,
    continueFromLocationViolation,
    continueFromIdentityViolation,
    dismissBrowserOverlay,
    retryLocationPermission,
    reEnableMicrophone,
    shutdownAllResources,
  };
}
