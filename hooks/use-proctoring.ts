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
  captureVideoFrameBlobDataUrl,
  captureVideoFrameDataUrl,
  compareFaceDescriptors,
  extractFastFaceDescriptor,
  loadFaceApiModels,
} from "@/lib/proctoring/face-recognition";
import {
  analyzeHeadAndGaze,
  averageNumericVectors,
  blendGeometryBaseline,
  buildSideBySideIdentityCompositeDataUrl,
  captureCroppedFace256DataUrl,
  clampCameraPitchOffset,
  clampCameraYawOffset,
  clampCheekBalanceOffset,
  closeHeadGazeTracker,
  computeMediaPipeGeometryDescriptor,
  computeNormalized3DLandmarkAnomalyDistance,
  createInitialHeadPoseBaseline,
  createInitialHeadPoseEmaState,
  FACE_DESKTOP_INTERVAL_MS,
  FACE_INFERENCE_SLOW_THRESHOLD_MS,
  FACE_MOBILE_INTERVAL_MS,
  FACE_MOBILE_SLOW_INTERVAL_MS,
  FACE_VIOLATION_CONSECUTIVE_TICKS,
  getActiveHeadGazeTracker,
  HEAD_POSE_CALIBRATION_FRAMES,
  HEAD_POSE_PITCH_HOLD_MS,
  HEAD_POSE_YAW_CLEAR_HOLD_MS,
  HEAD_POSE_YAW_CLEAR_TICKS,
  HEAD_POSE_YAW_SLIGHT_HOLD_MS,
  HEAD_POSE_YAW_SLIGHT_TICKS,
  HEAD_YAW_CLEAR_FAST_DEG,
  loadHeadGazeTracker,
  reloadHeadGazeTrackerCpuFallback,
  type GazeTelemetry,
  type HeadPoseBaseline,
  type HeadPoseEmaState,
  type Step1ViolationCode,
} from "@/lib/proctoring/head-gaze-tracker";
import {
  areLocationFramesStable,
  averageLocationFrames,
  captureLocationFrame,
  classifyBackgroundChangeTier,
  computeFaceBoxFromLandmarks,
  computeMedian,
  evaluateBlockGridBackground,
  LOCATION_BASELINE_MAX_WAIT_MS,
  LOCATION_BASELINE_STABLE_FRAMES_REQUIRED,
  LOCATION_BG_CHECK_INTERVAL_MS,
  LOCATION_FACE_MASK_FALLBACK_MS,
  LOCATION_GRID_HEIGHT,
  LOCATION_GRID_WIDTH,
  LOCATION_MEDIAN_WINDOW_SIZE,
  LOCATION_NOISE_FLOOR_FRAMES_REQUIRED,
  LOCATION_REMINDER_DURATION_MS,
  LOCATION_STRIKE_COOLDOWN_MS,
  LOCATION_TIER2_CONSECUTIVE_REQUIRED,
  LOCATION_TIER3_CONSECUTIVE_REQUIRED,
  measureStationaryNoiseFloor,
  type BackgroundChangeTier,
  type FaceBoundingBox,
  type LocationBaselineModel,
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
  buildMultiViewCompositeSnapshotAsync,
  closeObjectDetector,
  createDeviceConsecutiveTracker,
  createPhoneGuardTracker,
  DEVICE_AI_MIN_CONFIDENCE,
  DEVICE_VERIFY_COOLDOWN_MS,
  disposePhoneGuardTracker,
  EARBUD_AI_MIN_CONFIDENCE,
  evaluateStage1ElectronicCandidateFrame,
  getActiveObjectDetector,
  loadObjectDetector,
  PHONE_SCAN_INTERVAL_MS,
  PHONE_SLOW_INFERENCE_THRESHOLD_MS,
  PHONE_SLOW_SCAN_INTERVAL_MS,
  PHONE_STRIKE_COOLDOWN_MS,
  reloadObjectDetectorCpuFallback,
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

export type ProctoringCategoryKey =
  | "head_pose"
  | "multiple_people"
  | "unauthorized_person"
  | "background_change"
  | "voice_context"
  | "screen_security"
  | "electronic_device";

export type CategoryStrikeMap = Record<ProctoringCategoryKey, number>;

export const CATEGORY_STRIKE_LIMIT = 3;

export const DEFAULT_CATEGORY_STRIKES: CategoryStrikeMap = {
  head_pose: 0,
  multiple_people: 0,
  unauthorized_person: 0,
  background_change: 0,
  voice_context: 0,
  screen_security: 0,
  electronic_device: 0,
};

export const PROCTORING_CATEGORY_TITLES: Record<ProctoringCategoryKey, string> = {
  head_pose: "Head Posture Violation",
  multiple_people: "Multiple People Detected",
  unauthorized_person: "Unauthorized Person Detected",
  background_change: "Background Changed (>60%)",
  voice_context: "Voice Violation Detected",
  screen_security: "Screen Security Violation",
  electronic_device: "Electronic Device Detected",
};

export interface ActiveViolationCardState {
  id: string;
  category: ProctoringCategoryKey;
  categoryTitle: string;
  detail: string;
  violationType: ViolationType;
  strikeNumber: number; // 1, 2, or 3
  maxStrikes: number; // 3
  isTerminated: boolean; // true when strikeNumber >= 3
  timestamp: number;
  requiresFullscreenRestore?: boolean;
}

export interface MaxStrikesTerminationPayload {
  reason: string;
  terminatedCategory: ProctoringCategoryKey;
  terminatedCategoryTitle: string;
  strikes: number;
  faceStrikes: number;
  audioStrikes: number;
  deviceStrikes: number;
  locationStrikes: number;
  identityStrikes?: number;
  categoryStrikes: CategoryStrikeMap;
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
  initialCategoryStrikes?: Partial<CategoryStrikeMap>;
  enrolledDescriptor?: number[] | null;
  activeQuestion?: { text: string; options: string[] } | null;
  onFaceStrikeLogged?: (nextFaceStrikes: number, code: Step1ViolationCode) => void;
  onAudioStrikeLogged?: (nextAudioStrikes: number) => void;
  onDeviceStrikeLogged?: (nextDeviceStrikes: number) => void;
  onLocationStrikeLogged?: (nextLocationStrikes: number) => void;
  onCategoryStrikeLogged?: (
    category: ProctoringCategoryKey,
    nextCategoryStrikes: number,
    allCategoryStrikes: CategoryStrikeMap
  ) => void;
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

export interface BackgroundBannerLiveState {
  tier: BackgroundChangeTier;
  changePercent: number;
  remainingSec: number | null;
}

const GAZE_STRIKE_COOLDOWN_MS = 6_000; // 6-second cooldown for gaze_away strikes
const NO_FACE_WARNING_MS = 2000; // Stage-1 yellow warning at 2.0s of missing face
const NO_FACE_CONTINUOUS_MS = 4500; // Stage-2 strike after 4.5s continuous missing face
const MULTI_PERSON_CONSECUTIVE_TICKS = FACE_VIOLATION_CONSECUTIVE_TICKS; // 3 consecutive high-speed ticks (< 0.5s) -> multiple_faces strike
const MULTI_PERSON_STRIKE_COOLDOWN_MS = 10_000; // 10-second cooldown for multiple_faces strikes
const IDENTITY_CHECK_INTERVAL_MS = 1000; // Background 128-D face descriptor sync cadence
const IDENTITY_ENROLLMENT_FRAMES_REQUIRED = 6; // 6 clean frontal frames for local 3D geometry anomaly baseline
const IDENTITY_STRIKE_COOLDOWN_MS = 10_000; // 10-second cooldown for face_mismatch strikes (3 chances)
const IDENTITY_MISMATCH_DISTANCE_THRESHOLD = 0.56; // Adaptive baseline tolerance for glasses/lighting shifts
const IDENTITY_COSINE_MIN_THRESHOLD = 0.69; // Adaptive cosine threshold for warm/cool room lighting
const IDENTITY_VERIFY_COOLDOWN_MS = 6_000; // 6-second minimum cooldown between /api/proctoring/verify-identity calls
const IDENTITY_VERIFY_TIMEOUT_MS = 5_000; // 5000ms AbortController timeout for /api/proctoring/verify-identity
const IDENTITY_ANOMALY_SUPPRESS_AFTER_SAME_MS = 12_000; // Suppress local anomaly re-checks for 12s after AI confirms same person
const IDENTITY_SAFETY_SWEEP_INTERVAL_MS = 25_000; // Low-frequency 25-second safety sweep while frontal
const IDENTITY_ABSENCE_REENTRY_THRESHOLD_MS = 700; // >= 0.7s face absence triggers immediate AI verify on first frontal re-entry
const IDENTITY_LOCAL_ANOMALY_HOLD_MS = 900; // >= 900ms continuous sharp 3D landmark divergence triggers AI verification
const IDENTITY_LOCAL_ANOMALY_DISTANCE_THRESHOLD = 0.088; // Normalized 3D landmark divergence threshold for quiet anomaly hint
const IDENTITY_AI_STRIKE_MIN_CONFIDENCE = 0.8; // Require confidence >= 0.80 when AI returns isSamePerson === false
const TAB_SWITCH_GRACE_MS = 2000; // 2.0s grace period before logging tab_switch
const WINDOW_BLUR_GRACE_MS = 3500; // 3.5s grace period before logging lost_focus on window.blur
const PER_VIOLATION_STRIKE_COOLDOWN_MS = 10_000; // 10s default per-violation-type cooldown
const SCREEN_SHIELD_COOLDOWN_MS = 10_000; // 10s cooldown for screenshot / print / tampering strikes
const AUDIO_STRIKE_COOLDOWN_MS = 6_000; // Responsive 6-second cooldown between spoken context-word strikes (resets on question change)
const SPOKEN_STARTUP_GRACE_MS = 1500; // Brief 1.5s startup settle for speech recognition
const CONSECUTIVE_OK_RESET_FRAMES = 1; // Immediate reset when student returns to normal posture
const CONTINUE_COOLDOWN_MS = 3000; // 3.0s settle grace after clicking Acknowledge & Resume Exam
const STARTUP_GRACE_MS = 2500; // 2.5s startup calibration & grace period

export function useProctoring(options: UseProctoringOptions) {
  const {
    enabled,
    examId,
    attemptId,
    studentId,
    studentName,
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
    initialCategoryStrikes,
    enrolledDescriptor = null,
    onFaceStrikeLogged,
    onAudioStrikeLogged,
    onDeviceStrikeLogged,
    onLocationStrikeLogged,
    onCategoryStrikeLogged,
    onMaxStrikesReached,
    onNetworkUnstable,
  } = options;

  // Coarse UI status states (never updated on every video/audio frame)
  const [visionStatus, setVisionStatus] =
    React.useState<VisionEngineStatus>("loading");
  const [visionError, setVisionError] = React.useState<string | null>(null);
  const [modelsLoading, setModelsLoading] = React.useState(true);
  const [modelStatus, setModelStatus] = React.useState(
    "Loading AI FaceLandmarker..."
  );
  const [fallbackNotices, setFallbackNotices] = React.useState<string[]>([]);
  const [gazeTelemetry] = React.useState<GazeTelemetry>({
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
  const bgBannerStateRef = React.useRef<BackgroundBannerLiveState | null>(null);
  const bgBannerListenersRef = React.useRef<
    Set<(state: BackgroundBannerLiveState | null) => void>
  >(new Set());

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
  const latestLocationGray64x48Ref = React.useRef<Float32Array | null>(null);
  const isAudioCheckInFlightRef = React.useRef(false);
  const lastMobileAudioClipAtRef = React.useRef<number>(0);
  const mobileAudioAbortRef = React.useRef<AbortController | null>(null);
  const [screenShieldAlert, setScreenShieldAlert] =
    React.useState<ScreenShieldAlertState | null>(null);
  const screenShieldAlertTimerRef = React.useRef<number | null>(null);
  const [isFullscreenExited, setIsFullscreenExited] = React.useState(false);

  // Strictly isolated 7-category per-category strike counters (each capped at 3/3)
  const resolvedInitialCategoryStrikes = React.useMemo<CategoryStrikeMap>(
    () => ({
      head_pose: Math.max(
        0,
        initialCategoryStrikes?.head_pose ?? initialFaceStrikes ?? 0
      ),
      multiple_people: Math.max(
        0,
        initialCategoryStrikes?.multiple_people ?? 0
      ),
      unauthorized_person: Math.max(
        0,
        initialCategoryStrikes?.unauthorized_person ??
          initialIdentityStrikes ??
          0
      ),
      background_change: Math.max(
        0,
        initialCategoryStrikes?.background_change ??
          initialLocationStrikes ??
          0
      ),
      voice_context: Math.max(
        0,
        initialCategoryStrikes?.voice_context ?? initialAudioStrikes ?? 0
      ),
      screen_security: Math.max(
        0,
        initialCategoryStrikes?.screen_security ?? 0
      ),
      electronic_device: Math.max(
        0,
        initialCategoryStrikes?.electronic_device ?? initialDeviceStrikes ?? 0
      ),
    }),
    [
      initialAudioStrikes,
      initialCategoryStrikes,
      initialDeviceStrikes,
      initialFaceStrikes,
      initialIdentityStrikes,
      initialLocationStrikes,
    ]
  );

  const [categoryStrikes, setCategoryStrikes] =
    React.useState<CategoryStrikeMap>(resolvedInitialCategoryStrikes);
  const categoryStrikesRef = React.useRef<CategoryStrikeMap>(
    resolvedInitialCategoryStrikes
  );

  const [activeViolationCard, setActiveViolationCard] =
    React.useState<ActiveViolationCardState | null>(null);
  const activeViolationCardRef =
    React.useRef<ActiveViolationCardState | null>(null);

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
  const [liveFaceCount] = React.useState(1);
  const [identityGuardStatus, setIdentityGuardStatus] =
    React.useState<IdentityGuardStatus>("verified");
  const identityMatchPercentRef = React.useRef<number>(100);
  const identityMatchListenersRef = React.useRef<Set<(pct: number) => void>>(
    new Set()
  );
  const gazeTelemetryListenersRef = React.useRef<
    Set<(telemetry: GazeTelemetry) => void>
  >(new Set());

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
  const yawViolationStreakRef = React.useRef<number>(0);
  const yawViolationStartRef = React.useRef<number | null>(null);
  const headPoseConsecutiveTicksRef = React.useRef<number>(0);
  const headPoseHoldStartPerfRef = React.useRef<number | null>(null);
  const headPoseEmaRef = React.useRef<HeadPoseEmaState>(
    createInitialHeadPoseEmaState()
  );
  const prevFaceCenterRef = React.useRef<{ x: number; y: number } | null>(null);
  const geometrySamplesRef = React.useRef<number[][]>([]);
  const baselineGeometryRef = React.useRef<number[] | null>(null);
  const baselineGeometryLockedRef = React.useRef(false);
  const referenceFaceBase64Ref = React.useRef<string | null>(null);
  const referenceFaceImgRef = React.useRef<HTMLImageElement | null>(null);
  const isIdentityVerifyInFlightRef = React.useRef<boolean>(false);
  const identityVerifyAbortRef = React.useRef<AbortController | null>(null);
  const lastIdentityVerifyAtRef = React.useRef<number>(0);
  const lastIdentitySafetySweepAtRef = React.useRef<number>(0);
  const suppressLocalIdentityAnomalyUntilRef = React.useRef<number>(0);
  const faceAbsenceStartedPerfRef = React.useRef<number | null>(null);
  const pendingReEntryVerifyRef = React.useRef<boolean>(false);
  const pendingPostMultiPersonVerifyRef = React.useRef<boolean>(false);
  const localIdentityAnomalyStartPerfRef = React.useRef<number | null>(null);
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
  const referenceCropCanvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const identityCompositeCanvasRef = React.useRef<HTMLCanvasElement | null>(null);

  // Tight neutral straight-ahead calibration (clamped ±5° yaw, ±12° pitch, ±0.06 cheekBalance over first 6 frontal frames)
  const headPoseBaselineRef = React.useRef<HeadPoseBaseline>(
    createInitialHeadPoseBaseline()
  );
  const headPoseBaselineSamplesRef = React.useRef<
    Array<{
      rawYawDeg: number;
      rawPitchDeg: number;
      cheekBalance: number;
    }>
  >([]);
  const lastDiagLogAtRef = React.useRef<Record<string, number>>({});

  // Step 3 refs (Device Detector & Percentage-Based 3-Tier Location Guard)
  const deviceTrackerRef = React.useRef(createDeviceConsecutiveTracker());
  const locationBaselineRef = React.useRef<LocationBaselineModel | null>(null);
  const locationPendingBaselineFrameRef =
    React.useRef<LocationFrameData | null>(null);
  const locationBaselineSamplesRef = React.useRef<LocationFrameData[]>([]);
  const locationNoiseFloorSamplesRef = React.useRef<LocationFrameData[]>([]);
  const bgPercentWindowRef = React.useRef<number[]>([]);
  const activeFaceBoxRef = React.useRef<FaceBoundingBox | null>(null);
  const lastKnownFaceBoxRef = React.useRef<FaceBoundingBox | null>(null);
  const lastKnownFaceBoxAtRef = React.useRef<number>(0);
  const bgTier2StreakRef = React.useRef<number>(0);
  const bgTier3StreakRef = React.useRef<number>(0);
  const majorBgChangeStartRef = React.useRef<number | null>(null);
  const pendingLocationRecalibrationRef = React.useRef<boolean>(false);
  const lastLocationStrikeAtRef = React.useRef<number>(0);
  const locationCheckInFlightRef = React.useRef<boolean>(false);
  const faceAnalysisInFlightRef = React.useRef<boolean>(false);
  const isTickRunningRef = React.useRef<boolean>(false);
  const unifiedTickTimerRef = React.useRef<number | null>(null);
  const loopTickCountRef = React.useRef<number>(0);
  const latestBgChangePercentRef = React.useRef<number>(0);
  const lastHealthLogAtRef = React.useRef<number>(0);
  const faceConsecutiveErrorsRef = React.useRef<number>(0);
  const faceCpuRecoveryAttemptedRef = React.useRef<boolean>(false);
  const objectConsecutiveErrorsRef = React.useRef<number>(0);
  const objectCpuRecoveryAttemptedRef = React.useRef<boolean>(false);
  const streamRef = React.useRef<MediaStream | null>(stream);
  React.useEffect(() => {
    streamRef.current = stream;
  }, [stream]);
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
  const onCategoryStrikeLoggedRef = React.useRef(onCategoryStrikeLogged);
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
    onCategoryStrikeLoggedRef.current = onCategoryStrikeLogged;
  }, [onCategoryStrikeLogged]);
  React.useEffect(() => {
    onMaxStrikesReachedRef.current = onMaxStrikesReached;
  }, [onMaxStrikesReached]);

  React.useEffect(() => {
    const next: CategoryStrikeMap = {
      head_pose: Math.max(
        categoryStrikesRef.current.head_pose,
        resolvedInitialCategoryStrikes.head_pose
      ),
      multiple_people: Math.max(
        categoryStrikesRef.current.multiple_people,
        resolvedInitialCategoryStrikes.multiple_people
      ),
      unauthorized_person: Math.max(
        categoryStrikesRef.current.unauthorized_person,
        resolvedInitialCategoryStrikes.unauthorized_person
      ),
      background_change: Math.max(
        categoryStrikesRef.current.background_change,
        resolvedInitialCategoryStrikes.background_change
      ),
      voice_context: Math.max(
        categoryStrikesRef.current.voice_context,
        resolvedInitialCategoryStrikes.voice_context
      ),
      screen_security: Math.max(
        categoryStrikesRef.current.screen_security,
        resolvedInitialCategoryStrikes.screen_security
      ),
      electronic_device: Math.max(
        categoryStrikesRef.current.electronic_device,
        resolvedInitialCategoryStrikes.electronic_device
      ),
    };
    categoryStrikesRef.current = next;
    setCategoryStrikes(next);
  }, [resolvedInitialCategoryStrikes]);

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

  // Clean StrictMode-safe activation reset whenever proctoring is enabled
  React.useEffect(() => {
    if (enabled) {
      maxStrikeTriggeredRef.current = false;
      isTickRunningRef.current = false;
      faceAnalysisInFlightRef.current = false;
      locationCheckInFlightRef.current = false;
      isPhoneCheckBusyRef.current = false;
      isVerifyInFlightRef.current = false;
      isIdentityVerifyInFlightRef.current = false;
      faceConsecutiveErrorsRef.current = 0;
      objectConsecutiveErrorsRef.current = 0;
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

  const publishBackgroundBanner = React.useCallback(
    (nextState: BackgroundBannerLiveState | null) => {
      const prev = bgBannerStateRef.current;
      const unchanged =
        (prev === null && nextState === null) ||
        (prev !== null &&
          nextState !== null &&
          prev.tier === nextState.tier &&
          prev.changePercent === nextState.changePercent &&
          prev.remainingSec === nextState.remainingSec);
      if (!unchanged) {
        bgBannerStateRef.current = nextState;
        bgBannerListenersRef.current.forEach((cb) => cb(nextState));
      }
    },
    []
  );

  const subscribeBackgroundBanner = React.useCallback(
    (listener: (state: BackgroundBannerLiveState | null) => void) => {
      bgBannerListenersRef.current.add(listener);
      listener(bgBannerStateRef.current);
      return () => {
        bgBannerListenersRef.current.delete(listener);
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

  const publishGazeTelemetry = React.useCallback(
    (nextTelemetry: GazeTelemetry) => {
      gazeTelemetryListenersRef.current.forEach((cb) => cb(nextTelemetry));
    },
    []
  );

  const subscribeGazeTelemetry = React.useCallback(
    (listener: (telemetry: GazeTelemetry) => void) => {
      gazeTelemetryListenersRef.current.add(listener);
      listener(gazeTelemetryRef.current);
      return () => {
        gazeTelemetryListenersRef.current.delete(listener);
      };
    },
    []
  );

  const hasAnyOverlayOpen = React.useCallback(() => {
    return Boolean(
      activeViolationCardRef.current ||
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
      activeViolationCard ||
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
    activeViolationCard,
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
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(clearFlag);
      });
    } else {
      setTimeout(clearFlag, 16);
    }
  }, []);

  const openViolationCard = React.useCallback(
    (card: ActiveViolationCardState) => {
      markInternalOverlayMutation();
      activeViolationCardRef.current = card;
      setActiveViolationCard(card);
    },
    [markInternalOverlayMutation]
  );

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
  const shutdownAllResources = React.useCallback(
    (keepViolationCardOpen = false) => {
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
      publishBackgroundBanner(null);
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

      if (identityVerifyAbortRef.current) {
        try {
          identityVerifyAbortRef.current.abort();
        } catch {
          // Ignore abort error
        }
        identityVerifyAbortRef.current = null;
      }
      isIdentityVerifyInFlightRef.current = false;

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
      if (referenceCropCanvasRef.current) {
        referenceCropCanvasRef.current.width = 0;
        referenceCropCanvasRef.current.height = 0;
        referenceCropCanvasRef.current = null;
      }
      if (identityCompositeCanvasRef.current) {
        identityCompositeCanvasRef.current.width = 0;
        identityCompositeCanvasRef.current.height = 0;
        identityCompositeCanvasRef.current = null;
      }
      disposePhoneGuardTracker(phoneTrackerRef.current);
      phoneTrackerRef.current = null;
      locationBaselineRef.current = null;
      locationPendingBaselineFrameRef.current = null;
      locationBaselineSamplesRef.current = [];
      locationNoiseFloorSamplesRef.current = [];
      bgPercentWindowRef.current = [];
      activeFaceBoxRef.current = null;
      lastKnownFaceBoxRef.current = null;
      lastKnownFaceBoxAtRef.current = 0;
      bgTier2StreakRef.current = 0;
      bgTier3StreakRef.current = 0;
      majorBgChangeStartRef.current = null;
      pendingLocationRecalibrationRef.current = false;
      headPoseBaselineRef.current = createInitialHeadPoseBaseline();
      headPoseBaselineSamplesRef.current = [];
      headPoseEmaRef.current = createInitialHeadPoseEmaState();
      yawViolationStreakRef.current = 0;
      yawViolationStartRef.current = null;
      headPoseConsecutiveTicksRef.current = 0;
      headPoseHoldStartPerfRef.current = null;
      faceAbsenceStartedPerfRef.current = null;
      pendingReEntryVerifyRef.current = false;
      pendingPostMultiPersonVerifyRef.current = false;
      localIdentityAnomalyStartPerfRef.current = null;
      prevFaceCenterRef.current = null;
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

      if (!keepViolationCardOpen) {
        markInternalOverlayMutation();
        activeViolationCardRef.current = null;
        setActiveViolationCard(null);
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
    },
    [audioContext, markInternalOverlayMutation, publishBackgroundBanner, stream]
  );

  const shutdownAllResourcesRef = React.useRef(shutdownAllResources);
  React.useEffect(() => {
    shutdownAllResourcesRef.current = shutdownAllResources;
  }, [shutdownAllResources]);

  // StrictMode-safe genuine unmount cleanup:
  // Uses empty deps + mounted ref + 500ms confirmation so React 19 StrictMode simulated remounts
  // or callback updates NEVER flip maxStrikeTriggeredRef or close live MediaPipe models / MediaStream tracks.
  const isHookMountedRef = React.useRef(true);
  const unmountCleanupTimerRef = React.useRef<number | null>(null);
  React.useEffect(() => {
    isHookMountedRef.current = true;
    if (unmountCleanupTimerRef.current !== null) {
      window.clearTimeout(unmountCleanupTimerRef.current);
      unmountCleanupTimerRef.current = null;
    }
    return () => {
      isHookMountedRef.current = false;
      unmountCleanupTimerRef.current = window.setTimeout(() => {
        unmountCleanupTimerRef.current = null;
        if (!isHookMountedRef.current) {
          shutdownAllResourcesRef.current(false);
        }
      }, 500);
    };
  }, []);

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

  const captureSnapshotAsync = React.useCallback(async () => {
    if (
      videoRef.current &&
      videoRef.current.readyState >= 2 &&
      videoRef.current.videoWidth > 0 &&
      typeof document !== "undefined"
    ) {
      if (!snapshotCanvasRef.current) {
        snapshotCanvasRef.current = document.createElement("canvas");
      }
      // Async canvas.toBlob evidence snapshot: max 320px width, JPEG quality 0.5 (~10-20 KB)
      return captureVideoFrameBlobDataUrl(
        videoRef.current,
        320,
        0.5,
        snapshotCanvasRef.current
      );
    }
    return null;
  }, [videoRef]);

  const computeHighestCategoryStrike = React.useCallback(
    (map: CategoryStrikeMap = categoryStrikesRef.current) => {
      return Math.max(
        map.head_pose,
        map.multiple_people,
        map.unauthorized_person,
        map.background_change,
        map.voice_context,
        map.screen_security,
        map.electronic_device
      );
    },
    []
  );

  // Non-strike browser warnings (e.g. fullscreen exit, copy/paste blocked keys)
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
        return;
      }
      cooldownMapRef.current[params.type] = now;

      setRecentAlert(params.description);
      if (recentAlertTimerRef.current !== null) {
        window.clearTimeout(recentAlertTimerRef.current);
      }
      recentAlertTimerRef.current = window.setTimeout(() => {
        recentAlertTimerRef.current = null;
        setRecentAlert(null);
      }, 5000);

      const snapshotDataUrl = await captureSnapshotAsync();
      await persistViolationResilient({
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
    },
    [
      attemptId,
      captureSnapshotAsync,
      enabled,
      examId,
      persistViolationResilient,
      studentId,
      studentName,
    ]
  );

  const formatChanceMessage = React.useCallback(
    (strikeNumber: number, maxChances: number) => {
      const remaining = Math.max(0, maxChances - strikeNumber);
      if (remaining <= 0) {
        return `Strike ${strikeNumber} of ${maxChances} — Exam Terminated`;
      }
      if (remaining === 1) {
        return `Strike ${strikeNumber} of ${maxChances} — Final warning (1 chance remaining)`;
      }
      return `Strike ${strikeNumber} of ${maxChances} — ${remaining} chances remaining for this violation`;
    },
    []
  );

  /**
   * PART 1 & PART 2: Unified Per-Category 3-of-3 Strike & Centered Square Violation Card Engine.
   * - Tracks 7 strictly independent category counters (`0/3 -> 1/3 -> 2/3 -> 3/3`).
   * - Never terminates the exam across mixed categories.
   * - Terminates ONLY when the single incremented category reaches `3 of 3`.
   * - Opens the centered square `<ViolationOverlayCard />` with blurred screen on every strike.
   */
  const commitCategoryStrike = React.useCallback(
    async (params: {
      category: ProctoringCategoryKey;
      violationType: ViolationType;
      detail: string;
      logTypeLabel: string;
      requiresFullscreenRestore?: boolean;
      step1Code?: Step1ViolationCode;
    }) => {
      if (!enabled || maxStrikeTriggeredRef.current) {
        return;
      }

      const now = Date.now();
      const prevMap = categoryStrikesRef.current;
      const nextCatCount = Math.min(
        CATEGORY_STRIKE_LIMIT,
        (prevMap[params.category] ?? 0) + 1
      );
      const nextMap: CategoryStrikeMap = {
        ...prevMap,
        [params.category]: nextCatCount,
      };
      categoryStrikesRef.current = nextMap;
      setCategoryStrikes(nextMap);

      // Sync legacy 5 attempt fields for Supabase backward compatibility
      if (params.category === "head_pose") {
        faceStrikeCountRef.current = nextCatCount;
        setFaceStrikes(nextCatCount);
        onFaceStrikeLoggedRef.current?.(
          nextCatCount,
          params.step1Code ?? "HEAD_TURNED"
        );
      } else if (params.category === "voice_context") {
        audioStrikeCountRef.current = nextCatCount;
        setAudioStrikes(nextCatCount);
        onAudioStrikeLoggedRef.current?.(nextCatCount);
      } else if (params.category === "background_change") {
        locationStrikeCountRef.current = nextCatCount;
        setLocationStrikes(nextCatCount);
        onLocationStrikeLoggedRef.current?.(nextCatCount);
      } else if (
        params.category === "multiple_people" ||
        params.category === "unauthorized_person"
      ) {
        const nextIdentityMax = Math.max(
          nextMap.multiple_people,
          nextMap.unauthorized_person
        );
        identityStrikeCountRef.current = nextIdentityMax;
        setIdentityStrikes(nextIdentityMax);
      } else if (
        params.category === "screen_security" ||
        params.category === "electronic_device"
      ) {
        const nextDeviceMax = Math.max(
          nextMap.screen_security,
          nextMap.electronic_device
        );
        deviceStrikeCountRef.current = nextDeviceMax;
        setDeviceStrikes(nextDeviceMax);
        onDeviceStrikeLoggedRef.current?.(nextDeviceMax);
      }

      onCategoryStrikeLoggedRef.current?.(
        params.category,
        nextCatCount,
        nextMap
      );

      const categoryTitle = PROCTORING_CATEGORY_TITLES[params.category];
      const isTerminated = nextCatCount >= CATEGORY_STRIKE_LIMIT;
      const chanceSummary = formatChanceMessage(
        nextCatCount,
        CATEGORY_STRIKE_LIMIT
      );
      const fullDescription = `${categoryTitle}: ${params.detail} (${chanceSummary})`;

      const entry: ViolationLogEntry = {
        type: params.logTypeLabel,
        reason: fullDescription,
        timestamp: now,
        strikeNumber: nextCatCount,
      };
      violationLogRef.current = [...violationLogRef.current, entry];
      setViolationLog(violationLogRef.current);

      const highestSingleCategoryStrike = computeHighestCategoryStrike(nextMap);

      // CRITICAL: Open the Centered Square Violation Card (<ViolationOverlayCard />) SYNCHRONOUSLY (< 16ms)
      // BEFORE encoding the 320px JPEG snapshot or dispatching network upload to Supabase!
      openViolationCard({
        id: generateId("vcard"),
        category: params.category,
        categoryTitle,
        detail: params.detail,
        violationType: params.violationType,
        strikeNumber: nextCatCount,
        maxStrikes: CATEGORY_STRIKE_LIMIT,
        isTerminated,
        timestamp: now,
        requiresFullscreenRestore: params.requiresFullscreenRestore,
      });

      setRecentAlert(`${categoryTitle} — ${chanceSummary}`);
      if (recentAlertTimerRef.current !== null) {
        window.clearTimeout(recentAlertTimerRef.current);
      }
      recentAlertTimerRef.current = window.setTimeout(() => {
        recentAlertTimerRef.current = null;
        setRecentAlert(null);
      }, 6000);

      if (isTerminated) {
        // On 3/3 termination, capture async toBlob snapshot before stopping camera tracks
        const snapshotDataUrl =
          (await captureSnapshotAsync()) ?? captureSnapshot();
        const finalLog = [...violationLogRef.current];
        // Shut down camera/mic/AI loops but keep the centered square ViolationOverlayCard open in its Terminated state!
        shutdownAllResources(true);
        onMaxStrikesReachedRef.current?.({
          reason: `Terminated: ${categoryTitle} (3/3) — ${params.detail}`,
          terminatedCategory: params.category,
          terminatedCategoryTitle: categoryTitle,
          strikes: CATEGORY_STRIKE_LIMIT,
          faceStrikes: faceStrikeCountRef.current,
          audioStrikes: audioStrikeCountRef.current,
          deviceStrikes: deviceStrikeCountRef.current,
          locationStrikes: locationStrikeCountRef.current,
          identityStrikes: identityStrikeCountRef.current,
          categoryStrikes: nextMap,
          violationLog: finalLog,
        });

        void persistViolationResilient({
          attemptId,
          examId,
          studentId,
          studentName,
          type: params.violationType,
          severity: "critical",
          description: fullDescription,
          snapshotDataUrl: snapshotDataUrl || undefined,
          incrementStrike: true,
          extraAttemptFields: {
            faceStrikes: faceStrikeCountRef.current,
            audioStrikes: audioStrikeCountRef.current,
            deviceStrikes: deviceStrikeCountRef.current,
            locationStrikes: locationStrikeCountRef.current,
            identityStrikes: identityStrikeCountRef.current,
            strikes: highestSingleCategoryStrike,
            categoryStrikes: nextMap,
            terminated: true,
            terminatedCategory: params.category,
            terminatedCategoryTitle: categoryTitle,
          },
        });
        return;
      }

      // Defer non-terminal 320px JPEG compression inside setTimeout(..., 40) using async canvas.toBlob
      // so the ViolationOverlayCard renders on the very next paint frame with zero main-thread stall
      window.setTimeout(() => {
        void (async () => {
          const snapshotDataUrl = await captureSnapshotAsync();
          await persistViolationResilient({
            attemptId,
            examId,
            studentId,
            studentName,
            type: params.violationType,
            severity: "high",
            description: fullDescription,
            snapshotDataUrl: snapshotDataUrl || undefined,
            incrementStrike: true,
            extraAttemptFields: {
              faceStrikes: faceStrikeCountRef.current,
              audioStrikes: audioStrikeCountRef.current,
              deviceStrikes: deviceStrikeCountRef.current,
              locationStrikes: locationStrikeCountRef.current,
              identityStrikes: identityStrikeCountRef.current,
              strikes: highestSingleCategoryStrike,
              categoryStrikes: nextMap,
            },
          });
        })();
      }, 40);
    },
    [
      attemptId,
      captureSnapshot,
      captureSnapshotAsync,
      computeHighestCategoryStrike,
      enabled,
      examId,
      formatChanceMessage,
      openViolationCard,
      persistViolationResilient,
      shutdownAllResources,
      studentId,
      studentName,
    ]
  );

  // Category 1: Head Posture Violation (head_pose: 0/3 -> 1/3 -> 2/3 -> 3/3)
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
        strikeCooldownByTypeRef.current.head_pose ?? 0;
      if (now - lastStrikeForType < cooldownMs) {
        return;
      }
      strikeCooldownByTypeRef.current.head_pose = now;
      setPreWarningCategory("no_face", null);
      setPreWarningCategory("gaze_away", null);

      await commitCategoryStrike({
        category: "head_pose",
        violationType,
        detail: telemetry.reason,
        logTypeLabel: code,
        step1Code: code,
      });
    },
    [commitCategoryStrike, enabled, hasAnyOverlayOpen, setPreWarningCategory]
  );

  const recordFaceViolationStrikeRef = React.useRef(recordFaceViolationStrike);
  React.useEffect(() => {
    recordFaceViolationStrikeRef.current = recordFaceViolationStrike;
  }, [recordFaceViolationStrike]);

  // Category 5: Voice Context Violation (voice_context: 0/3 -> 1/3 -> 2/3 -> 3/3)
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

      const reason: SpeechMatchReason = match.reason ?? "question";
      const matchedTerm = (
        match.matchedWord ||
        match.matchedWords.join(" ") ||
        match.matchedSnippet ||
        match.transcript
      ).trim();
      const heardToken = (match.spokenToken || match.transcript).trim();
      const shortSnippet = (match.transcript || heardToken).slice(0, 120).trim();

      const currentQ = activeQuestionRef.current;
      const currentQSignature = currentQ
        ? `${currentQ.text}\u0000${currentQ.options.join("\u0001")}`
        : "";

      const nextVoiceCount = Math.min(
        CATEGORY_STRIKE_LIMIT,
        (categoryStrikesRef.current.voice_context ?? 0) + 1
      );

      setSpokenAlert({
        message: `Spoken exam word detected: "${matchedTerm}"`,
        matchedPhrase: matchedTerm,
        spokenToken: heardToken,
        matchLayer: match.matchLayer ?? null,
        matchedWords: match.matchedWords,
        reason,
        strikeNumber: nextVoiceCount,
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

      await commitCategoryStrike({
        category: "voice_context",
        violationType: "spoken_question_detected",
        detail: `Spoken exam word: "${matchedTerm}" (heard: "${shortSnippet}")`,
        logTypeLabel: "SPOKEN_QUESTION_DETECTED",
      });
    },
    [commitCategoryStrike, enabled, hasAnyOverlayOpen]
  );

  // Category 6 (screen_security) & Category 7 (electronic_device): Strictly Separated 3/3 Categories
  const recordScreenShieldViolation = React.useCallback(
    async (params: {
      type:
        | "screenshot_attempt"
        | "mobile_phone_detected"
        | "electronic_device_detected"
        | "tampering_detected"
        | "shortcut_blocked"
        | "tab_switch"
        | "window_blur"
        | "lost_focus"
        | "phone_detected"
        | "book_detected"
        | "device_detected";
      bannerMessage: string;
      description: string;
      cooldownMs?: number;
      requiresFullscreenRestore?: boolean;
    }) => {
      if (!enabled || maxStrikeTriggeredRef.current || hasAnyOverlayOpen()) {
        return;
      }

      const isElectronicDevice =
        params.type === "mobile_phone_detected" ||
        params.type === "electronic_device_detected" ||
        params.type === "phone_detected" ||
        params.type === "device_detected";

      const targetCategory: ProctoringCategoryKey = isElectronicDevice
        ? "electronic_device"
        : "screen_security";

      const now = Date.now();
      const cooldown =
        params.cooldownMs ??
        (isElectronicDevice
          ? PHONE_STRIKE_COOLDOWN_MS
          : SCREEN_SHIELD_COOLDOWN_MS);

      const cooldownKey = `${targetCategory}:${params.type}`;
      const lastAt = strikeCooldownByTypeRef.current[cooldownKey] ?? 0;
      if (now - lastAt < cooldown) {
        return;
      }
      strikeCooldownByTypeRef.current[cooldownKey] = now;

      if (isElectronicDevice) {
        setPreWarningCategory("mobile_phone", null);
      }

      await commitCategoryStrike({
        category: targetCategory,
        violationType: params.type,
        detail: params.description,
        logTypeLabel: params.type.toUpperCase(),
        requiresFullscreenRestore: params.requiresFullscreenRestore,
      });
    },
    [commitCategoryStrike, enabled, hasAnyOverlayOpen, setPreWarningCategory]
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

  // Category 2 (multiple_people) & Category 3 (unauthorized_person): Strictly Separated 3/3 Categories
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

      const targetCategory: ProctoringCategoryKey =
        reason === "multiple_people"
          ? "multiple_people"
          : "unauthorized_person";
      const cooldownMs =
        reason === "multiple_people"
          ? MULTI_PERSON_STRIKE_COOLDOWN_MS
          : IDENTITY_STRIKE_COOLDOWN_MS;
      const now = Date.now();
      const lastIdStrike = strikeCooldownByTypeRef.current[targetCategory] ?? 0;
      if (now - lastIdStrike < cooldownMs) {
        return;
      }
      strikeCooldownByTypeRef.current[targetCategory] = now;
      setPreWarningCategory(
        reason === "multiple_people" ? "multiple_faces" : "face_mismatch",
        null
      );

      setIdentityGuardStatus(
        reason === "multiple_people" ? "multiple_people" : "mismatch"
      );

      await commitCategoryStrike({
        category: targetCategory,
        violationType:
          reason === "multiple_people" ? "multiple_faces" : "face_mismatch",
        detail,
        logTypeLabel:
          reason === "multiple_people"
            ? "MULTIPLE_PEOPLE_DETECTED"
            : "FACE_MISMATCH",
      });
    },
    [commitCategoryStrike, enabled, hasAnyOverlayOpen, setPreWarningCategory]
  );

  const recordIdentityViolationStrikeRef = React.useRef(
    recordIdentityViolationStrike
  );
  React.useEffect(() => {
    recordIdentityViolationStrikeRef.current = recordIdentityViolationStrike;
  }, [recordIdentityViolationStrike]);

  // Category 4: Background Change Violation (background_change: 0/3 -> 1/3 -> 2/3 -> 3/3)
  const recordLocationViolationStrike = React.useCallback(
    async (params: { detail: string }) => {
      if (!enabled || maxStrikeTriggeredRef.current || hasAnyOverlayOpen()) {
        return;
      }

      const now = Date.now();
      if (now - lastLocationStrikeAtRef.current < LOCATION_STRIKE_COOLDOWN_MS) {
        return;
      }
      lastLocationStrikeAtRef.current = now;
      bgTier2StreakRef.current = 0;
      bgTier3StreakRef.current = 0;
      majorBgChangeStartRef.current = null;
      bgPercentWindowRef.current = [];
      bgReminderStartMsRef.current = null;
      publishBackgroundBanner(null);
      setPreWarningCategory("location_shift", null);

      const nextStrikeCount =
        (categoryStrikesRef.current.background_change ?? 0) + 1;
      // Allow auto-recalibration only on Strike 1 and 2 after 3s strike fires
      if (nextStrikeCount < CATEGORY_STRIKE_LIMIT) {
        pendingLocationRecalibrationRef.current = true;
      }

      await commitCategoryStrike({
        category: "background_change",
        violationType: "location_changed",
        detail: params.detail,
        logTypeLabel: "ENVIRONMENT_SCENE_CHANGED",
      });
    },
    [
      commitCategoryStrike,
      enabled,
      hasAnyOverlayOpen,
      publishBackgroundBanner,
      setPreWarningCategory,
    ]
  );

  React.useEffect(() => {
    recordLocationViolationRef.current = recordLocationViolationStrike;
  }, [recordLocationViolationStrike]);

  // 1. Fault-Isolated Independent Model Initialization:
  //    FaceLandmarker, ObjectDetector, and Face-API initialize in separate try/catch tasks
  //    (never inside a shared Promise.all) so one failure can NEVER abort another engine.
  React.useEffect(() => {
    if (!enabled) return;
    let active = true;

    const initFaceLandmarker = async () => {
      const existing = getActiveHeadGazeTracker();
      if (existing) {
        landmarkerRef.current = existing;
        visionStatusRef.current = "active";
        setVisionStatus("active");
        setVisionError(null);
        setModelStatus("AI Proctoring Active");
        setModelsLoading(false);
        return;
      }

      setModelsLoading(true);
      visionStatusRef.current = "loading";
      setVisionStatus("loading");
      setVisionError(null);
      faceCpuRecoveryAttemptedRef.current = false;
      faceConsecutiveErrorsRef.current = 0;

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
        console.warn("[FaceEngine] FaceLandmarker load error:", msg);
        visionStatusRef.current = "error";
        setVisionStatus("error");
        setVisionError(msg);
        setModelStatus("AI Proctoring Error");
      } finally {
        if (active) {
          setModelsLoading(false);
        }
      }
    };

    const initObjectDetector = async () => {
      const existing = getActiveObjectDetector();
      if (existing) {
        objectDetectorRef.current = existing;
        deviceDetectorStatusRef.current = "active";
        setDeviceDetectorStatus("active");
        setDeviceDetectorError(null);
        return;
      }

      deviceDetectorStatusRef.current = "loading";
      setDeviceDetectorStatus("loading");
      setDeviceDetectorError(null);
      objectCpuRecoveryAttemptedRef.current = false;
      objectConsecutiveErrorsRef.current = 0;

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
        console.warn("[DeviceGuard] MediaPipe ObjectDetector load error:", msg);
        deviceDetectorStatusRef.current = "error";
        setDeviceDetectorStatus("error");
        setDeviceDetectorError(msg);
        setFallbackNotices((prev) =>
          prev.includes("Device AI scanner unavailable")
            ? prev
            : [...prev, "Device AI scanner unavailable"]
        );
      }
    };

    void Promise.allSettled([
      initFaceLandmarker(),
      initObjectDetector(),
      loadFaceApiModels().catch((err) => {
        console.warn("Face-API background preload warning:", err);
      }),
    ]);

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
    let lastFaceCostMs = 0;
    let lastObjCostMs = 0;
    let adaptivePhoneScanIntervalMs = PHONE_SCAN_INTERVAL_MS;
    let ranFaceLastTick = false;
    let videoReadySinceMs: number | null = null;
    let allCalibrationFrames: LocationFrameData[] = [];
    const isMobileDevice = isMobileBrowser();
    let adaptiveFaceIntervalMs = isMobileDevice
      ? FACE_MOBILE_INTERVAL_MS
      : FACE_DESKTOP_INTERVAL_MS;

    const resumeVideoIfPaused = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      const v = videoRef.current;
      if (v && v.srcObject && v.paused) {
        void v.play().catch(() => {});
      }
    };

    if (typeof window !== "undefined" && typeof document !== "undefined") {
      document.addEventListener("visibilitychange", resumeVideoIfPaused);
      window.addEventListener("orientationchange", resumeVideoIfPaused);
      window.addEventListener("resize", resumeVideoIfPaused);
    }

    deviceTrackerRef.current = createDeviceConsecutiveTracker();
    if (!phoneTrackerRef.current) {
      phoneTrackerRef.current = createPhoneGuardTracker();
    }

    locationBaselineRef.current = null;
    locationPendingBaselineFrameRef.current = null;
    locationBaselineSamplesRef.current = [];
    locationNoiseFloorSamplesRef.current = [];
    bgPercentWindowRef.current = [];
    bgTier2StreakRef.current = 0;
    bgTier3StreakRef.current = 0;
    majorBgChangeStartRef.current = null;
    bgReminderStartMsRef.current = null;
    publishBackgroundBanner(null);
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
        case "mobile_phone_front":
          return "Mobile Phone (Front Screen) Detected";
        case "mobile_phone_back":
          return "Mobile Phone (Backside) Detected";
        case "earbuds_or_headphones":
          return "Wireless Earbuds / Headphones Detected";
        case "smartwatch":
          return "Smartwatch Detected";
        case "camera":
          return "Camera Detected";
        case "tablet":
          return "Tablet Detected";
        case "secondary_laptop":
          return "Secondary Laptop / Monitor Detected";
        case "smart_glasses":
          return "Smart Glasses Detected";
        default:
          return detectedItem || "Electronic Device Detected";
      }
    };

    const logThrottledDebug = (
      tag: string,
      intervalMs: number,
      ...args: unknown[]
    ) => {
      const now = Date.now();
      const last = lastDiagLogAtRef.current[tag] ?? 0;
      if (now - last >= intervalMs) {
        lastDiagLogAtRef.current[tag] = now;
        try {
          console.debug(tag, ...args);
        } catch {
          // Ignore debug logging errors
        }
      }
    };

    const verifyCandidateWithAi = async (
      video: HTMLVideoElement,
      stage1: ReturnType<typeof evaluateStage1ElectronicCandidateFrame>,
      tracker: PhoneGuardTracker
    ) => {
      if (cancelled || isVerifyInFlightRef.current || hasAnyOverlayOpen()) {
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
      }, 4000);

      try {
        // Part 2: Build 512x384 4-panel composite asynchronously via canvas.toBlob (JPEG 0.70, zero 60fps UI blocking)
        const compositeBase64 = await buildMultiViewCompositeSnapshotAsync(
          video,
          tracker,
          gazeTelemetryRef.current.primaryLandmarks,
          stage1.candidateBox
        );

        if (
          !compositeBase64 ||
          cancelled ||
          maxStrikeTriggeredRef.current ||
          hasAnyOverlayOpen()
        ) {
          return;
        }

        console.debug("[DeviceGuard] Sending async 512x384 composite to verify-device:", {
          channel: stage1.verificationTriggerReason,
          candidate: stage1.candidateLabel,
          localScore: Number(stage1.score.toFixed(2)),
        });

        const res = await fetch("/api/proctoring/verify-device", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            imageBase64: compositeBase64,
            candidateLabel: stage1.candidateLabel,
            triggerChannel: stage1.verificationTriggerReason ?? undefined,
            boundingBox: stage1.candidateBox ?? undefined,
          }),
          signal: abortCtrl.signal,
        });

        if (!res.ok) {
          let errPayload = "";
          try {
            errPayload = await res.text();
          } catch {
            errPayload = `HTTP ${res.status}`;
          }
          console.warn(
            "[DeviceGuard] Verify error:",
            res.status,
            errPayload.slice(0, 300)
          );
          return;
        }

        const result = (await res.json()) as {
          isProhibitedElectronic?: boolean;
          deviceCategory?: string;
          detectedItem?: string;
          confidence?: number | string;
          reason?: string;
          model?: string;
        };

        if (cancelled || maxStrikeTriggeredRef.current || hasAnyOverlayOpen()) {
          return;
        }

        const isProhibited = Boolean(result.isProhibitedElectronic);
        const rawConf =
          typeof result.confidence === "number"
            ? result.confidence
            : typeof result.confidence === "string"
              ? Number.parseFloat(result.confidence)
              : 0;
        // Normalize confidence on client as well (handles > 1 percentages and 0..1 floats)
        const confidence = Number.isFinite(rawConf)
          ? Math.max(0, Math.min(1, rawConf > 1 ? rawConf / 100 : rawConf))
          : 0;
        const detectedItem = (
          result.detectedItem || "non-electronic object"
        ).trim();
        const deviceCategory = (result.deviceCategory || "none").trim();

        // Part 3.4 Strict Precision Gates:
        // - earbuds_or_headphones requires confidence >= 0.76 (zero eyeglass/earring/hair false triggers)
        // - mobile_phone_front / mobile_phone_back / smartwatch / camera / tablet / secondary_laptop / smart_glasses requires confidence >= 0.72
        const requiredConfidence =
          deviceCategory === "earbuds_or_headphones"
            ? EARBUD_AI_MIN_CONFIDENCE
            : DEVICE_AI_MIN_CONFIDENCE;

        if (
          !isProhibited ||
          deviceCategory === "none" ||
          confidence < requiredConfidence
        ) {
          // Enforce crisp 1.8s minimum cooldown after negative check & 10s stationary box suppression
          lastDeviceVerifyAtRef.current = Date.now();
          console.debug("[DeviceGuard] Non-electronic cleared:", {
            detectedItem,
            reason: result.reason,
            deviceCategory,
            confidence,
            model: result.model,
          });
          if (stage1.verificationTriggerReason !== "channel_c_sweep") {
            suppressNonElectronicBox(
              tracker,
              stage1.candidateBox,
              detectedItem,
              Date.now()
            );
          }
          setPreWarningCategory("mobile_phone", null);
          return;
        }

        // Confirmed prohibited electronic device -> synchronous instant violation card (< 16ms)
        console.debug("[DeviceGuard] Confirmed prohibited electronic device:", {
          deviceCategory,
          detectedItem,
          confidence,
          model: result.model,
        });
        resetDeviceCandidateStreak(tracker);
        setPreWarningCategory("mobile_phone", null);

        const friendlyTitle = formatDeviceFriendlyName(
          deviceCategory,
          detectedItem
        );
        const confPct = Math.round(confidence * 100);
        const detailSummary =
          detectedItem &&
          detectedItem.toLowerCase() !== "non-electronic object"
            ? `${friendlyTitle}: ${detectedItem} (${confPct}% confidence)`
            : `${friendlyTitle} (${confPct}% confidence)`;
        const violationType =
          deviceCategory === "mobile_phone_front" ||
          deviceCategory === "mobile_phone_back"
            ? "mobile_phone_detected"
            : "electronic_device_detected";

        await recordScreenShieldViolationRef.current({
          type: violationType,
          bannerMessage: friendlyTitle,
          description: detailSummary,
          cooldownMs: PHONE_STRIKE_COOLDOWN_MS,
        });
      } catch (err) {
        // Zero false strikes on API timeout/error — never guess offline on "remote"
        console.warn("[DeviceGuard] Verify error:", err);
      } finally {
        window.clearTimeout(timeoutId);
        if (deviceVerifyAbortRef.current === abortCtrl) {
          deviceVerifyAbortRef.current = null;
        }
        isVerifyInFlightRef.current = false;
      }
    };

    const refFaceStorageKey = `sentinel_ref_face_${examId}_${studentId}`;
    const loadOrDecodeReferenceFace = (dataUrl: string) => {
      referenceFaceBase64Ref.current = dataUrl;
      if (typeof window !== "undefined") {
        const img = new window.Image();
        img.onload = () => {
          referenceFaceImgRef.current = img;
        };
        img.src = dataUrl;
      }
    };

    if (
      !referenceFaceBase64Ref.current &&
      typeof window !== "undefined" &&
      examId &&
      studentId
    ) {
      try {
        const savedRefFace = window.sessionStorage.getItem(refFaceStorageKey);
        if (savedRefFace && savedRefFace.startsWith("data:image/")) {
          loadOrDecodeReferenceFace(savedRefFace);
          console.debug(
            "[IdentityGuard] Restored registered reference face snapshot from sessionStorage."
          );
        }
      } catch {
        // Ignore sessionStorage read restrictions
      }
    }

    const verifyIdentityWithAi = async (
      compositeImageBase64: string,
      triggerReason: string,
      liveGeomSnapshot: number[]
    ) => {
      if (
        cancelled ||
        maxStrikeTriggeredRef.current ||
        isIdentityVerifyInFlightRef.current ||
        !compositeImageBase64
      ) {
        return;
      }

      const nowMs = Date.now();
      if (nowMs - lastIdentityVerifyAtRef.current < IDENTITY_VERIFY_COOLDOWN_MS) {
        return;
      }

      isIdentityVerifyInFlightRef.current = true;
      lastIdentityVerifyAtRef.current = nowMs;

      const abortCtrl = new AbortController();
      identityVerifyAbortRef.current = abortCtrl;
      const timeoutId = window.setTimeout(() => {
        abortCtrl.abort();
      }, IDENTITY_VERIFY_TIMEOUT_MS);

      try {
        console.debug(
          "[IdentityGuard] Dispatching side-by-side 512x256 AI verification (/api/proctoring/verify-identity):",
          { triggerReason }
        );

        const response = await fetch("/api/proctoring/verify-identity", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            compositeImageBase64,
            triggerReason,
          }),
          signal: abortCtrl.signal,
        });

        if (!response.ok) {
          const errText = await response.text().catch(() => "");
          console.warn(
            `[IdentityGuard] /api/proctoring/verify-identity returned HTTP ${response.status}:`,
            errText.slice(0, 200)
          );
          return;
        }

        const data = (await response.json()) as {
          isSamePerson?: boolean;
          confidence?: number;
          reason?: string;
          model?: string;
        };

        if (cancelled || maxStrikeTriggeredRef.current || hasAnyOverlayOpen()) {
          return;
        }

        const rawConf =
          typeof data.confidence === "number" ? data.confidence : 0.9;
        const normalizedConfidence = Number(
          Math.max(
            0,
            Math.min(1, rawConf > 1 ? rawConf / 100 : rawConf)
          ).toFixed(3)
        );
        const isSamePerson =
          data.isSamePerson !== false ||
          normalizedConfidence < IDENTITY_AI_STRIKE_MIN_CONFIDENCE;

        console.debug("[IdentityGuard] AI side-by-side verdict:", {
          isSamePerson,
          confidence: normalizedConfidence,
          reason: data.reason ?? "",
          triggerReason,
          model: data.model ?? "",
        });

        if (isSamePerson) {
          // Confirmed same student: reset anomaly streak to 0, gently adapt local 3D geometry baseline,
          // suppress anomaly re-checks for 12 seconds, and issue 0 warnings and 0 strikes.
          localIdentityAnomalyStartPerfRef.current = null;
          identityMismatchConsecutiveTicksRef.current = 0;
          if (
            baselineGeometryRef.current &&
            baselineGeometryRef.current.length > 0 &&
            liveGeomSnapshot.length === baselineGeometryRef.current.length
          ) {
            baselineGeometryRef.current = blendGeometryBaseline(
              baselineGeometryRef.current,
              liveGeomSnapshot,
              0.2
            );
          }
          suppressLocalIdentityAnomalyUntilRef.current =
            Date.now() + IDENTITY_ANOMALY_SUPPRESS_AFTER_SAME_MS;
          setPreWarningCategory("face_mismatch", null);
          setIdentityGuardStatus("verified");
          publishIdentityMatchPercent(
            Math.round(
              Math.max(88, Math.min(100, normalizedConfidence * 100))
            )
          );
          return;
        }

        // Confirmed different human being (isSamePerson === false && confidence >= 0.80):
        // Immediately clear any head-pose timer, increment unauthorized_person (Strike X/3),
        // open Centered Square <ViolationOverlayCard />, and log face_mismatch + 320px JPEG snapshot.
        headPoseHoldStartPerfRef.current = null;
        headPoseConsecutiveTicksRef.current = 0;
        violationStartTimeRef.current = null;
        activeFaceViolationModeRef.current = null;
        consecutiveOkFramesRef.current = 0;
        localIdentityAnomalyStartPerfRef.current = null;
        setPreWarningCategory("gaze_away", null);
        setPreWarningCategory("no_face", null);
        setPreWarningCategory("face_mismatch", null);
        setIdentityGuardStatus("mismatch");
        publishIdentityMatchPercent(
          Math.round(Math.max(5, Math.min(35, (1 - normalizedConfidence) * 100)))
        );

        await recordIdentityViolationStrikeRef.current(
          "identity_mismatch",
          "Unauthorized Person Detected — Candidate does not match registered student"
        );
      } catch (err) {
        console.warn(
          "[IdentityGuard] Verification request error or timeout (0 strikes issued):",
          err instanceof Error ? err.message : String(err)
        );
      } finally {
        window.clearTimeout(timeoutId);
        if (identityVerifyAbortRef.current === abortCtrl) {
          identityVerifyAbortRef.current = null;
        }
        isIdentityVerifyInFlightRef.current = false;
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
            !postTelemetry.poseGate?.isFrontalForIdentity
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

    const runLocationSubTick = (
      video: HTMLVideoElement,
      nowMs: number,
      nowPerf: number
    ) => {
      if (locationCheckInFlightRef.current) return;
      locationCheckInFlightRef.current = true;
      try {
        // Keep last known face box for up to 3s during brief face loss (or fallback to centered silhouette)
        const effectiveFaceBox =
          activeFaceBoxRef.current ??
          (lastKnownFaceBoxRef.current &&
          nowMs - lastKnownFaceBoxAtRef.current <= LOCATION_FACE_MASK_FALLBACK_MS
            ? lastKnownFaceBoxRef.current
            : null);

        // Phase A1: Auto-exposure settle & stable baseline capture (~1.5s = 6 stable 250ms frames)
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
          latestLocationGray64x48Ref.current = sampleFrame.gray;

          if (!locationPendingBaselineFrameRef.current) {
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
                areLocationFramesStable(prevFrame, sampleFrame, effectiveFaceBox)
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
                locationPendingBaselineFrameRef.current = averagedBaseline;
                locationBaselineSamplesRef.current = [];
                locationNoiseFloorSamplesRef.current = [];
                allCalibrationFrames = [];
              }
            }
            return;
          }

          // Phase A2: Measure webcam's natural stationary sensor noise floor over 4 frames (~1.0s)
          locationNoiseFloorSamplesRef.current.push(sampleFrame);
          if (
            locationNoiseFloorSamplesRef.current.length >=
            LOCATION_NOISE_FLOOR_FRAMES_REQUIRED
          ) {
            const baselineFrame = locationPendingBaselineFrameRef.current;
            const noiseFloor = measureStationaryNoiseFloor(
              baselineFrame,
              locationNoiseFloorSamplesRef.current,
              effectiveFaceBox
            );
            locationBaselineRef.current = {
              frame: baselineFrame,
              noiseFloor,
              locked: true,
            };
            locationPendingBaselineFrameRef.current = null;
            locationNoiseFloorSamplesRef.current = [];
            bgPercentWindowRef.current = [];
            setLocationStatus("locked");
            console.debug("[LocationGuard] Baseline & noise floor locked:", {
              noiseFloor,
            });
          }
          return;
        }

        // Phase B: Live 8x6 Block-Grid Percentage Monitor (0%–100%, 3-Tier Rule)
        const currentFrame = captureLocationFrame(
          video,
          locationCanvasRef.current,
          LOCATION_GRID_WIDTH,
          LOCATION_GRID_HEIGHT
        );
        if (!currentFrame) return;
        latestLocationGray64x48Ref.current = currentFrame.gray;

        const gridEval = evaluateBlockGridBackground(
          locationBaselineRef.current,
          currentFrame,
          effectiveFaceBox
        );
        if (gridEval.skipped) return;

        // 3-tick rolling median (750ms) eliminates single-frame glitches while reacting in < 1s
        bgPercentWindowRef.current.push(gridEval.rawChangePercent);
        if (bgPercentWindowRef.current.length > LOCATION_MEDIAN_WINDOW_SIZE) {
          bgPercentWindowRef.current.shift();
        }
        const bgChangePercent = Math.round(
          computeMedian(bgPercentWindowRef.current)
        );
        latestBgChangePercentRef.current = bgChangePercent;
        const tier = classifyBackgroundChangeTier(bgChangePercent);

        if (bgChangePercent >= 15) {
          logThrottledDebug("[LocationGuard]", 950, {
            bgChangePercent,
            rawChangePercent: gridEval.rawChangePercent,
            changedBlocks: gridEval.changedBlocks,
            totalBlocks: gridEval.totalActiveBlocks,
            tier,
            gainL: gridEval.gainL,
          });
        }

        // Tier 1 — Normal / Stationary (< 25%): 0 reminders, 0 violations
        if (tier === "normal") {
          bgTier2StreakRef.current = 0;
          bgTier3StreakRef.current = 0;
          majorBgChangeStartRef.current = null;
          bgReminderStartMsRef.current = null;
          publishBackgroundBanner(null);
          setPreWarningCategory("location_shift", null);
          return;
        }

        // Tier 2 — Slightly Changed (25% – 60%): Reminder ONLY, NEVER triggers a violation
        if (tier === "slight") {
          bgTier3StreakRef.current = 0;
          majorBgChangeStartRef.current = null;
          bgReminderStartMsRef.current = null;
          bgTier2StreakRef.current += 1;

          if (bgTier2StreakRef.current >= LOCATION_TIER2_CONSECUTIVE_REQUIRED) {
            publishBackgroundBanner({
              tier: "slight",
              changePercent: bgChangePercent,
              remainingSec: null,
            });
            setPreWarningCategory("location_shift", "slight");
          }
          return;
        }

        // Tier 3 — Completely or >60% Changed: < 1s detection -> 3.0s countdown -> Official Violation
        bgTier2StreakRef.current = 0;
        bgTier3StreakRef.current += 1;
        if (majorBgChangeStartRef.current === null) {
          majorBgChangeStartRef.current = nowPerf;
        }
        const elapsedMs = nowPerf - majorBgChangeStartRef.current;

        if (bgTier3StreakRef.current >= LOCATION_TIER3_CONSECUTIVE_REQUIRED) {
          if (elapsedMs >= LOCATION_REMINDER_DURATION_MS) {
            // Official Violation at 3.0s continuous > 60% background change
            bgTier2StreakRef.current = 0;
            bgTier3StreakRef.current = 0;
            majorBgChangeStartRef.current = null;
            bgReminderStartMsRef.current = null;
            bgPercentWindowRef.current = [];
            publishBackgroundBanner(null);
            setPreWarningCategory("location_shift", null);
            console.debug(
              "[LocationGuard] >60% continuous 3.0s threshold reached -> Official Violation:",
              {
                bgChangePercent,
                changedBlocks: gridEval.changedBlocks,
                totalBlocks: gridEval.totalActiveBlocks,
                elapsedMs: Math.round(elapsedMs),
              }
            );
            void recordLocationViolationRef.current?.({
              detail: `Background changed by ${bgChangePercent}% (>60% threshold) continuously for 3.0s`,
            });
          } else {
            const remainingSec = Math.max(
              0.1,
              Number(
                ((LOCATION_REMINDER_DURATION_MS - elapsedMs) / 1000).toFixed(1)
              )
            );
            publishBackgroundBanner({
              tier: "major",
              changePercent: bgChangePercent,
              remainingSec,
            });
            setPreWarningCategory("location_shift", "major");
          }
        }
      } catch (err) {
        console.warn("[LocationGuard] evaluation error:", err);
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
          nowMs,
          gazeTelemetryRef.current.faceCount >= 1,
          latestLocationGray64x48Ref.current
        );
        objectConsecutiveErrorsRef.current = 0;

        // Path A: Instant Local Strike for Unmistakable Held Mobile Phone (>= 0.70, 2 ticks, ~0.7s - 0.85s)
        if (stage1.shouldInstantLocalPhoneStrike) {
          console.debug(
            "[DeviceGuard] Path A instant local phone strike (< 1s):",
            {
              label: stage1.candidateLabel,
              confidencePercent: stage1.confidencePercent,
              pass: stage1.pass,
            }
          );
          resetDeviceCandidateStreak(tracker);
          setPreWarningCategory("mobile_phone", null);
          void recordScreenShieldViolationRef.current({
            type: "mobile_phone_detected",
            bannerMessage: "Mobile Phone Detected",
            description: stage1.instantLocalStrikeDescription,
            cooldownMs: PHONE_STRIKE_COOLDOWN_MS,
          });
          return;
        }

        // Path B: Sub-1-Second AI Vision Verification (async 512x384 4-panel composite via canvas.toBlob)
        if (stage1.shouldVerifyWithAi) {
          void verifyCandidateWithAi(video, stage1, tracker);
        }
      } catch (err) {
        console.warn("[DeviceGuard] scan error:", err);
        objectConsecutiveErrorsRef.current += 1;
        if (
          objectConsecutiveErrorsRef.current >= 3 &&
          !objectCpuRecoveryAttemptedRef.current
        ) {
          objectCpuRecoveryAttemptedRef.current = true;
          deviceDetectorStatusRef.current = "loading";
          objectDetectorRef.current = null;
          void reloadObjectDetectorCpuFallback()
            .then((fresh) => {
              if (cancelled) return;
              objectDetectorRef.current = fresh;
              deviceDetectorStatusRef.current = "active";
              objectConsecutiveErrorsRef.current = 0;
              setDeviceDetectorStatus("active");
            })
            .catch((reloadErr) => {
              console.warn(
                "[DeviceGuard] CPU fallback recovery failed:",
                reloadErr
              );
              deviceDetectorStatusRef.current = "error";
              setDeviceDetectorStatus("error");
            });
        }
      } finally {
        isPhoneCheckBusyRef.current = false;
      }
    };

    const emitHealthHeartbeat = (
      nowMs: number,
      video: HTMLVideoElement | null,
      overlayOpen: boolean,
      pausedReason: string | null
    ) => {
      if (nowMs - lastHealthLogAtRef.current < 3000) return;
      lastHealthLogAtRef.current = nowMs;
      try {
        const activeLandmarker =
          getActiveHeadGazeTracker() ?? landmarkerRef.current;
        const activeDetector =
          getActiveObjectDetector() ?? objectDetectorRef.current;
        const faceLandmarkerReady = Boolean(
          visionStatusRef.current === "active" && activeLandmarker
        );
        const objectDetectorReady = Boolean(
          deviceDetectorStatusRef.current === "active" && activeDetector
        );
        const audioGuardMode = isMobileDevice
          ? "mobile_ai_audio"
          : isAiAudioFallbackActiveRef.current
            ? "ai_audio_fallback"
            : "desktop_speech";
        const videoSize =
          video && video.videoWidth > 0 && video.videoHeight > 0
            ? `${video.videoWidth}x${video.videoHeight}`
            : "0x0";
        const gt = gazeTelemetryRef.current;
        console.info("[ProctorHealth]", {
          loopTickCount: loopTickCountRef.current,
          faceLandmarkerReady,
          objectDetectorReady,
          audioGuardMode,
          videoSize,
          facesCount: gt.faceCount,
          yawDelta: gt.smoothedYaw ?? gt.yawDelta ?? 0,
          pitchDelta: gt.smoothedPitch ?? gt.pitchDelta ?? 0,
          bgChangePercent: latestBgChangePercentRef.current,
          overlayOpen,
          pausedReason,
        });
      } catch {
        // Never allow diagnostic logging to affect execution
      }
    };

    const scheduleNextTick = (delayMs = adaptiveFaceIntervalMs) => {
      if (cancelled || maxStrikeTriggeredRef.current) return;
      if (unifiedTickTimerRef.current !== null) {
        window.clearTimeout(unifiedTickTimerRef.current);
      }
      unifiedTickTimerRef.current = window.setTimeout(runUnifiedTick, delayMs);
    };

    const runUnifiedTick = () => {
      if (cancelled || maxStrikeTriggeredRef.current) return;
      if (isTickRunningRef.current) {
        scheduleNextTick(adaptiveFaceIntervalMs);
        return;
      }

      isTickRunningRef.current = true;
      loopTickCountRef.current += 1;
      let nextTickDelayMs = adaptiveFaceIntervalMs;
      try {
        const nowMs = Date.now();
        const nowPerf =
          typeof performance !== "undefined" ? performance.now() : nowMs;
        const overlayOpen = hasAnyOverlayOpen();
        const video = videoRef.current;

        if (typeof document !== "undefined" && document.hidden) {
          emitHealthHeartbeat(nowMs, video, overlayOpen, "document_hidden");
          return;
        }

        const inContinueCooldown = nowMs < continueCooldownUntilRef.current;

        if (overlayOpen) {
          emitHealthHeartbeat(nowMs, video, true, "overlay_open");
          violationStartTimeRef.current = null;
          consecutiveOkFramesRef.current = 0;
          yawViolationStreakRef.current = 0;
          yawViolationStartRef.current = null;
          headPoseConsecutiveTicksRef.current = 0;
          headPoseHoldStartPerfRef.current = null;
          multiPersonConsecutiveTicksRef.current = 0;
          identityMismatchConsecutiveTicksRef.current = 0;
          localIdentityAnomalyStartPerfRef.current = null;
          bgTier2StreakRef.current = 0;
          bgTier3StreakRef.current = 0;
          majorBgChangeStartRef.current = null;
          bgPercentWindowRef.current = [];
          bgReminderStartMsRef.current = null;
          publishBackgroundBanner(null);
          deviceTrackerRef.current = createDeviceConsecutiveTracker();
          return;
        }

        // Auto-recover video element attachment if remount dropped srcObject
        if (video && !video.srcObject && streamRef.current) {
          video.srcObject = streamRef.current;
        }
        if (video && video.srcObject && video.paused) {
          void video.play().catch(() => {});
        }
        const videoReady = Boolean(
          video &&
            video.readyState >= 2 &&
            video.videoWidth > 0 &&
            video.videoHeight > 0
        );

        if (!videoReady || !video) {
          emitHealthHeartbeat(nowMs, video, false, "video_not_ready");
          return;
        }

        const elapsedSinceStart = nowMs - examStartedAtRef.current;
        const pastGrace = elapsedSinceStart >= STARTUP_GRACE_MS;
        const pausedReason = !pastGrace
          ? "startup_grace"
          : inContinueCooldown
            ? "resume_cooldown"
            : null;
        emitHealthHeartbeat(nowMs, video, false, pausedReason);

        // ============================================================================
        // FAULT-ISOLATED STAGGERED FRAME-BUDGETED SCHEDULER:
        // - Never run FaceLandmarker, ObjectDetector, and LocationGuard inside the same tick!
        // - Total Fault Isolation: LocationGuard (400ms) and ObjectDetector (420ms) NEVER
        //   depend on FaceLandmarker succeeding (`ranFaceLastTick` only arbitrates when
        //   FaceLandmarker is healthy; if FaceLandmarker is loading/errored, Location &
        //   Device lanes still run autonomously!).
        // - Prioritize FaceLandmarker whenever a head-turn or multi-person streak is active
        //   so slight Left/Right turns fire in ~0.20s–0.30s without delay.
        // ============================================================================
        const activeLandmarker =
          getActiveHeadGazeTracker() ?? landmarkerRef.current;
        if (activeLandmarker && landmarkerRef.current !== activeLandmarker) {
          landmarkerRef.current = activeLandmarker;
        }
        const faceReady = Boolean(
          !faceAnalysisInFlightRef.current &&
            visionStatusRef.current === "active" &&
            activeLandmarker
        );

        const activeDetector =
          getActiveObjectDetector() ?? objectDetectorRef.current;
        if (activeDetector && objectDetectorRef.current !== activeDetector) {
          objectDetectorRef.current = activeDetector;
        }
        const objectReady = Boolean(
          !isPhoneCheckBusyRef.current &&
            deviceDetectorStatusRef.current === "active" &&
            activeDetector
        );

        const hasActiveFaceStreak =
          faceReady &&
          (yawViolationStreakRef.current > 0 ||
            headPoseConsecutiveTicksRef.current > 0 ||
            multiPersonConsecutiveTicksRef.current > 0);
        const locationDue =
          !inContinueCooldown &&
          nowMs - lastLocationSampleAt >= LOCATION_BG_CHECK_INTERVAL_MS;
        const phoneDue =
          objectReady &&
          pastGrace &&
          !inContinueCooldown &&
          nowMs - lastPhoneScanAt >= adaptivePhoneScanIntervalMs;

        let stepCostMs = 0;

        // Lane B: Electronic Device Guard (420ms staggered; isolated try/catch; runs even if FaceLandmarker is unavailable)
        if (
          !hasActiveFaceStreak &&
          phoneDue &&
          (!faceReady || ranFaceLastTick) &&
          (!locationDue || lastPhoneScanAt <= lastLocationSampleAt)
        ) {
          const t0 =
            typeof performance !== "undefined" ? performance.now() : Date.now();
          lastPhoneScanAt = nowMs;
          try {
            runPhoneSubTick(video, nowMs);
          } catch (err) {
            console.warn("[DeviceGuard] isolated lane error:", err);
          }
          lastObjCostMs =
            (typeof performance !== "undefined"
              ? performance.now()
              : Date.now()) - t0;
          stepCostMs = lastObjCostMs;
          ranFaceLastTick = false;
          adaptivePhoneScanIntervalMs =
            lastObjCostMs > PHONE_SLOW_INFERENCE_THRESHOLD_MS
              ? PHONE_SLOW_SCAN_INTERVAL_MS
              : PHONE_SCAN_INTERVAL_MS;
          nextTickDelayMs = Math.max(
            adaptiveFaceIntervalMs,
            Math.min(220, Math.round(stepCostMs * 1.6))
          );
          return;
        }

        // Lane C: Background / Location Guard (400ms staggered; isolated try/catch; runs even if FaceLandmarker & ObjectDetector both fail)
        if (
          !hasActiveFaceStreak &&
          locationDue &&
          (!faceReady || ranFaceLastTick)
        ) {
          const t0 =
            typeof performance !== "undefined" ? performance.now() : Date.now();
          lastLocationSampleAt = nowMs;
          try {
            runLocationSubTick(video, nowMs, nowPerf);
          } catch (err) {
            console.warn("[LocationGuard] isolated lane error:", err);
          }
          stepCostMs =
            (typeof performance !== "undefined"
              ? performance.now()
              : Date.now()) - t0;
          ranFaceLastTick = false;
          nextTickDelayMs = Math.max(
            adaptiveFaceIntervalMs,
            Math.min(220, Math.round(stepCostMs * 1.6))
          );
          return;
        }

        // ============================================================================
        // STEP A: Shared High-Speed FaceLandmarker Fast Lane (90ms Desktop / 120ms Mobile)
        //   - Part 1: Zero-False-Positive AI Side-by-Side Identity Verification
        //   - Part 2: Ultra-Fast Slight Left/Right Head Movement Guard (2-frame micro-filter 0.85)
        //   - Multiple People: 3 consecutive ticks (< 0.5s)
        // ============================================================================
        if (faceReady && activeLandmarker) {
          faceAnalysisInFlightRef.current = true;
          const faceT0 =
            typeof performance !== "undefined" ? performance.now() : Date.now();
          try {
            const monotonicMs = Math.max(
              lastFaceMonoMs + 1,
              Math.round(nowPerf)
            );
            lastFaceMonoMs = monotonicMs;

            const telemetry = analyzeHeadAndGaze(
              activeLandmarker,
              video,
              monotonicMs,
              headPoseBaselineRef.current,
              prevFaceCenterRef.current,
              headPoseEmaRef.current
            );
            faceConsecutiveErrorsRef.current = 0;
            const prev = gazeTelemetryRef.current;
            gazeTelemetryRef.current = telemetry;

            // Measure FaceLandmarker cost and dynamically breathe only if CPU device > 35ms
            const tickInferenceMs =
              telemetry.inferenceDurationMs ??
              (typeof performance !== "undefined"
                ? performance.now() - faceT0
                : 0);
            lastFaceCostMs = tickInferenceMs;
            stepCostMs = tickInferenceMs;
            ranFaceLastTick = true;

            if (isMobileDevice) {
              adaptiveFaceIntervalMs =
                tickInferenceMs > FACE_INFERENCE_SLOW_THRESHOLD_MS
                  ? FACE_MOBILE_SLOW_INTERVAL_MS
                  : FACE_MOBILE_INTERVAL_MS;
            } else {
              adaptiveFaceIntervalMs =
                tickInferenceMs > FACE_INFERENCE_SLOW_THRESHOLD_MS
                  ? 125
                  : FACE_DESKTOP_INTERVAL_MS;
            }

            if (telemetry.faceCount === 1 && telemetry.poseGate) {
              prevFaceCenterRef.current = {
                x: telemetry.poseGate.faceCenterX,
                y: telemetry.poseGate.faceCenterY,
              };
            } else {
              prevFaceCenterRef.current = null;
            }

            const detectedFaceBox =
              telemetry.faceCount >= 1 && telemetry.primaryLandmarks
                ? computeFaceBoxFromLandmarks(telemetry.primaryLandmarks)
                : null;
            activeFaceBoxRef.current = detectedFaceBox;
            if (detectedFaceBox) {
              lastKnownFaceBoxRef.current = detectedFaceBox;
              lastKnownFaceBoxAtRef.current = nowMs;
            }

            // Track Face Absence Duration for Trigger 1 (Re-Entry After >= 0.7s Absence)
            if (telemetry.faceCount === 0 || telemetry.status === "no_face") {
              if (faceAbsenceStartedPerfRef.current === null) {
                faceAbsenceStartedPerfRef.current = nowPerf;
              } else if (
                nowPerf - faceAbsenceStartedPerfRef.current >=
                IDENTITY_ABSENCE_REENTRY_THRESHOLD_MS
              ) {
                pendingReEntryVerifyRef.current = true;
              }
            } else {
              faceAbsenceStartedPerfRef.current = null;
            }

            // Tight Neutral Straight-Ahead Calibration (First 6 Clean Frontal Frames: yaw ±5° max, pitch ±12° max, cheekBalance ±0.05 max)
            if (
              !headPoseBaselineRef.current.locked &&
              telemetry.faceCount === 1 &&
              telemetry.poseGate &&
              !telemetry.poseGate.isClipped &&
              Math.abs(telemetry.poseGate.rawYawDeg) <= 14 &&
              Math.abs(telemetry.poseGate.rawPitchDeg) <= 16 &&
              Math.abs(telemetry.poseGate.rollDeg) <= 16 &&
              telemetry.poseGate.centerMotionDelta < 0.035
            ) {
              headPoseBaselineSamplesRef.current.push({
                rawYawDeg: telemetry.poseGate.rawYawDeg,
                rawPitchDeg: telemetry.poseGate.rawPitchDeg,
                cheekBalance: telemetry.poseGate.cheekBalance,
              });
              if (
                headPoseBaselineSamplesRef.current.length >=
                HEAD_POSE_CALIBRATION_FRAMES
              ) {
                const samples = headPoseBaselineSamplesRef.current;
                const n = samples.length;
                const avgYaw =
                  samples.reduce((acc, s) => acc + s.rawYawDeg, 0) / n;
                const avgPitch =
                  samples.reduce((acc, s) => acc + s.rawPitchDeg, 0) / n;
                const avgCheekBalance =
                  samples.reduce((acc, s) => acc + s.cheekBalance, 0) / n;
                headPoseBaselineRef.current = {
                  cameraYawOffsetDeg: clampCameraYawOffset(avgYaw),
                  cameraPitchOffsetDeg: clampCameraPitchOffset(avgPitch),
                  baselineCheekBalance:
                    clampCheekBalanceOffset(avgCheekBalance),
                  sampleCount: n,
                  locked: true,
                };
                console.debug(
                  "[YawGuard] Tight neutral straight-ahead baseline locked (yaw ±5° max, cheekBalance ±0.05 max, pitch ±12° max):",
                  headPoseBaselineRef.current
                );
              }
            }

            if (
              prev.status !== telemetry.status ||
              prev.reason !== telemetry.reason ||
              prev.faceCount !== telemetry.faceCount
            ) {
              publishGazeTelemetry(telemetry);
            }

            const isFrontalForIdentity =
              telemetry.faceCount === 1 &&
              Boolean(telemetry.primaryLandmarks) &&
              Boolean(telemetry.poseGate?.isFrontalForIdentity);

            // Part 1.2: Capture Clean 256x256 Reference Face Snapshot (quality 0.78, ~35% padding) at Exam Start
            if (
              !referenceFaceBase64Ref.current &&
              telemetry.faceCount === 1 &&
              telemetry.primaryLandmarks &&
              (telemetry.poseGate?.isStrictFrontalForIdentity ||
                (pastGrace && isFrontalForIdentity))
            ) {
              if (
                !referenceCropCanvasRef.current &&
                typeof document !== "undefined"
              ) {
                referenceCropCanvasRef.current =
                  document.createElement("canvas");
              }
              const capturedRefDataUrl = captureCroppedFace256DataUrl(
                video,
                telemetry.primaryLandmarks,
                referenceCropCanvasRef.current,
                0.78
              );
              if (capturedRefDataUrl) {
                loadOrDecodeReferenceFace(capturedRefDataUrl);
                lastIdentitySafetySweepAtRef.current = nowMs;
                if (typeof window !== "undefined" && examId && studentId) {
                  try {
                    window.sessionStorage.setItem(
                      refFaceStorageKey,
                      capturedRefDataUrl
                    );
                  } catch {
                    // Ignore sessionStorage quota errors
                  }
                }
                console.debug(
                  "[IdentityGuard] Captured clean 256x256 start-of-exam reference face snapshot."
                );
              }
            }

            // ------------------------------------------------------------------------
            // CHECK 1: Intelligent Multiple People Detection (3 consecutive ticks, < 0.5s)
            // ------------------------------------------------------------------------
            if (telemetry.faceCount >= 2) {
              // Arm Trigger 2 (Post-Multi-Person Return) for when frame returns to 1 face
              pendingPostMultiPersonVerifyRef.current = true;
              identityMismatchConsecutiveTicksRef.current = 0;
              localIdentityAnomalyStartPerfRef.current = null;
              yawViolationStreakRef.current = 0;
              yawViolationStartRef.current = null;
              headPoseConsecutiveTicksRef.current = 0;
              headPoseHoldStartPerfRef.current = null;
              violationStartTimeRef.current = null;
              activeFaceViolationModeRef.current = null;
              if (pastGrace && !inContinueCooldown) {
                multiPersonConsecutiveTicksRef.current += 1;
                if (
                  multiPersonConsecutiveTicksRef.current >=
                  MULTI_PERSON_CONSECUTIVE_TICKS
                ) {
                  multiPersonConsecutiveTicksRef.current = 0;
                  setPreWarningCategory("multiple_faces", null);
                  setIdentityGuardStatus("multiple_people");
                  void recordIdentityViolationStrikeRef.current(
                    "multiple_people",
                    "Multiple People Detected — Only the registered candidate may be in view"
                  );
                }
              }
            } else {
              if (multiPersonConsecutiveTicksRef.current > 0) {
                multiPersonConsecutiveTicksRef.current = 0;
                setPreWarningCategory("multiple_faces", null);
              }

              // ----------------------------------------------------------------------
              // CHECK 2: Zero-False-Positive AI Side-by-Side Identity Verification
              //   - Local 3D geometry is strictly a quiet anomaly hint (NEVER fires a strike directly!)
              //   - Triggers /api/proctoring/verify-identity ONLY on clean frontal frames (|yaw| <= 20°, |pitch| <= 18°)
              //     upon any of the 4 Smart Triggers:
              //     1. Face Re-Entry After Absence (>= 0.7s)
              //     2. Post-Multi-Person Return (>= 2 faces -> 1 face)
              //     3. Strong Sustained Local 3D Landmark Anomaly (>= 900ms continuous)
              //     4. Low-Frequency Safety Sweep (every 25 seconds while frontal)
              // ----------------------------------------------------------------------
              if (isFrontalForIdentity && telemetry.primaryLandmarks) {
                const liveGeom = computeMediaPipeGeometryDescriptor(
                  telemetry.primaryLandmarks,
                  video.videoWidth,
                  video.videoHeight
                );

                const isCleanEnrollmentFrame =
                  Math.abs(telemetry.poseGate?.smoothedYaw ?? 0) <= 14 &&
                  Math.abs(telemetry.poseGate?.smoothedPitch ?? 0) <= 14 &&
                  (telemetry.poseGate?.centerMotionDelta ?? 0) < 0.03;

                if (
                  !baselineGeometryLockedRef.current &&
                  liveGeom.length > 0 &&
                  (isCleanEnrollmentFrame ||
                    geometrySamplesRef.current.length === 0)
                ) {
                  geometrySamplesRef.current.push(liveGeom);
                  baselineGeometryRef.current = averageNumericVectors(
                    geometrySamplesRef.current
                  );
                  if (
                    geometrySamplesRef.current.length >=
                      IDENTITY_ENROLLMENT_FRAMES_REQUIRED ||
                    (pastGrace && geometrySamplesRef.current.length >= 3)
                  ) {
                    baselineGeometryLockedRef.current = true;
                  }
                }

                // Trigger background 128-D descriptor sync for live similarity badge
                triggerBackgroundFaceDescriptorSync(video, nowMs);

                // Evaluate Trigger 3 (Strong Sustained Local 3D Landmark Anomaly >= 900ms)
                let trigger3LocalAnomalyReady = false;
                if (
                  pastGrace &&
                  !inContinueCooldown &&
                  baselineGeometryLockedRef.current &&
                  baselineGeometryRef.current &&
                  liveGeom.length > 0 &&
                  nowMs >= suppressLocalIdentityAnomalyUntilRef.current
                ) {
                  const anomalyDistance =
                    computeNormalized3DLandmarkAnomalyDistance(
                      liveGeom,
                      baselineGeometryRef.current
                    );

                  const faceApiBadHint =
                    latestFaceApiMatchRef.current !== null &&
                    nowMs - latestFaceApiMatchRef.current.updatedAt < 3500 &&
                    latestFaceApiMatchRef.current.distance >
                      IDENTITY_MISMATCH_DISTANCE_THRESHOLD + 0.04;

                  if (
                    anomalyDistance >=
                      IDENTITY_LOCAL_ANOMALY_DISTANCE_THRESHOLD ||
                    (faceApiBadHint &&
                      anomalyDistance >=
                        IDENTITY_LOCAL_ANOMALY_DISTANCE_THRESHOLD * 0.78)
                  ) {
                    if (localIdentityAnomalyStartPerfRef.current === null) {
                      localIdentityAnomalyStartPerfRef.current = nowPerf;
                    } else if (
                      nowPerf - localIdentityAnomalyStartPerfRef.current >=
                      IDENTITY_LOCAL_ANOMALY_HOLD_MS
                    ) {
                      trigger3LocalAnomalyReady = true;
                    }
                  } else {
                    localIdentityAnomalyStartPerfRef.current = null;
                  }
                } else {
                  localIdentityAnomalyStartPerfRef.current = null;
                }

                // Evaluate Trigger 4 (Low-Frequency 25s Safety Sweep while frontal)
                const trigger4SafetySweepReady =
                  pastGrace &&
                  !inContinueCooldown &&
                  nowMs - lastIdentitySafetySweepAtRef.current >=
                    IDENTITY_SAFETY_SWEEP_INTERVAL_MS;

                if (
                  pastGrace &&
                  !inContinueCooldown &&
                  referenceFaceImgRef.current &&
                  !isIdentityVerifyInFlightRef.current &&
                  nowMs - lastIdentityVerifyAtRef.current >=
                    IDENTITY_VERIFY_COOLDOWN_MS
                ) {
                  let activeTriggerReason: string | null = null;
                  if (pendingReEntryVerifyRef.current) {
                    activeTriggerReason =
                      "Trigger 1: Face re-entry after >=0.7s absence";
                  } else if (pendingPostMultiPersonVerifyRef.current) {
                    activeTriggerReason =
                      "Trigger 2: Post-multi-person return to single face";
                  } else if (trigger3LocalAnomalyReady) {
                    activeTriggerReason =
                      "Trigger 3: Strong sustained local 3D landmark anomaly (>=900ms)";
                  } else if (trigger4SafetySweepReady) {
                    activeTriggerReason =
                      "Trigger 4: 25-second periodic frontal safety sweep";
                  }

                  if (activeTriggerReason) {
                    if (
                      !identityCompositeCanvasRef.current &&
                      typeof document !== "undefined"
                    ) {
                      identityCompositeCanvasRef.current =
                        document.createElement("canvas");
                    }
                    const compositeDataUrl =
                      buildSideBySideIdentityCompositeDataUrl(
                        referenceFaceImgRef.current,
                        video,
                        telemetry.primaryLandmarks,
                        identityCompositeCanvasRef.current,
                        0.72
                      );

                    if (compositeDataUrl) {
                      pendingReEntryVerifyRef.current = false;
                      pendingPostMultiPersonVerifyRef.current = false;
                      localIdentityAnomalyStartPerfRef.current = null;
                      lastIdentitySafetySweepAtRef.current = nowMs;
                      void verifyIdentityWithAi(
                        compositeDataUrl,
                        activeTriggerReason,
                        liveGeom
                      );
                    }
                  }
                }
              } else {
                // Non-frontal face: pause local anomaly timer so turning head never accumulates local anomaly
                localIdentityAnomalyStartPerfRef.current = null;
              }

              // ----------------------------------------------------------------------
              // CHECK 3: Ultra-Fast Slight/Clear Left/Right Yaw Guard (~0.20s - 0.30s)
              //          - Clear Turn (|yawDelta| >= 17.0°): 2 ticks AND >= 150ms
              //          - Slight Turn (12.0° - 16.9° dual-verified): 3 ticks AND >= 220ms
              //          + Untouched Relaxed Up/Down Pitch Guard (30° up / 33° down, 3 ticks + >=320ms)
              //          + Missing Face Timer (2.0s warning -> 4.5s strike)
              // ----------------------------------------------------------------------
              if (!inContinueCooldown && pastGrace) {
                if (telemetry.status === "head_turn") {
                  consecutiveOkFramesRef.current = 0;
                  violationStartTimeRef.current = null;
                  activeFaceViolationModeRef.current = null;
                  setPreWarningCategory("no_face", null);

                  const isYawTurnActive =
                    telemetry.headPoseDirection === "left" ||
                    telemetry.headPoseDirection === "right";

                  if (isYawTurnActive) {
                    // Ignore unstable frames blurred by extreme motion jump (> 16% frame teleport in one tick)
                    if (!telemetry.isUnstableMotionJump) {
                      if (yawViolationStartRef.current === null) {
                        yawViolationStartRef.current = nowPerf;
                      }
                      yawViolationStreakRef.current += 1;

                      const yawHoldElapsedMs =
                        nowPerf - yawViolationStartRef.current;
                      const absYawDelta = Math.abs(
                        telemetry.smoothedYaw ?? telemetry.yawDeg ?? 0
                      );
                      const isClearYawTurn =
                        absYawDelta >= HEAD_YAW_CLEAR_FAST_DEG;
                      const requiredYawTicks = isClearYawTurn
                        ? HEAD_POSE_YAW_CLEAR_TICKS
                        : HEAD_POSE_YAW_SLIGHT_TICKS;
                      const requiredYawHoldMs = isClearYawTurn
                        ? HEAD_POSE_YAW_CLEAR_HOLD_MS
                        : HEAD_POSE_YAW_SLIGHT_HOLD_MS;

                      if (
                        yawViolationStreakRef.current >= requiredYawTicks &&
                        yawHoldElapsedMs >= requiredYawHoldMs
                      ) {
                        yawViolationStartRef.current = null;
                        yawViolationStreakRef.current = 0;
                        headPoseHoldStartPerfRef.current = null;
                        headPoseConsecutiveTicksRef.current = 0;
                        setPreWarningCategory("gaze_away", null);
                        void recordFaceViolationStrikeRef.current(telemetry);
                      }
                    }
                  } else {
                    // Up/Down Pitch Guard (30° up / 33° down, 3 ticks + >=320ms — UNTOUCHED)
                    yawViolationStreakRef.current = 0;
                    yawViolationStartRef.current = null;
                    if (headPoseHoldStartPerfRef.current === null) {
                      headPoseHoldStartPerfRef.current = nowPerf;
                    }
                    headPoseConsecutiveTicksRef.current += 1;

                    const pitchHoldElapsedMs =
                      nowPerf - headPoseHoldStartPerfRef.current;

                    if (
                      headPoseConsecutiveTicksRef.current >=
                        FACE_VIOLATION_CONSECUTIVE_TICKS &&
                      pitchHoldElapsedMs >= HEAD_POSE_PITCH_HOLD_MS
                    ) {
                      headPoseHoldStartPerfRef.current = null;
                      headPoseConsecutiveTicksRef.current = 0;
                      setPreWarningCategory("gaze_away", null);
                      void recordFaceViolationStrikeRef.current(telemetry);
                    }
                  }
                } else if (telemetry.status === "no_face") {
                  // Missing face resets yaw & pitch counters immediately to 0
                  yawViolationStreakRef.current = 0;
                  yawViolationStartRef.current = null;
                  headPoseHoldStartPerfRef.current = null;
                  headPoseConsecutiveTicksRef.current = 0;
                  consecutiveOkFramesRef.current = 0;
                  setPreWarningCategory("gaze_away", null);

                  if (
                    violationStartTimeRef.current === null ||
                    activeFaceViolationModeRef.current !== "no_face"
                  ) {
                    violationStartTimeRef.current = nowMs;
                    activeFaceViolationModeRef.current = "no_face";
                    setPreWarningCategory("no_face", null);
                  }

                  const elapsedMs = nowMs - violationStartTimeRef.current;
                  if (elapsedMs >= NO_FACE_CONTINUOUS_MS) {
                    violationStartTimeRef.current = null;
                    activeFaceViolationModeRef.current = null;
                    setPreWarningCategory("no_face", null);
                    void recordFaceViolationStrikeRef.current(telemetry);
                  } else if (elapsedMs >= NO_FACE_WARNING_MS) {
                    setPreWarningCategory(
                      "no_face",
                      "Face not visible — please stay in frame and center your face in the camera"
                    );
                  }
                } else {
                  // Straight / normal reading zone: immediately reset yawViolationStreakRef & yawViolationStartRef to 0
                  yawViolationStreakRef.current = 0;
                  yawViolationStartRef.current = null;
                  headPoseHoldStartPerfRef.current = null;
                  headPoseConsecutiveTicksRef.current = 0;
                  consecutiveOkFramesRef.current += 1;
                  if (
                    consecutiveOkFramesRef.current >=
                    CONSECUTIVE_OK_RESET_FRAMES
                  ) {
                    violationStartTimeRef.current = null;
                    activeFaceViolationModeRef.current = null;
                    setPreWarningCategory("no_face", null);
                    setPreWarningCategory("gaze_away", null);
                  }
                }
              } else if (inContinueCooldown || !pastGrace) {
                yawViolationStreakRef.current = 0;
                yawViolationStartRef.current = null;
                headPoseHoldStartPerfRef.current = null;
                headPoseConsecutiveTicksRef.current = 0;
                violationStartTimeRef.current = null;
                activeFaceViolationModeRef.current = null;
                consecutiveOkFramesRef.current = 0;
                setPreWarningCategory("no_face", null);
                setPreWarningCategory("gaze_away", null);
              }
            }

            const currentYawHoldMs =
              yawViolationStartRef.current !== null
                ? Math.max(
                    0,
                    Math.round(nowPerf - yawViolationStartRef.current)
                  )
                : 0;
            const currentPitchHoldMs =
              headPoseHoldStartPerfRef.current !== null
                ? Math.max(
                    0,
                    Math.round(nowPerf - headPoseHoldStartPerfRef.current)
                  )
                : 0;
            const currentHeadHoldMs = Math.max(
              currentYawHoldMs,
              currentPitchHoldMs
            );

            // Throttled [Perf & Yaw], [YawGuard] & [FaceEngine] diagnostic logs for DevTools verification
            logThrottledDebug("[Perf & Yaw]", 750, {
              faceCostMs: Math.round(lastFaceCostMs * 10) / 10,
              objCostMs: Math.round(lastObjCostMs * 10) / 10,
              yawDelta: telemetry.smoothedYaw ?? telemetry.yawDeg ?? 0,
              cheekDelta: telemetry.cheekDelta ?? 0,
              streak: yawViolationStreakRef.current,
              holdMs: currentYawHoldMs,
            });
            logThrottledDebug("[YawGuard]", 750, {
              smoothedYaw: telemetry.smoothedYaw ?? telemetry.yawDeg ?? 0,
              cheekDelta: telemetry.cheekDelta ?? 0,
              direction: telemetry.headPoseDirection ?? "straight",
              streak: yawViolationStreakRef.current,
              holdMs: currentYawHoldMs,
            });
            logThrottledDebug("[FaceEngine]", 900, {
              smoothedYaw: telemetry.smoothedYaw ?? telemetry.yawDeg ?? 0,
              smoothedPitchUp: telemetry.smoothedPitchUp ?? 0,
              smoothedPitchDown: telemetry.smoothedPitchDown ?? 0,
              cheekAsymmetry: telemetry.cheekAsymmetry ?? 0,
              headStreak: Math.max(
                yawViolationStreakRef.current,
                headPoseConsecutiveTicksRef.current
              ),
              headHoldMs: currentHeadHoldMs,
              identityStatus: isIdentityVerifyInFlightRef.current
                ? "verifying_ai"
                : referenceFaceBase64Ref.current
                  ? "reference_enrolled"
                  : "awaiting_reference",
            });
          } catch (err) {
            console.warn("[FaceEngine] FaceLandmarker frame error:", err);
            faceConsecutiveErrorsRef.current += 1;
            if (
              faceConsecutiveErrorsRef.current >= 3 &&
              !faceCpuRecoveryAttemptedRef.current
            ) {
              faceCpuRecoveryAttemptedRef.current = true;
              visionStatusRef.current = "loading";
              landmarkerRef.current = null;
              void reloadHeadGazeTrackerCpuFallback()
                .then((fresh) => {
                  if (cancelled) return;
                  landmarkerRef.current = fresh;
                  visionStatusRef.current = "active";
                  faceConsecutiveErrorsRef.current = 0;
                  setVisionStatus("active");
                  setVisionError(null);
                  setModelStatus("AI Proctoring Active");
                })
                .catch((reloadErr) => {
                  console.warn(
                    "[FaceEngine] CPU fallback recovery failed:",
                    reloadErr
                  );
                  visionStatusRef.current = "error";
                  setVisionStatus("error");
                });
            }
          } finally {
            faceAnalysisInFlightRef.current = false;
          }
        }

        nextTickDelayMs = Math.max(
          adaptiveFaceIntervalMs,
          Math.min(220, Math.round(stepCostMs * 1.6))
        );
      } catch (err) {
        console.warn("[Proctoring] unified tick error:", err);
      } finally {
        isTickRunningRef.current = false;
        scheduleNextTick(nextTickDelayMs);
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
      locationPendingBaselineFrameRef.current = null;
      locationBaselineSamplesRef.current = [];
      locationNoiseFloorSamplesRef.current = [];
      bgPercentWindowRef.current = [];
      allCalibrationFrames = [];
      bgTier2StreakRef.current = 0;
      bgTier3StreakRef.current = 0;
      majorBgChangeStartRef.current = null;
      bgReminderStartMsRef.current = null;
      locationCheckInFlightRef.current = false;
    };
    stopLocationWatchersRef.current = stopWatchers;

    scheduleNextTick(adaptiveFaceIntervalMs);

    return () => {
      cancelled = true;
      if (typeof window !== "undefined" && typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", resumeVideoIfPaused);
        window.removeEventListener("orientationchange", resumeVideoIfPaused);
        window.removeEventListener("resize", resumeVideoIfPaused);
      }
      stopWatchers();
      stopLocationWatchersRef.current = null;
      isTickRunningRef.current = false;
      isPhoneCheckBusyRef.current = false;
      faceAnalysisInFlightRef.current = false;
      disposePhoneGuardTracker(phoneTrackerRef.current);
      phoneTrackerRef.current = null;
    };
  }, [
    enabled,
    examId,
    hasAnyOverlayOpen,
    publishBackgroundBanner,
    publishGazeTelemetry,
    publishIdentityMatchPercent,
    setPreWarningCategory,
    studentId,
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
            void recordScreenShieldViolationRef.current({
              type: "tab_switch",
              bannerMessage:
                "Switched browser tab or minimized application for > 2 seconds",
              description:
                "Switched browser tab or minimized application for > 2 seconds",
              cooldownMs: PER_VIOLATION_STRIKE_COOLDOWN_MS,
              requiresFullscreenRestore: fullscreenSupported,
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
        void recordScreenShieldViolationRef.current({
          type: "window_blur",
          bannerMessage:
            "Exam window lost focus continuously for over 3.5 seconds",
          description:
            "Exam window lost focus continuously for over 3.5 seconds",
          cooldownMs: PER_VIOLATION_STRIKE_COOLDOWN_MS,
          requiresFullscreenRestore: fullscreenSupported,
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
    yawViolationStreakRef.current = 0;
    yawViolationStartRef.current = null;
    headPoseConsecutiveTicksRef.current = 0;
    headPoseHoldStartPerfRef.current = null;
    localIdentityAnomalyStartPerfRef.current = null;
    deviceTrackerRef.current = createDeviceConsecutiveTracker();
    bgTier2StreakRef.current = 0;
    bgTier3StreakRef.current = 0;
    majorBgChangeStartRef.current = null;
    bgPercentWindowRef.current = [];
    bgReminderStartMsRef.current = null;
    publishBackgroundBanner(null);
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
  }, [publishBackgroundBanner]);

  const acknowledgeViolationCard = React.useCallback(async () => {
    const currentCard = activeViolationCardRef.current;
    if (
      currentCard?.requiresFullscreenRestore &&
      fullscreenSupported &&
      typeof document !== "undefined" &&
      !document.fullscreenElement
    ) {
      try {
        await document.documentElement.requestFullscreen();
      } catch {
        // Proceed with dismissing card even if browser denies fullscreen
      }
    }
    markInternalOverlayMutation();
    activeViolationCardRef.current = null;
    setActiveViolationCard(null);
    if (!currentCard?.isTerminated) {
      if (pendingLocationRecalibrationRef.current) {
        pendingLocationRecalibrationRef.current = false;
        locationBaselineRef.current = null;
        locationPendingBaselineFrameRef.current = null;
        locationBaselineSamplesRef.current = [];
        locationNoiseFloorSamplesRef.current = [];
        bgPercentWindowRef.current = [];
        setLocationStatus("calibrating");
        console.debug(
          "[LocationGuard] Auto-recalibrating room baseline & noise floor after Strike 1/2 acknowledgement"
        );
      }
      applySharedContinueReset();
    }
  }, [
    applySharedContinueReset,
    fullscreenSupported,
    markInternalOverlayMutation,
  ]);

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
    subscribeBackgroundBanner,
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
    subscribeGazeTelemetry,
    subscribeMicLevel,
    micStatus,
    micWarning,
    audioCalibrating,
    speechSupported,
    speechGuardStatus,
    contextKeywordCount,
    spokenAlert: visibleSpokenAlert,
    dismissSpokenAlert,
    categoryStrikes,
    activeViolationCard,
    acknowledgeViolationCard,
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
      activeViolationCard ||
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
