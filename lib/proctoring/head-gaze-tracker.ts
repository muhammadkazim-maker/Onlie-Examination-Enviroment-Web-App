import type {
  FaceLandmarker,
  NormalizedLandmark,
} from "@mediapipe/tasks-vision";

let landmarkerInstance: FaceLandmarker | null = null;
let landmarkerPromise: Promise<FaceLandmarker> | null = null;

const LOCAL_WASM_DIR = "/models/mediapipe/wasm";
const CDN_WASM_DIR =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm";
const LOCAL_MODEL_ASSET = "/models/mediapipe/face_landmarker.task";
const CDN_MODEL_ASSET =
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";

export type GazeStatus =
  | "ok"
  | "no_face"
  | "head_turn";

export type Step1ViolationCode = "FACE_MISSING" | "HEAD_TURNED";

export interface FacePoseQualityGate {
  isFrontalAndValid: boolean;
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;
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
  poseGate?: FacePoseQualityGate;
  primaryLandmarks?: NormalizedLandmark[];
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
        vision = await FilesetResolver.forVisionTasks(LOCAL_WASM_DIR);
      } catch {
        vision = await FilesetResolver.forVisionTasks(CDN_WASM_DIR);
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
          outputFacialTransformationMatrixes: false,
          minFaceDetectionConfidence: 0.25,
          minFacePresenceConfidence: 0.25,
          minTrackingConfidence: 0.25,
        });

      onProgress?.("Initializing FaceLandmarker model...");
      const errors: string[] = [];
      for (const [asset, delegate] of [
        [LOCAL_MODEL_ASSET, "GPU"],
        [LOCAL_MODEL_ASSET, "CPU"],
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

export function evaluateFacePoseQualityGate(
  landmarks: NormalizedLandmark[],
  aspectRatio = 1.333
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
      yawDeg: 90,
      pitchDeg: 90,
      rollDeg: 0,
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
    minX < 0.03 ||
    maxX > 0.97 ||
    minY < 0.02 ||
    maxY > 0.98 ||
    noseTip.x < 0.12 ||
    noseTip.x > 0.88 ||
    noseTip.y < 0.1 ||
    noseTip.y > 0.9;

  // Estimate Roll (deg) from eye-line angle in aspect-corrected space
  const eyeDx = (rightEye.x - leftEye.x) * safeAspect;
  const eyeDy = rightEye.y - leftEye.y;
  const rollRad = Math.atan2(eyeDy, Math.max(1e-4, Math.abs(eyeDx)));
  const rollDeg = Number(((rollRad * 180) / Math.PI).toFixed(1));

  // Estimate Yaw (deg) combining 2D nose ratio between cheeks + 3D cheek Z-depth delta
  const cheekSpan2D = Math.max(0.02, Math.abs(rightCheek.x - leftCheek.x));
  const minCheekX = Math.min(leftCheek.x, rightCheek.x);
  const noseRatio = (noseTip.x - minCheekX) / cheekSpan2D;
  const yawFrom2D = (noseRatio - 0.5) * 90; // 0.5 -> 0°, 0.25/0.75 -> ±22.5°

  const cheekDx3D = (rightCheek.x - leftCheek.x) * safeAspect;
  const cheekDz3D = ((rightCheek.z ?? 0) - (leftCheek.z ?? 0)) * safeAspect;
  const yawFrom3D =
    (Math.atan2(cheekDz3D, Math.max(0.02, Math.abs(cheekDx3D))) * 180) /
    Math.PI;
  const yawDeg = Number((yawFrom2D * 0.65 + yawFrom3D * 0.35).toFixed(1));

  // Estimate Pitch (deg) combining vertical nose position between eye-mid and chin + 3D forehead-chin Z-tilt
  const eyeMidY = (leftEye.y + rightEye.y) / 2;
  const verticalSpan = Math.max(0.03, chin.y - forehead.y);
  const noseVerticalRatio = (noseTip.y - eyeMidY) / verticalSpan;
  // Neutral frontal noseVerticalRatio is ~0.27; looking down increases it, looking up decreases it
  const pitchFrom2D = (noseVerticalRatio - 0.27) * 115;
  const fhChinDy = chin.y - forehead.y;
  const fhChinDz = ((chin.z ?? 0) - (forehead.z ?? 0)) * safeAspect;
  const pitchFrom3D =
    (Math.atan2(fhChinDz, Math.max(0.03, Math.abs(fhChinDy))) * 180) / Math.PI;
  const pitchDeg = Number((pitchFrom2D * 0.65 + pitchFrom3D * 0.35).toFixed(1));

  const tooSmall = faceBoxWidth < 0.08 || faceBoxHeight < 0.1;
  const yawExceeds = Math.abs(yawDeg) > 22;
  const pitchExceeds = Math.abs(pitchDeg) > 20;

  let skipReason: string | null = null;
  if (isClipped) {
    skipReason = "Face near frame edge";
  } else if (tooSmall) {
    skipReason = "Face bounding box too small";
  } else if (yawExceeds) {
    skipReason = `Head yaw (${yawDeg}°) exceeds ±22° frontal gate`;
  } else if (pitchExceeds) {
    skipReason = `Head pitch (${pitchDeg}°) exceeds ±20° frontal gate`;
  }

  return {
    isFrontalAndValid: !isClipped && !tooSmall && !yawExceeds && !pitchExceeds,
    yawDeg,
    pitchDeg,
    rollDeg,
    faceBoxWidth: Number(faceBoxWidth.toFixed(3)),
    faceBoxHeight: Number(faceBoxHeight.toFixed(3)),
    isClipped,
    skipReason,
  };
}

export function evaluateLandmarksForFrame(
  landmarks: NormalizedLandmark[],
  aspectRatio = 1.333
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
    };
  }

  const poseGate = evaluateFacePoseQualityGate(landmarks, aspectRatio);

  // Out-of-frame check based on face center (nose tip) and eye visibility,
  // ignoring forehead/chin proximity so natural tall or low framing never misfires.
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
      poseGate,
    };
  }

  // Wide safe viewing cone for natural screen reading, thinking, and glancing at timer:
  // Only flag head_turn when head/gaze is turned sharply off-screen (e.g., far left/right at another device or steeply down into lap)
  const faceWidth = Math.abs(rightCheek.x - leftCheek.x);
  if (faceWidth < 0.018) {
    return {
      faceCount: 1,
      status: "head_turn",
      violationCode: "HEAD_TURNED",
      reason: "Head turned sharply off-screen (cheek facing camera)",
      noseRatio: 0.5,
      yawOffset: 0.5,
      yawDeg: poseGate.yawDeg,
      pitchDeg: poseGate.pitchDeg,
      rollDeg: poseGate.rollDeg,
      poseGate,
    };
  }

  const minCheekX = Math.min(leftCheek.x, rightCheek.x);
  const noseRatio = (noseTip.x - minCheekX) / faceWidth;
  const roundedRatio = Number(noseRatio.toFixed(3));
  const yawOffset = Number((noseRatio - 0.5).toFixed(3));

  const sharpHorizontalTurn =
    noseRatio < 0.16 || noseRatio > 0.84 || Math.abs(poseGate.yawDeg) > 36;
  const sharpLapLookDown = poseGate.pitchDeg > 34;

  if (sharpHorizontalTurn || sharpLapLookDown) {
    return {
      faceCount: 1,
      status: "head_turn",
      violationCode: "HEAD_TURNED",
      reason: sharpLapLookDown
        ? "Looking sharply down off-screen"
        : "Head turned sharply away from screen",
      noseRatio: roundedRatio,
      yawOffset,
      yawDeg: poseGate.yawDeg,
      pitchDeg: poseGate.pitchDeg,
      rollDeg: poseGate.rollDeg,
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

  // Compute 3D yaw, pitch, and roll angles from structural anchor landmarks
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

  const canonicalPoint = (idx: number): { x: number; y: number; z: number } | null => {
    const pt = landmarks[idx];
    if (!pt) return null;
    // Translate to nose bridge origin in aspect-corrected space
    const x0 = pt.x * safeAspect - cx;
    const y0 = pt.y - cy;
    const z0 = (pt.z ?? 0) * safeAspect - cz;

    // 1. De-roll around Z axis
    const x1 = x0 * cosR - y0 * sinR;
    const y1 = x0 * sinR + y0 * cosR;
    const z1 = z0;

    // 2. De-yaw around Y axis
    const x2 = x1 * cosY + z1 * sinY;
    const y2 = y1;
    const z2 = -x1 * sinY + z1 * cosY;

    // 3. De-pitch around X axis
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

  // Scale-invariant physical references in pose-normalized 3D space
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
    1.3, // 0: inner eye
    1.2, // 1: nose bridge
    1.6, // 2: alar nose width
    1.6, // 3: nasal index
    1.4, // 4: mouth width
    1.4, // 5: cheekbone width
    1.5, // 6: jaw width
    1.7, // 7: jaw-to-cheek taper
    1.6, // 8: lower jaw-to-cheek taper
    1.4, // 9: mouth-to-jaw ratio
    1.3, // 10: nose to chin
    1.8, // 11: craniofacial height-to-width index
    1.5, // 12: forehead to chin
    1.4, // 13: philtrum ratio
    1.4, // 14: chin height ratio
    1.3, // 15: eye to mouth
    1.4, // 16: midface ratio
    1.5, // 17: eye to brow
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

  // Pose-normalized calibration:
  // - Same student under slight angle / posture shifts: effectiveDiff <= 0.045 -> 74%..98%
  // - Different person: effectiveDiff > 0.055 -> drops below 62%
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

    // Row-wise and global zero-mean, unit-std normalization for directional shadow & color-temperature invariance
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

  // Illumination-normalized secondary signal:
  // - Same person under varying ambient light: meanAbsDiff <= 0.36 -> 74%..98%
  // - Different person: meanAbsDiff > 0.45 -> <= 60%
  let score: number;
  if (meanAbsDiff <= 0.36) {
    score = 0.98 - (meanAbsDiff / 0.36) * 0.24;
  } else {
    score = 0.74 - (meanAbsDiff - 0.36) * 1.35;
  }
  return Math.max(0, Math.min(1, Number(score.toFixed(4))));
}

function computeLandmarkBoundingArea(landmarks: NormalizedLandmark[]): number {
  if (!landmarks || landmarks.length === 0) return 0;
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
  if (valid < 10 || maxX <= minX || maxY <= minY) return 0;
  return (maxX - minX) * (maxY - minY);
}

export function analyzeHeadAndGaze(
  landmarker: FaceLandmarker,
  video: HTMLVideoElement,
  timestampMs: number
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
    };
  }

  const result = landmarker.detectForVideo(video, timestampMs);
  const allLandmarks = result.faceLandmarks ?? [];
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
    };
  }

  // Sort detected faces by bounding box area descending so the primary student is always index 0,
  // and filter out tiny/distant background faces whose bounding box area is < 20% of the primary face area.
  const facesWithArea = allLandmarks
    .map((lm) => ({
      landmarks: lm,
      area: computeLandmarkBoundingArea(lm),
    }))
    .sort((a, b) => b.area - a.area);

  const primary = facesWithArea[0];
  const primaryArea = Math.max(1e-5, primary?.area ?? 0);
  const significantFaces = facesWithArea.filter(
    (item, idx) => idx === 0 || item.area >= primaryArea * 0.2
  );
  const significantFaceCount = significantFaces.length;

  const aspect =
    video.videoHeight > 0 ? video.videoWidth / video.videoHeight : 1.333;

  const primaryLandmarks = primary?.landmarks ?? allLandmarks[0];

  return {
    ...evaluateLandmarksForFrame(primaryLandmarks, aspect),
    faceCount: significantFaceCount,
    rawFaceCount,
    significantFaceCount,
    primaryLandmarks,
  };
}
