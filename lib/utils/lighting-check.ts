export type LightingStatus = "good" | "too_dark" | "too_bright";

export interface LightingAnalysis {
  status: LightingStatus;
  brightness: number;
  message: string;
}

export const DARK_BRIGHTNESS_THRESHOLD = 55;
export const BRIGHT_BRIGHTNESS_THRESHOLD = 238;

export const LIGHTING_TIP_TEXT =
  "Lighting Tip: Please move to a brightly lit area with clear visibility on your face. Avoid dark rooms or bright light directly behind you.";

export const DARK_PHOTO_BLOCK_MESSAGE =
  "This photo is too dark. Please move to a well-lit area where your face is clearly visible, then retake your photo.";

export const PRE_EXAM_TOO_DARK_MESSAGE =
  "Your lighting is too dark. Please move to a well-lit area where your face is clearly visible, then tap Retry Verification.";

export const PRE_EXAM_GOOD_LIGHT_MISMATCH_MESSAGE =
  "Your face did not match your registered profile. If you previously registered in low light, please move to a well-lit area and tap Re-Register Face.";

export const TOO_BRIGHT_MESSAGE =
  "Your lighting is too bright or backlit. Please move out of direct bright light behind you and try again.";

const SAMPLE_WIDTH = 64;
const SAMPLE_HEIGHT = 48;

/**
 * Pure luminance classifier matching production lighting thresholds.
 */
export function classifyLuminance(brightness: number): LightingAnalysis {
  const safeBrightness = Number.isFinite(brightness)
    ? Math.max(0, Math.min(255, Math.round(brightness)))
    : 0;

  if (safeBrightness < DARK_BRIGHTNESS_THRESHOLD) {
    return {
      status: "too_dark",
      brightness: safeBrightness,
      message: PRE_EXAM_TOO_DARK_MESSAGE,
    };
  }

  if (safeBrightness > BRIGHT_BRIGHTNESS_THRESHOLD) {
    return {
      status: "too_bright",
      brightness: safeBrightness,
      message: TOO_BRIGHT_MESSAGE,
    };
  }

  return {
    status: "good",
    brightness: safeBrightness,
    message: "Lighting looks clear.",
  };
}

/**
 * Computes perceived luminance (0.299*R + 0.587*G + 0.114*B) from an RGBA byte
 * array, weighting the center 60% face area 3x more heavily than outer edges.
 */
export function computeWeightedLuminance(
  rgba: Uint8ClampedArray | number[],
  width: number,
  height: number
): number {
  if (!rgba || width <= 0 || height <= 0 || rgba.length < width * height * 4) {
    return 0;
  }

  const centerMinX = width * 0.2;
  const centerMaxX = width * 0.8;
  const centerMinY = height * 0.2;
  const centerMaxY = height * 0.8;

  let weightedSum = 0;
  let totalWeight = 0;

  for (let y = 0; y < height; y += 1) {
    const inCenterY = y >= centerMinY && y <= centerMaxY;
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x += 1) {
      const idx = rowOffset + x * 4;
      const alpha = rgba[idx + 3] ?? 255;
      if (alpha < 10) continue;

      const r = rgba[idx] ?? 0;
      const g = rgba[idx + 1] ?? 0;
      const b = rgba[idx + 2] ?? 0;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;

      const weight = inCenterY && x >= centerMinX && x <= centerMaxX ? 3 : 1;
      weightedSum += lum * weight;
      totalWeight += weight;
    }
  }

  if (totalWeight <= 0) {
    return 0;
  }

  return Math.max(0, Math.min(255, Math.round(weightedSum / totalWeight)));
}

/**
 * Client-only lighting check for live video, canvas, or loaded image elements.
 * Downscales to a 64x48 offscreen canvas and samples center-weighted luminance.
 */
export function analyzeFrameLighting(
  source: HTMLVideoElement | HTMLCanvasElement | HTMLImageElement
): LightingAnalysis {
  if (typeof document === "undefined" || !source) {
    return { status: "good", brightness: 128, message: "Lighting check skipped." };
  }

  try {
    if (source instanceof HTMLVideoElement) {
      if (source.readyState < 2 || source.videoWidth <= 0 || source.videoHeight <= 0) {
        return { status: "good", brightness: 128, message: "Waiting for camera frame." };
      }
    } else if (source instanceof HTMLImageElement) {
      if (!source.complete || source.naturalWidth <= 0 || source.naturalHeight <= 0) {
        return { status: "good", brightness: 128, message: "Image not ready." };
      }
    } else if (source.width <= 0 || source.height <= 0) {
      return { status: "good", brightness: 128, message: "Frame not ready." };
    }

    const canvas = document.createElement("canvas");
    canvas.width = SAMPLE_WIDTH;
    canvas.height = SAMPLE_HEIGHT;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) {
      return { status: "good", brightness: 128, message: "Lighting check unavailable." };
    }

    ctx.drawImage(source, 0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);
    const frame = ctx.getImageData(0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);
    const brightness = computeWeightedLuminance(
      frame.data,
      SAMPLE_WIDTH,
      SAMPLE_HEIGHT
    );
    canvas.width = 0;
    canvas.height = 0;
    return classifyLuminance(brightness);
  } catch {
    // Graceful fallback if canvas is tainted or browser blocks readback
    return { status: "good", brightness: 128, message: "Lighting check skipped." };
  }
}

/**
 * Client-only lighting check for captured photo data URLs during registration
 * or re-registration flows.
 */
export async function analyzeDataUrlLighting(
  dataUrl: string
): Promise<LightingAnalysis> {
  if (typeof document === "undefined" || !dataUrl || !dataUrl.trim()) {
    return { status: "good", brightness: 128, message: "Lighting check skipped." };
  }

  return new Promise<LightingAnalysis>((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      resolve(analyzeFrameLighting(img));
    };
    img.onerror = () => {
      resolve({ status: "good", brightness: 128, message: "Lighting check skipped." });
    };
    img.src = dataUrl;
  });
}
