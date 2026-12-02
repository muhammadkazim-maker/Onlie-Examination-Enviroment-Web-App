import type * as FaceApiTypes from "@vladmandic/face-api";

type FaceApiModule = typeof FaceApiTypes;

let faceApiPromise: Promise<FaceApiModule> | null = null;
let modelsLoaded = false;
let modelsLoadingPromise: Promise<void> | null = null;

const LOCAL_MODEL_URI = "/models/face-api";
const CDN_MODEL_URI =
  "https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.15/model";

async function getFaceApi(): Promise<FaceApiModule> {
  if (typeof window === "undefined") {
    throw new Error("Face recognition runs only in the browser.");
  }
  if (!faceApiPromise) {
    faceApiPromise = (async () => {
      const tf = await import("@tensorflow/tfjs");
      try {
        const wasmMod = await import("@tensorflow/tfjs-backend-wasm");
        if (typeof wasmMod.setWasmPaths === "function") {
          wasmMod.setWasmPaths("/models/tfjs-wasm/");
        }
      } catch {
        // Optional WASM backend registration
      }

      if (tf.getBackend() !== "webgl") {
        try {
          await tf.setBackend("webgl");
        } catch {
          try {
            await tf.setBackend("wasm");
          } catch {
            await tf.setBackend("cpu");
          }
        }
      }
      await tf.ready();

      const mod = (await import(
        "@vladmandic/face-api/dist/face-api.esm-nobundle.js"
      )) as unknown as FaceApiModule;
      return mod;
    })();
  }
  return faceApiPromise;
}

export async function loadFaceApiModels(
  onProgress?: (status: string) => void
): Promise<void> {
  if (modelsLoaded) return;
  if (modelsLoadingPromise) return modelsLoadingPromise;

  modelsLoadingPromise = (async () => {
    try {
      onProgress?.("Initializing facial recognition engine...");
      const faceapi = await getFaceApi();

      const loadFrom = async (baseUri: string) => {
        onProgress?.("Loading face detector model...");
        await faceapi.nets.tinyFaceDetector.loadFromUri(baseUri);
        onProgress?.("Loading 68-point facial landmark net...");
        await faceapi.nets.faceLandmark68Net.loadFromUri(baseUri);
        onProgress?.("Loading facial identity recognition net...");
        await faceapi.nets.faceRecognitionNet.loadFromUri(baseUri);
      };

      try {
        await loadFrom(LOCAL_MODEL_URI);
      } catch (localErr) {
        console.warn("Local face-api models failed, falling back to CDN:", localErr);
        await loadFrom(CDN_MODEL_URI);
      }

      modelsLoaded = true;
      onProgress?.("Facial recognition ready.");
    } catch (err) {
      modelsLoadingPromise = null;
      throw err;
    }
  })();

  return modelsLoadingPromise;
}

export function captureVideoFrameDataUrl(
  video: HTMLVideoElement,
  maxWidth = 640,
  quality = 0.78
): string {
  const width = video.videoWidth || 640;
  const height = video.videoHeight || 480;
  const scale = Math.min(1, maxWidth / width);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", quality);
}

export interface FaceExtractionResult {
  descriptor: number[];
  confidence: number;
  snapshotDataUrl: string;
}

export async function extractSingleFaceDescriptor(
  video: HTMLVideoElement
): Promise<FaceExtractionResult> {
  await loadFaceApiModels();
  const faceapi = await getFaceApi();

  if (video.readyState < 2 || video.videoWidth === 0) {
    throw new Error("Camera stream is still initializing. Please wait a moment.");
  }

  const options = new faceapi.TinyFaceDetectorOptions({
    inputSize: 320,
    scoreThreshold: 0.5,
  });

  const detections = await faceapi
    .detectAllFaces(video, options)
    .withFaceLandmarks()
    .withFaceDescriptors();

  if (detections.length === 0) {
    throw new Error(
      "No face detected. Center your face in good lighting and look straight at the camera."
    );
  }
  if (detections.length > 1) {
    throw new Error(
      "Multiple faces detected in frame. Ensure only you are visible in the camera."
    );
  }

  const [single] = detections;
  const snapshotDataUrl = captureVideoFrameDataUrl(video, 360, 0.68);

  return {
    descriptor: Array.from(single.descriptor),
    confidence: Number(single.detection.score.toFixed(3)),
    snapshotDataUrl,
  };
}

export async function verifyFaceAgainstStoredDescriptor(
  video: HTMLVideoElement,
  storedDescriptor: number[],
  maxDistanceThreshold = 0.52
): Promise<{
  matched: boolean;
  distance: number;
  similarityPercent: number;
  snapshotDataUrl: string;
}> {
  const live = await extractSingleFaceDescriptor(video);
  const faceapi = await getFaceApi();

  const liveVec = new Float32Array(live.descriptor);
  const storedVec = new Float32Array(storedDescriptor);

  if (liveVec.length !== storedVec.length) {
    throw new Error("Stored facial descriptor format mismatch.");
  }

  const distance = faceapi.euclideanDistance(liveVec, storedVec);
  const matched = distance <= maxDistanceThreshold;
  const similarityPercent = Math.max(
    0,
    Math.min(100, Math.round((1 - distance / 0.85) * 100))
  );

  return {
    matched,
    distance: Number(distance.toFixed(4)),
    similarityPercent,
    snapshotDataUrl: live.snapshotDataUrl,
  };
}
