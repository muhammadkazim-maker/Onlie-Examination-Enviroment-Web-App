export const LOCATION_GRID_WIDTH = 64;
export const LOCATION_GRID_HEIGHT = 48;
export const LOCATION_BLOCK_COLS = 8; // 8x6 grid = 48 blocks of 8x8 pixels
export const LOCATION_BLOCK_ROWS = 6;
export const LOCATION_BLOCK_SIZE = 8;

export const LOCATION_BG_CHECK_INTERVAL_MS = 400; // Staggered 400ms cadence on alternate ticks from FaceLandmarker (< 1ms CPU)
export const LOCATION_BASELINE_STABLE_FRAMES_REQUIRED = 6; // ~1.5s auto-exposure settle
export const LOCATION_NOISE_FLOOR_FRAMES_REQUIRED = 4; // ~1.0s stationary sensor noise calibration
export const LOCATION_BASELINE_MAX_WAIT_MS = 6_000;
export const LOCATION_FACE_MASK_FALLBACK_MS = 3_000; // Keep last known face box for 3s during brief face loss

// Exact 3-Tier Background Change Percentage Thresholds
export const LOCATION_TIER2_MIN_PERCENT = 25; // 25%–60% -> Reminder ONLY (0 violations)
export const LOCATION_TIER3_MIN_PERCENT = 60; // > 60% -> Official Violation after 3.0s
export const LOCATION_TIER2_CONSECUTIVE_REQUIRED = 2; // 500ms before showing slight-movement reminder
export const LOCATION_TIER3_CONSECUTIVE_REQUIRED = 2; // 500ms (< 1s) before showing >60% countdown
export const LOCATION_REMINDER_DURATION_MS = 3_000; // Official violation at 3.0s continuous >60% change
export const LOCATION_STRIKE_COOLDOWN_MS = 12_000; // 12-second cooldown
export const LOCATION_MEDIAN_WINDOW_SIZE = 3; // 3-tick (750ms) rolling median kills 1-frame glitches

// Calibrated stationary-safe minimum block thresholds (scaled against 2.5x measured noise floor)
const BASE_BLOCK_LUMA_THRESHOLD = 19.0; // Gain-normalized luma meanAbsDiff (0..255 scale)
const BASE_BLOCK_CHROMA_THRESHOLD = 0.055; // Gain-normalized chromaticity L1 shift
const BASE_BLOCK_SOBEL_THRESHOLD = 8.0; // Gain-normalized Sobel edge meanAbsDiff
const BASE_BLOCK_SOBEL_ZNCC_DIFF_THRESHOLD = 0.48; // 1 - ZNCC_sobel for textured blocks
const NOISE_FLOOR_MULTIPLIER = 2.5;
const MIN_GAIN_CLAMP = 0.65;
const MAX_GAIN_CLAMP = 1.55;

export type BackgroundChangeTier = "normal" | "slight" | "major";

export interface FaceBoundingBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface LocationFrameData {
  width: number;
  height: number;
  r: Float32Array;
  g: Float32Array;
  b: Float32Array;
  gray: Float32Array;
  sobel: Float32Array;
}

export interface BackgroundNoiseFloor {
  luma: number;
  chroma: number;
  sobel: number;
  sampleCount: number;
}

export interface LocationBaselineModel {
  frame: LocationFrameData;
  noiseFloor: BackgroundNoiseFloor;
  locked: boolean;
}

export interface BlockGridBackgroundEvaluation {
  skipped: boolean;
  skipReason?: string;
  rawChangePercent: number;
  changedBlocks: number;
  totalActiveBlocks: number;
  gainL: number;
  gainR: number;
  gainG: number;
  gainB: number;
  tier: BackgroundChangeTier;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

/**
 * Computes the median of a numeric array (non-mutating for small windows, fast sort).
 */
export function computeMedian(values: number[]): number {
  if (!values || values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid] ?? 0;
  }
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

function computePercentile(values: number[], percentile: number): number {
  if (!values || values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.floor((sorted.length - 1) * percentile))
  );
  return sorted[idx] ?? 0;
}

/**
 * Extracts a normalized [0..1] face bounding box from MediaPipe landmarks.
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
 * Generous Dynamic Foreground Exclusion Mask (Head + Hair + Wide Shoulders + Torso):
 * - Head & Hair Ellipse around face center:
 *     rx = max(faceW * 1.15, 0.18), ry = max(faceH * 1.25, 0.24)
 * - Wide Shoulders & Torso Region below chin:
 *     y >= faceCy + faceH * 0.35
 *     x in [faceCx - max(faceW * 2.1, 0.34), faceCx + max(faceW * 2.1, 0.34)]
 *
 * All pixels outside this silhouette are pure background (ceiling, walls, outer sides).
 */
export function isPixelInForegroundPersonMask(
  x: number,
  y: number,
  width: number = LOCATION_GRID_WIDTH,
  height: number = LOCATION_GRID_HEIGHT,
  faceBox: FaceBoundingBox | null = null
): boolean {
  const nx = (x + 0.5) / width;
  const ny = (y + 0.5) / height;

  const faceCx = faceBox ? (faceBox.minX + faceBox.maxX) / 2 : 0.5;
  const faceCy = faceBox ? (faceBox.minY + faceBox.maxY) / 2 : 0.42;
  const faceW = faceBox ? Math.max(0.08, faceBox.maxX - faceBox.minX) : 0.18;
  const faceH = faceBox ? Math.max(0.12, faceBox.maxY - faceBox.minY) : 0.28;

  // 1. Expanded Head & Hair Ellipse
  const rx = Math.max(faceW * 1.15, 0.18);
  const ry = Math.max(faceH * 1.25, 0.24);
  const edx = (nx - faceCx) / rx;
  const edy = (ny - faceCy) / ry;
  if (edx * edx + edy * edy <= 1.0) {
    return true;
  }

  // 2. Wide Shoulders & Torso Region below the chin
  const shoulderTopY = faceCy + faceH * 0.35;
  const shoulderHalfW = Math.max(faceW * 2.1, 0.34);
  if (
    ny >= shoulderTopY &&
    nx >= faceCx - shoulderHalfW &&
    nx <= faceCx + shoulderHalfW
  ) {
    return true;
  }

  return false;
}

/**
 * Lightweight 3x3 box blur on a 64x48 float buffer to suppress webcam sensor
 * grain and JPEG compression noise.
 */
export function applyBoxBlur3x3(
  input: ArrayLike<number>,
  width: number = LOCATION_GRID_WIDTH,
  height: number = LOCATION_GRID_HEIGHT
): Float32Array {
  const total = width * height;
  const out = new Float32Array(total);
  if (input.length < total) return out;

  for (let y = 0; y < height; y += 1) {
    const yMin = Math.max(0, y - 1);
    const yMax = Math.min(height - 1, y + 1);
    for (let x = 0; x < width; x += 1) {
      const xMin = Math.max(0, x - 1);
      const xMax = Math.min(width - 1, x + 1);
      let sum = 0;
      let count = 0;
      for (let yy = yMin; yy <= yMax; yy += 1) {
        const rowOffset = yy * width;
        for (let xx = xMin; xx <= xMax; xx += 1) {
          sum += input[rowOffset + xx] ?? 0;
          count += 1;
        }
      }
      out[y * width + x] = count > 0 ? sum / count : 0;
    }
  }

  return out;
}

/**
 * Computes a 3x3 Sobel gradient magnitude map on a smoothed grayscale buffer.
 */
export function computeSobelMagnitudeMap(
  gray: ArrayLike<number>,
  width: number = LOCATION_GRID_WIDTH,
  height: number = LOCATION_GRID_HEIGHT
): Float32Array {
  const total = width * height;
  const mag = new Float32Array(total);
  if (gray.length < total) return mag;

  for (let y = 1; y < height - 1; y += 1) {
    const rowAbove = (y - 1) * width;
    const rowCurr = y * width;
    const rowBelow = (y + 1) * width;
    for (let x = 1; x < width - 1; x += 1) {
      const tl = gray[rowAbove + x - 1];
      const tc = gray[rowAbove + x];
      const tr = gray[rowAbove + x + 1];
      const ml = gray[rowCurr + x - 1];
      const mr = gray[rowCurr + x + 1];
      const bl = gray[rowBelow + x - 1];
      const bc = gray[rowBelow + x];
      const br = gray[rowBelow + x + 1];

      const gx = -tl - 2 * ml - bl + tr + 2 * mr + br;
      const gy = -tl - 2 * tc - tr + bl + 2 * bc + br;
      mag[rowCurr + x] = Math.sqrt(gx * gx + gy * gy) * 0.25;
    }
  }

  return mag;
}

/**
 * Captures a lightweight 64x48 RGB + Luma + Sobel frame using a single reused
 * offscreen canvas (`{ willReadFrequently: true }`) in < 1ms CPU.
 */
export function captureLocationFrame(
  video: HTMLVideoElement | null | undefined,
  canvas: HTMLCanvasElement | null | undefined,
  width: number = LOCATION_GRID_WIDTH,
  height: number = LOCATION_GRID_HEIGHT
): LocationFrameData | null {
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
    const total = width * height;

    const rawR = new Float32Array(total);
    const rawG = new Float32Array(total);
    const rawB = new Float32Array(total);
    const rawGray = new Float32Array(total);

    for (let i = 0; i < total; i += 1) {
      const p = i * 4;
      const r = imgData[p];
      const g = imgData[p + 1];
      const b = imgData[p + 2];
      rawR[i] = r;
      rawG[i] = g;
      rawB[i] = b;
      rawGray[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    }

    const r = applyBoxBlur3x3(rawR, width, height);
    const g = applyBoxBlur3x3(rawG, width, height);
    const b = applyBoxBlur3x3(rawB, width, height);
    const gray = applyBoxBlur3x3(rawGray, width, height);
    const sobel = computeSobelMagnitudeMap(gray, width, height);

    return {
      width,
      height,
      r,
      g,
      b,
      gray,
      sobel,
    };
  } catch {
    return null;
  }
}

/**
 * Checks whether two consecutive 250ms calibration frames have settled across
 * unmasked background pixels (waiting out initial webcam auto-exposure ramp).
 */
export function areLocationFramesStable(
  prev: LocationFrameData,
  next: LocationFrameData,
  faceBox: FaceBoundingBox | null = null
): boolean {
  const { width, height } = prev;
  if (next.width !== width || next.height !== height) return false;

  let grayDiffSum = 0;
  let edgeDiffSum = 0;
  let pixelCount = 0;

  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      if (isPixelInForegroundPersonMask(x, y, width, height, faceBox)) {
        continue;
      }
      const idx = y * width + x;
      grayDiffSum += Math.abs(prev.gray[idx] - next.gray[idx]);
      edgeDiffSum += Math.abs(prev.sobel[idx] - next.sobel[idx]);
      pixelCount += 1;
    }
  }

  if (pixelCount < 24) return true;

  const meanGrayDrift = grayDiffSum / pixelCount;
  const meanEdgeDrift = edgeDiffSum / pixelCount;
  return meanGrayDrift < 5.0 && meanEdgeDrift < 3.5;
}

/**
 * Averages multiple stable calibration frames into a clean baseline frame.
 */
export function averageLocationFrames(
  frames: LocationFrameData[]
): LocationFrameData | null {
  if (!frames || frames.length === 0) return null;
  const { width, height } = frames[0];
  const total = width * height;
  const validFrames = frames.filter(
    (f) => f && f.width === width && f.height === height && f.gray.length === total
  );
  if (validFrames.length === 0) return null;

  const avgR = new Float32Array(total);
  const avgG = new Float32Array(total);
  const avgB = new Float32Array(total);
  const avgGray = new Float32Array(total);
  const count = validFrames.length;

  for (let f = 0; f < count; f += 1) {
    const frame = validFrames[f];
    for (let i = 0; i < total; i += 1) {
      avgR[i] += frame.r[i];
      avgG[i] += frame.g[i];
      avgB[i] += frame.b[i];
      avgGray[i] += frame.gray[i];
    }
  }

  for (let i = 0; i < total; i += 1) {
    avgR[i] /= count;
    avgG[i] /= count;
    avgB[i] /= count;
    avgGray[i] /= count;
  }

  const r = applyBoxBlur3x3(avgR, width, height);
  const g = applyBoxBlur3x3(avgG, width, height);
  const b = applyBoxBlur3x3(avgB, width, height);
  const gray = applyBoxBlur3x3(avgGray, width, height);
  const sobel = computeSobelMagnitudeMap(gray, width, height);

  return {
    width,
    height,
    r,
    g,
    b,
    gray,
    sobel,
  };
}

/**
 * Computes global lighting & auto-exposure normalization gains across unmasked
 * background pixels (median ratios clamped to [0.65, 1.55]).
 */
function computeGlobalBackgroundGains(
  baseline: LocationFrameData,
  live: LocationFrameData,
  mask: Uint8Array
): { gainL: number; gainR: number; gainG: number; gainB: number } {
  const total = baseline.width * baseline.height;
  const ratiosL: number[] = [];
  const ratiosR: number[] = [];
  const ratiosG: number[] = [];
  const ratiosB: number[] = [];

  // Sample every 2nd pixel across unmasked background for fast median (< 0.2ms)
  for (let i = 0; i < total; i += 2) {
    if (mask[i]) continue;
    const baseL = baseline.gray[i];
    if (baseL >= 14 && live.gray[i] >= 8) {
      ratiosL.push(live.gray[i] / baseL);
    }
    if (baseline.r[i] >= 14 && live.r[i] >= 8) {
      ratiosR.push(live.r[i] / baseline.r[i]);
    }
    if (baseline.g[i] >= 14 && live.g[i] >= 8) {
      ratiosG.push(live.g[i] / baseline.g[i]);
    }
    if (baseline.b[i] >= 14 && live.b[i] >= 8) {
      ratiosB.push(live.b[i] / baseline.b[i]);
    }
  }

  const gainL =
    ratiosL.length >= 16
      ? clamp(computeMedian(ratiosL), MIN_GAIN_CLAMP, MAX_GAIN_CLAMP)
      : 1;
  const gainR =
    ratiosR.length >= 16
      ? clamp(computeMedian(ratiosR), MIN_GAIN_CLAMP, MAX_GAIN_CLAMP)
      : gainL;
  const gainG =
    ratiosG.length >= 16
      ? clamp(computeMedian(ratiosG), MIN_GAIN_CLAMP, MAX_GAIN_CLAMP)
      : gainL;
  const gainB =
    ratiosB.length >= 16
      ? clamp(computeMedian(ratiosB), MIN_GAIN_CLAMP, MAX_GAIN_CLAMP)
      : gainL;

  return { gainL, gainR, gainG, gainB };
}

interface ActiveBlockMetrics {
  lumaDiff: number;
  chromaDiff: number;
  sobelDiff: number;
  sobelZnccDiff: number;
  isTextured: boolean;
}

function computeActiveBlockMetrics(
  baseline: LocationFrameData,
  live: LocationFrameData,
  faceBox: FaceBoundingBox | null
): {
  blocks: ActiveBlockMetrics[];
  gainL: number;
  gainR: number;
  gainG: number;
  gainB: number;
} {
  const { width, height } = baseline;
  const total = width * height;
  const mask = new Uint8Array(total);

  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      if (isPixelInForegroundPersonMask(x, y, width, height, faceBox)) {
        mask[row + x] = 1;
      }
    }
  }

  const gains = computeGlobalBackgroundGains(baseline, live, mask);
  const { gainL, gainR, gainG, gainB } = gains;

  const evaluateWithMinUnmaskedRatio = (
    minRatio: number
  ): ActiveBlockMetrics[] => {
    const results: ActiveBlockMetrics[] = [];
    const blockPixels = LOCATION_BLOCK_SIZE * LOCATION_BLOCK_SIZE;
    const minUnmaskedPixels = Math.ceil(blockPixels * minRatio);

    for (let br = 0; br < LOCATION_BLOCK_ROWS; br += 1) {
      const y0 = br * LOCATION_BLOCK_SIZE;
      const y1 = Math.min(height, y0 + LOCATION_BLOCK_SIZE);
      for (let bc = 0; bc < LOCATION_BLOCK_COLS; bc += 1) {
        const x0 = bc * LOCATION_BLOCK_SIZE;
        const x1 = Math.min(width, x0 + LOCATION_BLOCK_SIZE);

        let unmaskedCount = 0;
        let lumaDiffSum = 0;
        let chromaDiffSum = 0;
        let chromaCount = 0;
        let sobelDiffSum = 0;
        let sumEdgeA = 0;
        let sumEdgeB = 0;

        for (let y = y0; y < y1; y += 1) {
          const row = y * width;
          for (let x = x0; x < x1; x += 1) {
            const idx = row + x;
            if (mask[idx]) continue;
            unmaskedCount += 1;

            const baseL = baseline.gray[idx];
            const normL = clamp(live.gray[idx] / gainL, 0, 255);
            lumaDiffSum += Math.abs(normL - baseL);

            const baseR = baseline.r[idx];
            const baseG = baseline.g[idx];
            const baseB = baseline.b[idx];
            const baseSum = baseR + baseG + baseB;

            const normR = clamp(live.r[idx] / gainR, 0, 255);
            const normG = clamp(live.g[idx] / gainG, 0, 255);
            const normB = clamp(live.b[idx] / gainB, 0, 255);
            const liveSum = normR + normG + normB;

            if (baseSum >= 36 && liveSum >= 36) {
              const brNorm = baseR / baseSum;
              const bgNorm = baseG / baseSum;
              const lrNorm = normR / liveSum;
              const lgNorm = normG / liveSum;
              chromaDiffSum +=
                Math.abs(lrNorm - brNorm) + Math.abs(lgNorm - bgNorm);
              chromaCount += 1;
            }

            const edgeA = baseline.sobel[idx];
            const edgeB = live.sobel[idx] / gainL;
            sobelDiffSum += Math.abs(edgeB - edgeA);
            sumEdgeA += edgeA;
            sumEdgeB += edgeB;
          }
        }

        if (unmaskedCount < minUnmaskedPixels) {
          continue;
        }

        const meanEdgeA = sumEdgeA / unmaskedCount;
        const meanEdgeB = sumEdgeB / unmaskedCount;
        const isTextured = meanEdgeA >= 5.5 || meanEdgeB >= 5.5;

        let sobelZnccDiff = 0;
        if (isTextured) {
          let cov = 0;
          let varA = 0;
          let varB = 0;
          for (let y = y0; y < y1; y += 1) {
            const row = y * width;
            for (let x = x0; x < x1; x += 1) {
              const idx = row + x;
              if (mask[idx]) continue;
              const da = baseline.sobel[idx] - meanEdgeA;
              const db = live.sobel[idx] / gainL - meanEdgeB;
              cov += da * db;
              varA += da * da;
              varB += db * db;
            }
          }
          const denom = Math.sqrt(varA * varB);
          if (denom > 1e-3 && meanEdgeA >= 4.5 && meanEdgeB >= 4.5) {
            const zncc = clamp(cov / denom, -1, 1);
            sobelZnccDiff = clamp01(1 - Math.max(0, zncc));
          } else if (Math.abs(meanEdgeB - meanEdgeA) >= 6.0) {
            // Textured wall rotated to plain wall (or vice-versa)
            sobelZnccDiff = 0.85;
          }
        }

        results.push({
          lumaDiff: lumaDiffSum / unmaskedCount,
          chromaDiff: chromaCount >= 8 ? chromaDiffSum / chromaCount : 0,
          sobelDiff: sobelDiffSum / unmaskedCount,
          sobelZnccDiff,
          isTextured,
        });
      }
    }

    return results;
  };

  // Prefer blocks with >= 75% pure unmasked background pixels (typically 20-30 blocks).
  // Fallback to >= 50% only if student is sitting unusually close to the lens.
  let blocks = evaluateWithMinUnmaskedRatio(0.75);
  if (blocks.length < 6) {
    blocks = evaluateWithMinUnmaskedRatio(0.5);
  }

  return { blocks, gainL, gainR, gainG, gainB };
}

/**
 * Measures the webcam's natural stationary sensor noise floor across 4 post-baseline
 * frames so grainy webcams or compression jitter never cause false positives.
 */
export function measureStationaryNoiseFloor(
  baseline: LocationFrameData,
  stationaryFrames: LocationFrameData[],
  faceBox: FaceBoundingBox | null
): BackgroundNoiseFloor {
  const lumaSamples: number[] = [];
  const chromaSamples: number[] = [];
  const sobelSamples: number[] = [];

  for (const frame of stationaryFrames) {
    if (
      !frame ||
      frame.width !== baseline.width ||
      frame.height !== baseline.height
    ) {
      continue;
    }
    const { blocks } = computeActiveBlockMetrics(baseline, frame, faceBox);
    for (const blk of blocks) {
      lumaSamples.push(blk.lumaDiff);
      chromaSamples.push(blk.chromaDiff);
      sobelSamples.push(blk.sobelDiff);
    }
  }

  // Use 90th percentile of stationary block drift (clamped so an accidental movement
  // during startup never blinds the detector)
  const lumaFloor = clamp(computePercentile(lumaSamples, 0.9), 2.0, 12.0);
  const chromaFloor = clamp(computePercentile(chromaSamples, 0.9), 0.008, 0.035);
  const sobelFloor = clamp(computePercentile(sobelSamples, 0.9), 1.0, 5.5);

  return {
    luma: Number(lumaFloor.toFixed(2)),
    chroma: Number(chromaFloor.toFixed(4)),
    sobel: Number(sobelFloor.toFixed(2)),
    sampleCount: stationaryFrames.length,
  };
}

/**
 * Classifies a smoothed background change percentage (0%..100%) into the exact 3 tiers:
 * - < 25%       -> "normal" (0 reminders, 0 violations)
 * - 25% .. 60%  -> "slight" (Reminder ONLY, 0 violations)
 * - > 60%       -> "major"  (< 1s detection -> 3.0s countdown -> Official Violation)
 */
export function classifyBackgroundChangeTier(
  bgChangePercent: number
): BackgroundChangeTier {
  if (bgChangePercent > LOCATION_TIER3_MIN_PERCENT) {
    return "major";
  }
  if (bgChangePercent >= LOCATION_TIER2_MIN_PERCENT) {
    return "slight";
  }
  return "normal";
}

/**
 * Evaluates exact 0%–100% background change across the 8x6 block grid using
 * lighting-normalized appearance + chromaticity + Sobel edge difference,
 * calibrated against the webcam's stationary noise floor.
 */
export function evaluateBlockGridBackground(
  model: LocationBaselineModel,
  live: LocationFrameData,
  faceBox: FaceBoundingBox | null
): BlockGridBackgroundEvaluation {
  const { frame: baseline, noiseFloor } = model;
  if (live.width !== baseline.width || live.height !== baseline.height) {
    return {
      skipped: true,
      skipReason: "dimension_mismatch",
      rawChangePercent: 0,
      changedBlocks: 0,
      totalActiveBlocks: 0,
      gainL: 1,
      gainR: 1,
      gainG: 1,
      gainB: 1,
      tier: "normal",
    };
  }

  const { blocks, gainL, gainR, gainG, gainB } = computeActiveBlockMetrics(
    baseline,
    live,
    faceBox
  );

  if (blocks.length < 4) {
    return {
      skipped: true,
      skipReason: "insufficient_background_blocks",
      rawChangePercent: 0,
      changedBlocks: 0,
      totalActiveBlocks: blocks.length,
      gainL: Number(gainL.toFixed(2)),
      gainR: Number(gainR.toFixed(2)),
      gainG: Number(gainG.toFixed(2)),
      gainB: Number(gainB.toFixed(2)),
      tier: "normal",
    };
  }

  const lumaThreshold = Math.max(
    BASE_BLOCK_LUMA_THRESHOLD,
    noiseFloor.luma * NOISE_FLOOR_MULTIPLIER
  );
  const chromaThreshold = Math.max(
    BASE_BLOCK_CHROMA_THRESHOLD,
    noiseFloor.chroma * NOISE_FLOOR_MULTIPLIER
  );
  const sobelThreshold = Math.max(
    BASE_BLOCK_SOBEL_THRESHOLD,
    noiseFloor.sobel * NOISE_FLOOR_MULTIPLIER
  );
  const sobelTexConfirmMin = Math.max(4.5, noiseFloor.sobel * 2.0);

  let changedBlocks = 0;
  for (let i = 0; i < blocks.length; i += 1) {
    const blk = blocks[i]!;
    const appearanceChanged =
      blk.lumaDiff >= lumaThreshold || blk.chromaDiff >= chromaThreshold;
    const edgeChanged =
      blk.sobelDiff >= sobelThreshold ||
      (blk.isTextured &&
        blk.sobelZnccDiff >= BASE_BLOCK_SOBEL_ZNCC_DIFF_THRESHOLD &&
        blk.sobelDiff >= sobelTexConfirmMin);

    if (appearanceChanged || edgeChanged) {
      changedBlocks += 1;
    }
  }

  const rawChangePercent = Math.round((changedBlocks / blocks.length) * 100);

  return {
    skipped: false,
    rawChangePercent,
    changedBlocks,
    totalActiveBlocks: blocks.length,
    gainL: Number(gainL.toFixed(2)),
    gainR: Number(gainR.toFixed(2)),
    gainG: Number(gainG.toFixed(2)),
    gainB: Number(gainB.toFixed(2)),
    tier: classifyBackgroundChangeTier(rawChangePercent),
  };
}
