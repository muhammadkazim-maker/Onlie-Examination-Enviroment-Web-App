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

export interface GazeTelemetry {
  faceCount: number;
  status: GazeStatus;
  violationCode: Step1ViolationCode | null;
  reason: string;
  noseRatio: number;
  yawOffset: number;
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

export function evaluateLandmarksForFrame(
  landmarks: NormalizedLandmark[]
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

  // Out-of-frame check based on face center (nose tip) and eye visibility,
  // ignoring forehead/chin proximity so natural tall framing never misfires.
  const noseOutHorizontally = noseTip.x < 0.12 || noseTip.x > 0.88;
  const noseOutVertically = noseTip.y < 0.10 || noseTip.y > 0.90;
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
    };
  }

  // 2D cheek/head-turn calculation (centered ~ 0.50; sideways cheek turn < 0.24 or > 0.76)
  const faceWidth = Math.abs(rightCheek.x - leftCheek.x);
  if (faceWidth < 0.02) {
    return {
      faceCount: 1,
      status: "head_turn",
      violationCode: "HEAD_TURNED",
      reason: "Head turned sharply sideways (cheek facing camera)",
      noseRatio: 0.5,
      yawOffset: 0.5,
    };
  }

  const minCheekX = Math.min(leftCheek.x, rightCheek.x);
  const noseRatio = (noseTip.x - minCheekX) / faceWidth;
  const roundedRatio = Number(noseRatio.toFixed(3));
  const yawOffset = Number((noseRatio - 0.5).toFixed(3));

  if (noseRatio < 0.24 || noseRatio > 0.76) {
    return {
      faceCount: 1,
      status: "head_turn",
      violationCode: "HEAD_TURNED",
      reason: "Head turned sideways (cheek facing camera)",
      noseRatio: roundedRatio,
      yawOffset,
    };
  }

  return {
    faceCount: 1,
    status: "ok",
    violationCode: null,
    reason: "Centered & attentive",
    noseRatio: roundedRatio,
    yawOffset,
  };
}

export function computeMediaPipeGeometryDescriptor(
  landmarks: NormalizedLandmark[],
  aspectRatio = 1.333
): number[] {
  const safeAspect =
    Number.isFinite(aspectRatio) && aspectRatio > 0.3 && aspectRatio < 3.5
      ? aspectRatio
      : 1.333;

  const dist3d = (i: number, j: number): number => {
    const a = landmarks[i];
    const b = landmarks[j];
    if (!a || !b) return 0;
    const dx = (a.x - b.x) * safeAspect;
    const dy = a.y - b.y;
    const dz = ((a.z ?? 0) - (b.z ?? 0)) * safeAspect;
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  };

  // Scale-invariant physical references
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

  // Piecewise calibration:
  // - Same student facing camera: effectiveDiff in 0.005..0.032 -> 84%..98%
  // - Different person: effectiveDiff >= 0.038 -> drops sharply below 78% (e.g. 42%..74%)
  let score: number;
  if (effectiveDiff <= 0.032) {
    score = 0.98 - (effectiveDiff / 0.032) * 0.14;
  } else {
    score = 0.84 - (effectiveDiff - 0.032) * 9.5;
  }
  return Math.max(0, Math.min(1, Number(score.toFixed(4))));
}

/**
 * Extracts an illumination-normalized 24-D facial appearance signature from the
 * landmark-aligned face oval (forehead/brows/eyes/nose/cheeks/mouth/chin) so a
 * different person swapping into the seat is caught immediately even if craniofacial
 * mesh topology is similar.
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

    // 6x4 spatial luminance blocks + 6 vertical RG/RB chromaticity ratios = 30 features
    const lumBlocks = new Array<number>(GRID_W * GRID_H).fill(0);
    const blockCounts = new Array<number>(GRID_W * GRID_H).fill(0);
    const rowRgRatio = new Array<number>(GRID_H).fill(0);
    const rowRbRatio = new Array<number>(GRID_H).fill(0);
    const rowCounts = new Array<number>(GRID_H).fill(0);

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

        const sumRgb = r + g + b + 1;
        rowRgRatio[gy] += (r - g) / sumRgb;
        rowRbRatio[gy] += (r - b) / sumRgb;
        rowCounts[gy] += 1;
      }
    }

    for (let i = 0; i < lumBlocks.length; i += 1) {
      lumBlocks[i] /= Math.max(1, blockCounts[i] ?? 1);
    }

    // Zero-mean, unit-std normalization on luminance blocks for lighting invariance
    const meanLum =
      lumBlocks.reduce((acc, v) => acc + v, 0) / lumBlocks.length;
    let varLum = 0;
    for (const v of lumBlocks) {
      varLum += (v - meanLum) * (v - meanLum);
    }
    const stdLum = Math.max(6, Math.sqrt(varLum / lumBlocks.length));
    const normLum = lumBlocks.map((v) => (v - meanLum) / stdLum);

    const chromaFeatures: number[] = [];
    for (let gy = 0; gy < GRID_H; gy += 1) {
      const c = Math.max(1, rowCounts[gy] ?? 1);
      chromaFeatures.push((rowRgRatio[gy] / c) * 6);
      chromaFeatures.push((rowRbRatio[gy] / c) * 6);
    }

    return [...normLum, ...chromaFeatures];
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

  // Same person in seat: meanAbsDiff in 0.04..0.22 -> similarity 0.84..0.98
  // Different person in seat: meanAbsDiff >= 0.30 -> similarity <= 0.72
  let score: number;
  if (meanAbsDiff <= 0.22) {
    score = 0.98 - (meanAbsDiff / 0.22) * 0.14;
  } else {
    score = 0.84 - (meanAbsDiff - 0.22) * 1.65;
  }
  return Math.max(0, Math.min(1, Number(score.toFixed(4))));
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
      status: "ok",
      violationCode: null,
      reason: "Waiting for camera frame",
      noseRatio: 0.5,
      yawOffset: 0,
    };
  }

  const result = landmarker.detectForVideo(video, timestampMs);
  const faceCount = result.faceLandmarks?.length ?? 0;

  if (faceCount === 0) {
    return {
      faceCount: 0,
      status: "no_face",
      violationCode: "FACE_MISSING",
      reason: "No face visible in camera frame",
      noseRatio: 0.5,
      yawOffset: 0,
    };
  }

  return {
    ...evaluateLandmarksForFrame(result.faceLandmarks[0]),
    faceCount,
    primaryLandmarks: result.faceLandmarks[0],
  };
}
