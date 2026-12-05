export const LOCATION_GRID_WIDTH = 64;
export const LOCATION_GRID_HEIGHT = 48;
export const LOCATION_BASELINE_STABILIZE_MS = 2000;
export const LOCATION_BG_CHECK_INTERVAL_MS = 3000;
export const LOCATION_RELOCATION_INTERVAL_MS = 1000;
export const LOCATION_ZNCC_THRESHOLD = 0.45;
export const LOCATION_JITTER_SAFE_ZNCC = 0.55;
export const LOCATION_BG_CONSECUTIVE_REQUIRED = 3;
export const LOCATION_RELOCATION_CONSECUTIVE_REQUIRED = 5;
export const LOCATION_STRIKE_COOLDOWN_MS = 30_000;

export interface FaceBoundingBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

/**
 * Extracts a normalized [0..1] face bounding box from MediaPipe landmarks.
 * Returns null if no valid landmarks are available.
 */
export function computeFaceBoxFromLandmarks(
  landmarks?: Array<{ x: number; y: number }> | null
): FaceBoundingBox | null {
  if (!landmarks || landmarks.length === 0) {
    return null;
  }

  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  let validCount = 0;

  for (let i = 0; i < landmarks.length; i += 1) {
    const pt = landmarks[i];
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;
    const x = clamp01(pt.x);
    const y = clamp01(pt.y);
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    validCount += 1;
  }

  if (validCount < 10 || maxX <= minX || maxY <= minY) {
    return null;
  }

  return { minX, minY, maxX, maxY };
}

/**
 * Dynamically masks out the student's head, shoulders, and torso so posture shifts,
 * leaning, or breathing do not pollute background ZNCC comparison.
 *
 * - When a MediaPipe face bounding box is active: expands horizontally by 40%
 *   and extends downward to the bottom of the frame (y = 1.0).
 * - When no face box is available: excludes center-bottom (x: 20%-80%, y: 20%-100%).
 */
export function isPixelInStudentMask(
  x: number,
  y: number,
  width: number = LOCATION_GRID_WIDTH,
  height: number = LOCATION_GRID_HEIGHT,
  faceBox: FaceBoundingBox | null = null
): boolean {
  const nx = (x + 0.5) / width;
  const ny = (y + 0.5) / height;

  if (faceBox) {
    const boxW = faceBox.maxX - faceBox.minX;
    const boxH = faceBox.maxY - faceBox.minY;
    const horizPad = boxW * 0.4;
    const topPad = boxH * 0.12;

    const maskMinX = Math.max(0.06, faceBox.minX - horizPad);
    const maskMaxX = Math.min(0.94, faceBox.maxX + horizPad);
    const maskMinY = Math.max(0.05, faceBox.minY - topPad);

    if (maskMaxX > maskMinX) {
      return nx >= maskMinX && nx <= maskMaxX && ny >= maskMinY && ny <= 1.0;
    }
  }

  return nx >= 0.2 && nx <= 0.8 && ny >= 0.2 && ny <= 1.0;
}

/**
 * Captures a 64x48 grayscale frame using a single reused offscreen canvas.
 * Wrapped defensively so video/canvas transients never throw or crash the exam.
 */
export function captureGrayscaleLocationFrame(
  video: HTMLVideoElement | null | undefined,
  canvas: HTMLCanvasElement | null | undefined,
  width: number = LOCATION_GRID_WIDTH,
  height: number = LOCATION_GRID_HEIGHT
): Float32Array | null {
  try {
    if (
      !video ||
      !canvas ||
      video.readyState < 2 ||
      video.videoWidth <= 0 ||
      video.videoHeight <= 0
    ) {
      return null;
    }

    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;

    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;

    ctx.drawImage(video, 0, 0, width, height);
    const imgData = ctx.getImageData(0, 0, width, height).data;
    const out = new Float32Array(width * height);

    for (let i = 0; i < out.length; i += 1) {
      const p = i * 4;
      out[i] =
        0.299 * imgData[p] + 0.587 * imgData[p + 1] + 0.114 * imgData[p + 2];
    }

    return out;
  } catch {
    return null;
  }
}

/**
 * Computes Zero-mean Normalized Cross-Correlation (ZNCC, range -1.0 to 1.0)
 * over ONLY unmasked background pixels. Subtracting per-frame mean and normalizing
 * by per-frame standard deviation makes ZNCC invariant to global brightness/lighting
 * changes (lamps, clouds, camera auto-exposure) while detecting structural scene shifts.
 */
export function computeMaskedZncc(
  vecA: ArrayLike<number>,
  vecB: ArrayLike<number>,
  faceBox: FaceBoundingBox | null = null,
  width: number = LOCATION_GRID_WIDTH,
  height: number = LOCATION_GRID_HEIGHT
): number {
  const total = width * height;
  if (vecA.length < total || vecB.length < total) {
    return 1;
  }

  let count = 0;
  let sumA = 0;
  let sumB = 0;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (isPixelInStudentMask(x, y, width, height, faceBox)) continue;
      const idx = y * width + x;
      sumA += vecA[idx];
      sumB += vecB[idx];
      count += 1;
    }
  }

  if (count < 16) {
    return 1;
  }

  const meanA = sumA / count;
  const meanB = sumB / count;

  let numerator = 0;
  let varA = 0;
  let varB = 0;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (isPixelInStudentMask(x, y, width, height, faceBox)) continue;
      const idx = y * width + x;
      const da = vecA[idx] - meanA;
      const db = vecB[idx] - meanB;
      numerator += da * db;
      varA += da * da;
      varB += db * db;
    }
  }

  const eps = 1e-2;
  if (varA < eps && varB < eps) {
    // Both backgrounds are nearly uniform (e.g., blank wall); only flag dark lens cover vs bright room
    return Math.abs(meanA - meanB) > 85 ? 0 : 1;
  }
  if (varA < eps || varB < eps) {
    // One frame has room structure and the other is flat/occluded
    return 0;
  }

  const denom = Math.sqrt(varA * varB);
  if (denom <= 0 || !Number.isFinite(denom)) {
    return 1;
  }

  const zncc = numerator / denom;
  if (!Number.isFinite(zncc)) return 1;
  return Math.max(-1, Math.min(1, zncc));
}
