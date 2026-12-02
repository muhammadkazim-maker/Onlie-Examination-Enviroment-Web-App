import type {
  FaceLandmarker,
  Matrix,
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
  | "multiple_faces"
  | "head_turn"
  | "look_away";

export type Step1ViolationCode = "FACE_MISSING" | "HEAD_TURNED";

export interface GazeTelemetry {
  faceCount: number;
  status: GazeStatus;
  violationCode: Step1ViolationCode | null;
  reason: string;
  yawDeg: number;
  yawOffset: number;
  pitchOffset: number;
  irisOffset: number;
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
          numFaces: 1,
          outputFaceBlendshapes: false,
          outputFacialTransformationMatrixes: true,
          minFaceDetectionConfidence: 0.5,
          minFacePresenceConfidence: 0.5,
          minTrackingConfidence: 0.5,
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

export function extractYawDegreesFromMatrix(matrix?: Matrix): number | null {
  const d = matrix?.data;
  if (!d || d.length < 16) return null;

  // MediaPipe FaceGeometry emits a 4x4 column-major transform (translation at d[12..14]);
  // handle row-major defensively if an alternative runtime outputs d[3,7,11].
  const isRowMajor = Math.abs(d[11]) > 0.5 && Math.abs(d[14]) < 0.01;
  const zx = isRowMajor ? d[2] : d[8];
  const zy = isRowMajor ? d[6] : d[9];
  const zz = d[10];

  const rad = Math.atan2(zx, Math.hypot(zy, zz));
  if (!Number.isFinite(rad)) return null;
  return Number(((rad * 180) / Math.PI).toFixed(1));
}

function getFaceBounds(landmarks: NormalizedLandmark[]) {
  let minX = 1;
  let maxX = 0;
  let minY = 1;
  let maxY = 0;
  for (const pt of landmarks) {
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }
  return {
    minX,
    maxX,
    minY,
    maxY,
    centerX: (minX + maxX) / 2,
    centerY: (minY + maxY) / 2,
    width: maxX - minX,
    height: maxY - minY,
  };
}

export function analyzeHeadAndGaze(
  landmarker: FaceLandmarker,
  video: HTMLVideoElement,
  timestampMs: number
): GazeTelemetry {
  if (video.readyState < 2 || video.videoWidth === 0) {
    return {
      faceCount: 0,
      status: "ok",
      violationCode: null,
      reason: "Waiting for camera frame",
      yawDeg: 0,
      yawOffset: 0,
      pitchOffset: 0,
      irisOffset: 0,
    };
  }

  const result = landmarker.detectForVideo(video, timestampMs);
  const faceCount = result.faceLandmarks?.length ?? 0;

  // 1. Face missing check
  if (faceCount === 0) {
    return {
      faceCount: 0,
      status: "no_face",
      violationCode: "FACE_MISSING",
      reason: "Face out of frame or missing",
      yawDeg: 0,
      yawOffset: 0,
      pitchOffset: 0,
      irisOffset: 0,
    };
  }

  const landmarks = result.faceLandmarks[0];
  const bounds = getFaceBounds(landmarks);

  if (
    bounds.centerX < 0.08 ||
    bounds.centerX > 0.92 ||
    bounds.centerY < 0.08 ||
    bounds.centerY > 0.92 ||
    bounds.maxX < 0.16 ||
    bounds.minX > 0.84 ||
    bounds.maxY < 0.16 ||
    bounds.minY > 0.84 ||
    bounds.width < 0.07 ||
    bounds.height < 0.08
  ) {
    return {
      faceCount,
      status: "no_face",
      violationCode: "FACE_MISSING",
      reason: "Face moved outside visible camera frame",
      yawDeg: 0,
      yawOffset: 0,
      pitchOffset: 0,
      irisOffset: 0,
    };
  }

  // 2a. Primary Head Yaw from 4x4 facialTransformationMatrixes (|yaw| > 24 deg)
  const matrixYawDeg = extractYawDegreesFromMatrix(
    result.facialTransformationMatrixes?.[0]
  );

  // 2b. Fallback horizontal landmark ratio: nose tip (1) vs left (234) & right (454) cheeks
  const noseTip = landmarks[1];
  const leftCheek = landmarks[234];
  const rightCheek = landmarks[454];
  const distLeft = Math.abs(noseTip.x - leftCheek.x);
  const distRight = Math.abs(rightCheek.x - noseTip.x);
  const leftRatio = distLeft / (distLeft + distRight + 1e-6);
  const yawOffset = Number(
    ((distRight - distLeft) / (distRight + distLeft + 1e-6)).toFixed(3)
  );
  const fallbackYawDeg = Number((yawOffset * 55).toFixed(1));
  const yawDeg = matrixYawDeg ?? fallbackYawDeg;

  const isMatrixTurned =
    matrixYawDeg !== null && Math.abs(matrixYawDeg) > 24;
  const isRatioTurned = leftRatio > 0.68 || leftRatio < 0.32;

  if (isMatrixTurned || isRatioTurned) {
    return {
      faceCount,
      status: "head_turn",
      violationCode: "HEAD_TURNED",
      reason: `Head turned sideways (${Math.round(Math.abs(yawDeg))}°)`,
      yawDeg,
      yawOffset,
      pitchOffset: 0,
      irisOffset: 0,
    };
  }

  return {
    faceCount,
    status: "ok",
    violationCode: null,
    reason: "Centered & attentive",
    yawDeg,
    yawOffset,
    pitchOffset: 0,
    irisOffset: 0,
  };
}
