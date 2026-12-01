import type {
  Classifications,
  FaceLandmarker,
  NormalizedLandmark,
} from "@mediapipe/tasks-vision";

let landmarkerInstance: FaceLandmarker | null = null;
let landmarkerPromise: Promise<FaceLandmarker> | null = null;

const LOCAL_WASM_DIR = "/models/mediapipe/wasm";
const CDN_WASM_DIR =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22/wasm";
const LOCAL_MODEL_ASSET = "/models/mediapipe/face_landmarker.task";
const CDN_MODEL_ASSET =
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";

export type GazeStatus =
  | "ok"
  | "no_face"
  | "multiple_faces"
  | "head_turn"
  | "look_away";

export interface GazeTelemetry {
  faceCount: number;
  status: GazeStatus;
  reason: string;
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
    try {
      onProgress?.("Loading MediaPipe Face Landmarker WASM...");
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
          numFaces: 2,
          outputFaceBlendshapes: true,
          outputFacialTransformationMatrixes: true,
          minFaceDetectionConfidence: 0.5,
          minFacePresenceConfidence: 0.5,
          minTrackingConfidence: 0.5,
        });

      onProgress?.("Initializing 478-point iris & head pose mesh...");
      try {
        landmarkerInstance = await createWithModel(LOCAL_MODEL_ASSET, "GPU");
      } catch {
        try {
          landmarkerInstance = await createWithModel(LOCAL_MODEL_ASSET, "CPU");
        } catch {
          landmarkerInstance = await createWithModel(CDN_MODEL_ASSET, "CPU");
        }
      }

      return landmarkerInstance;
    } catch (err) {
      landmarkerPromise = null;
      throw err;
    }
  })();

  return landmarkerPromise;
}

function getBlendshapeScore(
  classifications: Classifications | undefined,
  name: string
): number {
  const match = classifications?.categories?.find(
    (c) => c.categoryName === name
  );
  return match?.score ?? 0;
}

function computeIrisDeviation(landmarks: NormalizedLandmark[]): number {
  if (landmarks.length < 478) return 0;

  // Left eye corners (33, 133), left iris center (468)
  const lOuter = landmarks[33];
  const lInner = landmarks[133];
  const lIris = landmarks[468];

  // Right eye corners (362, 263), right iris center (473)
  const rInner = landmarks[362];
  const rOuter = landmarks[263];
  const rIris = landmarks[473];

  const lWidth = Math.abs(lInner.x - lOuter.x);
  const rWidth = Math.abs(rOuter.x - rInner.x);
  if (lWidth < 0.005 || rWidth < 0.005) return 0;

  const lMinX = Math.min(lOuter.x, lInner.x);
  const rMinX = Math.min(rInner.x, rOuter.x);

  const lRatio = (lIris.x - lMinX) / lWidth;
  const rRatio = (rIris.x - rMinX) / rWidth;

  const avgDeviation = (Math.abs(lRatio - 0.5) + Math.abs(rRatio - 0.5)) / 2;
  return Number(avgDeviation.toFixed(3));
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
      reason: "Waiting for camera frame",
      yawOffset: 0,
      pitchOffset: 0,
      irisOffset: 0,
    };
  }

  const result = landmarker.detectForVideo(video, timestampMs);
  const faceCount = result.faceLandmarks?.length ?? 0;

  if (faceCount === 0) {
    return {
      faceCount: 0,
      status: "no_face",
      reason: "No face visible in webcam frame",
      yawOffset: 0,
      pitchOffset: 0,
      irisOffset: 0,
    };
  }

  if (faceCount > 1) {
    return {
      faceCount,
      status: "multiple_faces",
      reason: `${faceCount} faces detected in camera view`,
      yawOffset: 0,
      pitchOffset: 0,
      irisOffset: 0,
    };
  }

  const landmarks = result.faceLandmarks[0];
  const blendshapes = result.faceBlendshapes?.[0];

  // Geometric Head Yaw (cheek turn detection)
  const noseTip = landmarks[1];
  const leftCheekEdge = landmarks[234];
  const rightCheekEdge = landmarks[454];
  const distLeft = Math.hypot(
    noseTip.x - leftCheekEdge.x,
    noseTip.y - leftCheekEdge.y
  );
  const distRight = Math.hypot(
    noseTip.x - rightCheekEdge.x,
    noseTip.y - rightCheekEdge.y
  );
  const yawOffset = Number(
    ((distRight - distLeft) / (distRight + distLeft + 1e-6)).toFixed(3)
  );

  // Geometric Head Pitch (looking down at phone/desk or looking far up)
  const forehead = landmarks[10];
  const chin = landmarks[152];
  const eyeMidY = (landmarks[33].y + landmarks[263].y) / 2;
  const faceHeight = Math.max(0.05, chin.y - forehead.y);
  const noseRelY = (noseTip.y - eyeMidY) / faceHeight;
  const pitchOffset = Number((noseRelY - 0.27).toFixed(3));

  // Iris deviation + MediaPipe eyeLook blendshapes
  const irisOffset = computeIrisDeviation(landmarks);
  const lookSideMax = Math.max(
    getBlendshapeScore(blendshapes, "eyeLookInLeft"),
    getBlendshapeScore(blendshapes, "eyeLookOutLeft"),
    getBlendshapeScore(blendshapes, "eyeLookInRight"),
    getBlendshapeScore(blendshapes, "eyeLookOutRight")
  );
  const lookVerticalMax = Math.max(
    getBlendshapeScore(blendshapes, "eyeLookUpLeft"),
    getBlendshapeScore(blendshapes, "eyeLookUpRight"),
    getBlendshapeScore(blendshapes, "eyeLookDownLeft"),
    getBlendshapeScore(blendshapes, "eyeLookDownRight")
  );

  if (Math.abs(yawOffset) > 0.34) {
    return {
      faceCount,
      status: "head_turn",
      reason:
        yawOffset > 0
          ? "Head turned sharply to the side"
          : "Head turned sharply away from screen",
      yawOffset,
      pitchOffset,
      irisOffset,
    };
  }

  if (pitchOffset > 0.16 || pitchOffset < -0.17) {
    return {
      faceCount,
      status: "head_turn",
      reason:
        pitchOffset > 0
          ? "Head tilted down away from screen"
          : "Head tilted up away from screen",
      yawOffset,
      pitchOffset,
      irisOffset,
    };
  }

  if (irisOffset > 0.19 || lookSideMax > 0.6 || lookVerticalMax > 0.65) {
    return {
      faceCount,
      status: "look_away",
      reason: "Pupil gaze drifted away from exam window",
      yawOffset,
      pitchOffset,
      irisOffset,
    };
  }

  return {
    faceCount,
    status: "ok",
    reason: "Centered & attentive",
    yawOffset,
    pitchOffset,
    irisOffset,
  };
}
