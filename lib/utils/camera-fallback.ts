import type { CameraRecoveryErrorKind } from "./browser-env";
import { analyzeFrameLighting, type LightingAnalysis } from "./lighting-check";

export interface LiveCameraSupport {
  isSecureContext: boolean;
  hasGetUserMedia: boolean;
}

export const DEFAULT_LIVE_CAMERA_SUPPORT: LiveCameraSupport = {
  isSecureContext: true,
  hasGetUserMedia: true,
};

export interface FaceCaptureUiModeInput {
  isInAppBrowser: boolean;
  isSecureContext: boolean;
  hasGetUserMedia: boolean;
  cameraErrorKind: CameraRecoveryErrorKind;
}

export interface FaceCaptureUiMode {
  mode: "live" | "quick_selfie";
  reason: CameraRecoveryErrorKind;
  showRetryCamera: boolean;
  showPoseStrip: boolean;
  showSwitchToLiveCamera: boolean;
}

export interface ProcessedSelfieResult {
  dataUrl: string;
  width: number;
  height: number;
  lighting: LightingAnalysis;
}

/**
 * Pure resolver determining whether FaceCaptureCard renders Live Camera Mode
 * or the zero-dead-end Quick Selfie Verification fallback.
 */
export function resolveFaceCaptureUiMode(
  input: FaceCaptureUiModeInput
): FaceCaptureUiMode {
  if (input.isInAppBrowser) {
    return {
      mode: "quick_selfie",
      reason: "in_app",
      showRetryCamera: false,
      showPoseStrip: false,
      showSwitchToLiveCamera: false,
    };
  }

  if (!input.isSecureContext || !input.hasGetUserMedia) {
    return {
      mode: "quick_selfie",
      reason: "insecure",
      showRetryCamera: false,
      showPoseStrip: false,
      showSwitchToLiveCamera: false,
    };
  }

  if (input.cameraErrorKind && input.cameraErrorKind !== "none") {
    const canRetryLive = input.cameraErrorKind !== "not_found";
    return {
      mode: "quick_selfie",
      reason: input.cameraErrorKind,
      showRetryCamera: canRetryLive,
      showPoseStrip: false,
      showSwitchToLiveCamera: canRetryLive,
    };
  }

  return {
    mode: "live",
    reason: "none",
    showRetryCamera: false,
    showPoseStrip: true,
    showSwitchToLiveCamera: false,
  };
}

/**
 * Client-only detector for secure context & live `getUserMedia` support.
 * Call strictly inside `useEffect` or click handlers to avoid hydration mismatch.
 */
export function readLiveCameraSupport(): LiveCameraSupport {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return DEFAULT_LIVE_CAMERA_SUPPORT;
  }

  let isSecureContext = false;
  try {
    isSecureContext = Boolean(window.isSecureContext);
  } catch {
    isSecureContext = false;
  }

  let hasGetUserMedia = false;
  try {
    hasGetUserMedia =
      typeof navigator.mediaDevices?.getUserMedia === "function";
  } catch {
    hasGetUserMedia = false;
  }

  return { isSecureContext, hasGetUserMedia };
}

/**
 * Computes scaled dimensions preserving aspect ratio within `maxDimension`.
 */
export function computeScaledDimensions(
  width: number,
  height: number,
  maxDimension = 640
): { width: number; height: number } {
  const safeW = Number.isFinite(width) && width > 0 ? Math.round(width) : 0;
  const safeH = Number.isFinite(height) && height > 0 ? Math.round(height) : 0;
  if (safeW <= 0 || safeH <= 0) {
    return { width: 0, height: 0 };
  }
  const longest = Math.max(safeW, safeH);
  if (longest <= maxDimension) {
    return { width: safeW, height: safeH };
  }
  const scale = maxDimension / longest;
  return {
    width: Math.max(1, Math.round(safeW * scale)),
    height: Math.max(1, Math.round(safeH * scale)),
  };
}

/**
 * iOS/Android-safe bounded promise timeout (never uses AbortSignal.timeout).
 */
export async function runWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number
): Promise<{ timedOut: true } | { timedOut: false; value: T }> {
  let timerId: ReturnType<typeof setTimeout> | null = null;
  try {
    const timeoutPromise = new Promise<{ timedOut: true }>((resolve) => {
      timerId = setTimeout(() => resolve({ timedOut: true }), timeoutMs);
    });
    const workPromise = promise.then((value) => ({
      timedOut: false as const,
      value,
    }));
    return await Promise.race([workPromise, timeoutPromise]);
  } finally {
    if (timerId !== null) {
      clearTimeout(timerId);
    }
  }
}

function loadImageElementFromFile(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === "string" ? reader.result : "";
      if (!dataUrl) {
        reject(new Error("Could not read selected image."));
        return;
      }
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Could not decode selected image."));
      img.src = dataUrl;
    };
    reader.onerror = () => reject(new Error("Could not read selected image."));
    reader.readAsDataURL(file);
  });
}

/**
 * Safely decodes, downscales (max 640px), compresses (JPEG 0.80), and checks
 * lighting on a user-selected selfie/gallery image. Uses `createImageBitmap`
 * with a `FileReader` + `Image` fallback for older Android Chrome & iOS Safari.
 */
export async function processSelfieFileForUpload(
  file: File,
  maxDimension = 640,
  jpegQuality = 0.8
): Promise<ProcessedSelfieResult> {
  if (typeof document === "undefined") {
    throw new Error("Image processing is only available in the browser.");
  }

  let bitmap: ImageBitmap | null = null;
  let imgEl: HTMLImageElement | null = null;
  let sourceWidth = 0;
  let sourceHeight = 0;

  try {
    if (typeof createImageBitmap === "function") {
      try {
        bitmap = await createImageBitmap(file);
        sourceWidth = bitmap.width;
        sourceHeight = bitmap.height;
      } catch {
        bitmap = null;
      }
    }

    if (!bitmap) {
      imgEl = await loadImageElementFromFile(file);
      sourceWidth = imgEl.naturalWidth || imgEl.width;
      sourceHeight = imgEl.naturalHeight || imgEl.height;
    }

    const scaled = computeScaledDimensions(sourceWidth, sourceHeight, maxDimension);
    if (scaled.width <= 0 || scaled.height <= 0) {
      throw new Error("Invalid image dimensions.");
    }

    const canvas = document.createElement("canvas");
    canvas.width = scaled.width;
    canvas.height = scaled.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Canvas rendering is unavailable.");
    }

    // Fill white background so transparent PNGs convert cleanly to JPEG
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, scaled.width, scaled.height);

    if (bitmap) {
      ctx.drawImage(bitmap, 0, 0, scaled.width, scaled.height);
    } else if (imgEl) {
      ctx.drawImage(imgEl, 0, 0, scaled.width, scaled.height);
    }

    const lighting = analyzeFrameLighting(canvas);
    const dataUrl = canvas.toDataURL("image/jpeg", jpegQuality);

    canvas.width = 0;
    canvas.height = 0;

    if (!dataUrl || !dataUrl.startsWith("data:image/")) {
      throw new Error("Could not prepare compressed selfie image.");
    }

    return {
      dataUrl,
      width: scaled.width,
      height: scaled.height,
      lighting,
    };
  } finally {
    if (bitmap && typeof bitmap.close === "function") {
      try {
        bitmap.close();
      } catch {
        // Ignore close errors on older browsers
      }
    }
  }
}

/**
 * Wraps a processed data URL back into a Blob/File for legacy consumers if needed.
 */
export function dataUrlToJpegFile(
  dataUrl: string,
  filename = "selfie.jpg"
): File | null {
  try {
    const parts = dataUrl.split(",");
    if (parts.length < 2) return null;
    const mimeMatch = /data:([^;]+);base64/.exec(parts[0] || "");
    const mime = mimeMatch ? mimeMatch[1] : "image/jpeg";
    const binary = atob(parts[1]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new File([bytes], filename, { type: mime });
  } catch {
    return null;
  }
}
