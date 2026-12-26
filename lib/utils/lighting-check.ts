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

export type LiveProctoringLightingStatus =
  | "good"
  | "poor_lighting"
  | "covered_lens";

export const COVERED_LENS_LUMA_THRESHOLD = 15;
export const COVERED_LENS_STDDEV_THRESHOLD = 12;
export const DIM_ROOM_CENTER_LUMA_THRESHOLD = 48;
export const BACKLIGHT_OUTER_LUMA_THRESHOLD = 165;
export const BACKLIGHT_CONTRAST_DELTA_THRESHOLD = 50;
export const BACKLIGHT_CENTER_MAX_LUMA = 115;
export const FACE_BOX_DARK_LUMA_THRESHOLD = 58;

export const LIVE_LIGHTING_REMINDER_MESSAGE =
  "Lighting Reminder: Your face is hard to see due to low light or bright light behind you. Please move to a well-lit area so your face is clearly visible.";

export interface LiveLightingFaceBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface LiveProctoringLightingResult {
  status: LiveProctoringLightingStatus;
  meanLuminance: number;
  luminanceStdDev: number;
  centerLuminance: number;
  faceLuminance: number;
  outerLuminance: number;
  isCoveredLens: boolean;
  isDimRoom: boolean;
  isBacklit: boolean;
  isFaceAdequatelyLit: boolean;
  needsBoostedSensitivity: boolean;
  reminderMessage: string | null;
}

const LIVE_LIGHTING_SAMPLE_W = 32;
const LIVE_LIGHTING_SAMPLE_H = 24;

/**
 * Pure live-proctoring lighting analyzer evaluating BOTH the full frame and the
 * detected face bounding box (when available) to strictly separate:
 * - `covered_lens`: pitch-black flat frame (`meanLuminance < 15` AND `luminanceStdDev < 12`)
 *   -> triggers strict Face Out of Frame / Covered Camera violation (< 500ms).
 * - `poor_lighting`: genuinely dim room (`meanLuminance < 55`, dark center `< 48`, or dark
 *   face region `< 58`) OR strong overhead/window backlight (bright outer/top background `>= 165`
 *   with dark face `< 115` and contrast delta `>= 50`) -> routes to Lighting Reminder (0 strikes)
 *   AND activates boosted face-detection sensitivity.
 * - `good`: clear, adequately lit face (`isFaceAdequatelyLit === true`) -> clear-light imposter
 *   mismatches enforce strictly in < 500ms.
 */
export function analyzeLiveProctoringLighting(
  rgba: Uint8ClampedArray | number[],
  width: number,
  height: number,
  faceBox?: LiveLightingFaceBox | null
): LiveProctoringLightingResult {
  if (!rgba || width <= 0 || height <= 0 || rgba.length < width * height * 4) {
    return {
      status: "good",
      meanLuminance: 128,
      luminanceStdDev: 32,
      centerLuminance: 128,
      faceLuminance: 128,
      outerLuminance: 128,
      isCoveredLens: false,
      isDimRoom: false,
      isBacklit: false,
      isFaceAdequatelyLit: true,
      needsBoostedSensitivity: false,
      reminderMessage: null,
    };
  }

  const centerMinX = width * 0.25;
  const centerMaxX = width * 0.75;
  const centerMinY = height * 0.22;
  const centerMaxY = height * 0.82;

  const hasValidFaceBox =
    Boolean(faceBox) &&
    Number.isFinite(faceBox!.minX) &&
    Number.isFinite(faceBox!.minY) &&
    Number.isFinite(faceBox!.maxX) &&
    Number.isFinite(faceBox!.maxY) &&
    faceBox!.maxX > faceBox!.minX &&
    faceBox!.maxY > faceBox!.minY;

  const faceMinX = hasValidFaceBox ? Math.max(0, faceBox!.minX) * width : centerMinX;
  const faceMaxX = hasValidFaceBox ? Math.min(1, faceBox!.maxX) * width : centerMaxX;
  const faceMinY = hasValidFaceBox ? Math.max(0, faceBox!.minY) * height : centerMinY;
  const faceMaxY = hasValidFaceBox ? Math.min(1, faceBox!.maxY) * height : centerMaxY;

  let totalSum = 0;
  let totalSqSum = 0;
  let totalCount = 0;
  let centerSum = 0;
  let centerCount = 0;
  let faceSum = 0;
  let faceCount = 0;
  let outerSum = 0;
  let outerCount = 0;

  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * width * 4;
    const inCenterY = y >= centerMinY && y <= centerMaxY;
    const inFaceY = y >= faceMinY && y <= faceMaxY;
    const inTopBand = y < height * 0.25;
    for (let x = 0; x < width; x += 1) {
      const idx = rowOffset + x * 4;
      const alpha = rgba[idx + 3] ?? 255;
      if (alpha < 10) continue;

      const r = rgba[idx] ?? 0;
      const g = rgba[idx + 1] ?? 0;
      const b = rgba[idx + 2] ?? 0;
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;

      totalSum += lum;
      totalSqSum += lum * lum;
      totalCount += 1;

      if (inFaceY && x >= faceMinX && x <= faceMaxX) {
        faceSum += lum;
        faceCount += 1;
      }

      if (inCenterY && x >= centerMinX && x <= centerMaxX) {
        centerSum += lum;
        centerCount += 1;
      } else if (inTopBand || x < width * 0.2 || x > width * 0.8) {
        outerSum += lum;
        outerCount += 1;
      }
    }
  }

  if (totalCount <= 0) {
    return {
      status: "good",
      meanLuminance: 128,
      luminanceStdDev: 32,
      centerLuminance: 128,
      faceLuminance: 128,
      outerLuminance: 128,
      isCoveredLens: false,
      isDimRoom: false,
      isBacklit: false,
      isFaceAdequatelyLit: true,
      needsBoostedSensitivity: false,
      reminderMessage: null,
    };
  }

  const meanLuminance = totalSum / totalCount;
  const variance = Math.max(0, totalSqSum / totalCount - meanLuminance * meanLuminance);
  const luminanceStdDev = Math.sqrt(variance);
  const centerLuminance = centerCount > 0 ? centerSum / centerCount : meanLuminance;
  const faceLuminance = faceCount > 0 ? faceSum / faceCount : centerLuminance;
  const outerLuminance = outerCount > 0 ? outerSum / outerCount : meanLuminance;

  const isCoveredLens =
    meanLuminance < COVERED_LENS_LUMA_THRESHOLD &&
    luminanceStdDev < COVERED_LENS_STDDEV_THRESHOLD;

  const effectiveFaceLum = hasValidFaceBox ? faceLuminance : centerLuminance;

  const isDimRoom =
    !isCoveredLens &&
    (meanLuminance < DARK_BRIGHTNESS_THRESHOLD ||
      centerLuminance < DIM_ROOM_CENTER_LUMA_THRESHOLD ||
      (hasValidFaceBox && faceLuminance < FACE_BOX_DARK_LUMA_THRESHOLD));

  const isBacklit =
    !isCoveredLens &&
    outerLuminance >= BACKLIGHT_OUTER_LUMA_THRESHOLD &&
    outerLuminance - effectiveFaceLum >= BACKLIGHT_CONTRAST_DELTA_THRESHOLD &&
    effectiveFaceLum < BACKLIGHT_CENTER_MAX_LUMA;

  const status: LiveProctoringLightingStatus = isCoveredLens
    ? "covered_lens"
    : isDimRoom || isBacklit
      ? "poor_lighting"
      : "good";

  return {
    status,
    meanLuminance: Number(meanLuminance.toFixed(2)),
    luminanceStdDev: Number(luminanceStdDev.toFixed(2)),
    centerLuminance: Number(centerLuminance.toFixed(2)),
    faceLuminance: Number(faceLuminance.toFixed(2)),
    outerLuminance: Number(outerLuminance.toFixed(2)),
    isCoveredLens,
    isDimRoom,
    isBacklit,
    isFaceAdequatelyLit: status === "good",
    needsBoostedSensitivity: status === "poor_lighting",
    reminderMessage:
      status === "poor_lighting" ? LIVE_LIGHTING_REMINDER_MESSAGE : null,
  };
}

/**
 * Lightweight live-webcam lighting & covered-lens probe using a reusable 32x24 offscreen canvas.
 * Evaluates both full frame and optional face bounding box region.
 */
export function analyzeLiveVideoLighting(
  video: HTMLVideoElement | null | undefined,
  reusableCanvas: HTMLCanvasElement | null,
  faceBox?: LiveLightingFaceBox | null
): LiveProctoringLightingResult | null {
  try {
    if (
      !video ||
      video.readyState < 2 ||
      video.videoWidth <= 0 ||
      video.videoHeight <= 0 ||
      video.paused ||
      video.ended
    ) {
      return null;
    }
    const canvas =
      reusableCanvas ??
      (typeof document !== "undefined" ? document.createElement("canvas") : null);
    if (!canvas) return null;
    if (canvas.width !== LIVE_LIGHTING_SAMPLE_W) canvas.width = LIVE_LIGHTING_SAMPLE_W;
    if (canvas.height !== LIVE_LIGHTING_SAMPLE_H) canvas.height = LIVE_LIGHTING_SAMPLE_H;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, LIVE_LIGHTING_SAMPLE_W, LIVE_LIGHTING_SAMPLE_H);
    const { data } = ctx.getImageData(
      0,
      0,
      LIVE_LIGHTING_SAMPLE_W,
      LIVE_LIGHTING_SAMPLE_H
    );
    if (!data || data.length === 0) return null;
    return analyzeLiveProctoringLighting(
      data,
      LIVE_LIGHTING_SAMPLE_W,
      LIVE_LIGHTING_SAMPLE_H,
      faceBox
    );
  } catch {
    return null;
  }
}
