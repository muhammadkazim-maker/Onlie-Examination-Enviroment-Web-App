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
  const raw = [
    dist3d(133, 362) / interOcular, // inner eye distance
    dist3d(1, 168) / interOcular, // nose bridge length
    dist3d(98, 327) / interOcular, // nose width
    dist3d(61, 291) / interOcular, // mouth width
    dist3d(234, 454) / interOcular, // cheekbone width
    dist3d(172, 397) / interOcular, // jaw width
    dist3d(1, 152) / interOcular, // nose tip to chin
    dist3d(10, 152) / interOcular, // forehead to chin
    dist3d(33, 61) / interOcular, // left eye to left mouth
    dist3d(263, 291) / interOcular, // right eye to right mouth
    dist3d(168, 13) / interOcular, // brow center to upper lip
    dist3d(1, 13) / interOcular, // nose tip to upper lip
  ];

  let normSq = 0;
  for (const v of raw) normSq += v * v;
  const norm = Math.sqrt(normSq) || 1;
  return raw.map((v) => v / norm);
}

export function compareGeometryDescriptors(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  for (let i = 0; i < len; i += 1) {
    dot += (a[i] ?? 0) * (b[i] ?? 0);
  }
  // Cosine similarity mapped to 0..1
  return Math.max(0, Math.min(1, dot));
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
