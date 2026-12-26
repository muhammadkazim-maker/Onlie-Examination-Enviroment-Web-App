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

let activeTfBackend: string | null = null;
let forceCpuBackend = false;

let tinyPoseModelsLoaded = false;
let tinyPoseLoadingPromise: Promise<void> | null = null;
let cachedTfModule: typeof import("@tensorflow/tfjs") | null = null;

/**
 * Pure SSR-safe iOS / iPadOS WebKit detector.
 */
export function isIosSafariOrWebKitUserAgent(
  userAgent: string,
  maxTouchPoints = 0,
  platform = ""
): boolean {
  if (/iPhone|iPad|iPod/i.test(userAgent)) return true;
  if (
    (platform === "MacIntel" || /Macintosh/i.test(userAgent)) &&
    maxTouchPoints > 1
  ) {
    return true;
  }
  return false;
}

function isIosWebKitBrowser(): boolean {
  if (typeof navigator === "undefined") return false;
  return isIosSafariOrWebKitUserAgent(
    navigator.userAgent,
    typeof navigator.maxTouchPoints === "number" ? navigator.maxTouchPoints : 0,
    navigator.platform || ""
  );
}

function isMobileBrowser(): boolean {
  if (typeof navigator === "undefined") return false;
  if (isIosWebKitBrowser()) return true;
  return /Android|Mobile/i.test(navigator.userAgent);
}

/**
 * Strictly validates that a face descriptor is a 128-length array of finite numbers (no NaN/Infinity).
 */
export function isValidFaceDescriptor(desc: unknown): desc is number[] {
  return (
    Array.isArray(desc) &&
    desc.length === 128 &&
    desc.every((v) => typeof v === "number" && Number.isFinite(v))
  );
}

function isLowMemoryMobileBrowser(): boolean {
  if (!isMobileBrowser()) return false;
  const nav = navigator as Navigator & { deviceMemory?: number; hardwareConcurrency?: number };
  if (typeof nav.deviceMemory === "number" && nav.deviceMemory <= 4) return true;
  if (typeof nav.hardwareConcurrency === "number" && nav.hardwareConcurrency <= 4) return true;
  return false;
}

function withTimeout<T>(promise: PromiseLike<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(message));
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export function getActiveFaceBackend(): string | null {
  return activeTfBackend;
}

async function initTfBackendWithFallback(
  tf: typeof import("@tensorflow/tfjs"),
  onProgress?: (status: string) => void
): Promise<string> {
  const isIos = isIosWebKitBrowser();
  const isMobile = isMobileBrowser();
  // Explicitly skip WebGL on iOS/iPadOS Safari & mobile to avoid shader compilation hangs
  const candidates: Array<{ name: "webgl" | "wasm" | "cpu"; timeoutMs: number }> =
    isIos || isMobile || forceCpuBackend
      ? [
          { name: "wasm", timeoutMs: 5000 },
          { name: "cpu", timeoutMs: 5000 },
        ]
      : [
          { name: "webgl", timeoutMs: 5000 },
          { name: "wasm", timeoutMs: 5000 },
          { name: "cpu", timeoutMs: 5000 },
        ];

  for (const candidate of candidates) {
    try {
      if (candidate.name !== "webgl") {
        onProgress?.(`Switching to ${candidate.name.toUpperCase()} engine for stability...`);
      }
      // Wrap setBackend + ready() together in one hard 5000ms Promise.race per candidate
      await withTimeout(
        (async () => {
          if (tf.getBackend() !== candidate.name) {
            await tf.setBackend(candidate.name);
          }
          await tf.ready();
        })(),
        candidate.timeoutMs,
        `Backend ${candidate.name} initialization timed out.`
      );
      activeTfBackend = tf.getBackend() || candidate.name;
      return activeTfBackend;
    } catch (err) {
      console.warn(`TF.js backend "${candidate.name}" unavailable or timed out:`, err);
    }
  }

  activeTfBackend = tf.getBackend() || "cpu";
  return activeTfBackend;
}

async function getFaceApi(onProgress?: (status: string) => void): Promise<FaceApiModule> {
  if (typeof window === "undefined") {
    throw new Error("Face recognition runs only in the browser.");
  }
  if (!faceApiPromise) {
    faceApiPromise = (async () => {
      try {
        const tf = await import("@tensorflow/tfjs");
        cachedTfModule = tf;
        try {
          // Force single-threaded WASM — never depend on SharedArrayBuffer without COOP/COEP headers
          tf.env().set("WASM_HAS_MULTITHREAD_SUPPORT", false);
        } catch {
          // Ignore env flag error on older TF.js builds
        }
        try {
          const wasmMod = await import("@tensorflow/tfjs-backend-wasm");
          if (typeof wasmMod.setWasmPaths === "function") {
            wasmMod.setWasmPaths(TFJS_WASM_CDN_URI);
          }
          if (typeof wasmMod.setThreadsCount === "function") {
            wasmMod.setThreadsCount(1);
          }
        } catch {
          // Optional WASM backend registration
        }

        await initTfBackendWithFallback(tf, onProgress);

        const mod = (await import(
          "@vladmandic/face-api/dist/face-api.esm-nobundle.js"
        )) as unknown as FaceApiModule;
        return mod;
      } catch (err) {
        faceApiPromise = null;
        throw err;
      }
    })();
  }
  return faceApiPromise;
}

export interface FaceApiLoadOptions {
  timeoutMs?: number;
  onStage?: (stage: { percent: number; label: string }) => void;
}

async function loadModelWithRetry(loader: () => Promise<void>): Promise<void> {
  try {
    await loader();
  } catch {
    await loader();
  }
}

export async function loadFaceApiModels(
  onProgress?: (status: string) => void,
  options?: FaceApiLoadOptions
): Promise<void> {
  if (modelsLoaded) {
    options?.onStage?.({ percent: 100, label: "Ready — Look Straight" });
    return;
  }
  if (modelsLoadingPromise) return modelsLoadingPromise;

  const loadTimeoutMs = options?.timeoutMs ?? 45_000;

  modelsLoadingPromise = (async () => {
    try {
      options?.onStage?.({
        percent: 75,
        label: "Initializing verification engine...",
      });
      onProgress?.("Initializing verification engine...");
      const faceapi = await withTimeout(
        getFaceApi(onProgress),
        loadTimeoutMs,
        "Slow internet connection: verification engine took too long to initialize. Tap Retry Verification or use Upload Selfie Instead."
      );

      const loadFrom = async (baseUri: string) => {
        options?.onStage?.({
          percent: 40,
          label: "Loading face detector...",
        });
        onProgress?.("Loading face detector...");
        await loadModelWithRetry(() => faceapi.nets.tinyFaceDetector.loadFromUri(baseUri));

        options?.onStage?.({
          percent: 75,
          label: "Initializing verification engine...",
        });
        onProgress?.("Loading 68-point facial landmark net...");
        await loadModelWithRetry(() => faceapi.nets.faceLandmark68Net.loadFromUri(baseUri));
        onProgress?.("Loading facial identity recognition net...");
        await loadModelWithRetry(() => faceapi.nets.faceRecognitionNet.loadFromUri(baseUri));
      };

      try {
        await withTimeout(
          loadFrom(PRIMARY_CDN_MODEL_URI),
          loadTimeoutMs,
          "Slow internet connection: face models took too long to download."
        );
      } catch (primaryErr) {
        console.warn("Primary face-api CDN failed or timed out, trying fallback CDN:", primaryErr);
        onProgress?.("Retrying facial model download...");
        await withTimeout(
          loadFrom(FALLBACK_CDN_MODEL_URI),
          loadTimeoutMs,
          "Slow internet connection: the face scanner took too long to finish downloading. Tap Retry Verification or use Upload Selfie Instead."
        );
      }

      modelsLoaded = true;
      options?.onStage?.({ percent: 100, label: "Ready — Look Straight" });
      onProgress?.("Facial recognition ready.");
    } catch (err) {
      modelsLoadingPromise = null;
      throw err;
    }
  })();

  return modelsLoadingPromise;
}

/**
 * Loads ONLY lightweight TinyFaceDetector + faceLandmark68TinyNet for non-blocking
 * live pose fallback on iOS Safari if MediaPipe stalls twice. Never loads faceRecognitionNet.
 */
export async function loadFaceApiTinyPoseModels(
  onProgress?: (status: string) => void
): Promise<void> {
  if (tinyPoseModelsLoaded) return;
  if (tinyPoseLoadingPromise) return tinyPoseLoadingPromise;

  const loadTimeoutMs = 45_000;
  tinyPoseLoadingPromise = (async () => {
    try {
      const faceapi = await withTimeout(
        getFaceApi(onProgress),
        loadTimeoutMs,
        "Fallback face engine timed out."
      );
      const loadFrom = async (baseUri: string) => {
        if (!faceapi.nets.tinyFaceDetector.isLoaded) {
          await loadModelWithRetry(() => faceapi.nets.tinyFaceDetector.loadFromUri(baseUri));
        }
        if (!faceapi.nets.faceLandmark68TinyNet.isLoaded) {
          await loadModelWithRetry(() => faceapi.nets.faceLandmark68TinyNet.loadFromUri(baseUri));
        }
      };
      try {
        await withTimeout(loadFrom(PRIMARY_CDN_MODEL_URI), loadTimeoutMs, "Fallback pose models timed out.");
      } catch {
        await withTimeout(loadFrom(FALLBACK_CDN_MODEL_URI), loadTimeoutMs, "Fallback pose models mirror timed out.");
      }
      tinyPoseModelsLoaded = true;
    } catch (err) {
      tinyPoseLoadingPromise = null;
      throw err;
    }
  })();

  return tinyPoseLoadingPromise;
}

export interface FaceApiFallbackPoseResult {
  faceCount: number;
  landmarks: Array<{ x: number; y: number; z: number }>;
  box: {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    width: number;
    height: number;
    centerX: number;
    centerY: number;
  } | null;
  yawDeg: number;
  pitchDeg: number;
  screenYawOffset: number;
  faceTurnRatio: number;
  verticalRatio: number;
  inferenceMs: number;
}

/**
 * Lightweight single-frame pose detector running TinyFaceDetector(160, 0.35) +
 * faceLandmark68TinyNet on a reusable 2D canvas (never live <video>), wrapped in
 * TF.js tensor scope cleanup and a hard 3500ms timeout.
 */
export async function detectPoseFromCanvasWithFaceApi(
  canvas: HTMLCanvasElement,
  options?: { timeoutMs?: number; isMirrored?: boolean }
): Promise<FaceApiFallbackPoseResult | null> {
  if (typeof window === "undefined" || !canvas || canvas.width <= 0 || canvas.height <= 0) {
    return null;
  }
  const timeoutMs = options?.timeoutMs ?? 3500;
  const isMirrored = options?.isMirrored ?? true;
  const startedAt = performance.now();

  await loadFaceApiTinyPoseModels();
  const faceapi = await getFaceApi();
  const tf = cachedTfModule;
  const opts = new faceapi.TinyFaceDetectorOptions({
    inputSize: 160,
    scoreThreshold: 0.35,
  });

  if (tf) tf.engine().startScope();
  try {
    const detections = await withTimeout(
      faceapi.detectAllFaces(canvas, opts).withFaceLandmarks(true).run(),
      timeoutMs,
      "Fallback face pose inference timed out."
    );
    const inferenceMs = Math.max(1, performance.now() - startedAt);
    if (!detections || detections.length === 0) {
      return {
        faceCount: 0,
        landmarks: [],
        box: null,
        yawDeg: 0,
        pitchDeg: 0,
        screenYawOffset: 0,
        faceTurnRatio: 0,
        verticalRatio: 0.38,
        inferenceMs,
      };
    }

    const primary = detections[0];
    const cw = Math.max(1, canvas.width);
    const ch = Math.max(1, canvas.height);
    const b = primary.detection.box;
    const minX = Math.max(0, Math.min(1, b.x / cw));
    const minY = Math.max(0, Math.min(1, b.y / ch));
    const maxX = Math.max(minX + 0.01, Math.min(1, (b.x + b.width) / cw));
    const maxY = Math.max(minY + 0.01, Math.min(1, (b.y + b.height) / ch));
    const pts = primary.landmarks.positions.map((p) => ({
      x: Math.max(0, Math.min(1, p.x / cw)),
      y: Math.max(0, Math.min(1, p.y / ch)),
      z: 0,
    }));

    // 68-landmark geometry: jaw left(0), jaw right(16), chin(8), nose tip(30), eyes(36, 45)
    const jawL = pts[0];
    const jawR = pts[16];
    const chin = pts[8];
    const nose = pts[30];
    const eyeL = pts[36];
    const eyeR = pts[45];
    const toScreenX = (x: number) => (isMirrored ? 1 - x : x);

    let screenYawOffset = 0;
    let faceTurnRatio = 0;
    let yawDeg = 0;
    if (jawL && jawR && nose) {
      const lx = toScreenX(jawL.x);
      const rx = toScreenX(jawR.x);
      const nx = toScreenX(nose.x);
      const leftX = Math.min(lx, rx);
      const rightX = Math.max(lx, rx);
      const faceW = Math.max(0.08, rightX - leftX);
      const midX = (leftX + rightX) * 0.5;
      screenYawOffset = Number(((nx - midX) / faceW).toFixed(4));
      const dL = Math.abs(nx - leftX);
      const dR = Math.abs(rightX - nx);
      faceTurnRatio = Number(((dL - dR) / Math.max(1e-4, dL + dR)).toFixed(4));
      yawDeg = Number((screenYawOffset * 85).toFixed(1));
    }

    let verticalRatio = 0.38;
    let pitchDeg = 0;
    if (eyeL && eyeR && nose && chin) {
      const eyeMidY = (eyeL.y + eyeR.y) * 0.5;
      const denom = Math.max(0.05, chin.y - eyeMidY);
      verticalRatio = Number(((nose.y - eyeMidY) / denom).toFixed(4));
      pitchDeg = Number(((0.38 - verticalRatio) * 95).toFixed(1));
    }

    return {
      faceCount: detections.length,
      landmarks: pts,
      box: {
        minX,
        minY,
        maxX,
        maxY,
        width: maxX - minX,
        height: maxY - minY,
        centerX: (minX + maxX) * 0.5,
        centerY: (minY + maxY) * 0.5,
      },
      yawDeg,
      pitchDeg,
      screenYawOffset,
      faceTurnRatio,
      verticalRatio,
      inferenceMs,
    };
  } catch {
    return null;
  } finally {
    if (tf) tf.engine().endScope();
  }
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

function estimateDataUrlBytes(dataUrl: string): number {
  const commaIdx = dataUrl.indexOf(",");
  if (commaIdx < 0) return dataUrl.length;
  return Math.ceil(((dataUrl.length - commaIdx - 1) * 3) / 4);
}

export function captureVideoFrameDataUrl(
  video: HTMLVideoElement,
  maxWidth = 480,
  quality = 0.65,
  reusableCanvas?: HTMLCanvasElement | null,
  maxBytes?: number
): string {
  const first = captureSourceFrameDataUrl(
    video,
    video.videoWidth || 480,
    video.videoHeight || 360,
    maxWidth,
    quality,
    reusableCanvas
  );
  if (!maxBytes || !first || estimateDataUrlBytes(first) <= maxBytes) {
    return first;
  }
  const fallbackQualities = [Math.min(quality - 0.12, 0.55), 0.45, 0.36];
  let best = first;
  for (const q of fallbackQualities) {
    if (q <= 0.2) continue;
    const candidate = captureSourceFrameDataUrl(
      video,
      video.videoWidth || 480,
      video.videoHeight || 360,
      maxWidth,
      q,
      reusableCanvas
    );
    if (candidate) {
      best = candidate;
      if (estimateDataUrlBytes(candidate) <= maxBytes) {
        return candidate;
      }
    }
  }
  return best;
}

/**
 * Non-blocking async evidence snapshot encoder using `canvas.toBlob(..., "image/jpeg", quality)`
 * (with `toDataURL` fallback only if `toBlob` is unsupported) so JPEG compression never blocks the 60fps UI thread.
 * When `maxBytes` is provided (e.g. 35_000), automatically steps down JPEG quality if needed to stay under cap.
 */
export function captureVideoFrameBlobDataUrl(
  video: HTMLVideoElement,
  maxWidth = 480,
  quality = 0.65,
  reusableCanvas?: HTMLCanvasElement | null,
  maxBytes = 35_000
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

      const readBlob = (blob: Blob) => {
        const reader = new FileReader();
        reader.onloadend = () => {
          resolve(typeof reader.result === "string" ? reader.result : null);
        };
        reader.onerror = () => {
          resolve(null);
        };
        reader.readAsDataURL(blob);
      };

      const encodeAtQuality = (q: number, attemptIndex: number) => {
        if (typeof canvas.toBlob === "function") {
          canvas.toBlob(
            (blob) => {
              if (!blob) {
                try {
                  resolve(canvas.toDataURL("image/jpeg", q));
                } catch {
                  resolve(null);
                }
                return;
              }
              if (maxBytes > 0 && blob.size > maxBytes && attemptIndex < 2) {
                const nextQ = attemptIndex === 0 ? Math.min(q - 0.12, 0.52) : 0.42;
                encodeAtQuality(Math.max(0.35, nextQ), attemptIndex + 1);
                return;
              }
              readBlob(blob);
            },
            "image/jpeg",
            q
          );
        } else {
          let dataUrl = canvas.toDataURL("image/jpeg", q);
          if (maxBytes > 0 && estimateDataUrlBytes(dataUrl) > maxBytes) {
            dataUrl = canvas.toDataURL("image/jpeg", Math.min(q - 0.12, 0.5));
          }
          resolve(dataUrl);
        }
      };

      encodeAtQuality(quality, 0);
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
  snapshotHeight: number,
  preferredInputSize?: number,
  onStage?: (stage: { percent: number; label: string }) => void
): Promise<FaceExtractionResult> {
  await loadFaceApiModels(undefined, { timeoutMs: 45_000, onStage });
  const faceapi = await getFaceApi();
  const isMobile = isMobileBrowser();
  const inputSize =
    preferredInputSize ?? (isIosWebKitBrowser() || isLowMemoryMobileBrowser() ? 160 : isMobile ? 224 : 320);

  const options = new faceapi.TinyFaceDetectorOptions({
    inputSize,
    scoreThreshold: isMobile ? 0.35 : 0.45,
  });

  const tf = cachedTfModule;
  if (tf) tf.engine().startScope();
  let detections;
  try {
    detections = await withTimeout(
      faceapi
        .detectAllFaces(input, options)
        .withFaceLandmarks()
        .withFaceDescriptors()
        .run(),
      15_000,
      "Face ID extraction timed out."
    );
  } finally {
    if (tf) tf.engine().endScope();
  }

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
  const rawDescriptor = Array.from(single.descriptor);
  if (!isValidFaceDescriptor(rawDescriptor)) {
    throw new Error("Could not extract a valid 128-D face signature. Please retake in better lighting.");
  }
  const snapshotDataUrl = captureSourceFrameDataUrl(
    input,
    snapshotWidth,
    snapshotHeight,
    320,
    0.6
  );

  return {
    descriptor: rawDescriptor,
    confidence: Number(single.detection.score.toFixed(3)),
    snapshotDataUrl,
  };
}

let verifyCanvasContextLostBound = false;

function ensureVerifyCanvas(): HTMLCanvasElement | null {
  if (typeof document === "undefined") return null;
  if (!fastVerifyCanvas) {
    fastVerifyCanvas = document.createElement("canvas");
    verifyCanvasContextLostBound = false;
  }
  if (!verifyCanvasContextLostBound) {
    verifyCanvasContextLostBound = true;
    fastVerifyCanvas.addEventListener(
      "webglcontextlost",
      (event) => {
        event.preventDefault();
        forceCpuBackend = true;
        void switchFaceRecognitionToCpuFallback();
      },
      false
    );
  }
  return fastVerifyCanvas;
}

async function switchFaceRecognitionToCpuFallback(): Promise<void> {
  try {
    const tf = await import("@tensorflow/tfjs");
    for (const backend of ["wasm", "cpu"] as const) {
      try {
        await withTimeout(
          (async () => {
            if (tf.getBackend() !== backend) {
              await tf.setBackend(backend);
            }
            await tf.ready();
          })(),
          5000,
          `TF.js ${backend} fallback timed out.`
        );
        activeTfBackend = tf.getBackend() || backend;
        return;
      } catch {
        // Try next backend
      }
    }
  } catch {
    // Ignore fallback switch errors
  }
}

function drawVideoToReusableVerifyCanvas(
  video: HTMLVideoElement,
  maxWidth = 320
): HTMLCanvasElement | null {
  if (typeof document === "undefined" || video.readyState < 2 || video.videoWidth <= 0) {
    return null;
  }
  const canvas = ensureVerifyCanvas();
  if (!canvas) return null;
  const scale = Math.min(1, maxWidth / (video.videoWidth || 640));
  const targetW = Math.max(128, Math.round((video.videoWidth || 640) * scale));
  const targetH = Math.max(96, Math.round((video.videoHeight || 480) * scale));
  if (canvas.width !== targetW) canvas.width = targetW;
  if (canvas.height !== targetH) canvas.height = targetH;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, targetW, targetH);
  return canvas;
}

export async function extractSingleFaceDescriptor(
  video: HTMLVideoElement
): Promise<FaceExtractionResult> {
  if (video.readyState < 2 || video.videoWidth === 0) {
    throw new Error("Camera stream is still initializing. Please wait a moment.");
  }

  const canvas = drawVideoToReusableVerifyCanvas(video, 320);
  if (canvas) {
    return extractDescriptorFromInput(
      canvas,
      canvas.width,
      canvas.height,
      isLowMemoryMobileBrowser() ? 160 : 224
    );
  }

  return extractDescriptorFromInput(
    video,
    video.videoWidth,
    video.videoHeight,
    isLowMemoryMobileBrowser() ? 160 : 224
  );
}

async function fileToScaledCanvas(file: File, maxDimension = 640): Promise<HTMLCanvasElement> {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Unable to initialize image canvas in browser.");
  }

  // Prefer createImageBitmap so mobile EXIF portrait orientation is preserved
  if (typeof createImageBitmap === "function") {
    try {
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
    } catch {
      // Fall through cleanly to HTMLImageElement + object URL path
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
  file: File,
  options?: { onStage?: (stage: { percent: number; label: string }) => void }
): Promise<FaceExtractionResult> {
  if (!file.type.startsWith("image/") && !/\.(jpe?g|png|webp|heic|heif)$/i.test(file.name)) {
    throw new Error("Please select or capture a valid image selfie.");
  }
  options?.onStage?.({ percent: 15, label: "Preparing photo..." });
  const canvas = await fileToScaledCanvas(file, 640);
  try {
    return await extractDescriptorFromInput(
      canvas,
      canvas.width,
      canvas.height,
      undefined,
      options?.onStage
    );
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * Extracts a single 128-D descriptor ONCE from a pre-captured static 224x224 frontal
 * canvas after MediaPipe and camera tracks have been fully stopped and closed.
 * Falls back cleanly to WASM/CPU if WebGL stalls or drops context.
 */
export async function extractSingleFaceDescriptorFromCanvas(
  canvas: HTMLCanvasElement,
  options?: { inferenceTimeoutMs?: number }
): Promise<number[] | null> {
  if (typeof window === "undefined" || !canvas || canvas.width <= 0 || canvas.height <= 0) {
    return null;
  }

  const inferenceTimeoutMs = options?.inferenceTimeoutMs ?? 3500;
  let contextLost = false;
  const onContextLost = (event: Event) => {
    event.preventDefault();
    contextLost = true;
    forceCpuBackend = true;
  };
  canvas.addEventListener("webglcontextlost", onContextLost, false);

  const runOnce = async (inputSize: number, scoreThreshold: number): Promise<number[] | null> => {
    const faceapi = await getFaceApi();
    const tf = cachedTfModule;
    const opts = new faceapi.TinyFaceDetectorOptions({
      inputSize,
      scoreThreshold,
    });
    if (tf) tf.engine().startScope();
    try {
      const detection = await withTimeout(
        faceapi
          .detectSingleFace(canvas, opts)
          .withFaceLandmarks()
          .withFaceDescriptor()
          .run(),
        inferenceTimeoutMs,
        "Descriptor extraction timed out."
      );
      if (detection?.descriptor) {
        const arr = Array.from(detection.descriptor);
        if (isValidFaceDescriptor(arr)) {
          return arr;
        }
      }
      return null;
    } finally {
      if (tf) tf.engine().endScope();
    }
  };

  try {
    await loadFaceApiModels();
    const inputSize = isIosWebKitBrowser() || isLowMemoryMobileBrowser() ? 160 : 224;
    try {
      const desc = await runOnce(inputSize, 0.35);
      if (desc) return desc;
    } catch {
      forceCpuBackend = true;
      await switchFaceRecognitionToCpuFallback();
    }

    if (contextLost || activeTfBackend === "webgl") {
      await switchFaceRecognitionToCpuFallback();
    }

    try {
      return await runOnce(160, 0.25);
    } catch {
      return null;
    }
  } catch {
    return null;
  } finally {
    canvas.removeEventListener("webglcontextlost", onContextLost, false);
  }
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

export function disposeFaceVerifyCanvas(): void {
  if (fastVerifyCanvas) {
    fastVerifyCanvas.width = 0;
    fastVerifyCanvas.height = 0;
    fastVerifyCanvas = null;
    verifyCanvasContextLostBound = false;
  }
}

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

    // Draw frame to a downscaled reusable offscreen canvas (max 320px wide) so TF.js
    // never contends with MediaPipe's WebGL texture binding on the live <video> element.
    const canvas = drawVideoToReusableVerifyCanvas(video, 320);
    if (!canvas) return null;

    const isLowMem = isLowMemoryMobileBrowser();
    const isMobile = isMobileBrowser();
    const primaryInputSize = isLowMem ? 160 : isMobile ? 224 : 320;
    const primaryOpts = new faceapi.TinyFaceDetectorOptions({
      inputSize: primaryInputSize,
      scoreThreshold: 0.45,
    });
    let detection = await withTimeout(
      faceapi
        .detectSingleFace(canvas, primaryOpts)
        .withFaceLandmarks()
        .withFaceDescriptor()
        .run(),
      isMobile ? 6500 : 8000,
      "Descriptor extraction timed out."
    );

    if (!detection && !isLowMem) {
      const fallbackOpts = new faceapi.TinyFaceDetectorOptions({
        inputSize: isMobile ? 160 : 224,
        scoreThreshold: 0.3,
      });
      detection = await withTimeout(
        faceapi
          .detectSingleFace(canvas, fallbackOpts)
          .withFaceLandmarks()
          .withFaceDescriptor()
          .run(),
        isMobile ? 5500 : 7000,
        "Descriptor fallback extraction timed out."
      );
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
 * Fast Face-API fallback multi-face detector (`inputSize: 224`, `scoreThreshold: 0.55`)
 * used when MediaPipe FaceLandmarker is unavailable. Returns normalized bounding boxes with detector confidence scores.
 */
export async function detectFastFaceBoxesFallback(
  video: HTMLVideoElement
): Promise<Array<{ minX: number; minY: number; maxX: number; maxY: number; area: number; score?: number }>> {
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
      scoreThreshold: 0.55,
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
        const rawScore = typeof det.score === "number" && Number.isFinite(det.score) ? det.score : undefined;
        return { minX, minY, maxX, maxY, area, score: rawScore };
      })
      .filter((b) => b.maxX > b.minX && b.maxY > b.minY && b.area > 0);
  } catch {
    return [];
  }
}
