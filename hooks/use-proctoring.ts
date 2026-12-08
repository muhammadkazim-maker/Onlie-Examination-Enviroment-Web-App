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
  captureMobileThreeSecondWhisperClip,
  MOBILE_AUDIO_CLIP_COOLDOWN_MS,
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
  computeFaceAppearanceSignature,
  computeMediaPipeGeometryDescriptor,
  loadHeadGazeTracker,
  type GazeTelemetry,
  type Step1ViolationCode,
} from "@/lib/proctoring/head-gaze-tracker";
import {
  areLocationFramesStable,
  averageLocationFrames,
  captureLocationFrame,
  computeFaceBoxFromLandmarks,
  evaluateThreeZoneBackground,
  LOCATION_BASELINE_MAX_WAIT_MS,
  LOCATION_BASELINE_SAMPLE_INTERVAL_MS,
  LOCATION_BASELINE_STABLE_FRAMES_REQUIRED,
  LOCATION_BG_CHECK_INTERVAL_MS,
  LOCATION_BG_CONSECUTIVE_REQUIRED,
  LOCATION_BG_WARNING_CONSECUTIVE_REQUIRED,
  LOCATION_GRID_HEIGHT,
  LOCATION_GRID_WIDTH,
  LOCATION_STAGGER_OFFSET_MS,
  LOCATION_STRIKE_COOLDOWN_MS,
  type FaceBoundingBox,
  type LocationFrameData,
} from "@/lib/proctoring/location-monitor";
import {
  isMobileBrowser,
  requestMicrophoneStream,
} from "@/lib/proctoring/media";
import {
  isSpeechRecognitionSupported,
  precomputeActiveQuestionDictionary,
  startQuestionAwareSpeechMonitor,
  type SpeechGuardStatus,
  type SpeechMatchReason,
  type SpeechMatchResult,
  type SpeechMonitorController,
} from "@/lib/proctoring/speech-monitor";
import {
  closeObjectDetector,
  createDeviceConsecutiveTracker,
  createPhoneGuardTracker,
  DEVICE_VERIFY_COOLDOWN_MS,
  disposePhoneGuardTracker,
  evaluateStage1ElectronicCandidateFrame,
  getActiveObjectDetector,
  loadObjectDetector,
  PHONE_SCAN_INTERVAL_MS,
  PHONE_STAGGER_OFFSET_MS,
  PHONE_STRIKE_COOLDOWN_MS,
  resetDeviceCandidateStreak,
  suppressNonElectronicBox,
  type PhoneGuardTracker,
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
  reason?: SpeechMatchReason;
}

export interface SpokenViolationAlertState {
  message: string;
  matchedPhrase: string;
  spokenToken: string;
  matchLayer: string | null;
  matchedWords: string[];
  reason: SpeechMatchReason;
  strikeNumber: number;
  timestamp: number;
  questionSignature: string;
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
  strikeNumber: number;
  timestamp: number;
}

export interface ScreenShieldAlertState {
  type:
    | "screenshot_attempt"
    | "mobile_phone_detected"
    | "electronic_device_detected"
    | "tampering_detected"
    | "shortcut_blocked";
  message: string;
  detail: string;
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

export interface PreWarningAlertState {
  category:
    | "gaze_away"
    | "no_face"
    | "multiple_faces"
    | "face_mismatch"
    | "mobile_phone"
    | "location_shift"
    | "window_blur"
    | "tab_switch";
  message: string;
}

const FACE_DETECTION_INTERVAL_MS = 120; // ~8 FPS
const GAZE_AWAY_WARNING_MS = 2500; // Stage-1 yellow warning at 2.5s of sharp off-screen gaze
const GAZE_AWAY_CONTINUOUS_MS = 5000; // Stage-2 strike after 5.0s continuous sharp off-screen gaze
const NO_FACE_WARNING_MS = 2500; // Stage-1 yellow warning at 2.5s of missing face
const NO_FACE_CONTINUOUS_MS = 6000; // Stage-2 strike after 6.0s continuous missing face
const MULTI_PERSON_WARNING_MS = 1500; // Stage-1 yellow warning at 1.5s of 2+ significant faces
const MULTI_PERSON_CONTINUOUS_MS = 3000; // Stage-2 strike after 3.0s continuous 2+ significant faces
const MULTI_PERSON_RESET_FRAMES = 2; // 2 consecutive single-face frames reset multi-person timer
const TAB_SWITCH_GRACE_MS = 2000; // 2.0s grace period before logging tab_switch
const WINDOW_BLUR_GRACE_MS = 3500; // 3.5s grace period before logging lost_focus on window.blur
const IDENTITY_CHECK_INTERVAL_MS = 1000; // 1000ms (1 second) frontal identity verification interval
const IDENTITY_STAGGER_OFFSET_MS = 350; // Staggered +350ms off FaceLandmarker/Location Guard ticks
const IDENTITY_MISMATCH_DISTANCE_THRESHOLD = 0.56; // Adaptive baseline tolerance for glasses/lighting shifts
const IDENTITY_COSINE_MIN_THRESHOLD = 0.69; // Adaptive cosine threshold for warm/cool room lighting
const IDENTITY_ROLLING_WINDOW_SIZE = 5; // Rolling window of last 5 valid frontal checks (~5s)
const IDENTITY_ROLLING_MISMATCH_REQUIRED = 4; // Require >= 4 out of 5 valid frontal checks below threshold
const PER_VIOLATION_STRIKE_COOLDOWN_MS = 25_000; // 25s per-violation-type cooldown (20-30s range)
const SCREEN_SHIELD_COOLDOWN_MS = 15_000; // 15s cooldown for screenshot / print / tampering strikes
const AUDIO_STRIKE_COOLDOWN_MS = 6_000; // Responsive 6-second cooldown between spoken context-word strikes (resets on question change)
const SPOKEN_STARTUP_GRACE_MS = 1500; // Brief 1.5s startup settle for speech recognition
const CONSECUTIVE_OK_RESET_FRAMES = 1; // Immediate reset when student returns to normal posture
const CONTINUE_COOLDOWN_MS = 2500; // 2.5s cooldown after clicking Continue Exam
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
    React.useState<SpeechGuardStatus>(() => {
      if (typeof window === "undefined") return "starting";
      if (isMobileBrowser() || !isSpeechRecognitionSupported()) {
        return "mic_active_fallback";
      }
      return "starting";
    });
  const isAiAudioFallbackActiveRef = React.useRef<boolean>(
    typeof window !== "undefined"
      ? isMobileBrowser() || !isSpeechRecognitionSupported()
      : false
  );
  const [spokenAlert, setSpokenAlert] =
    React.useState<SpokenViolationAlertState | null>(null);
  const spokenAlertTimerRef = React.useRef<number | null>(null);
  const lastSpokenStrikeAtRef = React.useRef<number>(0);
  const activeQuestionRef = React.useRef(activeQuestion);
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

  // Layer 1-4: Screen Shield, Instant Blackout Curtain DOM Ref, Fullscreen & Phone/Capture Alert State
  const blackoutRef = React.useRef<HTMLDivElement | null>(null);
  const blackoutClearTimerRef = React.useRef<number | null>(null);
  const blackoutHoldWhileBlurredRef = React.useRef(false);
  const isInternalOverlayUpdateRef = React.useRef(false);
  const isBlackoutActiveRef = React.useRef(false);
  const isMetaDownRef = React.useRef(false);
  const isShiftDownRef = React.useRef(false);
  const metaShiftSimultaneousAtRef = React.useRef<number>(0);
  const isDefensiveMetaShiftBlackoutRef = React.useRef(false);
  const phoneTrackerRef = React.useRef<PhoneGuardTracker | null>(null);
  const isPhoneCheckBusyRef = React.useRef(false);
  const isVerifyInFlightRef = React.useRef(false);
  const lastDeviceVerifyAtRef = React.useRef<number>(0);
  const deviceVerifyAbortRef = React.useRef<AbortController | null>(null);
  const isAudioCheckInFlightRef = React.useRef(false);
  const lastMobileAudioClipAtRef = React.useRef<number>(0);
  const mobileAudioAbortRef = React.useRef<AbortController | null>(null);
  const [screenShieldAlert, setScreenShieldAlert] =
    React.useState<ScreenShieldAlertState | null>(null);
  const screenShieldAlertTimerRef = React.useRef<number | null>(null);
  const [isFullscreenExited, setIsFullscreenExited] = React.useState(false);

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
  const [identityGuardStatus, setIdentityGuardStatus] =
    React.useState<IdentityGuardStatus>("verified");
  const identityMatchPercentRef = React.useRef<number>(100);
  const identityMatchListenersRef = React.useRef<Set<(pct: number) => void>>(
    new Set()
  );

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
  const [yellowPreWarning, setYellowPreWarning] =
    React.useState<PreWarningAlertState | null>(null);
  const activePreWarningsRef = React.useRef<
    Partial<Record<PreWarningAlertState["category"], string>>
  >({});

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
  const sessionFaceDescriptorRef = React.useRef<number[] | null>(null);
  const sessionFaceSamplesRef = React.useRef<number[][]>([]);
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
  const strikeCooldownByTypeRef = React.useRef<Record<string, number>>({});
  const examStartedAtRef = React.useRef<number>(0);
  const lastFocusViolationAtRef = React.useRef<number>(0);
  const recentAlertTimerRef = React.useRef<number | null>(null);
  const tabSwitchGraceTimerRef = React.useRef<number | null>(null);
  const windowBlurGraceTimerRef = React.useRef<number | null>(null);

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
  const activeFaceViolationModeRef = React.useRef<"no_face" | "head_turn" | null>(
    null
  );
  const consecutiveOkFramesRef = React.useRef<number>(0);
  const continueCooldownUntilRef = React.useRef<number>(0);
  const maxStrikeTriggeredRef = React.useRef(false);

  // Reusable offscreen canvases (allocated once, never inside loops)
  const locationCanvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const snapshotCanvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const appearanceCanvasRef = React.useRef<HTMLCanvasElement | null>(null);

  // Step 3 refs (Device Detector & Exposure-Invariant 3-Strip Location Guard)
  const deviceTrackerRef = React.useRef(createDeviceConsecutiveTracker());
  const locationBaselineRef = React.useRef<LocationFrameData | null>(null);
  const locationBaselineSamplesRef = React.useRef<LocationFrameData[]>([]);
  const activeFaceBoxRef = React.useRef<FaceBoundingBox | null>(null);
  const backgroundMismatchStreakRef = React.useRef<number>(0);
  const lastLocationStrikeAtRef = React.useRef<number>(0);
  const locationCheckInFlightRef = React.useRef<boolean>(false);
  const faceAnalysisInFlightRef = React.useRef<boolean>(false);
  const recordLocationViolationRef = React.useRef<
    ((params: { detail: string }) => Promise<void>) | null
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

  const publishIdentityMatchPercent = React.useCallback((pct: number) => {
    if (identityMatchPercentRef.current !== pct) {
      identityMatchPercentRef.current = pct;
      identityMatchListenersRef.current.forEach((cb) => cb(pct));
    }
  }, []);

  const subscribeIdentityMatch = React.useCallback(
    (listener: (pct: number) => void) => {
      identityMatchListenersRef.current.add(listener);
      listener(identityMatchPercentRef.current);
      return () => {
        identityMatchListenersRef.current.delete(listener);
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

  const syncPreWarningState = React.useCallback(() => {
    const map = activePreWarningsRef.current;
    const priorityOrder: PreWarningAlertState["category"][] = [
      "mobile_phone",
      "window_blur",
      "tab_switch",
      "no_face",
      "gaze_away",
      "multiple_faces",
      "face_mismatch",
      "location_shift",
    ];
    for (const cat of priorityOrder) {
      const msg = map[cat];
      if (msg) {
        setYellowPreWarning((prev) =>
          prev && prev.category === cat && prev.message === msg
            ? prev
            : { category: cat, message: msg }
        );
        return;
      }
    }
    setYellowPreWarning((prev) => (prev === null ? null : null));
  }, []);

  const setPreWarningCategory = React.useCallback(
    (category: PreWarningAlertState["category"], message: string | null) => {
      const current = activePreWarningsRef.current[category] ?? null;
      if (current === message) return;
      if (message) {
        activePreWarningsRef.current[category] = message;
      } else {
        delete activePreWarningsRef.current[category];
      }
      syncPreWarningState();
    },
    [syncPreWarningState]
  );

  const markInternalOverlayMutation = React.useCallback(() => {
    isInternalOverlayUpdateRef.current = true;
    const clearFlag = () => {
      isInternalOverlayUpdateRef.current = false;
    };
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      window.requestAnimationFrame(clearFlag);
    } else {
      setTimeout(clearFlag, 0);
    }
  }, []);

  /**
   * LAYER 1 & 2: Imperative < 1ms DOM-Ref Blackout Shield.
   * Synchronously mutates `blackoutRef.current.style.display = "flex"` without waiting
   * for any React state re-render so OS snipping tools capture a solid black screen.
   */
  const triggerBlackout = React.useCallback(
    (durationMs = 2500, reason = "screen_shield_blackout") => {
      try {
        markInternalOverlayMutation();
        isBlackoutActiveRef.current = true;
        const el = blackoutRef.current;
        if (el) {
          el.style.display = "flex";
          el.style.visibility = "visible";
          el.style.opacity = "1";
        }
        try {
          console.debug("[ScreenShield]", { event: "blackout", reason });
        } catch {
          // Ignore console debug error
        }
        if (blackoutClearTimerRef.current !== null) {
          window.clearTimeout(blackoutClearTimerRef.current);
          blackoutClearTimerRef.current = null;
        }
        if (durationMs > 0 && typeof window !== "undefined") {
          blackoutClearTimerRef.current = window.setTimeout(() => {
            blackoutClearTimerRef.current = null;
            if (
              blackoutHoldWhileBlurredRef.current ||
              isDefensiveMetaShiftBlackoutRef.current ||
              (typeof document !== "undefined" && document.hidden)
            ) {
              return;
            }
            markInternalOverlayMutation();
            isBlackoutActiveRef.current = false;
            if (blackoutRef.current) {
              blackoutRef.current.style.display = "none";
            }
          }, durationMs);
        }
      } catch {
        // Never crash exam on DOM style mutation
      }
    },
    [markInternalOverlayMutation]
  );

  // Complete teardown of rAF, timers, watchers, MediaPipe models, AudioContext & tracks
  const shutdownAllResources = React.useCallback(() => {
    maxStrikeTriggeredRef.current = true;
    if (unifiedRafIdRef.current) {
      window.cancelAnimationFrame(unifiedRafIdRef.current);
      unifiedRafIdRef.current = 0;
    }
    if (blackoutClearTimerRef.current !== null) {
      window.clearTimeout(blackoutClearTimerRef.current);
      blackoutClearTimerRef.current = null;
    }
    if (screenShieldAlertTimerRef.current !== null) {
      window.clearTimeout(screenShieldAlertTimerRef.current);
      screenShieldAlertTimerRef.current = null;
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
    if (tabSwitchGraceTimerRef.current !== null) {
      window.clearTimeout(tabSwitchGraceTimerRef.current);
      tabSwitchGraceTimerRef.current = null;
    }
    if (windowBlurGraceTimerRef.current !== null) {
      window.clearTimeout(windowBlurGraceTimerRef.current);
      windowBlurGraceTimerRef.current = null;
    }
    activePreWarningsRef.current = {};
    setYellowPreWarning(null);
    setScreenShieldAlert(null);

    if (deviceVerifyAbortRef.current) {
      try {
        deviceVerifyAbortRef.current.abort();
      } catch {
        // Ignore abort error
      }
      deviceVerifyAbortRef.current = null;
    }
    isVerifyInFlightRef.current = false;

    if (mobileAudioAbortRef.current) {
      try {
        mobileAudioAbortRef.current.abort();
      } catch {
        // Ignore abort error
      }
      mobileAudioAbortRef.current = null;
    }
    isAudioCheckInFlightRef.current = false;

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
    if (snapshotCanvasRef.current) {
      snapshotCanvasRef.current.width = 0;
      snapshotCanvasRef.current.height = 0;
      snapshotCanvasRef.current = null;
    }
    if (appearanceCanvasRef.current) {
      appearanceCanvasRef.current.width = 0;
      appearanceCanvasRef.current.height = 0;
      appearanceCanvasRef.current = null;
    }
    disposePhoneGuardTracker(phoneTrackerRef.current);
    phoneTrackerRef.current = null;
    locationBaselineRef.current = null;
    activeFaceBoxRef.current = null;
    locationCheckInFlightRef.current = false;
    faceAnalysisInFlightRef.current = false;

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

      const now = Date.now();
      const lastStrikeForType =
        strikeCooldownByTypeRef.current[violationType] ?? 0;
      if (now - lastStrikeForType < PER_VIOLATION_STRIKE_COOLDOWN_MS) {
        return;
      }
      strikeCooldownByTypeRef.current[violationType] = now;
      setPreWarningCategory("no_face", null);
      setPreWarningCategory("gaze_away", null);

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
      setPreWarningCategory,
      shutdownAllResources,
      studentId,
      studentName,
    ]
  );

  // Step 2: Question-Word-Only Voice Guard Violation Handler (Zero General/VAD Noise Strikes)
  // - Triggers ONLY when spoken words/phrases match the currently active question or its MCQ options
  // - 10-second cooldown per strike
  // - Non-blocking red warning banner only (never interrupts exam question solving unless max strikes reached)
  const recordAudioViolationStrike = React.useCallback(
    async (match: SpeechMatchResult & { transcript: string }) => {
      if (!enabled || maxStrikeTriggeredRef.current || hasAnyOverlayOpen()) {
        return;
      }

      const now = Date.now();
      if (now - lastSpokenStrikeAtRef.current < AUDIO_STRIKE_COOLDOWN_MS) {
        return;
      }
      lastSpokenStrikeAtRef.current = now;

      const nextAudioStrikes = audioStrikeCountRef.current + 1;
      audioStrikeCountRef.current = nextAudioStrikes;
      setAudioStrikes(nextAudioStrikes);

      const reason: SpeechMatchReason = match.reason ?? "question";
      const matchedTerm = (
        match.matchedWord ||
        match.matchedWords.join(" ") ||
        match.matchedSnippet ||
        match.transcript
      ).trim();
      const heardToken = (match.spokenToken || match.transcript).trim();
      const shortSnippet = (match.transcript || heardToken).slice(0, 120).trim();

      const bannerMessage = `Context voice detected: "${matchedTerm}" (heard: "${heardToken}") — speaking exam words is prohibited`;
      const description = `Spoken exam word detected: "${matchedTerm}" (transcript: "${shortSnippet}")`;

      const currentQ = activeQuestionRef.current;
      const currentQSignature = currentQ
        ? `${currentQ.text}\u0000${currentQ.options.join("\u0001")}`
        : "";

      setSpokenAlert({
        message: bannerMessage,
        matchedPhrase: matchedTerm,
        spokenToken: heardToken,
        matchLayer: match.matchLayer ?? null,
        matchedWords: match.matchedWords,
        reason,
        strikeNumber: nextAudioStrikes,
        timestamp: now,
        questionSignature: currentQSignature,
      });
      if (spokenAlertTimerRef.current !== null) {
        window.clearTimeout(spokenAlertTimerRef.current);
      }
      spokenAlertTimerRef.current = window.setTimeout(() => {
        spokenAlertTimerRef.current = null;
        setSpokenAlert(null);
      }, 10000);

      setRecentAlert(bannerMessage);
      if (recentAlertTimerRef.current !== null) {
        window.clearTimeout(recentAlertTimerRef.current);
      }
      recentAlertTimerRef.current = window.setTimeout(() => {
        recentAlertTimerRef.current = null;
        setRecentAlert(null);
      }, 6000);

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
          reason: `Exceeded ${effectiveMaxStrikes} spoken exam content violations (${description})`,
          strikes: total,
          faceStrikes: faceStrikeCountRef.current,
          audioStrikes: audioStrikeCountRef.current,
          deviceStrikes: deviceStrikeCountRef.current,
          locationStrikes: locationStrikeCountRef.current,
          identityStrikes: identityStrikeCountRef.current,
          violationLog: finalLog,
        });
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

  // Step 3 Feature A + Layer 1/2/3/4: Unified Screen Shield & Prohibited Device Strike Handler
  // - Shows non-blocking red warning banner only (never interrupts exam question solving unless max strikes reached)
  // - Routes screenshot_attempt, mobile_phone_detected, tampering_detected, book_detected, device_detected
  //   through resilient /api/supabase/[...path] + 3x exponential backoff + offline queue with 320px JPEG (0.5)
  const recordScreenShieldViolation = React.useCallback(
    async (params: {
      type:
        | "screenshot_attempt"
        | "mobile_phone_detected"
        | "electronic_device_detected"
        | "tampering_detected"
        | "shortcut_blocked"
        | "phone_detected"
        | "book_detected"
        | "device_detected";
      bannerMessage: string;
      description: string;
      cooldownMs?: number;
    }) => {
      if (!enabled || maxStrikeTriggeredRef.current) {
        return;
      }

      const now = Date.now();
      const cooldown =
        params.cooldownMs ??
        (params.type === "mobile_phone_detected" ||
        params.type === "electronic_device_detected" ||
        params.type === "phone_detected"
          ? PHONE_STRIKE_COOLDOWN_MS
          : SCREEN_SHIELD_COOLDOWN_MS);

      const lastAt = strikeCooldownByTypeRef.current[params.type] ?? 0;
      if (now - lastAt < cooldown) {
        return;
      }
      strikeCooldownByTypeRef.current[params.type] = now;

      try {
        console.debug("[ScreenShield]", {
          event: "strike",
          reason: params.description,
          type: params.type,
        });
      } catch {
        // Ignore console debug error
      }

      if (
        params.type === "mobile_phone_detected" ||
        params.type === "electronic_device_detected" ||
        params.type === "phone_detected"
      ) {
        setPreWarningCategory("mobile_phone", null);
      }

      const nextDeviceStrikes = deviceStrikeCountRef.current + 1;
      deviceStrikeCountRef.current = nextDeviceStrikes;
      setDeviceStrikes(nextDeviceStrikes);

      const alertType: ScreenShieldAlertState["type"] =
        params.type === "mobile_phone_detected" ||
        params.type === "phone_detected"
          ? "mobile_phone_detected"
          : params.type === "electronic_device_detected" ||
              params.type === "device_detected"
            ? "electronic_device_detected"
            : params.type === "tampering_detected"
              ? "tampering_detected"
              : params.type === "shortcut_blocked"
                ? "shortcut_blocked"
                : "screenshot_attempt";

      setScreenShieldAlert({
        type: alertType,
        message: params.bannerMessage,
        detail: params.description,
        strikeNumber: nextDeviceStrikes,
        timestamp: now,
      });
      if (screenShieldAlertTimerRef.current !== null) {
        window.clearTimeout(screenShieldAlertTimerRef.current);
      }
      screenShieldAlertTimerRef.current = window.setTimeout(() => {
        screenShieldAlertTimerRef.current = null;
        setScreenShieldAlert(null);
      }, 10000);

      setRecentAlert(params.bannerMessage);
      if (recentAlertTimerRef.current !== null) {
        window.clearTimeout(recentAlertTimerRef.current);
      }
      recentAlertTimerRef.current = window.setTimeout(() => {
        recentAlertTimerRef.current = null;
        setRecentAlert(null);
      }, 6000);

      const entry: ViolationLogEntry = {
        type: params.type.toUpperCase(),
        reason: params.description,
        timestamp: now,
        strikeNumber: nextDeviceStrikes,
      };
      violationLogRef.current = [...violationLogRef.current, entry];
      setViolationLog(violationLogRef.current);
      onDeviceStrikeLoggedRef.current?.(nextDeviceStrikes);

      const snapshotDataUrl = captureSnapshot();
      const totalStrikesUsed = Math.max(
        computeMaxStrikesUsed(),
        nextDeviceStrikes
      );

      if (
        nextDeviceStrikes >= effectiveMaxStrikes ||
        totalStrikesUsed >= effectiveMaxStrikes
      ) {
        const finalLog = [...violationLogRef.current];
        shutdownAllResources();
        onMaxStrikesReachedRef.current?.({
          reason: `Exceeded ${effectiveMaxStrikes} security / device proctoring violations (${params.description})`,
          strikes: totalStrikesUsed,
          faceStrikes: faceStrikeCountRef.current,
          audioStrikes: audioStrikeCountRef.current,
          deviceStrikes: deviceStrikeCountRef.current,
          locationStrikes: locationStrikeCountRef.current,
          identityStrikes: identityStrikeCountRef.current,
          violationLog: finalLog,
        });
      }

      await persistViolationResilient({
        attemptId,
        examId,
        studentId,
        studentName,
        type: params.type,
        severity:
          params.type === "mobile_phone_detected" ||
          params.type === "electronic_device_detected" ||
          params.type === "tampering_detected" ||
          nextDeviceStrikes >= effectiveMaxStrikes
            ? "critical"
            : "high",
        description: params.description,
        snapshotDataUrl: snapshotDataUrl || undefined,
        incrementStrike: true,
        extraAttemptFields: {
          deviceStrikes: nextDeviceStrikes,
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
      setPreWarningCategory,
      shutdownAllResources,
      studentId,
      studentName,
    ]
  );

  const recordScreenShieldViolationRef = React.useRef(
    recordScreenShieldViolation
  );
  React.useEffect(() => {
    recordScreenShieldViolationRef.current = recordScreenShieldViolation;
  }, [recordScreenShieldViolation]);

  const reportTamperingViolation = React.useCallback(
    (detail = "Security overlay tampering detected") => {
      triggerBlackout(2000);
      void recordScreenShieldViolationRef.current({
        type: "tampering_detected",
        bannerMessage:
          "Security overlay tampering detected — modifying exam protection layers is strictly prohibited",
        description: detail,
        cooldownMs: SCREEN_SHIELD_COOLDOWN_MS,
      });
    },
    [triggerBlackout]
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

      const cooldownKey =
        reason === "multiple_people" ? "multiple_faces" : "identity_mismatch";
      const now = Date.now();
      const lastIdStrike = strikeCooldownByTypeRef.current[cooldownKey] ?? 0;
      if (now - lastIdStrike < PER_VIOLATION_STRIKE_COOLDOWN_MS) {
        return;
      }
      strikeCooldownByTypeRef.current[cooldownKey] = now;
      setPreWarningCategory(
        reason === "multiple_people" ? "multiple_faces" : "face_mismatch",
        null
      );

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
      setPreWarningCategory,
      shutdownAllResources,
      studentId,
      studentName,
    ]
  );

  const recordLocationViolationStrike = React.useCallback(
    async (params: { detail: string }) => {
      if (!enabled || maxStrikeTriggeredRef.current) {
        return;
      }

      const now = Date.now();
      if (now - lastLocationStrikeAtRef.current < LOCATION_STRIKE_COOLDOWN_MS) {
        return;
      }
      lastLocationStrikeAtRef.current = now;
      setPreWarningCategory("location_shift", null);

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
        // Non-blocking red warning banner only (keeps original baseline locked)
        setLocationAlert({
          message:
            "Background change detected — changing your exam location is prohibited",
          detail: params.detail,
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
      setPreWarningCategory,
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

  const activeQuestionSignature = activeQuestion
    ? `${activeQuestion.text}\u0000${activeQuestion.options.join("\u0001")}`
    : "";
  const contextKeywordCount = React.useMemo(() => {
    if (!activeQuestion) return 0;
    return precomputeActiveQuestionDictionary(
      activeQuestion.text,
      activeQuestion.options ?? []
    ).keywordCount;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeQuestionSignature]);

  React.useEffect(() => {
    activeQuestionRef.current = activeQuestion;
    // Reset 6-second audio cooldown (both desktop & mobile) and clear any pending alert timer on question change
    lastSpokenStrikeAtRef.current = 0;
    lastMobileAudioClipAtRef.current = 0;
    if (spokenAlertTimerRef.current !== null) {
      window.clearTimeout(spokenAlertTimerRef.current);
      spokenAlertTimerRef.current = null;
    }
    speechControllerRef.current?.updateActiveQuestion(activeQuestion);
    // Precompute dictionary & reset processed speech segments whenever displayed question/options change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeQuestionSignature]);

  // Auto-dismiss red context-voice alert banner when student navigates to a different question
  const visibleSpokenAlert =
    spokenAlert && spokenAlert.questionSignature === activeQuestionSignature
      ? spokenAlert
      : null;

  // Always keep latest spoken violation callback in a ref so SpeechRecognition.onresult never holds a stale closure
  const recordAudioViolationStrikeRef = React.useRef(recordAudioViolationStrike);
  React.useEffect(() => {
    recordAudioViolationStrikeRef.current = recordAudioViolationStrike;
  }, [recordAudioViolationStrike]);

  const [speechSupported] = React.useState(() =>
    typeof window !== "undefined"
      ? isMobileBrowser() || isSpeechRecognitionSupported()
      : true
  );

  // 2A. Web Audio AnalyserNode Mic Level Bar (Dedicated 100ms Timer) + Vocal-Band Gate (300ms sustained -> 3s clip -> /api/proctoring/check-speech)
  // Active on Mobile AND automatically activated on Laptop if browser SpeechRecognition is unavailable or fails 3 consecutive times.
  React.useEffect(() => {
    if (!enabled || !stream) return;
    let cancelled = false;

    const triggerAiAudioSpeechCheck = async () => {
      if (cancelled || !isAiAudioFallbackActiveRef.current) return;
      const now = Date.now();
      if (now - examStartedAtRef.current < SPOKEN_STARTUP_GRACE_MS) return;
      if (now < continueCooldownUntilRef.current) return;
      if (hasAnyOverlayOpen() || maxStrikeTriggeredRef.current) return;
      if (isAudioCheckInFlightRef.current) return;
      if (
        now - lastMobileAudioClipAtRef.current <
        MOBILE_AUDIO_CLIP_COOLDOWN_MS
      ) {
        return;
      }
      const q = activeQuestionRef.current;
      if (!q || (!q.text && (!q.options || q.options.length === 0))) {
        return;
      }

      isAudioCheckInFlightRef.current = true;
      lastMobileAudioClipAtRef.current = now;
      const abortCtrl = new AbortController();
      mobileAudioAbortRef.current = abortCtrl;
      const timeoutId = window.setTimeout(() => {
        try {
          abortCtrl.abort();
        } catch {
          // Ignore abort error
        }
      }, 7500);

      try {
        console.debug(
          "[AudioGuard] Vocal-band gate sustained >= 300ms — capturing 3s audio clip for AI context-word check"
        );
        const clip = await captureMobileThreeSecondWhisperClip(
          stream,
          3000,
          abortCtrl.signal
        );
        if (!clip || cancelled || abortCtrl.signal.aborted) {
          return;
        }

        const currentQ = activeQuestionRef.current ?? q;
        const response = await fetch("/api/proctoring/check-speech", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            audioBase64: clip.audioBase64,
            mimeType: clip.mimeType,
            questionText: currentQ.text,
            options: currentQ.options ?? [],
          }),
          signal: abortCtrl.signal,
        });

        if (!response.ok) return;
        const data = (await response.json()) as {
          hasQuestionWordMatch?: boolean;
          matchedWord?: string;
          transcript?: string;
          confidence?: number;
        };

        console.debug("[AudioGuard] AI Audio check result:", data);

        if (
          data.hasQuestionWordMatch &&
          !cancelled &&
          !hasAnyOverlayOpen() &&
          !maxStrikeTriggeredRef.current
        ) {
          const matchedWord =
            (data.matchedWord || "").trim() ||
            (data.transcript || "").trim().split(/\s+/)[0] ||
            "question term";
          const transcript = (data.transcript || matchedWord).trim();

          await recordAudioViolationStrikeRef.current({
            matched: true,
            reason: "question",
            matchedWord,
            spokenToken: matchedWord,
            matchedWords: [matchedWord],
            matchedSnippet: transcript,
            matchType: "exact_word",
            matchLayer: "Layer 1 (Exact Word)",
            transcript,
          });
        }
      } catch {
        // Ignore transient network or aborted audio clip errors
      } finally {
        window.clearTimeout(timeoutId);
        if (mobileAudioAbortRef.current === abortCtrl) {
          mobileAudioAbortRef.current = null;
        }
        isAudioCheckInFlightRef.current = false;
      }
    };

    const controller = startVoiceActivityMonitor({
      stream,
      existingAudioContext: audioContext,
      useExternalScheduler: false, // Dedicated 100ms timer guarantees live RMS meter & vocal gate never stall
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
      onSustainedVocalActivity: () => {
        if (isAiAudioFallbackActiveRef.current) {
          void triggerAiAudioSpeechCheck();
        }
      },
    });
    audioControllerRef.current = controller;
    controller.setPaused(hasAnyOverlayOpen());

    return () => {
      cancelled = true;
      audioControllerRef.current = null;
      controller.stop(false);
    };
  }, [audioContext, enabled, hasAnyOverlayOpen, micEpoch, stream]);

  // 2B. Desktop Ultra-Sensitive Context Lock Voice Guard (Web Speech API, maxAlternatives=10, en-IN)
  // - On Desktop (`!isMobileBrowser()`): Runs 5-Layer SpeechRecognition primary engine and automatically
  //   activates the AI Audio fallback (`isAiAudioFallbackActiveRef.current = true`) if SpeechRecognition
  //   is unavailable or fails 3 consecutive times (`network`, `service-not-allowed`, `not-allowed`, `audio-capture`).
  // - On Mobile (`isMobileBrowser() === true`): Uses AI Audio directly so mobile hardware mic never conflicts.
  React.useEffect(() => {
    if (!enabled) return;

    if (isMobileBrowser()) {
      isAiAudioFallbackActiveRef.current = true;
      return;
    }

    const speechCtrl = startQuestionAwareSpeechMonitor({
      lang: "en-IN",
      getActiveQuestion: () => activeQuestionRef.current,
      onStatusChange: (status) => {
        if (status === "listening") {
          isAiAudioFallbackActiveRef.current = false;
        } else if (
          status === "mic_active_fallback" ||
          status === "unsupported"
        ) {
          isAiAudioFallbackActiveRef.current = true;
        }
        setSpeechGuardStatus(status);
      },
      onFallbackToAiAudio: (reason) => {
        console.debug(
          "[AudioGuard] Activating self-healing AI Audio fallback on laptop:",
          reason
        );
        isAiAudioFallbackActiveRef.current = true;
        setSpeechGuardStatus("mic_active_fallback");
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
    if (!speechCtrl.supported) {
      isAiAudioFallbackActiveRef.current = true;
    }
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
    let lastAudioPerf = -60;
    let lastFaceMonoMs = 0;

    deviceTrackerRef.current = createDeviceConsecutiveTracker();

    const step = (nowPerf: number) => {
      if (cancelled || maxStrikeTriggeredRef.current) return;

      if (typeof document !== "undefined" && document.hidden) {
        unifiedRafIdRef.current = window.requestAnimationFrame(step);
        return;
      }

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

      // Task A: FaceLandmarker (120ms, +0ms offset) — guarded so overlapping ticks skip
      if (
        !didHeavyVideoInference &&
        !faceAnalysisInFlightRef.current &&
        videoReady &&
        video &&
        visionStatusRef.current === "active" &&
        landmarkerRef.current &&
        nowPerf - lastFacePerf >= FACE_DETECTION_INTERVAL_MS
      ) {
        lastFacePerf = nowPerf;
        didHeavyVideoInference = true;
        faceAnalysisInFlightRef.current = true;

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

          // Step 3A: Smart Multi-Person Size & Duration Filter
          // - Tiny background faces (< 20% primary face area) are already filtered out in analyzeHeadAndGaze.
          // - Stage 1 Yellow Pre-Warning at 1.5s; Stage 2 Official Red Strike only after 3.0 continuous seconds.
          if (telemetry.faceCount >= 2) {
            multiPersonSingleFrameStreakRef.current = 0;
            if (pastGrace && !inContinueCooldown) {
              if (multiPersonStartTimeRef.current === null) {
                multiPersonStartTimeRef.current = nowMs;
              }
              const multiElapsed = nowMs - multiPersonStartTimeRef.current;
              if (multiElapsed >= MULTI_PERSON_CONTINUOUS_MS) {
                multiPersonStartTimeRef.current = null;
                setPreWarningCategory("multiple_faces", null);
                setIdentityGuardStatus("multiple_people");
                void recordIdentityViolationStrike(
                  "multiple_people",
                  `${telemetry.faceCount} people detected simultaneously in camera frame for 3+ seconds.`
                );
              } else if (multiElapsed >= MULTI_PERSON_WARNING_MS) {
                setIdentityGuardStatus("multiple_people");
                setPreWarningCategory(
                  "multiple_faces",
                  "Second person detected in camera frame — ensure only you are visible"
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
              setPreWarningCategory("multiple_faces", null);
              if (
                telemetry.faceCount === 1 &&
                identityMismatchCountRef.current <
                  IDENTITY_ROLLING_MISMATCH_REQUIRED
              ) {
                setIdentityGuardStatus("verified");
              }
            }
          }

          // Step 3B: Frontal Pose & Quality Gate + Baseline Geometry/Appearance Locking
          if (
            telemetry.faceCount === 1 &&
            telemetry.primaryLandmarks &&
            telemetry.poseGate?.isFrontalAndValid
          ) {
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
          }

          // Step 2 & 3C: Two-Stage "Yellow Warning -> Red Strike" for No-Face (2.5s warn / 6s strike)
          // and Sharp Off-Screen Gaze/Head-Turn (2.5s warn / 5s strike)
          if (inContinueCooldown || !pastGrace) {
            violationStartTimeRef.current = null;
            activeFaceViolationModeRef.current = null;
            consecutiveOkFramesRef.current = 0;
            setPreWarningCategory("no_face", null);
            setPreWarningCategory("gaze_away", null);
          } else if (
            telemetry.status === "no_face" ||
            telemetry.status === "head_turn"
          ) {
            consecutiveOkFramesRef.current = 0;
            const currentMode = telemetry.status;
            if (
              violationStartTimeRef.current === null ||
              activeFaceViolationModeRef.current !== currentMode
            ) {
              violationStartTimeRef.current = nowMs;
              activeFaceViolationModeRef.current = currentMode;
              setPreWarningCategory("no_face", null);
              setPreWarningCategory("gaze_away", null);
            }

            const elapsedMs = nowMs - violationStartTimeRef.current;
            if (currentMode === "no_face") {
              if (elapsedMs >= NO_FACE_CONTINUOUS_MS) {
                violationStartTimeRef.current = null;
                activeFaceViolationModeRef.current = null;
                setPreWarningCategory("no_face", null);
                void recordFaceViolationStrike(telemetry);
              } else if (elapsedMs >= NO_FACE_WARNING_MS) {
                setPreWarningCategory(
                  "no_face",
                  "Face not visible — please stay in frame and center your face in the camera"
                );
              }
            } else {
              // head_turn / sharp gaze away
              if (elapsedMs >= GAZE_AWAY_CONTINUOUS_MS) {
                violationStartTimeRef.current = null;
                activeFaceViolationModeRef.current = null;
                setPreWarningCategory("gaze_away", null);
                void recordFaceViolationStrike(telemetry);
              } else if (elapsedMs >= GAZE_AWAY_WARNING_MS) {
                setPreWarningCategory(
                  "gaze_away",
                  "Please look back at the screen"
                );
              }
            }
          } else {
            consecutiveOkFramesRef.current += 1;
            if (
              consecutiveOkFramesRef.current >= CONSECUTIVE_OK_RESET_FRAMES
            ) {
              violationStartTimeRef.current = null;
              activeFaceViolationModeRef.current = null;
              setPreWarningCategory("no_face", null);
              setPreWarningCategory("gaze_away", null);
            }
          }
        } catch (err) {
          console.warn("FaceLandmarker frame analysis error:", err);
        } finally {
          faceAnalysisInFlightRef.current = false;
        }
      }

      if (inContinueCooldown) {
        deviceTrackerRef.current = createDeviceConsecutiveTracker();
        unifiedRafIdRef.current = window.requestAnimationFrame(step);
        return;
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
    publishIdentityMatchPercent,
    recordFaceViolationStrike,
    recordIdentityViolationStrike,
    setPreWarningCategory,
    videoRef,
  ]);

  // 3A-Phone. LAYER 3: Two-Stage Intelligent Electronic-Device Guard (1500ms interval, +1100ms offset)
  // - Stage 1 (Local MediaPipe Candidate Spotter): Uses `efficientdet_lite2` on desktop and `efficientdet_lite0` on mobile
  //   with a dynamic aspect-ratio 384px canvas, static background-object exclusion (IoU >= 0.80), and 25s wrist/handheld motion sweeps.
  //   NEVER fires a Red Strike directly from a raw COCO label (so staplers, pens, mugs, and books produce 0 strikes).
  // - Stage 2 (AI Electronic-Device Verifier `/api/proctoring/verify-device`):
  //   Enforces a 6s cooldown + 5s AbortController timeout. Suppresses AI-rejected non-electronic boxes for 15s (0 warnings, 0 strikes),
  //   and logs `mobile_phone_detected` or `electronic_device_detected` ONLY when `isProhibitedElectronic === true && confidence >= 0.72`.
  React.useEffect(() => {
    if (!enabled) return;

    let cancelled = false;
    let phoneIntervalId: number | null = null;
    let lastMonoTimestampMs = 0;

    if (!phoneTrackerRef.current) {
      phoneTrackerRef.current = createPhoneGuardTracker();
    }

    const formatDeviceFriendlyName = (category: string, detectedItem: string) => {
      switch (category) {
        case "mobile_phone":
          return "Mobile Phone";
        case "smartwatch":
          return "Smartwatch";
        case "camera":
          return "Camera";
        case "tablet":
          return "Tablet";
        case "laptop":
          return "Secondary Laptop / Monitor";
        case "earbuds_or_smart_glasses":
          return "Smart Glasses / Earbuds";
        default:
          return detectedItem || "Electronic Device";
      }
    };

    const verifyCandidateWithAi = async (
      stage1: ReturnType<typeof evaluateStage1ElectronicCandidateFrame>,
      tracker: PhoneGuardTracker
    ) => {
      if (
        cancelled ||
        isVerifyInFlightRef.current ||
        !stage1.verificationFrameBase64
      ) {
        return;
      }

      const nowMs = Date.now();
      if (nowMs - lastDeviceVerifyAtRef.current < DEVICE_VERIFY_COOLDOWN_MS) {
        return;
      }

      isVerifyInFlightRef.current = true;
      lastDeviceVerifyAtRef.current = nowMs;

      const abortCtrl = new AbortController();
      deviceVerifyAbortRef.current = abortCtrl;
      const timeoutId = window.setTimeout(() => {
        try {
          abortCtrl.abort();
        } catch {
          // Ignore abort error
        }
      }, 5000);

      try {
        const res = await fetch("/api/proctoring/verify-device", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            imageBase64: stage1.verificationFrameBase64,
            cropBase64: stage1.verificationCropBase64 ?? undefined,
            candidateLabel: stage1.candidateLabel,
            boundingBox: stage1.candidateBox ?? undefined,
          }),
          signal: abortCtrl.signal,
        });

        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }

        const result = (await res.json()) as {
          isProhibitedElectronic?: boolean;
          deviceCategory?: string;
          detectedItem?: string;
          confidence?: number;
          reason?: string;
        };

        if (cancelled || maxStrikeTriggeredRef.current) return;

        const isProhibited = Boolean(result.isProhibitedElectronic);
        const confidence =
          typeof result.confidence === "number" ? result.confidence : 0;
        const detectedItem =
          (result.detectedItem || "non-electronic object").trim();
        const deviceCategory = (result.deviceCategory || "none").trim();

        if (!isProhibited || deviceCategory === "none" || confidence < 0.72) {
          console.debug(
            "[DeviceGuard] Ignored non-electronic:",
            detectedItem,
            result
          );
          suppressNonElectronicBox(
            tracker,
            stage1.candidateBox,
            detectedItem,
            Date.now()
          );
          setPreWarningCategory("mobile_phone", null);
          return;
        }

        // Confirmed prohibited electronic device (confidence >= 0.72)
        resetDeviceCandidateStreak(tracker);
        setPreWarningCategory("mobile_phone", null);

        const friendlyName = formatDeviceFriendlyName(
          deviceCategory,
          detectedItem
        );
        const confPct = Math.round(confidence * 100);
        const violationType =
          deviceCategory === "mobile_phone"
            ? "mobile_phone_detected"
            : "electronic_device_detected";

        await recordScreenShieldViolationRef.current({
          type: violationType,
          bannerMessage: `Prohibited electronic device detected: ${friendlyName} — remove it immediately`,
          description: `Prohibited electronic device confirmed: ${deviceCategory} (${detectedItem}, ${confPct}%)`,
          cooldownMs: PHONE_STRIKE_COOLDOWN_MS,
        });
      } catch {
        // Offline Fallback: ONLY if /api/proctoring/verify-device is unreachable AND local detector saw
        // a very high-confidence "cell phone" (score >= 0.78) for 3 consecutive ticks.
        // Never trigger offline on "remote", "clock", or low/medium confidence boxes!
        if (
          !cancelled &&
          !maxStrikeTriggeredRef.current &&
          stage1.shouldOfflineFallbackStrike
        ) {
          resetDeviceCandidateStreak(tracker);
          setPreWarningCategory("mobile_phone", null);
          await recordScreenShieldViolationRef.current({
            type: "mobile_phone_detected",
            bannerMessage:
              "Prohibited electronic device detected: Mobile Phone — remove it immediately",
            description: stage1.offlineStrikeDescription,
            cooldownMs: PHONE_STRIKE_COOLDOWN_MS,
          });
        }
      } finally {
        window.clearTimeout(timeoutId);
        if (deviceVerifyAbortRef.current === abortCtrl) {
          deviceVerifyAbortRef.current = null;
        }
        isVerifyInFlightRef.current = false;
      }
    };

    const runPhoneDetectionTick = () => {
      if (isPhoneCheckBusyRef.current) return;
      isPhoneCheckBusyRef.current = true;
      try {
        if (
          cancelled ||
          maxStrikeTriggeredRef.current ||
          (typeof document !== "undefined" && document.hidden)
        ) {
          return;
        }

        const nowMs = Date.now();
        if (
          nowMs - examStartedAtRef.current < STARTUP_GRACE_MS ||
          nowMs < continueCooldownUntilRef.current ||
          hasAnyOverlayOpen()
        ) {
          return;
        }

        const video = videoRef.current;
        const detector = getActiveObjectDetector() ?? objectDetectorRef.current;
        const tracker = phoneTrackerRef.current;
        if (
          !detector ||
          !tracker ||
          deviceDetectorStatusRef.current !== "active" ||
          !video ||
          video.readyState < 2 ||
          video.videoWidth <= 0 ||
          video.videoHeight <= 0
        ) {
          return;
        }

        objectDetectorRef.current = detector;

        const monoMs = Math.max(
          lastMonoTimestampMs + 1,
          Math.round(performance.now())
        );
        lastMonoTimestampMs = monoMs;

        const stage1 = evaluateStage1ElectronicCandidateFrame(
          detector,
          video,
          tracker,
          monoMs,
          nowMs
        );

        if (stage1.shouldVerifyWithAi && stage1.verificationFrameBase64) {
          void verifyCandidateWithAi(stage1, tracker);
        }
      } catch (err) {
        console.warn("Staggered Electronic-Device Guard scan error:", err);
      } finally {
        isPhoneCheckBusyRef.current = false;
      }
    };

    const staggerTimeoutId = window.setTimeout(() => {
      if (cancelled) return;
      phoneIntervalId = window.setInterval(
        runPhoneDetectionTick,
        PHONE_SCAN_INTERVAL_MS
      );
    }, PHONE_STAGGER_OFFSET_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(staggerTimeoutId);
      if (phoneIntervalId !== null) {
        window.clearInterval(phoneIntervalId);
        phoneIntervalId = null;
      }
      isPhoneCheckBusyRef.current = false;
      disposePhoneGuardTracker(phoneTrackerRef.current);
      phoneTrackerRef.current = null;
    };
  }, [
    enabled,
    hasAnyOverlayOpen,
    setPreWarningCategory,
    videoRef,
  ]);

  // 3B. Dedicated 1-Second (1000ms) Intelligent Face Identity Verification Loop (+350ms staggered offset)
  // - CRITICAL Frontal Pose & Quality Gate: Skips tick if face is not frontal, centered, or clear.
  // - Multi-Frame Rolling Consensus: Maintains rolling window of last 5 valid frontal checks (~5s)
  //   and only triggers face_mismatch if >= 4 out of 5 valid frontal checks fall below threshold.
  // - Adaptive Baseline Tolerance: Blends enrolled descriptor with verified frontal session anchor
  //   so glasses or warm/cool room lighting shifts never trigger false mismatches.
  React.useEffect(() => {
    if (!enabled) return;

    let timerId: number | null = null;
    const runIdentityTick = () => {
      if (maxStrikeTriggeredRef.current) return;
      if (typeof document !== "undefined" && document.hidden) return;
      if (hasAnyOverlayOpen()) return;

      const nowMs = Date.now();
      if (nowMs < continueCooldownUntilRef.current) return;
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

      // CRITICAL Frontal Pose & Quality Gate:
      // Only run identity verification when 1 face is present, centered, not clipped, and reasonably frontal.
      // If looking down/sideways or obscured, skip the identity tick so posture never causes a false Face Mismatch.
      const currentTelemetry = gazeTelemetryRef.current;
      if (
        currentTelemetry.faceCount !== 1 ||
        currentTelemetry.status !== "ok" ||
        !currentTelemetry.poseGate?.isFrontalAndValid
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

          //Re-verify frontal pose after async extraction completes
          const postTelemetry = gazeTelemetryRef.current;
          if (
            postTelemetry.faceCount !== 1 ||
            postTelemetry.status !== "ok" ||
            !postTelemetry.poseGate?.isFrontalAndValid
          ) {
            return;
          }

          if (
            !enrolledFaceDescriptorRef.current ||
            enrolledFaceDescriptorRef.current.length !== 128
          ) {
            enrolledFaceDescriptorRef.current = liveDesc;
            sessionFaceDescriptorRef.current = liveDesc;
            console.info(
              "[Identity 1s Check] Locked initial 128-D live frontal face descriptor as session baseline."
            );
          }

          const enrolledRef = enrolledFaceDescriptorRef.current;
          const primaryCmp = compareFaceDescriptors(
            liveDesc,
            enrolledRef,
            IDENTITY_MISMATCH_DISTANCE_THRESHOLD
          );

          // Adaptive session lighting/glasses calibration:
          // When a frontal frame matches the enrolled student (distance <= 0.48), accumulate up to 3 frontal
          // session samples so minor room lighting / webcam white-balance shifts stay comfortably verified.
          if (
            primaryCmp.distance <= 0.48 &&
            sessionFaceSamplesRef.current.length < 3
          ) {
            sessionFaceSamplesRef.current.push(liveDesc);
            sessionFaceDescriptorRef.current = averageNumericVectors(
              sessionFaceSamplesRef.current
            );
          }

          let effectiveCmp = primaryCmp;
          if (
            sessionFaceDescriptorRef.current &&
            sessionFaceDescriptorRef.current.length === 128
          ) {
            const sessionCmp = compareFaceDescriptors(
              liveDesc,
              sessionFaceDescriptorRef.current,
              IDENTITY_MISMATCH_DISTANCE_THRESHOLD
            );
            // Allow adaptive lighting tolerance only when enrolled similarity is not a clear stranger
            if (
              primaryCmp.distance <= 0.62 &&
              sessionCmp.distance < primaryCmp.distance
            ) {
              const blendedDistance = Number(
                (primaryCmp.distance * 0.65 + sessionCmp.distance * 0.35).toFixed(4)
              );
              const blendedCosine = Number(
                (
                  primaryCmp.cosineSimilarity * 0.65 +
                  sessionCmp.cosineSimilarity * 0.35
                ).toFixed(4)
              );
              const blendedPct = Math.max(
                primaryCmp.similarityPercent,
                Math.round(
                  primaryCmp.similarityPercent * 0.6 +
                    sessionCmp.similarityPercent * 0.4
                )
              );
              effectiveCmp = {
                matched:
                  blendedDistance <= IDENTITY_MISMATCH_DISTANCE_THRESHOLD &&
                  blendedCosine >= IDENTITY_COSINE_MIN_THRESHOLD,
                distance: blendedDistance,
                cosineSimilarity: blendedCosine,
                similarityPercent: blendedPct,
              };
            }
          }

          latestFaceApiMatchRef.current = {
            ...effectiveCmp,
            anchorUsed: "enrolled",
            updatedAt: Date.now(),
          };

          const isFrameMismatch =
            effectiveCmp.distance > IDENTITY_MISMATCH_DISTANCE_THRESHOLD ||
            effectiveCmp.cosineSimilarity < IDENTITY_COSINE_MIN_THRESHOLD;

          publishIdentityMatchPercent(effectiveCmp.similarityPercent);

          // Multi-Frame Rolling Consensus:
          // Push 1 for mismatch, 0 for verified into rolling window of last 5 valid frontal checks
          const nextWindow = [
            ...identityRollingWindowRef.current,
            isFrameMismatch ? 1 : 0,
          ].slice(-IDENTITY_ROLLING_WINDOW_SIZE);
          identityRollingWindowRef.current = nextWindow;

          const mismatchesInWindow = nextWindow.reduce(
            (sum, v) => sum + v,
            0
          );
          identityMismatchCountRef.current = mismatchesInWindow;

          if (!isFrameMismatch) {
            identityVerifiedStreakRef.current += 1;
            // If student has 2 consecutive verified frontal frames, clear any pre-warning immediately
            if (identityVerifiedStreakRef.current >= 2) {
              identityRollingWindowRef.current = nextWindow.map(() => 0);
              identityMismatchCountRef.current = 0;
              setPreWarningCategory("face_mismatch", null);
              setIdentityGuardStatus("verified");
              return;
            }
          } else {
            identityVerifiedStreakRef.current = 0;
          }

          // Stage 1: Yellow pre-warning at 2-3 mismatches out of 5 valid frontal checks
          if (
            mismatchesInWindow >= 2 &&
            mismatchesInWindow < IDENTITY_ROLLING_MISMATCH_REQUIRED
          ) {
            setPreWarningCategory(
              "face_mismatch",
              "Face verification low — ensure good lighting and keep your face clearly visible"
            );
            setIdentityGuardStatus("verified");
            return;
          }

          // Stage 2: Official Red Strike ONLY when >= 4 out of 5 valid frontal checks fail
          if (
            nextWindow.length >= IDENTITY_ROLLING_MISMATCH_REQUIRED &&
            mismatchesInWindow >= IDENTITY_ROLLING_MISMATCH_REQUIRED
          ) {
            setPreWarningCategory("face_mismatch", null);
            setIdentityGuardStatus("mismatch");

            const nowTick = Date.now();
            if (
              nowTick - lastIdentityStrikeLoggedAtRef.current >=
              PER_VIOLATION_STRIKE_COOLDOWN_MS
            ) {
              lastIdentityStrikeLoggedAtRef.current = nowTick;
              identityRollingWindowRef.current = [];
              identityMismatchCountRef.current = 0;
              void recordIdentityViolationStrike(
                "identity_mismatch",
                `4/5 frontal checks failed (Euclidean distance ${effectiveCmp.distance.toFixed(
                  2
                )} > ${IDENTITY_MISMATCH_DISTANCE_THRESHOLD}, ${
                  effectiveCmp.similarityPercent
                }% match)`,
                true
              );
            }
          } else {
            setPreWarningCategory("face_mismatch", null);
            setIdentityGuardStatus("verified");
          }
        })
        .finally(() => {
          faceApiCheckInFlightRef.current = false;
        });
    };

    const staggerTimeoutId = window.setTimeout(() => {
      runIdentityTick();
      timerId = window.setInterval(runIdentityTick, IDENTITY_CHECK_INTERVAL_MS);
    }, IDENTITY_STAGGER_OFFSET_MS);

    return () => {
      window.clearTimeout(staggerTimeoutId);
      if (timerId !== null) {
        window.clearInterval(timerId);
      }
    };
  }, [
    enabled,
    hasAnyOverlayOpen,
    publishIdentityMatchPercent,
    recordIdentityViolationStrike,
    setPreWarningCategory,
    videoRef,
  ]);

  // 4. SINGLE Location Guard: Exposure-Invariant Sobel Edge + Normalized Chromaticity 3-Strip Monitor
  // - Single reusable 64x48 offscreen canvas via ref (`willReadFrequently: true`)
  // - Waits for webcam auto-exposure & AWB to settle (4 consecutive stable 500ms frames, max 8s wait)
  // - Wide 55% horizontal student + chair mask; skips check completely when no face box is detected
  // - Evaluates Top 18%, Far-Left 16%, Far-Right 16% strips every 2500ms (paused when document.hidden === true)
  // - Stage 1 (Yellow Warning at 5s / 2 consecutive fails): "Background shift detected — keep your camera in its original position"
  // - Stage 2 (Red Strike at 10s / 4 consecutive fails): Logs `location_changed` with 320px JPEG & 30s cooldown
  React.useEffect(() => {
    if (!enabled) return;

    let cancelled = false;
    let videoReadySinceMs: number | null = null;
    let allCalibrationFrames: LocationFrameData[] = [];
    locationBaselineRef.current = null;
    locationBaselineSamplesRef.current = [];
    backgroundMismatchStreakRef.current = 0;
    locationCheckInFlightRef.current = false;

    if (!locationCanvasRef.current && typeof document !== "undefined") {
      const canvas = document.createElement("canvas");
      canvas.width = LOCATION_GRID_WIDTH;
      canvas.height = LOCATION_GRID_HEIGHT;
      canvas.getContext("2d", { willReadFrequently: true });
      locationCanvasRef.current = canvas;
    }

    let calibrationTimerId: number | null = null;
    let backgroundIntervalId: number | null = null;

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
          allCalibrationFrames = [];
          locationBaselineSamplesRef.current = [];
          return;
        }

        const nowMs = Date.now();
        if (videoReadySinceMs === null) {
          videoReadySinceMs = nowMs;
        }

        const sampleFrame = captureLocationFrame(
          video,
          locationCanvasRef.current,
          LOCATION_GRID_WIDTH,
          LOCATION_GRID_HEIGHT
        );
        if (!sampleFrame) return;

        allCalibrationFrames.push(sampleFrame);
        if (allCalibrationFrames.length > LOCATION_BASELINE_STABLE_FRAMES_REQUIRED) {
          allCalibrationFrames = allCalibrationFrames.slice(
            -LOCATION_BASELINE_STABLE_FRAMES_REQUIRED
          );
        }

        const stableRun = locationBaselineSamplesRef.current;
        if (stableRun.length === 0) {
          stableRun.push(sampleFrame);
        } else {
          const prevFrame = stableRun[stableRun.length - 1];
          if (
            areLocationFramesStable(
              prevFrame,
              sampleFrame,
              activeFaceBoxRef.current
            )
          ) {
            stableRun.push(sampleFrame);
          } else {
            // Auto-exposure or AWB still shifting; restart stability streak from latest frame
            locationBaselineSamplesRef.current = [sampleFrame];
          }
        }

        const reachedStableQuota =
          locationBaselineSamplesRef.current.length >=
          LOCATION_BASELINE_STABLE_FRAMES_REQUIRED;
        const reachedMaxWait =
          nowMs - videoReadySinceMs >= LOCATION_BASELINE_MAX_WAIT_MS &&
          allCalibrationFrames.length >= 2;

        if (!reachedStableQuota && !reachedMaxWait) {
          return;
        }

        const framesToAverage = reachedStableQuota
          ? locationBaselineSamplesRef.current.slice(
              -LOCATION_BASELINE_STABLE_FRAMES_REQUIRED
            )
          : allCalibrationFrames;

        const averagedBaseline = averageLocationFrames(framesToAverage);
        if (!averagedBaseline) return;

        locationBaselineRef.current = averagedBaseline;
        locationBaselineSamplesRef.current = [];
        allCalibrationFrames = [];
        setLocationStatus("locked");

        if (calibrationTimerId !== null) {
          window.clearInterval(calibrationTimerId);
          calibrationTimerId = null;
        }
      } catch {
        // Silently skip frame errors so exam flow is never interrupted
      }
    };

    calibrationTimerId = window.setInterval(
      tryCaptureBaseline,
      LOCATION_BASELINE_SAMPLE_INTERVAL_MS
    );

    const runBackgroundCheck = () => {
      if (locationCheckInFlightRef.current) return;
      locationCheckInFlightRef.current = true;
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
          setPreWarningCategory("location_shift", null);
          return;
        }

        // Fix #2: Skip background check completely whenever no face box is detected
        const activeFaceBox = activeFaceBoxRef.current;
        if (!activeFaceBox) {
          return;
        }

        const currentFrame = captureLocationFrame(
          video,
          locationCanvasRef.current,
          LOCATION_GRID_WIDTH,
          LOCATION_GRID_HEIGHT
        );
        if (!currentFrame) return;

        const zoneEval = evaluateThreeZoneBackground(
          baseline,
          currentFrame,
          activeFaceBox
        );
        if (zoneEval.skipped) return;

        if (zoneEval.isMismatch) {
          backgroundMismatchStreakRef.current += 1;
        } else {
          backgroundMismatchStreakRef.current = 0;
          setPreWarningCategory("location_shift", null);
        }

        const consecutiveFails = backgroundMismatchStreakRef.current;
        console.debug("[LocationGuard]", {
          zoneScores: zoneEval.zoneScores,
          failedZones: zoneEval.failedZones,
          consecutiveFails,
        });

        if (consecutiveFails >= LOCATION_BG_CONSECUTIVE_REQUIRED) {
          backgroundMismatchStreakRef.current = 0;
          setPreWarningCategory("location_shift", null);
          const changedZonesLabel = zoneEval.failedZones
            .map((z) => z.toUpperCase())
            .join(" & ");
          void recordLocationViolationRef.current?.({
            detail: `Exam background changed significantly across ${changedZonesLabel || "multiple"} perimeter zones`,
          });
        } else if (consecutiveFails >= LOCATION_BG_WARNING_CONSECUTIVE_REQUIRED) {
          setPreWarningCategory(
            "location_shift",
            "Background shift detected — keep your camera in its original position"
          );
        }
      } catch {
        // Never crash exam on canvas/frame processing errors
      } finally {
        locationCheckInFlightRef.current = false;
      }
    };

    const staggerTimeoutId = window.setTimeout(() => {
      if (cancelled) return;
      backgroundIntervalId = window.setInterval(
        runBackgroundCheck,
        LOCATION_BG_CHECK_INTERVAL_MS
      );
    }, LOCATION_STAGGER_OFFSET_MS);

    const stopWatchers = () => {
      window.clearTimeout(staggerTimeoutId);
      if (calibrationTimerId !== null) {
        window.clearInterval(calibrationTimerId);
        calibrationTimerId = null;
      }
      if (backgroundIntervalId !== null) {
        window.clearInterval(backgroundIntervalId);
        backgroundIntervalId = null;
      }
      if (locationCanvasRef.current) {
        locationCanvasRef.current.width = 0;
        locationCanvasRef.current.height = 0;
        locationCanvasRef.current = null;
      }
      locationBaselineRef.current = null;
      locationBaselineSamplesRef.current = [];
      allCalibrationFrames = [];
      locationCheckInFlightRef.current = false;
    };
    stopLocationWatchersRef.current = stopWatchers;

    return () => {
      cancelled = true;
      stopWatchers();
      stopLocationWatchersRef.current = null;
    };
  }, [enabled, hasAnyOverlayOpen, setPreWarningCategory, videoRef]);

  // 5. LAYER 1 & LAYER 2: Instant DOM-Ref Blackout Shield, Confirmed PC/Mac Screenshot & Print Blocker,
  //    Silent Mobile Overlay Blackout (0 false-positive blur-flicker strikes), Tab-Switch (2s Grace), and Window-Blur (3.5s Grace)
  React.useEffect(() => {
    if (!enabled) return;

    const isWithinStartupGrace = () =>
      Date.now() - examStartedAtRef.current < STARTUP_GRACE_MS;

    const wipeClipboardOnCaptureAttempt = () => {
      try {
        void navigator.clipboard
          ?.writeText?.(
            "Screenshots are strictly prohibited during SentinelExam."
          )
          .catch(() => {});
      } catch {
        // Ignore clipboard permission errors
      }
    };

    const clearTabSwitchTimer = () => {
      if (tabSwitchGraceTimerRef.current !== null) {
        window.clearTimeout(tabSwitchGraceTimerRef.current);
        tabSwitchGraceTimerRef.current = null;
      }
      setPreWarningCategory("tab_switch", null);
    };

    const clearWindowBlurTimer = () => {
      if (windowBlurGraceTimerRef.current !== null) {
        window.clearTimeout(windowBlurGraceTimerRef.current);
        windowBlurGraceTimerRef.current = null;
      }
      setPreWarningCategory("window_blur", null);
    };

    const preventDefault = (e: Event) => {
      e.preventDefault();
    };

    const clearBlackoutNow = (reason = "focus_restored") => {
      blackoutHoldWhileBlurredRef.current = false;
      isDefensiveMetaShiftBlackoutRef.current = false;
      if (blackoutClearTimerRef.current !== null) {
        window.clearTimeout(blackoutClearTimerRef.current);
        blackoutClearTimerRef.current = null;
      }
      markInternalOverlayMutation();
      isBlackoutActiveRef.current = false;
      if (blackoutRef.current) {
        blackoutRef.current.style.display = "none";
      }
      try {
        console.debug("[ScreenShield]", {
          event: "blackout_cleared",
          reason,
        });
      } catch {
        // Ignore console debug error
      }
    };

    const resetMetaShiftTracking = (clearDefensiveBlackout = false) => {
      isMetaDownRef.current = false;
      isShiftDownRef.current = false;
      metaShiftSimultaneousAtRef.current = 0;
      if (clearDefensiveBlackout && isDefensiveMetaShiftBlackoutRef.current) {
        clearBlackoutNow("meta_shift_released");
      } else {
        isDefensiveMetaShiftBlackoutRef.current = false;
      }
    };

    // Windows PrintScreen & macOS/Win capture shortcuts on BOTH keydown and keyup (capture phase)
    const handleCaptureKeyEvent = (
      e: KeyboardEvent,
      phase: "keydown" | "keyup"
    ) => {
      try {
        const rawKey = e.key || "";
        const key = rawKey.toLowerCase();
        const code = e.code || "";
        const mod = e.ctrlKey || e.metaKey;

        // Track exact Meta & Shift held state on keydown and keyup
        if (phase === "keydown") {
          if (rawKey === "Meta" || code.startsWith("Meta") || e.metaKey) {
            isMetaDownRef.current = true;
          }
          if (rawKey === "Shift" || code.startsWith("Shift") || e.shiftKey) {
            isShiftDownRef.current = true;
          }
          if (!e.metaKey && rawKey !== "Meta" && !code.startsWith("Meta")) {
            isMetaDownRef.current = false;
          }
          if (!e.shiftKey && rawKey !== "Shift" && !code.startsWith("Shift")) {
            isShiftDownRef.current = false;
          }
        } else {
          if (rawKey === "Meta" || code.startsWith("Meta") || !e.metaKey) {
            isMetaDownRef.current = false;
          }
          if (rawKey === "Shift" || code.startsWith("Shift") || !e.shiftKey) {
            isShiftDownRef.current = false;
          }
        }

        // 1. Windows PrintScreen (frequently fires only on keyup)
        if (
          rawKey === "PrintScreen" ||
          code === "PrintScreen" ||
          e.keyCode === 44
        ) {
          e.preventDefault();
          e.stopPropagation();
          resetMetaShiftTracking(false);
          triggerBlackout(2500, `PrintScreen_${phase}`);
          wipeClipboardOnCaptureAttempt();
          void recordScreenShieldViolationRef.current({
            type: "screenshot_attempt",
            bannerMessage:
              "Screen capture blocked — taking screenshots during the exam is strictly prohibited",
            description: `Screenshot attempt blocked (PrintScreen ${phase})`,
            cooldownMs: SCREEN_SHIELD_COOLDOWN_MS,
          });
          return;
        }

        // 2. Strict Windows Snipping Tool (Win + Shift + S):
        // Confirmed direct Win+Shift+S key chord
        if (
          e.metaKey &&
          e.shiftKey &&
          (code === "KeyS" || key === "s")
        ) {
          e.preventDefault();
          e.stopPropagation();
          resetMetaShiftTracking(false);
          triggerBlackout(2500, "Win+Shift+S_direct");
          wipeClipboardOnCaptureAttempt();
          void recordScreenShieldViolationRef.current({
            type: "screenshot_attempt",
            bannerMessage:
              "Screen snipping tool blocked — capturing exam content is strictly prohibited",
            description:
              "Screen snipping tool attempt blocked (Win/Meta+Shift+S)",
            cooldownMs: SCREEN_SHIELD_COOLDOWN_MS,
          });
          return;
        }

        // Instant Defensive Blackout (< 1ms, 0 strikes) while both Meta and Shift are held down simultaneously
        if (
          phase === "keydown" &&
          isMetaDownRef.current &&
          isShiftDownRef.current
        ) {
          metaShiftSimultaneousAtRef.current = Date.now();
          if (!isDefensiveMetaShiftBlackoutRef.current) {
            isDefensiveMetaShiftBlackoutRef.current = true;
            triggerBlackout(0, "defensive_meta_shift_hold");
          }
        }

        // If student releases Meta or Shift normally without pressing S, clear defensive blackout immediately with 0 strikes
        if (
          phase === "keyup" &&
          (!isMetaDownRef.current || !isShiftDownRef.current)
        ) {
          metaShiftSimultaneousAtRef.current = 0;
          if (isDefensiveMetaShiftBlackoutRef.current) {
            clearBlackoutNow("meta_shift_released");
          }
        }

        // 3. macOS Screenshots (Cmd+Shift+3 / 4 / 5 / 6)
        if (
          e.metaKey &&
          e.shiftKey &&
          (["3", "4", "5", "6"].includes(rawKey) ||
            ["Digit3", "Digit4", "Digit5", "Digit6"].includes(code))
        ) {
          e.preventDefault();
          e.stopPropagation();
          resetMetaShiftTracking(false);
          triggerBlackout(2500, `Cmd+Shift+${rawKey || code}`);
          wipeClipboardOnCaptureAttempt();
          void recordScreenShieldViolationRef.current({
            type: "screenshot_attempt",
            bannerMessage:
              "macOS screenshot blocked — capturing exam content is strictly prohibited",
            description: `macOS screenshot shortcut blocked (Cmd+Shift+${rawKey || code})`,
            cooldownMs: SCREEN_SHIELD_COOLDOWN_MS,
          });
          return;
        }

        if (phase !== "keydown") return;

        // 4. Print / Save as PDF (Ctrl/Cmd + P)
        if (mod && (code === "KeyP" || key === "p")) {
          e.preventDefault();
          e.stopPropagation();
          triggerBlackout(2500, "Ctrl/Cmd+P");
          void recordScreenShieldViolationRef.current({
            type: "screenshot_attempt",
            bannerMessage:
              "Printing or saving the exam as PDF is strictly prohibited",
            description: "Print / Save as PDF shortcut blocked (Ctrl/Cmd+P)",
            cooldownMs: SCREEN_SHIELD_COOLDOWN_MS,
          });
          return;
        }

        // 5. Save Page / View Source (Ctrl/Cmd + S / U, when Shift is NOT held)
        if (mod && !e.shiftKey && (key === "s" || key === "u")) {
          e.preventDefault();
          e.stopPropagation();
          triggerBlackout(2000, `Ctrl/Cmd+${key.toUpperCase()}`);
          void recordScreenShieldViolationRef.current({
            type: "screenshot_attempt",
            bannerMessage:
              "Saving or inspecting exam page source is strictly prohibited",
            description: `Restricted page capture shortcut blocked (Ctrl/Cmd+${key.toUpperCase()})`,
            cooldownMs: SCREEN_SHIELD_COOLDOWN_MS,
          });
          return;
        }

        // 6. Developer Tools (F12, Ctrl+Shift+I/J/C, Cmd+Option+I/J/C) -> log as screenshot_attempt under Screen Shield strikes
        if (
          rawKey === "F12" ||
          code === "F12" ||
          (mod && (e.shiftKey || e.altKey) && ["i", "j", "c"].includes(key))
        ) {
          e.preventDefault();
          e.stopPropagation();
          triggerBlackout(2000, `DevTools_${rawKey || code}`);
          void recordScreenShieldViolationRef.current({
            type: "screenshot_attempt",
            bannerMessage:
              "Developer Tools blocked — inspecting or capturing the exam page is prohibited",
            description: `Developer Tools shortcut blocked (${rawKey.toUpperCase()})`,
            cooldownMs: SCREEN_SHIELD_COOLDOWN_MS,
          });
          return;
        }

        // 7. Copy / Cut / Paste / Select-All shortcuts
        if (mod && !e.shiftKey && !e.altKey && ["c", "v", "x", "a"].includes(key)) {
          e.preventDefault();
          e.stopPropagation();
          void logBrowserEvent({
            type: "shortcut_blocked",
            severity: "low",
            description: `Clipboard / selection shortcut blocked (Ctrl/Cmd+${key.toUpperCase()})`,
            cooldownMs: PER_VIOLATION_STRIKE_COOLDOWN_MS,
          });
        }
      } catch {
        // Never crash exam on keyboard event edge cases
      }
    };

    const handleKeyDown = (e: KeyboardEvent) =>
      handleCaptureKeyEvent(e, "keydown");
    const handleKeyUp = (e: KeyboardEvent) =>
      handleCaptureKeyEvent(e, "keyup");

    const handleBeforePrint = () => {
      triggerBlackout(3000, "beforeprint");
      void recordScreenShieldViolationRef.current({
        type: "screenshot_attempt",
        bannerMessage:
          "Browser Print / Save as PDF blocked — printing exam content is prohibited",
        description: "Browser print / Save as PDF menu attempt blocked",
        cooldownMs: SCREEN_SHIELD_COOLDOWN_MS,
      });
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        // Immediately activate < 1ms DOM-ref Blackout Curtain while hidden (0 screenshot strikes)
        resetMetaShiftTracking(false);
        blackoutHoldWhileBlurredRef.current = true;
        triggerBlackout(2000, "document_hidden");

        if (isWithinStartupGrace()) return;
        clearWindowBlurTimer();
        if (tabSwitchGraceTimerRef.current === null) {
          setPreWarningCategory(
            "tab_switch",
            "Exam tab hidden — return immediately to avoid a tab-switch violation"
          );
          tabSwitchGraceTimerRef.current = window.setTimeout(() => {
            tabSwitchGraceTimerRef.current = null;
            setPreWarningCategory("tab_switch", null);
            if (!document.hidden || maxStrikeTriggeredRef.current) return;
            lastFocusViolationAtRef.current = Date.now();
            void logBrowserEvent({
              type: "tab_switch",
              severity: "high",
              description:
                "Switched browser tab or minimized application for > 2 seconds",
              cooldownMs: PER_VIOLATION_STRIKE_COOLDOWN_MS,
              overlay: {
                type: "tab_switch",
                title: "Tab Switch Detected",
                message:
                  "Leaving the exam tab is prohibited and has been logged for your proctor.",
                requiresFullscreenRestore: fullscreenSupported,
              },
            });
          }, TAB_SWITCH_GRACE_MS);
        }
      } else {
        // Focus returned -> immediately clear Blackout Curtain with 0 false screenshot strikes
        resetMetaShiftTracking(false);
        clearBlackoutNow("visibility_visible");
        clearTabSwitchTimer();
      }
    };

    const handleWindowBlur = () => {
      const now = Date.now();
      const confirmedWinShiftSBlur =
        isMetaDownRef.current &&
        isShiftDownRef.current &&
        metaShiftSimultaneousAtRef.current > 0 &&
        now - metaShiftSimultaneousAtRef.current <= 400 &&
        !document.hidden;

      // Clear held-key flags so they never stick across blur
      resetMetaShiftTracking(false);

      // Immediately activate < 1ms DOM-ref Blackout Curtain on any window blur / OS overlay (0 strikes for generic blur)
      blackoutHoldWhileBlurredRef.current = true;
      triggerBlackout(2000, confirmedWinShiftSBlur ? "Win+Shift+S_blur" : "window_blur");

      // Confirmed PC Win+Shift+S Snipping Tool ONLY when both Meta and Shift were held simultaneously right at blur (<= 400ms)
      if (confirmedWinShiftSBlur) {
        wipeClipboardOnCaptureAttempt();
        void recordScreenShieldViolationRef.current({
          type: "screenshot_attempt",
          bannerMessage:
            "Screen snipping tool overlay detected — capturing exam content is strictly prohibited",
          description:
            "OS screen snipping overlay triggered (Win+Shift+S + simultaneous window blur)",
          cooldownMs: SCREEN_SHIELD_COOLDOWN_MS,
        });
      }

      if (isWithinStartupGrace()) return;
      if (document.hidden) return;
      if (windowBlurGraceTimerRef.current !== null) return;

      setPreWarningCategory(
        "window_blur",
        "Exam window lost focus — click back inside the exam"
      );

      windowBlurGraceTimerRef.current = window.setTimeout(() => {
        windowBlurGraceTimerRef.current = null;
        if (document.hidden || maxStrikeTriggeredRef.current) {
          setPreWarningCategory("window_blur", null);
          return;
        }
        if (typeof document.hasFocus === "function" && document.hasFocus()) {
          setPreWarningCategory("window_blur", null);
          return;
        }
        setPreWarningCategory("window_blur", null);
        lastFocusViolationAtRef.current = Date.now();
        void logBrowserEvent({
          type: "window_blur",
          severity: "high",
          description:
            "Exam window lost focus continuously for over 3.5 seconds",
          cooldownMs: PER_VIOLATION_STRIKE_COOLDOWN_MS,
          overlay: {
            type: "window_blur",
            title: "Window Focus Lost",
            message: "Keep the examination window active and focused.",
            requiresFullscreenRestore: fullscreenSupported,
          },
        });
      }, WINDOW_BLUR_GRACE_MS);
    };

    const handleWindowFocus = () => {
      resetMetaShiftTracking(false);
      clearBlackoutNow("window_focus");
      clearWindowBlurTimer();
      if (!document.hidden) {
        clearTabSwitchTimer();
      }
    };

    const handleFullscreenChange = () => {
      const exited = Boolean(
        fullscreenSupported && !document.fullscreenElement
      );
      setIsFullscreenExited(exited);
      if (isWithinStartupGrace()) return;
      if (exited) {
        lastFocusViolationAtRef.current = Date.now();
        void logBrowserEvent({
          type: "fullscreen_exit",
          severity: "high",
          description: "Exited fullscreen mode during exam",
          cooldownMs: PER_VIOLATION_STRIKE_COOLDOWN_MS,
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
    window.addEventListener("keyup", handleKeyUp, { capture: true });
    window.addEventListener("beforeprint", handleBeforePrint);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("blur", handleWindowBlur);
    window.addEventListener("focus", handleWindowFocus);
    document.addEventListener("fullscreenchange", handleFullscreenChange);

    return () => {
      clearTabSwitchTimer();
      clearWindowBlurTimer();
      document.removeEventListener("contextmenu", preventDefault);
      document.removeEventListener("copy", preventDefault);
      document.removeEventListener("cut", preventDefault);
      document.removeEventListener("paste", preventDefault);
      document.removeEventListener("selectstart", preventDefault);
      document.removeEventListener("dragstart", preventDefault);
      window.removeEventListener("keydown", handleKeyDown, { capture: true });
      window.removeEventListener("keyup", handleKeyUp, { capture: true });
      window.removeEventListener("beforeprint", handleBeforePrint);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("blur", handleWindowBlur);
      window.removeEventListener("focus", handleWindowFocus);
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
    };
  }, [
    enabled,
    fullscreenSupported,
    logBrowserEvent,
    markInternalOverlayMutation,
    setPreWarningCategory,
    triggerBlackout,
  ]);

  const applySharedContinueReset = React.useCallback(() => {
    const now = Date.now();
    violationStartTimeRef.current = null;
    activeFaceViolationModeRef.current = null;
    consecutiveOkFramesRef.current = 0;
    deviceTrackerRef.current = createDeviceConsecutiveTracker();
    backgroundMismatchStreakRef.current = 0;
    multiPersonStartTimeRef.current = null;
    multiPersonSingleFrameStreakRef.current = 0;
    identityMismatchCountRef.current = 0;
    identityVerifiedStreakRef.current = 0;
    identityRollingWindowRef.current = [];
    activePreWarningsRef.current = {};
    setYellowPreWarning(null);
    forceImmediateIdentityCheckRef.current = true;
    postContinueFastVerifyUntilRef.current = now + 8000;
    lastIdentityCheckAtRef.current = 0;
    continueCooldownUntilRef.current = now + CONTINUE_COOLDOWN_MS;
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

  const dismissScreenShieldAlert = React.useCallback(() => {
    if (screenShieldAlertTimerRef.current !== null) {
      window.clearTimeout(screenShieldAlertTimerRef.current);
      screenShieldAlertTimerRef.current = null;
    }
    setScreenShieldAlert(null);
  }, []);

  const returnToFullscreen = React.useCallback(async () => {
    if (typeof document === "undefined") return;
    try {
      if (fullscreenSupported && !document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      }
      setIsFullscreenExited(false);
    } catch {
      // Ignore user gesture / fullscreen denial errors
    }
  }, [fullscreenSupported]);

  const reArmAudioGuardFromGesture = React.useCallback(() => {
    try {
      audioControllerRef.current?.resumeContext();
      if (micStatus !== "active") {
        void reEnableMicrophone();
      }
      if (!isMobileBrowser()) {
        speechControllerRef.current?.reArmFromUserGesture();
      }
    } catch {
      // Ignore gesture re-arm errors
    }
  }, [micStatus, reEnableMicrophone]);

  return {
    visionStatus,
    visionError,
    deviceDetectorStatus,
    deviceDetectorError,
    locationStatus,
    locationAlert,
    dismissLocationAlert,
    blackoutRef,
    isInternalOverlayUpdateRef,
    isBlackoutActiveRef,
    triggerBlackout,
    screenShieldAlert,
    dismissScreenShieldAlert,
    reportTamperingViolation,
    isFullscreenExited,
    returnToFullscreen,
    reArmAudioGuardFromGesture,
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
    contextKeywordCount,
    spokenAlert: visibleSpokenAlert,
    dismissSpokenAlert,
    faceStrikes: Math.max(initialFaceStrikes, faceStrikes),
    audioStrikes: Math.max(initialAudioStrikes, audioStrikes),
    deviceStrikes: Math.max(initialDeviceStrikes, deviceStrikes),
    locationStrikes: Math.max(initialLocationStrikes, locationStrikes),
    identityStrikes: Math.max(initialIdentityStrikes, identityStrikes),
    identityGuardStatus,
    liveFaceCount,
    subscribeIdentityMatch,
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
    yellowPreWarning,
    continueFromFaceViolation,
    continueFromAudioViolation,
    continueFromDeviceViolation,
    continueFromIdentityViolation,
    dismissBrowserOverlay,
    reEnableMicrophone,
    shutdownAllResources,
  };
}
