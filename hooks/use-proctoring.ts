"use client";

import * as React from "react";
import type { FaceLandmarker, ObjectDetector } from "@mediapipe/tasks-vision";
import { recordViolation, sanitizeForFirestore } from "@/lib/firebase-db";
import { doc, updateDoc } from "firebase/firestore";
import { getFirebaseDb } from "@/lib/firebase";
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
  createDeviceConsecutiveTracker,
  detectProhibitedObjects,
  DEVICE_SCAN_INTERVAL_MS,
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
  onFaceStrikeLogged?: (nextFaceStrikes: number, code: Step1ViolationCode) => void;
  onAudioStrikeLogged?: (nextAudioStrikes: number) => void;
  onDeviceStrikeLogged?: (nextDeviceStrikes: number) => void;
  onLocationStrikeLogged?: (nextLocationStrikes: number) => void;
  onMaxStrikesReached?: (payload: MaxStrikesTerminationPayload) => void;
}

const DETECTION_INTERVAL_MS = 100; // ~10 FPS face check
const VIOLATION_CONTINUOUS_MS = 1000; // 1.0s sustained face violation
const CONSECUTIVE_OK_RESET_FRAMES = 2; // 2 consecutive valid centered frames
const CONTINUE_COOLDOWN_MS = 2000; // 2.0s cooldown after clicking Continue Exam
const FULLSCREEN_STARTUP_GRACE_MS = 2500; // 2.5s startup grace for fullscreen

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
    initialBaselineLocation = null,
    initialLocationDenied = false,
    videoRef,
    initialFaceStrikes = 0,
    initialAudioStrikes = 0,
    initialDeviceStrikes = 0,
    initialLocationStrikes = 0,
    onFaceStrikeLogged,
    onAudioStrikeLogged,
    onDeviceStrikeLogged,
    onLocationStrikeLogged,
    onMaxStrikesReached,
  } = options;

  const effectiveMaxStrikes = maxStrikes > 0 ? maxStrikes : 3;

  // Step 1 Face model state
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

  // Step 2 Mic & Audio proctoring state
  const [micLevel, setMicLevel] = React.useState(0);
  const [micStatus, setMicStatus] = React.useState<MicStreamStatus>("active");
  const [micWarning, setMicWarning] = React.useState<string | null>(null);
  const [audioCalibrating, setAudioCalibrating] = React.useState(true);
  const [micEpoch, setMicEpoch] = React.useState(0);

  // Step 3 Feature A: Device Detector state
  const [deviceDetectorStatus, setDeviceDetectorStatus] =
    React.useState<VisionEngineStatus>("loading");
  const [deviceDetectorError, setDeviceDetectorError] = React.useState<
    string | null
  >(null);

  // Step 3 Feature B: Dual Location Lock state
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

  const [faceOverlay, setFaceOverlay] =
    React.useState<FaceViolationOverlayState | null>(null);
  const [audioOverlay, setAudioOverlay] =
    React.useState<AudioViolationOverlayState | null>(null);
  const [deviceOverlay, setDeviceOverlay] =
    React.useState<DeviceViolationOverlayState | null>(null);
  const [locationOverlay, setLocationOverlay] =
    React.useState<LocationViolationOverlayState | null>(null);
  const [browserOverlay, setBrowserOverlay] =
    React.useState<BrowserOverlayState | null>(null);

  const [violationLog, setViolationLog] = React.useState<ViolationLogEntry[]>(
    []
  );
  const [recentAlert, setRecentAlert] = React.useState<string | null>(null);

  // Synchronous strike refs
  const faceStrikeCountRef = React.useRef(initialFaceStrikes);
  const audioStrikeCountRef = React.useRef(initialAudioStrikes);
  const deviceStrikeCountRef = React.useRef(initialDeviceStrikes);
  const locationStrikeCountRef = React.useRef(initialLocationStrikes);
  const violationLogRef = React.useRef<ViolationLogEntry[]>([]);
  const cooldownMapRef = React.useRef<Record<string, number>>({});
  const examStartedAtRef = React.useRef<number>(0);
  const lastFocusViolationAtRef = React.useRef<number>(0);

  // Face / shared transient gating refs
  const violationStartTimeRef = React.useRef<number | null>(null);
  const consecutiveOkFramesRef = React.useRef<number>(0);
  const continueCooldownUntilRef = React.useRef<number>(0);
  const maxStrikeTriggeredRef = React.useRef(false);

  // Step 3 refs
  const deviceTrackerRef = React.useRef(createDeviceConsecutiveTracker());
  const baselineLocationRef = React.useRef<BaselineLocation | null>(
    initialBaselineLocation
  );
  const gpsTrackerRef = React.useRef(createGpsTrackerState());
  const sceneLockRef = React.useRef(createSceneLockState(0));
  const sceneStartedWithValidVideoRef = React.useRef(false);

  // Hardware / model refs
  const landmarkerRef = React.useRef<FaceLandmarker | null>(null);
  const objectDetectorRef = React.useRef<ObjectDetector | null>(null);
  const audioControllerRef = React.useRef<AudioMonitorController | null>(null);
  const stopLocationWatchersRef = React.useRef<(() => void) | null>(null);

  // Overlay refs (prevent stale closures inside rAF/setInterval/watchPosition)
  const faceOverlayRef = React.useRef<FaceViolationOverlayState | null>(null);
  const audioOverlayRef = React.useRef<AudioViolationOverlayState | null>(null);
  const deviceOverlayRef = React.useRef<DeviceViolationOverlayState | null>(null);
  const locationOverlayRef =
    React.useRef<LocationViolationOverlayState | null>(null);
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
    if (initialBaselineLocation && !baselineLocationRef.current) {
      baselineLocationRef.current = initialBaselineLocation;
    }
  }, [initialBaselineLocation]);

  React.useEffect(() => {
    faceOverlayRef.current = faceOverlay;
  }, [faceOverlay]);
  React.useEffect(() => {
    audioOverlayRef.current = audioOverlay;
  }, [audioOverlay]);
  React.useEffect(() => {
    deviceOverlayRef.current = deviceOverlay;
  }, [deviceOverlay]);
  React.useEffect(() => {
    locationOverlayRef.current = locationOverlay;
  }, [locationOverlay]);
  React.useEffect(() => {
    browserOverlayRef.current = browserOverlay;
  }, [browserOverlay]);

  const hasAnyOverlayOpen = React.useCallback(() => {
    return Boolean(
      faceOverlayRef.current ||
        audioOverlayRef.current ||
        deviceOverlayRef.current ||
        locationOverlayRef.current ||
        browserOverlayRef.current
    );
  }, []);

  // Pause audio monitoring whenever any violation overlay is open
  React.useEffect(() => {
    audioControllerRef.current?.setPaused(
      Boolean(
        faceOverlay ||
          audioOverlay ||
          deviceOverlay ||
          locationOverlay ||
          browserOverlay
      )
    );
  }, [audioOverlay, browserOverlay, deviceOverlay, faceOverlay, locationOverlay]);

  React.useEffect(() => {
    if (enabled) {
      examStartedAtRef.current = Date.now();
    }
  }, [enabled]);

  const clearAllOverlaysAndMonitors = React.useCallback(() => {
    maxStrikeTriggeredRef.current = true;
    audioControllerRef.current?.stop();
    stopLocationWatchersRef.current?.();
    faceOverlayRef.current = null;
    audioOverlayRef.current = null;
    deviceOverlayRef.current = null;
    locationOverlayRef.current = null;
    browserOverlayRef.current = null;
    setFaceOverlay(null);
    setAudioOverlay(null);
    setDeviceOverlay(null);
    setLocationOverlay(null);
    setBrowserOverlay(null);
  }, []);

  const captureSnapshot = React.useCallback(() => {
    if (
      videoRef.current &&
      videoRef.current.readyState >= 2 &&
      videoRef.current.videoWidth > 0
    ) {
      return captureVideoFrameDataUrl(videoRef.current, 360, 0.68);
    }
    return null;
  }, [videoRef]);

  const computeMaxStrikesUsed = React.useCallback(() => {
    return Math.max(
      faceStrikeCountRef.current,
      audioStrikeCountRef.current,
      deviceStrikeCountRef.current,
      locationStrikeCountRef.current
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
      window.setTimeout(() => setRecentAlert(null), 5000);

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
        clearAllOverlaysAndMonitors();
        onMaxStrikesReachedRef.current?.({
          reason: `Exceeded ${effectiveMaxStrikes} face proctoring violations (Face out of frame / Head turned)`,
          strikes: computeMaxStrikesUsed(),
          faceStrikes: faceStrikeCountRef.current,
          audioStrikes: audioStrikeCountRef.current,
          deviceStrikes: deviceStrikeCountRef.current,
          locationStrikes: locationStrikeCountRef.current,
          violationLog: [...violationLogRef.current],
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
      clearAllOverlaysAndMonitors,
      computeMaxStrikesUsed,
      effectiveMaxStrikes,
      enabled,
      examId,
      hasAnyOverlayOpen,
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
        clearAllOverlaysAndMonitors();
        onMaxStrikesReachedRef.current?.({
          reason: `Exceeded ${effectiveMaxStrikes} audio/microphone proctoring violations`,
          strikes: computeMaxStrikesUsed(),
          faceStrikes: faceStrikeCountRef.current,
          audioStrikes: audioStrikeCountRef.current,
          deviceStrikes: deviceStrikeCountRef.current,
          locationStrikes: locationStrikeCountRef.current,
          violationLog: [...violationLogRef.current],
        });
      } else {
        const nextOverlay: AudioViolationOverlayState = {
          strikeNumber: nextAudioStrikes,
          maxStrikes: effectiveMaxStrikes,
          title: "Audio Proctoring Violation",
          message:
            "Talking or sustained background voice was detected. Please remain silent during the exam.",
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
      clearAllOverlaysAndMonitors,
      computeMaxStrikesUsed,
      effectiveMaxStrikes,
      enabled,
      examId,
      hasAnyOverlayOpen,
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
        clearAllOverlaysAndMonitors();
        onMaxStrikesReachedRef.current?.({
          reason: `Exceeded ${effectiveMaxStrikes} unauthorized device violations (${device.label} detected)`,
          strikes: computeMaxStrikesUsed(),
          faceStrikes: faceStrikeCountRef.current,
          audioStrikes: audioStrikeCountRef.current,
          deviceStrikes: deviceStrikeCountRef.current,
          locationStrikes: locationStrikeCountRef.current,
          violationLog: [...violationLogRef.current],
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
      clearAllOverlaysAndMonitors,
      computeMaxStrikesUsed,
      effectiveMaxStrikes,
      enabled,
      examId,
      hasAnyOverlayOpen,
      studentId,
      studentName,
    ]
  );

  // Step 3 Feature B: Record Location / Scene Change violation strike (0..3)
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
        clearAllOverlaysAndMonitors();
        onMaxStrikesReachedRef.current?.({
          reason: `Exceeded ${effectiveMaxStrikes} location / environment lock violations (${params.detail})`,
          strikes: computeMaxStrikesUsed(),
          faceStrikes: faceStrikeCountRef.current,
          audioStrikes: audioStrikeCountRef.current,
          deviceStrikes: deviceStrikeCountRef.current,
          locationStrikes: locationStrikeCountRef.current,
          violationLog: [...violationLogRef.current],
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
      clearAllOverlaysAndMonitors,
      computeMaxStrikesUsed,
      effectiveMaxStrikes,
      enabled,
      examId,
      hasAnyOverlayOpen,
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
      setDeviceDetectorStatus("loading");
      setDeviceDetectorError(null);
      try {
        const detector = await loadObjectDetector();
        if (!active) return;
        objectDetectorRef.current = detector;
        setDeviceDetectorStatus("active");
      } catch (err) {
        if (!active) return;
        const msg =
          err instanceof Error
            ? err.message
            : "Unable to load MediaPipe ObjectDetector model.";
        console.warn("MediaPipe ObjectDetector load error:", msg);
        setDeviceDetectorStatus("error");
        setDeviceDetectorError(msg);
        setFallbackNotices((prev) =>
          prev.includes("Device AI scanner unavailable")
            ? prev
            : [...prev, "Device AI scanner unavailable"]
        );
      }
    })();

    return () => {
      active = false;
    };
  }, [enabled]);

  // 2. Step 2 Web Audio API Continuous Mic Monitor
  React.useEffect(() => {
    if (!enabled || !stream) return;
    const controller = startVoiceActivityMonitor({
      stream,
      existingAudioContext: audioContext,
      onVolumeChange: (level) => setMicLevel(level),
      onCalibrationChange: (cal) => setAudioCalibrating(cal),
      onMicStatusChange: (status, reason) => {
        setMicStatus(status);
        setMicWarning(
          status === "active" ? null : (reason ?? "Microphone unavailable.")
        );
      },
      onSustainedSpeech: (details) => {
        void recordAudioViolationStrike(details);
      },
    });
    audioControllerRef.current = controller;
    controller.setPaused(hasAnyOverlayOpen());

    return () => {
      audioControllerRef.current = null;
      controller.stop();
    };
  }, [
    audioContext,
    enabled,
    hasAnyOverlayOpen,
    micEpoch,
    recordAudioViolationStrike,
    stream,
  ]);

  // 3. Step 1 Continuous ~10 FPS Face & Cheek-Turn Detection Loop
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

        if (hasAnyOverlayOpen() || Date.now() < continueCooldownUntilRef.current) {
          violationStartTimeRef.current = null;
          consecutiveOkFramesRef.current = 0;
          rafId = window.requestAnimationFrame(step);
          return;
        }

        const nowMs = Date.now();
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
  }, [
    enabled,
    hasAnyOverlayOpen,
    recordFaceViolationStrike,
    videoRef,
    visionStatus,
  ]);

  // 4. Step 3 Feature A: Throttled 500ms (~2 FPS) MediaPipe ObjectDetector Scan
  React.useEffect(() => {
    if (!enabled || deviceDetectorStatus !== "active") return;
    let cancelled = false;
    let lastDeviceTs = 0;
    deviceTrackerRef.current = createDeviceConsecutiveTracker();

    const timerId = window.setInterval(() => {
      if (cancelled || maxStrikeTriggeredRef.current) return;

      if (hasAnyOverlayOpen() || Date.now() < continueCooldownUntilRef.current) {
        deviceTrackerRef.current = createDeviceConsecutiveTracker();
        return;
      }

      const detector = objectDetectorRef.current;
      const video = videoRef.current;
      if (
        !detector ||
        !video ||
        video.readyState < 2 ||
        video.videoWidth === 0 ||
        video.videoHeight === 0
      ) {
        return;
      }

      const nowPerf = Math.round(performance.now());
      const monotonicMs = Math.max(lastDeviceTs + 1, nowPerf);
      lastDeviceTs = monotonicMs;

      try {
        const scanResult = detectProhibitedObjects(detector, video, monotonicMs);
        const step = stepDeviceConsecutiveTracker(
          deviceTrackerRef.current,
          scanResult
        );
        if (step.triggered && step.device) {
          deviceTrackerRef.current = createDeviceConsecutiveTracker();
          void recordDeviceViolationStrike(step.device);
        }
      } catch (err) {
        console.warn("MediaPipe ObjectDetector scan error:", err);
      }
    }, DEVICE_SCAN_INTERVAL_MS);

    return () => {
      cancelled = true;
      window.clearInterval(timerId);
    };
  }, [
    deviceDetectorStatus,
    enabled,
    hasAnyOverlayOpen,
    recordDeviceViolationStrike,
    videoRef,
  ]);

  // 5. Step 3 Feature B: Dual Location Lock (GPS Geofence + 32x24 Outer-Border Scene Check)
  React.useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let watchId: number | null = null;
    let gpsPollId: number | null = null;
    let sceneTimerId: number | null = null;
    let permStatusObj: PermissionStatus | null = null;

    gpsTrackerRef.current = createGpsTrackerState();
    sceneStartedWithValidVideoRef.current = false;
    sceneLockRef.current = createSceneLockState(Date.now());
    const offscreenCanvas =
      typeof document !== "undefined" ? document.createElement("canvas") : null;

    const persistBaselineToAttempt = (loc: BaselineLocation) => {
      try {
        const db = getFirebaseDb();
        updateDoc(
          doc(db, "attempts", attemptId),
          sanitizeForFirestore({ baselineLocation: loc })
        ).catch(() => {});
      } catch {
        // Non-blocking best-effort metadata update
      }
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

      const step = stepGpsConsecutiveCheck(
        gpsTrackerRef.current,
        baselineLocationRef.current,
        reading
      );
      gpsTrackerRef.current = step.nextState;

      if (step.triggered) {
        gpsTrackerRef.current.consecutiveOutOfBounds = 0;
        void recordLocationViolationStrike({
          source: "gps",
          detail: `GPS moved ${Math.round(step.distanceMeters)}m from baseline (allowed ${Math.round(step.allowedMeters)}m radius)`,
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
      if (sceneTimerId !== null) {
        window.clearInterval(sceneTimerId);
        sceneTimerId = null;
      }
      if (permStatusObj) {
        permStatusObj.onchange = null;
      }
    };
    stopLocationWatchersRef.current = stopWatchers;

    // Layer 1: GPS Geofence startup + watchPosition + 15s fallback poll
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

      // Watch permission revocation mid-exam (wrapped safely for Safari)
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

    // Layer 2: Room / Background Visual Lock (32x24 outer-border snapshot every 1.5s)
    sceneTimerId = window.setInterval(() => {
      if (cancelled || maxStrikeTriggeredRef.current) return;

      const video = videoRef.current;
      if (
        !video ||
        video.readyState < 2 ||
        video.videoWidth === 0 ||
        video.videoHeight === 0
      ) {
        return;
      }

      const nowMs = Date.now();
      if (!sceneStartedWithValidVideoRef.current) {
        sceneStartedWithValidVideoRef.current = true;
        sceneLockRef.current = createSceneLockState(nowMs);
      }

      if (hasAnyOverlayOpen() || nowMs < continueCooldownUntilRef.current) {
        resetSceneMismatchWindow(sceneLockRef.current);
        return;
      }

      const frame = captureGrayscaleSceneFrame(video, offscreenCanvas);
      if (!frame) return;

      const evalRes = evaluateSceneSample(sceneLockRef.current, frame, nowMs);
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
    }, SCENE_POLL_INTERVAL_MS);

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
    videoRef,
  ]);

  // 6. Fullscreen & Browser Lockdown with 2.5s Startup Grace Period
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

  const applySharedContinueReset = React.useCallback(() => {
    violationStartTimeRef.current = null;
    consecutiveOkFramesRef.current = 0;
    deviceTrackerRef.current = createDeviceConsecutiveTracker();
    gpsTrackerRef.current.consecutiveOutOfBounds = 0;
    resetSceneMismatchWindow(sceneLockRef.current);
    continueCooldownUntilRef.current = Date.now() + CONTINUE_COOLDOWN_MS;
    audioControllerRef.current?.applyCooldown(CONTINUE_COOLDOWN_MS);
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
    micLevel,
    micStatus,
    micWarning,
    audioCalibrating,
    faceStrikes: Math.max(initialFaceStrikes, faceStrikes),
    audioStrikes: Math.max(initialAudioStrikes, audioStrikes),
    deviceStrikes: Math.max(initialDeviceStrikes, deviceStrikes),
    locationStrikes: Math.max(initialLocationStrikes, locationStrikes),
    faceOverlay,
    audioOverlay,
    deviceOverlay,
    locationOverlay,
    browserOverlay,
    isBlurred: Boolean(
      faceOverlay ||
        audioOverlay ||
        deviceOverlay ||
        locationOverlay ||
        browserOverlay
    ),
    violationLog,
    recentAlert,
    continueFromFaceViolation,
    continueFromAudioViolation,
    continueFromDeviceViolation,
    continueFromLocationViolation,
    dismissBrowserOverlay,
    retryLocationPermission,
    reEnableMicrophone,
  };
}
