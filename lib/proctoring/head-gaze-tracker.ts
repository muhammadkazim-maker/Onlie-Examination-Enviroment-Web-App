import type {
  FaceLandmarker,
  NormalizedLandmark,
} from "@mediapipe/tasks-vision";
import {
  evaluateFaceFraming,
  type FaceFrameBounds,
  type FaceFramingResult,
} from "@/lib/proctoring/face-absence-guard";

let landmarkerInstance: FaceLandmarker | null = null;
let landmarkerPromise: Promise<FaceLandmarker> | null = null;

const PRIMARY_CDN_WASM_DIR =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/wasm";
const FALLBACK_CDN_WASM_DIR =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm";
const CDN_MODEL_ASSET =
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";

export type GazeStatus = "ok" | "no_face" | "head_turn";

export type Step1ViolationCode = "FACE_MISSING" | "HEAD_TURNED";

export type HeadPoseDirection = "left" | "right" | "up" | "down" | null;

// Fast Adaptive Cadence & Ultra-Fast Confirmation Constants
export const FACE_DESKTOP_INTERVAL_MS = 90; // ~11 FPS desktop cadence (0.26s detection)
export const FACE_MOBILE_INTERVAL_MS = 110; // ~9 FPS mobile cadence (0.26s-0.30s detection)
export const FACE_MOBILE_SLOW_INTERVAL_MS = 160; // Step up only if inference > 35ms on slow CPU device
export const FACE_INFERENCE_SLOW_THRESHOLD_MS = 35;
export const FACE_VIOLATION_CONSECUTIVE_TICKS = 3; // 3 consecutive ticks for Up/Down Pitch
export const HEAD_POSE_YAW_CLEAR_TICKS = 2; // Direct 3D Yaw (|yawDelta| >= 16.5°): 2 consecutive ticks AND >= 260ms
export const HEAD_POSE_YAW_CLEAR_HOLD_MS = 260;
export const HEAD_POSE_YAW_SLIGHT_TICKS = 2; // Fallback landmark ratio (|turnRatioDelta| >= 0.14): 2 ticks AND >= 260ms
export const HEAD_POSE_YAW_SLIGHT_HOLD_MS = 260;
export const HEAD_POSE_YAW_HOLD_MS = HEAD_POSE_YAW_CLEAR_HOLD_MS;
export const HEAD_POSE_PITCH_HOLD_MS = 320; // Up/Down violation: 3 consecutive ticks AND >= 320ms elapsed (UNTOUCHED)
export const HEAD_POSE_HOLD_MS = HEAD_POSE_YAW_HOLD_MS;

// Neutral Straight-Ahead Median Calibration (First 10 Clean Frontal Frames) & Smoothed EMA
export const HEAD_POSE_CALIBRATION_FRAMES = 10;
export const MAX_CAMERA_PITCH_OFFSET_DEG = 12; // baselinePitch clamped to ±12° (UNTOUCHED)
export const MAX_CAMERA_YAW_OFFSET_DEG = 12; // baselineCameraYaw clamped cleanly to ±12° for true zero-bias calibration
export const MAX_CHEEK_BALANCE_OFFSET = 0.12; // baselineTurnRatio clamped cleanly to ±0.12 max
export const MAX_TURN_RATIO_OFFSET = MAX_CHEEK_BALANCE_OFFSET;
export const HEAD_POSE_YAW_EMA_ALPHA = 0.65; // Smooth jitter-free filter (0.65 * current + 0.35 * prev)
export const HEAD_POSE_PITCH_EMA_ALPHA = 0.68; // Pitch EMA smoothing (alpha = 0.68 — UNTOUCHED)
export const HEAD_POSE_EMA_ALPHA = HEAD_POSE_YAW_EMA_ALPHA;

// Fixed Lighting-Resistant Horizontal Symmetry Blend (0.55 cheek + 0.45 outer eye corners)
export const FACE_TURN_CHEEK_WEIGHT = 0.55;
export const FACE_TURN_EYE_WEIGHT = 0.45;

// Strictly Mirror-Symmetric Left/Right Thresholds (Shadow-Immune Direct 3D Yaw) + Untouched Up/Down Pitch
export const HEAD_YAW_SAFE_ZONE_DEG = 12.0; // Safe straight zone: |yawDelta| < 12.0° -> resets streak to 0
export const HEAD_RATIO_SAFE_ZONE = 0.1; // Fallback safe straight zone when 3D matrix missing
export const HEAD_YAW_HYSTERESIS_EXIT_DEG = 12.0; // Hold streak on 12.0° <= |yawDelta| < 16.5°; reset below 12.0°
export const HEAD_YAW_CLEAR_FAST_DEG = 16.5; // Direct symmetric 3D yaw trigger (|yawDelta| >= 16.5°, 2 ticks + >= 260ms)
export const HEAD_YAW_DIRECT_TURN_DEG = 16.5; // Primary symmetric 3D yaw trigger (shadow-immune, reading-safe)
export const HEAD_YAW_CHEEK_COMBO_DEG = 16.5; // Alias kept equal for diagnostics/backward compatibility
export const HEAD_CHEEK_DELTA_THRESHOLD = 0.14; // Fallback landmark trigger ONLY when 3D matrix is unavailable
export const HEAD_CHEEK_ASYMMETRY_THRESHOLD = HEAD_CHEEK_DELTA_THRESHOLD;
export const HEAD_YAW_MAX_MOTION_JUMP = 0.16; // Ignore corrupted/unstable frames (single-frame face-center teleport > 16%)
export const HEAD_PITCH_UP_THRESHOLD_DEG = 30.0; // Relaxed UPWARD relief: smoothedPitchUp >= 30° (UNTOUCHED)
export const HEAD_PITCH_DOWN_THRESHOLD_DEG = 33.0; // Relaxed DOWNWARD relief: smoothedPitchDown >= 33° (UNTOUCHED)

// Super-Strict Symmetrical Nose-to-Opposite-Cheek Occlusion Thresholds (Left & Right)
export const HEAD_TURN_FAR_CHEEK_STRAIGHT_MIN = 0.23; // farCheekRatio > 0.23 -> STRAIGHT/NATURAL reading (0 reminder, 0 violation)
export const HEAD_TURN_FAR_CHEEK_EXTREME_MAX = 0.14; // farCheekRatio <= 0.14 -> EXTREME_TURN_VIOLATION (opposite cheek gone, <500ms)
export const HEAD_TURN_EXTREME_YAW_GUARD_DEG = 20.0; // 3D yaw corroboration prevents hoodie/shadow skew
export const HEAD_TURN_MODERATE_YAW_MIN_DEG = 22.0; // Natural 15-22° screen reading stays STRAIGHT; sustained >22° triggers reminder
export const HEAD_TURN_HOODIE_SAFE_YAW_DEG = 16.0; // Below 16° 3D yaw, hoodie/shadow cheek skew stays STRAIGHT
export const HEAD_TURN_EXTREME_MIN_TICKS = 3; // 3 rapid consecutive live frames
export const HEAD_TURN_EXTREME_MIN_MS = 260; // Confirmed in ~360-450ms (< 500ms hard-lock)
export const HEAD_TURN_EXTREME_RAPID_BURST_MS = 130; // Rapid burst cadence during active extreme head turn

export type HeadTurnOcclusionState =
  | "STRAIGHT"
  | "MODERATE_TURN_REMINDER"
  | "EXTREME_TURN_VIOLATION";

export interface HeadTurnOcclusionResult {
  state: HeadTurnOcclusionState;
  farCheekRatio: number;
  direction: "left" | "right" | null;
  dLeft: number;
  dRight: number;
}

export interface ExtremeHeadTurnTrackerState {
  consecutiveExtremeTicks: number;
  extremeStartPerfMs: number | null;
  direction: "left" | "right" | null;
}

// Clean Frontal Gate for AI Identity Verification ONLY (|yaw| <= 24°, |pitch| <= 22°, |roll| <= 18°, motion < 0.055)
export const IDENTITY_GATE_MAX_YAW_DEG = 24.0;
export const IDENTITY_GATE_MAX_PITCH_UP_DEG = 22.0;
export const IDENTITY_GATE_MAX_PITCH_DOWN_DEG = 22.0;
export const IDENTITY_GATE_MAX_ROLL_DEG = 18.0;
export const IDENTITY_GATE_MAX_CENTER_MOTION = 0.055;

// Multi-Person Real-Human Face Filter Constants
export const MULTI_FACE_DUPLICATE_IOU_THRESHOLD = 0.45; // Duplicate-box IoU > 0.45 rejection
export const MULTI_FACE_MIN_AREA_RATIO = 0.15; // Accept secondary faces >= 15% of primary face area (blocks posters/photos)
export const MULTI_FACE_MIN_WIDTH_RATIO = 0.04; // Legacy export kept for compatibility (bypass removed in filterDistinctValidFaces)

export interface HeadPoseBaseline {
  cameraYawOffsetDeg: number;
  cameraPitchOffsetDeg: number;
  baselineCheekBalance: number;
  baselineTurnRatio?: number;
  sampleCount: number;
  locked: boolean;
}

export interface HeadPoseEmaState {
  initialized: boolean;
  smoothedYaw: number;
  smoothedPitch: number;
  smoothedTurnRatio?: number;
}

export interface FacePoseQualityGate {
  isFrontalAndValid: boolean;
  isFrontalForIdentity: boolean;
  isStrictFrontalForIdentity: boolean;
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;
  yawDelta: number;
  pitchDelta: number;
  pitchUpDelta: number;
  pitchDownDelta: number;
  smoothedYaw: number;
  smoothedPitch: number;
  smoothedPitchUp: number;
  smoothedPitchDown: number;
  cheekAsymmetry: number;
  cheekBalance: number;
  cheekDelta: number;
  faceTurnRatio?: number;
  turnRatioDelta?: number;
  baseYawDeg?: number;
  signsMatch?: boolean;
  rawYawDeg: number;
  rawPitchDeg: number;
  used3DMatrix: boolean;
  faceBoxWidth: number;
  faceBoxHeight: number;
  faceCenterX: number;
  faceCenterY: number;
  centerMotionDelta: number;
  isUnstableMotionJump: boolean;
  isClipped: boolean;
  skipReason: string | null;
}

export interface GazeTelemetry {
  faceCount: number;
  rawFaceCount?: number;
  significantFaceCount?: number;
  status: GazeStatus;
  violationCode: Step1ViolationCode | null;
  reason: string;
  noseRatio: number;
  yawOffset: number;
  yawDeg?: number;
  pitchDeg?: number;
  rollDeg?: number;
  yawDelta?: number;
  pitchDelta?: number;
  smoothedYaw?: number;
  smoothedPitch?: number;
  smoothedPitchUp?: number;
  smoothedPitchDown?: number;
  cheekAsymmetry?: number;
  cheekBalance?: number;
  cheekDelta?: number;
  turnRatioDelta?: number;
  liveYawDeg?: number;
  baseYawDeg?: number;
  signsMatch?: boolean;
  isUnstableMotionJump?: boolean;
  used3DMatrix?: boolean;
  headPoseDirection?: HeadPoseDirection;
  poseGate?: FacePoseQualityGate;
  primaryLandmarks?: NormalizedLandmark[];
  primaryFaceBox?: FaceFrameBounds;
  framing?: FaceFramingResult;
  farCheekRatio?: number;
  headTurnOcclusionState?: HeadTurnOcclusionState;
  headTurnOcclusionDirection?: "left" | "right" | null;
  inferenceDurationMs?: number;
}

export function clampCameraYawOffset(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  return Number(
    Math.max(
      -MAX_CAMERA_YAW_OFFSET_DEG,
      Math.min(MAX_CAMERA_YAW_OFFSET_DEG, deg)
    ).toFixed(2)
  );
}

export function clampCheekBalanceOffset(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Number(
    Math.max(
      -MAX_CHEEK_BALANCE_OFFSET,
      Math.min(MAX_CHEEK_BALANCE_OFFSET, val)
    ).toFixed(4)
  );
}

export function clampCameraPitchOffset(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  return Number(
    Math.max(
      -MAX_CAMERA_PITCH_OFFSET_DEG,
      Math.min(MAX_CAMERA_PITCH_OFFSET_DEG, deg)
    ).toFixed(2)
  );
}

export function clampCameraMountOffset(deg: number): number {
  return clampCameraPitchOffset(deg);
}

export function computeMedian(values: readonly number[]): number {
  const finite = values.filter((v) => Number.isFinite(v));
  if (finite.length === 0) return 0;
  const sorted = [...finite].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) * 0.5;
}

export function createInitialHeadPoseBaseline(): HeadPoseBaseline {
  return {
    cameraYawOffsetDeg: 0,
    cameraPitchOffsetDeg: 0,
    baselineCheekBalance: 0,
    baselineTurnRatio: 0,
    sampleCount: 0,
    locked: false,
  };
}

export function createInitialHeadPoseEmaState(): HeadPoseEmaState {
  return {
    initialized: false,
    smoothedYaw: 0,
    smoothedPitch: 0,
    smoothedTurnRatio: 0,
  };
}

let landmarkerRunningMode: "VIDEO" | "IMAGE" = "VIDEO";

function isIosWebKitDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  if (/iPhone|iPad|iPod/i.test(navigator.userAgent)) return true;
  if (
    (navigator.platform === "MacIntel" || /Macintosh/i.test(navigator.userAgent)) &&
    typeof navigator.maxTouchPoints === "number" &&
    navigator.maxTouchPoints > 1
  ) {
    return true;
  }
  return false;
}

function isMobileMediaPipeDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  if (isIosWebKitDevice()) return true;
  return /Android|Mobile/i.test(navigator.userAgent);
}

function withInitTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error(message));
    }, ms);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function retryOnce<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch {
    return await fn();
  }
}

export interface LoadHeadGazeTrackerOptions {
  preferCpu?: boolean;
  timeoutMs?: number;
  runningMode?: "VIDEO" | "IMAGE";
}

export function getActiveHeadGazeTrackerRunningMode(): "VIDEO" | "IMAGE" {
  return landmarkerRunningMode;
}

export async function loadHeadGazeTracker(
  onProgress?: (msg: string) => void,
  options?: LoadHeadGazeTrackerOptions
): Promise<FaceLandmarker> {
  if (landmarkerInstance) return landmarkerInstance;
  if (landmarkerPromise) return landmarkerPromise;

  const isIos = isIosWebKitDevice();
  const preferCpu = options?.preferCpu ?? isMobileMediaPipeDevice();
  const targetMode: "VIDEO" | "IMAGE" = options?.runningMode ?? (isIos ? "IMAGE" : "VIDEO");
  const timeoutMs = options?.timeoutMs ?? 45_000;

  landmarkerPromise = (async () => {
    if (typeof window === "undefined") {
      throw new Error("FaceLandmarker runs only in a client browser.");
    }

    try {
      onProgress?.("Loading face detector...");
      const { FilesetResolver, FaceLandmarker } = await withInitTimeout(
        import("@mediapipe/tasks-vision"),
        timeoutMs,
        "Face scanner module load timed out."
      );

      let vision;
      try {
        vision = await withInitTimeout(
          retryOnce(() => FilesetResolver.forVisionTasks(PRIMARY_CDN_WASM_DIR)),
          timeoutMs,
          "MediaPipe WASM load timed out."
        );
      } catch {
        vision = await withInitTimeout(
          retryOnce(() => FilesetResolver.forVisionTasks(FALLBACK_CDN_WASM_DIR)),
          timeoutMs,
          "MediaPipe WASM fallback load timed out."
        );
      }

      const createWithModel = async (
        modelAssetPath: string,
        delegate: "GPU" | "CPU"
      ) =>
        withInitTimeout(
          retryOnce(() =>
            FaceLandmarker.createFromOptions(vision, {
              baseOptions: {
                modelAssetPath,
                delegate,
              },
              runningMode: targetMode,
              numFaces: 3,
              outputFaceBlendshapes: false,
              outputFacialTransformationMatrixes: true,
              minFaceDetectionConfidence: isIos ? 0.4 : 0.42,
              minFacePresenceConfidence: isIos ? 0.4 : 0.42,
              minTrackingConfidence: isIos ? 0.4 : 0.42,
            })
          ),
          timeoutMs,
          `FaceLandmarker (${delegate}) initialization timed out.`
        );

      onProgress?.("Initializing verification engine...");
      const errors: string[] = [];
      // iOS Safari, iPadOS & Android GPUs frequently freeze or drop WebGL contexts under MediaPipe GPU delegate.
      // ALWAYS use CPU (WASM) directly on mobile/iOS/iPadOS; keep GPU -> CPU fallback on desktop.
      const delegates: ReadonlyArray<"GPU" | "CPU"> = preferCpu
        ? ["CPU"]
        : ["GPU", "CPU"];
      for (const delegate of delegates) {
        try {
          landmarkerInstance = await createWithModel(CDN_MODEL_ASSET, delegate);
          landmarkerRunningMode = targetMode;
          return landmarkerInstance;
        } catch (err) {
          errors.push(
            `${CDN_MODEL_ASSET} (${delegate}): ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }

      throw new Error(
        `Failed to initialize FaceLandmarker: ${errors.join(" | ")}`
      );
    } catch (err) {
      landmarkerPromise = null;
      throw err;
    }
  })();

  return landmarkerPromise;
}

export function getActiveHeadGazeTracker(): FaceLandmarker | null {
  return landmarkerInstance;
}

export async function reloadHeadGazeTrackerCpuFallback(
  options?: { runningMode?: "VIDEO" | "IMAGE" }
): Promise<FaceLandmarker> {
  closeHeadGazeTracker();
  const isIos = isIosWebKitDevice();
  const targetMode: "VIDEO" | "IMAGE" = options?.runningMode ?? (isIos ? "IMAGE" : "VIDEO");

  landmarkerPromise = (async () => {
    if (typeof window === "undefined") {
      throw new Error("FaceLandmarker runs only in a client browser.");
    }
    try {
      const { FilesetResolver, FaceLandmarker } = await import(
        "@mediapipe/tasks-vision"
      );
      let vision;
      try {
        vision = await FilesetResolver.forVisionTasks(PRIMARY_CDN_WASM_DIR);
      } catch {
        vision = await FilesetResolver.forVisionTasks(FALLBACK_CDN_WASM_DIR);
      }
      landmarkerInstance = await FaceLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: CDN_MODEL_ASSET,
          delegate: "CPU",
        },
        runningMode: targetMode,
        numFaces: 3,
        outputFaceBlendshapes: false,
        outputFacialTransformationMatrixes: true,
        minFaceDetectionConfidence: isIos ? 0.5 : 0.6,
        minFacePresenceConfidence: isIos ? 0.5 : 0.6,
        minTrackingConfidence: isIos ? 0.5 : 0.6,
      });
      landmarkerRunningMode = targetMode;
      return landmarkerInstance;
    } catch (err) {
      landmarkerPromise = null;
      throw err;
    }
  })();
  return landmarkerPromise;
}

export function closeHeadGazeTracker(): void {
  if (landmarkerInstance) {
    try {
      landmarkerInstance.close();
    } catch {
      // Ignore WASM/GL disposal errors
    }
    landmarkerInstance = null;
  }
  landmarkerPromise = null;
  landmarkerRunningMode = "VIDEO";
}

interface AspectPoint3D {
  px: number;
  py: number;
  pz: number;
}

function toAspectPoint(
  lm: NormalizedLandmark | undefined,
  videoWidth: number,
  videoHeight: number
): AspectPoint3D | null {
  if (!lm || !Number.isFinite(lm.x) || !Number.isFinite(lm.y)) return null;
  return {
    px: lm.x * videoWidth,
    py: lm.y * videoHeight,
    pz: (lm.z ?? 0) * videoWidth,
  };
}

function dist2DAspect(a: AspectPoint3D, b: AspectPoint3D): number {
  return Math.hypot(a.px - b.px, a.py - b.py);
}

/**
 * Extracts pure 3D Euler Yaw, Pitch, and Roll in degrees directly from MediaPipe's
 * 4x4 facialTransformationMatrixes[0].data (completely person-independent & 100% blind to hair).
 * Cross-checked against aspect-corrected 3D nose-to-ear/eye landmarks so pitch sign is
 * guaranteed unambiguous on both mirrored and non-mirrored cameras:
 * - yawDeg: negative = turned left, positive = turned right
 * - pitchDeg: positive (+) = face tilted UP (chin raised / underside exposed),
 *             negative (-) = face tilted DOWN (looking down toward desk/lap)
 * - rollDeg: sideways head tilt
 */
export function extractEulerAnglesFromMatrix(
  matrixData?: number[] | Float32Array | null,
  landmarks?: NormalizedLandmark[] | null,
  videoWidth = 640,
  videoHeight = 480
): { yawDeg: number; pitchDeg: number; rollDeg: number } | null {
  if (!matrixData || matrixData.length < 16) return null;

  const rowMajorTransMag =
    Math.abs(matrixData[3] ?? 0) +
    Math.abs(matrixData[7] ?? 0) +
    Math.abs(matrixData[11] ?? 0);
  const colMajorTransMag =
    Math.abs(matrixData[12] ?? 0) +
    Math.abs(matrixData[13] ?? 0) +
    Math.abs(matrixData[14] ?? 0);

  const isRowMajor = rowMajorTransMag >= colMajorTransMag;

  const r00 = isRowMajor ? (matrixData[0] ?? 1) : (matrixData[0] ?? 1);
  const r10 = isRowMajor ? (matrixData[4] ?? 0) : (matrixData[1] ?? 0);
  const r02 = isRowMajor ? (matrixData[2] ?? 0) : (matrixData[8] ?? 0);
  const r12 = isRowMajor ? (matrixData[6] ?? 0) : (matrixData[9] ?? 0);
  const r22 = isRowMajor ? (matrixData[10] ?? 1) : (matrixData[10] ?? 1);
  const tz = isRowMajor ? (matrixData[11] ?? -40) : (matrixData[14] ?? -40);

  if (
    !Number.isFinite(r00) ||
    !Number.isFinite(r10) ||
    !Number.isFinite(r02) ||
    !Number.isFinite(r12) ||
    !Number.isFinite(r22)
  ) {
    return null;
  }

  const forwardNorm = Math.hypot(r02, r12, r22);
  if (!Number.isFinite(forwardNorm) || forwardNorm < 0.5 || forwardNorm > 1.8) {
    return null;
  }

  const fx = r02 / forwardNorm;
  const fy = r12 / forwardNorm;
  const fz = r22 / forwardNorm;

  const yUpSign = tz > 1.5 ? -1 : 1;

  let yawDeg =
    (Math.atan2(fx, Math.max(1e-4, Math.hypot(fy, fz))) * 180) / Math.PI;
  let pitchDeg =
    (Math.atan2(fy * yUpSign, Math.max(1e-4, Math.hypot(fx, fz))) * 180) /
    Math.PI;
  const rollDeg =
    (Math.atan2(r10, Math.max(1e-4, Math.abs(r00))) * 180) / Math.PI;

  // Cross-verify pitch sign against aspect-corrected 3D nose-vs-eye/ear geometry
  // so UP is guaranteed positive (+) and DOWN is guaranteed negative (-).
  if (landmarks && Math.abs(pitchDeg) >= 7) {
    const forehead = toAspectPoint(landmarks[10], videoWidth, videoHeight);
    const chin = toAspectPoint(landmarks[152], videoWidth, videoHeight);
    const noseTip = toAspectPoint(landmarks[1], videoWidth, videoHeight);
    const leftEye = toAspectPoint(landmarks[33], videoWidth, videoHeight);
    const rightEye = toAspectPoint(landmarks[263], videoWidth, videoHeight);
    const leftEar = toAspectPoint(landmarks[234], videoWidth, videoHeight);
    const rightEar = toAspectPoint(landmarks[454], videoWidth, videoHeight);

    if (forehead && chin) {
      const fhChinDy = Math.max(12, Math.abs(chin.py - forehead.py));
      const zTiltDeg =
        (Math.atan2(forehead.pz - chin.pz, fhChinDy) * 180) / Math.PI;
      let earNosePitchDeg = 0;
      if (noseTip && leftEar && rightEar) {
        const earMidY = (leftEar.py + rightEar.py) * 0.5;
        earNosePitchDeg =
          ((earMidY - noseTip.py) / fhChinDy + 0.065) * 95;
      } else if (noseTip && leftEye && rightEye) {
        const eyeMidY = (leftEye.py + rightEye.py) * 0.5;
        earNosePitchDeg = ((eyeMidY - noseTip.py) / fhChinDy + 0.24) * 95;
      }
      const refSignSignal = zTiltDeg * 0.65 + earNosePitchDeg * 0.35;
      if (
        Math.abs(refSignSignal) >= 6.5 &&
        Math.sign(refSignSignal) !== Math.sign(pitchDeg)
      ) {
        pitchDeg = -pitchDeg;
      }
    }
  }

  // Cross-verify yaw sign against lighting-resistant blended symmetry ratio
  // (0.55 cheekRatio + 0.45 outerEyeRatio) so yawDeg and turnRatioDelta ALWAYS share
  // the exact same sign for physical Left (< 0) vs physical Right (> 0).
  if (landmarks && Math.abs(yawDeg) >= 5.5) {
    const { faceTurnRatio } = computeBlendedFaceTurnRatio(
      landmarks,
      videoWidth,
      videoHeight
    );
    if (
      Math.abs(faceTurnRatio) >= 0.055 &&
      Math.sign(faceTurnRatio) !== Math.sign(yawDeg)
    ) {
      yawDeg = -yawDeg;
    }
  }

  yawDeg = Math.max(-85, Math.min(85, yawDeg));
  pitchDeg = Math.max(-85, Math.min(85, pitchDeg));

  return {
    yawDeg: Number(yawDeg.toFixed(2)),
    pitchDeg: Number(pitchDeg.toFixed(2)),
    rollDeg: Number(Math.max(-85, Math.min(85, rollDeg)).toFixed(2)),
  };
}

/**
 * Pure person-independent 3D/2D aspect-corrected landmark fallback used ONLY if
 * facialTransformationMatrixes is missing.
 */
function computeAspectCorrectedFallbackAngles(
  landmarks: NormalizedLandmark[],
  videoWidth: number,
  videoHeight: number
): { yawDeg: number; pitchDeg: number; rollDeg: number } {
  const noseTip = toAspectPoint(landmarks[1], videoWidth, videoHeight)!;
  const leftEye = toAspectPoint(landmarks[33], videoWidth, videoHeight)!;
  const rightEye = toAspectPoint(landmarks[263], videoWidth, videoHeight)!;
  const leftEar = toAspectPoint(landmarks[234], videoWidth, videoHeight)!;
  const rightEar = toAspectPoint(landmarks[454], videoWidth, videoHeight)!;
  const forehead = toAspectPoint(landmarks[10], videoWidth, videoHeight)!;
  const chin = toAspectPoint(landmarks[152], videoWidth, videoHeight)!;

  const eyeDx = rightEye.px - leftEye.px;
  const eyeDy = rightEye.py - leftEye.py;
  const rollDeg =
    (Math.atan2(eyeDy, Math.max(1e-3, Math.abs(eyeDx))) * 180) / Math.PI;

  const dLeft = dist2DAspect(noseTip, leftEar);
  const dRight = dist2DAspect(noseTip, rightEar);
  const signedCheekBalance = (dRight - dLeft) / Math.max(1, dLeft + dRight);
  const yawFromCheek = signedCheekBalance * 72;

  const earDx = Math.max(8, Math.abs(rightEar.px - leftEar.px));
  const earDz = rightEar.pz - leftEar.pz;
  let yawFromZ = (Math.atan2(earDz, earDx) * 180) / Math.PI;
  if (
    Math.abs(signedCheekBalance) >= 0.065 &&
    Math.sign(yawFromZ) !== Math.sign(signedCheekBalance)
  ) {
    yawFromZ = -yawFromZ;
  }
  const yawDeg = yawFromCheek * 0.6 + yawFromZ * 0.4;

  const earMidY = (leftEar.py + rightEar.py) * 0.5;
  const faceHeight = Math.max(16, Math.abs(chin.py - forehead.py));
  const earNoseRel = (earMidY - noseTip.py) / faceHeight + 0.068;
  const pitchFromEarNose = earNoseRel * 112;

  const fhChinDz = forehead.pz - chin.pz;
  const pitchFrom3D = (Math.atan2(fhChinDz, faceHeight) * 180) / Math.PI;
  const pitchDeg = pitchFromEarNose * 0.45 + pitchFrom3D * 0.55;

  return {
    yawDeg: Number(Math.max(-85, Math.min(85, yawDeg)).toFixed(2)),
    pitchDeg: Number(Math.max(-85, Math.min(85, pitchDeg)).toFixed(2)),
    rollDeg: Number(Math.max(-85, Math.min(85, rollDeg)).toFixed(2)),
  };
}

/**
 * Computes the aspect-corrected Signed Cheek Balance & Cheek-Exposure Asymmetry Ratio:
 *   px = lm.x * videoWidth, py = lm.y * videoHeight
 *   dLeft  = dist2D(noseTip[1], leftCheekEdge[234])
 *   dRight = dist2D(noseTip[1], rightCheekEdge[454])
 *   cheekBalance = (dRight - dLeft) / Math.max(1, dRight + dLeft)
 *   cheekAsymmetry = |cheekBalance|
 */
export function computeCheekExposureAsymmetry(
  landmarks: NormalizedLandmark[],
  videoWidth = 640,
  videoHeight = 480
): {
  cheekBalance: number;
  cheekAsymmetry: number;
  dominantSide: "left" | "right";
} {
  const noseTip = toAspectPoint(landmarks[1], videoWidth, videoHeight);
  const leftCheek = toAspectPoint(landmarks[234], videoWidth, videoHeight);
  const rightCheek = toAspectPoint(landmarks[454], videoWidth, videoHeight);

  if (!noseTip || !leftCheek || !rightCheek) {
    return { cheekBalance: 0, cheekAsymmetry: 0, dominantSide: "left" };
  }

  const dLeft = dist2DAspect(noseTip, leftCheek);
  const dRight = dist2DAspect(noseTip, rightCheek);
  const rawBalance = (dRight - dLeft) / Math.max(1, dLeft + dRight);
  const cheekBalance = Number(rawBalance.toFixed(4));
  const cheekAsymmetry = Number(Math.abs(rawBalance).toFixed(4));
  const dominantSide: "left" | "right" = cheekBalance < 0 ? "left" : "right";
  return { cheekBalance, cheekAsymmetry, dominantSide };
}

/**
 * Lighting-resistant blended horizontal symmetry ratio:
 *  1) cheekRatio = (dist(noseTip[1], rightCheek[454]) - dist(noseTip[1], leftCheek[234])) / max(1, dRight + dLeft)
 *  2) eyeRatio   = (dist(noseTip[1], rightOuterEye[263]) - dist(noseTip[1], leftOuterEye[33])) / max(1, dRightEye + dLeftEye)
 *  faceTurnRatio = 0.55 * cheekRatio + 0.45 * eyeRatio
 * Sign convention in MediaPipe raw image coordinates (matching extractEulerAnglesFromMatrix):
 *  - physical LEFT turn  -> negative (< 0)
 *  - physical RIGHT turn -> positive (> 0)
 */
export function computeBlendedFaceTurnRatio(
  landmarks: NormalizedLandmark[],
  videoWidth = 640,
  videoHeight = 480
): {
  cheekRatio: number;
  eyeRatio: number;
  faceTurnRatio: number;
} {
  const noseTip = toAspectPoint(landmarks[1], videoWidth, videoHeight);
  const leftCheek = toAspectPoint(landmarks[234], videoWidth, videoHeight);
  const rightCheek = toAspectPoint(landmarks[454], videoWidth, videoHeight);
  const leftOuterEye = toAspectPoint(landmarks[33], videoWidth, videoHeight);
  const rightOuterEye = toAspectPoint(landmarks[263], videoWidth, videoHeight);

  let cheekRatio = 0;
  let eyeRatio = 0;

  if (noseTip && leftCheek && rightCheek) {
    const dLeftCheek = dist2DAspect(noseTip, leftCheek);
    const dRightCheek = dist2DAspect(noseTip, rightCheek);
    cheekRatio = (dRightCheek - dLeftCheek) / Math.max(1, dRightCheek + dLeftCheek);
  }
  if (noseTip && leftOuterEye && rightOuterEye) {
    const dLeftEye = dist2DAspect(noseTip, leftOuterEye);
    const dRightEye = dist2DAspect(noseTip, rightOuterEye);
    eyeRatio = (dRightEye - dLeftEye) / Math.max(1, dRightEye + dLeftEye);
  }

  const faceTurnRatio =
    FACE_TURN_CHEEK_WEIGHT * cheekRatio + FACE_TURN_EYE_WEIGHT * eyeRatio;

  return {
    cheekRatio: Number(cheekRatio.toFixed(4)),
    eyeRatio: Number(eyeRatio.toFixed(4)),
    faceTurnRatio: Number(faceTurnRatio.toFixed(4)),
  };
}

/**
 * Computes the symmetrical nose-to-opposite-cheek visibility ratio in aspect-corrected
 * pixel space:
 *   farCheekRatio = Math.min(dLeft, dRight) / Math.max(dLeft + dRight, 1)
 * - Straight face: dLeft ≈ dRight => farCheekRatio ≈ 0.50
 * - Extreme Left OR Right profile (opposite cheek disappears): farCheekRatio <= 0.14
 */
export function computeFarCheekOcclusionRatio(
  landmarks: NormalizedLandmark[],
  videoWidth = 640,
  videoHeight = 480
): {
  dLeft: number;
  dRight: number;
  farCheekRatio: number;
  direction: "left" | "right" | null;
} {
  const noseTip = toAspectPoint(landmarks[1], videoWidth, videoHeight);
  const leftCheek = toAspectPoint(landmarks[234], videoWidth, videoHeight);
  const rightCheek = toAspectPoint(landmarks[454], videoWidth, videoHeight);

  if (!noseTip || !leftCheek || !rightCheek) {
    return { dLeft: 1, dRight: 1, farCheekRatio: 0.5, direction: null };
  }

  const dLeft = dist2DAspect(noseTip, leftCheek);
  const dRight = dist2DAspect(noseTip, rightCheek);
  const total = Math.max(dLeft + dRight, 1);
  const farCheekRatio = Number((Math.min(dLeft, dRight) / total).toFixed(4));
  const direction: "left" | "right" | null =
    Math.abs(dLeft - dRight) < 0.5 ? null : dLeft < dRight ? "left" : "right";

  return {
    dLeft: Number(dLeft.toFixed(2)),
    dRight: Number(dRight.toFixed(2)),
    farCheekRatio,
    direction,
  };
}

/**
 * Pure symmetrical Head-Turn Occlusion classifier:
 * - STRAIGHT: farCheekRatio > 0.28 (or 3D yaw < 12° hoodie/shadow guard) -> 0 reminder, 0 strike
 * - MODERATE_TURN_REMINDER: 0.14 < farCheekRatio <= 0.28 -> 0 strike, enters 3-stage Reminder Engine
 * - EXTREME_TURN_VIOLATION: farCheekRatio <= 0.14 (opposite cheek disappeared Left OR Right) -> <500ms strict strike
 */
export function evaluateHeadTurnOcclusion(input: {
  dLeft: number;
  dRight: number;
  smoothedYawDeg?: number;
  used3DMatrix?: boolean;
}): HeadTurnOcclusionResult {
  const safeLeft = Number.isFinite(input.dLeft) && input.dLeft >= 0 ? input.dLeft : 0;
  const safeRight = Number.isFinite(input.dRight) && input.dRight >= 0 ? input.dRight : 0;
  const total = Math.max(safeLeft + safeRight, 1);
  const farCheekRatio = Number((Math.min(safeLeft, safeRight) / total).toFixed(4));
  const has3D = Boolean(input.used3DMatrix) && typeof input.smoothedYawDeg === "number" && Number.isFinite(input.smoothedYawDeg);
  const absYaw = has3D ? Math.abs(input.smoothedYawDeg!) : 0;

  let direction: "left" | "right" | null =
    Math.abs(safeLeft - safeRight) < 0.5
      ? null
      : safeLeft < safeRight
        ? "left"
        : "right";
  if (has3D && absYaw >= HEAD_TURN_HOODIE_SAFE_YAW_DEG) {
    direction = input.smoothedYawDeg! < 0 ? "left" : "right";
  }

  // Hoodie / side-shadow & natural reading guard: if 3D matrix clearly reports a straight/reading head (< 16°),
  // ignore minor cheek-edge pull unless the opposite cheek is completely occluded (<= 0.11).
  if (has3D && absYaw < HEAD_TURN_HOODIE_SAFE_YAW_DEG && farCheekRatio > 0.11) {
    return {
      state: "STRAIGHT",
      farCheekRatio,
      direction: null,
      dLeft: safeLeft,
      dRight: safeRight,
    };
  }

  if (
    farCheekRatio <= HEAD_TURN_FAR_CHEEK_EXTREME_MAX &&
    (!has3D || absYaw >= HEAD_TURN_EXTREME_YAW_GUARD_DEG || farCheekRatio <= 0.11)
  ) {
    return {
      state: "EXTREME_TURN_VIOLATION",
      farCheekRatio,
      direction: direction ?? "left",
      dLeft: safeLeft,
      dRight: safeRight,
    };
  }

  if (
    farCheekRatio <= HEAD_TURN_FAR_CHEEK_STRAIGHT_MIN &&
    (!has3D || absYaw >= HEAD_TURN_MODERATE_YAW_MIN_DEG || farCheekRatio <= 0.19)
  ) {
    return {
      state: "MODERATE_TURN_REMINDER",
      farCheekRatio,
      direction: direction ?? "left",
      dLeft: safeLeft,
      dRight: safeRight,
    };
  }

  return {
    state: "STRAIGHT",
    farCheekRatio,
    direction: null,
    dLeft: safeLeft,
    dRight: safeRight,
  };
}

export function createExtremeHeadTurnTracker(): ExtremeHeadTurnTrackerState {
  return {
    consecutiveExtremeTicks: 0,
    extremeStartPerfMs: null,
    direction: null,
  };
}

/**
 * Pure < 500ms hard-lock tracker for genuine Extreme Left/Right Head Turns.
 * Requires 3 consecutive live frames AND >= 260ms elapsed (~360-450ms total),
 * skipping unready frames and immediately resetting on 1-frame flicker or recovery.
 */
export function evaluateExtremeHeadTurnTick(
  state: ExtremeHeadTurnTrackerState,
  input: {
    occlusionState: HeadTurnOcclusionState;
    direction: "left" | "right" | null;
    frameReady: boolean;
    nowPerfMs: number;
    minTicks?: number;
    minMs?: number;
  }
): {
  shouldTriggerViolation: boolean;
  isRapidBurstActive: boolean;
  direction: "left" | "right" | null;
  elapsedMs: number;
  consecutiveTicks: number;
} {
  if (!input.frameReady) {
    return {
      shouldTriggerViolation: false,
      isRapidBurstActive: state.consecutiveExtremeTicks > 0,
      direction: state.direction,
      elapsedMs:
        state.extremeStartPerfMs !== null
          ? Math.max(0, input.nowPerfMs - state.extremeStartPerfMs)
          : 0,
      consecutiveTicks: state.consecutiveExtremeTicks,
    };
  }

  if (input.occlusionState !== "EXTREME_TURN_VIOLATION") {
    state.consecutiveExtremeTicks = 0;
    state.extremeStartPerfMs = null;
    state.direction = null;
    return {
      shouldTriggerViolation: false,
      isRapidBurstActive: false,
      direction: null,
      elapsedMs: 0,
      consecutiveTicks: 0,
    };
  }

  const nextDir = input.direction ?? state.direction ?? "left";
  if (state.direction !== null && state.direction !== nextDir) {
    state.consecutiveExtremeTicks = 1;
    state.extremeStartPerfMs = input.nowPerfMs;
    state.direction = nextDir;
  } else {
    state.consecutiveExtremeTicks += 1;
    if (state.extremeStartPerfMs === null) {
      state.extremeStartPerfMs = input.nowPerfMs;
    }
    state.direction = nextDir;
  }

  const minTicks = input.minTicks ?? HEAD_TURN_EXTREME_MIN_TICKS;
  const minMs = input.minMs ?? HEAD_TURN_EXTREME_MIN_MS;
  const elapsedMs = Math.max(0, input.nowPerfMs - state.extremeStartPerfMs);
  const shouldTriggerViolation =
    state.consecutiveExtremeTicks >= minTicks && elapsedMs >= minMs;

  if (shouldTriggerViolation) {
    const confirmedDir = state.direction;
    const confirmedTicks = state.consecutiveExtremeTicks;
    state.consecutiveExtremeTicks = 0;
    state.extremeStartPerfMs = null;
    state.direction = null;
    return {
      shouldTriggerViolation: true,
      isRapidBurstActive: false,
      direction: confirmedDir,
      elapsedMs,
      consecutiveTicks: confirmedTicks,
    };
  }

  return {
    shouldTriggerViolation: false,
    isRapidBurstActive: true,
    direction: state.direction,
    elapsedMs,
    consecutiveTicks: state.consecutiveExtremeTicks,
  };
}

export function evaluateFacePoseQualityGate(
  landmarks: NormalizedLandmark[],
  videoWidth = 640,
  videoHeight = 480,
  matrixData?: number[] | Float32Array | null,
  baseline?: HeadPoseBaseline | null,
  prevFaceCenter?: { x: number; y: number } | null,
  emaState?: HeadPoseEmaState | null
): FacePoseQualityGate {
  const safeW =
    Number.isFinite(videoWidth) && videoWidth > 64 ? videoWidth : 640;
  const safeH =
    Number.isFinite(videoHeight) && videoHeight > 64 ? videoHeight : 480;

  const noseTip = landmarks[1];
  const leftEye = landmarks[33];
  const rightEye = landmarks[263];
  const leftCheek = landmarks[234];
  const rightCheek = landmarks[454];
  const forehead = landmarks[10];
  const chin = landmarks[152];

  if (
    !noseTip ||
    !leftEye ||
    !rightEye ||
    !leftCheek ||
    !rightCheek ||
    !forehead ||
    !chin
  ) {
    return {
      isFrontalAndValid: false,
      isFrontalForIdentity: false,
      isStrictFrontalForIdentity: false,
      yawDeg: 90,
      pitchDeg: 90,
      rollDeg: 0,
      yawDelta: 90,
      pitchDelta: 90,
      pitchUpDelta: 90,
      pitchDownDelta: 90,
      smoothedYaw: 90,
      smoothedPitch: 90,
      smoothedPitchUp: 90,
      smoothedPitchDown: 90,
      cheekAsymmetry: 1,
      cheekBalance: 0,
      cheekDelta: 0,
      faceTurnRatio: 0,
      turnRatioDelta: 0,
      baseYawDeg: 0,
      signsMatch: true,
      rawYawDeg: 90,
      rawPitchDeg: 90,
      used3DMatrix: false,
      faceBoxWidth: 0,
      faceBoxHeight: 0,
      faceCenterX: 0.5,
      faceCenterY: 0.5,
      centerMotionDelta: 0,
      isUnstableMotionJump: false,
      isClipped: true,
      skipReason: "Incomplete facial landmarks",
    };
  }

  const minX = Math.min(leftCheek.x, rightCheek.x, leftEye.x, rightEye.x);
  const maxX = Math.max(leftCheek.x, rightCheek.x, leftEye.x, rightEye.x);
  const minY = Math.min(forehead.y, chin.y, leftEye.y, rightEye.y);
  const maxY = Math.max(forehead.y, chin.y, leftEye.y, rightEye.y);

  const faceBoxWidth = maxX - minX;
  const faceBoxHeight = maxY - minY;
  const faceCenterX = (minX + maxX) * 0.5;
  const faceCenterY = (minY + maxY) * 0.5;

  const centerMotionDelta = prevFaceCenter
    ? Number(
        Math.hypot(
          faceCenterX - prevFaceCenter.x,
          faceCenterY - prevFaceCenter.y
        ).toFixed(4)
      )
    : 0;
  const isUnstableMotionJump = centerMotionDelta > HEAD_YAW_MAX_MOTION_JUMP;

  const isClipped =
    minX < 0.02 ||
    maxX > 0.98 ||
    minY < 0.02 ||
    maxY > 0.98 ||
    noseTip.x < 0.08 ||
    noseTip.x > 0.92 ||
    noseTip.y < 0.06 ||
    noseTip.y > 0.94;

  const matrixAngles = extractEulerAnglesFromMatrix(
    matrixData,
    landmarks,
    safeW,
    safeH
  );
  const used3DMatrix = matrixAngles !== null;
  const rawAngles =
    matrixAngles ??
    computeAspectCorrectedFallbackAngles(landmarks, safeW, safeH);

  // Neutral Straight-Ahead Median Calibration (First 8 Clean Frontal Frames: yaw ±7° max, turnRatio ±0.08 max, pitch ±12° max UNTOUCHED)
  const hasLockedBaseline = Boolean(baseline && baseline.locked);
  const camYawOffset = hasLockedBaseline
    ? clampCameraYawOffset(baseline!.cameraYawOffsetDeg)
    : 0;
  const camPitchOffset = hasLockedBaseline
    ? clampCameraPitchOffset(baseline!.cameraPitchOffsetDeg)
    : 0;
  const baseTurnRatio = hasLockedBaseline
    ? clampCheekBalanceOffset(
        baseline!.baselineTurnRatio ?? baseline!.baselineCheekBalance
      )
    : 0;

  const { cheekRatio, faceTurnRatio } = computeBlendedFaceTurnRatio(
    landmarks,
    safeW,
    safeH
  );

  const yawDelta = Number((rawAngles.yawDeg - camYawOffset).toFixed(2));
  const rawTurnRatioDelta = Number((faceTurnRatio - baseTurnRatio).toFixed(4));
  const pitchDelta = Number((rawAngles.pitchDeg - camPitchOffset).toFixed(2));
  const pitchUpDelta = Math.max(0, pitchDelta);
  const pitchDownDelta = Math.max(0, -pitchDelta);
  const rollDeg = rawAngles.rollDeg;

  // Symmetric 2-frame micro-filter (0.85 * current + 0.15 * prev) on BOTH yawDelta & turnRatioDelta;
  // Pitch EMA (alpha = 0.68) remains 100% untouched.
  let smoothedYaw = yawDelta;
  let smoothedPitch = pitchDelta;
  let smoothedTurnRatio = rawTurnRatioDelta;
  if (emaState) {
    if (!emaState.initialized) {
      emaState.smoothedYaw = yawDelta;
      emaState.smoothedPitch = pitchDelta;
      emaState.smoothedTurnRatio = rawTurnRatioDelta;
      emaState.initialized = true;
    } else {
      emaState.smoothedYaw = Number(
        (
          HEAD_POSE_YAW_EMA_ALPHA * yawDelta +
          (1 - HEAD_POSE_YAW_EMA_ALPHA) * emaState.smoothedYaw
        ).toFixed(2)
      );
      const prevRatio =
        typeof emaState.smoothedTurnRatio === "number"
          ? emaState.smoothedTurnRatio
          : rawTurnRatioDelta;
      emaState.smoothedTurnRatio = Number(
        (
          HEAD_POSE_YAW_EMA_ALPHA * rawTurnRatioDelta +
          (1 - HEAD_POSE_YAW_EMA_ALPHA) * prevRatio
        ).toFixed(4)
      );
      emaState.smoothedPitch = Number(
        (
          HEAD_POSE_PITCH_EMA_ALPHA * pitchDelta +
          (1 - HEAD_POSE_PITCH_EMA_ALPHA) * emaState.smoothedPitch
        ).toFixed(2)
      );
    }
    smoothedYaw = emaState.smoothedYaw;
    smoothedPitch = emaState.smoothedPitch;
    smoothedTurnRatio = emaState.smoothedTurnRatio;
  }

  const smoothedPitchUp = Number(Math.max(0, smoothedPitch).toFixed(2));
  const smoothedPitchDown = Number(Math.max(0, -smoothedPitch).toFixed(2));

  const cheekBalance = cheekRatio;
  const cheekDelta = smoothedTurnRatio;
  const turnRatioDelta = smoothedTurnRatio;
  const signsMatch =
    smoothedYaw === 0 || turnRatioDelta === 0
      ? false
      : Math.sign(smoothedYaw) === Math.sign(turnRatioDelta);

  const tooSmall = faceBoxWidth < 0.065 || faceBoxHeight < 0.085;

  // Clean Frontal Gate for AI Identity Verification (|yaw| <= 20° and |pitch| <= 20°)
  const frontalYawOk = Math.abs(smoothedYaw) <= IDENTITY_GATE_MAX_YAW_DEG;
  const frontalPitchUpOk = smoothedPitchUp <= IDENTITY_GATE_MAX_PITCH_UP_DEG;
  const frontalPitchDownOk =
    smoothedPitchDown <= IDENTITY_GATE_MAX_PITCH_DOWN_DEG;
  const frontalRollOk = Math.abs(rollDeg) <= IDENTITY_GATE_MAX_ROLL_DEG;
  const motionOk = centerMotionDelta < IDENTITY_GATE_MAX_CENTER_MOTION;

  const isFrontalForIdentity =
    !isClipped &&
    !tooSmall &&
    frontalYawOk &&
    frontalPitchUpOk &&
    frontalPitchDownOk &&
    frontalRollOk &&
    motionOk;

  // Strict centered frontal gate for initial 256x256 reference face capture at exam start
  const isStrictFrontalForIdentity =
    isFrontalForIdentity &&
    faceBoxWidth >= 0.14 &&
    Math.abs(smoothedYaw) <= 12 &&
    Math.abs(smoothedPitch) <= 12 &&
    centerMotionDelta < 0.025;

  let skipReason: string | null = null;
  if (isClipped) {
    skipReason = "Face clipped at frame edge";
  } else if (tooSmall) {
    skipReason = "Face bounding box too small";
  } else if (!motionOk) {
    skipReason = `Face motion (${centerMotionDelta}) exceeds ${IDENTITY_GATE_MAX_CENTER_MOTION}`;
  } else if (!frontalYawOk) {
    skipReason = `Yaw (${smoothedYaw}°) exceeds ±${IDENTITY_GATE_MAX_YAW_DEG}° frontal gate`;
  } else if (!frontalPitchUpOk) {
    skipReason = `PitchUp (${smoothedPitchUp}°) exceeds ${IDENTITY_GATE_MAX_PITCH_UP_DEG}° frontal gate`;
  } else if (!frontalPitchDownOk) {
    skipReason = `PitchDown (${smoothedPitchDown}°) exceeds ${IDENTITY_GATE_MAX_PITCH_DOWN_DEG}° frontal gate`;
  } else if (!frontalRollOk) {
    skipReason = `Roll (${rollDeg}°) exceeds ±${IDENTITY_GATE_MAX_ROLL_DEG}° frontal gate`;
  }

  return {
    isFrontalAndValid: isFrontalForIdentity,
    isFrontalForIdentity,
    isStrictFrontalForIdentity,
    yawDeg: smoothedYaw,
    pitchDeg: smoothedPitch,
    rollDeg,
    yawDelta,
    pitchDelta,
    pitchUpDelta: Number(pitchUpDelta.toFixed(2)),
    pitchDownDelta: Number(pitchDownDelta.toFixed(2)),
    smoothedYaw,
    smoothedPitch,
    smoothedPitchUp,
    smoothedPitchDown,
    cheekAsymmetry: Number(Math.abs(turnRatioDelta).toFixed(4)),
    cheekBalance,
    cheekDelta,
    faceTurnRatio,
    turnRatioDelta,
    baseYawDeg: camYawOffset,
    signsMatch,
    rawYawDeg: rawAngles.yawDeg,
    rawPitchDeg: rawAngles.pitchDeg,
    used3DMatrix,
    faceBoxWidth: Number(faceBoxWidth.toFixed(3)),
    faceBoxHeight: Number(faceBoxHeight.toFixed(3)),
    faceCenterX: Number(faceCenterX.toFixed(4)),
    faceCenterY: Number(faceCenterY.toFixed(4)),
    centerMotionDelta,
    isUnstableMotionJump,
    isClipped,
    skipReason,
  };
}

export function evaluateLandmarksForFrame(
  landmarks: NormalizedLandmark[],
  videoWidth = 640,
  videoHeight = 480,
  matrixData?: number[] | Float32Array | null,
  baseline?: HeadPoseBaseline | null,
  prevFaceCenter?: { x: number; y: number } | null,
  emaState?: HeadPoseEmaState | null
): GazeTelemetry {
  const noseTip = landmarks[1];
  const leftEye = landmarks[33];
  const rightEye = landmarks[263];
  const leftCheek = landmarks[234];
  const rightCheek = landmarks[454];

  if (!noseTip || !leftCheek || !rightCheek || !leftEye || !rightEye) {
    return {
      faceCount: 1,
      status: "no_face",
      violationCode: "FACE_MISSING",
      reason: "Face landmarks incomplete inside frame",
      noseRatio: 0.5,
      yawOffset: 0,
      headPoseDirection: null,
    };
  }

  const poseGate = evaluateFacePoseQualityGate(
    landmarks,
    videoWidth,
    videoHeight,
    matrixData,
    baseline,
    prevFaceCenter,
    emaState
  );

  const faceHalfW = poseGate.faceBoxWidth * 0.5;
  const faceHalfH = poseGate.faceBoxHeight * 0.5;
  const framing = evaluateFaceFraming(
    {
      minX: poseGate.faceCenterX - faceHalfW,
      minY: poseGate.faceCenterY - faceHalfH,
      maxX: poseGate.faceCenterX + faceHalfW,
      maxY: poseGate.faceCenterY + faceHalfH,
    },
    videoWidth,
    videoHeight
  );

  // Strict >=60% disappeared rule: slight chin/forehead edge clipping (<60% disappeared)
  // NEVER emits FACE_MISSING (it surfaces as a non-strike amber Reminder instead).
  if (framing.state === "OUT_OF_FRAME_VIOLATION") {
    return {
      faceCount: 1,
      status: "no_face",
      violationCode: "FACE_MISSING",
      reason: "Your face moved out of the camera frame",
      noseRatio: 0.5,
      yawOffset: 0,
      yawDeg: poseGate.smoothedYaw,
      pitchDeg: poseGate.smoothedPitch,
      rollDeg: poseGate.rollDeg,
      yawDelta: poseGate.yawDelta,
      pitchDelta: poseGate.pitchDelta,
      smoothedYaw: poseGate.smoothedYaw,
      smoothedPitch: poseGate.smoothedPitch,
      smoothedPitchUp: poseGate.smoothedPitchUp,
      smoothedPitchDown: poseGate.smoothedPitchDown,
      cheekAsymmetry: poseGate.cheekAsymmetry,
      cheekBalance: poseGate.cheekBalance,
      cheekDelta: poseGate.cheekDelta,
      isUnstableMotionJump: poseGate.isUnstableMotionJump,
      used3DMatrix: poseGate.used3DMatrix,
      headPoseDirection: null,
      poseGate,
      framing,
    };
  }

  const farCheekMetrics = computeFarCheekOcclusionRatio(
    landmarks,
    videoWidth,
    videoHeight
  );
  const occlusion = evaluateHeadTurnOcclusion({
    dLeft: farCheekMetrics.dLeft,
    dRight: farCheekMetrics.dRight,
    smoothedYawDeg: poseGate.smoothedYaw,
    used3DMatrix: poseGate.used3DMatrix,
  });

  const cheekSpanNorm = Math.abs(rightCheek.x - leftCheek.x);
  if (cheekSpanNorm < 0.018 && !poseGate.isUnstableMotionJump) {
    const dir: HeadPoseDirection =
      occlusion.direction ??
      (noseTip.x < (leftCheek.x + rightCheek.x) * 0.5 ? "left" : "right");
    return {
      faceCount: 1,
      status: "head_turn",
      violationCode: "HEAD_TURNED",
      reason:
        dir === "left"
          ? "Head Turned Left — Keep facing the screen"
          : "Head Turned Right — Keep facing the screen",
      noseRatio: 0.5,
      yawOffset: 0.5,
      yawDeg: poseGate.smoothedYaw,
      pitchDeg: poseGate.smoothedPitch,
      rollDeg: poseGate.rollDeg,
      yawDelta: poseGate.yawDelta,
      pitchDelta: poseGate.pitchDelta,
      smoothedYaw: poseGate.smoothedYaw,
      smoothedPitch: poseGate.smoothedPitch,
      smoothedPitchUp: poseGate.smoothedPitchUp,
      smoothedPitchDown: poseGate.smoothedPitchDown,
      cheekAsymmetry: poseGate.cheekAsymmetry,
      cheekBalance: poseGate.cheekBalance,
      cheekDelta: poseGate.cheekDelta,
      isUnstableMotionJump: poseGate.isUnstableMotionJump,
      used3DMatrix: poseGate.used3DMatrix,
      headPoseDirection: dir,
      poseGate,
      framing,
      farCheekRatio: occlusion.farCheekRatio,
      headTurnOcclusionState: "EXTREME_TURN_VIOLATION",
      headTurnOcclusionDirection: dir,
    };
  }

  const minCheekX = Math.min(leftCheek.x, rightCheek.x);
  const noseRatio = (noseTip.x - minCheekX) / cheekSpanNorm;
  const roundedRatio = Number(noseRatio.toFixed(3));
  const yawOffset = Number((noseRatio - 0.5).toFixed(3));

  // Symmetrical Nose-to-Opposite-Cheek Occlusion Classification:
  // - STRAIGHT (farCheekRatio > 0.28): normal, 0 reminder, 0 strike
  // - MODERATE_TURN_REMINDER (0.14 < farCheekRatio <= 0.28): 0 strike -> 3-stage Reminder Engine
  // - EXTREME_TURN_VIOLATION (farCheekRatio <= 0.14): opposite cheek vanished -> <500ms strict strike
  const absSmoothedYaw = Math.abs(poseGate.smoothedYaw);
  const turnRatioDelta = poseGate.turnRatioDelta ?? poseGate.cheekDelta;
  const sameTurnDirection =
    poseGate.smoothedYaw !== 0 &&
    turnRatioDelta !== 0 &&
    Math.sign(poseGate.smoothedYaw) === Math.sign(turnRatioDelta);

  let hasYawTurn = false;
  let turnedLeft = false;
  let turnedRight = false;

  if (
    !poseGate.isUnstableMotionJump &&
    occlusion.state === "EXTREME_TURN_VIOLATION"
  ) {
    hasYawTurn = true;
    turnedLeft = occlusion.direction === "left";
    turnedRight = occlusion.direction === "right";
  }

  // Clear UPWARD Tilt Violation: smoothedPitchUp >= 30° (UNTOUCHED)
  const tiltedUp = poseGate.smoothedPitchUp >= HEAD_PITCH_UP_THRESHOLD_DEG;

  // Clear DOWNWARD Tilt Violation: smoothedPitchDown >= 33° (UNTOUCHED)
  const tiltedDown =
    poseGate.smoothedPitchDown >= HEAD_PITCH_DOWN_THRESHOLD_DEG;

  if (turnedLeft || turnedRight || tiltedUp || tiltedDown) {
    let headPoseDirection: HeadPoseDirection = "left";
    let reason = "Head Turned Left — Keep facing the screen";

    const yawExcess = hasYawTurn
      ? Math.max(0.1, absSmoothedYaw - HEAD_YAW_CHEEK_COMBO_DEG)
      : 0;
    const pitchExcess = tiltedUp
      ? Math.max(0.1, poseGate.smoothedPitchUp - HEAD_PITCH_UP_THRESHOLD_DEG)
      : tiltedDown
        ? Math.max(
            0.1,
            poseGate.smoothedPitchDown - HEAD_PITCH_DOWN_THRESHOLD_DEG
          )
        : 0;

    if ((tiltedUp || tiltedDown) && pitchExcess >= yawExcess) {
      if (tiltedUp) {
        headPoseDirection = "up";
        reason = "Head tilted sharply upward";
      } else {
        headPoseDirection = "down";
        reason = "Head tilted sharply downward";
      }
    } else if (turnedRight) {
      headPoseDirection = "right";
      reason = "Head Turned Right — Keep facing the screen";
    } else if (turnedLeft) {
      headPoseDirection = "left";
      reason = "Head Turned Left — Keep facing the screen";
    } else if (tiltedUp) {
      headPoseDirection = "up";
      reason = "Head tilted sharply upward";
    } else if (tiltedDown) {
      headPoseDirection = "down";
      reason = "Head tilted sharply downward";
    }

    return {
      faceCount: 1,
      status: "head_turn",
      violationCode: "HEAD_TURNED",
      reason,
      noseRatio: roundedRatio,
      yawOffset,
      yawDeg: poseGate.smoothedYaw,
      pitchDeg: poseGate.smoothedPitch,
      rollDeg: poseGate.rollDeg,
      yawDelta: poseGate.yawDelta,
      pitchDelta: poseGate.pitchDelta,
      smoothedYaw: poseGate.smoothedYaw,
      smoothedPitch: poseGate.smoothedPitch,
      smoothedPitchUp: poseGate.smoothedPitchUp,
      smoothedPitchDown: poseGate.smoothedPitchDown,
      cheekAsymmetry: poseGate.cheekAsymmetry,
      cheekBalance: poseGate.cheekBalance,
      cheekDelta: poseGate.cheekDelta,
      turnRatioDelta,
      liveYawDeg: poseGate.rawYawDeg,
      baseYawDeg: poseGate.baseYawDeg ?? 0,
      signsMatch: sameTurnDirection,
      isUnstableMotionJump: poseGate.isUnstableMotionJump,
      used3DMatrix: poseGate.used3DMatrix,
      headPoseDirection,
      poseGate,
      framing,
      farCheekRatio: occlusion.farCheekRatio,
      headTurnOcclusionState: occlusion.state,
      headTurnOcclusionDirection: occlusion.direction,
    };
  }

  return {
    faceCount: 1,
    status: "ok",
    violationCode: null,
    reason:
      occlusion.state === "MODERATE_TURN_REMINDER"
        ? "Slight head turn — keep facing forward"
        : "Centered & attentive",
    noseRatio: roundedRatio,
    yawOffset,
    yawDeg: poseGate.smoothedYaw,
    pitchDeg: poseGate.smoothedPitch,
    rollDeg: poseGate.rollDeg,
    yawDelta: poseGate.yawDelta,
    pitchDelta: poseGate.pitchDelta,
    smoothedYaw: poseGate.smoothedYaw,
    smoothedPitch: poseGate.smoothedPitch,
    smoothedPitchUp: poseGate.smoothedPitchUp,
    smoothedPitchDown: poseGate.smoothedPitchDown,
    cheekAsymmetry: poseGate.cheekAsymmetry,
    cheekBalance: poseGate.cheekBalance,
    cheekDelta: poseGate.cheekDelta,
    turnRatioDelta,
    liveYawDeg: poseGate.rawYawDeg,
    baseYawDeg: poseGate.baseYawDeg ?? 0,
    signsMatch: sameTurnDirection,
    isUnstableMotionJump: poseGate.isUnstableMotionJump,
    used3DMatrix: poseGate.used3DMatrix,
    headPoseDirection: null,
    poseGate,
    framing,
    farCheekRatio: occlusion.farCheekRatio,
    headTurnOcclusionState: occlusion.state,
    headTurnOcclusionDirection: occlusion.direction,
  };
}

/**
 * Computes a 20-ratio aspect-corrected 3D anatomical geometry vector normalized by
 * 3D inter-ocular distance. Used strictly as a quiet local anomaly hint to trigger
 * server-side AI verification — NEVER used to fire a direct unauthorized_person strike.
 */
export function computeMediaPipeGeometryDescriptor(
  landmarks: NormalizedLandmark[],
  videoWidth = 640,
  videoHeight = 480
): number[] {
  const safeW =
    Number.isFinite(videoWidth) && videoWidth > 64 ? videoWidth : 640;
  const safeH =
    Number.isFinite(videoHeight) && videoHeight > 64 ? videoHeight : 480;

  const noseBridgeTop = landmarks[168] ?? landmarks[1];
  const leftEyeOuter = landmarks[33];
  const rightEyeOuter = landmarks[263];
  const leftCheek = landmarks[234];
  const rightCheek = landmarks[454];
  const forehead = landmarks[10];
  const chin = landmarks[152];

  if (
    !noseBridgeTop ||
    !leftEyeOuter ||
    !rightEyeOuter ||
    !leftCheek ||
    !rightCheek ||
    !forehead ||
    !chin
  ) {
    return [];
  }

  const cx = noseBridgeTop.x * safeW;
  const cy = noseBridgeTop.y * safeH;
  const cz = (noseBridgeTop.z ?? 0) * safeW;

  const eyeDx = (rightEyeOuter.x - leftEyeOuter.x) * safeW;
  const eyeDy = (rightEyeOuter.y - leftEyeOuter.y) * safeH;
  const rollRad = Math.atan2(eyeDy, Math.max(1e-3, Math.abs(eyeDx)));

  const cheekDx = (rightCheek.x - leftCheek.x) * safeW;
  const cheekDz = ((rightCheek.z ?? 0) - (leftCheek.z ?? 0)) * safeW;
  const yawRad = Math.atan2(cheekDz, Math.max(1e-3, Math.abs(cheekDx)));

  const vertDy = (chin.y - forehead.y) * safeH;
  const vertDz = ((chin.z ?? 0) - (forehead.z ?? 0)) * safeW;
  const pitchRad = Math.atan2(vertDz, Math.max(1e-3, Math.abs(vertDy)));

  const cosR = Math.cos(-rollRad);
  const sinR = Math.sin(-rollRad);
  const cosY = Math.cos(-yawRad);
  const sinY = Math.sin(-yawRad);
  const cosP = Math.cos(-pitchRad);
  const sinP = Math.sin(-pitchRad);

  const canonicalPoint = (
    idx: number
  ): { x: number; y: number; z: number } | null => {
    const pt = landmarks[idx];
    if (!pt) return null;
    const x0 = pt.x * safeW - cx;
    const y0 = pt.y * safeH - cy;
    const z0 = (pt.z ?? 0) * safeW - cz;

    const x1 = x0 * cosR - y0 * sinR;
    const y1 = x0 * sinR + y0 * cosR;
    const z1 = z0;

    const x2 = x1 * cosY + z1 * sinY;
    const y2 = y1;
    const z2 = -x1 * sinY + z1 * cosY;

    const x3 = x2;
    const y3 = y2 * cosP - z2 * sinP;
    const z3 = y2 * sinP + z2 * cosP;

    return { x: x3, y: y3, z: z3 };
  };

  const dist3d = (i: number, j: number): number => {
    const a = canonicalPoint(i);
    const b = canonicalPoint(j);
    if (!a || !b) return 0;
    return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  };

  const interOcularOuter = Math.max(8, dist3d(33, 263));
  const interOcularInner = Math.max(4, dist3d(133, 362));

  const noseBridgeLen = Math.max(4, dist3d(1, 168));
  const alarNoseWidth = Math.max(4, dist3d(98, 327));
  const cheekWidth = Math.max(10, dist3d(234, 454));
  const jawWidth = Math.max(8, dist3d(172, 397));
  const lowerJawWidth = Math.max(6, dist3d(136, 365));
  const faceHeight = Math.max(14, dist3d(10, 152));
  const noseToChin = Math.max(6, dist3d(1, 152));

  const nosePt = canonicalPoint(1);
  const leftCheekPt = canonicalPoint(234);
  const rightCheekPt = canonicalPoint(454);
  const leftDepthRatio =
    nosePt && leftCheekPt
      ? Math.abs(nosePt.z - leftCheekPt.z) / interOcularOuter
      : 0.45;
  const rightDepthRatio =
    nosePt && rightCheekPt
      ? Math.abs(nosePt.z - rightCheekPt.z) / interOcularOuter
      : 0.45;

  return [
    interOcularOuter / cheekWidth,
    interOcularInner / interOcularOuter,
    noseBridgeLen / interOcularOuter,
    alarNoseWidth / interOcularOuter,
    alarNoseWidth / noseBridgeLen,
    dist3d(2, 13) / interOcularOuter,
    dist3d(2, 13) / noseToChin,
    (dist3d(33, 61) + dist3d(263, 291)) / (2 * interOcularOuter),
    cheekWidth / interOcularOuter,
    jawWidth / interOcularOuter,
    jawWidth / cheekWidth,
    lowerJawWidth / cheekWidth,
    dist3d(61, 291) / interOcularOuter,
    dist3d(61, 291) / jawWidth,
    (dist3d(159, 105) + dist3d(386, 334)) / (2 * interOcularOuter),
    (dist3d(33, 133) + dist3d(263, 362)) / (2 * interOcularOuter),
    noseToChin / interOcularOuter,
    faceHeight / cheekWidth,
    leftDepthRatio,
    rightDepthRatio,
  ];
}

export function averageNumericVectors(vectors: number[][]): number[] {
  if (vectors.length === 0) return [];
  const len = vectors[0]?.length ?? 0;
  if (len === 0) return [];
  const sums = new Array<number>(len).fill(0);
  let validCount = 0;
  for (const vec of vectors) {
    if (vec.length !== len) continue;
    validCount += 1;
    for (let i = 0; i < len; i += 1) {
      sums[i] += vec[i] ?? 0;
    }
  }
  if (validCount === 0) return [];
  return sums.map((s) => s / validCount);
}

/**
 * Computes the normalized relative 3D landmark divergence distance between a live
 * 20-ratio 3D geometry vector and the enrolled baseline vector.
 * - Typical same-person variation (expressions/glasses/tilt): 0.015 .. 0.065
 * - Strong sustained divergence hinting a possible person swap: >= 0.085
 */
export function computeNormalized3DLandmarkAnomalyDistance(
  liveGeom: number[],
  baselineGeom: number[]
): number {
  const len = Math.min(liveGeom.length, baselineGeom.length);
  if (len === 0) return 0;

  let weightedRelDiffSum = 0;
  let weightSum = 0;
  const weights = [
    1.7, 1.5, 1.4, 1.8, 1.7, 1.5, 1.4, 1.6, 1.5, 1.6,
    1.8, 1.7, 1.4, 1.4, 1.6, 1.5, 1.4, 1.7, 1.4, 1.4,
  ];

  for (let i = 0; i < len; i += 1) {
    const av = liveGeom[i] ?? 0;
    const bv = baselineGeom[i] ?? 0;
    const denom = Math.max(0.05, (Math.abs(av) + Math.abs(bv)) * 0.5);
    const relDiff = Math.abs(av - bv) / denom;
    const w = weights[i] ?? 1.0;
    weightedRelDiffSum += relDiff * w;
    weightSum += w;
  }

  return weightSum > 0
    ? Number((weightedRelDiffSum / weightSum).toFixed(4))
    : 0;
}

/**
 * Gently adapts the baseline 3D geometry vector toward a confirmed-same-person
 * live geometry vector (`blendAlpha` default 0.18) so posture/lighting shifts
 * never repeatedly trigger AI anomaly checks.
 */
export function blendGeometryBaseline(
  baselineGeom: number[],
  confirmedLiveGeom: number[],
  blendAlpha = 0.18
): number[] {
  const len = Math.min(baselineGeom.length, confirmedLiveGeom.length);
  if (len === 0) return baselineGeom;
  const out = new Array<number>(len);
  for (let i = 0; i < len; i += 1) {
    const b = baselineGeom[i] ?? 0;
    const l = confirmedLiveGeom[i] ?? b;
    out[i] = Number(((1 - blendAlpha) * b + blendAlpha * l).toFixed(5));
  }
  return out;
}

/**
 * Computes the square crop rectangle in source video pixel coordinates with ~35% padding
 * around the detected face bounding box so eyes, nose, mouth, jaw, and face shape are clearly visible.
 */
function computePaddedFaceCropRect(
  landmarks: NormalizedLandmark[],
  videoWidth: number,
  videoHeight: number,
  paddingRatio = 0.35
): { sx: number; sy: number; sSize: number } {
  let minX = 1;
  let maxX = 0;
  let minY = 1;
  let maxY = 0;

  for (let i = 0; i < landmarks.length; i += 1) {
    const pt = landmarks[i];
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }

  if (maxX <= minX || maxY <= minY) {
    const fallbackSize = Math.min(videoWidth, videoHeight) * 0.65;
    return {
      sx: Math.max(0, (videoWidth - fallbackSize) * 0.5),
      sy: Math.max(0, (videoHeight - fallbackSize) * 0.5),
      sSize: fallbackSize,
    };
  }

  const boxW = (maxX - minX) * videoWidth;
  const boxH = (maxY - minY) * videoHeight;
  const centerX = ((minX + maxX) * 0.5) * videoWidth;
  // Shift center slightly upward by 4% of boxH so forehead/hairline & chin are well-balanced
  const centerY = ((minY + maxY) * 0.5) * videoHeight - boxH * 0.04;

  const baseSize = Math.max(boxW, boxH);
  const paddedSize = Math.min(
    Math.min(videoWidth, videoHeight),
    Math.max(96, baseSize * (1 + paddingRatio * 2))
  );

  const sx = Math.max(
    0,
    Math.min(videoWidth - paddedSize, centerX - paddedSize * 0.5)
  );
  const sy = Math.max(
    0,
    Math.min(videoHeight - paddedSize, centerY - paddedSize * 0.5)
  );

  return { sx, sy, sSize: paddedSize };
}

function blobToIdentityDataUrl(blob: Blob): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      const reader = new FileReader();
      reader.onloadend = () => {
        resolve(typeof reader.result === "string" ? reader.result : null);
      };
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    } catch {
      resolve(null);
    }
  });
}

function drawCoverSquare(
  ctx: CanvasRenderingContext2D,
  source: HTMLImageElement | HTMLCanvasElement,
  dx: number,
  dy: number,
  size: number
): void {
  const sw =
    source instanceof HTMLImageElement
      ? source.naturalWidth || source.width
      : source.width;
  const sh =
    source instanceof HTMLImageElement
      ? source.naturalHeight || source.height
      : source.height;
  if (sw <= 0 || sh <= 0) {
    ctx.drawImage(source, dx, dy, size, size);
    return;
  }
  const side = Math.min(sw, sh);
  const sx = Math.max(0, Math.round((sw - side) * 0.5));
  const sy = Math.max(0, Math.round((sh - side) * 0.42));
  ctx.drawImage(source, sx, sy, side, side, dx, dy, size, size);
}

/**
 * Crops a clean 256x256 JPEG (quality 0.80) of the student's head & face
 * with generous 45% padding around the face bounding box so full head shape,
 * hairline, ears, eyes, nose, jaw, and facial hair are clearly visible.
 */
export function captureCroppedFace256DataUrl(
  video: HTMLVideoElement,
  landmarks: NormalizedLandmark[],
  reusableCanvas?: HTMLCanvasElement | null,
  quality = 0.82
): string | null {
  if (
    typeof document === "undefined" ||
    video.readyState < 2 ||
    video.videoWidth <= 0 ||
    video.videoHeight <= 0
  ) {
    return null;
  }

  const SIZE = 256;
  const canvas = reusableCanvas ?? document.createElement("canvas");
  if (canvas.width !== SIZE) canvas.width = SIZE;
  if (canvas.height !== SIZE) canvas.height = SIZE;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  try {
    const { sx, sy, sSize } = computePaddedFaceCropRect(
      landmarks,
      video.videoWidth,
      video.videoHeight,
      0.45
    );
    ctx.clearRect(0, 0, SIZE, SIZE);
    ctx.drawImage(video, sx, sy, sSize, sSize, 0, 0, SIZE, SIZE);
    return canvas.toDataURL("image/jpeg", quality);
  } catch {
    return null;
  }
}

/**
 * Non-blocking async version of 256x256 reference face crop (quality 0.82, 45% padding) via canvas.toBlob.
 */
export async function captureCroppedFace256Async(
  video: HTMLVideoElement,
  landmarks: NormalizedLandmark[],
  reusableCanvas?: HTMLCanvasElement | null,
  quality = 0.82
): Promise<string | null> {
  if (
    typeof document === "undefined" ||
    video.readyState < 2 ||
    video.videoWidth <= 0 ||
    video.videoHeight <= 0
  ) {
    return null;
  }

  const SIZE = 256;
  const canvas = reusableCanvas ?? document.createElement("canvas");
  if (canvas.width !== SIZE) canvas.width = SIZE;
  if (canvas.height !== SIZE) canvas.height = SIZE;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  try {
    const { sx, sy, sSize } = computePaddedFaceCropRect(
      landmarks,
      video.videoWidth,
      video.videoHeight,
      0.45
    );
    ctx.clearRect(0, 0, SIZE, SIZE);
    ctx.drawImage(video, sx, sy, sSize, sSize, 0, 0, SIZE, SIZE);

    if (typeof canvas.toBlob === "function") {
      const blob = await new Promise<Blob | null>((resolve) => {
        try {
          canvas.toBlob((b) => resolve(b), "image/jpeg", quality);
        } catch {
          resolve(null);
        }
      });
      if (blob) {
        return await blobToIdentityDataUrl(blob);
      }
    }
    return canvas.toDataURL("image/jpeg", quality);
  } catch {
    return null;
  }
}

function renderSideBySideIdentityCanvas(
  referenceImageElement: HTMLImageElement | HTMLCanvasElement,
  video: HTMLVideoElement,
  liveLandmarks: NormalizedLandmark[],
  reusableCompositeCanvas?: HTMLCanvasElement | null
): HTMLCanvasElement | null {
  if (
    typeof document === "undefined" ||
    video.readyState < 2 ||
    video.videoWidth <= 0 ||
    video.videoHeight <= 0
  ) {
    return null;
  }

  const WIDTH = 384;
  const HEIGHT = 192;
  const HALF = 192;

  const canvas = reusableCompositeCanvas ?? document.createElement("canvas");
  if (canvas.width !== WIDTH) canvas.width = WIDTH;
  if (canvas.height !== HEIGHT) canvas.height = HEIGHT;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  try {
    ctx.fillStyle = "#0f172a";
    ctx.fillRect(0, 0, WIDTH, HEIGHT);

    const prevFilter = ctx.filter;
    try {
      ctx.filter = "contrast(1.08) brightness(1.04)";
    } catch {
      // Ignore if browser does not support canvas filter
    }

    drawCoverSquare(ctx, referenceImageElement, 0, 0, HALF);

    const { sx, sy, sSize } = computePaddedFaceCropRect(
      liveLandmarks,
      video.videoWidth,
      video.videoHeight,
      0.45
    );
    ctx.drawImage(video, sx, sy, sSize, sSize, HALF, 0, HALF, HEIGHT);

    try {
      ctx.filter = prevFilter || "none";
    } catch {
      // Ignore filter restore errors
    }

    // Center divider line
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(HALF, 0);
    ctx.lineTo(HALF, HEIGHT);
    ctx.stroke();

    // Top label banners
    ctx.fillStyle = "rgba(2, 6, 23, 0.78)";
    ctx.fillRect(0, 0, HALF - 1, 24);
    ctx.fillRect(HALF + 1, 0, HALF - 1, 24);

    ctx.font = "bold 11px sans-serif";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#34d399";
    ctx.fillText("REGISTERED STUDENT", 10, 12);

    ctx.fillStyle = "#38bdf8";
    ctx.fillText("LIVE CANDIDATE", HALF + 10, 12);

    return canvas;
  } catch {
    return null;
  }
}

/**
 * Builds a fast, compact 384x192 side-by-side JPEG (quality 0.74, 45% padding):
 * - Left Half (192x192, labeled "REGISTERED STUDENT"): Enrolled / locked reference face photo.
 * - Right Half (192x192, labeled "LIVE CANDIDATE"): Live cropped face from webcam.
 */
export function buildSideBySideIdentityCompositeDataUrl(
  referenceImageElement: HTMLImageElement | HTMLCanvasElement,
  video: HTMLVideoElement,
  liveLandmarks: NormalizedLandmark[],
  reusableCompositeCanvas?: HTMLCanvasElement | null,
  quality = 0.74
): string | null {
  const canvas = renderSideBySideIdentityCanvas(
    referenceImageElement,
    video,
    liveLandmarks,
    reusableCompositeCanvas
  );
  if (!canvas) return null;
  try {
    return canvas.toDataURL("image/jpeg", quality);
  } catch {
    return null;
  }
}

/**
 * Non-blocking async 384x192 side-by-side identity composite builder via canvas.toBlob (JPEG 0.74).
 * Preserves 60fps UI smoothness with zero synchronous encoding stalls.
 */
export async function buildSideBySideIdentityCompositeAsync(
  referenceImageElement: HTMLImageElement | HTMLCanvasElement,
  video: HTMLVideoElement,
  liveLandmarks: NormalizedLandmark[],
  reusableCompositeCanvas?: HTMLCanvasElement | null,
  quality = 0.74
): Promise<string | null> {
  const canvas = renderSideBySideIdentityCanvas(
    referenceImageElement,
    video,
    liveLandmarks,
    reusableCompositeCanvas
  );
  if (!canvas) return null;
  try {
    if (typeof canvas.toBlob === "function") {
      const blob = await new Promise<Blob | null>((resolve) => {
        try {
          canvas.toBlob((b) => resolve(b), "image/jpeg", quality);
        } catch {
          resolve(null);
        }
      });
      if (blob) {
        return await blobToIdentityDataUrl(blob);
      }
    }
    return canvas.toDataURL("image/jpeg", quality);
  } catch {
    return null;
  }
}

interface LandmarkBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  area: number;
}

/**
 * Strict Real-Human Face Filter (Eliminates Posters, Shadows & Ghost Boxes):
 * 1. Verifies key eye, nose, mouth, forehead, and chin landmarks exist inside frame.
 * 2. Verifies plausible anatomical human proportions (eyes above nose, nose above mouth,
 *    mouth above chin, and nose horizontally between outer cheeks).
 */
function computeValidatedHumanLandmarkBox(
  landmarks: NormalizedLandmark[],
  frameWidth = 1,
  frameHeight = 1
): LandmarkBox | null {
  if (!landmarks || landmarks.length < 400) return null;

  // Core anatomical anchors must exist and be finite.
  // Allow natural edge tolerance when chin/forehead/cheeks extend slightly past the viewport
  // border on portrait mobile cameras — strict framing enforcement is evaluated below via
  // evaluateFaceFraming (>=60% disappeared -> OUT_OF_FRAME_VIOLATION; <60% -> non-strike reminder).
  const coreIndices = [1, 33, 263, 61, 291, 10, 152, 234, 454];
  for (const idx of coreIndices) {
    const pt = landmarks[idx];
    if (
      !pt ||
      !Number.isFinite(pt.x) ||
      !Number.isFinite(pt.y) ||
      pt.x < -0.55 ||
      pt.x > 1.55 ||
      pt.y < -0.55 ||
      pt.y > 1.55
    ) {
      return null;
    }
  }

  const nose = landmarks[1]!;
  const leftEye = landmarks[33]!;
  const rightEye = landmarks[263]!;
  const leftMouth = landmarks[61]!;
  const rightMouth = landmarks[291]!;
  const forehead = landmarks[10]!;
  const chin = landmarks[152]!;
  const leftCheek = landmarks[234]!;
  const rightCheek = landmarks[454]!;

  const eyeMidY = (leftEye.y + rightEye.y) * 0.5;
  const mouthMidY = (leftMouth.y + rightMouth.y) * 0.5;
  const minCheekX = Math.min(leftCheek.x, rightCheek.x);
  const maxCheekX = Math.max(leftCheek.x, rightCheek.x);

  if (
    forehead.y >= chin.y ||
    eyeMidY >= mouthMidY ||
    nose.y <= forehead.y ||
    nose.y >= chin.y ||
    nose.x < minCheekX - 0.06 ||
    nose.x > maxCheekX + 0.06
  ) {
    return null;
  }

  let minX = 1;
  let maxX = 0;
  let minY = 1;
  let maxY = 0;
  let valid = 0;
  for (let i = 0; i < landmarks.length; i += 1) {
    const pt = landmarks[i];
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
    valid += 1;
  }
  if (valid < 50 || maxX <= minX || maxY <= minY) return null;
  const w = maxX - minX;
  const h = maxY - minY;
  const aspectRatioBox = w / Math.max(1e-4, h);
  if (w < 0.032 || h < 0.042 || aspectRatioBox < 0.25 || aspectRatioBox > 2.7) {
    return null;
  }

  const candidateBox: LandmarkBox = {
    minX,
    minY,
    maxX,
    maxY,
    area: w * h,
  };

  // Strict >=60% disappeared rule: retain FULLY_IN_FRAME and PARTIAL_EDGE_REMINDER faces
  // so chin/forehead edge clipping emits a non-strike amber Reminder instead of 0 faces.
  if (
    evaluateFaceFraming(candidateBox, frameWidth, frameHeight).state ===
    "OUT_OF_FRAME_VIOLATION"
  ) {
    return null;
  }

  return candidateBox;
}

function computeLandmarkBoxIoU(a: LandmarkBox, b: LandmarkBox): number {
  const xA = Math.max(a.minX, b.minX);
  const yA = Math.max(a.minY, b.minY);
  const xB = Math.min(a.maxX, b.maxX);
  const yB = Math.min(a.maxY, b.maxY);
  const interW = Math.max(0, xB - xA);
  const interH = Math.max(0, yB - yA);
  const interArea = interW * interH;
  if (interArea <= 0) return 0;
  const unionArea = a.area + b.area - interArea;
  return unionArea > 0 ? interArea / unionArea : 0;
}

export interface ValidFaceCandidate {
  box: LandmarkBox;
}

/**
 * Filters detected human face boxes into distinct valid faces:
 * - Rejects zero/negative-size boxes (`width > 0 && height > 0`).
 * - Accepts secondary faces strictly when area >= 15% of primary face area (blocks wall posters/photos).
 * - Rejects duplicate overlapping boxes with IoU > 0.45.
 */
export function filterDistinctValidFaces<T extends ValidFaceCandidate>(
  candidates: T[]
): T[] {
  const valid = candidates.filter(
    (c) =>
      c.box.maxX > c.box.minX &&
      c.box.maxY > c.box.minY &&
      c.box.area > 0
  );
  if (valid.length === 0) return [];

  const sorted = valid.slice().sort((a, b) => b.box.area - a.box.area);
  const primary = sorted[0]!;
  const primaryArea = Math.max(1e-5, primary.box.area);

  const distinct: T[] = [primary];
  for (let i = 1; i < sorted.length; i += 1) {
    const candidate = sorted[i]!;
    const meetsArea = candidate.box.area >= primaryArea * MULTI_FACE_MIN_AREA_RATIO;
    if (!meetsArea) {
      continue;
    }
    const isDuplicate = distinct.some(
      (accepted) =>
        computeLandmarkBoxIoU(accepted.box, candidate.box) >
        MULTI_FACE_DUPLICATE_IOU_THRESHOLD
    );
    if (isDuplicate) {
      continue;
    }
    distinct.push(candidate);
  }
  return distinct;
}

let reusableDetectCanvas: HTMLCanvasElement | null = null;
let reusableVerifyCanvas: HTMLCanvasElement | null = null;
const MAX_DETECT_WIDTH_PX = 320;
const MAX_VERIFY_WIDTH_PX = 480;

let lastLandmarkerVideoTs = 0;

function runLandmarkerPass(
  landmarker: FaceLandmarker,
  source: HTMLVideoElement | HTMLCanvasElement,
  timestampMs: number
) {
  if (landmarkerRunningMode === "IMAGE") {
    return landmarker.detect(source);
  }
  const safeTs = Math.max(lastLandmarkerVideoTs + 1, Math.round(timestampMs));
  lastLandmarkerVideoTs = safeTs;
  return landmarker.detectForVideo(source, safeTs);
}

export interface AnalyzeHeadAndGazeOptions {
  boostedLighting?: boolean;
}

export function analyzeHeadAndGaze(
  landmarker: FaceLandmarker,
  video: HTMLVideoElement,
  timestampMs: number,
  baseline?: HeadPoseBaseline | null,
  prevFaceCenter?: { x: number; y: number } | null,
  emaState?: HeadPoseEmaState | null,
  options?: AnalyzeHeadAndGazeOptions
): GazeTelemetry {
  if (
    video.readyState < 2 ||
    video.videoWidth <= 0 ||
    video.videoHeight <= 0 ||
    video.paused ||
    video.ended
  ) {
    return {
      faceCount: 0,
      rawFaceCount: 0,
      significantFaceCount: 0,
      status: "ok",
      violationCode: null,
      reason: "Waiting for camera frame",
      noseRatio: 0.5,
      yawOffset: 0,
      headPoseDirection: null,
    };
  }

  const boostedLighting = Boolean(options?.boostedLighting);

  // Downscale larger video frames onto a reusable <=320px offscreen canvas so mobile stays fast
  let sourceFrame: HTMLVideoElement | HTMLCanvasElement = video;
  let frameW = video.videoWidth;
  let frameH = video.videoHeight;
  if (
    typeof document !== "undefined" &&
    video.videoWidth > MAX_DETECT_WIDTH_PX
  ) {
    const scale = MAX_DETECT_WIDTH_PX / video.videoWidth;
    const targetW = MAX_DETECT_WIDTH_PX;
    const targetH = Math.max(120, Math.round(video.videoHeight * scale));
    if (!reusableDetectCanvas) {
      reusableDetectCanvas = document.createElement("canvas");
    }
    if (reusableDetectCanvas.width !== targetW) {
      reusableDetectCanvas.width = targetW;
    }
    if (reusableDetectCanvas.height !== targetH) {
      reusableDetectCanvas.height = targetH;
    }
    const ctx = reusableDetectCanvas.getContext("2d");
    if (ctx) {
      ctx.drawImage(video, 0, 0, targetW, targetH);
      sourceFrame = reusableDetectCanvas;
      frameW = targetW;
      frameH = targetH;
    }
  }

  const inferStart =
    typeof performance !== "undefined" ? performance.now() : Date.now();
  let result = runLandmarkerPass(landmarker, sourceFrame, timestampMs);

  // Secondary higher-sensitivity verification pass ONLY when primary pass reports 0 faces:
  // Re-checks a higher-resolution brightness/contrast-normalized frame (boosted further in
  // dim or strongly backlit rooms) before counting a miss, eliminating false misses from
  // glasses, ceiling-bulb glare, dim rooms, or slight downward mobile reading.
  if (
    (!result.faceLandmarks || result.faceLandmarks.length === 0) &&
    typeof document !== "undefined"
  ) {
    try {
      const verifyScale = Math.min(1, MAX_VERIFY_WIDTH_PX / Math.max(1, video.videoWidth));
      const verifyW = Math.max(160, Math.round(video.videoWidth * verifyScale));
      const verifyH = Math.max(120, Math.round(video.videoHeight * verifyScale));
      if (!reusableVerifyCanvas) {
        reusableVerifyCanvas = document.createElement("canvas");
      }
      if (reusableVerifyCanvas.width !== verifyW) {
        reusableVerifyCanvas.width = verifyW;
      }
      if (reusableVerifyCanvas.height !== verifyH) {
        reusableVerifyCanvas.height = verifyH;
      }
      const vCtx = reusableVerifyCanvas.getContext("2d");
      if (vCtx) {
        vCtx.save();
        if ("filter" in vCtx) {
          vCtx.filter = boostedLighting
            ? "brightness(1.38) contrast(1.28)"
            : "brightness(1.22) contrast(1.16)";
        }
        vCtx.drawImage(video, 0, 0, verifyW, verifyH);
        vCtx.restore();
        const verifyTs = timestampMs + 1;
        const secondary = runLandmarkerPass(
          landmarker,
          reusableVerifyCanvas,
          verifyTs
        );
        if (secondary.faceLandmarks && secondary.faceLandmarks.length > 0) {
          result = secondary;
          frameW = verifyW;
          frameH = verifyH;
        } else if (boostedLighting && sourceFrame !== video) {
          // Final boosted sensitivity fallback directly on native video frame in dim/backlit scenes
          const direct = runLandmarkerPass(landmarker, video, timestampMs + 2);
          if (direct.faceLandmarks && direct.faceLandmarks.length > 0) {
            result = direct;
            frameW = video.videoWidth;
            frameH = video.videoHeight;
          }
        }
      }
    } catch {
      // Non-fatal: keep primary pass result
    }
  }

  const inferEnd =
    typeof performance !== "undefined" ? performance.now() : Date.now();
  const inferenceDurationMs = Math.max(0, Math.round(inferEnd - inferStart));

  const allLandmarks = result.faceLandmarks ?? [];
  const allMatrixes = result.facialTransformationMatrixes ?? [];
  const rawFaceCount = allLandmarks.length;

  if (rawFaceCount === 0) {
    if (emaState) {
      emaState.initialized = false;
    }
    return {
      faceCount: 0,
      rawFaceCount: 0,
      significantFaceCount: 0,
      status: "no_face",
      violationCode: "FACE_MISSING",
      reason: "No face visible in camera frame",
      noseRatio: 0.5,
      yawOffset: 0,
      headPoseDirection: null,
      inferenceDurationMs,
    };
  }

  const candidatesWithBox: Array<{
    landmarks: NormalizedLandmark[];
    matrixData: number[] | Float32Array | null;
    box: LandmarkBox;
  }> = [];

  for (let i = 0; i < allLandmarks.length; i += 1) {
    const lm = allLandmarks[i];
    if (!lm) continue;
    const box = computeValidatedHumanLandmarkBox(lm, frameW, frameH);
    if (!box) continue;
    const mat = allMatrixes[i]?.data ?? null;
    candidatesWithBox.push({
      landmarks: lm,
      matrixData: mat,
      box,
    });
  }

  if (candidatesWithBox.length === 0) {
    if (emaState) {
      emaState.initialized = false;
    }
    return {
      faceCount: 0,
      rawFaceCount,
      significantFaceCount: 0,
      status: "no_face",
      violationCode: "FACE_MISSING",
      reason: "No valid face landmarks in camera frame",
      noseRatio: 0.5,
      yawOffset: 0,
      headPoseDirection: null,
      inferenceDurationMs,
    };
  }

  candidatesWithBox.sort((a, b) => b.box.area - a.box.area);

  const primary = candidatesWithBox[0]!;
  const distinctValidFaces = filterDistinctValidFaces(candidatesWithBox);
  const significantFaceCount = distinctValidFaces.length;
  const primaryFaceBox: FaceFrameBounds = {
    minX: primary.box.minX,
    minY: primary.box.minY,
    maxX: primary.box.maxX,
    maxY: primary.box.maxY,
  };
  const primaryFraming = evaluateFaceFraming(primaryFaceBox, frameW, frameH);

  return {
    ...evaluateLandmarksForFrame(
      primary.landmarks,
      frameW,
      frameH,
      primary.matrixData,
      baseline,
      prevFaceCenter,
      emaState
    ),
    faceCount: significantFaceCount,
    rawFaceCount,
    significantFaceCount,
    primaryLandmarks: primary.landmarks,
    primaryFaceBox,
    framing: primaryFraming,
    inferenceDurationMs,
  };
}
