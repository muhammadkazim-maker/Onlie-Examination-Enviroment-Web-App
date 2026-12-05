"use client";

import * as React from "react";
import type { FaceLandmarker, ObjectDetector } from "@mediapipe/tasks-vision";
import {
  getUserProfile,
  parseFaceDescriptorVector,
  recordViolation,
} from "@/lib/firebase-db";
import { enqueueOfflineMutation } from "@/lib/resilient-network";
import { generateId } from "@/lib/utils";
import {
  AUDIO_SAMPLE_INTERVAL_MS,
  startVoiceActivityMonitor,
  type AudioMonitorController,
  type MicStreamStatus,
} from "@/lib/proctoring/audio-monitor";
import {
  captureVideoFrameDataUrl,
  compareFaceDescriptors,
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
  captureGrayscaleLocationFrame,
  computeFaceBoxFromLandmarks,
  computeMaskedZncc,
  LOCATION_BASELINE_STABILIZE_MS,
  LOCATION_BG_CHECK_INTERVAL_MS,
  LOCATION_BG_CONSECUTIVE_REQUIRED,
  LOCATION_GRID_HEIGHT,
  LOCATION_GRID_WIDTH,
  LOCATION_RELOCATION_CONSECUTIVE_REQUIRED,
  LOCATION_RELOCATION_INTERVAL_MS,
  LOCATION_STRIKE_COOLDOWN_MS,
  LOCATION_ZNCC_THRESHOLD,
  type FaceBoundingBox,
} from "@/lib/proctoring/location-monitor";
import { requestMicrophoneStream } from "@/lib/proctoring/media";
import {
  isSpeechRecognitionSupported,
  startQuestionAwareSpeechMonitor,
  type SpeechGuardStatus,
  type SpeechMatchResult,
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
  matchedPhrase?: string;
  matchedWords?: string[];
  reason?: "question" | "option" | "assistant";
}

export interface SpokenViolationAlertState {
  message: string;
  matchedPhrase: string;
  matchedWords: string[];
  reason: "question" | "option" | "assistant";
  strikeNumber: number;
  timestamp: number;
}

export interface DeviceViolationOverlayState {
  strikeNumber: number;
  maxStrikes: number;
  deviceLabel: string;
  title: string;
  message: string;
  detail: string;
}

export interface LocationAlertState {
  message: string;
  detail: string;
  reason: "background_shift" | "heavy_movement";
  strikeNumber: number;
  timestamp: number;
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
export type LocationLockStatus = "calibrating" | "locked";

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
  onNetworkUnstable?: () => void;
}

const FACE_DETECTION_INTERVAL_MS = 120; // ~8 FPS
const OBJECT_DETECTION_INTERVAL_MS = 600; // ~1.6 FPS
const VIOLATION_CONTINUOUS_MS = 1000; // 1.0s sustained face violation
const MULTI_PERSON_CONTINUOUS_MS = 900; // 900ms sustained 2+ faces violation
const MULTI_PERSON_RESET_FRAMES = 3; // 3 consecutive frames <= 1 face required to reset timer
const IDENTITY_CHECK_INTERVAL_MS = 1000; // 1000ms (1 second) continuous identity verification interval
const IDENTITY_MISMATCH_DISTANCE_THRESHOLD = 0.55; // Euclidean distance > 0.55 = Different Person / Identity Mismatch
const IDENTITY_COSINE_MIN_THRESHOLD = 0.72; // Cosine similarity < 0.72 = Mismatch
const IDENTITY_STRIKE_COOLDOWN_MS = 4000; // 4.0s anti-spam cooldown between recorded identity mismatch strikes
const SPOKEN_STRIKE_COOLDOWN_MS = 6000; // 6.0s anti-spam cooldown between spoken-content strikes
const SPOKEN_STARTUP_GRACE_MS = 1500; // Brief 1.5s startup settle for speech recognition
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
    onNetworkUnstable,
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
  const [speechGuardStatus, setSpeechGuardStatus] =
    React.useState<SpeechGuardStatus>(() =>
      typeof window !== "undefined" && !isSpeechRecognitionSupported()
        ? "unsupported"
        : "starting"
    );
  const [spokenAlert, setSpokenAlert] =
    React.useState<SpokenViolationAlertState | null>(null);
  const spokenAlertTimerRef = React.useRef<number | null>(null);
  const lastSpokenStrikeAtRef = React.useRef<number>(0);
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

  // Step 3 Feature B: Webcam-only ZNCC Location Guard status (no GPS)
  const [locationStatus, setLocationStatus] =
    React.useState<LocationLockStatus>("calibrating");
  const [locationAlert, setLocationAlert] =
    React.useState<LocationAlertState | null>(null);
  const locationAlertTimerRef = React.useRef<number | null>(null);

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
    parseFaceDescriptorVector(enrolledDescriptor)
  );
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
  const lastIdentityStrikeLoggedAtRef = React.useRef(0);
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
  const locationCanvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const snapshotCanvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const appearanceCanvasRef = React.useRef<HTMLCanvasElement | null>(null);

  // Step 3 refs (Device Detector & ZNCC Location Guard)
  const deviceTrackerRef = React.useRef(createDeviceConsecutiveTracker());
  const locationBaselineRef = React.useRef<Float32Array | null>(null);
  const locationPrevFrameRef = React.useRef<Float32Array | null>(null);
  const activeFaceBoxRef = React.useRef<FaceBoundingBox | null>(null);
  const backgroundMismatchStreakRef = React.useRef<number>(0);
  const relocationMovementStreakRef = React.useRef<number>(0);
  const lastLocationStrikeAtRef = React.useRef<number>(0);
  const recordLocationViolationRef = React.useRef<
    | ((params: {
        reason: "background_shift" | "heavy_movement";
        detail: string;
      }) => Promise<void>)
    | null
  >(null);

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
    // Parse and lock enrolled descriptor from prop or directly from Supabase student_profiles.face_descriptor
    const parsedProp = parseFaceDescriptorVector(enrolledDescriptor);
    if (parsedProp && parsedProp.length === 128) {
      enrolledFaceDescriptorRef.current = parsedProp;
      console.info(
        `[Proctoring] Enrolled 128-D face_descriptor loaded from student profile (length=${parsedProp.length}).`
      );
      return;
    }

    if (!enabled || !studentId || enrolledFaceDescriptorRef.current) return;
    let active = true;
    void getUserProfile(studentId)
      .then((freshProfile) => {
        if (!active || !freshProfile) return;
        const parsedDb = parseFaceDescriptorVector(freshProfile.faceDescriptor);
        if (parsedDb && parsedDb.length === 128) {
          enrolledFaceDescriptorRef.current = parsedDb;
          console.info(
            `[Proctoring] Loaded student enrolled face_descriptor directly from Supabase student_profiles (length=${parsedDb.length}).`
          );
        } else {
          console.warn(
            "[Proctoring] No 128-D face_descriptor found in Supabase student_profiles; will lock initial live descriptor as baseline."
          );
        }
      })
      .catch((err) => {
        console.warn("[Proctoring] Failed to fetch face_descriptor from Supabase:", err);
      });
    return () => {
      active = false;
    };
  }, [enabled, enrolledDescriptor, studentId]);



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
        identityOverlayRef.current ||
        browserOverlayRef.current
    );
  }, []);

  // Sync audio & speech pause state only when anyOverlayOpen transitions
  const prevOverlayOpenRef = React.useRef(false);
  React.useEffect(() => {
    const anyOpen = Boolean(
      faceOverlay ||
        audioOverlay ||
        deviceOverlay ||
        identityOverlay ||
        browserOverlay
    );
    audioControllerRef.current?.setPaused(anyOpen);
    if (anyOpen && !prevOverlayOpenRef.current) {
      speechControllerRef.current?.pause();
    } else if (!anyOpen && prevOverlayOpenRef.current) {
      speechControllerRef.current?.resume();
    }
    prevOverlayOpenRef.current = anyOpen;
  }, [
    audioOverlay,
    browserOverlay,
    deviceOverlay,
    faceOverlay,
    identityOverlay,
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
    if (spokenAlertTimerRef.current !== null) {
      window.clearTimeout(spokenAlertTimerRef.current);
      spokenAlertTimerRef.current = null;
    }
    if (locationAlertTimerRef.current !== null) {
      window.clearTimeout(locationAlertTimerRef.current);
      locationAlertTimerRef.current = null;
    }

    audioControllerRef.current?.stop(true);
    audioControllerRef.current = null;

    speechControllerRef.current?.stop();
    speechControllerRef.current = null;

    stopLocationWatchersRef.current?.();
    stopLocationWatchersRef.current = null;

    if (locationCanvasRef.current) {
      locationCanvasRef.current.width = 0;
      locationCanvasRef.current.height = 0;
      locationCanvasRef.current = null;
    }
    locationBaselineRef.current = null;
    locationPrevFrameRef.current = null;
    activeFaceBoxRef.current = null;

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
    identityOverlayRef.current = null;
    browserOverlayRef.current = null;
    setFaceOverlay(null);
    setAudioOverlay(null);
    setDeviceOverlay(null);
    setLocationAlert(null);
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

  const onNetworkUnstableRef = React.useRef(onNetworkUnstable);
  React.useEffect(() => {
    onNetworkUnstableRef.current = onNetworkUnstable;
  }, [onNetworkUnstable]);

  const persistViolationResilient = React.useCallback(
    async (payload: {
      attemptId: string;
      examId: string;
      studentId: string;
      studentName: string;
      type: ViolationType;
      severity: ViolationSeverity;
      description: string;
      snapshotDataUrl?: string | null;
      incrementStrike?: boolean;
      extraAttemptFields?: Record<string, unknown>;
    }) => {
      try {
        await recordViolation(payload);
      } catch (err) {
        console.warn(
          `[Proctoring] Network error saving ${payload.type}; queuing offline for automatic retry:`,
          err
        );
        enqueueOfflineMutation(payload.examId, payload.studentId, {
          id: generateId("qvio"),
          kind: "record_violation",
          createdAt: Date.now(),
          payload,
        });
        onNetworkUnstableRef.current?.();
      }
    },
    []
  );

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
      // Compressed evidence snapshot: max 320px width, JPEG quality 0.5 (~10-20 KB)
      return captureVideoFrameDataUrl(
        videoRef.current,
        320,
        0.5,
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

      await persistViolationResilient({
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
    },
    [
      attemptId,
      captureSnapshot,
      enabled,
      examId,
      persistViolationResilient,
      studentId,
      studentName,
    ]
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

      await persistViolationResilient({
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
    },
    [
      attemptId,
      captureSnapshot,
      computeMaxStrikesUsed,
      effectiveMaxStrikes,
      enabled,
      examId,
      hasAnyOverlayOpen,
      persistViolationResilient,
      shutdownAllResources,
      studentId,
      studentName,
    ]
  );

  // Step 2: Record Intelligent Spoken-Question / Voice-Assistant violation strike
  const recordAudioViolationStrike = React.useCallback(
    async (
      match: SpeechMatchResult & { transcript: string }
    ) => {
      if (!enabled || maxStrikeTriggeredRef.current || hasAnyOverlayOpen()) {
        return;
      }

      const now = Date.now();
      if (now - lastSpokenStrikeAtRef.current < SPOKEN_STRIKE_COOLDOWN_MS) {
        return;
      }
      lastSpokenStrikeAtRef.current = now;

      const nextAudioStrikes = audioStrikeCountRef.current + 1;
      audioStrikeCountRef.current = nextAudioStrikes;
      setAudioStrikes(nextAudioStrikes);

      const reason = match.reason ?? "question";
      const snippet = (
        match.matchedSnippet ||
        match.matchedWords.join(" ") ||
        match.transcript
      ).trim();

      const description =
        reason === "assistant"
          ? `Voice assistant wake phrase detected: "${snippet}"`
          : `Spoken exam content detected: "${snippet}"`;

      const prohibitionMessage =
        "Reading questions aloud or using voice assistants is prohibited";

      setSpokenAlert({
        message: prohibitionMessage,
        matchedPhrase: snippet,
        matchedWords: match.matchedWords,
        reason,
        strikeNumber: nextAudioStrikes,
        timestamp: now,
      });
      if (spokenAlertTimerRef.current !== null) {
        window.clearTimeout(spokenAlertTimerRef.current);
      }
      spokenAlertTimerRef.current = window.setTimeout(() => {
        spokenAlertTimerRef.current = null;
        setSpokenAlert(null);
      }, 12000);

      setRecentAlert(description);
      if (recentAlertTimerRef.current !== null) {
        window.clearTimeout(recentAlertTimerRef.current);
      }
      recentAlertTimerRef.current = window.setTimeout(() => {
        recentAlertTimerRef.current = null;
        setRecentAlert(null);
      }, 6000);

      console.info(
        `[Audio Guard] Strike ${nextAudioStrikes}/${effectiveMaxStrikes} | ${description} | keywords=[${match.matchedWords.join(", ")}]`
      );

      const entry: ViolationLogEntry = {
        type: "SPOKEN_QUESTION_DETECTED",
        reason: description,
        timestamp: now,
        strikeNumber: nextAudioStrikes,
      };
      violationLogRef.current = [...violationLogRef.current, entry];
      setViolationLog(violationLogRef.current);
      onAudioStrikeLoggedRef.current?.(nextAudioStrikes);

      const snapshotDataUrl = captureSnapshot();
      const totalStrikesUsed = Math.max(
        computeMaxStrikesUsed(),
        nextAudioStrikes
      );

      if (
        nextAudioStrikes >= effectiveMaxStrikes ||
        totalStrikesUsed >= effectiveMaxStrikes
      ) {
        const finalLog = [...violationLogRef.current];
        const total = totalStrikesUsed;
        shutdownAllResources();
        onMaxStrikesReachedRef.current?.({
          reason: `Exceeded ${effectiveMaxStrikes} audio violations (${description})`,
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
          title:
            reason === "assistant"
              ? "Voice Assistant Detected"
              : "Spoken Exam Content Detected",
          message: prohibitionMessage,
          detail: description,
          matchedPhrase: snippet,
          matchedWords: match.matchedWords,
          reason,
        };
        audioOverlayRef.current = nextOverlay;
        setAudioOverlay(nextOverlay);
      }

      await persistViolationResilient({
        attemptId,
        examId,
        studentId,
        studentName,
        type: "spoken_question_detected",
        severity:
          nextAudioStrikes >= effectiveMaxStrikes ? "critical" : "high",
        description,
        snapshotDataUrl: snapshotDataUrl || undefined,
        incrementStrike: true,
        extraAttemptFields: {
          audioStrikes: nextAudioStrikes,
          strikes: totalStrikesUsed,
        },
      });
    },
    [
      attemptId,
      captureSnapshot,
      computeMaxStrikesUsed,
      effectiveMaxStrikes,
      enabled,
      examId,
      hasAnyOverlayOpen,
      persistViolationResilient,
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

      await persistViolationResilient({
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
    },
    [
      attemptId,
      captureSnapshot,
      computeMaxStrikesUsed,
      effectiveMaxStrikes,
      enabled,
      examId,
      hasAnyOverlayOpen,
      persistViolationResilient,
      shutdownAllResources,
      studentId,
      studentName,
    ]
  );

  // Step 3 Feature B: Record Location / Scene Change violation strike (0..3)
  const recordIdentityViolationStrike = React.useCallback(
    async (
      reason: "multiple_people" | "identity_mismatch",
      detail: string,
      allowWhileIdentityOverlayOpen = false
    ) => {
      if (!enabled || maxStrikeTriggeredRef.current) {
        return;
      }
      if (!allowWhileIdentityOverlayOpen && hasAnyOverlayOpen()) {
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
          : "Identity Mismatch — Different Person Detected";
      const message =
        reason === "multiple_people"
          ? "More than one person was detected in the camera frame. Only the registered student is allowed."
          : "Different person detected — does not match logged-in student. Only the registered student may take this exam.";

      setRecentAlert(`${title}: ${detail}`);
      if (recentAlertTimerRef.current !== null) {
        window.clearTimeout(recentAlertTimerRef.current);
      }
      recentAlertTimerRef.current = window.setTimeout(() => {
        recentAlertTimerRef.current = null;
        setRecentAlert(null);
      }, 5000);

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
      const totalStrikesUsed = Math.max(
        computeMaxStrikesUsed(),
        nextIdentityStrikes
      );

      if (
        nextIdentityStrikes >= effectiveMaxStrikes ||
        totalStrikesUsed >= effectiveMaxStrikes
      ) {
        const finalLog = [...violationLogRef.current];
        const total = totalStrikesUsed;
        shutdownAllResources();
        onMaxStrikesReachedRef.current?.({
          reason: `Exceeded ${effectiveMaxStrikes} identity proctoring violations (${title})`,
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

      await persistViolationResilient({
        attemptId,
        examId,
        studentId,
        studentName,
        type:
          reason === "multiple_people"
            ? "multiple_faces"
            : "identity_mismatch",
        severity:
          nextIdentityStrikes >= effectiveMaxStrikes ? "critical" : "high",
        description:
          reason === "identity_mismatch"
            ? `Different person detected — does not match logged-in student (${detail})`
            : `${title}: ${detail}`,
        snapshotDataUrl: snapshotDataUrl || undefined,
        incrementStrike: true,
        extraAttemptFields: {
          identityStrikes: nextIdentityStrikes,
          strikes: totalStrikesUsed,
        },
      });
    },
    [
      attemptId,
      captureSnapshot,
      computeMaxStrikesUsed,
      effectiveMaxStrikes,
      enabled,
      examId,
      hasAnyOverlayOpen,
      persistViolationResilient,
      shutdownAllResources,
      studentId,
      studentName,
    ]
  );

  const recordLocationViolationStrike = React.useCallback(
    async (params: {
      reason: "background_shift" | "heavy_movement";
      detail: string;
    }) => {
      if (!enabled || maxStrikeTriggeredRef.current) {
        return;
      }

      const now = Date.now();
      if (now - lastLocationStrikeAtRef.current < LOCATION_STRIKE_COOLDOWN_MS) {
        return;
      }
      lastLocationStrikeAtRef.current = now;

      const nextLocationStrikes = locationStrikeCountRef.current + 1;
      locationStrikeCountRef.current = nextLocationStrikes;
      setLocationStrikes(nextLocationStrikes);

      const entry: ViolationLogEntry = {
        type: "ENVIRONMENT_SCENE_CHANGED",
        reason: params.detail,
        timestamp: now,
        strikeNumber: nextLocationStrikes,
      };
      violationLogRef.current = [...violationLogRef.current, entry];
      setViolationLog(violationLogRef.current);
      onLocationStrikeLoggedRef.current?.(nextLocationStrikes);

      const snapshotDataUrl = captureSnapshot();
      const totalStrikesUsed = Math.max(
        computeMaxStrikesUsed(),
        nextLocationStrikes
      );

      if (
        nextLocationStrikes >= effectiveMaxStrikes ||
        totalStrikesUsed >= effectiveMaxStrikes
      ) {
        const finalLog = [...violationLogRef.current];
        shutdownAllResources();
        onMaxStrikesReachedRef.current?.({
          reason: `Exceeded ${effectiveMaxStrikes} location / environment lock violations (${params.detail})`,
          strikes: totalStrikesUsed,
          faceStrikes: faceStrikeCountRef.current,
          audioStrikes: audioStrikeCountRef.current,
          deviceStrikes: deviceStrikeCountRef.current,
          locationStrikes: locationStrikeCountRef.current,
          identityStrikes: identityStrikeCountRef.current,
          violationLog: finalLog,
        });
      } else {
        // Non-blocking red warning banner only (never blocks exam with a blur modal)
        setLocationAlert({
          message: "Changing your exam location is prohibited",
          detail: params.detail,
          reason: params.reason,
          strikeNumber: nextLocationStrikes,
          timestamp: now,
        });
        if (locationAlertTimerRef.current !== null) {
          window.clearTimeout(locationAlertTimerRef.current);
        }
        locationAlertTimerRef.current = window.setTimeout(() => {
          locationAlertTimerRef.current = null;
          setLocationAlert(null);
        }, 12000);

        setRecentAlert(params.detail);
        if (recentAlertTimerRef.current !== null) {
          window.clearTimeout(recentAlertTimerRef.current);
        }
        recentAlertTimerRef.current = window.setTimeout(() => {
          recentAlertTimerRef.current = null;
          setRecentAlert(null);
        }, 6000);
      }

      await persistViolationResilient({
        attemptId,
        examId,
        studentId,
        studentName,
        type: "location_changed",
        severity: "critical",
        description: params.detail,
        snapshotDataUrl: snapshotDataUrl || undefined,
        incrementStrike: true,
        extraAttemptFields: {
          locationStrikes: nextLocationStrikes,
          strikes: totalStrikesUsed,
        },
      });
    },
    [
      attemptId,
      captureSnapshot,
      computeMaxStrikesUsed,
      effectiveMaxStrikes,
      enabled,
      examId,
      persistViolationResilient,
      shutdownAllResources,
      studentId,
      studentName,
    ]
  );

  React.useEffect(() => {
    recordLocationViolationRef.current = recordLocationViolationStrike;
  }, [recordLocationViolationStrike]);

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
  const activeQuestionSignature = activeQuestion
    ? `${activeQuestion.text}\u0000${activeQuestion.options.join("\u0001")}`
    : "";
  React.useEffect(() => {
    activeQuestionRef.current = activeQuestion;
    speechControllerRef.current?.clearBuffer();
    // Only reset the sliding speech buffer when the displayed question/options actually change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeQuestionSignature]);

  // Always keep latest spoken violation callback in a ref so SpeechRecognition.onresult never holds a stale closure
  const recordAudioViolationStrikeRef = React.useRef(recordAudioViolationStrike);
  React.useEffect(() => {
    recordAudioViolationStrikeRef.current = recordAudioViolationStrike;
  }, [recordAudioViolationStrike]);

  const [speechSupported] = React.useState(() =>
    typeof window !== "undefined" ? isSpeechRecognitionSupported() : true
  );

  // 2A. Web Audio API Mic Level Meter & Health Monitor (never triggers strikes on raw noise)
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
        // Disabled: raw room noise / RMS decibel levels must never trigger audio strikes.
      },
    });
    audioControllerRef.current = controller;
    controller.setPaused(hasAnyOverlayOpen());

    return () => {
      audioControllerRef.current = null;
      controller.stop(false);
    };
  }, [audioContext, enabled, hasAnyOverlayOpen, micEpoch, stream]);

  // 2B. Intelligent Spoken-Question & Voice-Assistant Detector (Web Speech API)
  // Mounts once while enabled=true; reads activeQuestionRef & recordAudioViolationStrikeRef live inside onresult.
  React.useEffect(() => {
    if (!enabled) return;

    const speechCtrl = startQuestionAwareSpeechMonitor({
      getActiveQuestion: () => activeQuestionRef.current,
      onStatusChange: (status) => {
        setSpeechGuardStatus(status);
      },
      onQuestionReadAloud: (match) => {
        const now = Date.now();
        if (now - examStartedAtRef.current < SPOKEN_STARTUP_GRACE_MS) return;
        if (now < continueCooldownUntilRef.current) return;
        if (hasAnyOverlayOpen() || maxStrikeTriggeredRef.current) return;
        void recordAudioViolationStrikeRef.current(match);
      },
    });
    speechControllerRef.current = speechCtrl;
    if (hasAnyOverlayOpen()) {
      speechCtrl.pause();
    }

    return () => {
      speechControllerRef.current = null;
      speechCtrl.stop();
    };
  }, [enabled, hasAnyOverlayOpen]);

  // 3. SINGLE UNIFIED STAGGERED SCHEDULER:
  // - FaceLandmarker: every 120ms (~8 FPS)
  // - ObjectDetector: every 600ms (~1.6 FPS), offset to separate frames from FaceLandmarker
  // - Web Audio RMS/speech evaluation: every 120ms (never sharing a frame with heavy WASM)
  React.useEffect(() => {
    if (!enabled) return;

    let cancelled = false;
    let lastFacePerf = -FACE_DETECTION_INTERVAL_MS;
    let lastObjectPerf = -300; // staggered 300ms away from initial FaceLandmarker frame
    let lastAudioPerf = -60;
    let lastFaceMonoMs = 0;
    let lastObjectMonoMs = 0;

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

          // Keep latest normalized face bounding box in a ref for dynamic Location Guard masking
          activeFaceBoxRef.current =
            telemetry.faceCount >= 1 && telemetry.primaryLandmarks
              ? computeFaceBoxFromLandmarks(telemetry.primaryLandmarks)
              : null;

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

          // Step 4B: Continuous 1-Second (1000ms) Face Identity Verification (Anti-Impersonation)
          // Runs every 1000ms against the live webcam video element and compares the live 128-D face
          // descriptor against the logged-in student's enrolled Supabase face_descriptor (Euclidean distance > 0.55 = Mismatch).
          if (telemetry.faceCount === 1 && telemetry.primaryLandmarks) {
            const aspect =
              video.videoHeight > 0
                ? video.videoWidth / video.videoHeight
                : 1.333;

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

            // Lock 3-frame geometry & appearance fallback baselines from the start of the exam
            if (!baselineGeometryLockedRef.current && liveGeom.length > 0) {
              geometrySamplesRef.current.push(liveGeom);
              baselineGeometryRef.current = averageNumericVectors(
                geometrySamplesRef.current
              );
              if (geometrySamplesRef.current.length >= 3) {
                baselineGeometryLockedRef.current = true;
              }
            }

            if (!baselineAppearanceLockedRef.current && liveApp.length > 0) {
              appearanceSamplesRef.current.push(liveApp);
              baselineAppearanceRef.current = averageNumericVectors(
                appearanceSamplesRef.current
              );
              if (appearanceSamplesRef.current.length >= 3) {
                baselineAppearanceLockedRef.current = true;
              }
            }

            if (
              forceImmediateIdentityCheckRef.current ||
              nowMs - lastIdentityCheckAtRef.current >= IDENTITY_CHECK_INTERVAL_MS
            ) {
              lastIdentityCheckAtRef.current = nowMs;
              forceImmediateIdentityCheckRef.current = false;

              const geomSim =
                baselineGeometryRef.current && liveGeom.length > 0
                  ? compareGeometryDescriptors(
                      liveGeom,
                      baselineGeometryRef.current
                    )
                  : 1;
              const appSim =
                baselineAppearanceRef.current && liveApp.length > 0
                  ? compareAppearanceSignatures(
                      liveApp,
                      baselineAppearanceRef.current
                    )
                  : geomSim;
              const visualSim = geomSim * 0.8 + appSim * 0.2;

              if (!faceApiCheckInFlightRef.current) {
                faceApiCheckInFlightRef.current = true;
                void extractFastFaceDescriptor(video)
                  .then((liveDesc) => {
                    if (maxStrikeTriggeredRef.current) return;

                    if (liveDesc && liveDesc.length === 128) {
                      // If account had no stored face_descriptor in Supabase, lock the very first valid 128-D vector and never overwrite it
                      if (
                        !enrolledFaceDescriptorRef.current ||
                        enrolledFaceDescriptorRef.current.length !== 128
                      ) {
                        enrolledFaceDescriptorRef.current = liveDesc;
                        console.info(
                          "[Identity 1s Check] Locked initial 128-D live face descriptor as immutable session baseline."
                        );
                      }

                      const enrolledRef = enrolledFaceDescriptorRef.current;
                      const cmp = compareFaceDescriptors(
                        liveDesc,
                        enrolledRef,
                        IDENTITY_MISMATCH_DISTANCE_THRESHOLD
                      );

                      latestFaceApiMatchRef.current = {
                        ...cmp,
                        anchorUsed: "enrolled",
                        updatedAt: Date.now(),
                      };

                      const isMismatch =
                        cmp.distance > IDENTITY_MISMATCH_DISTANCE_THRESHOLD ||
                        cmp.cosineSimilarity < IDENTITY_COSINE_MIN_THRESHOLD;

                      setLiveIdentityMatchPercent(cmp.similarityPercent);
                      console.info(
                        `[Identity 1s Check] Identity: ${
                          isMismatch ? "Mismatch" : "Verified"
                        } | Euclidean distance=${cmp.distance.toFixed(
                          4
                        )} (threshold <= ${IDENTITY_MISMATCH_DISTANCE_THRESHOLD}) | cosine=${cmp.cosineSimilarity.toFixed(
                          4
                        )} | match=${cmp.similarityPercent}%`
                      );

                      if (isMismatch) {
                        identityVerifiedStreakRef.current = 0;
                        identityMismatchCountRef.current += 1;
                        setIdentityGuardStatus("mismatch");

                        const nowTick = Date.now();
                        const pastStrikeCooldown =
                          nowTick - lastIdentityStrikeLoggedAtRef.current >=
                          IDENTITY_STRIKE_COOLDOWN_MS;

                        if (pastStrikeCooldown) {
                          lastIdentityStrikeLoggedAtRef.current = nowTick;
                          void recordIdentityViolationStrike(
                            "identity_mismatch",
                            `Euclidean distance ${cmp.distance.toFixed(
                              2
                            )} > ${IDENTITY_MISMATCH_DISTANCE_THRESHOLD} (${
                              cmp.similarityPercent
                            }% match to enrolled student)`,
                            true
                          );
                        }
                      } else {
                        identityMismatchCountRef.current = 0;
                        identityVerifiedStreakRef.current += 1;
                        setIdentityGuardStatus("verified");
                      }
                      return;
                    }

                    // Fallback if 128-D extraction returned null on this frame while MediaPipe sees 1 face
                    if (baselineGeometryLockedRef.current) {
                      const fallbackPct = Math.round(visualSim * 100);
                      const isFallbackMismatch =
                        visualSim < IDENTITY_COSINE_MIN_THRESHOLD;
                      setLiveIdentityMatchPercent(fallbackPct);
                      console.info(
                        `[Identity 1s Check] Identity: ${
                          isFallbackMismatch ? "Mismatch" : "Verified"
                        } (MediaPipe geometry fallback) | similarity=${visualSim.toFixed(
                          3
                        )} (threshold >= ${IDENTITY_COSINE_MIN_THRESHOLD})`
                      );

                      if (isFallbackMismatch) {
                        identityMismatchCountRef.current += 1;
                        setIdentityGuardStatus("mismatch");
                        const nowTick = Date.now();
                        if (
                          identityMismatchCountRef.current >= 2 &&
                          nowTick - lastIdentityStrikeLoggedAtRef.current >=
                            IDENTITY_STRIKE_COOLDOWN_MS
                        ) {
                          lastIdentityStrikeLoggedAtRef.current = nowTick;
                          void recordIdentityViolationStrike(
                            "identity_mismatch",
                            `Craniofacial similarity ${fallbackPct}% < 72% threshold`,
                            true
                          );
                        }
                      } else {
                        identityMismatchCountRef.current = 0;
                        setIdentityGuardStatus("verified");
                      }
                    }
                  })
                  .finally(() => {
                    faceApiCheckInFlightRef.current = false;
                  });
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

      // Task C: Web Audio RMS/speech check (120ms, deferred off heavy WASM frames)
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
    videoRef,
  ]);

  // 3B. Dedicated 1-Second (1000ms) Continuous Face Identity Verification Loop
  // Guarantees anti-impersonation checks run every 1000ms against the live webcam feed
  // even when an overlay is open or between MediaPipe frames.
  React.useEffect(() => {
    if (!enabled) return;

    const timerId = window.setInterval(() => {
      if (maxStrikeTriggeredRef.current) return;

      const nowMs = Date.now();
      if (
        !forceImmediateIdentityCheckRef.current &&
        nowMs - lastIdentityCheckAtRef.current < IDENTITY_CHECK_INTERVAL_MS - 80
      ) {
        return;
      }

      const video = videoRef.current;
      if (
        !video ||
        video.readyState < 2 ||
        video.videoWidth <= 0 ||
        video.videoHeight <= 0 ||
        faceApiCheckInFlightRef.current
      ) {
        return;
      }

      lastIdentityCheckAtRef.current = nowMs;
      forceImmediateIdentityCheckRef.current = false;
      faceApiCheckInFlightRef.current = true;

      void extractFastFaceDescriptor(video)
        .then((liveDesc) => {
          if (maxStrikeTriggeredRef.current) return;
          if (!liveDesc || liveDesc.length !== 128) return;

          if (
            !enrolledFaceDescriptorRef.current ||
            enrolledFaceDescriptorRef.current.length !== 128
          ) {
            enrolledFaceDescriptorRef.current = liveDesc;
            console.info(
              "[Identity 1s Check] Locked initial 128-D live face descriptor as immutable session baseline."
            );
          }

          const enrolledRef = enrolledFaceDescriptorRef.current;
          const cmp = compareFaceDescriptors(
            liveDesc,
            enrolledRef,
            IDENTITY_MISMATCH_DISTANCE_THRESHOLD
          );

          latestFaceApiMatchRef.current = {
            ...cmp,
            anchorUsed: "enrolled",
            updatedAt: Date.now(),
          };

          const isMismatch =
            cmp.distance > IDENTITY_MISMATCH_DISTANCE_THRESHOLD ||
            cmp.cosineSimilarity < IDENTITY_COSINE_MIN_THRESHOLD;

          setLiveIdentityMatchPercent(cmp.similarityPercent);
          console.info(
            `[Identity 1s Check] Identity: ${
              isMismatch ? "Mismatch" : "Verified"
            } | Euclidean distance=${cmp.distance.toFixed(
              4
            )} (threshold <= ${IDENTITY_MISMATCH_DISTANCE_THRESHOLD}) | cosine=${cmp.cosineSimilarity.toFixed(
              4
            )} | match=${cmp.similarityPercent}%`
          );

          if (isMismatch) {
            identityVerifiedStreakRef.current = 0;
            identityMismatchCountRef.current += 1;
            setIdentityGuardStatus("mismatch");

            const nowTick = Date.now();
            if (
              nowTick - lastIdentityStrikeLoggedAtRef.current >=
              IDENTITY_STRIKE_COOLDOWN_MS
            ) {
              lastIdentityStrikeLoggedAtRef.current = nowTick;
              void recordIdentityViolationStrike(
                "identity_mismatch",
                `Euclidean distance ${cmp.distance.toFixed(
                  2
                )} > ${IDENTITY_MISMATCH_DISTANCE_THRESHOLD} (${
                  cmp.similarityPercent
                }% match to enrolled student)`,
                true
              );
            }
          } else {
            identityMismatchCountRef.current = 0;
            identityVerifiedStreakRef.current += 1;
            setIdentityGuardStatus("verified");
          }
        })
        .finally(() => {
          faceApiCheckInFlightRef.current = false;
        });
    }, IDENTITY_CHECK_INTERVAL_MS);

    return () => {
      window.clearInterval(timerId);
    };
  }, [enabled, recordIdentityViolationStrike, videoRef]);

  // 4. Step 3 Feature B: Webcam-Only Masked ZNCC Location Guard (No GPS / No Motion API)
  // - Single reusable 64x48 offscreen canvas via ref
  // - Baseline captured 2s after webcam stabilizes; kept anchored for the session
  // - Primary trigger (3000ms): Masked ZNCC < 0.45 for 3 consecutive checks (~9s)
  // - Secondary trigger (1000ms): Frame-to-frame Masked ZNCC < 0.45 for 5 consecutive seconds
  // - Pauses silently when document.hidden === true or video.readyState < 2
  React.useEffect(() => {
    if (!enabled) return;

    let cancelled = false;
    let videoReadySinceMs: number | null = null;
    locationBaselineRef.current = null;
    locationPrevFrameRef.current = null;
    backgroundMismatchStreakRef.current = 0;
    relocationMovementStreakRef.current = 0;

    if (!locationCanvasRef.current && typeof document !== "undefined") {
      const canvas = document.createElement("canvas");
      canvas.width = LOCATION_GRID_WIDTH;
      canvas.height = LOCATION_GRID_HEIGHT;
      locationCanvasRef.current = canvas;
    }

    let calibrationTimerId: number | null = null;

    const tryCaptureBaseline = () => {
      try {
        if (
          cancelled ||
          maxStrikeTriggeredRef.current ||
          locationBaselineRef.current ||
          (typeof document !== "undefined" && document.hidden)
        ) {
          return;
        }

        const video = videoRef.current;
        if (
          !video ||
          video.readyState < 2 ||
          video.videoWidth <= 0 ||
          video.videoHeight <= 0
        ) {
          videoReadySinceMs = null;
          return;
        }

        const nowMs = Date.now();
        if (videoReadySinceMs === null) {
          videoReadySinceMs = nowMs;
          return;
        }

        if (nowMs - videoReadySinceMs < LOCATION_BASELINE_STABILIZE_MS) {
          return;
        }

        const baselineFrame = captureGrayscaleLocationFrame(
          video,
          locationCanvasRef.current,
          LOCATION_GRID_WIDTH,
          LOCATION_GRID_HEIGHT
        );
        if (!baselineFrame) return;

        locationBaselineRef.current = baselineFrame;
        locationPrevFrameRef.current = baselineFrame;
        setLocationStatus("locked");

        if (calibrationTimerId !== null) {
          window.clearInterval(calibrationTimerId);
          calibrationTimerId = null;
        }
      } catch {
        // Silently skip frame errors so exam flow is never interrupted
      }
    };

    calibrationTimerId = window.setInterval(tryCaptureBaseline, 500);

    // Primary trigger: compare masked background against original baseline every 3000ms
    const backgroundIntervalId = window.setInterval(() => {
      try {
        if (
          cancelled ||
          maxStrikeTriggeredRef.current ||
          (typeof document !== "undefined" && document.hidden)
        ) {
          return;
        }

        const baseline = locationBaselineRef.current;
        const video = videoRef.current;
        if (
          !baseline ||
          !video ||
          video.readyState < 2 ||
          video.videoWidth <= 0 ||
          video.videoHeight <= 0
        ) {
          return;
        }

        if (hasAnyOverlayOpen() || Date.now() < continueCooldownUntilRef.current) {
          backgroundMismatchStreakRef.current = 0;
          return;
        }

        const currentFrame = captureGrayscaleLocationFrame(
          video,
          locationCanvasRef.current,
          LOCATION_GRID_WIDTH,
          LOCATION_GRID_HEIGHT
        );
        if (!currentFrame) return;

        const zncc = computeMaskedZncc(
          baseline,
          currentFrame,
          activeFaceBoxRef.current,
          LOCATION_GRID_WIDTH,
          LOCATION_GRID_HEIGHT
        );

        if (zncc < LOCATION_ZNCC_THRESHOLD) {
          backgroundMismatchStreakRef.current += 1;
          if (
            backgroundMismatchStreakRef.current >=
            LOCATION_BG_CONSECUTIVE_REQUIRED
          ) {
            backgroundMismatchStreakRef.current = 0;
            void recordLocationViolationRef.current?.({
              reason: "background_shift",
              detail:
                "Exam background/location changed significantly from initial setup",
            });
          }
        } else {
          backgroundMismatchStreakRef.current = 0;
        }
      } catch {
        // Never crash exam on canvas/frame processing errors
      }
    }, LOCATION_BG_CHECK_INTERVAL_MS);

    // Secondary trigger: compare frame-to-frame every 1000ms (ignores jitter >= 0.45 / 0.55)
    const relocationIntervalId = window.setInterval(() => {
      try {
        if (
          cancelled ||
          maxStrikeTriggeredRef.current ||
          (typeof document !== "undefined" && document.hidden)
        ) {
          return;
        }

        const video = videoRef.current;
        if (
          !locationBaselineRef.current ||
          !video ||
          video.readyState < 2 ||
          video.videoWidth <= 0 ||
          video.videoHeight <= 0
        ) {
          return;
        }

        const currentFrame = captureGrayscaleLocationFrame(
          video,
          locationCanvasRef.current,
          LOCATION_GRID_WIDTH,
          LOCATION_GRID_HEIGHT
        );
        if (!currentFrame) return;

        if (hasAnyOverlayOpen() || Date.now() < continueCooldownUntilRef.current) {
          relocationMovementStreakRef.current = 0;
          locationPrevFrameRef.current = currentFrame;
          return;
        }

        const prevFrame = locationPrevFrameRef.current;
        locationPrevFrameRef.current = currentFrame;
        if (!prevFrame) return;

        const frameZncc = computeMaskedZncc(
          prevFrame,
          currentFrame,
          activeFaceBoxRef.current,
          LOCATION_GRID_WIDTH,
          LOCATION_GRID_HEIGHT
        );

        if (frameZncc < LOCATION_ZNCC_THRESHOLD) {
          relocationMovementStreakRef.current += 1;
          if (
            relocationMovementStreakRef.current >=
            LOCATION_RELOCATION_CONSECUTIVE_REQUIRED
          ) {
            relocationMovementStreakRef.current = 0;
            void recordLocationViolationRef.current?.({
              reason: "heavy_movement",
              detail:
                "Excessive sustained movement detected — student appears to be relocating",
            });
          }
        } else {
          relocationMovementStreakRef.current = 0;
        }
      } catch {
        // Never crash exam on canvas/frame processing errors
      }
    }, LOCATION_RELOCATION_INTERVAL_MS);

    const stopWatchers = () => {
      if (calibrationTimerId !== null) {
        window.clearInterval(calibrationTimerId);
        calibrationTimerId = null;
      }
      window.clearInterval(backgroundIntervalId);
      window.clearInterval(relocationIntervalId);
      if (locationCanvasRef.current) {
        locationCanvasRef.current.width = 0;
        locationCanvasRef.current.height = 0;
        locationCanvasRef.current = null;
      }
      locationBaselineRef.current = null;
      locationPrevFrameRef.current = null;
    };
    stopLocationWatchersRef.current = stopWatchers;

    return () => {
      cancelled = true;
      stopWatchers();
      stopLocationWatchersRef.current = null;
    };
  }, [enabled, hasAnyOverlayOpen, videoRef]);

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
    backgroundMismatchStreakRef.current = 0;
    relocationMovementStreakRef.current = 0;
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

  const dismissSpokenAlert = React.useCallback(() => {
    if (spokenAlertTimerRef.current !== null) {
      window.clearTimeout(spokenAlertTimerRef.current);
      spokenAlertTimerRef.current = null;
    }
    setSpokenAlert(null);
  }, []);

  const dismissLocationAlert = React.useCallback(() => {
    if (locationAlertTimerRef.current !== null) {
      window.clearTimeout(locationAlertTimerRef.current);
      locationAlertTimerRef.current = null;
    }
    setLocationAlert(null);
  }, []);

  return {
    visionStatus,
    visionError,
    deviceDetectorStatus,
    deviceDetectorError,
    locationStatus,
    locationAlert,
    dismissLocationAlert,
    modelsLoading,
    modelStatus,
    fallbackNotices,
    gazeTelemetry,
    subscribeMicLevel,
    micStatus,
    micWarning,
    audioCalibrating,
    speechSupported,
    speechGuardStatus,
    spokenAlert,
    dismissSpokenAlert,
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
    identityOverlay,
    browserOverlay,
    isBlurred: Boolean(
      faceOverlay ||
        audioOverlay ||
        deviceOverlay ||
        identityOverlay ||
        browserOverlay
    ),
    violationLog,
    recentAlert,
    continueFromFaceViolation,
    continueFromAudioViolation,
    continueFromDeviceViolation,
    continueFromIdentityViolation,
    dismissBrowserOverlay,
    reEnableMicrophone,
    shutdownAllResources,
  };
}
