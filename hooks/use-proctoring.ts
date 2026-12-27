"use client";

import * as React from "react";
import type { FaceLandmarker, ObjectDetector } from "@mediapipe/tasks-vision";
import {
  getUserBiometrics,
  parseFaceDescriptorVector,
  recordViolation,
} from "@/lib/firebase-db";
import { enqueueOfflineMutation } from "@/lib/resilient-network";
import { generateId } from "@/lib/utils";
import {
  isDocumentInFullscreen,
  requestBrowserFullscreen,
} from "@/lib/proctoring/fullscreen";
import {
  DEFAULT_REMINDER_SETTINGS,
  DEFAULT_SECURITY_SETTINGS,
  type ExamReminderSettings,
  type ExamSecuritySettings,
} from "@/types/teacher-portal";
import {
  type AudioMonitorController,
  type MicStreamStatus,
} from "@/lib/proctoring/audio-monitor";
import {
  createFaceAbsenceTracker,
  evaluateFaceAbsenceTick,
  FACE_ABSENCE_RESUME_GRACE_MS,
  FACE_ABSENCE_STARTUP_GRACE_MS,
  FACE_OUT_OF_FRAME_COOLDOWN_MS,
  FACE_OUT_OF_FRAME_MESSAGE,
  FACE_OUT_OF_FRAME_RAPID_BURST_MS,
  FACE_OUT_OF_FRAME_TITLE,
  isVideoFrameReadyForFaceCheck,
  resolveViolationSnapshotDataUrl,
  type FaceAbsenceTrackerState,
} from "@/lib/proctoring/face-absence-guard";
import {
  analyzeLiveVideoLighting,
  type LiveProctoringLightingResult,
} from "@/lib/utils/lighting-check";
import {
  acknowledgeReminderOkay,
  createReminderStateMachine,
  evaluateReminderTick,
  type ReminderIssueKind,
  type ReminderStage,
  type ReminderStateMachineState,
  type ReminderTickResult,
} from "@/lib/proctoring/reminder-state-machine";
import {
  applyIsolatedCategoryStrike,
  buildReferenceFaceStorageKey,
  computeAverageFaceLuma,
  decideIdentityVerificationAction,
  evaluateIdentityQualityGate,
  IDENTITY_RECHECK_DELAY_MS,
} from "@/lib/proctoring/identity-rules";
import {
  createMultiFaceConfirmationState,
  MULTI_FACE_BURST_RECHECK_MS,
  MULTI_FACE_CONFIRMATION_FRAMES,
  stepMultiFaceConfirmation,
  type MultiFaceConfirmationState,
} from "@/lib/proctoring/multi-face-guard";
import {
  computeEuclideanDistance128,
  createIdentityConfirmationState,
  createSessionBaselineState,
  evaluateIdentitySampleValidity,
  IDENTITY_CONFIRMATION_RECHECK_MS,
  IDENTITY_MATCH_MAX_DIST,
  stepIdentityMismatchConfirmation,
  updateSessionBaselineDescriptor,
  type IdentityConfirmationState,
  type IdentityFaceBox,
  type SessionBaselineState,
} from "@/lib/proctoring/identity-match-guard";
import {
  getEnrolledPoseDescriptors,
  loadLocalEnrolledFace,
} from "@/lib/fast-face-engine";
import {
  captureVideoFrameDataUrl,
  compareFaceDescriptors,
  detectFastFaceBoxesFallback,
  extractFastFaceDescriptor,
  loadFaceApiModels,
} from "@/lib/proctoring/face-recognition";
import {
  analyzeHeadAndGaze,
  averageNumericVectors,
  blendGeometryBaseline,
  buildSideBySideIdentityCompositeAsync,
  captureCroppedFace256Async,
  clampCameraPitchOffset,
  clampCameraYawOffset,
  clampCheekBalanceOffset,
  closeHeadGazeTracker,
  computeMediaPipeGeometryDescriptor,
  computeMedian,
  computeNormalized3DLandmarkAnomalyDistance,
  createExtremeHeadTurnTracker,
  createInitialHeadPoseBaseline,
  createInitialHeadPoseEmaState,
  evaluateExtremeHeadTurnTick,
  FACE_DESKTOP_INTERVAL_MS,
  FACE_INFERENCE_SLOW_THRESHOLD_MS,
  FACE_MOBILE_INTERVAL_MS,
  FACE_MOBILE_SLOW_INTERVAL_MS,
  FACE_VIOLATION_CONSECUTIVE_TICKS,
  filterDistinctValidFaces,
  getActiveHeadGazeTracker,
  HEAD_POSE_CALIBRATION_FRAMES,
  HEAD_POSE_PITCH_HOLD_MS,
  HEAD_TURN_EXTREME_RAPID_BURST_MS,
  loadHeadGazeTracker,
  reloadHeadGazeTrackerCpuFallback,
  type ExtremeHeadTurnTrackerState,
  type GazeTelemetry,
  type HeadPoseBaseline,
  type HeadPoseEmaState,
  type Step1ViolationCode,
} from "@/lib/proctoring/head-gaze-tracker";

const MOTION_GRID_WIDTH = 64;
const MOTION_GRID_HEIGHT = 48;

interface FaceBoundingBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function computeFaceBoxFromLandmarks(
  landmarks?: Array<{ x: number; y: number }> | null
): FaceBoundingBox | null {
  if (!landmarks || landmarks.length === 0) return null;
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  let validCount = 0;
  for (let i = 0; i < landmarks.length; i += 1) {
    const pt = landmarks[i];
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;
    const x = Math.max(0, Math.min(1, pt.x));
    const y = Math.max(0, Math.min(1, pt.y));
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    validCount += 1;
  }
  if (validCount < 10 || maxX <= minX || maxY <= minY) return null;
  return { minX, minY, maxX, maxY };
}

function captureMotionGray64x48(
  video: HTMLVideoElement | null | undefined,
  canvas: HTMLCanvasElement | null | undefined
): Float32Array | null {
  try {
    if (
      !video ||
      !canvas ||
      video.readyState < 2 ||
      video.videoWidth <= 0 ||
      video.videoHeight <= 0
    ) {
      return null;
    }
    if (canvas.width !== MOTION_GRID_WIDTH) canvas.width = MOTION_GRID_WIDTH;
    if (canvas.height !== MOTION_GRID_HEIGHT) canvas.height = MOTION_GRID_HEIGHT;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, MOTION_GRID_WIDTH, MOTION_GRID_HEIGHT);
    const imgData = ctx.getImageData(
      0,
      0,
      MOTION_GRID_WIDTH,
      MOTION_GRID_HEIGHT
    ).data;
    const total = MOTION_GRID_WIDTH * MOTION_GRID_HEIGHT;
    const gray = new Float32Array(total);
    for (let i = 0; i < total; i += 1) {
      const p = i * 4;
      gray[i] =
        0.299 * imgData[p] + 0.587 * imgData[p + 1] + 0.114 * imgData[p + 2];
    }
    return gray;
  } catch {
    return null;
  }
}
import {
  isMobileBrowser,
  requestMicrophoneStream,
} from "@/lib/proctoring/media";
import {
  buildQuestionSpeechIndex,
  isQuestionSpeechRecognitionSupported,
  QUESTION_SPEECH_COOLDOWN_MS,
  startQuestionSpeechGuard,
  type QuestionSpeechGuardController,
  type QuestionSpeechGuardStatus,
  type QuestionSpeechMatchResult,
} from "@/lib/proctoring/question-speech-guard";
import { type SpeechMatchReason } from "@/lib/proctoring/speech-monitor";
import {
  buildMultiViewCompositeSnapshotAsync,
  closeObjectDetector,
  createDeviceConsecutiveTracker,
  createPhoneGuardTracker,
  DEVICE_AI_MIN_CONFIDENCE,
  DEVICE_PRIORITY_VERIFY_COOLDOWN_MS,
  DEVICE_VERIFY_COOLDOWN_MS,
  disposePhoneGuardTracker,
  EARBUD_AI_MIN_CONFIDENCE,
  evaluateStage1ElectronicCandidateFrame,
  getActiveObjectDetector,
  INITIAL_EARBUD_SWEEP_DELAY_MS,
  loadObjectDetector,
  PHONE_MOBILE_SCAN_INTERVAL_MS,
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

export type ProctoringCategoryKey =
  | "head_pose"
  | "face_out_of_frame"
  | "multiple_people"
  | "unauthorized_person"
  | "voice_context"
  | "screen_security"
  | "electronic_device";

export type CategoryStrikeMap = Record<ProctoringCategoryKey, number>;

export const CATEGORY_STRIKE_LIMIT = 3;

export const DEFAULT_CATEGORY_STRIKES: CategoryStrikeMap = {
  head_pose: 0,
  face_out_of_frame: 0,
  multiple_people: 0,
  unauthorized_person: 0,
  voice_context: 0,
  screen_security: 0,
  electronic_device: 0,
};

export const PROCTORING_CATEGORY_TITLES: Record<ProctoringCategoryKey, string> = {
  head_pose: "Head Posture Violation",
  face_out_of_frame: FACE_OUT_OF_FRAME_TITLE,
  multiple_people: "Multiple People Detected",
  unauthorized_person: "Unauthorized Person Detected",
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
  terminationReason?: string;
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
  videoRef: React.RefObject<HTMLVideoElement | null>;
  initialFaceStrikes?: number;
  initialAudioStrikes?: number;
  initialDeviceStrikes?: number;
  initialIdentityStrikes?: number;
  initialCategoryStrikes?: Partial<CategoryStrikeMap>;
  enrolledDescriptor?: number[] | null;
  enrolledPhotoUrl?: string | null;
  activeQuestion?: { text: string; options: string[] } | null;
  onFaceStrikeLogged?: (nextFaceStrikes: number, code: Step1ViolationCode) => void;
  onAudioStrikeLogged?: (nextAudioStrikes: number) => void;
  onDeviceStrikeLogged?: (nextDeviceStrikes: number) => void;
  onCategoryStrikeLogged?: (
    category: ProctoringCategoryKey,
    nextCategoryStrikes: number,
    allCategoryStrikes: CategoryStrikeMap
  ) => void;
  onMaxStrikesReached?: (payload: MaxStrikesTerminationPayload) => void;
  onNetworkUnstable?: () => void;
  /** Per-exam independent security toggles (defaults to all true for legacy exams). */
  securitySettings?: Partial<ExamSecuritySettings>;
  /** Per-exam reminder toggles (defaults to all true for legacy/existing exams). */
  reminderSettings?: Partial<ExamReminderSettings>;
}

export interface PreWarningAlertState {
  category:
    | "gaze_away"
    | "no_face"
    | "multiple_faces"
    | "face_mismatch"
    | "mobile_phone"
    | "window_blur"
    | "tab_switch";
  message: string;
}

export interface ProctoringReminderUiState {
  stage: ReminderStage;
  isBlockingBlurActive: boolean;
  title: string | null;
  message: string | null;
  bannerMessage: string | null;
  activeIssues: ReminderIssueKind[];
  countdownLabel: string;
  escalationRemainingMs: number;
}

const DEFAULT_REMINDER_UI_STATE: ProctoringReminderUiState = {
  stage: "NORMAL",
  isBlockingBlurActive: false,
  title: null,
  message: null,
  bannerMessage: null,
  activeIssues: [],
  countdownLabel: "",
  escalationRemainingMs: 0,
};

const GAZE_STRIKE_COOLDOWN_MS = 4_500; // 4.5-second cooldown for head_pose strikes
const MULTI_PERSON_STRIKE_COOLDOWN_MS = 4_500; // 4.5-second cooldown for multiple_faces strikes
const IDENTITY_CHECK_INTERVAL_MS = 500; // Fast 500ms desktop local 128-D descriptor check
const IDENTITY_MOBILE_CHECK_INTERVAL_MS = 750; // Mobile-friendly 750ms local 128-D descriptor check
const IDENTITY_ENROLLMENT_FRAMES_REQUIRED = 6; // 6 clean frontal frames for local 3D geometry anomaly baseline
const IDENTITY_STRIKE_COOLDOWN_MS = 4_500; // 4.5-second cooldown for unauthorized_person strikes (3 chances)
const IDENTITY_MISMATCH_DISTANCE_THRESHOLD = IDENTITY_MATCH_MAX_DIST; // 0.56 matched student tolerance for glasses/lighting shifts
const IDENTITY_VERIFY_COOLDOWN_MS = 1_800; // Fast 1.8-second passive cooldown between /api/proctoring/verify-identity calls
const IDENTITY_PRIORITY_VERIFY_COOLDOWN_MS = 600; // Fast 600ms anti-spam guard for priority swap triggers (bypasses passive cooldown)
const IDENTITY_VERIFY_TIMEOUT_MS = 5_000; // 5000ms AbortController timeout for /api/proctoring/verify-identity
const IDENTITY_ANOMALY_SUPPRESS_AFTER_SAME_MS = 12_000; // Suppress local anomaly re-checks for 12s after AI confirms same person
const IDENTITY_SAFETY_SWEEP_INTERVAL_MS = 1_800; // Continuous 1.8-second safety sweep while frontal
const IDENTITY_ABSENCE_REENTRY_THRESHOLD_MS = 120; // >= 120ms face absence triggers immediate AI verify on re-entry
const IDENTITY_EXAM_START_CHECK_DELAY_MS = 500; // 500ms exam-start check when pre-enrolled/Pre-Flight photo is locked
const IDENTITY_FACE_JUMP_WINDOW_MS = 900; // 900ms window to detect sudden seat/face box swap jumps
const IDENTITY_FACE_JUMP_CENTER_THRESHOLD = 0.18; // > 18% frame center shift within 900ms
const IDENTITY_FACE_JUMP_SIZE_THRESHOLD = 0.18; // > 18% width/height jump within 900ms
const IDENTITY_LOCAL_ANOMALY_HOLD_MS = 900; // >= 900ms continuous sharp 3D landmark divergence triggers AI verification
const IDENTITY_LOCAL_ANOMALY_DISTANCE_THRESHOLD = 0.088; // Normalized 3D landmark divergence threshold for quiet anomaly hint
const TAB_SWITCH_GRACE_MS = 2000; // 2.0s grace period before logging tab_switch
const WINDOW_BLUR_GRACE_MS = 3500; // 3.5s grace period before logging lost_focus on window.blur
const PER_VIOLATION_STRIKE_COOLDOWN_MS = 4_500; // 4.5s default per-violation-type cooldown
const SCREEN_SHIELD_COOLDOWN_MS = 10_000; // 10s cooldown for screenshot / print / tampering strikes
const AUDIO_STRIKE_COOLDOWN_MS = QUESTION_SPEECH_COOLDOWN_MS; // 4.0-second post-violation cooldown per speech violation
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
    initialIdentityStrikes = 0,
    initialCategoryStrikes,
    enrolledDescriptor = null,
    enrolledPhotoUrl = null,
    onFaceStrikeLogged,
    onAudioStrikeLogged,
    onDeviceStrikeLogged,
    onCategoryStrikeLogged,
    onMaxStrikesReached,
    onNetworkUnstable,
    securitySettings: rawSecuritySettings,
    reminderSettings: rawReminderSettings,
  } = options;

  const legacySecurity = rawSecuritySettings as
    | (Partial<ExamSecuritySettings> & {
        voiceViolationDetection?: boolean;
        voiceMonitoring?: boolean;
      })
    | undefined;
  const resolvedVoiceDetection =
    typeof legacySecurity?.enableVoiceDetection === "boolean"
      ? legacySecurity.enableVoiceDetection
      : typeof legacySecurity?.voiceViolationDetection === "boolean"
        ? legacySecurity.voiceViolationDetection
        : typeof legacySecurity?.voiceMonitoring === "boolean"
          ? legacySecurity.voiceMonitoring
          : DEFAULT_SECURITY_SETTINGS.enableVoiceDetection;

  const resolvedSecurity: ExamSecuritySettings = React.useMemo(
    () => ({
      enableVoiceDetection: resolvedVoiceDetection,
      enableInFrameFace:
        rawSecuritySettings?.enableInFrameFace ??
        DEFAULT_SECURITY_SETTINGS.enableInFrameFace,
      enableFaceTurn:
        rawSecuritySettings?.enableFaceTurn ??
        DEFAULT_SECURITY_SETTINGS.enableFaceTurn,
      enableMultiplePeople:
        rawSecuritySettings?.enableMultiplePeople ??
        DEFAULT_SECURITY_SETTINGS.enableMultiplePeople,
      enableUnauthorizedAccess:
        rawSecuritySettings?.enableUnauthorizedAccess ??
        DEFAULT_SECURITY_SETTINGS.enableUnauthorizedAccess,
    }),
    [
      resolvedVoiceDetection,
      rawSecuritySettings?.enableInFrameFace,
      rawSecuritySettings?.enableFaceTurn,
      rawSecuritySettings?.enableMultiplePeople,
      rawSecuritySettings?.enableUnauthorizedAccess,
    ]
  );
  const securitySettingsRef = React.useRef<ExamSecuritySettings>(resolvedSecurity);
  React.useEffect(() => {
    securitySettingsRef.current = resolvedSecurity;
  }, [resolvedSecurity]);

  const resolvedReminders: ExamReminderSettings = React.useMemo(
    () => ({
      enableReminders:
        rawReminderSettings?.enableReminders ??
        DEFAULT_REMINDER_SETTINGS.enableReminders,
      lightingReminder:
        rawReminderSettings?.lightingReminder ??
        DEFAULT_REMINDER_SETTINGS.lightingReminder,
      headTurnReminder:
        rawReminderSettings?.headTurnReminder ??
        DEFAULT_REMINDER_SETTINGS.headTurnReminder,
      frameCenterReminder:
        rawReminderSettings?.frameCenterReminder ??
        DEFAULT_REMINDER_SETTINGS.frameCenterReminder,
    }),
    [
      rawReminderSettings?.enableReminders,
      rawReminderSettings?.lightingReminder,
      rawReminderSettings?.headTurnReminder,
      rawReminderSettings?.frameCenterReminder,
    ]
  );
  const reminderSettingsRef = React.useRef<ExamReminderSettings>(resolvedReminders);
  React.useEffect(() => {
    reminderSettingsRef.current = resolvedReminders;
  }, [resolvedReminders]);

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
  const [audioCalibrating] = React.useState(false);
  const [micEpoch, setMicEpoch] = React.useState(0);
  const [speechGuardStatus, setSpeechGuardStatus] =
    React.useState<QuestionSpeechGuardStatus>(() => {
      if (typeof window === "undefined") return "starting";
      return isQuestionSpeechRecognitionSupported() ? "starting" : "unsupported";
    });
  const [spokenAlert, setSpokenAlert] =
    React.useState<SpokenViolationAlertState | null>(null);
  const spokenAlertTimerRef = React.useRef<number | null>(null);
  const lastSpokenStrikeAtRef = React.useRef<number>(0);
  const activeQuestionRef = React.useRef(activeQuestion);
  const micLevelListenersRef = React.useRef<Set<(level: number) => void>>(
    new Set()
  );

  // Step 3 Feature A: Device Detector status
  const [deviceDetectorStatus, setDeviceDetectorStatus] =
    React.useState<VisionEngineStatus>("loading");
  const [deviceDetectorError, setDeviceDetectorError] = React.useState<
    string | null
  >(null);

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
  const lastDevicePriorityVerifyAtRef = React.useRef<number>(0);
  const pendingDevicePriorityRef = React.useRef<{
    stage1: ReturnType<typeof evaluateStage1ElectronicCandidateFrame>;
  } | null>(null);
  const deviceVerifyAbortRef = React.useRef<AbortController | null>(null);
  const latestMotionGray64x48Ref = React.useRef<Float32Array | null>(null);
  const isAudioCheckInFlightRef = React.useRef(false);
  const isRecordingClipRef = React.useRef(false);
  const pendingAudioBlobRef = React.useRef<{
    clip: { audioBase64: string; mimeType: string; blobSizeBytes: number };
    peakRms: number;
    ctxState: AudioContextState | "unavailable";
    question: { text: string; options: string[] };
    isBoosted: boolean;
    forceParallelCheck: boolean;
  } | null>(null);
  const lastMobileAudioClipAtRef = React.useRef<number>(0);
  const mobileAudioAbortRef = React.useRef<AbortController | null>(null);
  const [screenShieldAlert, setScreenShieldAlert] =
    React.useState<ScreenShieldAlertState | null>(null);
  const screenShieldAlertTimerRef = React.useRef<number | null>(null);
  const [isFullscreenExited, setIsFullscreenExited] = React.useState(false);

  // Strictly isolated 7-category per-category strike counters (each capped at 3/3)
  const faceOutOfFrameStorageKey = `exam_face_out_of_frame_strikes:${examId}:${attemptId}`;
  const resolvedInitialCategoryStrikes = React.useMemo<CategoryStrikeMap>(
    () => {
      let persistedOutOfFrame = 0;
      if (typeof window !== "undefined") {
        try {
          const raw = window.localStorage.getItem(faceOutOfFrameStorageKey);
          const parsed = raw ? Number.parseInt(raw, 10) : 0;
          if (Number.isFinite(parsed) && parsed > 0) {
            persistedOutOfFrame = Math.min(CATEGORY_STRIKE_LIMIT, parsed);
          }
        } catch {
          // Ignore storage read errors
        }
      }
      return {
        head_pose: Math.max(
          0,
          initialCategoryStrikes?.head_pose ?? initialFaceStrikes ?? 0
        ),
        face_out_of_frame: Math.max(
          0,
          initialCategoryStrikes?.face_out_of_frame ?? 0,
          persistedOutOfFrame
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
      };
    },
    [
      faceOutOfFrameStorageKey,
      initialAudioStrikes,
      initialCategoryStrikes,
      initialDeviceStrikes,
      initialFaceStrikes,
      initialIdentityStrikes,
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

  // 3-Stage Smart Reminder Engine (0 strikes; pauses violations while Blocking Blur Modal is open)
  const [proctoringReminder, setProctoringReminder] = React.useState<{
    kind: "edge" | "lighting" | "combined";
    message: string;
  } | null>(null);
  const proctoringReminderRef = React.useRef<{
    kind: "edge" | "lighting" | "combined";
    message: string;
  } | null>(null);
  const [reminderState, setReminderState] =
    React.useState<ProctoringReminderUiState>(DEFAULT_REMINDER_UI_STATE);
  const reminderUiKeyRef = React.useRef<string>("NORMAL||||");
  const reminderMachineRef = React.useRef<ReminderStateMachineState>(
    createReminderStateMachine()
  );
  const isReminderOverlayActiveRef = React.useRef<boolean>(false);
  const darkIdentityReminderUntilRef = React.useRef<number>(0);
  const latestFaceLightingRef =
    React.useRef<LiveProctoringLightingResult | null>(null);
  const extremeHeadTurnTrackerRef = React.useRef<ExtremeHeadTurnTrackerState>(
    createExtremeHeadTurnTracker()
  );

  // Synchronous strike, timer & high-frequency telemetry refs
  const faceStrikeCountRef = React.useRef(initialFaceStrikes);
  const audioStrikeCountRef = React.useRef(initialAudioStrikes);
  const deviceStrikeCountRef = React.useRef(initialDeviceStrikes);
  const identityStrikeCountRef = React.useRef(initialIdentityStrikes);
  const multiFaceConfirmRef = React.useRef<MultiFaceConfirmationState>(
    createMultiFaceConfirmationState()
  );
  const identityMismatchConsecutiveTicksRef = React.useRef<number>(0);
  const yawViolationStreakRef = React.useRef<number>(0);
  const yawViolationStartRef = React.useRef<number | null>(null);
  const yawDirectionRef = React.useRef<"left" | "right" | null>(null);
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
  const enrolledPhotoUrlRef = React.useRef<string | null>(enrolledPhotoUrl);
  const referenceIsPreEnrolledRef = React.useRef<boolean>(false);
  const examStartIdentityCheckDoneRef = React.useRef<boolean>(false);
  const isReferenceCaptureInFlightRef = React.useRef<boolean>(false);
  const isIdentityVerifyInFlightRef = React.useRef<boolean>(false);
  const identityVerifyAbortRef = React.useRef<AbortController | null>(null);
  const lastIdentityVerifyAtRef = React.useRef<number>(0);
  const lastIdentityPriorityVerifyAtRef = React.useRef<number>(0);
  const lastIdentitySafetySweepAtRef = React.useRef<number>(0);
  const pendingIdentityVerifyRef = React.useRef<{
    triggerReason: string;
    isPriority: boolean;
    isConfirmationRecheck?: boolean;
  } | null>(null);
  const identityLumaCanvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const identityRecheckTimerRef = React.useRef<number | null>(null);
  const suppressLocalIdentityAnomalyUntilRef = React.useRef<number>(0);
  const faceAbsenceStartedPerfRef = React.useRef<number | null>(null);
  const faceAbsenceTrackerRef = React.useRef<FaceAbsenceTrackerState>(
    createFaceAbsenceTracker()
  );
  const faceAbsenceResumeGraceUntilRef = React.useRef<number>(0);
  const faceAbsenceCooldownUntilRef = React.useRef<number>(0);
  const frameLumaCanvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const pendingReEntryVerifyRef = React.useRef<boolean>(false);
  const pendingPostMultiPersonVerifyRef = React.useRef<boolean>(false);
  const pendingFaceJumpVerifyRef = React.useRef<boolean>(false);
  const faceBoxHistoryRef = React.useRef<
    Array<{ cx: number; cy: number; w: number; h: number; ts: number }>
  >([]);
  const localIdentityAnomalyStartPerfRef = React.useRef<number | null>(null);
  const enrolledFaceDescriptorRef = React.useRef<number[] | null>(
    parseFaceDescriptorVector(enrolledDescriptor)
  );
  const enrolledPoseDescriptorsRef = React.useRef<number[][]>([]);
  const identityConfirmRef = React.useRef<IdentityConfirmationState>(
    createIdentityConfirmationState()
  );
  const localMultiAngleRecheckTimerRef = React.useRef<number | null>(null);
  const lastMicUnavailableLogAtRef = React.useRef<number>(0);
  const lastObservedFaceCountRef = React.useRef<number>(0);
  const pendingBorderlineVerifyRef = React.useRef<boolean>(false);
  const faceApiFallbackMultiBusyRef = React.useRef<boolean>(false);
  const lastFaceApiFallbackMultiAtRef = React.useRef<number>(0);
  const lastIdentityVerifyDispatchPerfRef = React.useRef<number>(0);
  const sessionFaceDescriptorRef = React.useRef<number[] | null>(null);
  const sessionBaselineStateRef = React.useRef<SessionBaselineState>(
    createSessionBaselineState()
  );
  const prevIdentityFaceBoxRef = React.useRef<IdentityFaceBox | null>(null);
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
  const motionGrayCanvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const snapshotCanvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const referenceCropCanvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const identityCompositeCanvasRef = React.useRef<HTMLCanvasElement | null>(null);

  // Neutral straight-ahead median calibration (clamped ±7° yaw, ±0.08 turnRatio, ±12° pitch over first 8 frontal frames)
  const headPoseBaselineRef = React.useRef<HeadPoseBaseline>(
    createInitialHeadPoseBaseline()
  );
  const headPoseBaselineSamplesRef = React.useRef<
    Array<{
      rawYawDeg: number;
      rawPitchDeg: number;
      faceTurnRatio: number;
    }>
  >([]);
  const lastDiagLogAtRef = React.useRef<Record<string, number>>({});

  // Step 3 refs (Device Detector)
  const deviceTrackerRef = React.useRef(createDeviceConsecutiveTracker());
  const faceAnalysisInFlightRef = React.useRef<boolean>(false);
  const isTickRunningRef = React.useRef<boolean>(false);
  const unifiedTickTimerRef = React.useRef<number | null>(null);
  const loopTickCountRef = React.useRef<number>(0);
  const lastHealthLogAtRef = React.useRef<number>(0);
  const faceConsecutiveErrorsRef = React.useRef<number>(0);
  const faceCpuRecoveryAttemptedRef = React.useRef<boolean>(false);
  const objectConsecutiveErrorsRef = React.useRef<number>(0);
  const objectCpuRecoveryAttemptedRef = React.useRef<boolean>(false);
  const streamRef = React.useRef<MediaStream | null>(stream);
  React.useEffect(() => {
    streamRef.current = stream;
  }, [stream]);

  // Hardware / model refs
  const visionStatusRef = React.useRef<VisionEngineStatus>("loading");
  const deviceDetectorStatusRef = React.useRef<VisionEngineStatus>("loading");
  const landmarkerRef = React.useRef<FaceLandmarker | null>(null);
  const objectDetectorRef = React.useRef<ObjectDetector | null>(null);
  const audioControllerRef = React.useRef<AudioMonitorController | null>(null);
  const speechControllerRef = React.useRef<QuestionSpeechGuardController | null>(null);
  const stopUnifiedWatchersRef = React.useRef<(() => void) | null>(null);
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
      face_out_of_frame: Math.max(
        categoryStrikesRef.current.face_out_of_frame,
        resolvedInitialCategoryStrikes.face_out_of_frame
      ),
      multiple_people: Math.max(
        categoryStrikesRef.current.multiple_people,
        resolvedInitialCategoryStrikes.multiple_people
      ),
      unauthorized_person: Math.max(
        categoryStrikesRef.current.unauthorized_person,
        resolvedInitialCategoryStrikes.unauthorized_person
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
    identityStrikeCountRef.current = Math.max(
      identityStrikeCountRef.current,
      initialIdentityStrikes
    );
  }, [initialIdentityStrikes]);
  React.useEffect(() => {
    const parsedProp = parseFaceDescriptorVector(enrolledDescriptor);
    const localRecord = studentId ? loadLocalEnrolledFace(studentId) : null;
    const allLocalDescriptors = getEnrolledPoseDescriptors(
      localRecord,
      parsedProp
    );
    if (allLocalDescriptors.length > 0) {
      enrolledPoseDescriptorsRef.current = allLocalDescriptors;
    }
    if (!enrolledPhotoUrlRef.current && localRecord?.photoDataUrl) {
      enrolledPhotoUrlRef.current = localRecord.photoDataUrl;
    }
    if (parsedProp && parsedProp.length === 128) {
      enrolledFaceDescriptorRef.current = parsedProp;
      console.info(
        `[Proctoring] Enrolled 128-D face_descriptor loaded (poses=${enrolledPoseDescriptorsRef.current.length}).`
      );
      return;
    }
    if (
      !enrolledFaceDescriptorRef.current &&
      allLocalDescriptors.length > 0
    ) {
      enrolledFaceDescriptorRef.current = allLocalDescriptors[0]!;
      console.info(
        `[Proctoring] Loaded ${allLocalDescriptors.length} enrolled pose descriptor(s) from local storage.`
      );
    }

    if (!enabled || !studentId) return;
    if (enrolledFaceDescriptorRef.current && enrolledPhotoUrlRef.current) return;
    let active = true;
    void getUserBiometrics(studentId)
      .then((bio) => {
        if (!active || !bio) return;
        if (!enrolledPhotoUrlRef.current && bio.photoUrl) {
          enrolledPhotoUrlRef.current = bio.photoUrl;
        }
        if (!enrolledFaceDescriptorRef.current) {
          const parsedDb = parseFaceDescriptorVector(bio.faceDescriptor);
          if (parsedDb && parsedDb.length === 128) {
            enrolledFaceDescriptorRef.current = parsedDb;
            enrolledPoseDescriptorsRef.current = getEnrolledPoseDescriptors(
              localRecord,
              parsedDb
            );
            console.info(
              `[Proctoring] Loaded student enrolled face_descriptor via cached opt-in biometrics (poses=${enrolledPoseDescriptorsRef.current.length}).`
            );
          } else {
            console.warn(
              "[Proctoring] No 128-D face_descriptor found in Supabase student_profiles; will lock initial live descriptor as baseline."
            );
          }
        }
      })
      .catch((err) => {
        console.warn("[Proctoring] Failed to fetch student biometrics from Supabase:", err);
      });
    return () => {
      active = false;
    };
  }, [enabled, enrolledDescriptor, studentId]);

  React.useEffect(() => {
    if (enrolledPhotoUrl) {
      enrolledPhotoUrlRef.current = enrolledPhotoUrl;
    }
  }, [enrolledPhotoUrl]);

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
      isPhoneCheckBusyRef.current = false;
      isVerifyInFlightRef.current = false;
      isIdentityVerifyInFlightRef.current = false;
      isReferenceCaptureInFlightRef.current = false;
      pendingIdentityVerifyRef.current = null;
      if (identityRecheckTimerRef.current !== null) {
        window.clearTimeout(identityRecheckTimerRef.current);
        identityRecheckTimerRef.current = null;
      }
      pendingDevicePriorityRef.current = null;
      pendingFaceJumpVerifyRef.current = false;
      faceBoxHistoryRef.current = [];
      prevIdentityFaceBoxRef.current = null;
      multiFaceConfirmRef.current = createMultiFaceConfirmationState();
      identityConfirmRef.current = createIdentityConfirmationState();
      sessionBaselineStateRef.current = createSessionBaselineState();
      sessionFaceDescriptorRef.current = null;
      examStartIdentityCheckDoneRef.current = false;
      faceConsecutiveErrorsRef.current = 0;
      objectConsecutiveErrorsRef.current = 0;
      examStartedAtRef.current = Date.now();
    }
  }, [enabled]);

  const subscribeMicLevel = React.useCallback(
    (listener: (level: number) => void) => {
      micLevelListenersRef.current.add(listener);
      listener(0);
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

  const syncReminderUiState = React.useCallback(
    (evaluation: ReminderTickResult | null) => {
      if (!evaluation || evaluation.stage === "NORMAL") {
        if (evaluation) {
          reminderMachineRef.current = evaluation.nextState;
        }
        isReminderOverlayActiveRef.current = false;
        if (reminderUiKeyRef.current !== "NORMAL||||") {
          reminderUiKeyRef.current = "NORMAL||||";
          setReminderState(DEFAULT_REMINDER_UI_STATE);
        }
        if (proctoringReminderRef.current !== null) {
          proctoringReminderRef.current = null;
          setProctoringReminder(null);
        }
        return;
      }

      isReminderOverlayActiveRef.current = evaluation.isBlockingBlurActive;
      const issuesKey = evaluation.activeIssues.join(",");
      const nextKey = `${evaluation.stage}|${evaluation.title ?? ""}|${evaluation.message ?? ""}|${evaluation.bannerMessage ?? ""}|${issuesKey}|${evaluation.countdownLabel}`;
      if (reminderUiKeyRef.current !== nextKey) {
        reminderUiKeyRef.current = nextKey;
        setReminderState({
          stage: evaluation.stage,
          isBlockingBlurActive: evaluation.isBlockingBlurActive,
          title: evaluation.title,
          message: evaluation.message,
          bannerMessage: evaluation.bannerMessage,
          activeIssues: evaluation.activeIssues,
          countdownLabel: evaluation.countdownLabel,
          escalationRemainingMs: evaluation.escalationRemainingMs,
        });
      }

      // Mirror Stage 2 lightweight top strip into legacy proctoringReminder shape for backward compatibility
      if (evaluation.stage === "TOP_BANNER_GRACE" && evaluation.bannerMessage) {
        const hasLighting =
          evaluation.activeIssues.includes("low_light") ||
          evaluation.activeIssues.includes("dark_identity");
        const hasFraming =
          evaluation.activeIssues.includes("edge_clip") ||
          evaluation.activeIssues.includes("head_turn_moderate");
        const nextKind: "edge" | "lighting" | "combined" =
          hasLighting && hasFraming
            ? "combined"
            : hasLighting
              ? "lighting"
              : "edge";
        if (
          proctoringReminderRef.current?.kind !== nextKind ||
          proctoringReminderRef.current?.message !== evaluation.bannerMessage
        ) {
          const nextBanner = {
            kind: nextKind,
            message: evaluation.bannerMessage,
          };
          proctoringReminderRef.current = nextBanner;
          setProctoringReminder(nextBanner);
        }
      } else if (proctoringReminderRef.current !== null) {
        proctoringReminderRef.current = null;
        setProctoringReminder(null);
      }
    },
    []
  );

  // Sync audio & speech pause state only when anyOverlayOpen or Blocking Blur Reminder transitions
  const prevOverlayOpenRef = React.useRef(false);
  React.useEffect(() => {
    const anyOpen = Boolean(
      activeViolationCard ||
        faceOverlay ||
        audioOverlay ||
        deviceOverlay ||
        identityOverlay ||
        browserOverlay ||
        reminderState.isBlockingBlurActive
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
    reminderState.isBlockingBlurActive,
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
      isRecordingClipRef.current = false;
      pendingAudioBlobRef.current = null;

      audioControllerRef.current?.stop(true);
      audioControllerRef.current = null;

      speechControllerRef.current?.stop();
      speechControllerRef.current = null;

      stopUnifiedWatchersRef.current?.();
      stopUnifiedWatchersRef.current = null;

      if (motionGrayCanvasRef.current) {
        motionGrayCanvasRef.current.width = 0;
        motionGrayCanvasRef.current.height = 0;
        motionGrayCanvasRef.current = null;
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
      latestMotionGray64x48Ref.current = null;
      headPoseBaselineRef.current = createInitialHeadPoseBaseline();
      headPoseBaselineSamplesRef.current = [];
      headPoseEmaRef.current = createInitialHeadPoseEmaState();
      yawViolationStreakRef.current = 0;
      yawViolationStartRef.current = null;
      yawDirectionRef.current = null;
      headPoseConsecutiveTicksRef.current = 0;
      headPoseHoldStartPerfRef.current = null;
      faceAbsenceStartedPerfRef.current = null;
      pendingReEntryVerifyRef.current = false;
      pendingPostMultiPersonVerifyRef.current = false;
      localIdentityAnomalyStartPerfRef.current = null;
      if (localMultiAngleRecheckTimerRef.current !== null) {
        window.clearTimeout(localMultiAngleRecheckTimerRef.current);
        localMultiAngleRecheckTimerRef.current = null;
      }
      lastObservedFaceCountRef.current = 0;
      prevFaceCenterRef.current = null;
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
      setIdentityOverlay(null);
      setBrowserOverlay(null);
    },
    [audioContext, markInternalOverlayMutation, stream]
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
      // Crisp, lightweight evidence snapshot: max 480px width, JPEG quality 0.65, capped < 35 KB
      return captureVideoFrameDataUrl(
        videoRef.current,
        480,
        0.65,
        snapshotCanvasRef.current,
        35_000
      );
    }
    return null;
  }, [videoRef]);

  const captureSnapshotRef = React.useRef(captureSnapshot);
  React.useEffect(() => {
    captureSnapshotRef.current = captureSnapshot;
  }, [captureSnapshot]);

  const computeHighestCategoryStrike = React.useCallback(
    (map: CategoryStrikeMap = categoryStrikesRef.current) => {
      return Math.max(
        map.head_pose,
        map.face_out_of_frame,
        map.multiple_people,
        map.unauthorized_person,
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
      frozenSnapshotDataUrl?: string | null;
    }) => {
      if (!enabled || maxStrikeTriggeredRef.current) return;

      const now = Date.now();
      const cooldown = params.cooldownMs ?? 6000;
      const lastAt = cooldownMapRef.current[params.type] ?? 0;
      if (now - lastAt < cooldown) {
        return;
      }
      cooldownMapRef.current[params.type] = now;

      // Synchronously freeze the offending frame BEFORE any state paint or await
      const snapshotDataUrl = resolveViolationSnapshotDataUrl(
        params.frozenSnapshotDataUrl,
        captureSnapshot
      );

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
        snapshotDataUrl,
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
   * - Freezes the exact offending-moment snapshot SYNCHRONOUSLY before opening the warning card,
   *   so the uploaded Admin evidence photo always reflects the exact moment of violation.
   */
  const commitCategoryStrike = React.useCallback(
    async (params: {
      category: ProctoringCategoryKey;
      violationType: ViolationType;
      detail: string;
      logTypeLabel: string;
      requiresFullscreenRestore?: boolean;
      step1Code?: Step1ViolationCode;
      frozenSnapshotDataUrl?: string | null;
    }) => {
      if (
        !enabled ||
        maxStrikeTriggeredRef.current ||
        isReminderOverlayActiveRef.current
      ) {
        return;
      }

      // CRITICAL ZERO-DELAY EVIDENCE FREEZE:
      // Synchronously capture (or bind an already-frozen) offending-frame JPEG BEFORE
      // any overlay paint, React render, setTimeout, or network await!
      const frozenSnapshotDataUrl = resolveViolationSnapshotDataUrl(
        params.frozenSnapshotDataUrl,
        captureSnapshot
      );

      // Dismiss any active non-strike reminder while the violation card is open (preserving global 5-min blur cooldown)
      reminderMachineRef.current = createReminderStateMachine(
        reminderMachineRef.current.blurCooldownUntilPerfMs
      );
      syncReminderUiState(null);

      const now = Date.now();
      const prevMap = categoryStrikesRef.current;
      const {
        nextMap,
        nextCount: nextCatCount,
        isTerminated: isolatedTerminated,
      } = applyIsolatedCategoryStrike(
        prevMap,
        params.category,
        CATEGORY_STRIKE_LIMIT
      );
      categoryStrikesRef.current = nextMap;
      setCategoryStrikes(nextMap);

      // Sync isolated face_out_of_frame counter directly to localStorage (never touches head_pose/faceStrikes!)
      if (params.category === "face_out_of_frame" && typeof window !== "undefined") {
        try {
          window.localStorage.setItem(faceOutOfFrameStorageKey, String(nextCatCount));
        } catch {
          // Ignore storage write errors
        }
      }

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
      const isTerminated = isolatedTerminated;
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

      // CRITICAL ZERO-AWAIT PATH (< 16ms):
      // Open <ViolationOverlayCard /> SYNCHRONOUSLY right after freezing the snapshot!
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

      if (isTerminated) {
        // Lock further triggers synchronously while keeping the card open until dismissed
        maxStrikeTriggeredRef.current = true;
      }

      setRecentAlert(`${categoryTitle} — ${chanceSummary}`);
      if (recentAlertTimerRef.current !== null) {
        window.clearTimeout(recentAlertTimerRef.current);
      }
      recentAlertTimerRef.current = window.setTimeout(() => {
        recentAlertTimerRef.current = null;
        setRecentAlert(null);
      }, 6000);

      if (isTerminated) {
        const finalLog = [...violationLogRef.current];
        const terminationReason =
          params.category === "face_out_of_frame"
            ? "face_out_of_frame_limit"
            : undefined;
        // Defer hardware teardown, termination callback, and DB upload to the next macrotask
        // using the ALREADY-FROZEN snapshot from the exact offending frame (never re-captured late!).
        window.setTimeout(() => {
          void (async () => {
            shutdownAllResources(true);
            onMaxStrikesReachedRef.current?.({
              reason: `Terminated: ${categoryTitle} (3/3) — ${params.detail}`,
              terminationReason,
              terminatedCategory: params.category,
              terminatedCategoryTitle: categoryTitle,
              strikes: CATEGORY_STRIKE_LIMIT,
              faceStrikes: faceStrikeCountRef.current,
              audioStrikes: audioStrikeCountRef.current,
              deviceStrikes: deviceStrikeCountRef.current,
              locationStrikes: 0,
              identityStrikes: identityStrikeCountRef.current,
              categoryStrikes: nextMap,
              violationLog: finalLog,
            });
            await persistViolationResilient({
              attemptId,
              examId,
              studentId,
              studentName,
              type: params.violationType,
              severity: "critical",
              description: fullDescription,
              snapshotDataUrl: frozenSnapshotDataUrl || undefined,
              incrementStrike: true,
              extraAttemptFields: {
                faceStrikes: faceStrikeCountRef.current,
                audioStrikes: audioStrikeCountRef.current,
                deviceStrikes: deviceStrikeCountRef.current,
                locationStrikes: 0,
                identityStrikes: identityStrikeCountRef.current,
                strikes: highestSingleCategoryStrike,
                categoryStrikes: nextMap,
                terminated: true,
                terminatedCategory: params.category,
                terminatedCategoryTitle: categoryTitle,
                ...(terminationReason ? { terminationReason } : {}),
              },
            });
          })();
        }, 0);
        return;
      }

      // Upload the ALREADY-FROZEN offending-frame snapshot in the background (never re-captured late!)
      window.setTimeout(() => {
        void (async () => {
          await persistViolationResilient({
            attemptId,
            examId,
            studentId,
            studentName,
            type: params.violationType,
            severity: "high",
            description: fullDescription,
            snapshotDataUrl: frozenSnapshotDataUrl || undefined,
            incrementStrike: true,
            extraAttemptFields: {
              faceStrikes: faceStrikeCountRef.current,
              audioStrikes: audioStrikeCountRef.current,
              deviceStrikes: deviceStrikeCountRef.current,
              locationStrikes: 0,
              identityStrikes: identityStrikeCountRef.current,
              strikes: highestSingleCategoryStrike,
              categoryStrikes: nextMap,
            },
          });
        })();
      }, 0);
    },
    [
      attemptId,
      captureSnapshot,
      computeHighestCategoryStrike,
      enabled,
      examId,
      faceOutOfFrameStorageKey,
      formatChanceMessage,
      openViolationCard,
      persistViolationResilient,
      shutdownAllResources,
      studentId,
      studentName,
      syncReminderUiState,
    ]
  );

  // Category 1: Head Posture Violation (head_pose: 0/3 -> 1/3 -> 2/3 -> 3/3)
  const recordFaceViolationStrike = React.useCallback(
    async (
      telemetry: GazeTelemetry,
      frozenSnapshotDataUrl?: string | null
    ) => {
      if (!enabled || maxStrikeTriggeredRef.current || hasAnyOverlayOpen()) {
        return;
      }

      const code: Step1ViolationCode =
        telemetry.violationCode ??
        (telemetry.status === "head_turn" ? "HEAD_TURNED" : "FACE_MISSING");
      const violationType: ViolationType =
        code === "HEAD_TURNED" ? "gaze_away" : "no_face";

      if (
        violationType === "gaze_away" &&
        !securitySettingsRef.current.enableFaceTurn
      ) {
        return;
      }
      if (
        violationType === "no_face" &&
        !securitySettingsRef.current.enableInFrameFace
      ) {
        return;
      }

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
        frozenSnapshotDataUrl,
      });
    },
    [commitCategoryStrike, enabled, hasAnyOverlayOpen, setPreWarningCategory]
  );

  const recordFaceViolationStrikeRef = React.useRef(recordFaceViolationStrike);
  React.useEffect(() => {
    recordFaceViolationStrikeRef.current = recordFaceViolationStrike;
  }, [recordFaceViolationStrike]);

  // Isolated Category: Face Out of Frame (face_out_of_frame: 0/3 -> 1/3 -> 2/3 -> 3/3)
  const recordFaceOutOfFrameStrike = React.useCallback(
    (
      absentTicks: number,
      absentMs: number,
      frozenSnapshotDataUrl?: string | null
    ) => {
      if (
        !enabled ||
        !securitySettingsRef.current.enableInFrameFace ||
        maxStrikeTriggeredRef.current ||
        hasAnyOverlayOpen()
      ) {
        return;
      }
      const now = Date.now();
      if (now < faceAbsenceCooldownUntilRef.current) {
        return;
      }
      if (now < faceAbsenceResumeGraceUntilRef.current) {
        return;
      }
      const nextCount = Math.min(
        CATEGORY_STRIKE_LIMIT,
        (categoryStrikesRef.current.face_out_of_frame ?? 0) + 1
      );
      console.debug("[FaceAbsenceGuard]", {
        absentTicks,
        absentMs: Math.round(absentMs),
        strikeCount: nextCount,
      });
      setPreWarningCategory("no_face", null);
      setPreWarningCategory("gaze_away", null);

      void commitCategoryStrike({
        category: "face_out_of_frame",
        violationType: "no_face",
        detail: FACE_OUT_OF_FRAME_MESSAGE,
        logTypeLabel: "FACE_OUT_OF_FRAME",
        step1Code: "FACE_MISSING",
        frozenSnapshotDataUrl,
      });
    },
    [commitCategoryStrike, enabled, hasAnyOverlayOpen, setPreWarningCategory]
  );

  const recordFaceOutOfFrameStrikeRef = React.useRef(recordFaceOutOfFrameStrike);
  React.useEffect(() => {
    recordFaceOutOfFrameStrikeRef.current = recordFaceOutOfFrameStrike;
  }, [recordFaceOutOfFrameStrike]);

  const commitCategoryStrikeRef = React.useRef(commitCategoryStrike);
  React.useEffect(() => {
    commitCategoryStrikeRef.current = commitCategoryStrike;
  }, [commitCategoryStrike]);

  // Question/Option Speech Match Violation (triggers ONLY when active question/option word or phrase is spoken)
  const recordQuestionSpeechMatch = React.useCallback(
    async (match: QuestionSpeechMatchResult) => {
      if (
        !enabled ||
        !securitySettingsRef.current.enableVoiceDetection ||
        maxStrikeTriggeredRef.current ||
        hasAnyOverlayOpen()
      ) {
        return;
      }

      const now = Date.now();
      if (now - examStartedAtRef.current < SPOKEN_STARTUP_GRACE_MS) {
        return;
      }
      if (now < continueCooldownUntilRef.current) {
        return;
      }
      if (now - lastSpokenStrikeAtRef.current < AUDIO_STRIKE_COOLDOWN_MS) {
        return;
      }
      lastSpokenStrikeAtRef.current = now;

      const nextVoiceCount = Math.min(
        CATEGORY_STRIKE_LIMIT,
        (categoryStrikesRef.current.voice_context ?? 0) + 1
      );
      const displayTerm = (match.matchedTerm || match.spokenToken || "").trim();
      const detail = `Spoken question/option match: "${displayTerm}"`;

      console.info("[QuestionSpeechGuard] Violation fired", {
        strike: nextVoiceCount,
        matchedTerm: displayTerm,
        spokenToken: match.spokenToken,
        source: match.source,
        kind: match.kind,
      });

      const currentQ = activeQuestionRef.current;
      const currentQSignature = currentQ
        ? `${currentQ.text}\u0000${currentQ.options.join("\u0001")}`
        : "";

      setSpokenAlert({
        message: detail,
        matchedPhrase: displayTerm,
        spokenToken: match.spokenToken,
        matchLayer: match.kind ?? null,
        matchedWords: displayTerm ? [displayTerm] : [],
        reason: match.source === "option" ? "option" : "question",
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
      }, 6500);

      await commitCategoryStrike({
        category: "voice_context",
        violationType: "spoken_question_detected",
        detail,
        logTypeLabel: "QUESTION_SPEECH_DETECTED",
      });
    },
    [commitCategoryStrike, enabled, hasAnyOverlayOpen]
  );

  const recordQuestionSpeechMatchRef = React.useRef(recordQuestionSpeechMatch);
  React.useEffect(() => {
    recordQuestionSpeechMatchRef.current = recordQuestionSpeechMatch;
  }, [recordQuestionSpeechMatch]);

  const logBrowserEventRef = React.useRef(logBrowserEvent);
  React.useEffect(() => {
    logBrowserEventRef.current = logBrowserEvent;
  }, [logBrowserEvent]);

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
      frozenSnapshotDataUrl?: string | null;
    }) => {
      if (
        !enabled ||
        !securitySettingsRef.current.enableUnauthorizedAccess ||
        maxStrikeTriggeredRef.current ||
        hasAnyOverlayOpen()
      ) {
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
        frozenSnapshotDataUrl: params.frozenSnapshotDataUrl,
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
      const frozenFrame = captureSnapshot();
      triggerBlackout(2000);
      void recordScreenShieldViolationRef.current({
        type: "tampering_detected",
        bannerMessage:
          "Security overlay tampering detected — modifying exam protection layers is strictly prohibited",
        description: detail,
        cooldownMs: SCREEN_SHIELD_COOLDOWN_MS,
        frozenSnapshotDataUrl: frozenFrame,
      });
    },
    [captureSnapshot, triggerBlackout]
  );

  // Category 2 (multiple_people) & Category 3 (unauthorized_person): Strictly Separated 3/3 Categories
  const recordIdentityViolationStrike = React.useCallback(
    async (
      reason: "multiple_people" | "identity_mismatch",
      detail: string,
      allowWhileIdentityOverlayOpen = false,
      frozenSnapshotDataUrl?: string | null
    ) => {
      if (!enabled || maxStrikeTriggeredRef.current) {
        return;
      }
      if (
        reason === "multiple_people" &&
        !securitySettingsRef.current.enableMultiplePeople
      ) {
        return;
      }
      if (
        reason === "identity_mismatch" &&
        !securitySettingsRef.current.enableUnauthorizedAccess
      ) {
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
        frozenSnapshotDataUrl,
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
    return buildQuestionSpeechIndex(activeQuestion).keywordCount;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeQuestionSignature]);

  // Always keep activeQuestionRef synchronously fresh before paint so SpeechRecognition
  // never reads a stale question immediately after navigation.
  React.useLayoutEffect(() => {
    activeQuestionRef.current = activeQuestion;
  });

  React.useEffect(() => {
    activeQuestionRef.current = activeQuestion;
    // Reset speech cooldown and clear any stale alert timer on question change
    lastSpokenStrikeAtRef.current = 0;
    lastMobileAudioClipAtRef.current = 0;
    if (spokenAlertTimerRef.current !== null) {
      window.clearTimeout(spokenAlertTimerRef.current);
      spokenAlertTimerRef.current = null;
    }
    speechControllerRef.current?.updateActiveQuestion(activeQuestion);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeQuestionSignature]);

  // Auto-dismiss context-voice alert banner when student navigates to a different question
  const visibleSpokenAlert =
    spokenAlert && spokenAlert.questionSignature === activeQuestionSignature
      ? spokenAlert
      : null;

  const [speechSupported] = React.useState(() =>
    typeof window !== "undefined" ? isQuestionSpeechRecognitionSupported() : true
  );

  // 2A. Volume-only / AnalyserNode voice violations are DISABLED completely.
  // Release redundant hardware audio tracks on mobile browsers when SpeechRecognition is
  // supported so Android Chrome never hits `audio-capture` / `aborted` mic contention.
  // Video/camera tracks and LiveKit video remain 100% untouched.
  React.useEffect(() => {
    if (!enabled || !resolvedSecurity.enableVoiceDetection) return;
    if (!stream) return;
    if (isMobileBrowser() && isQuestionSpeechRecognitionSupported()) {
      for (const track of stream.getAudioTracks()) {
        try {
          track.stop();
          stream.removeTrack(track);
        } catch {
          // Ignore track release errors
        }
      }
      if (audioContext && audioContext.state !== "closed") {
        void audioContext.close().catch(() => {});
      }
    }
    return undefined;
  }, [audioContext, enabled, micEpoch, resolvedSecurity.enableVoiceDetection, stream]);

  // 2B. Real-Time Question & Option Speech Matcher (Web Speech API, interimResults=true, maxAlternatives=3)
  // Fires ONLY when a distinctive word, academic short token, or consecutive 2-3 word phrase
  // from the currently displayed exam question or its options is spoken.
  // Completely ignores unrelated voices, background chatter, stop words, coughing, and room noise.
  React.useEffect(() => {
    if (!enabled || !resolvedSecurity.enableVoiceDetection) {
      return;
    }

    const speechCtrl = startQuestionSpeechGuard({
      lang: "en-US",
      cooldownMs: AUDIO_STRIKE_COOLDOWN_MS,
      getActiveQuestion: () => activeQuestionRef.current,
      onStatusChange: (status, detail) => {
        setSpeechGuardStatus(status);
        if (status === "listening" || status === "unsupported") {
          setMicStatus("active");
          setMicWarning(null);
        } else if (status === "permission_denied") {
          setMicStatus("missing");
          setMicWarning(
            detail ??
              "Mic Permission Required — enable microphone access for Question Voice Guard."
          );
          const nowLog = Date.now();
          if (nowLog - lastMicUnavailableLogAtRef.current >= 15_000) {
            lastMicUnavailableLogAtRef.current = nowLog;
            void logBrowserEventRef.current({
              type: "voice_detected",
              severity: "low",
              description: `MIC_UNAVAILABLE: ${detail ?? "Microphone permission denied for Question Voice Guard."}`,
              cooldownMs: 15_000,
            });
          }
        }
      },
      onMatch: (match) => {
        void recordQuestionSpeechMatchRef.current(match);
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
  }, [enabled, hasAnyOverlayOpen, micEpoch, resolvedSecurity.enableVoiceDetection]);

  // 3. SINGLE UNIFIED NON-OVERLAPPING 60FPS PROCTORING ENGINE:
  // - One coordinated sequential `setTimeout` tick loop (`isTickRunningRef` guard, base 250ms interval, paused when document.hidden === true)
  // - Runs MediaPipe FaceLandmarker (`numFaces: 3`, `outputFacialTransformationMatrixes: true`) ONCE every 250ms (4 FPS)
  //   and feeds that single inference pass into ALL 3 face guards in the same tick:
  //     1) Head Turn (Left/Right) + Head Pitch (Up/Down) (1s wait -> strike in 2nd second at >= 1.15s)
  //     2) Sudden Multiple People Detection (2 consecutive 250ms ticks, < 1s)
  //     3) Sudden Unauthorized Person / Face Mismatch (2 consecutive frontal ticks, < 1s, 3 chances)
  //   - Staggers Electronic Device ObjectDetector across separate ticks so main-thread work stays < 12ms per tick.
  React.useEffect(() => {
    if (!enabled) return;

    let cancelled = false;
    let lastFaceMonoMs = 0;
    let lastPhoneMonoMs = 0;
    let lastPhoneScanAt = 0;
    let lastFaceCostMs = 0;
    let lastObjCostMs = 0;
    let ranFaceLastTick = false;
    const isMobileDevice = isMobileBrowser();
    const basePhoneScanIntervalMs = isMobileDevice
      ? PHONE_MOBILE_SCAN_INTERVAL_MS
      : PHONE_SCAN_INTERVAL_MS;
    let adaptivePhoneScanIntervalMs = basePhoneScanIntervalMs;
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

    // Minimal reusable 64x48 offscreen canvas strictly for Electronic Device foreground motion trigger
    if (!motionGrayCanvasRef.current && typeof document !== "undefined") {
      const canvas = document.createElement("canvas");
      canvas.width = MOTION_GRID_WIDTH;
      canvas.height = MOTION_GRID_HEIGHT;
      canvas.getContext("2d", { willReadFrequently: true });
      motionGrayCanvasRef.current = canvas;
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
          return "Earphones / Earbuds Detected";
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
        case "other_electronic":
          return detectedItem || "Electronic Device Detected";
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
      tracker: PhoneGuardTracker,
      bypassCooldown = false
    ) => {
      if (cancelled || maxStrikeTriggeredRef.current || hasAnyOverlayOpen()) {
        return;
      }

      const isPriorityTrigger =
        stage1.verificationTriggerReason === "channel_a_detector" ||
        stage1.verificationTriggerReason === "channel_b_motion";

      // Single in-flight lock + 1-slot priority queue so phone/motion triggers are NEVER dropped while a sweep is busy
      if (isVerifyInFlightRef.current) {
        if (isPriorityTrigger) {
          pendingDevicePriorityRef.current = { stage1 };
        }
        return;
      }

      const nowMs = Date.now();
      if (!bypassCooldown) {
        if (isPriorityTrigger) {
          if (
            nowMs - lastDevicePriorityVerifyAtRef.current <
            DEVICE_PRIORITY_VERIFY_COOLDOWN_MS
          ) {
            return;
          }
        } else {
          if (nowMs - lastDeviceVerifyAtRef.current < DEVICE_VERIFY_COOLDOWN_MS) {
            return;
          }
        }
      }

      if (!securitySettingsRef.current.enableUnauthorizedAccess) {
        return;
      }
      isVerifyInFlightRef.current = true;
      lastDeviceVerifyAtRef.current = nowMs;
      if (isPriorityTrigger) {
        lastDevicePriorityVerifyAtRef.current = nowMs;
      }

      const abortCtrl = new AbortController();
      deviceVerifyAbortRef.current = abortCtrl;
      const timeoutId = window.setTimeout(() => {
        try {
          abortCtrl.abort();
        } catch {
          // Ignore abort error
        }
      }, 4500);

      try {
        // Synchronously freeze the exact offending-device frame BEFORE any async composite/AI call
        const frozenDeviceSnapshot = captureSnapshotRef.current();
        // Build 640x480 4-panel composite asynchronously via canvas.toBlob (JPEG 0.78, zero 60fps UI blocking)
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

        console.debug(
          "[DeviceGuard] Sending async 640x480 4-panel composite to verify-device:",
          {
            channel: stage1.verificationTriggerReason,
            priority: isPriorityTrigger,
            candidate: stage1.candidateLabel,
            localScore: Number(stage1.score.toFixed(2)),
          }
        );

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
        const confidence = Number.isFinite(rawConf)
          ? Math.max(0, Math.min(1, rawConf > 1 ? rawConf / 100 : rawConf))
          : 0;
        const detectedItem = (
          result.detectedItem || "non-electronic object"
        ).trim();
        const deviceCategory = (result.deviceCategory || "none").trim();

        // Sharp precision gates: earbuds/headphones >= 0.68, all other prohibited electronics >= 0.65
        const requiredConfidence =
          deviceCategory === "earbuds_or_headphones"
            ? EARBUD_AI_MIN_CONFIDENCE
            : DEVICE_AI_MIN_CONFIDENCE;

        if (
          !isProhibited ||
          deviceCategory === "none" ||
          confidence < requiredConfidence
        ) {
          // Update passive cooldown only (do not stall priority triggers on a newly raised phone)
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

        // Confirmed prohibited electronic device -> synchronous instant violation card
        console.debug("[DeviceGuard] Confirmed prohibited electronic device:", {
          deviceCategory,
          detectedItem,
          confidence,
          model: result.model,
        });
        pendingDevicePriorityRef.current = null;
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
          frozenSnapshotDataUrl: frozenDeviceSnapshot,
        });
      } catch (err) {
        // Zero false strikes on API timeout/error
        console.warn("[DeviceGuard] Verify error:", err);
      } finally {
        window.clearTimeout(timeoutId);
        if (deviceVerifyAbortRef.current === abortCtrl) {
          deviceVerifyAbortRef.current = null;
        }
        isVerifyInFlightRef.current = false;

        // Immediately drain queued priority trigger (e.g. phone raised during a periodic ear sweep)
        const queued = pendingDevicePriorityRef.current;
        if (
          queued &&
          !cancelled &&
          !maxStrikeTriggeredRef.current &&
          !hasAnyOverlayOpen() &&
          videoRef.current &&
          phoneTrackerRef.current
        ) {
          pendingDevicePriorityRef.current = null;
          void verifyCandidateWithAi(
            videoRef.current,
            queued.stage1,
            phoneTrackerRef.current,
            true
          );
        }
      }
    };

    const refFaceStorageKey = buildReferenceFaceStorageKey(
      examId,
      attemptId,
      studentId
    );
    const lockReferenceFace = (
      sourceUrl: string,
      isPreEnrolled: boolean,
      persistToStorage: boolean
    ) => {
      if (!sourceUrl || referenceFaceBase64Ref.current) return;
      referenceFaceBase64Ref.current = sourceUrl;
      referenceIsPreEnrolledRef.current = isPreEnrolled;

      if (persistToStorage && typeof window !== "undefined" && examId && studentId) {
        try {
          window.sessionStorage.setItem(refFaceStorageKey, sourceUrl);
        } catch {
          // Ignore sessionStorage quota errors
        }
      }

      if (typeof window !== "undefined") {
        const img = new window.Image();
        if (!sourceUrl.startsWith("data:")) {
          img.crossOrigin = "anonymous";
        }
        img.onload = () => {
          if (cancelled) return;
          referenceFaceImgRef.current = img;
          console.info(
            "[IdentityGuard] Reference locked, bytes:",
            sourceUrl.length
          );
        };
        img.onerror = () => {
          // If an external URL fails to load/CORS, unlock so we cleanly fall back to sessionStorage or first exam frame
          if (referenceFaceBase64Ref.current === sourceUrl) {
            referenceFaceBase64Ref.current = null;
            referenceFaceImgRef.current = null;
            referenceIsPreEnrolledRef.current = false;
            console.warn(
              "[IdentityGuard] Failed to decode pre-enrolled reference photo; falling back to exam-start capture."
            );
          }
        };
        img.src = sourceUrl;
      }
    };

    // Priority 1: Registration photo (student.photoUrl) or Pre-Flight verified snapshot
    if (!referenceFaceBase64Ref.current && enrolledPhotoUrlRef.current) {
      lockReferenceFace(enrolledPhotoUrlRef.current, true, true);
    }

    // Priority 2: Persisted sessionStorage reference photo for this examId + studentId
    if (
      !referenceFaceBase64Ref.current &&
      typeof window !== "undefined" &&
      examId &&
      studentId
    ) {
      try {
        const savedRefFace = window.sessionStorage.getItem(refFaceStorageKey);
        if (
          savedRefFace &&
          (savedRefFace.startsWith("data:image/") ||
            savedRefFace.startsWith("http://") ||
            savedRefFace.startsWith("https://"))
        ) {
          lockReferenceFace(savedRefFace, false, false);
        }
      } catch {
        // Ignore sessionStorage read restrictions
      }
    }

    const verifyIdentityWithAi = async (
      compositeImageBase64: string,
      triggerReason: string,
      liveGeomSnapshot: number[],
      isPriority: boolean,
      bypassCooldown = false,
      isConfirmationRecheck = false
    ) => {
      if (
        cancelled ||
        maxStrikeTriggeredRef.current ||
        hasAnyOverlayOpen() ||
        !compositeImageBase64
      ) {
        return;
      }

      if (isIdentityVerifyInFlightRef.current) {
        if (isPriority || isConfirmationRecheck) {
          pendingIdentityVerifyRef.current = {
            triggerReason,
            isPriority: true,
            isConfirmationRecheck,
          };
        }
        return;
      }

      const nowMs = Date.now();
      if (!bypassCooldown) {
        if (isPriority) {
          if (
            nowMs - lastIdentityPriorityVerifyAtRef.current <
            IDENTITY_PRIORITY_VERIFY_COOLDOWN_MS
          ) {
            return;
          }
        } else {
          if (
            nowMs - lastIdentityVerifyAtRef.current <
            IDENTITY_VERIFY_COOLDOWN_MS
          ) {
            return;
          }
        }
      }

      if (!securitySettingsRef.current.enableUnauthorizedAccess) {
        return;
      }
      isIdentityVerifyInFlightRef.current = true;
      lastIdentityVerifyAtRef.current = nowMs;
      if (isPriority) {
        lastIdentityPriorityVerifyAtRef.current = nowMs;
      }

      // Synchronously freeze the candidate frame BEFORE awaiting server AI verification
      const frozenIdentitySnapshot = captureSnapshotRef.current();

      const abortCtrl = new AbortController();
      identityVerifyAbortRef.current = abortCtrl;
      const timeoutId = window.setTimeout(() => {
        abortCtrl.abort();
      }, IDENTITY_VERIFY_TIMEOUT_MS);

      const dispatchPerf =
        typeof performance !== "undefined" ? performance.now() : Date.now();
      lastIdentityVerifyDispatchPerfRef.current = dispatchPerf;

      try {
        console.debug(
          "[IdentityGuard] Dispatching side-by-side 384x192 AI verification (/api/proctoring/verify-identity):",
          { triggerReason, isPriority }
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

        const decision = decideIdentityVerificationAction({
          isSamePerson: data.isSamePerson,
          confidence: data.confidence,
          isConfirmationRecheck,
        });
        const { normalizedConfidence, isSamePerson } = decision;
        const elapsedMs = Math.round(
          (typeof performance !== "undefined" ? performance.now() : Date.now()) -
            dispatchPerf
        );

        console.debug("[IdentityGuard]", {
          source: "ai_verify",
          minDist: latestFaceApiMatchRef.current?.distance ?? null,
          isSamePerson,
          confidence: normalizedConfidence,
          elapsedMs,
          action: decision.action,
        });

        if (decision.action === "pass") {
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

        if (decision.action === "recheck") {
          if (identityRecheckTimerRef.current !== null) {
            window.clearTimeout(identityRecheckTimerRef.current);
          }
          identityRecheckTimerRef.current = window.setTimeout(() => {
            identityRecheckTimerRef.current = null;
            if (cancelled || maxStrikeTriggeredRef.current || hasAnyOverlayOpen()) {
              return;
            }
            pendingIdentityVerifyRef.current = {
              triggerReason: `Confirmation re-check (${normalizedConfidence}): ${triggerReason}`,
              isPriority: true,
              isConfirmationRecheck: true,
            };
          }, IDENTITY_RECHECK_DELAY_MS);
          return;
        }

        pendingIdentityVerifyRef.current = null;
        if (identityRecheckTimerRef.current !== null) {
          window.clearTimeout(identityRecheckTimerRef.current);
          identityRecheckTimerRef.current = null;
        }

        // Smart Dark/Backlit Identity Gate:
        // If the face bounding box is poorly lit or heavily backlit, NEVER issue a false
        // Unauthorized Access strike — route into the 3-Stage Lighting Reminder instead (0 strikes).
        const currentFaceLight = latestFaceLightingRef.current;
        if (currentFaceLight && !currentFaceLight.isFaceClearlyVisible) {
          darkIdentityReminderUntilRef.current =
            (typeof performance !== "undefined"
              ? performance.now()
              : Date.now()) + 2800;
          localIdentityAnomalyStartPerfRef.current = null;
          setPreWarningCategory("face_mismatch", null);
          return;
        }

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

        void recordIdentityViolationStrikeRef.current(
          "identity_mismatch",
          "Unauthorized Person Detected — Candidate does not match registered student",
          false,
          frozenIdentitySnapshot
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

        const queued = pendingIdentityVerifyRef.current;
        if (
          queued &&
          !cancelled &&
          !maxStrikeTriggeredRef.current &&
          !hasAnyOverlayOpen() &&
          videoRef.current &&
          referenceFaceImgRef.current &&
          gazeTelemetryRef.current.faceCount === 1 &&
          gazeTelemetryRef.current.primaryLandmarks &&
          gazeTelemetryRef.current.poseGate?.isFrontalForIdentity
        ) {
          const liveVideo = videoRef.current;
          const liveLandmarks = gazeTelemetryRef.current.primaryLandmarks;
          const pg = gazeTelemetryRef.current.poseGate;
          const avgLuma = computeAverageFaceLuma(
            liveVideo,
            liveLandmarks,
            identityLumaCanvasRef.current
          );
          const gateCheck = evaluateIdentityQualityGate(
            {
              faceCount: gazeTelemetryRef.current.faceCount,
              isClipped: pg.isClipped,
              yawDeg: pg.smoothedYaw,
              pitchDeg: pg.smoothedPitch,
              rollDeg: pg.rollDeg,
              faceBoxWidth: pg.faceBoxWidth ?? 0.2,
              centerMotionDelta: pg.centerMotionDelta,
              averageLuma: avgLuma,
            },
            "live"
          );
          if (!gateCheck.passed) {
            return;
          }

          pendingIdentityVerifyRef.current = null;
          const refImg = referenceFaceImgRef.current;
          if (
            !identityCompositeCanvasRef.current &&
            typeof document !== "undefined"
          ) {
            identityCompositeCanvasRef.current =
              document.createElement("canvas");
          }
          const liveGeom = computeMediaPipeGeometryDescriptor(
            liveLandmarks,
            liveVideo.videoWidth,
            liveVideo.videoHeight
          );
          void buildSideBySideIdentityCompositeAsync(
            refImg,
            liveVideo,
            liveLandmarks,
            identityCompositeCanvasRef.current,
            0.74
          ).then((freshComposite) => {
            if (
              freshComposite &&
              !cancelled &&
              !maxStrikeTriggeredRef.current &&
              !hasAnyOverlayOpen()
            ) {
              void verifyIdentityWithAi(
                freshComposite,
                queued.triggerReason,
                liveGeom,
                queued.isPriority,
                true,
                Boolean(queued.isConfirmationRecheck)
              );
            }
          });
        }
      }
    };

    const triggerBackgroundFaceDescriptorSync = (
      video: HTMLVideoElement,
      nowMs: number
    ) => {
      const checkIntervalMs = isMobileBrowser()
        ? IDENTITY_MOBILE_CHECK_INTERVAL_MS
        : IDENTITY_CHECK_INTERVAL_MS;
      if (
        faceApiCheckInFlightRef.current ||
        (!forceImmediateIdentityCheckRef.current &&
          nowMs - lastIdentityCheckAtRef.current < checkIntervalMs)
      ) {
        return;
      }

      lastIdentityCheckAtRef.current = nowMs;
      forceImmediateIdentityCheckRef.current = false;
      faceApiCheckInFlightRef.current = true;
      // Freeze the exact frame being evaluated BEFORE async face-descriptor inference
      const frozenLocalIdentitySnapshot = captureSnapshotRef.current();

      void extractFastFaceDescriptor(video)
        .then((liveDesc) => {
          if (cancelled || maxStrikeTriggeredRef.current) return;
          if (!liveDesc || liveDesc.length !== 128) return;

          const postTelemetry = gazeTelemetryRef.current;
          if (postTelemetry.faceCount !== 1) {
            return;
          }

          if (
            !enrolledFaceDescriptorRef.current ||
            enrolledFaceDescriptorRef.current.length !== 128
          ) {
            enrolledFaceDescriptorRef.current = liveDesc;
            sessionBaselineStateRef.current = updateSessionBaselineDescriptor(
              sessionBaselineStateRef.current,
              liveDesc,
              0,
              true
            );
            sessionFaceDescriptorRef.current =
              sessionBaselineStateRef.current.descriptor ?? liveDesc;
          }

          const enrolledRef = enrolledFaceDescriptorRef.current;
          const posePool =
            enrolledPoseDescriptorsRef.current.length > 0
              ? enrolledPoseDescriptorsRef.current
              : [enrolledRef];

          // Minimum 128-D L2 Euclidean distance across ALL enrolled pose descriptors
          let distToRegistered = Number.POSITIVE_INFINITY;
          for (let i = 0; i < posePool.length; i += 1) {
            const d = computeEuclideanDistance128(liveDesc, posePool[i]);
            if (d < distToRegistered) distToRegistered = d;
          }
          if (!Number.isFinite(distToRegistered)) {
            distToRegistered = computeEuclideanDistance128(liveDesc, enrolledRef);
          }

          const latestLighting = latestFaceLightingRef.current;
          const isFaceClearlyVisible = latestLighting
            ? latestLighting.isFaceClearlyVisible
            : true;

          const pBox = postTelemetry.primaryFaceBox;
          const currentFaceBox: IdentityFaceBox | null = pBox
            ? {
                centerX: (pBox.minX + pBox.maxX) * 0.5,
                centerY: (pBox.minY + pBox.maxY) * 0.5,
                width: Math.max(0.01, pBox.maxX - pBox.minX),
                height: Math.max(0.01, pBox.maxY - pBox.minY),
              }
            : null;

          // Layer 1: Sample Validity, Stability, Lighting & MAR Cough/Yawn/Occlusion Gate
          const sampleValidity = evaluateIdentitySampleValidity({
            isFaceClearlyVisible,
            farCheekRatio: postTelemetry.farCheekRatio ?? null,
            pitchDeg: postTelemetry.poseGate?.pitchDeg ?? null,
            rollDeg: postTelemetry.poseGate?.rollDeg ?? null,
            currentBox: currentFaceBox,
            previousBox: prevIdentityFaceBoxRef.current,
            landmarks: postTelemetry.primaryLandmarks ?? null,
          });
          prevIdentityFaceBoxRef.current = currentFaceBox;

          // Layer 2: Poison-proof rolling session baseline (ONLY clean, frontal, well-lit, dist <= 0.50)
          sessionBaselineStateRef.current = updateSessionBaselineDescriptor(
            sessionBaselineStateRef.current,
            liveDesc,
            distToRegistered,
            sampleValidity.valid
          );
          sessionFaceDescriptorRef.current =
            sessionBaselineStateRef.current.descriptor;

          const distToSession =
            sessionBaselineStateRef.current.descriptor &&
            sessionBaselineStateRef.current.descriptor.length === 128
              ? computeEuclideanDistance128(
                  liveDesc,
                  sessionBaselineStateRef.current.descriptor
                )
              : null;

          // Update displayed similarity % using best clean match (primary or session baseline)
          const primaryCmp = compareFaceDescriptors(
            liveDesc,
            enrolledRef,
            IDENTITY_MISMATCH_DISTANCE_THRESHOLD
          );
          let effectiveCmp = primaryCmp;
          if (
            sessionBaselineStateRef.current.descriptor &&
            sessionBaselineStateRef.current.descriptor.length === 128
          ) {
            const sessionCmp = compareFaceDescriptors(
              liveDesc,
              sessionBaselineStateRef.current.descriptor,
              IDENTITY_MISMATCH_DISTANCE_THRESHOLD
            );
            if (sessionCmp.distance < primaryCmp.distance) {
              effectiveCmp = {
                matched: sessionCmp.distance <= IDENTITY_MATCH_MAX_DIST,
                distance: sessionCmp.distance,
                cosineSimilarity: sessionCmp.cosineSimilarity,
                similarityPercent: Math.max(
                  primaryCmp.similarityPercent,
                  sessionCmp.similarityPercent
                ),
              };
            }
          }
          latestFaceApiMatchRef.current = {
            ...effectiveCmp,
            anchorUsed:
              distToSession !== null && distToSession < distToRegistered
                ? "session"
                : "enrolled",
            updatedAt: Date.now(),
          };
          publishIdentityMatchPercent(effectiveCmp.similarityPercent);

          const checkNowMs = Date.now();
          const checkNowPerf =
            typeof performance !== "undefined" ? performance.now() : checkNowMs;
          const canEnforce =
            securitySettingsRef.current.enableUnauthorizedAccess &&
            checkNowMs - examStartedAtRef.current >= STARTUP_GRACE_MS &&
            checkNowMs >= continueCooldownUntilRef.current &&
            !hasAnyOverlayOpen() &&
            !isReminderOverlayActiveRef.current;

          const clearLocalRecheckTimer = () => {
            if (localMultiAngleRecheckTimerRef.current !== null) {
              window.clearTimeout(localMultiAngleRecheckTimerRef.current);
              localMultiAngleRecheckTimerRef.current = null;
            }
          };

          // Layer 3: 3-Tier Decision Band + 3-Clean-Frame Confirmation (mean > 0.68)
          const confirmStep = stepIdentityMismatchConfirmation(
            identityConfirmRef.current,
            {
              nowMs: checkNowMs,
              blockedByModal: !canEnforce,
              sampleValidity,
              distToRegistered,
              distToSession,
            }
          );
          identityConfirmRef.current = confirmStep.state;

          if (confirmStep.action === "lighting_reminder") {
            clearLocalRecheckTimer();
            pendingBorderlineVerifyRef.current = false;
            darkIdentityReminderUntilRef.current = checkNowPerf + 2800;
            return;
          }

          if (confirmStep.action === "skip") {
            clearLocalRecheckTimer();
            return;
          }

          if (confirmStep.action === "trigger_imposter") {
            clearLocalRecheckTimer();
            identityConfirmRef.current = createIdentityConfirmationState();
            pendingBorderlineVerifyRef.current = false;
            console.debug("[IdentityGuard]", {
              source: "smart_identity_3clean",
              distToRegistered: Number(distToRegistered.toFixed(4)),
              distToSession:
                distToSession !== null ? Number(distToSession.toFixed(4)) : null,
              meanRegDist:
                confirmStep.meanRegisteredDistance !== null
                  ? Number(confirmStep.meanRegisteredDistance.toFixed(4))
                  : null,
              meanSessionDist:
                confirmStep.meanSessionDistance !== null
                  ? Number(confirmStep.meanSessionDistance.toFixed(4))
                  : null,
              action: "strike",
            });
            setPreWarningCategory("gaze_away", null);
            setPreWarningCategory("no_face", null);
            setPreWarningCategory("face_mismatch", null);
            setIdentityGuardStatus("mismatch");
            void recordIdentityViolationStrikeRef.current(
              "identity_mismatch",
              "Unauthorized Person Detected — Candidate does not match registered student",
              false,
              frozenLocalIdentitySnapshot
            );
            return;
          }

          if (confirmStep.action === "confirming" && confirmStep.shouldRapidRecheck) {
            clearLocalRecheckTimer();
            localMultiAngleRecheckTimerRef.current = window.setTimeout(() => {
              localMultiAngleRecheckTimerRef.current = null;
              if (
                cancelled ||
                maxStrikeTriggeredRef.current ||
                hasAnyOverlayOpen() ||
                isReminderOverlayActiveRef.current
              ) {
                return;
              }
              const liveVideo = videoRef.current;
              if (liveVideo && liveVideo.readyState >= 2) {
                forceImmediateIdentityCheckRef.current = true;
                triggerBackgroundFaceDescriptorSync(liveVideo, Date.now());
              }
            }, IDENTITY_CONFIRMATION_RECHECK_MS);
            console.debug("[IdentityGuard]", {
              source: "smart_identity_3clean",
              distToRegistered: Number(distToRegistered.toFixed(4)),
              distToSession:
                distToSession !== null ? Number(distToSession.toFixed(4)) : null,
              streak: confirmStep.state.streak,
              action: "confirming_recheck_150ms",
            });
            return;
          }

          // Band 1 (`VERIFIED_SAME_STUDENT`) or Band 2 (`BORDERLINE_UNCERTAIN`) or modal reset
          clearLocalRecheckTimer();
          if (confirmStep.band === "VERIFIED_SAME_STUDENT") {
            pendingBorderlineVerifyRef.current = false;
            darkIdentityReminderUntilRef.current = 0;
          } else if (confirmStep.action === "wait_borderline") {
            pendingBorderlineVerifyRef.current = true;
          }
        })
        .catch(() => {
          // Ignore async face descriptor extraction error
        })
        .finally(() => {
          faceApiCheckInFlightRef.current = false;
        });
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

        // Minimal 64x48 grayscale capture strictly for Electronic Device foreground entry motion trigger
        const motionGray64x48 = captureMotionGray64x48(
          video,
          motionGrayCanvasRef.current
        );
        if (motionGray64x48) {
          latestMotionGray64x48Ref.current = motionGray64x48;
        }

        const stage1 = evaluateStage1ElectronicCandidateFrame(
          detector,
          video,
          tracker,
          monoMs,
          nowMs,
          gazeTelemetryRef.current.faceCount >= 1,
          latestMotionGray64x48Ref.current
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
          const frozenPhoneSnapshot = captureSnapshotRef.current();
          resetDeviceCandidateStreak(tracker);
          setPreWarningCategory("mobile_phone", null);
          void recordScreenShieldViolationRef.current({
            type: "mobile_phone_detected",
            bannerMessage: "Mobile Phone Detected",
            description: stage1.instantLocalStrikeDescription,
            cooldownMs: PHONE_STRIKE_COOLDOWN_MS,
            frozenSnapshotDataUrl: frozenPhoneSnapshot,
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
          ? "mobile_question_speech_guard"
          : "desktop_question_speech_guard";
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
          yawDirectionRef.current = null;
          headPoseConsecutiveTicksRef.current = 0;
          headPoseHoldStartPerfRef.current = null;
          multiFaceConfirmRef.current = createMultiFaceConfirmationState();
          identityMismatchConsecutiveTicksRef.current = 0;
          identityConfirmRef.current = createIdentityConfirmationState();
          localIdentityAnomalyStartPerfRef.current = null;
          faceAbsenceTrackerRef.current = createFaceAbsenceTracker();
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
        const videoReady = isVideoFrameReadyForFaceCheck(video);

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
        // - Never run FaceLandmarker and ObjectDetector inside the same tick!
        // - Total Fault Isolation: ObjectDetector NEVER depends on FaceLandmarker
        //   succeeding (`ranFaceLastTick` only arbitrates when FaceLandmarker is
        //   healthy; if FaceLandmarker is loading/errored, Device lane still runs!).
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
          (faceAbsenceTrackerRef.current.absentTicks > 0 ||
            extremeHeadTurnTrackerRef.current.consecutiveExtremeTicks > 0 ||
            yawViolationStreakRef.current > 0 ||
            headPoseConsecutiveTicksRef.current > 0 ||
            multiFaceConfirmRef.current.streak > 0);
        const phoneDue =
          objectReady &&
          !isReminderOverlayActiveRef.current &&
          elapsedSinceStart >= INITIAL_EARBUD_SWEEP_DELAY_MS &&
          !inContinueCooldown &&
          nowMs - lastPhoneScanAt >= adaptivePhoneScanIntervalMs;

        let stepCostMs = 0;

        // Lane B: Electronic Device Guard (240ms desktop / 320ms mobile staggered; isolated try/catch)
        if (
          !hasActiveFaceStreak &&
          phoneDue &&
          (!faceReady || ranFaceLastTick)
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
              : basePhoneScanIntervalMs;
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

            // Live 32x24 lighting & covered-lens probe BEFORE face inference:
            // Distinguishes flat pitch-black covered lenses (strict violation) from dim rooms
            // or bright overhead backlight (non-strike amber Lighting Reminder + boosted detection).
            const liveLighting = analyzeLiveVideoLighting(
              video,
              frameLumaCanvasRef.current
            );
            const meanFrameLuma = liveLighting?.meanLuminance ?? null;
            const isFrameBlackOrCovered = Boolean(liveLighting?.isCoveredLens);

            const telemetry = analyzeHeadAndGaze(
              activeLandmarker,
              video,
              monotonicMs,
              headPoseBaselineRef.current,
              prevFaceCenterRef.current,
              headPoseEmaRef.current,
              { boostedLighting: Boolean(liveLighting?.needsBoostedSensitivity) }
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
              telemetry.primaryFaceBox ??
              (telemetry.faceCount >= 1 && telemetry.primaryLandmarks
                ? computeFaceBoxFromLandmarks(telemetry.primaryLandmarks)
                : null);

            // Track Face Absence Duration for Trigger 2 (Re-Entry After >= 200ms Absence)
            if (
              telemetry.faceCount === 0 ||
              telemetry.status === "no_face" ||
              isFrameBlackOrCovered
            ) {
              faceBoxHistoryRef.current = [];
              if (faceAbsenceStartedPerfRef.current === null) {
                faceAbsenceStartedPerfRef.current = nowPerf;
              } else if (
                nowPerf - faceAbsenceStartedPerfRef.current >=
                IDENTITY_ABSENCE_REENTRY_THRESHOLD_MS
              ) {
                pendingReEntryVerifyRef.current = true;
              }
            } else {
              // Immediate 0ms identity re-check trigger on 0 -> 1 face transition
              if (
                lastObservedFaceCountRef.current === 0 &&
                telemetry.faceCount === 1
              ) {
                forceImmediateIdentityCheckRef.current = true;
                pendingReEntryVerifyRef.current = true;
              }
              faceAbsenceStartedPerfRef.current = null;
              // Track Trigger 4: Sudden face position (>18% frame shift) or scale (>18% w/h jump) within 900ms
              if (telemetry.faceCount === 1 && detectedFaceBox) {
                const cx = (detectedFaceBox.minX + detectedFaceBox.maxX) * 0.5;
                const cy = (detectedFaceBox.minY + detectedFaceBox.maxY) * 0.5;
                const w = Math.max(0.01, detectedFaceBox.maxX - detectedFaceBox.minX);
                const h = Math.max(0.01, detectedFaceBox.maxY - detectedFaceBox.minY);
                const history = faceBoxHistoryRef.current;
                while (
                  history.length > 0 &&
                  nowMs - history[0].ts > IDENTITY_FACE_JUMP_WINDOW_MS
                ) {
                  history.shift();
                }
                let jumped = false;
                for (let i = 0; i < history.length; i += 1) {
                  const prevBox = history[i];
                  const centerShift = Math.hypot(cx - prevBox.cx, cy - prevBox.cy);
                  const wJump = Math.abs(w - prevBox.w) / Math.max(prevBox.w, 0.05);
                  const hJump = Math.abs(h - prevBox.h) / Math.max(prevBox.h, 0.05);
                  if (
                    centerShift > IDENTITY_FACE_JUMP_CENTER_THRESHOLD ||
                    wJump > IDENTITY_FACE_JUMP_SIZE_THRESHOLD ||
                    hJump > IDENTITY_FACE_JUMP_SIZE_THRESHOLD
                  ) {
                    jumped = true;
                    break;
                  }
                }
                if (jumped) {
                  pendingFaceJumpVerifyRef.current = true;
                  forceImmediateIdentityCheckRef.current = true;
                  faceBoxHistoryRef.current = [{ cx, cy, w, h, ts: nowMs }];
                } else {
                  history.push({ cx, cy, w, h, ts: nowMs });
                }
              } else {
                faceBoxHistoryRef.current = [];
              }
            }
            lastObservedFaceCountRef.current =
              telemetry.status === "no_face" || isFrameBlackOrCovered
                ? 0
                : telemetry.faceCount;

            // Neutral Straight-Ahead Median Calibration (First 10 Clean Frontal Frames: yaw ±12° max, turnRatio ±0.12 max, pitch ±12° max UNTOUCHED)
            if (
              !headPoseBaselineRef.current.locked &&
              telemetry.faceCount === 1 &&
              telemetry.poseGate &&
              !telemetry.poseGate.isClipped &&
              Math.abs(telemetry.poseGate.rawYawDeg) <= 16 &&
              Math.abs(telemetry.poseGate.rawPitchDeg) <= 16 &&
              Math.abs(telemetry.poseGate.rollDeg) <= 16 &&
              telemetry.poseGate.centerMotionDelta < 0.035
            ) {
              headPoseBaselineSamplesRef.current.push({
                rawYawDeg: telemetry.poseGate.rawYawDeg,
                rawPitchDeg: telemetry.poseGate.rawPitchDeg,
                faceTurnRatio:
                  telemetry.poseGate.faceTurnRatio ??
                  telemetry.poseGate.cheekBalance,
              });
              if (
                headPoseBaselineSamplesRef.current.length >=
                HEAD_POSE_CALIBRATION_FRAMES
              ) {
                const samples = headPoseBaselineSamplesRef.current;
                const n = samples.length;
                const medianYaw = computeMedian(samples.map((s) => s.rawYawDeg));
                const medianPitch = computeMedian(
                  samples.map((s) => s.rawPitchDeg)
                );
                const medianTurnRatio = computeMedian(
                  samples.map((s) => s.faceTurnRatio)
                );
                headPoseBaselineRef.current = {
                  cameraYawOffsetDeg: clampCameraYawOffset(medianYaw),
                  cameraPitchOffsetDeg: clampCameraPitchOffset(medianPitch),
                  baselineCheekBalance:
                    clampCheekBalanceOffset(medianTurnRatio),
                  baselineTurnRatio: clampCheekBalanceOffset(medianTurnRatio),
                  sampleCount: n,
                  locked: true,
                };
                console.debug(
                  "[YawGuard] Median neutral baseline locked (10 frames; yaw ±12° max, turnRatio ±0.12 max, pitch ±12° max):",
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

            // Lock Reference Face Photo (Registration photo -> Pre-Flight fallback -> first sharp, well-lit frontal exam frame)
            if (!referenceFaceBase64Ref.current) {
              if (enrolledPhotoUrlRef.current) {
                lockReferenceFace(enrolledPhotoUrlRef.current, true, true);
              } else if (
                !isReferenceCaptureInFlightRef.current &&
                telemetry.faceCount === 1 &&
                telemetry.primaryLandmarks &&
                telemetry.poseGate
              ) {
                const refLuma = computeAverageFaceLuma(
                  video,
                  telemetry.primaryLandmarks,
                  identityLumaCanvasRef.current
                );
                const refGate = evaluateIdentityQualityGate(
                  {
                    faceCount: telemetry.faceCount,
                    isClipped: telemetry.poseGate.isClipped,
                    yawDeg: telemetry.poseGate.smoothedYaw,
                    pitchDeg: telemetry.poseGate.smoothedPitch,
                    rollDeg: telemetry.poseGate.rollDeg,
                    faceBoxWidth: telemetry.poseGate.faceBoxWidth ?? 0.2,
                    centerMotionDelta: telemetry.poseGate.centerMotionDelta,
                    averageLuma: refLuma,
                  },
                  "reference"
                );
                if (refGate.passed) {
                  if (
                    !referenceCropCanvasRef.current &&
                    typeof document !== "undefined"
                  ) {
                    referenceCropCanvasRef.current =
                      document.createElement("canvas");
                  }
                  isReferenceCaptureInFlightRef.current = true;
                  void captureCroppedFace256Async(
                    video,
                    telemetry.primaryLandmarks,
                    referenceCropCanvasRef.current,
                    0.82
                  )
                    .then((capturedRefDataUrl) => {
                      if (
                        capturedRefDataUrl &&
                        !cancelled &&
                        !referenceFaceBase64Ref.current
                      ) {
                        lockReferenceFace(capturedRefDataUrl, false, true);
                        lastIdentitySafetySweepAtRef.current = Date.now();
                      }
                    })
                    .finally(() => {
                      isReferenceCaptureInFlightRef.current = false;
                    });
                }
              }
            }

            // ------------------------------------------------------------------------
            // CHECK 0: Sudden Sub-0.5s Face Out of Frame Guard (Strictly Isolated 3/3)
            //   - Triggers on validFaces === 0 OR black/covered frame (meanLuma < 10)
            //   - Requires >= 3 consecutive ticks AND >= 240ms (~250ms–350ms total)
            //   - Immediately clears head_pose / yaw / pitch / multi-person streaks so
            //     ONLY `face_out_of_frame` ever fires (zero cross-category double firing)
            // ------------------------------------------------------------------------
            const absenceStartupGracePassed =
              elapsedSinceStart >= FACE_ABSENCE_STARTUP_GRACE_MS;
            const absenceResumeGracePassed =
              nowMs >= faceAbsenceResumeGraceUntilRef.current;
            const absenceCooldownPassed =
              nowMs >= faceAbsenceCooldownUntilRef.current;

            const faceAwareLighting = detectedFaceBox
              ? analyzeLiveVideoLighting(
                  video,
                  frameLumaCanvasRef.current,
                  detectedFaceBox
                ) ?? liveLighting
              : liveLighting;
            latestFaceLightingRef.current = faceAwareLighting ?? null;

            const absenceEval = evaluateFaceAbsenceTick(
              faceAbsenceTrackerRef.current,
              {
                faceCount: telemetry.faceCount,
                meanFrameLuma,
                isCameraCovered: faceAwareLighting
                  ? faceAwareLighting.isCoveredLens
                  : undefined,
                faceBox: detectedFaceBox,
                frameWidth: video.videoWidth,
                frameHeight: video.videoHeight,
                frameReady: videoReady,
                nowPerfMs: nowPerf,
              }
            );

            // Evaluate 3-Stage Smart Reminder Engine (0 strikes; 450ms edge/lighting, 1,200ms moderate turn;
            // OK -> Top Reminder Box with shared 5:00 countdown -> Strict Violation Strike at 300,000ms)
            const reminderCfg = reminderSettingsRef.current;
            const reminderIssues: ReminderIssueKind[] = [];
            if (reminderCfg.enableReminders && !absenceEval.isAbsent && telemetry.faceCount === 1) {
              if (
                reminderCfg.headTurnReminder &&
                telemetry.headTurnOcclusionState === "MODERATE_TURN_REMINDER" &&
                securitySettingsRef.current.enableFaceTurn
              ) {
                reminderIssues.push("head_turn_moderate");
              }
              if (
                reminderCfg.frameCenterReminder &&
                absenceEval.framingState === "PARTIAL_EDGE_REMINDER" &&
                securitySettingsRef.current.enableInFrameFace
              ) {
                reminderIssues.push("edge_clip");
              }
              if (reminderCfg.lightingReminder) {
                if (nowPerf <= darkIdentityReminderUntilRef.current) {
                  reminderIssues.push("dark_identity");
                } else if (
                  faceAwareLighting &&
                  !faceAwareLighting.isFaceClearlyVisible
                ) {
                  reminderIssues.push("low_light");
                }
              }
            }

            const suppressReminders =
              !reminderCfg.enableReminders ||
              hasAnyOverlayOpen() ||
              maxStrikeTriggeredRef.current ||
              !pastGrace ||
              inContinueCooldown ||
              absenceEval.isAbsent ||
              telemetry.faceCount >= 2 ||
              telemetry.headTurnOcclusionState === "EXTREME_TURN_VIOLATION";

            const reminderEval = evaluateReminderTick(
              reminderMachineRef.current,
              {
                activeIssues: reminderIssues,
                frameReady: videoReady,
                nowPerfMs: nowPerf,
                violationOverlayOpen: suppressReminders,
              }
            );
            reminderMachineRef.current = reminderEval.nextState;
            syncReminderUiState(reminderEval);

            // 5-Minute Continuous Unfulfilled Reminder -> STRICT VIOLATION (STRIKE) with sync frozen-frame snapshot
            if (
              reminderEval.shouldTriggerViolation &&
              reminderEval.violationPayload &&
              !suppressReminders &&
              !maxStrikeTriggeredRef.current
            ) {
              const frozenUnfulfilledSnapshot = captureSnapshotRef.current();
              const vp = reminderEval.violationPayload;
              const targetCat: ProctoringCategoryKey =
                vp.kind === "head_turn"
                  ? "head_pose"
                  : vp.kind === "edge_clip"
                    ? "face_out_of_frame"
                    : "unauthorized_person";
              const targetViolationType: ViolationType =
                vp.kind === "head_turn"
                  ? "gaze_away"
                  : vp.kind === "edge_clip"
                    ? "no_face"
                    : "face_mismatch";
              const targetLogLabel =
                vp.kind === "head_turn"
                  ? "UNFULFILLED_HEAD_TURN_REMINDER"
                  : vp.kind === "edge_clip"
                    ? "UNFULFILLED_CENTERING_REMINDER"
                    : "UNFULFILLED_LIGHTING_REMINDER";
              void commitCategoryStrikeRef.current({
                category: targetCat,
                violationType: targetViolationType,
                detail: vp.reason,
                logTypeLabel: targetLogLabel,
                frozenSnapshotDataUrl: frozenUnfulfilledSnapshot,
              });
            }

            // STRICT VIOLATION PAUSE GATE:
            // Whenever Stage 1 or Stage 3 Blocking Blur Reminder Modal is open,
            // pause ALL violation counting and clear all active strike streaks so
            // zero strikes can accrue while the student adjusts their camera/lighting.
            if (reminderEval.isViolationCountingPaused) {
              faceAbsenceTrackerRef.current = createFaceAbsenceTracker();
              extremeHeadTurnTrackerRef.current =
                createExtremeHeadTurnTracker();
              yawViolationStreakRef.current = 0;
              yawViolationStartRef.current = null;
              yawDirectionRef.current = null;
              headPoseHoldStartPerfRef.current = null;
              headPoseConsecutiveTicksRef.current = 0;
              multiFaceConfirmRef.current = createMultiFaceConfirmationState();
              identityMismatchConsecutiveTicksRef.current = 0;
              identityConfirmRef.current = createIdentityConfirmationState();
              localIdentityAnomalyStartPerfRef.current = null;
              violationStartTimeRef.current = null;
              activeFaceViolationModeRef.current = null;
              setPreWarningCategory("gaze_away", null);
              setPreWarningCategory("no_face", null);
              setPreWarningCategory("multiple_faces", null);
            } else if (absenceEval.isAbsent) {
              // Immediately wipe all other visual streaks so no cross-category double fire occurs
              extremeHeadTurnTrackerRef.current =
                createExtremeHeadTurnTracker();
              yawViolationStreakRef.current = 0;
              yawViolationStartRef.current = null;
              yawDirectionRef.current = null;
              headPoseHoldStartPerfRef.current = null;
              headPoseConsecutiveTicksRef.current = 0;
              consecutiveOkFramesRef.current = 0;
              multiFaceConfirmRef.current = createMultiFaceConfirmationState();
              identityMismatchConsecutiveTicksRef.current = 0;
              identityConfirmRef.current = createIdentityConfirmationState();
              localIdentityAnomalyStartPerfRef.current = null;
              violationStartTimeRef.current = null;
              activeFaceViolationModeRef.current = null;
              setPreWarningCategory("gaze_away", null);
              setPreWarningCategory("multiple_faces", null);

              if (
                securitySettingsRef.current.enableInFrameFace &&
                absenceStartupGracePassed &&
                absenceResumeGracePassed &&
                absenceCooldownPassed &&
                !hasAnyOverlayOpen()
              ) {
                faceAbsenceTrackerRef.current = absenceEval.nextState;
                if (absenceEval.shouldTrigger) {
                  // Freeze exact offending frame SYNCHRONOUSLY at the trigger moment
                  const frozenAbsentSnapshot = captureSnapshotRef.current();
                  faceAbsenceTrackerRef.current = createFaceAbsenceTracker();
                  recordFaceOutOfFrameStrikeRef.current(
                    absenceEval.absentTicks,
                    absenceEval.absentMs,
                    frozenAbsentSnapshot
                  );
                }
              } else {
                faceAbsenceTrackerRef.current = createFaceAbsenceTracker();
              }
            } else {
              // Face reappeared and frame is lit -> reset absence tracker immediately
              faceAbsenceTrackerRef.current = createFaceAbsenceTracker();
              setPreWarningCategory("no_face", null);
            }

            // ------------------------------------------------------------------------
            // CHECK 1: Strict Multiple People Detection (3 consecutive genuine frames < 500ms)
            // (Skipped cleanly whenever Blocking Reminder Modal is open or frame is absent/black)
            // ------------------------------------------------------------------------
            if (reminderEval.isViolationCountingPaused || absenceEval.isAbsent) {
              // Skip Check 1 (multiple_people), Check 2 (unauthorized_person), and Check 3 (head_pose)
            } else if (telemetry.faceCount >= 2) {
              // Arm Trigger 3 (Post-Multi-Person Return) for when frame returns to 1 face
              pendingPostMultiPersonVerifyRef.current = true;
              identityMismatchConsecutiveTicksRef.current = 0;
              identityConfirmRef.current = createIdentityConfirmationState();
              localIdentityAnomalyStartPerfRef.current = null;
              extremeHeadTurnTrackerRef.current =
                createExtremeHeadTurnTracker();
              yawViolationStreakRef.current = 0;
              yawViolationStartRef.current = null;
              yawDirectionRef.current = null;
              headPoseConsecutiveTicksRef.current = 0;
              headPoseHoldStartPerfRef.current = null;
              violationStartTimeRef.current = null;
              activeFaceViolationModeRef.current = null;
              const multiStep = stepMultiFaceConfirmation(
                multiFaceConfirmRef.current,
                {
                  distinctFaceCount: telemetry.faceCount,
                  nowMs: nowPerf,
                  blockedByModal:
                    !pastGrace ||
                    inContinueCooldown ||
                    !securitySettingsRef.current.enableMultiplePeople,
                  requiredFrames: MULTI_FACE_CONFIRMATION_FRAMES,
                }
              );
              multiFaceConfirmRef.current = multiStep.state;
              if (
                pastGrace &&
                !inContinueCooldown &&
                securitySettingsRef.current.enableMultiplePeople
              ) {
                console.debug("[MultiFaceGuard]", {
                  faceCount: telemetry.rawFaceCount ?? telemetry.faceCount,
                  validCount: telemetry.faceCount,
                  streak: multiStep.state.streak,
                  elapsedMs: Math.round(multiStep.elapsedMs),
                });
                if (multiStep.triggered) {
                  const frozenMultiFaceSnapshot = captureSnapshotRef.current();
                  multiFaceConfirmRef.current = createMultiFaceConfirmationState();
                  setPreWarningCategory("multiple_faces", null);
                  setIdentityGuardStatus("multiple_people");
                  void recordIdentityViolationStrikeRef.current(
                    "multiple_people",
                    "Multiple People Detected — Only the registered candidate may be in view",
                    false,
                    frozenMultiFaceSnapshot
                  );
                }
              }
            } else {
              if (multiFaceConfirmRef.current.streak > 0) {
                multiFaceConfirmRef.current = createMultiFaceConfirmationState();
                setPreWarningCategory("multiple_faces", null);
              }

              // ----------------------------------------------------------------------
              // CHECK 2: Super-Fast Unauthorized Person AI Verification (5 Smart Triggers)
              //   - Identity-only relaxed frontal gate: |yaw| <= 26°, |pitch| <= 24°
              //   - Trigger 1: Exam-start check (500ms) when pre-enrolled/Pre-Flight photo is locked
              //   - Trigger 2: Face re-entry after >= 200ms absence (bypasses passive cooldown)
              //   - Trigger 3: Post-multi-person return (>= 2 faces -> 1 face, bypasses passive cooldown)
              //   - Trigger 4: Sudden face box/scale jump (>16% shift or >20% size within 800ms, bypasses passive cooldown)
              //   - Trigger 5: Continuous 4.5-second safety sweep (+ sustained local 3D anomaly)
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

                // Evaluate Local 3D Landmark Anomaly (>= 900ms continuous)
                let localAnomalyReady = false;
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
                      localAnomalyReady = true;
                    }
                  } else {
                    localIdentityAnomalyStartPerfRef.current = null;
                  }
                } else {
                  localIdentityAnomalyStartPerfRef.current = null;
                }

                const trigger1ExamStartReady =
                  referenceIsPreEnrolledRef.current &&
                  !examStartIdentityCheckDoneRef.current &&
                  elapsedSinceStart >= IDENTITY_EXAM_START_CHECK_DELAY_MS &&
                  !inContinueCooldown;

                const trigger5SafetySweepReady =
                  pastGrace &&
                  !inContinueCooldown &&
                  nowMs - lastIdentitySafetySweepAtRef.current >=
                    IDENTITY_SAFETY_SWEEP_INTERVAL_MS;

                if (!inContinueCooldown && referenceFaceImgRef.current) {
                  let activeTriggerReason: string | null = null;
                  let isPriorityTrigger = false;

                  const queuedRecheck =
                    pendingIdentityVerifyRef.current?.isConfirmationRecheck ===
                    true
                      ? pendingIdentityVerifyRef.current
                      : null;

                  if (queuedRecheck) {
                    activeTriggerReason = queuedRecheck.triggerReason;
                    isPriorityTrigger = true;
                  } else if (trigger1ExamStartReady) {
                    activeTriggerReason =
                      "Trigger 1: Exam-start verification against registered/Pre-Flight photo";
                    isPriorityTrigger = true;
                  } else if (pastGrace && pendingReEntryVerifyRef.current) {
                    activeTriggerReason =
                      "Trigger 2: Face re-entry after >=150ms absence";
                    isPriorityTrigger = true;
                  } else if (
                    pastGrace &&
                    pendingPostMultiPersonVerifyRef.current
                  ) {
                    activeTriggerReason =
                      "Trigger 3: Post-multi-person return to single face";
                    isPriorityTrigger = true;
                  } else if (pastGrace && pendingFaceJumpVerifyRef.current) {
                    activeTriggerReason =
                      "Trigger 4: Sudden face position/scale swap jump";
                    isPriorityTrigger = true;
                  } else if (pastGrace && pendingBorderlineVerifyRef.current) {
                    activeTriggerReason =
                      "Trigger 4b: Borderline local multi-angle descriptor match";
                    isPriorityTrigger = true;
                  } else if (localAnomalyReady) {
                    activeTriggerReason =
                      "Trigger 5a: Sustained local 3D landmark anomaly";
                    isPriorityTrigger = false;
                  } else if (trigger5SafetySweepReady) {
                    activeTriggerReason =
                      "Trigger 5b: Continuous 1.8-second frontal safety sweep";
                    isPriorityTrigger = false;
                  }

                  if (activeTriggerReason) {
                    if (isIdentityVerifyInFlightRef.current) {
                      if (isPriorityTrigger || queuedRecheck) {
                        pendingIdentityVerifyRef.current = {
                          triggerReason: activeTriggerReason,
                          isPriority: true,
                          isConfirmationRecheck: Boolean(queuedRecheck),
                        };
                        if (trigger1ExamStartReady) {
                          examStartIdentityCheckDoneRef.current = true;
                        }
                        pendingReEntryVerifyRef.current = false;
                        pendingPostMultiPersonVerifyRef.current = false;
                        pendingFaceJumpVerifyRef.current = false;
                        pendingBorderlineVerifyRef.current = false;
                      }
                    } else {
                      const cooldownReady =
                        Boolean(queuedRecheck) ||
                        (isPriorityTrigger
                          ? nowMs - lastIdentityPriorityVerifyAtRef.current >=
                            IDENTITY_PRIORITY_VERIFY_COOLDOWN_MS
                          : nowMs - lastIdentityVerifyAtRef.current >=
                            IDENTITY_VERIFY_COOLDOWN_MS);

                      if (cooldownReady && telemetry.poseGate) {
                        const liveLuma = computeAverageFaceLuma(
                          video,
                          telemetry.primaryLandmarks,
                          identityLumaCanvasRef.current
                        );
                        const liveGate = evaluateIdentityQualityGate(
                          {
                            faceCount: telemetry.faceCount,
                            isClipped: telemetry.poseGate.isClipped,
                            yawDeg: telemetry.poseGate.smoothedYaw,
                            pitchDeg: telemetry.poseGate.smoothedPitch,
                            rollDeg: telemetry.poseGate.rollDeg,
                            faceBoxWidth: telemetry.poseGate.faceBoxWidth ?? 0.2,
                            centerMotionDelta:
                              telemetry.poseGate.centerMotionDelta,
                            averageLuma: liveLuma,
                          },
                          "live"
                        );

                        if (liveGate.passed) {
                          if (
                            !identityCompositeCanvasRef.current &&
                            typeof document !== "undefined"
                          ) {
                            identityCompositeCanvasRef.current =
                              document.createElement("canvas");
                          }
                          if (queuedRecheck) {
                            pendingIdentityVerifyRef.current = null;
                          }
                          if (trigger1ExamStartReady) {
                            examStartIdentityCheckDoneRef.current = true;
                          }
                          pendingReEntryVerifyRef.current = false;
                          pendingPostMultiPersonVerifyRef.current = false;
                          pendingFaceJumpVerifyRef.current = false;
                          pendingBorderlineVerifyRef.current = false;
                          localIdentityAnomalyStartPerfRef.current = null;
                          lastIdentitySafetySweepAtRef.current = nowMs;
                          const capturedTriggerReason = activeTriggerReason;
                          const capturedIsPriority = isPriorityTrigger;
                          const capturedIsRecheck = Boolean(queuedRecheck);
                          const refImg = referenceFaceImgRef.current;
                          const liveLandmarks = telemetry.primaryLandmarks;

                          void buildSideBySideIdentityCompositeAsync(
                            refImg,
                            video,
                            liveLandmarks,
                            identityCompositeCanvasRef.current,
                            0.74
                          ).then((compositeDataUrl) => {
                            if (
                              compositeDataUrl &&
                              !cancelled &&
                              !maxStrikeTriggeredRef.current &&
                              !hasAnyOverlayOpen()
                            ) {
                              void verifyIdentityWithAi(
                                compositeDataUrl,
                                capturedTriggerReason,
                                liveGeom,
                                capturedIsPriority,
                                capturedIsRecheck,
                                capturedIsRecheck
                              );
                            }
                          });
                        }
                      }
                    }
                  }
                }
              } else {
                // Non-frontal face: pause local anomaly timer so turning head never accumulates local anomaly
                localIdentityAnomalyStartPerfRef.current = null;
              }

              // ----------------------------------------------------------------------
              // CHECK 3: Super-Strict < 500ms Extreme Head Turn Hard-Lock (Left & Right)
              //          - Opposite cheek occluded (farCheekRatio <= 0.14): 3 rapid live frames
              //            AND >= 260ms (~360-450ms total) -> instant frozen snapshot + strike
              //          - Moderate turns (0.14 < farCheekRatio <= 0.28): 0 strikes -> 3-stage Reminder
              //          + Untouched Relaxed Up/Down Pitch Guard (30° up / 33° down, 3 ticks + >=320ms)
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
                    const extremeTurnEval = evaluateExtremeHeadTurnTick(
                      extremeHeadTurnTrackerRef.current,
                      {
                        occlusionState:
                          telemetry.headTurnOcclusionState ??
                          "EXTREME_TURN_VIOLATION",
                        direction:
                          telemetry.headPoseDirection === "left"
                            ? "left"
                            : "right",
                        frameReady:
                          videoReady && !telemetry.isUnstableMotionJump,
                        nowPerfMs: nowPerf,
                      }
                    );
                    yawViolationStreakRef.current =
                      extremeTurnEval.consecutiveTicks;
                    yawViolationStartRef.current =
                      extremeHeadTurnTrackerRef.current.extremeStartPerfMs;
                    yawDirectionRef.current = extremeTurnEval.direction;

                    if (extremeTurnEval.shouldTriggerViolation) {
                      const frozenYawSnapshot = captureSnapshotRef.current();
                      yawViolationStartRef.current = null;
                      yawViolationStreakRef.current = 0;
                      yawDirectionRef.current = null;
                      headPoseHoldStartPerfRef.current = null;
                      headPoseConsecutiveTicksRef.current = 0;
                      setPreWarningCategory("gaze_away", null);
                      void recordFaceViolationStrikeRef.current(
                        telemetry,
                        frozenYawSnapshot
                      );
                    }
                  } else {
                    // Up/Down Pitch Guard (30° up / 33° down, 3 ticks + >=320ms — UNTOUCHED)
                    extremeHeadTurnTrackerRef.current =
                      createExtremeHeadTurnTracker();
                    yawViolationStreakRef.current = 0;
                    yawViolationStartRef.current = null;
                    yawDirectionRef.current = null;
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
                      const frozenPitchSnapshot = captureSnapshotRef.current();
                      headPoseHoldStartPerfRef.current = null;
                      headPoseConsecutiveTicksRef.current = 0;
                      setPreWarningCategory("gaze_away", null);
                      void recordFaceViolationStrikeRef.current(
                        telemetry,
                        frozenPitchSnapshot
                      );
                    }
                  }
                } else if (telemetry.status === "no_face") {
                  // Handled exclusively by Check 0 (isolated face_out_of_frame 3/3 guard)
                  extremeHeadTurnTrackerRef.current =
                    createExtremeHeadTurnTracker();
                  yawViolationStreakRef.current = 0;
                  yawViolationStartRef.current = null;
                  yawDirectionRef.current = null;
                  headPoseHoldStartPerfRef.current = null;
                  headPoseConsecutiveTicksRef.current = 0;
                  consecutiveOkFramesRef.current = 0;
                  violationStartTimeRef.current = null;
                  activeFaceViolationModeRef.current = null;
                  setPreWarningCategory("gaze_away", null);
                } else {
                  // Straight or Moderate Turn: immediately reset extreme head-turn tracker (anti-flicker)
                  extremeHeadTurnTrackerRef.current =
                    createExtremeHeadTurnTracker();
                  yawViolationStreakRef.current = 0;
                  yawViolationStartRef.current = null;
                  yawDirectionRef.current = null;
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
                extremeHeadTurnTrackerRef.current =
                  createExtremeHeadTurnTracker();
                yawViolationStreakRef.current = 0;
                yawViolationStartRef.current = null;
                yawDirectionRef.current = null;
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

            // Always-on throttled [YawSymmetry] diagnostic log while turning (|yawDelta| >= 7°)
            const diagYawDelta = telemetry.smoothedYaw ?? telemetry.yawDeg ?? 0;
            if (Math.abs(diagYawDelta) >= 7) {
              const diagLiveYaw =
                telemetry.liveYawDeg ?? telemetry.poseGate?.rawYawDeg ?? 0;
              const diagBaseYaw =
                telemetry.baseYawDeg ??
                headPoseBaselineRef.current.cameraYawOffsetDeg;
              const diagTurnDir =
                telemetry.headPoseDirection === "left" ||
                telemetry.headPoseDirection === "right"
                  ? telemetry.headPoseDirection
                  : diagYawDelta < 0
                    ? "left"
                    : "right";
              logThrottledDebug("[YawSymmetry]", 250, {
                liveYaw: +diagLiveYaw.toFixed(1),
                baseYaw: +diagBaseYaw.toFixed(1),
                yawDelta: +diagYawDelta.toFixed(1),
                absYaw: +Math.abs(diagYawDelta).toFixed(1),
                dir: diagTurnDir,
                streak: yawViolationStreakRef.current,
                holdMs: currentYawHoldMs,
              });
            }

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
        } else if (
          (!activeLandmarker || visionStatusRef.current === "error") &&
          pastGrace &&
          !inContinueCooldown &&
          securitySettingsRef.current.enableMultiplePeople &&
          !faceApiFallbackMultiBusyRef.current &&
          nowMs - lastFaceApiFallbackMultiAtRef.current >= 150
        ) {
          faceApiFallbackMultiBusyRef.current = true;
          lastFaceApiFallbackMultiAtRef.current = nowMs;
          const fallbackStartPerf =
            typeof performance !== "undefined" ? performance.now() : nowMs;
          const frozenFallbackMultiSnapshot = captureSnapshotRef.current();
          void detectFastFaceBoxesFallback(video)
            .then((rawBoxes) => {
              if (cancelled || maxStrikeTriggeredRef.current || hasAnyOverlayOpen()) {
                return;
              }
              const distinct = filterDistinctValidFaces(
                rawBoxes.map((box) => ({ box, score: box.score ?? null })),
                {
                  frameWidth: video.videoWidth || 640,
                  frameHeight: video.videoHeight || 480,
                  requireSecondaryConfidence: true,
                }
              );
              const evalPerf =
                typeof performance !== "undefined" ? performance.now() : Date.now();
              const multiStep = stepMultiFaceConfirmation(
                multiFaceConfirmRef.current,
                {
                  distinctFaceCount: distinct.length,
                  nowMs: evalPerf || fallbackStartPerf,
                  blockedByModal: isReminderOverlayActiveRef.current,
                  requiredFrames: MULTI_FACE_CONFIRMATION_FRAMES,
                }
              );
              multiFaceConfirmRef.current = multiStep.state;
              if (distinct.length >= 2) {
                console.debug("[MultiFaceGuard]", {
                  source: "face_api_fallback",
                  faceCount: rawBoxes.length,
                  validCount: distinct.length,
                  streak: multiStep.state.streak,
                  elapsedMs: Math.round(multiStep.elapsedMs),
                });
                if (multiStep.triggered) {
                  multiFaceConfirmRef.current = createMultiFaceConfirmationState();
                  setPreWarningCategory("multiple_faces", null);
                  setIdentityGuardStatus("multiple_people");
                  void recordIdentityViolationStrikeRef.current(
                    "multiple_people",
                    "Multiple People Detected — Only the registered candidate may be in view",
                    false,
                    frozenFallbackMultiSnapshot
                  );
                }
              } else {
                setPreWarningCategory("multiple_faces", null);
              }
            })
            .finally(() => {
              faceApiFallbackMultiBusyRef.current = false;
            });
        }

        const isRapidBurstPending =
          faceAbsenceTrackerRef.current.absentTicks > 0 ||
          extremeHeadTurnTrackerRef.current.consecutiveExtremeTicks > 0 ||
          multiFaceConfirmRef.current.streak > 0;
        nextTickDelayMs = isRapidBurstPending
          ? Math.min(
              Math.min(
                FACE_OUT_OF_FRAME_RAPID_BURST_MS,
                HEAD_TURN_EXTREME_RAPID_BURST_MS,
                MULTI_FACE_BURST_RECHECK_MS
              ),
              Math.max(90, Math.round(stepCostMs * 1.25))
            )
          : Math.max(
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
      if (motionGrayCanvasRef.current) {
        motionGrayCanvasRef.current.width = 0;
        motionGrayCanvasRef.current.height = 0;
        motionGrayCanvasRef.current = null;
      }
      latestMotionGray64x48Ref.current = null;
    };
    stopUnifiedWatchersRef.current = stopWatchers;

    scheduleNextTick(adaptiveFaceIntervalMs);

    return () => {
      cancelled = true;
      if (typeof window !== "undefined" && typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", resumeVideoIfPaused);
        window.removeEventListener("orientationchange", resumeVideoIfPaused);
        window.removeEventListener("resize", resumeVideoIfPaused);
      }
      stopWatchers();
      stopUnifiedWatchersRef.current = null;
      isTickRunningRef.current = false;
      isPhoneCheckBusyRef.current = false;
      faceAnalysisInFlightRef.current = false;
      disposePhoneGuardTracker(phoneTrackerRef.current);
      phoneTrackerRef.current = null;
    };
  }, [
    attemptId,
    enabled,
    examId,
    hasAnyOverlayOpen,
    publishGazeTelemetry,
    publishIdentityMatchPercent,
    setPreWarningCategory,
    studentId,
    syncReminderUiState,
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
            "Screenshots are strictly prohibited during Online Examination System."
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
        resetMetaShiftTracking(false);
        if (isWithinStartupGrace()) return;
        // Immediately activate < 1ms DOM-ref Blackout Curtain while hidden (0 screenshot strikes)
        blackoutHoldWhileBlurredRef.current = true;
        triggerBlackout(2000, "document_hidden");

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

      if (isWithinStartupGrace() && !confirmedWinShiftSBlur) return;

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
    extremeHeadTurnTrackerRef.current = createExtremeHeadTurnTracker();
    yawViolationStreakRef.current = 0;
    yawViolationStartRef.current = null;
    yawDirectionRef.current = null;
    headPoseConsecutiveTicksRef.current = 0;
    headPoseHoldStartPerfRef.current = null;
    localIdentityAnomalyStartPerfRef.current = null;
    faceAbsenceTrackerRef.current = createFaceAbsenceTracker();
    faceAbsenceResumeGraceUntilRef.current = now + FACE_ABSENCE_RESUME_GRACE_MS;
    deviceTrackerRef.current = createDeviceConsecutiveTracker();
    multiFaceConfirmRef.current = createMultiFaceConfirmationState();
    if (localMultiAngleRecheckTimerRef.current !== null) {
      window.clearTimeout(localMultiAngleRecheckTimerRef.current);
      localMultiAngleRecheckTimerRef.current = null;
    }
    identityConfirmRef.current = createIdentityConfirmationState();
    pendingBorderlineVerifyRef.current = false;
    identityMismatchConsecutiveTicksRef.current = 0;
    identityMismatchCountRef.current = 0;
    identityVerifiedStreakRef.current = 0;
    identityRollingWindowRef.current = [];
    activePreWarningsRef.current = {};
    setYellowPreWarning(null);
    reminderMachineRef.current = createReminderStateMachine(
      reminderMachineRef.current.blurCooldownUntilPerfMs
    );
    darkIdentityReminderUntilRef.current = 0;
    syncReminderUiState(null);
    forceImmediateIdentityCheckRef.current = true;
    postContinueFastVerifyUntilRef.current = now + 8000;
    lastIdentityCheckAtRef.current = 0;
    continueCooldownUntilRef.current = now + CONTINUE_COOLDOWN_MS;
    speechControllerRef.current?.clearDeduplication();
    speechControllerRef.current?.resume();
  }, [syncReminderUiState]);

  const acknowledgeReminder = React.useCallback(() => {
    const nowPerf =
      typeof performance !== "undefined" ? performance.now() : Date.now();
    const nextEval = acknowledgeReminderOkay(
      reminderMachineRef.current,
      nowPerf
    );
    reminderMachineRef.current = nextEval.nextState;
    // Reset stale strike streaks so clicking Okay immediately unblurs with zero phantom strikes
    faceAbsenceTrackerRef.current = createFaceAbsenceTracker();
    extremeHeadTurnTrackerRef.current = createExtremeHeadTurnTracker();
    yawViolationStreakRef.current = 0;
    yawViolationStartRef.current = null;
    yawDirectionRef.current = null;
    headPoseConsecutiveTicksRef.current = 0;
    headPoseHoldStartPerfRef.current = null;
    multiFaceConfirmRef.current = createMultiFaceConfirmationState();
    identityConfirmRef.current = createIdentityConfirmationState();
    syncReminderUiState(nextEval);
  }, [syncReminderUiState]);

  const acknowledgeViolationCard = React.useCallback(async () => {
    const currentCard = activeViolationCardRef.current;
    if (
      currentCard?.requiresFullscreenRestore &&
      fullscreenSupported &&
      typeof document !== "undefined" &&
      !isDocumentInFullscreen()
    ) {
      await requestBrowserFullscreen();
    }
    markInternalOverlayMutation();
    activeViolationCardRef.current = null;
    setActiveViolationCard(null);
    if (!currentCard?.isTerminated) {
      if (currentCard?.category === "face_out_of_frame") {
        // Independent 4.0-second cooldown starting AFTER dismissing the Face Out of Frame card
        faceAbsenceCooldownUntilRef.current =
          Date.now() + FACE_OUT_OF_FRAME_COOLDOWN_MS;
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
    if (fullscreenSupported && !isDocumentInFullscreen()) {
      const entered = await requestBrowserFullscreen();
      if (!entered) return;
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
    if (fullscreenSupported && !isDocumentInFullscreen()) {
      const entered = await requestBrowserFullscreen();
      if (entered) {
        setIsFullscreenExited(false);
      }
      return;
    }
    setIsFullscreenExited(false);
  }, [fullscreenSupported]);

  const reArmAudioGuardFromGesture = React.useCallback(() => {
    try {
      if (isQuestionSpeechRecognitionSupported()) {
        setMicStatus("active");
        setMicWarning(null);
        speechControllerRef.current?.reArmFromUserGesture();
      } else {
        setSpeechGuardStatus("unsupported");
      }
    } catch {
      // Ignore gesture re-arm errors
    }
  }, []);

  return {
    visionStatus,
    visionError,
    deviceDetectorStatus,
    deviceDetectorError,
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
    proctoringReminder,
    reminderState,
    acknowledgeReminder,
    continueFromFaceViolation,
    continueFromAudioViolation,
    continueFromDeviceViolation,
    continueFromIdentityViolation,
    dismissBrowserOverlay,
    reEnableMicrophone,
    shutdownAllResources,
  };
}
