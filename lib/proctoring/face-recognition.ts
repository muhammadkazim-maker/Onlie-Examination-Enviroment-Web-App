import type * as FaceApiTypes from "@vladmandic/face-api";

type FaceApiModule = typeof FaceApiTypes;

let faceApiPromise: Promise<FaceApiModule> | null = null;
let modelsLoaded = false;
let modelsLoadingPromise: Promise<void> | null = null;

const PRIMARY_CDN_MODEL_URI =
  "https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.15/model";
const FALLBACK_CDN_MODEL_URI =
  "https://unpkg.com/@vladmandic/face-api@1.7.15/model";
const TFJS_WASM_CDN_URI =
  "https://cdn.jsdelivr.net/npm/@tensorflow/tfjs-backend-wasm@4.22.0/dist/";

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
          wasmMod.setWasmPaths(TFJS_WASM_CDN_URI);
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
        await loadFrom(PRIMARY_CDN_MODEL_URI);
      } catch (primaryErr) {
        console.warn("Primary face-api CDN failed, trying fallback CDN:", primaryErr);
        await loadFrom(FALLBACK_CDN_MODEL_URI);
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

export function captureSourceFrameDataUrl(
  source: HTMLVideoElement | HTMLCanvasElement,
  sourceWidth: number,
  sourceHeight: number,
  maxWidth = 640,
  quality = 0.78,
  reusableCanvas?: HTMLCanvasElement | null
): string {
  const width = sourceWidth || 640;
  const height = sourceHeight || 480;
  const scale = Math.min(1, maxWidth / width);
  const canvas = reusableCanvas ?? document.createElement("canvas");
  const targetW = Math.max(1, Math.round(width * scale));
  const targetH = Math.max(1, Math.round(height * scale));
  if (canvas.width !== targetW) canvas.width = targetW;
  if (canvas.height !== targetH) canvas.height = targetH;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", quality);
}

export function captureVideoFrameDataUrl(
  video: HTMLVideoElement,
  maxWidth = 640,
  quality = 0.78,
  reusableCanvas?: HTMLCanvasElement | null
): string {
  return captureSourceFrameDataUrl(
    video,
    video.videoWidth || 640,
    video.videoHeight || 480,
    maxWidth,
    quality,
    reusableCanvas
  );
}

/**
 * Non-blocking async evidence snapshot encoder using `canvas.toBlob(..., "image/jpeg", quality)`
 * (with `toDataURL` fallback only if `toBlob` is unsupported) so JPEG compression never blocks the 60fps UI thread.
 */
export function captureVideoFrameBlobDataUrl(
  video: HTMLVideoElement,
  maxWidth = 320,
  quality = 0.5,
  reusableCanvas?: HTMLCanvasElement | null
): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      if (
        !video ||
        video.readyState < 2 ||
        video.videoWidth <= 0 ||
        video.videoHeight <= 0 ||
        typeof document === "undefined"
      ) {
        resolve(null);
        return;
      }

      const width = video.videoWidth || 480;
      const height = video.videoHeight || 360;
      const scale = Math.min(1, maxWidth / width);
      const canvas = reusableCanvas ?? document.createElement("canvas");
      const targetW = Math.max(1, Math.round(width * scale));
      const targetH = Math.max(1, Math.round(height * scale));
      if (canvas.width !== targetW) canvas.width = targetW;
      if (canvas.height !== targetH) canvas.height = targetH;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        resolve(null);
        return;
      }
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

      if (typeof canvas.toBlob === "function") {
        canvas.toBlob(
          (blob) => {
            if (!blob) {
              try {
                resolve(canvas.toDataURL("image/jpeg", quality));
              } catch {
                resolve(null);
              }
              return;
            }
            const reader = new FileReader();
            reader.onloadend = () => {
              resolve(typeof reader.result === "string" ? reader.result : null);
            };
            reader.onerror = () => {
              resolve(null);
            };
            reader.readAsDataURL(blob);
          },
          "image/jpeg",
          quality
        );
      } else {
        resolve(canvas.toDataURL("image/jpeg", quality));
      }
    } catch {
      resolve(null);
    }
  });
}

export interface FaceExtractionResult {
  descriptor: number[];
  confidence: number;
  snapshotDataUrl: string;
}

async function extractDescriptorFromInput(
  input: HTMLVideoElement | HTMLCanvasElement,
  snapshotWidth: number,
  snapshotHeight: number
): Promise<FaceExtractionResult> {
  await loadFaceApiModels();
  const faceapi = await getFaceApi();

  const options = new faceapi.TinyFaceDetectorOptions({
    inputSize: 320,
    scoreThreshold: 0.45,
  });

  const detections = await faceapi
    .detectAllFaces(input, options)
    .withFaceLandmarks()
    .withFaceDescriptors();

  if (detections.length === 0) {
    throw new Error(
      "No face detected. Center your face in good lighting and look straight at the camera."
    );
  }
  if (detections.length > 1) {
    throw new Error(
      "Multiple faces detected in frame. Ensure only you are visible in the photo."
    );
  }

  const [single] = detections;
  const snapshotDataUrl = captureSourceFrameDataUrl(
    input,
    snapshotWidth,
    snapshotHeight,
    320,
    0.6
  );

  return {
    descriptor: Array.from(single.descriptor),
    confidence: Number(single.detection.score.toFixed(3)),
    snapshotDataUrl,
  };
}

export async function extractSingleFaceDescriptor(
  video: HTMLVideoElement
): Promise<FaceExtractionResult> {
  if (video.readyState < 2 || video.videoWidth === 0) {
    throw new Error("Camera stream is still initializing. Please wait a moment.");
  }

  return extractDescriptorFromInput(
    video,
    video.videoWidth,
    video.videoHeight
  );
}

async function fileToScaledCanvas(file: File, maxDimension = 720): Promise<HTMLCanvasElement> {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Unable to initialize image canvas in browser.");
  }

  // Prefer createImageBitmap so mobile EXIF portrait orientation is preserved
  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(file);
    try {
      const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      return canvas;
    } finally {
      bitmap.close();
    }
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("Could not read selected photo."));
      image.src = objectUrl;
    });
    const scale = Math.min(1, maxDimension / Math.max(img.naturalWidth, img.naturalHeight));
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function extractSingleFaceDescriptorFromFile(
  file: File
): Promise<FaceExtractionResult> {
  if (!file.type.startsWith("image/") && !/\.(jpe?g|png|webp|heic|heif)$/i.test(file.name)) {
    throw new Error("Please select or capture a valid image selfie.");
  }
  const canvas = await fileToScaledCanvas(file, 720);
  return extractDescriptorFromInput(canvas, canvas.width, canvas.height);
}

export function compareFaceDescriptors(
  liveDescriptor: number[],
  storedDescriptor: number[],
  maxDistanceThreshold = 0.55
): {
  matched: boolean;
  distance: number;
  cosineSimilarity: number;
  similarityPercent: number;
} {
  const len = Math.min(liveDescriptor.length, storedDescriptor.length);
  if (len === 0 || liveDescriptor.length !== storedDescriptor.length) {
    return {
      matched: false,
      distance: 1,
      cosineSimilarity: 0,
      similarityPercent: 0,
    };
  }

  let sumSq = 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i += 1) {
    const a = liveDescriptor[i] ?? 0;
    const b = storedDescriptor[i] ?? 0;
    const diff = a - b;
    sumSq += diff * diff;
    dot += a * b;
    normA += a * a;
    normB += b * b;
  }
  const distance = Math.sqrt(sumSq);
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  const cosineSimilarity = denom > 1e-8 ? Math.max(-1, Math.min(1, dot / denom)) : 0;
  const matched =
    distance <= maxDistanceThreshold && cosineSimilarity >= 0.72;

  // Calibrated mapping around 0.55 Euclidean threshold:
  // - distance <= 0.40: 88%..99% (strong match)
  // - distance 0.40..maxDistanceThreshold (0.55): 70%..88% (Verified)
  // - distance > 0.55: drops below 65% immediately (Mismatch)
  const threshold = Math.max(0.35, maxDistanceThreshold);
  let similarityPercent: number;
  if (distance <= 0.4) {
    similarityPercent = Math.round(99 - (distance / 0.4) * 11);
  } else if (distance <= threshold) {
    const span = Math.max(0.05, threshold - 0.4);
    similarityPercent = Math.round(88 - ((distance - 0.4) / span) * 18);
  } else {
    similarityPercent = Math.round(
      64 - ((distance - threshold) / 0.25) * 55
    );
  }
  similarityPercent = Math.max(0, Math.min(100, similarityPercent));

  return {
    matched,
    distance: Number(distance.toFixed(4)),
    cosineSimilarity: Number(cosineSimilarity.toFixed(4)),
    similarityPercent,
  };
}

/**
 * Compares a live 128-D face embedding against the student's enrolled Supabase
 * face_descriptor (primary authority, falling back to sessionDescriptor only if
 * no enrolledDescriptor exists).
 */
export function compareDualAnchorFaceDescriptors(params: {
  liveDescriptor: number[];
  enrolledDescriptor?: number[] | null;
  sessionDescriptor?: number[] | null;
  maxDistanceThreshold?: number;
}): {
  matched: boolean;
  distance: number;
  cosineSimilarity: number;
  similarityPercent: number;
  anchorUsed: "enrolled" | "session" | "none";
} {
  const {
    liveDescriptor,
    enrolledDescriptor,
    sessionDescriptor,
    maxDistanceThreshold = 0.55,
  } = params;

  if (enrolledDescriptor && enrolledDescriptor.length === 128) {
    const enrolledCmp = compareFaceDescriptors(
      liveDescriptor,
      enrolledDescriptor,
      maxDistanceThreshold
    );
    return { ...enrolledCmp, anchorUsed: "enrolled" };
  }

  if (sessionDescriptor && sessionDescriptor.length === 128) {
    const sessionCmp = compareFaceDescriptors(
      liveDescriptor,
      sessionDescriptor,
      maxDistanceThreshold
    );
    return { ...sessionCmp, anchorUsed: "session" };
  }

  return {
    matched: false,
    distance: 1,
    cosineSimilarity: 0,
    similarityPercent: 0,
    anchorUsed: "none",
  };
}

let fastVerifyCanvas: HTMLCanvasElement | null = null;

export async function extractFastFaceDescriptor(
  video: HTMLVideoElement
): Promise<number[] | null> {
  try {
    if (
      typeof document === "undefined" ||
      video.readyState < 2 ||
      video.videoWidth <= 0 ||
      video.videoHeight <= 0
    ) {
      return null;
    }
    await loadFaceApiModels();
    const faceapi = await getFaceApi();

    // Draw frame to an offscreen canvas first so TensorFlow.js never contends
    // with MediaPipe's WebGL texture binding on the live <video> element.
    if (!fastVerifyCanvas) {
      fastVerifyCanvas = document.createElement("canvas");
    }
    const targetW = 320;
    const scale = targetW / (video.videoWidth || 640);
    const targetH = Math.max(180, Math.round((video.videoHeight || 480) * scale));
    if (fastVerifyCanvas.width !== targetW) fastVerifyCanvas.width = targetW;
    if (fastVerifyCanvas.height !== targetH) fastVerifyCanvas.height = targetH;
    const ctx = fastVerifyCanvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, targetW, targetH);

    const primaryOpts = new faceapi.TinyFaceDetectorOptions({
      inputSize: 320,
      scoreThreshold: 0.3,
    });
    let detection = await faceapi
      .detectSingleFace(fastVerifyCanvas, primaryOpts)
      .withFaceLandmarks()
      .withFaceDescriptor();

    if (!detection) {
      const fallbackOpts = new faceapi.TinyFaceDetectorOptions({
        inputSize: 224,
        scoreThreshold: 0.22,
      });
      detection = await faceapi
        .detectSingleFace(fastVerifyCanvas, fallbackOpts)
        .withFaceLandmarks()
        .withFaceDescriptor();
    }

    if (!detection) return null;
    return Array.from(detection.descriptor);
  } catch {
    return null;
  }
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
  if (live.descriptor.length !== storedDescriptor.length) {
    throw new Error("Stored facial descriptor format mismatch.");
  }

  const comparison = compareFaceDescriptors(
    live.descriptor,
    storedDescriptor,
    maxDistanceThreshold
  );

  return {
    ...comparison,
    snapshotDataUrl: live.snapshotDataUrl,
  };
}

/**
 * Fast Face-API fallback multi-face detector (`inputSize: 224`, `scoreThreshold: 0.35`)
 * used when MediaPipe FaceLandmarker is unavailable. Returns normalized bounding boxes.
 */
export async function detectFastFaceBoxesFallback(
  video: HTMLVideoElement
): Promise<Array<{ minX: number; minY: number; maxX: number; maxY: number; area: number }>> {
  try {
    if (
      typeof document === "undefined" ||
      video.readyState < 2 ||
      video.videoWidth <= 0 ||
      video.videoHeight <= 0
    ) {
      return [];
    }
    await loadFaceApiModels();
    const faceapi = await getFaceApi();
    if (!fastVerifyCanvas) {
      fastVerifyCanvas = document.createElement("canvas");
    }
    const targetW = 224;
    const scale = targetW / (video.videoWidth || 640);
    const targetH = Math.max(126, Math.round((video.videoHeight || 480) * scale));
    if (fastVerifyCanvas.width !== targetW) fastVerifyCanvas.width = targetW;
    if (fastVerifyCanvas.height !== targetH) fastVerifyCanvas.height = targetH;
    const ctx = fastVerifyCanvas.getContext("2d");
    if (!ctx) return [];
    ctx.drawImage(video, 0, 0, targetW, targetH);

    const opts = new faceapi.TinyFaceDetectorOptions({
      inputSize: 224,
      scoreThreshold: 0.35,
    });
    const detections = await faceapi.detectAllFaces(fastVerifyCanvas, opts);
    return detections
      .map((det) => {
        const b = det.box;
        const minX = Math.max(0, b.x / targetW);
        const minY = Math.max(0, b.y / targetH);
        const maxX = Math.min(1, (b.x + b.width) / targetW);
        const maxY = Math.min(1, (b.y + b.height) / targetH);
        const area = Math.max(0, maxX - minX) * Math.max(0, maxY - minY);
        return { minX, minY, maxX, maxY, area };
      })
      .filter((b) => b.maxX > b.minX && b.maxY > b.minY && b.area > 0);
  } catch {
    return [];
  }
}
