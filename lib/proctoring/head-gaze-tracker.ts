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

// Person-independent camera-mount offset calibration (strictly clamped to ±8° max)
export const MAX_CAMERA_MOUNT_OFFSET_DEG = 8;
export const HEAD_POSE_CALIBRATION_FRAMES = 4;

// Strict, person-independent 3D head rotation thresholds
export const HEAD_YAW_TURN_THRESHOLD_DEG = 24;
export const HEAD_PITCH_UP_THRESHOLD_DEG = 17;
export const HEAD_PITCH_DOWN_THRESHOLD_DEG = 20;

// Identity-First Frontal Angle Envelope (100% person-independent 3D angles)
export const IDENTITY_FRONTAL_MAX_YAW_DEG = 22;
export const IDENTITY_FRONTAL_MAX_PITCH_DEG = 20;
export const IDENTITY_FRONTAL_MAX_ROLL_DEG = 18;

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
  rawYawDeg: number;
  rawPitchDeg: number;
  used3DMatrix: boolean;
  faceBoxWidth: number;
  faceBoxHeight: number;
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
  used3DMatrix?: boolean;
  headPoseDirection?: HeadPoseDirection;
  poseGate?: FacePoseQualityGate;
  primaryLandmarks?: NormalizedLandmark[];
}

export function clampCameraMountOffset(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  return Number(
    Math.max(
      -MAX_CAMERA_MOUNT_OFFSET_DEG,
      Math.min(MAX_CAMERA_MOUNT_OFFSET_DEG, deg)
    ).toFixed(1)
  );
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
          numFaces: 3,
          outputFaceBlendshapes: false,
          outputFacialTransformationMatrixes: true,
          minFaceDetectionConfidence: 0.35,
          minFacePresenceConfidence: 0.35,
          minTrackingConfidence: 0.35,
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
  return pt.x < 0.04 || pt.x > 0.96 || pt.y < 0.04 || pt.y > 0.96;
}

/**
 * Extracts pure 3D Euler Yaw, Pitch, and Roll in degrees directly from MediaPipe's
 * 4x4 facialTransformationMatrixes[0].data (completely person-independent).
 *
 * Automatically detects row-major vs column-major memory layout from the translation
 * vector (tz in cm is always > 1.5 away from 0, while rotation entries are <= 1.05):
 * - yawDeg: negative = turned left, positive = turned right
 * - pitchDeg: positive (+) = face tilted UP (chin exposed),
 *             negative (-) = face tilted DOWN (top of head exposed)
 * - rollDeg: head tilt sideways
 */
export function extractEulerAnglesFromMatrix(
  matrixData?: number[] | Float32Array | null,
  landmarks?: NormalizedLandmark[] | null
): { yawDeg: number; pitchDeg: number; rollDeg: number } | null {
  if (!matrixData || matrixData.length < 16) return null;

  // Detect row-major ([r00,r01,r02,tx, r10,r11,r12,ty, r20,r21,r22,tz, 0,0,0,1])
  // vs column-major ([r00,r10,r20,0, r01,r11,r21,0, r02,r12,r22,0, tx,ty,tz,1]).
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

  // Orthonormal sanity guard: forward column norm should be ~1.0
  const forwardNorm = Math.hypot(r02, r12, r22);
  if (!Number.isFinite(forwardNorm) || forwardNorm < 0.5 || forwardNorm > 1.8) {
    return null;
  }

  const fx = r02 / forwardNorm;
  const fy = r12 / forwardNorm;
  const fz = r22 / forwardNorm;

  // MediaPipe canonical OpenGL camera has tz < 0 (+Y up): tilting face UP moves forward normal toward +Y (fy > 0).
  // If an OpenCV (+Y down, tz > 0) matrix is ever supplied, flip Y sign so UP is always positive.
  const yUpSign = tz > 1.5 ? -1 : 1;

  let yawDeg =
    (Math.atan2(fx, Math.max(1e-4, Math.hypot(fy, fz))) * 180) / Math.PI;
  let pitchDeg =
    (Math.atan2(fy * yUpSign, Math.max(1e-4, Math.hypot(fx, fz))) * 180) /
    Math.PI;
  const rollDeg =
    (Math.atan2(r10, Math.max(1e-4, Math.abs(r00))) * 180) / Math.PI;

  // Cross-verify pitch sign against unambiguous 3D nose-vs-ear & forehead-vs-chin Z direction
  // (when strongly tilted > 12°, guarantees + = UP and - = DOWN regardless of CSS mirror or coordinate convention)
  if (landmarks && Math.abs(pitchDeg) >= 12) {
    const forehead = landmarks[10];
    const chin = landmarks[152];
    if (forehead && chin) {
      const fhChinDy = Math.max(0.04, Math.abs(chin.y - forehead.y));
      // In MediaPipe landmarks (-Z is toward camera):
      // Tilting UP -> forehead moves back (+z), chin moves forward (-z) => (forehead.z - chin.z) > 0
      // Tilting DOWN -> forehead moves forward (-z), chin moves back (+z) => (forehead.z - chin.z) < 0
      const zTiltDeg =
        (Math.atan2((forehead.z ?? 0) - (chin.z ?? 0), fhChinDy) * 180) /
        Math.PI;
      if (
        Math.abs(zTiltDeg) >= 8 &&
        Math.sign(zTiltDeg) !== Math.sign(pitchDeg)
      ) {
        pitchDeg = -pitchDeg;
      }
    }
  }

  // Clamp extreme numerical outliers
  yawDeg = Math.max(-85, Math.min(85, yawDeg));
  pitchDeg = Math.max(-85, Math.min(85, pitchDeg));

  return {
    yawDeg: Number(yawDeg.toFixed(1)),
    pitchDeg: Number(pitchDeg.toFixed(1)),
    rollDeg: Number(Math.max(-85, Math.min(85, rollDeg)).toFixed(1)),
  };
}

/**
 * Pure person-independent 2D/3D landmark symmetry fallback used ONLY if
 * facialTransformationMatrixes is missing.
 * - Yaw: leftEye-to-nose vs rightEye-to-nose symmetry ratio
 * - Pitch: ear-midpoint Y vs nose-tip Y relative to face height + 3D forehead/chin Z angle
 */
function computePersonIndependentFallbackAngles(
  landmarks: NormalizedLandmark[],
  safeAspect: number
): { yawDeg: number; pitchDeg: number; rollDeg: number } {
  const noseTip = landmarks[1]!;
  const leftEye = landmarks[33]!;
  const rightEye = landmarks[263]!;
  const leftEar = landmarks[234]!;
  const rightEar = landmarks[454]!;
  const forehead = landmarks[10]!;
  const chin = landmarks[152]!;

  // Roll from eye-line angle
  const eyeDx = (rightEye.x - leftEye.x) * safeAspect;
  const eyeDy = rightEye.y - leftEye.y;
  const rollDeg =
    (Math.atan2(eyeDy, Math.max(1e-4, Math.abs(eyeDx))) * 180) / Math.PI;

  // Yaw from pure leftEye-to-nose vs rightEye-to-nose symmetry ratio
  const minEyeX = Math.min(leftEye.x, rightEye.x);
  const maxEyeX = Math.max(leftEye.x, rightEye.x);
  const eyeSpan = Math.max(0.02, maxEyeX - minEyeX);
  const eyeNoseSym = (noseTip.x - minEyeX) / eyeSpan; // 0.5 when centered
  const yawFromSym = (eyeNoseSym - 0.5) * 78;

  const earDx3D = (rightEar.x - leftEar.x) * safeAspect;
  const earDz3D = ((rightEar.z ?? 0) - (leftEar.z ?? 0)) * safeAspect;
  const yawFromZ =
    (Math.atan2(earDz3D, Math.max(0.02, Math.abs(earDx3D))) * 180) / Math.PI;
  const yawDeg = yawFromSym * 0.55 + yawFromZ * 0.45;

  // Pitch from ear-midpoint Y vs nose-tip Y relative to face height + forehead-vs-chin Z tilt
  const earMidY = (leftEar.y + rightEar.y) / 2;
  const faceHeight = Math.max(0.05, Math.abs(chin.y - forehead.y));
  // Neutral frontal face has nose tip slightly below ear-tragus midpoint (~0.07 * faceHeight)
  const earNoseRel = (earMidY - noseTip.y) / faceHeight + 0.07;
  const pitchFromEarNose = earNoseRel * 115;

  const fhChinDy = Math.max(0.03, Math.abs(chin.y - forehead.y));
  const fhChinDz = ((forehead.z ?? 0) - (chin.z ?? 0)) * safeAspect;
  const pitchFrom3D = (Math.atan2(fhChinDz, fhChinDy) * 180) / Math.PI;

  const pitchDeg = pitchFromEarNose * 0.45 + pitchFrom3D * 0.55;

  return {
    yawDeg: Number(Math.max(-85, Math.min(85, yawDeg)).toFixed(1)),
    pitchDeg: Number(Math.max(-85, Math.min(85, pitchDeg)).toFixed(1)),
    rollDeg: Number(Math.max(-85, Math.min(85, rollDeg)).toFixed(1)),
  };
}

export function evaluateFacePoseQualityGate(
  landmarks: NormalizedLandmark[],
  aspectRatio = 1.333,
  matrixData?: number[] | Float32Array | null,
  baseline?: HeadPoseBaseline | null
): FacePoseQualityGate {
  const safeAspect =
    Number.isFinite(aspectRatio) && aspectRatio > 0.3 && aspectRatio < 3.5
      ? aspectRatio
      : 1.333;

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
      rawYawDeg: 90,
      rawPitchDeg: 90,
      used3DMatrix: false,
      faceBoxWidth: 0,
      faceBoxHeight: 0,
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

  const isClipped =
    minX < 0.02 ||
    maxX > 0.98 ||
    minY < 0.02 ||
    maxY > 0.98 ||
    noseTip.x < 0.1 ||
    noseTip.x > 0.9 ||
    noseTip.y < 0.08 ||
    noseTip.y > 0.92;

  // Primary: Pure 3D head orientation from MediaPipe facialTransformationMatrixes (100% person-independent)
  const matrixAngles = extractEulerAnglesFromMatrix(matrixData, landmarks);
  const used3DMatrix = matrixAngles !== null;
  const rawAngles =
    matrixAngles ?? computePersonIndependentFallbackAngles(landmarks, safeAspect);

  // Subtract ONLY a tiny clamped camera-mount offset (±8° max), NEVER personal face ratios
  const hasLockedBaseline = Boolean(baseline && baseline.locked);
  const camYawOffset = hasLockedBaseline
    ? clampCameraMountOffset(baseline!.cameraYawOffsetDeg)
    : 0;
  const camPitchOffset = hasLockedBaseline
    ? clampCameraMountOffset(baseline!.cameraPitchOffsetDeg)
    : 0;

  const yawDeg = Number((rawAngles.yawDeg - camYawOffset).toFixed(1));
  const pitchDeg = Number((rawAngles.pitchDeg - camPitchOffset).toFixed(1));
  const rollDeg = rawAngles.rollDeg;

  const tooSmall = faceBoxWidth < 0.07 || faceBoxHeight < 0.09;

  // Person-Independent Identity Frontal Gate:
  // |yaw| <= 22°, |pitch| <= 20°, |roll| <= 18°, and face is not severely clipped.
  // Any unauthorized person sitting straight in front of the camera ALWAYS passes this gate!
  const frontalYawOk = Math.abs(yawDeg) <= IDENTITY_FRONTAL_MAX_YAW_DEG;
  const frontalPitchOk = Math.abs(pitchDeg) <= IDENTITY_FRONTAL_MAX_PITCH_DEG;
  const frontalRollOk = Math.abs(rollDeg) <= IDENTITY_FRONTAL_MAX_ROLL_DEG;

  const isFrontalForIdentity =
    !isClipped && !tooSmall && frontalYawOk && frontalPitchOk && frontalRollOk;

  let skipReason: string | null = null;
  if (isClipped) {
    skipReason = "Face severely clipped at frame edge";
  } else if (tooSmall) {
    skipReason = "Face bounding box too small";
  } else if (!frontalYawOk) {
    skipReason = `3D yaw (${yawDeg}°) exceeds ±${IDENTITY_FRONTAL_MAX_YAW_DEG}° frontal gate`;
  } else if (!frontalPitchOk) {
    skipReason = `3D pitch (${pitchDeg}°) exceeds ±${IDENTITY_FRONTAL_MAX_PITCH_DEG}° frontal gate`;
  } else if (!frontalRollOk) {
    skipReason = `3D roll (${rollDeg}°) exceeds ±${IDENTITY_FRONTAL_MAX_ROLL_DEG}° frontal gate`;
  }

  return {
    isFrontalAndValid: isFrontalForIdentity,
    isFrontalForIdentity,
    isStrictFrontalForIdentity: isFrontalForIdentity,
    yawDeg,
    pitchDeg,
    rollDeg,
    rawYawDeg: rawAngles.yawDeg,
    rawPitchDeg: rawAngles.pitchDeg,
    used3DMatrix,
    faceBoxWidth: Number(faceBoxWidth.toFixed(3)),
    faceBoxHeight: Number(faceBoxHeight.toFixed(3)),
    isClipped,
    skipReason,
  };
}

export function evaluateLandmarksForFrame(
  landmarks: NormalizedLandmark[],
  aspectRatio = 1.333,
  matrixData?: number[] | Float32Array | null,
  baseline?: HeadPoseBaseline | null
): GazeTelemetry {
  const noseTip = landmarks[1];
  const leftEye = landmarks[33];
  const rightEye = landmarks[263];
  const leftCheek = landmarks[234];
  const rightCheek = landmarks[454];

  if (!noseTip || !leftCheek || !rightCheek) {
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
    aspectRatio,
    matrixData,
    baseline
  );

  // Out-of-frame check based on face center (nose tip) and eye visibility
  const noseOutHorizontally = noseTip.x < 0.08 || noseTip.x > 0.92;
  const noseOutVertically = noseTip.y < 0.06 || noseTip.y > 0.94;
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
      used3DMatrix: poseGate.used3DMatrix,
      headPoseDirection: null,
      poseGate,
    };
  }

  const faceWidth = Math.abs(rightCheek.x - leftCheek.x);
  if (faceWidth < 0.018) {
    const dir: HeadPoseDirection =
      noseTip.x < (leftCheek.x + rightCheek.x) / 2 ? "left" : "right";
    return {
      faceCount: 1,
      status: "head_turn",
      violationCode: "HEAD_TURNED",
      reason:
        dir === "left"
          ? "Head turned left — keep your face straight"
          : "Head turned right — keep your face straight",
      noseRatio: 0.5,
      yawOffset: 0.5,
      yawDeg: poseGate.yawDeg,
      pitchDeg: poseGate.pitchDeg,
      rollDeg: poseGate.rollDeg,
      used3DMatrix: poseGate.used3DMatrix,
      headPoseDirection: dir,
      poseGate,
    };
  }

  const minCheekX = Math.min(leftCheek.x, rightCheek.x);
  const noseRatio = (noseTip.x - minCheekX) / faceWidth;
  const roundedRatio = Number(noseRatio.toFixed(3));
  const yawOffset = Number((noseRatio - 0.5).toFixed(3));

  // Strict Person-Independent 3D Head Rotation Thresholds:
  // - Left / Right Turn: |yaw| > 24°
  // - Face Tilted UP (chin exposed): pitchUp > 17°
  // - Face Tilted DOWN (top of head exposed): pitchDown > 20° (pitchDeg < -20°)
  const turnedLeft = poseGate.yawDeg < -HEAD_YAW_TURN_THRESHOLD_DEG;
  const turnedRight = poseGate.yawDeg > HEAD_YAW_TURN_THRESHOLD_DEG;
  const tiltedUp = poseGate.pitchDeg > HEAD_PITCH_UP_THRESHOLD_DEG;
  const tiltedDown = poseGate.pitchDeg < -HEAD_PITCH_DOWN_THRESHOLD_DEG;

  if (turnedLeft || turnedRight || tiltedUp || tiltedDown) {
    let headPoseDirection: HeadPoseDirection = "left";
    let reason = "Head turned away from screen — keep your face straight";

    // Pick dominant deviation direction cleanly
    const absYawExcess = Math.max(
      0,
      Math.abs(poseGate.yawDeg) - HEAD_YAW_TURN_THRESHOLD_DEG
    );
    const absPitchExcess = tiltedUp
      ? poseGate.pitchDeg - HEAD_PITCH_UP_THRESHOLD_DEG
      : tiltedDown
        ? Math.abs(poseGate.pitchDeg) - HEAD_PITCH_DOWN_THRESHOLD_DEG
        : 0;

    if ((tiltedUp || tiltedDown) && absPitchExcess >= absYawExcess) {
      if (tiltedUp) {
        headPoseDirection = "up";
        reason = "Head tilted upward — keep your face straight";
      } else {
        headPoseDirection = "down";
        reason = "Head tilted downward — keep your face straight";
      }
    } else if (turnedLeft) {
      headPoseDirection = "left";
      reason = "Head turned left — keep your face straight";
    } else if (turnedRight) {
      headPoseDirection = "right";
      reason = "Head turned right — keep your face straight";
    } else if (tiltedUp) {
      headPoseDirection = "up";
      reason = "Head tilted upward — keep your face straight";
    } else if (tiltedDown) {
      headPoseDirection = "down";
      reason = "Head tilted downward — keep your face straight";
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
    used3DMatrix: poseGate.used3DMatrix,
    headPoseDirection: null,
    poseGate,
  };
}

/**
 * Computes a scale- and 3D-pose-normalized MediaPipe craniofacial geometry vector.
 * De-rotates landmarks into the canonical face-local coordinate frame (removing
 * yaw, pitch, and roll perspective foreshortening) before measuring ratios.
 */
export function computeMediaPipeGeometryDescriptor(
  landmarks: NormalizedLandmark[],
  aspectRatio = 1.333
): number[] {
  const safeAspect =
    Number.isFinite(aspectRatio) && aspectRatio > 0.3 && aspectRatio < 3.5
      ? aspectRatio
      : 1.333;

  const noseBridgeTop = landmarks[168] ?? landmarks[1];
  const leftEye = landmarks[33];
  const rightEye = landmarks[263];
  const leftCheek = landmarks[234];
  const rightCheek = landmarks[454];
  const forehead = landmarks[10];
  const chin = landmarks[152];

  if (
    !noseBridgeTop ||
    !leftEye ||
    !rightEye ||
    !leftCheek ||
    !rightCheek ||
    !forehead ||
    !chin
  ) {
    return [];
  }

  const cx = noseBridgeTop.x * safeAspect;
  const cy = noseBridgeTop.y;
  const cz = (noseBridgeTop.z ?? 0) * safeAspect;

  const eyeDx = (rightEye.x - leftEye.x) * safeAspect;
  const eyeDy = rightEye.y - leftEye.y;
  const rollRad = Math.atan2(eyeDy, Math.max(1e-4, Math.abs(eyeDx)));

  const cheekDx = (rightCheek.x - leftCheek.x) * safeAspect;
  const cheekDz = ((rightCheek.z ?? 0) - (leftCheek.z ?? 0)) * safeAspect;
  const yawRad = Math.atan2(cheekDz, Math.max(1e-4, Math.abs(cheekDx)));

  const vertDy = chin.y - forehead.y;
  const vertDz = ((chin.z ?? 0) - (forehead.z ?? 0)) * safeAspect;
  const pitchRad = Math.atan2(vertDz, Math.max(1e-4, Math.abs(vertDy)));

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
    const x0 = pt.x * safeAspect - cx;
    const y0 = pt.y - cy;
    const z0 = (pt.z ?? 0) * safeAspect - cz;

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
    const dx = a.x - b.x;
    const dy = a.y - b.y;
    const dz = a.z - b.z;
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  };

  const interOcular = Math.max(0.02, dist3d(33, 263));
  const noseBridge = Math.max(0.01, dist3d(1, 168));
  const cheekWidth = Math.max(0.02, dist3d(234, 454));
  const jawWidth = Math.max(0.02, dist3d(172, 397));
  const lowerJawWidth = Math.max(0.02, dist3d(136, 365));
  const faceHeight = Math.max(0.04, dist3d(10, 152));
  const noseToChin = Math.max(0.02, dist3d(1, 152));

  return [
    dist3d(133, 362) / interOcular, // 0: inner eye distance
    noseBridge / interOcular, // 1: nose bridge length
    dist3d(98, 327) / interOcular, // 2: alar nose width
    dist3d(98, 327) / noseBridge, // 3: nasal width-to-bridge index
    dist3d(61, 291) / interOcular, // 4: mouth width
    cheekWidth / interOcular, // 5: bizygomatic cheekbone width
    jawWidth / interOcular, // 6: bigonial jaw width
    jawWidth / cheekWidth, // 7: jaw-to-cheekbone taper
    lowerJawWidth / cheekWidth, // 8: lower jaw-to-cheek taper
    dist3d(61, 291) / jawWidth, // 9: mouth-to-jaw ratio
    noseToChin / interOcular, // 10: nose tip to chin
    faceHeight / cheekWidth, // 11: craniofacial height-to-width index
    faceHeight / interOcular, // 12: forehead-to-chin / inter-ocular
    dist3d(2, 13) / noseToChin, // 13: philtrum-to-lower-face ratio
    dist3d(17, 152) / noseToChin, // 14: chin height-to-lower-face ratio
    (dist3d(33, 61) + dist3d(263, 291)) / (2 * faceHeight), // 15: eye-to-mouth / faceHeight
    dist3d(168, 13) / faceHeight, // 16: midface (brow-to-lip) / faceHeight
    (dist3d(159, 105) + dist3d(386, 334)) / (2 * interOcular), // 17: eye-to-brow height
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

export function compareGeometryDescriptors(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;

  let weightedRelDiffSum = 0;
  let weightedSqDiffSum = 0;
  let weightSum = 0;

  const weights = [
    1.3, 1.2, 1.6, 1.6, 1.4, 1.4, 1.5, 1.7, 1.6, 1.4, 1.3, 1.8, 1.5, 1.4, 1.4,
    1.3, 1.4, 1.5,
  ];

  for (let i = 0; i < len; i += 1) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    const denom = Math.max(0.04, (Math.abs(av) + Math.abs(bv)) / 2);
    const relDiff = Math.abs(av - bv) / denom;
    const w = weights[i] ?? 1.0;
    weightedRelDiffSum += relDiff * w;
    weightedSqDiffSum += relDiff * relDiff * w;
    weightSum += w;
  }

  const meanRelDiff = weightSum > 0 ? weightedRelDiffSum / weightSum : 1;
  const rmsRelDiff =
    weightSum > 0 ? Math.sqrt(weightedSqDiffSum / weightSum) : 1;
  const effectiveDiff = meanRelDiff * 0.55 + rmsRelDiff * 0.45;

  let score: number;
  if (effectiveDiff <= 0.045) {
    score = 0.98 - (effectiveDiff / 0.045) * 0.24;
  } else {
    score = 0.74 - (effectiveDiff - 0.045) * 7.5;
  }
  return Math.max(0, Math.min(1, Number(score.toFixed(4))));
}

/**
 * Extracts an illumination- & color-temperature-normalized 24-D facial appearance
 * signature from the landmark-aligned face oval using zero-mean, unit-variance
 * luminance blocks so room lighting or color-temperature changes do not cause false drops.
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

  const forehead = landmarks[10];
  const chin = landmarks[152];
  const leftCheek = landmarks[234];
  const rightCheek = landmarks[454];
  if (!forehead || !chin || !leftCheek || !rightCheek) return [];

  const minX = Math.max(0, Math.min(leftCheek.x, rightCheek.x) - 0.02);
  const maxX = Math.min(1, Math.max(leftCheek.x, rightCheek.x) + 0.02);
  const minY = Math.max(0, Math.min(forehead.y, chin.y) - 0.04);
  const maxY = Math.min(1, Math.max(forehead.y, chin.y) + 0.02);

  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const sx = Math.round(minX * vw);
  const sy = Math.round(minY * vh);
  const sw = Math.round((maxX - minX) * vw);
  const sh = Math.round((maxY - minY) * vh);
  if (sw < 24 || sh < 24) return [];

  const GRID_W = 4;
  const GRID_H = 6;
  const SAMPLE_W = 24;
  const SAMPLE_H = 24;

  const canvas = reusableCanvas ?? document.createElement("canvas");
  if (canvas.width !== SAMPLE_W) canvas.width = SAMPLE_W;
  if (canvas.height !== SAMPLE_H) canvas.height = SAMPLE_H;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return [];

  try {
    ctx.drawImage(video, sx, sy, sw, sh, 0, 0, SAMPLE_W, SAMPLE_H);
    const img = ctx.getImageData(0, 0, SAMPLE_W, SAMPLE_H).data;

    const lumBlocks = new Array<number>(GRID_W * GRID_H).fill(0);
    const blockCounts = new Array<number>(GRID_W * GRID_H).fill(0);

    for (let y = 0; y < SAMPLE_H; y += 1) {
      const gy = Math.min(GRID_H - 1, Math.floor((y * GRID_H) / SAMPLE_H));
      for (let x = 0; x < SAMPLE_W; x += 1) {
        const gx = Math.min(GRID_W - 1, Math.floor((x * GRID_W) / SAMPLE_W));
        const idx = (y * SAMPLE_W + x) * 4;
        const r = img[idx] ?? 0;
        const g = img[idx + 1] ?? 0;
        const b = img[idx + 2] ?? 0;
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        const bIdx = gy * GRID_W + gx;
        lumBlocks[bIdx] += lum;
        blockCounts[bIdx] += 1;
      }
    }

    for (let i = 0; i < lumBlocks.length; i += 1) {
      lumBlocks[i] /= Math.max(1, blockCounts[i] ?? 1);
    }

    const meanLum =
      lumBlocks.reduce((acc, v) => acc + v, 0) / lumBlocks.length;
    let varLum = 0;
    for (const v of lumBlocks) {
      varLum += (v - meanLum) * (v - meanLum);
    }
    const stdLum = Math.max(6, Math.sqrt(varLum / lumBlocks.length));
    return lumBlocks.map((v) => (v - meanLum) / stdLum);
  } catch {
    return [];
  }
}

export function compareAppearanceSignatures(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0 || a.length !== b.length) return 1;

  let absDiffSum = 0;
  for (let i = 0; i < len; i += 1) {
    absDiffSum += Math.abs((a[i] ?? 0) - (b[i] ?? 0));
  }
  const meanAbsDiff = absDiffSum / len;

  let score: number;
  if (meanAbsDiff <= 0.36) {
    score = 0.98 - (meanAbsDiff / 0.36) * 0.24;
  } else {
    score = 0.74 - (meanAbsDiff - 0.36) * 1.35;
  }
  return Math.max(0, Math.min(1, Number(score.toFixed(4))));
}

interface LandmarkBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  area: number;
}

function computeLandmarkBox(
  landmarks: NormalizedLandmark[]
): LandmarkBox | null {
  if (!landmarks || landmarks.length < 400) return null;

  const keyIndices = [1, 33, 263, 61, 291, 10, 152];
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
  if (w < 0.03 || h < 0.04) return null;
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
  baseline?: HeadPoseBaseline | null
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

  const result = landmarker.detectForVideo(video, timestampMs);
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
    const box = computeLandmarkBox(lm);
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
    };
  }

  candidatesWithBox.sort((a, b) => b.box.area - a.box.area);

  const primary = candidatesWithBox[0]!;
  const primaryArea = Math.max(1e-5, primary.box.area);

  const distinctValidFaces: typeof candidatesWithBox = [primary];
  for (let i = 1; i < candidatesWithBox.length; i += 1) {
    const candidate = candidatesWithBox[i]!;
    if (candidate.box.area < primaryArea * 0.12) {
      continue;
    }
    const isDuplicate = distinctValidFaces.some(
      (accepted) => computeLandmarkBoxIoU(accepted.box, candidate.box) > 0.35
    );
    if (isDuplicate) {
      continue;
    }
    distinctValidFaces.push(candidate);
  }

  const significantFaceCount = distinctValidFaces.length;

  const aspect =
    video.videoHeight > 0 ? video.videoWidth / video.videoHeight : 1.333;

  return {
    ...evaluateLandmarksForFrame(
      primary.landmarks,
      aspect,
      primary.matrixData,
      baseline
    ),
    faceCount: significantFaceCount,
    rawFaceCount,
    significantFaceCount,
    primaryLandmarks: primary.landmarks,
  };
}
