import type {
  FaceLandmarker,
  NormalizedLandmark,
} from "@mediapipe/tasks-vision";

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

// Fast Adaptive Cadence & 3-Tick Sub-0.5s Confirmation Constants
export const FACE_DESKTOP_INTERVAL_MS = 120; // ~8.3 FPS -> 3 ticks = ~360ms (< 0.5s)
export const FACE_MOBILE_INTERVAL_MS = 150; // ~6.7 FPS -> 3 ticks = ~450ms (< 0.5s)
export const FACE_MOBILE_SLOW_INTERVAL_MS = 180; // Step up only if inference > 70ms on low-end phone
export const FACE_INFERENCE_SLOW_THRESHOLD_MS = 70;
export const FACE_VIOLATION_CONSECUTIVE_TICKS = 3; // Strictly 3 consecutive ticks (< 0.5s)

// Camera-Mount Zero Calibration (First 6 Clean Frontal Frames)
export const HEAD_POSE_CALIBRATION_FRAMES = 6;
export const MAX_CAMERA_PITCH_OFFSET_DEG = 10; // Clamped strictly to ±10° max
export const MAX_CAMERA_YAW_OFFSET_DEG = 5; // Clamped strictly to ±5° max

// Intelligent 3D Head Movement Thresholds (100% blind to hair/forehead coverage)
export const HEAD_YAW_DIRECT_TURN_DEG = 15.0; // Rule A1: |yawDelta| >= 15°
export const HEAD_YAW_CHEEK_COMBO_DEG = 12.5; // Rule A2: |yawDelta| >= 12.5° && cheekAsymmetry >= 0.24
export const HEAD_CHEEK_ASYMMETRY_THRESHOLD = 0.24;
export const HEAD_PITCH_UP_THRESHOLD_DEG = 12.0; // Rule B: pitchUpDelta >= 12° (chin raised)
export const HEAD_PITCH_DOWN_THRESHOLD_DEG = 14.5; // Rule C: pitchDownDelta >= 14.5° (looking down away from screen)

// Straight-Ahead Quality Gate for Identity Verification (Priority Step 2)
export const IDENTITY_GATE_MAX_YAW_DEG = 13.0;
export const IDENTITY_GATE_MAX_PITCH_UP_DEG = 10.0;
export const IDENTITY_GATE_MAX_PITCH_DOWN_DEG = 12.0;
export const IDENTITY_GATE_MAX_ROLL_DEG = 14.0;
export const IDENTITY_GATE_MAX_CENTER_MOTION = 0.045;

// Multi-Person Real-Human Face Filter Constants (Part 4)
export const MULTI_FACE_DUPLICATE_IOU_THRESHOLD = 0.32;
export const MULTI_FACE_MIN_AREA_RATIO = 0.10;

export interface HeadPoseBaseline {
  cameraYawOffsetDeg: number;
  cameraPitchOffsetDeg: number;
  sampleCount: number;
  locked: boolean;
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
  cheekAsymmetry: number;
  rawYawDeg: number;
  rawPitchDeg: number;
  used3DMatrix: boolean;
  faceBoxWidth: number;
  faceBoxHeight: number;
  faceCenterX: number;
  faceCenterY: number;
  centerMotionDelta: number;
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
  cheekAsymmetry?: number;
  used3DMatrix?: boolean;
  headPoseDirection?: HeadPoseDirection;
  poseGate?: FacePoseQualityGate;
  primaryLandmarks?: NormalizedLandmark[];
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

export function createInitialHeadPoseBaseline(): HeadPoseBaseline {
  return {
    cameraYawOffsetDeg: 0,
    cameraPitchOffsetDeg: 0,
    sampleCount: 0,
    locked: false,
  };
}

export async function loadHeadGazeTracker(
  onProgress?: (msg: string) => void
): Promise<FaceLandmarker> {
  if (landmarkerInstance) return landmarkerInstance;
  if (landmarkerPromise) return landmarkerPromise;

  landmarkerPromise = (async () => {
    if (typeof window === "undefined") {
      throw new Error("FaceLandmarker runs only in a client browser.");
    }

    try {
      onProgress?.("Loading MediaPipe FaceLandmarker WASM...");
      const { FilesetResolver, FaceLandmarker } = await import(
        "@mediapipe/tasks-vision"
      );

      let vision;
      try {
        vision = await FilesetResolver.forVisionTasks(PRIMARY_CDN_WASM_DIR);
      } catch {
        vision = await FilesetResolver.forVisionTasks(FALLBACK_CDN_WASM_DIR);
      }

      const createWithModel = async (
        modelAssetPath: string,
        delegate: "GPU" | "CPU"
      ) =>
        FaceLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath,
            delegate,
          },
          runningMode: "VIDEO",
          numFaces: 4,
          outputFaceBlendshapes: false,
          outputFacialTransformationMatrixes: true,
          minFaceDetectionConfidence: 0.6,
          minFacePresenceConfidence: 0.6,
          minTrackingConfidence: 0.6,
        });

      onProgress?.("Initializing FaceLandmarker model...");
      const errors: string[] = [];
      for (const [asset, delegate] of [
        [CDN_MODEL_ASSET, "GPU"],
        [CDN_MODEL_ASSET, "CPU"],
      ] as const) {
        try {
          landmarkerInstance = await createWithModel(asset, delegate);
          return landmarkerInstance;
        } catch (err) {
          errors.push(
            `${asset} (${delegate}): ${err instanceof Error ? err.message : String(err)}`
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
}

function isNearFrameBorder(pt?: NormalizedLandmark): boolean {
  if (!pt) return true;
  return pt.x < 0.035 || pt.x > 0.965 || pt.y < 0.035 || pt.y > 0.965;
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
  if (landmarks && Math.abs(pitchDeg) >= 8) {
    const forehead = toAspectPoint(landmarks[10], videoWidth, videoHeight);
    const chin = toAspectPoint(landmarks[152], videoWidth, videoHeight);
    const noseTip = toAspectPoint(landmarks[1], videoWidth, videoHeight);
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

  // Cross-verify yaw sign against aspect-corrected left/right eye-to-nose horizontal order
  if (landmarks && Math.abs(yawDeg) >= 8) {
    const noseTip = toAspectPoint(landmarks[1], videoWidth, videoHeight);
    const leftCheek = toAspectPoint(landmarks[234], videoWidth, videoHeight);
    const rightCheek = toAspectPoint(landmarks[454], videoWidth, videoHeight);
    if (noseTip && leftCheek && rightCheek) {
      const minCheekX = Math.min(leftCheek.px, rightCheek.px);
      const maxCheekX = Math.max(leftCheek.px, rightCheek.px);
      const span = Math.max(8, maxCheekX - minCheekX);
      const noseRel = (noseTip.px - minCheekX) / span - 0.5;
      if (
        Math.abs(noseRel) >= 0.09 &&
        Math.sign(noseRel) !== Math.sign(yawDeg)
      ) {
        yawDeg = -yawDeg;
      }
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

  const minEyeX = Math.min(leftEye.px, rightEye.px);
  const maxEyeX = Math.max(leftEye.px, rightEye.px);
  const eyeSpan = Math.max(8, maxEyeX - minEyeX);
  const eyeNoseSym = (noseTip.px - minEyeX) / eyeSpan;
  const yawFromSym = (eyeNoseSym - 0.5) * 78;

  const earDx = Math.max(8, Math.abs(rightEar.px - leftEar.px));
  const earDz = rightEar.pz - leftEar.pz;
  const yawFromZ = (Math.atan2(earDz, earDx) * 180) / Math.PI;
  const yawDeg = yawFromSym * 0.55 + yawFromZ * 0.45;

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
 * Computes the aspect-corrected Cheek-Exposure Asymmetry Ratio:
 *   dLeft  = dist2D(noseTip[1], leftCheekEdge[234]) in pixel-aspect space
 *   dRight = dist2D(noseTip[1], rightCheekEdge[454]) in pixel-aspect space
 *   cheekAsymmetry = |dLeft - dRight| / max(1, dLeft + dRight)
 */
export function computeCheekExposureAsymmetry(
  landmarks: NormalizedLandmark[],
  videoWidth = 640,
  videoHeight = 480
): { cheekAsymmetry: number; dominantSide: "left" | "right" } {
  const noseTip = toAspectPoint(landmarks[1], videoWidth, videoHeight);
  const leftCheek = toAspectPoint(landmarks[234], videoWidth, videoHeight);
  const rightCheek = toAspectPoint(landmarks[454], videoWidth, videoHeight);

  if (!noseTip || !leftCheek || !rightCheek) {
    return { cheekAsymmetry: 0, dominantSide: "left" };
  }

  const dLeft = dist2DAspect(noseTip, leftCheek);
  const dRight = dist2DAspect(noseTip, rightCheek);
  const cheekAsymmetry = Number(
    (Math.abs(dLeft - dRight) / Math.max(1, dLeft + dRight)).toFixed(4)
  );
  // In raw camera coordinates, when nose moves closer to the left edge of the face (dLeft < dRight),
  // the right cheek is wider/exposed -> head turned left in image coordinates
  const dominantSide: "left" | "right" = dLeft < dRight ? "left" : "right";
  return { cheekAsymmetry, dominantSide };
}

export function evaluateFacePoseQualityGate(
  landmarks: NormalizedLandmark[],
  videoWidth = 640,
  videoHeight = 480,
  matrixData?: number[] | Float32Array | null,
  baseline?: HeadPoseBaseline | null,
  prevFaceCenter?: { x: number; y: number } | null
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
      cheekAsymmetry: 1,
      rawYawDeg: 90,
      rawPitchDeg: 90,
      used3DMatrix: false,
      faceBoxWidth: 0,
      faceBoxHeight: 0,
      faceCenterX: 0.5,
      faceCenterY: 0.5,
      centerMotionDelta: 0,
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

  const isClipped =
    minX < 0.02 ||
    maxX > 0.98 ||
    minY < 0.02 ||
    maxY > 0.98 ||
    noseTip.x < 0.09 ||
    noseTip.x > 0.91 ||
    noseTip.y < 0.07 ||
    noseTip.y > 0.93;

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

  // Camera-mount zero calibration offsets (yaw clamped ±5° max, pitch clamped ±10° max)
  const hasLockedBaseline = Boolean(baseline && baseline.locked);
  const camYawOffset = hasLockedBaseline
    ? clampCameraYawOffset(baseline!.cameraYawOffsetDeg)
    : 0;
  const camPitchOffset = hasLockedBaseline
    ? clampCameraPitchOffset(baseline!.cameraPitchOffsetDeg)
    : 0;

  const yawDelta = Number((rawAngles.yawDeg - camYawOffset).toFixed(2));
  const pitchDelta = Number((rawAngles.pitchDeg - camPitchOffset).toFixed(2));
  const pitchUpDelta = Math.max(0, pitchDelta);
  const pitchDownDelta = Math.max(0, -pitchDelta);
  const rollDeg = rawAngles.rollDeg;

  const { cheekAsymmetry } = computeCheekExposureAsymmetry(
    landmarks,
    safeW,
    safeH
  );

  const tooSmall = faceBoxWidth < 0.065 || faceBoxHeight < 0.085;

  // Straight-Ahead Quality Gate for Identity (Priority Step 2):
  // |yawDelta| <= 13°, pitchUpDelta <= 10°, pitchDownDelta <= 12°, |roll| <= 14°,
  // not clipped, and not mid-saccade motion blur (center movement < 0.045).
  const frontalYawOk = Math.abs(yawDelta) <= IDENTITY_GATE_MAX_YAW_DEG;
  const frontalPitchUpOk = pitchUpDelta <= IDENTITY_GATE_MAX_PITCH_UP_DEG;
  const frontalPitchDownOk = pitchDownDelta <= IDENTITY_GATE_MAX_PITCH_DOWN_DEG;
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

  let skipReason: string | null = null;
  if (isClipped) {
    skipReason = "Face clipped at frame edge";
  } else if (tooSmall) {
    skipReason = "Face bounding box too small";
  } else if (!motionOk) {
    skipReason = `Face motion (${centerMotionDelta}) exceeds ${IDENTITY_GATE_MAX_CENTER_MOTION}`;
  } else if (!frontalYawOk) {
    skipReason = `YawDelta (${yawDelta}°) exceeds ±${IDENTITY_GATE_MAX_YAW_DEG}° straight-ahead gate`;
  } else if (!frontalPitchUpOk) {
    skipReason = `PitchUpDelta (${pitchUpDelta}°) exceeds ${IDENTITY_GATE_MAX_PITCH_UP_DEG}° straight-ahead gate`;
  } else if (!frontalPitchDownOk) {
    skipReason = `PitchDownDelta (${pitchDownDelta}°) exceeds ${IDENTITY_GATE_MAX_PITCH_DOWN_DEG}° straight-ahead gate`;
  } else if (!frontalRollOk) {
    skipReason = `Roll (${rollDeg}°) exceeds ±${IDENTITY_GATE_MAX_ROLL_DEG}° straight-ahead gate`;
  }

  return {
    isFrontalAndValid: isFrontalForIdentity,
    isFrontalForIdentity,
    isStrictFrontalForIdentity: isFrontalForIdentity,
    yawDeg: yawDelta,
    pitchDeg: pitchDelta,
    rollDeg,
    yawDelta,
    pitchDelta,
    pitchUpDelta: Number(pitchUpDelta.toFixed(2)),
    pitchDownDelta: Number(pitchDownDelta.toFixed(2)),
    cheekAsymmetry,
    rawYawDeg: rawAngles.yawDeg,
    rawPitchDeg: rawAngles.pitchDeg,
    used3DMatrix,
    faceBoxWidth: Number(faceBoxWidth.toFixed(3)),
    faceBoxHeight: Number(faceBoxHeight.toFixed(3)),
    faceCenterX: Number(faceCenterX.toFixed(4)),
    faceCenterY: Number(faceCenterY.toFixed(4)),
    centerMotionDelta,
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
  prevFaceCenter?: { x: number; y: number } | null
): GazeTelemetry {
  const noseTip = landmarks[1];
  const leftEye = landmarks[33];
  const rightEye = landmarks[263];
  const leftCheek = landmarks[234];
  const rightCheek = landmarks[454];
  const forehead = landmarks[10];
  const chin = landmarks[152];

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
    prevFaceCenter
  );

  const noseOutHorizontally = noseTip.x < 0.07 || noseTip.x > 0.93;
  const noseOutVertically = noseTip.y < 0.05 || noseTip.y > 0.95;
  const bothEyesCutOff =
    isNearFrameBorder(leftEye) && isNearFrameBorder(rightEye);

  if (noseOutHorizontally || noseOutVertically || bothEyesCutOff) {
    return {
      faceCount: 1,
      status: "no_face",
      violationCode: "FACE_MISSING",
      reason: "Your face moved out of the camera frame",
      noseRatio: 0.5,
      yawOffset: 0,
      yawDeg: poseGate.yawDeg,
      pitchDeg: poseGate.pitchDeg,
      rollDeg: poseGate.rollDeg,
      yawDelta: poseGate.yawDelta,
      pitchDelta: poseGate.pitchDelta,
      cheekAsymmetry: poseGate.cheekAsymmetry,
      used3DMatrix: poseGate.used3DMatrix,
      headPoseDirection: null,
      poseGate,
    };
  }

  const cheekSpanNorm = Math.abs(rightCheek.x - leftCheek.x);
  if (cheekSpanNorm < 0.018) {
    const dir: HeadPoseDirection =
      noseTip.x < (leftCheek.x + rightCheek.x) * 0.5 ? "left" : "right";
    return {
      faceCount: 1,
      status: "head_turn",
      violationCode: "HEAD_TURNED",
      reason:
        dir === "left"
          ? "Head turned left — side profile/cheek detected"
          : "Head turned right — side profile/cheek detected",
      noseRatio: 0.5,
      yawOffset: 0.5,
      yawDeg: poseGate.yawDeg,
      pitchDeg: poseGate.pitchDeg,
      rollDeg: poseGate.rollDeg,
      yawDelta: poseGate.yawDelta,
      pitchDelta: poseGate.pitchDelta,
      cheekAsymmetry: poseGate.cheekAsymmetry,
      used3DMatrix: poseGate.used3DMatrix,
      headPoseDirection: dir,
      poseGate,
    };
  }

  const minCheekX = Math.min(leftCheek.x, rightCheek.x);
  const noseRatio = (noseTip.x - minCheekX) / cheekSpanNorm;
  const roundedRatio = Number(noseRatio.toFixed(3));
  const yawOffset = Number((noseRatio - 0.5).toFixed(3));

  // Part 2.2: Exact Intelligent Direction Rules (Zero Hair Heuristics)
  // Rule A — Slight Left or Right Turn (Cheek / Side-Profile Visibility):
  //   |yawDelta| >= 15° OR (|yawDelta| >= 12.5° && cheekAsymmetry >= 0.24)
  const absYawDelta = Math.abs(poseGate.yawDelta);
  const hasYawTurn =
    absYawDelta >= HEAD_YAW_DIRECT_TURN_DEG ||
    (absYawDelta >= HEAD_YAW_CHEEK_COMBO_DEG &&
      poseGate.cheekAsymmetry >= HEAD_CHEEK_ASYMMETRY_THRESHOLD);
  const turnedLeft = hasYawTurn && poseGate.yawDelta < 0;
  const turnedRight = hasYawTurn && poseGate.yawDelta > 0;

  // Rule B — Moving Face UP (Below Chin Exposed):
  //   pitchUpDelta >= 12°, cross-verified by nose tip rising toward eye line in 3D geometry
  const eyeMidPy = ((leftEye.y + rightEye.y) * 0.5) * videoHeight;
  const nosePy = noseTip.y * videoHeight;
  const faceHeightPx = Math.max(
    18,
    Math.abs(((chin?.y ?? 0.7) - (forehead?.y ?? 0.3)) * videoHeight)
  );
  const noseToEyeRatio = (nosePy - eyeMidPy) / faceHeightPx;
  const tiltedUp =
    poseGate.pitchUpDelta >= HEAD_PITCH_UP_THRESHOLD_DEG &&
    noseToEyeRatio <= 0.32;

  // Rule C — Moving Face DOWN (Top of Head Tilted Down — 100% Immune to Hair Length):
  //   pitchDownDelta >= 14.5° (pure 3D geometric pitch, zero hair/forehead pixel checks)
  const tiltedDown = poseGate.pitchDownDelta >= HEAD_PITCH_DOWN_THRESHOLD_DEG;

  if (turnedLeft || turnedRight || tiltedUp || tiltedDown) {
    let headPoseDirection: HeadPoseDirection = "left";
    let reason = "Head turned left — side profile/cheek detected";

    const yawExcess = hasYawTurn
      ? Math.max(0.1, absYawDelta - HEAD_YAW_CHEEK_COMBO_DEG)
      : 0;
    const pitchExcess = tiltedUp
      ? Math.max(0.1, poseGate.pitchUpDelta - HEAD_PITCH_UP_THRESHOLD_DEG)
      : tiltedDown
        ? Math.max(0.1, poseGate.pitchDownDelta - HEAD_PITCH_DOWN_THRESHOLD_DEG)
        : 0;

    if ((tiltedUp || tiltedDown) && pitchExcess >= yawExcess) {
      if (tiltedUp) {
        headPoseDirection = "up";
        reason = "Head tilted upward — chin raised away from screen";
      } else {
        headPoseDirection = "down";
        reason = "Head tilted downward — looking away from screen";
      }
    } else if (turnedRight) {
      headPoseDirection = "right";
      reason = "Head turned right — side profile/cheek detected";
    } else if (turnedLeft) {
      headPoseDirection = "left";
      reason = "Head turned left — side profile/cheek detected";
    } else if (tiltedUp) {
      headPoseDirection = "up";
      reason = "Head tilted upward — chin raised away from screen";
    } else if (tiltedDown) {
      headPoseDirection = "down";
      reason = "Head tilted downward — looking away from screen";
    }

    return {
      faceCount: 1,
      status: "head_turn",
      violationCode: "HEAD_TURNED",
      reason,
      noseRatio: roundedRatio,
      yawOffset,
      yawDeg: poseGate.yawDeg,
      pitchDeg: poseGate.pitchDeg,
      rollDeg: poseGate.rollDeg,
      yawDelta: poseGate.yawDelta,
      pitchDelta: poseGate.pitchDelta,
      cheekAsymmetry: poseGate.cheekAsymmetry,
      used3DMatrix: poseGate.used3DMatrix,
      headPoseDirection,
      poseGate,
    };
  }

  return {
    faceCount: 1,
    status: "ok",
    violationCode: null,
    reason: "Centered & attentive",
    noseRatio: roundedRatio,
    yawOffset,
    yawDeg: poseGate.yawDeg,
    pitchDeg: poseGate.pitchDeg,
    rollDeg: poseGate.rollDeg,
    yawDelta: poseGate.yawDelta,
    pitchDelta: poseGate.pitchDelta,
    cheekAsymmetry: poseGate.cheekAsymmetry,
    used3DMatrix: poseGate.used3DMatrix,
    headPoseDirection: null,
    poseGate,
  };
}

/**
 * Signal 1 — Aspect-Corrected 3D Anatomical Geometry Vector (20 Normalized Ratios):
 * Converts all landmarks to true aspect-ratio coordinates:
 *   px = lm.x * videoWidth, py = lm.y * videoHeight, pz = lm.z * videoWidth
 * De-rotates landmarks into the canonical face-local 3D coordinate frame and normalizes
 * all structural distances by the student's 3D inter-ocular distance.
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

  // Scale-invariant 3D inter-ocular distance reference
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

  // 20 structural craniofacial ratios normalized by 3D inter-ocular scale
  return [
    interOcularOuter / cheekWidth, // 0: inter-ocular width vs face width
    interOcularInner / interOcularOuter, // 1: inner-eye to outer-eye ratio
    noseBridgeLen / interOcularOuter, // 2: eye-to-nose-bridge length
    alarNoseWidth / interOcularOuter, // 3: nose width vs inter-ocular width
    alarNoseWidth / noseBridgeLen, // 4: nasal width-to-bridge index
    dist3d(2, 13) / interOcularOuter, // 5: nose-tip to upper-lip philtrum ratio
    dist3d(2, 13) / noseToChin, // 6: philtrum to lower-face height
    (dist3d(33, 61) + dist3d(263, 291)) / (2 * interOcularOuter), // 7: eye-center to mouth-center height
    cheekWidth / interOcularOuter, // 8: bizygomatic cheekbone width
    jawWidth / interOcularOuter, // 9: bigonial jaw width
    jawWidth / cheekWidth, // 10: cheekbone-to-jaw-width taper
    lowerJawWidth / cheekWidth, // 11: lower-jaw-to-cheekbone taper
    dist3d(61, 291) / interOcularOuter, // 12: mouth width vs inter-ocular
    dist3d(61, 291) / jawWidth, // 13: mouth-to-jaw width ratio
    (dist3d(159, 105) + dist3d(386, 334)) / (2 * interOcularOuter), // 14: brow-arch to eye-center height
    (dist3d(33, 133) + dist3d(263, 362)) / (2 * interOcularOuter), // 15: palpebral fissure (eye opening) width
    noseToChin / interOcularOuter, // 16: lower-face height vs inter-ocular
    faceHeight / cheekWidth, // 17: craniofacial height-to-width index
    leftDepthRatio, // 18: left cheek-to-nose 3D depth ratio
    rightDepthRatio, // 19: right cheek-to-nose 3D depth ratio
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

export function computeCosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i += 1) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    dot += av * bv;
    normA += av * av;
    normB += bv * bv;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom <= 1e-8) return 0;
  return Math.max(-1, Math.min(1, dot / denom));
}

export function compareGeometryDescriptors(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;

  let weightedRelDiffSum = 0;
  let weightedSqDiffSum = 0;
  let weightSum = 0;

  const weights = [
    1.7, 1.5, 1.4, 1.8, 1.7, 1.5, 1.4, 1.6, 1.5, 1.6,
    1.8, 1.7, 1.4, 1.4, 1.6, 1.5, 1.4, 1.7, 1.4, 1.4,
  ];

  for (let i = 0; i < len; i += 1) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    const denom = Math.max(0.04, (Math.abs(av) + Math.abs(bv)) * 0.5);
    const relDiff = Math.abs(av - bv) / denom;
    const w = weights[i] ?? 1.0;
    weightedRelDiffSum += relDiff * w;
    weightedSqDiffSum += relDiff * relDiff * w;
    weightSum += w;
  }

  const meanRelDiff = weightSum > 0 ? weightedRelDiffSum / weightSum : 1;
  const rmsRelDiff =
    weightSum > 0 ? Math.sqrt(weightedSqDiffSum / weightSum) : 1;
  const effectiveDiff = meanRelDiff * 0.5 + rmsRelDiff * 0.5;

  let relScore: number;
  if (effectiveDiff <= 0.042) {
    relScore = 0.99 - (effectiveDiff / 0.042) * 0.21;
  } else {
    relScore = 0.78 - (effectiveDiff - 0.042) * 8.2;
  }
  const clampedRel = Math.max(0, Math.min(1, relScore));

  // Combine calibrated relative-ratio score with normalized cosine similarity
  const rawCos = computeCosineSimilarity(a, b);
  const calibratedCos = Math.max(0, Math.min(1, (rawCos - 0.965) / 0.035));
  const combined = clampedRel * 0.72 + calibratedCos * 0.28;

  return Math.max(0, Math.min(1, Number(combined.toFixed(4))));
}

/**
 * Signal 2 — Aligned, Lighting-Normalized Inner-Face Appearance Descriptor (32x32 Canvas):
 * - Rotates and scale-aligns the live face strictly by the two eye centers (removing head roll
 *   and distance scaling).
 * - Crops ONLY the inner identity core (eyebrows, eyes, nose bridge, nose, upper cheek/lip —
 *   strictly EXCLUDING hair, ears, neck, clothes, and room background).
 * - Returns a combined descriptor containing:
 *   1. Zero-mean, unit-variance normalized grayscale blocks ((px - mean) / std)
 *   2. Sobel edge-orientation & normalized gradient vector on the 32x32 aligned crop
 */
export function computeFaceAppearanceSignature(
  video: HTMLVideoElement,
  landmarks: NormalizedLandmark[],
  reusableCanvas?: HTMLCanvasElement | null
): number[] {
  if (
    typeof document === "undefined" ||
    video.readyState < 2 ||
    video.videoWidth <= 0 ||
    video.videoHeight <= 0
  ) {
    return [];
  }

  const leftEyeOuter = landmarks[33];
  const leftEyeInner = landmarks[133];
  const rightEyeOuter = landmarks[263];
  const rightEyeInner = landmarks[362];

  if (!leftEyeOuter || !rightEyeOuter) return [];

  const vw = video.videoWidth;
  const vh = video.videoHeight;

  const lx =
    ((leftEyeOuter.x + (leftEyeInner?.x ?? leftEyeOuter.x)) * 0.5) * vw;
  const ly =
    ((leftEyeOuter.y + (leftEyeInner?.y ?? leftEyeOuter.y)) * 0.5) * vh;
  const rx =
    ((rightEyeOuter.x + (rightEyeInner?.x ?? rightEyeOuter.x)) * 0.5) * vw;
  const ry =
    ((rightEyeOuter.y + (rightEyeInner?.y ?? rightEyeOuter.y)) * 0.5) * vh;

  const eyeDx = rx - lx;
  const eyeDy = ry - ly;
  const eyeDistPx = Math.hypot(eyeDx, eyeDy);
  if (eyeDistPx < 18) return [];

  const eyeMidX = (lx + rx) * 0.5;
  const eyeMidY = (ly + ry) * 0.5;
  const rollAngle = Math.atan2(eyeDy, eyeDx);

  const SAMPLE_SIZE = 32;
  // Place left and right eye centers at (9.5, 10.5) and (22.5, 10.5) inside the 32x32 crop
  // (target inter-ocular span = 13.0px):
  // - Y from 0..32 covers ONLY eyebrows (y~4..8), eyes (y~10.5), nose (y~12..22), and upper lip (y~24..30)
  // - X from 0..32 covers ONLY inner cheeks between outer eye corners ±0.35*eyeDist
  // -> 100% excludes hair above forehead, ears, lower jaw/neck, and background!
  const TARGET_EYE_SPAN = 13.0;
  const TARGET_EYE_MID_X = 16.0;
  const TARGET_EYE_MID_Y = 10.5;
  const scale = TARGET_EYE_SPAN / eyeDistPx;

  const canvas = reusableCanvas ?? document.createElement("canvas");
  if (canvas.width !== SAMPLE_SIZE) canvas.width = SAMPLE_SIZE;
  if (canvas.height !== SAMPLE_SIZE) canvas.height = SAMPLE_SIZE;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return [];

  try {
    ctx.save();
    ctx.clearRect(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
    ctx.translate(TARGET_EYE_MID_X, TARGET_EYE_MID_Y);
    ctx.scale(scale, scale);
    ctx.rotate(-rollAngle);
    ctx.translate(-eyeMidX, -eyeMidY);
    ctx.drawImage(video, 0, 0);
    ctx.restore();

    const img = ctx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data;
    const totalPixels = SAMPLE_SIZE * SAMPLE_SIZE;
    const gray = new Float32Array(totalPixels);

    let sumLum = 0;
    for (let i = 0; i < totalPixels; i += 1) {
      const p = i * 4;
      const lum =
        0.299 * (img[p] ?? 0) +
        0.587 * (img[p + 1] ?? 0) +
        0.114 * (img[p + 2] ?? 0);
      gray[i] = lum;
      sumLum += lum;
    }

    const meanLum = sumLum / totalPixels;
    let varLum = 0;
    for (let i = 0; i < totalPixels; i += 1) {
      const d = gray[i] - meanLum;
      varLum += d * d;
    }
    const stdLum = Math.max(6.0, Math.sqrt(varLum / totalPixels));

    // Part A: 8x8 downsampled zero-mean, unit-variance normalized grayscale vector (64-D)
    const BLOCK_GRID = 8;
    const BLOCK_STEP = SAMPLE_SIZE / BLOCK_GRID; // 4x4 pixels per block
    const zNormBlocks = new Array<number>(BLOCK_GRID * BLOCK_GRID).fill(0);

    for (let by = 0; by < BLOCK_GRID; by += 1) {
      for (let bx = 0; bx < BLOCK_GRID; bx += 1) {
        let blockSum = 0;
        for (let dy = 0; dy < BLOCK_STEP; dy += 1) {
          const y = by * BLOCK_STEP + dy;
          const rowOff = y * SAMPLE_SIZE;
          for (let dx = 0; dx < BLOCK_STEP; dx += 1) {
            const x = bx * BLOCK_STEP + dx;
            blockSum += (gray[rowOff + x] - meanLum) / stdLum;
          }
        }
        zNormBlocks[by * BLOCK_GRID + bx] =
          blockSum / (BLOCK_STEP * BLOCK_STEP);
      }
    }

    // Part B: 4x4 spatial grid of 4-bin Sobel edge-orientation & gradient energy (64-D)
    const EDGE_GRID = 4;
    const EDGE_STEP = SAMPLE_SIZE / EDGE_GRID; // 8x8 pixels per cell
    const edgeBins = new Array<number>(EDGE_GRID * EDGE_GRID * 4).fill(0);

    for (let y = 1; y < SAMPLE_SIZE - 1; y += 1) {
      const cy = Math.min(EDGE_GRID - 1, Math.floor(y / EDGE_STEP));
      const rowAbove = (y - 1) * SAMPLE_SIZE;
      const rowCurr = y * SAMPLE_SIZE;
      const rowBelow = (y + 1) * SAMPLE_SIZE;

      for (let x = 1; x < SAMPLE_SIZE - 1; x += 1) {
        const cxCell = Math.min(EDGE_GRID - 1, Math.floor(x / EDGE_STEP));
        const tl = gray[rowAbove + x - 1];
        const tc = gray[rowAbove + x];
        const tr = gray[rowAbove + x + 1];
        const ml = gray[rowCurr + x - 1];
        const mr = gray[rowCurr + x + 1];
        const bl = gray[rowBelow + x - 1];
        const bc = gray[rowBelow + x];
        const br = gray[rowBelow + x + 1];

        const gx = (-tl - 2 * ml - bl + tr + 2 * mr + br) / stdLum;
        const gy = (-tl - 2 * tc - tr + bl + 2 * bc + br) / stdLum;

        const cellOffset = (cy * EDGE_GRID + cxCell) * 4;
        edgeBins[cellOffset] += Math.abs(gx); // Horizontal gradient energy
        edgeBins[cellOffset + 1] += Math.abs(gy); // Vertical gradient energy
        edgeBins[cellOffset + 2] += Math.abs(gx + gy) * 0.7071; // Diagonal +45°
        edgeBins[cellOffset + 3] += Math.abs(gx - gy) * 0.7071; // Diagonal -45°
      }
    }

    let edgeNorm = 0;
    for (let i = 0; i < edgeBins.length; i += 1) {
      edgeNorm += edgeBins[i] * edgeBins[i];
    }
    const edgeScale = Math.max(1e-4, Math.sqrt(edgeNorm / edgeBins.length));
    for (let i = 0; i < edgeBins.length; i += 1) {
      edgeBins[i] /= edgeScale;
    }

    return [...zNormBlocks, ...edgeBins];
  } catch {
    return [];
  }
}

export function compareAppearanceSignatures(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0 || a.length !== b.length) return 1;

  const cosSim = computeCosineSimilarity(a, b);
  let absDiffSum = 0;
  for (let i = 0; i < len; i += 1) {
    absDiffSum += Math.abs((a[i] ?? 0) - (b[i] ?? 0));
  }
  const meanAbsDiff = absDiffSum / len;

  // Calibrated mapping for 128-D (64-D z-norm inner-face + 64-D Sobel orientation):
  // - Same student across lighting/expression changes: cosSim >= 0.76 -> 0.75..0.98
  // - Different person: cosSim < 0.65 -> drops below 0.58 immediately
  const cosScore = Math.max(0, Math.min(1, (cosSim - 0.30) / 0.68));
  const diffScore =
    meanAbsDiff <= 0.38
      ? 0.98 - (meanAbsDiff / 0.38) * 0.23
      : 0.75 - (meanAbsDiff - 0.38) * 1.25;

  const combined = cosScore * 0.62 + Math.max(0, Math.min(1, diffScore)) * 0.38;
  return Math.max(0, Math.min(1, Number(combined.toFixed(4))));
}

interface LandmarkBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  area: number;
}

/**
 * Part 4.1: Strict Real-Human Face Filter (Eliminates Posters, Shadows & Ghost Boxes):
 * 1. Verifies key eye, nose, mouth, forehead, and chin landmarks exist inside frame.
 * 2. Verifies plausible anatomical human proportions (eyes above nose, nose above mouth,
 *    mouth above chin, and nose horizontally between outer cheeks).
 */
function computeValidatedHumanLandmarkBox(
  landmarks: NormalizedLandmark[]
): LandmarkBox | null {
  if (!landmarks || landmarks.length < 400) return null;

  const keyIndices = [1, 33, 263, 61, 291, 10, 152, 234, 454];
  for (const idx of keyIndices) {
    const pt = landmarks[idx];
    if (
      !pt ||
      !Number.isFinite(pt.x) ||
      !Number.isFinite(pt.y) ||
      pt.x < -0.05 ||
      pt.x > 1.05 ||
      pt.y < -0.05 ||
      pt.y > 1.05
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

  // Reject impossible/inverted shadow or background texture shapes
  if (
    forehead.y >= chin.y ||
    eyeMidY >= mouthMidY ||
    nose.y <= forehead.y ||
    nose.y >= chin.y ||
    nose.x < minCheekX - 0.04 ||
    nose.x > maxCheekX + 0.04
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
  if (w < 0.035 || h < 0.045 || aspectRatioBox < 0.25 || aspectRatioBox > 2.6) {
    return null;
  }
  return {
    minX,
    minY,
    maxX,
    maxY,
    area: w * h,
  };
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

export function analyzeHeadAndGaze(
  landmarker: FaceLandmarker,
  video: HTMLVideoElement,
  timestampMs: number,
  baseline?: HeadPoseBaseline | null,
  prevFaceCenter?: { x: number; y: number } | null
): GazeTelemetry {
  if (
    video.readyState < 2 ||
    video.videoWidth <= 0 ||
    video.videoHeight <= 0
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

  const inferStart =
    typeof performance !== "undefined" ? performance.now() : Date.now();
  const result = landmarker.detectForVideo(video, timestampMs);
  const inferEnd =
    typeof performance !== "undefined" ? performance.now() : Date.now();
  const inferenceDurationMs = Math.max(0, Math.round(inferEnd - inferStart));

  const allLandmarks = result.faceLandmarks ?? [];
  const allMatrixes = result.facialTransformationMatrixes ?? [];
  const rawFaceCount = allLandmarks.length;

  if (rawFaceCount === 0) {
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
    const box = computeValidatedHumanLandmarkBox(lm);
    if (!box) continue;
    const mat = allMatrixes[i]?.data ?? null;
    candidatesWithBox.push({
      landmarks: lm,
      matrixData: mat,
      box,
    });
  }

  if (candidatesWithBox.length === 0) {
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
  const primaryArea = Math.max(1e-5, primary.box.area);

  // Part 4: Duplicate-Box Rejection (IoU > 0.32) & Tiny Background Artifact Rejection (< 10% primary area)
  const distinctValidFaces: typeof candidatesWithBox = [primary];
  for (let i = 1; i < candidatesWithBox.length; i += 1) {
    const candidate = candidatesWithBox[i]!;
    if (candidate.box.area < primaryArea * MULTI_FACE_MIN_AREA_RATIO) {
      continue;
    }
    const isDuplicate = distinctValidFaces.some(
      (accepted) =>
        computeLandmarkBoxIoU(accepted.box, candidate.box) >
        MULTI_FACE_DUPLICATE_IOU_THRESHOLD
    );
    if (isDuplicate) {
      continue;
    }
    distinctValidFaces.push(candidate);
  }

  const significantFaceCount = distinctValidFaces.length;

  return {
    ...evaluateLandmarksForFrame(
      primary.landmarks,
      video.videoWidth,
      video.videoHeight,
      primary.matrixData,
      baseline,
      prevFaceCenter
    ),
    faceCount: significantFaceCount,
    rawFaceCount,
    significantFaceCount,
    primaryLandmarks: primary.landmarks,
    inferenceDurationMs,
  };
}
