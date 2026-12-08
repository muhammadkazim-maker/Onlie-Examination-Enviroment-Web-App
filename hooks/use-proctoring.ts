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
  compareAppearanceSignatures,
  compareGeometryDescriptors,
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
  LOCATION_BASELINE_STABLE_FRAMES_REQUIRED,
  LOCATION_BG_CHECK_INTERVAL_MS,
  LOCATION_BG_WARNING_CONSECUTIVE_REQUIRED,
  LOCATION_GRID_HEIGHT,
  LOCATION_GRID_WIDTH,
  LOCATION_REMINDER_DURATION_MS,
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
  maxChances: number;
  remainingChances: number;
  timestamp: number;
}

export interface FaceAlertState {
  type: "gaze_away" | "no_face" | "multiple_faces" | "face_mismatch";
  message: string;
  detail: string;
  strikeNumber: number;
  maxChances: number;
  remainingChances: number;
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
  maxChances: number;
  remainingChances: number;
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

const THREE_CHANCE_MAX = 3; // Strict 3-chance cap (Strike 1/3, 2/3, 3/3) for Background, Unauthorized Person, and Electronic Device
const FACE_DETECTION_INTERVAL_MS = 250; // Single shared 250ms (4 FPS) FaceLandmarker pass
const GAZE_AWAY_WARNING_MS = 500; // Subtle amber reminder at 0.5s ("Keep your face straight toward the screen")
const GAZE_AWAY_CONTINUOUS_MS = 1150; // Strike in the 2nd second (>= 1.15s continuous deviation)
const GAZE_STRIKE_COOLDOWN_MS = 6_000; // 6-second cooldown for gaze_away strikes
const NO_FACE_WARNING_MS = 2000; // Stage-1 yellow warning at 2.0s of missing face
const NO_FACE_CONTINUOUS_MS = 4500; // Stage-2 strike after 4.5s continuous missing face
const MULTI_PERSON_CONSECUTIVE_TICKS = 2; // 2 consecutive 250ms ticks (~0.3s-0.5s, < 1s) -> sudden multiple_faces strike
const MULTI_PERSON_STRIKE_COOLDOWN_MS = 10_000; // 10-second cooldown for multiple_faces strikes
const IDENTITY_CHECK_INTERVAL_MS = 1000; // Background 128-D face descriptor sync cadence
const IDENTITY_MISMATCH_CONSECUTIVE_TICKS = 2; // 2 consecutive frontal 250ms ticks (~0.3s-0.5s, < 1s) -> sudden face_mismatch strike
const IDENTITY_STRIKE_COOLDOWN_MS = 10_000; // 10-second cooldown for face_mismatch strikes (3 chances)
const IDENTITY_MISMATCH_DISTANCE_THRESHOLD = 0.56; // Adaptive baseline tolerance for glasses/lighting shifts
const IDENTITY_COSINE_MIN_THRESHOLD = 0.69; // Adaptive cosine threshold for warm/cool room lighting
const IDENTITY_GEOMETRY_MIN_SIMILARITY = 0.60; // 3D pose-normalized geometry + appearance threshold (< 60% = clear different person)
const TAB_SWITCH_GRACE_MS = 2000; // 2.0s grace period before logging tab_switch
const WINDOW_BLUR_GRACE_MS = 3500; // 3.5s grace period before logging lost_focus on window.blur
const PER_VIOLATION_STRIKE_COOLDOWN_MS = 10_000; // 10s default per-violation-type cooldown
const SCREEN_SHIELD_COOLDOWN_MS = 12_000; // 12s cooldown for screenshot / print / tampering strikes
const AUDIO_STRIKE_COOLDOWN_MS = 6_000; // Responsive 6-second cooldown between spoken context-word strikes (resets on question change)
const SPOKEN_STARTUP_GRACE_MS = 1500; // Brief 1.5s startup settle for speech recognition
const CONSECUTIVE_OK_RESET_FRAMES = 1; // Immediate reset when student returns to normal posture
const CONTINUE_COOLDOWN_MS = 2000; // 2.0s cooldown after clicking Continue Exam
const STARTUP_GRACE_MS = 2500; // 2.5s startup calibration & grace period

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
  const bgReminderStartMsRef = React.useRef<number | null>(null);
  const bgReminderRemainingSecRef = React.useRef<number | null>(null);
  const bgReminderListenersRef = React.useRef<Set<(sec: number | null) => void>>(
    new Set()
  );

  // Non-blocking Red Warning Banner for Face Pose (gaze_away / no_face), Multi-Person (multiple_faces), and Unauthorized Person (face_mismatch)
  const [faceAlert, setFaceAlert] = React.useState<FaceAlertState | null>(null);
  const faceAlertTimerRef = React.useRef<number | null>(null);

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
  const multiPersonConsecutiveTicksRef = React.useRef<number>(0);
  const identityMismatchConsecutiveTicksRef = React.useRef<number>(0);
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
  const isTickRunningRef = React.useRef<boolean>(false);
  const unifiedTickTimerRef = React.useRef<number | null>(null);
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

  const publishBackgroundCountdown = React.useCallback(
    (remainingSec: number | null) => {
      if (bgReminderRemainingSecRef.current !== remainingSec) {
        bgReminderRemainingSecRef.current = remainingSec;
        bgReminderListenersRef.current.forEach((cb) => cb(remainingSec));
      }
    },
    []
  );

  const subscribeBackgroundCountdown = React.useCallback(
    (listener: (remainingSec: number | null) => void) => {
      bgReminderListenersRef.current.add(listener);
      listener(bgReminderRemainingSecRef.current);
      return () => {
        bgReminderListenersRef.current.delete(listener);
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

  // Complete teardown of timers, watchers, MediaPipe models, AudioContext & tracks
  const shutdownAllResources = React.useCallback(() => {
    maxStrikeTriggeredRef.current = true;
    if (unifiedRafIdRef.current) {
      window.cancelAnimationFrame(unifiedRafIdRef.current);
      unifiedRafIdRef.current = 0;
    }
    if (unifiedTickTimerRef.current !== null) {
      window.clearTimeout(unifiedTickTimerRef.current);
      unifiedTickTimerRef.current = null;
    }
    if (blackoutClearTimerRef.current !== null) {
      window.clearTimeout(blackoutClearTimerRef.current);
      blackoutClearTimerRef.current = null;
    }
    if (screenShieldAlertTimerRef.current !== null) {
      window.clearTimeout(screenShieldAlertTimerRef.current);
      screenShieldAlertTimerRef.current = null;
    }
    if (faceAlertTimerRef.current !== null) {
      window.clearTimeout(faceAlertTimerRef.current);
      faceAlertTimerRef.current = null;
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
    bgReminderStartMsRef.current = null;
    publishBackgroundCountdown(null);
    setYellowPreWarning(null);
    setScreenShieldAlert(null);
    setFaceAlert(null);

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
    isTickRunningRef.current = false;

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
  }, [audioContext, publishBackgroundCountdown, stream]);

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

  // Helper to format remaining chances string for 3-chance & sudden violations
  const formatChanceMessage = React.useCallback(
    (strikeNumber: number, maxChances: number) => {
      const remaining = Math.max(0, maxChances - strikeNumber);
      if (remaining <= 0) {
        return `${strikeNumber}/${maxChances} chances exhausted — exam auto-submitted / flagged critical`;
      }
      if (remaining === 1) {
        return `Violation recorded — Strike ${strikeNumber} of ${maxChances} (1 final chance remaining)`;
      }
      return `Violation recorded — Strike ${strikeNumber} of ${maxChances} (${remaining} chances remaining)`;
    },
    []
  );

  // Rule 1: Record Face violation strike (Head Turn Left/Right, Head Pitch Up/Down, or No Face)
  // - Uses "gaze_away" for head turn/pitch (>1s in 2nd second) with 6s cooldown
  // - Displays non-blocking red warning banner on Strikes 1 and 2; auto-submits on Strike 3
  const recordFaceViolationStrike = React.useCallback(
    async (telemetry: GazeTelemetry) => {
      if (!enabled || maxStrikeTriggeredRef.current || hasAnyOverlayOpen()) {
        return;
      }

      const code: Step1ViolationCode =
        telemetry.violationCode ??
        (telemetry.status === "head_turn" ? "HEAD_TURNED" : "FACE_MISSING");
      const violationType: ViolationType =
        code === "HEAD_TURNED" ? "gaze_away" : "no_face";

      const now = Date.now();
      const cooldownMs =
        violationType === "gaze_away"
          ? GAZE_STRIKE_COOLDOWN_MS
          : PER_VIOLATION_STRIKE_COOLDOWN_MS;
      const lastStrikeForType =
        strikeCooldownByTypeRef.current[violationType] ?? 0;
      if (now - lastStrikeForType < cooldownMs) {
        return;
      }
      strikeCooldownByTypeRef.current[violationType] = now;
      setPreWarningCategory("no_face", null);
      setPreWarningCategory("gaze_away", null);

      const nextFaceStrikes = faceStrikeCountRef.current + 1;
      faceStrikeCountRef.current = nextFaceStrikes;
      setFaceStrikes(nextFaceStrikes);

      const maxChances = THREE_CHANCE_MAX;
      const remainingChances = Math.max(0, maxChances - nextFaceStrikes);
      const chanceSummary = formatChanceMessage(nextFaceStrikes, maxChances);
      const fullDescription =
        nextFaceStrikes >= maxChances
          ? `${telemetry.reason} (${chanceSummary})`
          : `${telemetry.reason} — ${chanceSummary}`;

      const entry: ViolationLogEntry = {
        type: code,
        reason: fullDescription,
        timestamp: now,
        strikeNumber: nextFaceStrikes,
      };
      violationLogRef.current = [...violationLogRef.current, entry];
      setViolationLog(violationLogRef.current);
      onFaceStrikeLoggedRef.current?.(nextFaceStrikes, code);

      const snapshotDataUrl = captureSnapshot();
      const totalStrikesUsed = Math.max(
        computeMaxStrikesUsed(),
        nextFaceStrikes
      );

      if (
        nextFaceStrikes >= maxChances ||
        nextFaceStrikes >= effectiveMaxStrikes
      ) {
        const finalLog = [...violationLogRef.current];
        shutdownAllResources();
        onMaxStrikesReachedRef.current?.({
          reason: `3/3 chances exhausted — exam auto-submitted (${telemetry.reason})`,
          strikes: totalStrikesUsed,
          faceStrikes: faceStrikeCountRef.current,
          audioStrikes: audioStrikeCountRef.current,
          deviceStrikes: deviceStrikeCountRef.current,
          locationStrikes: locationStrikeCountRef.current,
          identityStrikes: identityStrikeCountRef.current,
          violationLog: finalLog,
        });
      } else {
        setFaceAlert({
          type: violationType === "gaze_away" ? "gaze_away" : "no_face",
          message: `${telemetry.reason} — ${chanceSummary}`,
          detail: telemetry.reason,
          strikeNumber: nextFaceStrikes,
          maxChances,
          remainingChances,
          timestamp: now,
        });
        if (faceAlertTimerRef.current !== null) {
          window.clearTimeout(faceAlertTimerRef.current);
        }
        faceAlertTimerRef.current = window.setTimeout(() => {
          faceAlertTimerRef.current = null;
          setFaceAlert(null);
        }, 9000);

        setRecentAlert(`${telemetry.reason} — ${chanceSummary}`);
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
        type: violationType,
        severity: nextFaceStrikes >= maxChances ? "critical" : "high",
        description: fullDescription,
        snapshotDataUrl: snapshotDataUrl || undefined,
        incrementStrike: true,
        extraAttemptFields: {
          faceStrikes: nextFaceStrikes,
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
      formatChanceMessage,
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
  // - 6-second cooldown per strike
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

  // Rule 5 + Layer 1/2/3/4: Unified Screen Shield & Prohibited Electronic Device 3-Chance Strike Handler
  // - Strictly caps Electronic Device / Screen Shield at 3 chances (Strike 1/3, Strike 2/3, Strike 3/3)
  // - Non-blocking red warning banner on Strikes 1/3 and 2/3; auto-submits on Strike 3/3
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

      const maxChances = THREE_CHANCE_MAX;
      const remainingChances = Math.max(0, maxChances - nextDeviceStrikes);
      const chanceSummary = formatChanceMessage(nextDeviceStrikes, maxChances);
      const formattedBanner = `${params.bannerMessage} — ${chanceSummary}`;
      const formattedDescription =
        nextDeviceStrikes >= maxChances
          ? `${params.description} (${chanceSummary})`
          : `${params.description} — ${chanceSummary}`;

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
        message: formattedBanner,
        detail: formattedDescription,
        strikeNumber: nextDeviceStrikes,
        maxChances,
        remainingChances,
        timestamp: now,
      });
      if (screenShieldAlertTimerRef.current !== null) {
        window.clearTimeout(screenShieldAlertTimerRef.current);
      }
      screenShieldAlertTimerRef.current = window.setTimeout(() => {
        screenShieldAlertTimerRef.current = null;
        setScreenShieldAlert(null);
      }, 10000);

      setRecentAlert(formattedBanner);
      if (recentAlertTimerRef.current !== null) {
        window.clearTimeout(recentAlertTimerRef.current);
      }
      recentAlertTimerRef.current = window.setTimeout(() => {
        recentAlertTimerRef.current = null;
        setRecentAlert(null);
      }, 6000);

      const entry: ViolationLogEntry = {
        type: params.type.toUpperCase(),
        reason: formattedDescription,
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

      if (nextDeviceStrikes >= maxChances) {
        const finalLog = [...violationLogRef.current];
        shutdownAllResources();
        onMaxStrikesReachedRef.current?.({
          reason: `3/3 chances exhausted — exam auto-submitted (${params.description})`,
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
          nextDeviceStrikes >= maxChances
            ? "critical"
            : "high",
        description: formattedDescription,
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
      enabled,
      examId,
      formatChanceMessage,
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

  // Rule 2 & Rule 4: Sudden Multiple People (<1s) & Unauthorized Person / Face Mismatch (<1s, 3 Chances)
  // - Strictly caps at 3 chances (Strike 1/3, Strike 2/3, Strike 3/3)
  // - Non-blocking red warning banner on Strikes 1/3 and 2/3; auto-submits on Strike 3/3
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
        reason === "multiple_people" ? "multiple_faces" : "face_mismatch";
      const cooldownMs =
        reason === "multiple_people"
          ? MULTI_PERSON_STRIKE_COOLDOWN_MS
          : IDENTITY_STRIKE_COOLDOWN_MS;
      const now = Date.now();
      const lastIdStrike = strikeCooldownByTypeRef.current[cooldownKey] ?? 0;
      if (now - lastIdStrike < cooldownMs) {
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

      const maxChances = THREE_CHANCE_MAX;
      const remainingChances = Math.max(0, maxChances - nextIdentityStrikes);
      const chanceSummary = formatChanceMessage(nextIdentityStrikes, maxChances);

      const title =
        reason === "multiple_people"
          ? "Multiple people detected in frame"
          : "Unauthorized person detected — face does not match registered student";
      const fullDescription =
        nextIdentityStrikes >= maxChances
          ? `${title} (${detail}) — ${chanceSummary}`
          : `${title} — ${chanceSummary}`;

      const entry: ViolationLogEntry = {
        type:
          reason === "multiple_people"
            ? "MULTIPLE_PEOPLE_DETECTED"
            : "FACE_MISMATCH",
        reason: fullDescription,
        timestamp: now,
        strikeNumber: nextIdentityStrikes,
      };
      violationLogRef.current = [...violationLogRef.current, entry];
      setViolationLog(violationLogRef.current);

      const snapshotDataUrl = captureSnapshot();
      const totalStrikesUsed = Math.max(
        computeMaxStrikesUsed(),
        nextIdentityStrikes
      );

      if (nextIdentityStrikes >= maxChances) {
        const finalLog = [...violationLogRef.current];
        shutdownAllResources();
        onMaxStrikesReachedRef.current?.({
          reason: `3/3 chances exhausted — exam auto-submitted (${title})`,
          strikes: totalStrikesUsed,
          faceStrikes: faceStrikeCountRef.current,
          audioStrikes: audioStrikeCountRef.current,
          deviceStrikes: deviceStrikeCountRef.current,
          locationStrikes: locationStrikeCountRef.current,
          identityStrikes: identityStrikeCountRef.current,
          violationLog: finalLog,
        });
      } else {
        setFaceAlert({
          type:
            reason === "multiple_people" ? "multiple_faces" : "face_mismatch",
          message: `${title} — ${chanceSummary}`,
          detail,
          strikeNumber: nextIdentityStrikes,
          maxChances,
          remainingChances,
          timestamp: now,
        });
        if (faceAlertTimerRef.current !== null) {
          window.clearTimeout(faceAlertTimerRef.current);
        }
        faceAlertTimerRef.current = window.setTimeout(() => {
          faceAlertTimerRef.current = null;
          setFaceAlert(null);
        }, 10000);

        setRecentAlert(`${title} — ${chanceSummary}`);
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
        type: reason === "multiple_people" ? "multiple_faces" : "face_mismatch",
        severity: nextIdentityStrikes >= maxChances ? "critical" : "high",
        description: fullDescription,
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
      enabled,
      examId,
      formatChanceMessage,
      hasAnyOverlayOpen,
      persistViolationResilient,
      setPreWarningCategory,
      shutdownAllResources,
      studentId,
      studentName,
    ]
  );

  // Rule 3: Intelligent Background Change Strike Handler (1s Detection -> 3s Reminder -> Strike 1/3, 2/3, 3/3)
  // - Strictly capped at 3 chances (THREE_CHANCE_MAX = 3) with 12-second cooldown
  // - Non-blocking red banner on Strikes 1/3 and 2/3; auto-submits on Strike 3/3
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
      bgReminderStartMsRef.current = null;
      publishBackgroundCountdown(null);
      setPreWarningCategory("location_shift", null);

      const nextLocationStrikes = locationStrikeCountRef.current + 1;
      locationStrikeCountRef.current = nextLocationStrikes;
      setLocationStrikes(nextLocationStrikes);

      const maxChances = THREE_CHANCE_MAX;
      const remainingChances = Math.max(0, maxChances - nextLocationStrikes);
      const chanceSummary = formatChanceMessage(nextLocationStrikes, maxChances);
      const formattedDescription =
        nextLocationStrikes >= maxChances
          ? `${params.detail} (${chanceSummary})`
          : `${params.detail} — ${chanceSummary}`;

      const entry: ViolationLogEntry = {
        type: "ENVIRONMENT_SCENE_CHANGED",
        reason: formattedDescription,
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

      if (nextLocationStrikes >= maxChances) {
        const finalLog = [...violationLogRef.current];
        shutdownAllResources();
        onMaxStrikesReachedRef.current?.({
          reason: `3/3 chances exhausted — exam auto-submitted (${params.detail})`,
          strikes: totalStrikesUsed,
          faceStrikes: faceStrikeCountRef.current,
          audioStrikes: audioStrikeCountRef.current,
          deviceStrikes: deviceStrikeCountRef.current,
          locationStrikes: locationStrikeCountRef.current,
          identityStrikes: identityStrikeCountRef.current,
          violationLog: finalLog,
        });
      } else {
        setLocationAlert({
          message: `Background change violation — ${chanceSummary}`,
          detail: params.detail,
          strikeNumber: nextLocationStrikes,
          maxChances,
          remainingChances,
          timestamp: now,
        });
        if (locationAlertTimerRef.current !== null) {
          window.clearTimeout(locationAlertTimerRef.current);
        }
        locationAlertTimerRef.current = window.setTimeout(() => {
          locationAlertTimerRef.current = null;
          setLocationAlert(null);
        }, 12000);

        setRecentAlert(`Background change violation — ${chanceSummary}`);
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
        severity: nextLocationStrikes >= maxChances ? "critical" : "high",
        description: formattedDescription,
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
      enabled,
      examId,
      formatChanceMessage,
      persistViolationResilient,
      publishBackgroundCountdown,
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

  // 3. SINGLE UNIFIED NON-OVERLAPPING 60FPS PROCTORING ENGINE:
  // - One coordinated sequential `setTimeout` tick loop (`isTickRunningRef` guard, base 250ms interval, paused when document.hidden === true)
  // - Runs MediaPipe FaceLandmarker (`numFaces: 3`, `outputFacialTransformationMatrixes: true`) ONCE every 250ms (4 FPS)
  //   and feeds that single inference pass into ALL 3 face guards in the same tick:
  //     1) Head Turn (Left/Right) + Head Pitch (Up/Down) (1s wait -> strike in 2nd second at >= 1.15s)
  //     2) Sudden Multiple People Detection (2 consecutive 250ms ticks, < 1s)
  //     3) Sudden Unauthorized Person / Face Mismatch (2 consecutive frontal ticks, < 1s, 3 chances)
  // - Staggers 64x48 Location Guard (500ms: 1s detection -> 3s live countdown reminder -> strike, 3 chances)
  //   and Electronic Device ObjectDetector (800ms: first-tick AI verifier, 0 stapler false positives, 3 chances)
  //   across separate ticks so main-thread work stays < 12ms per tick.
  React.useEffect(() => {
    if (!enabled) return;

    let cancelled = false;
    let lastFaceMonoMs = 0;
    let lastPhoneMonoMs = 0;
    let lastLocationSampleAt = 0;
    let lastPhoneScanAt = 0;
    let videoReadySinceMs: number | null = null;
    let allCalibrationFrames: LocationFrameData[] = [];

    deviceTrackerRef.current = createDeviceConsecutiveTracker();
    if (!phoneTrackerRef.current) {
      phoneTrackerRef.current = createPhoneGuardTracker();
    }

    locationBaselineRef.current = null;
    locationBaselineSamplesRef.current = [];
    backgroundMismatchStreakRef.current = 0;
    bgReminderStartMsRef.current = null;
    publishBackgroundCountdown(null);
    locationCheckInFlightRef.current = false;

    if (!locationCanvasRef.current && typeof document !== "undefined") {
      const canvas = document.createElement("canvas");
      canvas.width = LOCATION_GRID_WIDTH;
      canvas.height = LOCATION_GRID_HEIGHT;
      canvas.getContext("2d", { willReadFrequently: true });
      locationCanvasRef.current = canvas;
    }

    const formatDeviceFriendlyName = (
      category: string,
      detectedItem: string
    ) => {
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
          bannerMessage: `Prohibited electronic device detected: ${friendlyName}`,
          description: `Prohibited electronic device confirmed: ${deviceCategory} (${detectedItem}, ${confPct}%)`,
          cooldownMs: PHONE_STRIKE_COOLDOWN_MS,
        });
      } catch {
        // Offline Fallback: ONLY if /api/proctoring/verify-device is unreachable AND local detector saw
        // a very high-confidence "cell phone" (score >= 0.80) for 2 consecutive ticks.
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
              "Prohibited electronic device detected: Mobile Phone",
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

    const triggerBackgroundFaceDescriptorSync = (
      video: HTMLVideoElement,
      nowMs: number
    ) => {
      if (
        faceApiCheckInFlightRef.current ||
        (!forceImmediateIdentityCheckRef.current &&
          nowMs - lastIdentityCheckAtRef.current <
            IDENTITY_CHECK_INTERVAL_MS - 80)
      ) {
        return;
      }

      lastIdentityCheckAtRef.current = nowMs;
      forceImmediateIdentityCheckRef.current = false;
      faceApiCheckInFlightRef.current = true;

      void extractFastFaceDescriptor(video)
        .then((liveDesc) => {
          if (cancelled || maxStrikeTriggeredRef.current) return;
          if (!liveDesc || liveDesc.length !== 128) return;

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
          }

          const enrolledRef = enrolledFaceDescriptorRef.current;
          const primaryCmp = compareFaceDescriptors(
            liveDesc,
            enrolledRef,
            IDENTITY_MISMATCH_DISTANCE_THRESHOLD
          );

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
            if (
              primaryCmp.distance <= 0.62 &&
              sessionCmp.distance < primaryCmp.distance
            ) {
              const blendedDistance = Number(
                (
                  primaryCmp.distance * 0.65 +
                  sessionCmp.distance * 0.35
                ).toFixed(4)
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
          publishIdentityMatchPercent(effectiveCmp.similarityPercent);
        })
        .catch(() => {
          // Ignore async face descriptor extraction error
        })
        .finally(() => {
          faceApiCheckInFlightRef.current = false;
        });
    };

    const runLocationSubTick = (video: HTMLVideoElement, nowMs: number) => {
      if (locationCheckInFlightRef.current) return;
      locationCheckInFlightRef.current = true;
      try {
        // Phase A: Baseline Calibration (4 stable 500ms frames, max 6s wait)
        if (!locationBaselineRef.current) {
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
          if (
            allCalibrationFrames.length >
            LOCATION_BASELINE_STABLE_FRAMES_REQUIRED
          ) {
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
              locationBaselineSamplesRef.current = [sampleFrame];
            }
          }

          const reachedStableQuota =
            locationBaselineSamplesRef.current.length >=
            LOCATION_BASELINE_STABLE_FRAMES_REQUIRED;
          const reachedMaxWait =
            nowMs - videoReadySinceMs >= LOCATION_BASELINE_MAX_WAIT_MS &&
            allCalibrationFrames.length >= 2;

          if (reachedStableQuota || reachedMaxWait) {
            const framesToAverage = reachedStableQuota
              ? locationBaselineSamplesRef.current.slice(
                  -LOCATION_BASELINE_STABLE_FRAMES_REQUIRED
                )
              : allCalibrationFrames;
            const averagedBaseline = averageLocationFrames(framesToAverage);
            if (averagedBaseline) {
              locationBaselineRef.current = averagedBaseline;
              locationBaselineSamplesRef.current = [];
              allCalibrationFrames = [];
              setLocationStatus("locked");
            }
          }
          return;
        }

        // Phase B: Live 3-Zone Background Monitor (1s Detection -> 3s Live Reminder -> Strike 1/3, 2/3, 3/3)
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
          locationBaselineRef.current,
          currentFrame,
          activeFaceBox
        );
        if (zoneEval.skipped) return;

        if (zoneEval.isMismatch) {
          backgroundMismatchStreakRef.current += 1;
          const consecutiveFails = backgroundMismatchStreakRef.current;

          // After 2 consecutive failed 500ms ticks (1.0s), enter the 3-Second Reminder Phase
          if (consecutiveFails >= LOCATION_BG_WARNING_CONSECUTIVE_REQUIRED) {
            if (bgReminderStartMsRef.current === null) {
              bgReminderStartMsRef.current = nowMs;
            }
            const reminderElapsedMs = nowMs - bgReminderStartMsRef.current;
            if (reminderElapsedMs >= LOCATION_REMINDER_DURATION_MS) {
              // 3.0s reminder expired while background is still changed -> fire 3-Chance Strike
              backgroundMismatchStreakRef.current = 0;
              bgReminderStartMsRef.current = null;
              publishBackgroundCountdown(null);
              setPreWarningCategory("location_shift", null);
              const changedZonesLabel = zoneEval.failedZones
                .map((z) => z.toUpperCase())
                .join(" & ");
              void recordLocationViolationRef.current?.({
                detail: `Exam background changed across ${changedZonesLabel || "multiple"} perimeter zones after 3s reminder`,
              });
            } else {
              const remainingSec = Math.max(
                1,
                Math.ceil(
                  (LOCATION_REMINDER_DURATION_MS - reminderElapsedMs) / 1000
                )
              );
              publishBackgroundCountdown(remainingSec);
              setPreWarningCategory(
                "location_shift",
                `Background changed! Return to your original position within ${remainingSec}s...`
              );
            }
          }
        } else {
          // Background returned to original baseline -> clear immediately with 0 strikes
          if (
            backgroundMismatchStreakRef.current > 0 ||
            bgReminderStartMsRef.current !== null
          ) {
            backgroundMismatchStreakRef.current = 0;
            bgReminderStartMsRef.current = null;
            publishBackgroundCountdown(null);
            setPreWarningCategory("location_shift", null);
          }
        }
      } catch {
        // Never crash exam on canvas/frame processing errors
      } finally {
        locationCheckInFlightRef.current = false;
      }
    };

    const runPhoneSubTick = (video: HTMLVideoElement, nowMs: number) => {
      if (isPhoneCheckBusyRef.current) return;
      isPhoneCheckBusyRef.current = true;
      try {
        const detector =
          getActiveObjectDetector() ?? objectDetectorRef.current;
        const tracker = phoneTrackerRef.current;
        if (
          !detector ||
          !tracker ||
          deviceDetectorStatusRef.current !== "active"
        ) {
          return;
        }
        objectDetectorRef.current = detector;

        const monoMs = Math.max(
          lastPhoneMonoMs + 1,
          Math.round(performance.now())
        );
        lastPhoneMonoMs = monoMs;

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

    const scheduleNextTick = (delayMs = FACE_DETECTION_INTERVAL_MS) => {
      if (cancelled || maxStrikeTriggeredRef.current) return;
      if (unifiedTickTimerRef.current !== null) {
        window.clearTimeout(unifiedTickTimerRef.current);
      }
      unifiedTickTimerRef.current = window.setTimeout(runUnifiedTick, delayMs);
    };

    const runUnifiedTick = () => {
      if (cancelled || maxStrikeTriggeredRef.current) return;
      if (isTickRunningRef.current) {
        scheduleNextTick(FACE_DETECTION_INTERVAL_MS);
        return;
      }

      if (typeof document !== "undefined" && document.hidden) {
        scheduleNextTick(FACE_DETECTION_INTERVAL_MS);
        return;
      }

      isTickRunningRef.current = true;
      try {
        const nowMs = Date.now();
        const nowPerf =
          typeof performance !== "undefined" ? performance.now() : nowMs;
        const overlayOpen = hasAnyOverlayOpen();
        const inContinueCooldown = nowMs < continueCooldownUntilRef.current;

        if (overlayOpen) {
          violationStartTimeRef.current = null;
          consecutiveOkFramesRef.current = 0;
          multiPersonConsecutiveTicksRef.current = 0;
          identityMismatchConsecutiveTicksRef.current = 0;
          backgroundMismatchStreakRef.current = 0;
          bgReminderStartMsRef.current = null;
          publishBackgroundCountdown(null);
          deviceTrackerRef.current = createDeviceConsecutiveTracker();
          return;
        }

        // Keep live 3s background countdown smooth on 250ms ticks while reminder is active
        if (bgReminderStartMsRef.current !== null) {
          const elapsedReminder = nowMs - bgReminderStartMsRef.current;
          if (elapsedReminder < LOCATION_REMINDER_DURATION_MS) {
            const remSec = Math.max(
              1,
              Math.ceil(
                (LOCATION_REMINDER_DURATION_MS - elapsedReminder) / 1000
              )
            );
            publishBackgroundCountdown(remSec);
          }
        }

        const video = videoRef.current;
        const videoReady = Boolean(
          video &&
            video.readyState >= 2 &&
            video.videoWidth > 0 &&
            video.videoHeight > 0
        );

        if (!videoReady || !video) {
          return;
        }

        const elapsedSinceStart = nowMs - examStartedAtRef.current;
        const pastGrace = elapsedSinceStart >= STARTUP_GRACE_MS;

        let didIdentityMathThisTick = false;

        // ============================================================================
        // STEP A: Shared 250ms FaceLandmarker Pass (Feeds Head Turn/Pitch, Multi-Person & Identity)
        // ============================================================================
        if (
          !faceAnalysisInFlightRef.current &&
          visionStatusRef.current === "active" &&
          landmarkerRef.current
        ) {
          faceAnalysisInFlightRef.current = true;
          try {
            const monotonicMs = Math.max(
              lastFaceMonoMs + 1,
              Math.round(nowPerf)
            );
            lastFaceMonoMs = monotonicMs;

            const telemetry = analyzeHeadAndGaze(
              landmarkerRef.current,
              video,
              monotonicMs
            );
            const prev = gazeTelemetryRef.current;
            gazeTelemetryRef.current = telemetry;

            activeFaceBoxRef.current =
              telemetry.faceCount >= 1 && telemetry.primaryLandmarks
                ? computeFaceBoxFromLandmarks(telemetry.primaryLandmarks)
                : null;

            if (
              prev.status !== telemetry.status ||
              prev.reason !== telemetry.reason ||
              prev.faceCount !== telemetry.faceCount
            ) {
              setGazeTelemetry(telemetry);
              setLiveFaceCount(telemetry.faceCount);
            }

            // ------------------------------------------------------------------------
            // CHECK 1: Sudden Multiple People Detection (2 consecutive 250ms ticks, < 1s)
            // ------------------------------------------------------------------------
            if (telemetry.faceCount >= 2) {
              identityMismatchConsecutiveTicksRef.current = 0;
              if (pastGrace && !inContinueCooldown) {
                multiPersonConsecutiveTicksRef.current += 1;
                if (
                  multiPersonConsecutiveTicksRef.current >=
                  MULTI_PERSON_CONSECUTIVE_TICKS
                ) {
                  multiPersonConsecutiveTicksRef.current = 0;
                  setPreWarningCategory("multiple_faces", null);
                  setIdentityGuardStatus("multiple_people");
                  void recordIdentityViolationStrike(
                    "multiple_people",
                    `${telemetry.faceCount} people detected in frame`
                  );
                }
              }
            } else {
              if (multiPersonConsecutiveTicksRef.current > 0) {
                multiPersonConsecutiveTicksRef.current = 0;
                setPreWarningCategory("multiple_faces", null);
              }
              if (
                telemetry.faceCount === 1 &&
                identityMismatchConsecutiveTicksRef.current === 0
              ) {
                setIdentityGuardStatus("verified");
              }
            }

            // ------------------------------------------------------------------------
            // CHECK 2: Head Turn (Left/Right) + Pitch (Up/Down) (1s Wait -> Strike in 2nd Second)
            // ------------------------------------------------------------------------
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
                // Head turned left/right (|yaw| > 24°) or tilted up (> +18°) / down (< -20°):
                // 0.0s - 1.0s: subtle amber warning at 0.5s; 0 strikes if corrected before 1.0s
                // >= 1.15s (in the 2nd second): immediately fire gaze_away violation strike
                if (elapsedMs >= GAZE_AWAY_CONTINUOUS_MS) {
                  violationStartTimeRef.current = null;
                  activeFaceViolationModeRef.current = null;
                  setPreWarningCategory("gaze_away", null);
                  void recordFaceViolationStrike(telemetry);
                } else if (elapsedMs >= GAZE_AWAY_WARNING_MS) {
                  setPreWarningCategory(
                    "gaze_away",
                    "Keep your face straight toward the screen"
                  );
                }
              }
            } else {
              // Student returned to centered frontal pose -> clear immediately with 0 strikes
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

            // ------------------------------------------------------------------------
            // CHECK 3: Sudden Unauthorized Person / Face Mismatch (< 1s, 2 Frontal Ticks, 3 Chances)
            // Strict Frontal Gate: ONLY evaluate when 1 face is present, centered, and frontal
            // (|yaw| <= 22°, |pitch| <= 18°) so head turns never trigger a false face_mismatch.
            // ------------------------------------------------------------------------
            if (
              telemetry.faceCount === 1 &&
              telemetry.status === "ok" &&
              telemetry.primaryLandmarks &&
              telemetry.poseGate?.isFrontalAndValid
            ) {
              didIdentityMathThisTick = true;
              const aspect =
                video.videoHeight > 0
                  ? video.videoWidth / video.videoHeight
                  : 1.333;

              const liveGeom = computeMediaPipeGeometryDescriptor(
                telemetry.primaryLandmarks,
                aspect
              );

              if (
                !appearanceCanvasRef.current &&
                typeof document !== "undefined"
              ) {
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

              // Trigger background 128-D descriptor sync when due
              triggerBackgroundFaceDescriptorSync(video, nowMs);

              if (
                pastGrace &&
                !inContinueCooldown &&
                baselineGeometryLockedRef.current &&
                baselineAppearanceLockedRef.current &&
                baselineGeometryRef.current &&
                baselineAppearanceRef.current &&
                liveGeom.length > 0 &&
                liveApp.length > 0
              ) {
                const geomSim = compareGeometryDescriptors(
                  liveGeom,
                  baselineGeometryRef.current
                );
                const appSim = compareAppearanceSignatures(
                  liveApp,
                  baselineAppearanceRef.current
                );
                const combinedBiometricSim = geomSim * 0.6 + appSim * 0.4;

                const faceApiMatch = latestFaceApiMatchRef.current;
                const faceApiFresh =
                  faceApiMatch !== null &&
                  nowMs - faceApiMatch.updatedAt < 4500;

                const isFaceApiMismatch =
                  faceApiFresh &&
                  (faceApiMatch.distance >
                    IDENTITY_MISMATCH_DISTANCE_THRESHOLD ||
                    faceApiMatch.cosineSimilarity <
                      IDENTITY_COSINE_MIN_THRESHOLD);

                const isFastBiometricMismatch =
                  combinedBiometricSim < IDENTITY_GEOMETRY_MIN_SIMILARITY;

                // Require clear mismatch from either fresh 128-D descriptor + biometric signature
                // or a sharp drop in 3D pose-normalized geometry and illumination-normalized appearance (< 60%)
                const isClearFrontalMismatch = faceApiFresh
                  ? isFaceApiMismatch && combinedBiometricSim < 0.68
                  : isFastBiometricMismatch;

                const approxMatchPct = faceApiFresh
                  ? faceApiMatch.similarityPercent
                  : Math.round(
                      Math.max(0, Math.min(100, combinedBiometricSim * 100))
                    );
                publishIdentityMatchPercent(approxMatchPct);

                if (isClearFrontalMismatch) {
                  identityMismatchConsecutiveTicksRef.current += 1;
                  if (
                    identityMismatchConsecutiveTicksRef.current >=
                    IDENTITY_MISMATCH_CONSECUTIVE_TICKS
                  ) {
                    identityMismatchConsecutiveTicksRef.current = 0;
                    setPreWarningCategory("face_mismatch", null);
                    setIdentityGuardStatus("mismatch");
                    void recordIdentityViolationStrike(
                      "identity_mismatch",
                      `Frontal face biometric mismatch (${approxMatchPct}% match)`
                    );
                  }
                } else {
                  if (identityMismatchConsecutiveTicksRef.current > 0) {
                    identityMismatchConsecutiveTicksRef.current = 0;
                  }
                  setPreWarningCategory("face_mismatch", null);
                  setIdentityGuardStatus("verified");
                }
              }
            } else {
              // Face not frontal/single -> do NOT accumulate mismatch ticks from head turns
              identityMismatchConsecutiveTicksRef.current = 0;
            }
          } catch (err) {
            console.warn("FaceLandmarker frame analysis error:", err);
          } finally {
            faceAnalysisInFlightRef.current = false;
          }
        }

        if (inContinueCooldown) {
          return;
        }

        // ============================================================================
        // STEP B: Staggered Secondary Checks (Never run Location & ObjectDetector on same tick)
        // ============================================================================
        const locationDue =
          nowMs - lastLocationSampleAt >= LOCATION_BG_CHECK_INTERVAL_MS;
        const phoneDue =
          pastGrace && nowMs - lastPhoneScanAt >= PHONE_SCAN_INTERVAL_MS;

        if (phoneDue && !didIdentityMathThisTick) {
          lastPhoneScanAt = nowMs;
          runPhoneSubTick(video, nowMs);
        } else if (locationDue) {
          lastLocationSampleAt = nowMs;
          runLocationSubTick(video, nowMs);
        } else if (phoneDue) {
          lastPhoneScanAt = nowMs;
          runPhoneSubTick(video, nowMs);
        }
      } finally {
        isTickRunningRef.current = false;
        scheduleNextTick(FACE_DETECTION_INTERVAL_MS);
      }
    };

    const stopWatchers = () => {
      if (unifiedTickTimerRef.current !== null) {
        window.clearTimeout(unifiedTickTimerRef.current);
        unifiedTickTimerRef.current = null;
      }
      if (locationCanvasRef.current) {
        locationCanvasRef.current.width = 0;
        locationCanvasRef.current.height = 0;
        locationCanvasRef.current = null;
      }
      locationBaselineRef.current = null;
      locationBaselineSamplesRef.current = [];
      allCalibrationFrames = [];
      bgReminderStartMsRef.current = null;
      locationCheckInFlightRef.current = false;
    };
    stopLocationWatchersRef.current = stopWatchers;

    scheduleNextTick(120);

    return () => {
      cancelled = true;
      stopWatchers();
      stopLocationWatchersRef.current = null;
      isTickRunningRef.current = false;
      isPhoneCheckBusyRef.current = false;
      disposePhoneGuardTracker(phoneTrackerRef.current);
      phoneTrackerRef.current = null;
    };
  }, [
    enabled,
    hasAnyOverlayOpen,
    publishBackgroundCountdown,
    publishIdentityMatchPercent,
    recordFaceViolationStrike,
    recordIdentityViolationStrike,
    setPreWarningCategory,
    videoRef,
  ]);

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
    bgReminderStartMsRef.current = null;
    publishBackgroundCountdown(null);
    multiPersonConsecutiveTicksRef.current = 0;
    identityMismatchConsecutiveTicksRef.current = 0;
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
  }, [publishBackgroundCountdown]);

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

  const dismissFaceAlert = React.useCallback(() => {
    if (faceAlertTimerRef.current !== null) {
      window.clearTimeout(faceAlertTimerRef.current);
      faceAlertTimerRef.current = null;
    }
    setFaceAlert(null);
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
    subscribeBackgroundCountdown,
    faceAlert,
    dismissFaceAlert,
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
