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
export const FACE_BOX_DARK_LUMA_THRESHOLD = 38; // Clarity-first: face region itself is genuinely too dark to judge
export const FACE_BOX_GLARE_LUMA_THRESHOLD = 245; // Clarity-first: face region itself is severely washed out by glare
export const FACE_BOX_LOW_CONTRAST_STDDEV_THRESHOLD = 10; // Flat/washed-out low detail inside face region
export const FACE_BOX_SILHOUETTE_MAX_LUMA = 52; // Dark silhouetted face against bright backlight
export const FACE_BOX_SILHOUETTE_DELTA = 70; // Harsh backlight contrast delta when face is silhouetted

export const GLASSES_GLARE_MAX_AREA_RATIO = 0.18; // Up to 18% of face box can be small blue/white screen glare on glasses
export const GLASSES_GLARE_LUMA_THRESHOLD = 232;

export const LIVE_LIGHTING_REMINDER_MESSAGE =
  "Please keep your face in the light so we can see your face clearly and so you do not receive wrong violations.";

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
  faceLuminanceStdDev: number;
  outerLuminance: number;
  isCoveredLens: boolean;
  isDimRoom: boolean;
  isBacklit: boolean;
  isFaceClearlyVisible: boolean;
  isFaceAdequatelyLit: boolean;
  needsBoostedSensitivity: boolean;
  reminderMessage: string | null;
}

const LIVE_LIGHTING_SAMPLE_W = 32;
const LIVE_LIGHTING_SAMPLE_H = 24;

/**
 * Pure Clarity-First live-proctoring lighting analyzer evaluating BOTH the full frame
 * and the detected face bounding box (when available):
 * - `covered_lens`: pitch-black flat frame (`meanLuminance < 15` AND `luminanceStdDev < 12`)
 *   -> triggers strict Face Out of Frame / Covered Camera violation (< 500ms).
 * - Clarity-First Face Gate (when `faceBox` is detected):
 *   - If the student's face itself is clearly visible (not genuinely dark `< 38`, not washed out `> 245`,
 *     not flat/low-contrast silhouette `< 52` under harsh backlight), returns `status: "good"` and
 *     `isFaceClearlyVisible: true` (ZERO false lighting reminders even with bright bulbs behind them
 *     or moderate indoor dimness!).
 *   - Triggers `poor_lighting` ONLY when the face region itself is genuinely unreadable/unclear.
 * - Boosted face-detection sensitivity still engages softly in moderately dim/backlit rooms.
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
      faceLuminanceStdDev: 28,
      outerLuminance: 128,
      isCoveredLens: false,
      isDimRoom: false,
      isBacklit: false,
      isFaceClearlyVisible: true,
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
  let faceSqSum = 0;
  let faceCount = 0;
  let faceNoGlareSum = 0;
  let faceNoGlareSqSum = 0;
  let faceNoGlareCount = 0;
  let faceGlarePixels = 0;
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
        faceSqSum += lum * lum;
        faceCount += 1;

        // Detect localized blue/white specular reflections on eyeglasses lenses
        const isSpecularGlare =
          lum >= GLASSES_GLARE_LUMA_THRESHOLD &&
          (b >= r * 0.9 || (r >= 220 && g >= 220 && b >= 220));
        if (isSpecularGlare) {
          faceGlarePixels += 1;
        } else {
          faceNoGlareSum += lum;
          faceNoGlareSqSum += lum * lum;
          faceNoGlareCount += 1;
        }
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
      faceLuminanceStdDev: 28,
      outerLuminance: 128,
      isCoveredLens: false,
      isDimRoom: false,
      isBacklit: false,
      isFaceClearlyVisible: true,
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
  const faceVariance =
    faceCount > 0
      ? Math.max(0, faceSqSum / faceCount - faceLuminance * faceLuminance)
      : variance;
  const faceLuminanceStdDev = Math.sqrt(faceVariance);
  const outerLuminance = outerCount > 0 ? outerSum / outerCount : meanLuminance;

  const isCoveredLens =
    meanLuminance < COVERED_LENS_LUMA_THRESHOLD &&
    luminanceStdDev < COVERED_LENS_STDDEV_THRESHOLD;

  const effectiveFaceLum = hasValidFaceBox ? faceLuminance : centerLuminance;

  const ambientDimOrBacklit =
    !isCoveredLens &&
    (meanLuminance < DARK_BRIGHTNESS_THRESHOLD ||
      centerLuminance < DIM_ROOM_CENTER_LUMA_THRESHOLD ||
      (outerLuminance >= BACKLIGHT_OUTER_LUMA_THRESHOLD &&
        outerLuminance - effectiveFaceLum >= BACKLIGHT_CONTRAST_DELTA_THRESHOLD &&
        effectiveFaceLum < BACKLIGHT_CENTER_MAX_LUMA));

  let isDimRoom: boolean;
  let isBacklit: boolean;
  let isFaceClearlyVisible: boolean;

  const faceGlareRatio = faceCount > 0 ? faceGlarePixels / faceCount : 0;
  // When only small specular patches (eyeglasses monitor reflection <= 18%) appear inside the face box,
  // evaluate face clarity using the non-glare face skin pixels so glasses reflections never cause false reminders.
  const useGlareExcludedFace =
    faceGlareRatio > 0 &&
    faceGlareRatio <= GLASSES_GLARE_MAX_AREA_RATIO &&
    faceNoGlareCount > 0;
  const effectiveFaceMean = useGlareExcludedFace
    ? faceNoGlareSum / faceNoGlareCount
    : faceLuminance;
  const effectiveFaceVariance = useGlareExcludedFace
    ? Math.max(
        0,
        faceNoGlareSqSum / faceNoGlareCount - effectiveFaceMean * effectiveFaceMean
      )
    : faceVariance;
  const effectiveFaceStdDev = Math.sqrt(effectiveFaceVariance);

  if (hasValidFaceBox && faceCount > 0) {
    // CLARITY-FIRST FACE VISIBILITY GATE:
    // If a face IS detected, NEVER trigger a lighting reminder just for background light,
    // moderate room dimness, or small blue/white monitor glare on eyeglasses while the face is clearly visible.
    const isFaceTooDark =
      effectiveFaceMean < FACE_BOX_DARK_LUMA_THRESHOLD ||
      (effectiveFaceMean < FACE_BOX_SILHOUETTE_MAX_LUMA &&
        effectiveFaceStdDev < FACE_BOX_LOW_CONTRAST_STDDEV_THRESHOLD);
    const isFaceWashedOut =
      effectiveFaceMean > FACE_BOX_GLARE_LUMA_THRESHOLD ||
      (effectiveFaceMean > 225 &&
        effectiveFaceStdDev < FACE_BOX_LOW_CONTRAST_STDDEV_THRESHOLD);
    const isFaceSilhouetted =
      outerLuminance >= BACKLIGHT_OUTER_LUMA_THRESHOLD &&
      outerLuminance - effectiveFaceMean >= FACE_BOX_SILHOUETTE_DELTA &&
      effectiveFaceMean < FACE_BOX_SILHOUETTE_MAX_LUMA;

    isDimRoom = !isCoveredLens && (isFaceTooDark || isFaceWashedOut);
    isBacklit = !isCoveredLens && isFaceSilhouetted;
    isFaceClearlyVisible = !isCoveredLens && !isDimRoom && !isBacklit;
  } else {
    // Frame-level fallback when no face box is currently detected
    isDimRoom =
      !isCoveredLens &&
      (meanLuminance < DARK_BRIGHTNESS_THRESHOLD ||
        centerLuminance < DIM_ROOM_CENTER_LUMA_THRESHOLD);
    isBacklit =
      !isCoveredLens &&
      outerLuminance >= BACKLIGHT_OUTER_LUMA_THRESHOLD &&
      outerLuminance - effectiveFaceLum >= BACKLIGHT_CONTRAST_DELTA_THRESHOLD &&
      effectiveFaceLum < BACKLIGHT_CENTER_MAX_LUMA;
    isFaceClearlyVisible = !isCoveredLens && !isDimRoom && !isBacklit;
  }

  const status: LiveProctoringLightingStatus = isCoveredLens
    ? "covered_lens"
    : !isFaceClearlyVisible
      ? "poor_lighting"
      : "good";

  return {
    status,
    meanLuminance: Number(meanLuminance.toFixed(2)),
    luminanceStdDev: Number(luminanceStdDev.toFixed(2)),
    centerLuminance: Number(centerLuminance.toFixed(2)),
    faceLuminance: Number(faceLuminance.toFixed(2)),
    faceLuminanceStdDev: Number(faceLuminanceStdDev.toFixed(2)),
    outerLuminance: Number(outerLuminance.toFixed(2)),
    isCoveredLens,
    isDimRoom,
    isBacklit,
    isFaceClearlyVisible,
    isFaceAdequatelyLit: isFaceClearlyVisible,
    needsBoostedSensitivity: !isCoveredLens && (ambientDimOrBacklit || !isFaceClearlyVisible),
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
