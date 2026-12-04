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
  landmarks: NormalizedLandmark[]
): number[] {
  const dist3d = (i: number, j: number): number => {
    const a = landmarks[i];
    const b = landmarks[j];
    if (!a || !b) return 0;
    const dx = a.x - b.x;
    const dy = a.y - b.y;
    const dz = (a.z ?? 0) - (b.z ?? 0);
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  };

  // Scale-invariant reference: outer-eye-to-outer-eye distance (33 <-> 263)
  const interOcular = Math.max(0.02, dist3d(33, 263));
  const noseBridge = Math.max(0.01, dist3d(1, 168));
  const cheekWidth = Math.max(0.02, dist3d(234, 454));
  const jawWidth = Math.max(0.02, dist3d(172, 397));

  return [
    dist3d(133, 362) / interOcular, // 0: inner eye distance
    noseBridge / interOcular, // 1: nose bridge length
    dist3d(98, 327) / interOcular, // 2: alar nose width
    dist3d(98, 327) / noseBridge, // 3: nasal width-to-bridge index
    dist3d(61, 291) / interOcular, // 4: mouth width
    cheekWidth / interOcular, // 5: bizygomatic cheekbone width
    jawWidth / interOcular, // 6: bigonial jaw width
    jawWidth / cheekWidth, // 7: jaw-to-cheekbone ratio
    dist3d(61, 291) / jawWidth, // 8: mouth-to-jaw ratio
    dist3d(1, 152) / interOcular, // 9: nose tip to chin
    dist3d(10, 152) / interOcular, // 10: forehead to chin height
    dist3d(1, 13) / interOcular, // 11: philtrum height (nose tip to upper lip)
    dist3d(33, 61) / interOcular, // 12: left outer eye to left mouth corner
    dist3d(263, 291) / interOcular, // 13: right outer eye to right mouth corner
    dist3d(168, 13) / interOcular, // 14: glabella brow center to upper lip
    (dist3d(33, 105) + dist3d(263, 334)) / (2 * interOcular), // 15: mean eye-to-brow height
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
  let weightSum = 0;

  // Higher weights for pose-stable structural craniofacial proportions
  const weights = [
    1.3, // inner eye
    1.1, // nose bridge
    1.4, // alar nose width
    1.4, // nasal index
    1.3, // mouth width
    1.2, // cheekbone width
    1.3, // jaw width
    1.5, // jaw-to-cheek ratio
    1.4, // mouth-to-jaw ratio
    1.1, // nose to chin
    1.1, // forehead to chin
    1.2, // philtrum
    1.0, // left eye to mouth
    1.0, // right eye to mouth
    1.2, // brow to lip
    1.1, // eye to brow
  ];

  for (let i = 0; i < len; i += 1) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    const denom = Math.max(0.05, (Math.abs(av) + Math.abs(bv)) / 2);
    const relDiff = Math.abs(av - bv) / denom;
    const w = weights[i] ?? 1.0;
    weightedRelDiffSum += relDiff * w;
    weightSum += w;
  }

  const meanRelDiff = weightSum > 0 ? weightedRelDiffSum / weightSum : 1;
  // Same person typically has meanRelDiff in 0.01..0.05 -> similarity 0.84..0.97
  // Different person typically has meanRelDiff >= 0.075 -> similarity <= 0.76
  const score = 1 - meanRelDiff * 3.1;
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
