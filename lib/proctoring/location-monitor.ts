export const LOCATION_GRID_WIDTH = 64;
export const LOCATION_GRID_HEIGHT = 48;
export const LOCATION_BASELINE_STABILIZE_MS = 2000;
export const LOCATION_BG_CHECK_INTERVAL_MS = 2000;
export const LOCATION_STAGGER_OFFSET_MS = 700;
export const LOCATION_ZNCC_THRESHOLD = 0.62;
export const LOCATION_BG_CONSECUTIVE_REQUIRED = 2;
export const LOCATION_STRIKE_COOLDOWN_MS = 20_000;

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
 * Dynamically masks out the student's face, shoulders, and upper body so natural
 * posture shifts or breathing do not pollute background ZNCC evaluation.
 *
 * - When a MediaPipe face bounding box is active: expands horizontally by 35%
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
    const horizPad = boxW * 0.35;
    const topPad = boxH * 0.1;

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
 * Captures a 64x48 grayscale frame using a single reused offscreen canvas
 * configured with `{ willReadFrequently: true }`.
 * Wrapped in try/catch so transient video/canvas states never crash the exam.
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
 * strictly over unmasked background pixels. Subtracting per-frame mean and
 * normalizing by per-frame standard deviation makes ZNCC brightness-invariant
 * (ignoring lamp/lighting changes) while strictly detecting room/wall/desk changes.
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
    return Math.abs(meanA - meanB) > 85 ? 0 : 1;
  }
  if (varA < eps || varB < eps) {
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
