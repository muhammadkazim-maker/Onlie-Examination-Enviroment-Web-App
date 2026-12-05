export const LOCATION_GRID_WIDTH = 64;
export const LOCATION_GRID_HEIGHT = 48;
export const LOCATION_BASELINE_STABILIZE_MS = 2000;
export const LOCATION_BASELINE_SAMPLE_COUNT = 4;
export const LOCATION_BG_CHECK_INTERVAL_MS = 2000;
export const LOCATION_STAGGER_OFFSET_MS = 700;
export const LOCATION_ZNCC_THRESHOLD = 0.45;
export const LOCATION_LOW_TEXTURE_STD_THRESHOLD = 8;
export const LOCATION_ZONES_FAILED_REQUIRED = 2;
export const LOCATION_BG_WARNING_CONSECUTIVE_REQUIRED = 2; // 2 consecutive checks (~4 seconds) -> Stage 1 Yellow Pre-Warning
export const LOCATION_BG_CONSECUTIVE_REQUIRED = 4; // 4 consecutive checks (~8 continuous seconds) -> Stage 2 Official Red Strike
export const LOCATION_STRIKE_COOLDOWN_MS = 30_000; // 30-second cooldown

export type BackgroundZoneId = "top" | "left" | "right";

export interface FaceBoundingBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface ZoneVerificationDetail {
  zone: BackgroundZoneId;
  pixelCount: number;
  meanBaseline: number;
  meanLive: number;
  stdBaseline: number;
  stdLive: number;
  isLowTexture: boolean;
  zncc: number;
  relativeShift: number;
  failed: boolean;
}

export interface ThreeZoneBackgroundEvaluation {
  failedZoneCount: number;
  failedZones: BackgroundZoneId[];
  isMismatch: boolean;
  zones: Record<BackgroundZoneId, ZoneVerificationDetail>;
  summaryScore: number;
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
 * posture shifts, leaning, or breathing never pollute background evaluation.
 *
 * - When a MediaPipe face bounding box is active: expands horizontally by 45%
 *   and extends all the way down to the bottom of the frame (y = 1.0).
 * - When no face box is available: excludes center-bottom (x: 20%-80%, y: 22%-100%).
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
    const horizPad = boxW * 0.45;
    const topPad = boxH * 0.12;

    const maskMinX = Math.max(0.06, faceBox.minX - horizPad);
    const maskMaxX = Math.min(0.94, faceBox.maxX + horizPad);
    const maskMinY = Math.max(0.04, faceBox.minY - topPad);

    if (maskMaxX > maskMinX) {
      return nx >= maskMinX && nx <= maskMaxX && ny >= maskMinY && ny <= 1.0;
    }
  }

  return nx >= 0.2 && nx <= 0.8 && ny >= 0.22 && ny <= 1.0;
}

/**
 * Assigns unmasked outer perimeter pixels into 3 independent background zones:
 * 1. Top Zone: Top 22% of the frame (ny <= 0.22) — ceiling / upper wall
 * 2. Left Zone: Far-left 20% of the frame (nx <= 0.20, ny > 0.22)
 * 3. Right Zone: Far-right 20% of the frame (nx >= 0.80, ny > 0.22)
 * Returns null if the pixel falls inside the student mask or interior region.
 */
export function getBackgroundPerimeterZone(
  x: number,
  y: number,
  width: number = LOCATION_GRID_WIDTH,
  height: number = LOCATION_GRID_HEIGHT,
  faceBox: FaceBoundingBox | null = null
): BackgroundZoneId | null {
  if (isPixelInStudentMask(x, y, width, height, faceBox)) {
    return null;
  }

  const nx = (x + 0.5) / width;
  const ny = (y + 0.5) / height;

  if (ny <= 0.22) {
    return "top";
  }
  if (nx <= 0.2) {
    return "left";
  }
  if (nx >= 0.8) {
    return "right";
  }
  return null;
}

/**
 * Applies a lightweight 3x3 box blur on a 64x48 grayscale buffer so webcam sensor
 * grain, compression artifacts, and 1-2 pixel vibrations are completely smoothed out.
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
 * Averages multiple 64x48 grayscale frames (e.g., 4 consecutive frames over ~2s)
 * and applies a 3x3 box blur to produce a clean, noise-free baseline buffer.
 */
export function averageGrayscaleLocationFrames(
  frames: Float32Array[],
  width: number = LOCATION_GRID_WIDTH,
  height: number = LOCATION_GRID_HEIGHT
): Float32Array | null {
  const total = width * height;
  const validFrames = frames.filter((f) => f && f.length === total);
  if (validFrames.length === 0) return null;

  const avg = new Float32Array(total);
  const count = validFrames.length;
  for (let f = 0; f < count; f += 1) {
    const frame = validFrames[f];
    for (let i = 0; i < total; i += 1) {
      avg[i] += frame[i] ?? 0;
    }
  }
  for (let i = 0; i < total; i += 1) {
    avg[i] /= count;
  }

  return applyBoxBlur3x3(avg, width, height);
}

/**
 * Captures a 64x48 grayscale frame using a single reused offscreen canvas
 * configured with `{ willReadFrequently: true }` and applies a 3x3 box blur.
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
    const raw = new Float32Array(width * height);

    for (let i = 0; i < raw.length; i += 1) {
      const p = i * 4;
      raw[i] =
        0.299 * imgData[p] + 0.587 * imgData[p + 1] + 0.114 * imgData[p + 2];
    }

    return applyBoxBlur3x3(raw, width, height);
  } catch {
    return null;
  }
}

/**
 * Evaluates the 3 outer perimeter background zones (Top, Left, Right) independently
 * with flat-wall / low-texture protection and auto-exposure invariance:
 * - Both baseline and live buffers are 3x3 smoothed.
 * - For textured zones (std >= 8 in both baseline and live): fails only if ZNCC < 0.45.
 * - For low-texture / plain-wall zones (std < 8 in baseline or live): ZNCC is skipped;
 *   Instead checks whether the zone's texture state flipped drastically (e.g. plain wall -> high-contrast bookshelf
 *   with std delta > 24) OR its exposure-normalized mean intensity shifted drastically (> 52 luma)
 *   relative to the global background exposure shift.
 * - Multi-Zone Consensus: Only flags `isMismatch = true` when at least 2 out of 3 zones fail simultaneously.
 */
export function evaluateThreeZoneBackground(
  baselineVec: ArrayLike<number>,
  liveVec: ArrayLike<number>,
  faceBox: FaceBoundingBox | null = null,
  width: number = LOCATION_GRID_WIDTH,
  height: number = LOCATION_GRID_HEIGHT
): ThreeZoneBackgroundEvaluation {
  const total = width * height;
  const smoothA = applyBoxBlur3x3(baselineVec, width, height);
  const smoothB = applyBoxBlur3x3(liveVec, width, height);

  const zoneIds: BackgroundZoneId[] = ["top", "left", "right"];
  const zoneIndices: Record<BackgroundZoneId, number[]> = {
    top: [],
    left: [],
    right: [],
  };

  if (baselineVec.length >= total && liveVec.length >= total) {
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const zone = getBackgroundPerimeterZone(x, y, width, height, faceBox);
        if (zone) {
          zoneIndices[zone].push(y * width + x);
        }
      }
    }
  }

  const rawStats: Record<
    BackgroundZoneId,
    {
      count: number;
      meanA: number;
      meanB: number;
      stdA: number;
      stdB: number;
      zncc: number;
    }
  > = {
    top: { count: 0, meanA: 0, meanB: 0, stdA: 0, stdB: 0, zncc: 1 },
    left: { count: 0, meanA: 0, meanB: 0, stdA: 0, stdB: 0, zncc: 1 },
    right: { count: 0, meanA: 0, meanB: 0, stdA: 0, stdB: 0, zncc: 1 },
  };

  for (const zone of zoneIds) {
    const indices = zoneIndices[zone];
    const count = indices.length;
    if (count < 8) {
      rawStats[zone] = { count, meanA: 0, meanB: 0, stdA: 0, stdB: 0, zncc: 1 };
      continue;
    }

    let sumA = 0;
    let sumB = 0;
    for (let i = 0; i < count; i += 1) {
      const idx = indices[i];
      sumA += smoothA[idx];
      sumB += smoothB[idx];
    }
    const meanA = sumA / count;
    const meanB = sumB / count;

    let num = 0;
    let varSqA = 0;
    let varSqB = 0;
    for (let i = 0; i < count; i += 1) {
      const idx = indices[i];
      const da = smoothA[idx] - meanA;
      const db = smoothB[idx] - meanB;
      num += da * db;
      varSqA += da * da;
      varSqB += db * db;
    }

    const stdA = Math.sqrt(varSqA / count);
    const stdB = Math.sqrt(varSqB / count);
    const denom = Math.sqrt(varSqA * varSqB);
    const zncc =
      denom > 1e-3 && Number.isFinite(num / denom)
        ? Math.max(-1, Math.min(1, num / denom))
        : 1;

    rawStats[zone] = { count, meanA, meanB, stdA, stdB, zncc };
  }

  // Compute global auto-exposure / room-brightness delta across valid zones
  // so uniform webcam exposure shifts or screen brightness reflections cancel out.
  const validZones = zoneIds.filter((z) => rawStats[z].count >= 8);
  const globalDeltaSum = validZones.reduce(
    (acc, z) => acc + (rawStats[z].meanB - rawStats[z].meanA),
    0
  );
  const globalExposureDelta =
    validZones.length > 0 ? globalDeltaSum / validZones.length : 0;

  const zoneDetails = {} as Record<BackgroundZoneId, ZoneVerificationDetail>;
  const failedZones: BackgroundZoneId[] = [];

  for (const zone of zoneIds) {
    const st = rawStats[zone];
    if (st.count < 8) {
      zoneDetails[zone] = {
        zone,
        pixelCount: st.count,
        meanBaseline: 0,
        meanLive: 0,
        stdBaseline: 0,
        stdLive: 0,
        isLowTexture: true,
        zncc: 1,
        relativeShift: 0,
        failed: false,
      };
      continue;
    }

    const isLowTexture =
      st.stdA < LOCATION_LOW_TEXTURE_STD_THRESHOLD ||
      st.stdB < LOCATION_LOW_TEXTURE_STD_THRESHOLD;

    // Difference in this zone's brightness change relative to the rest of the room
    const zoneDelta = st.meanB - st.meanA;
    const relativeShift = Math.abs(zoneDelta - globalExposureDelta);
    const textureFlip = Math.abs(st.stdB - st.stdA) > 22;

    let failed = false;
    if (isLowTexture) {
      // Plain wall / low-texture protection: never fail on ZNCC noise alone.
      // Only fail if a plain wall turned into high-contrast clutter (textureFlip)
      // or shifted drastically in structural brightness compared to the other zones.
      failed = textureFlip || relativeShift > 48;
    } else {
      // Textured zone: fail only if ZNCC drops below 0.45
      failed = st.zncc < LOCATION_ZNCC_THRESHOLD;
    }

    if (failed) {
      failedZones.push(zone);
    }

    zoneDetails[zone] = {
      zone,
      pixelCount: st.count,
      meanBaseline: Number(st.meanA.toFixed(2)),
      meanLive: Number(st.meanB.toFixed(2)),
      stdBaseline: Number(st.stdA.toFixed(2)),
      stdLive: Number(st.stdB.toFixed(2)),
      isLowTexture,
      zncc: Number(st.zncc.toFixed(3)),
      relativeShift: Number(relativeShift.toFixed(2)),
      failed,
    };
  }

  const failedZoneCount = failedZones.length;
  const isMismatch = failedZoneCount >= LOCATION_ZONES_FAILED_REQUIRED;
  const summaryScore =
    validZones.length > 0
      ? Number(
          (
            validZones.reduce((acc, z) => acc + rawStats[z].zncc, 0) /
            validZones.length
          ).toFixed(3)
        )
      : 1;

  return {
    failedZoneCount,
    failedZones,
    isMismatch,
    zones: zoneDetails,
    summaryScore,
  };
}

/**
 * Backwards-compatible helper returning the 3-zone summary similarity score.
 */
export function computeMaskedZncc(
  vecA: ArrayLike<number>,
  vecB: ArrayLike<number>,
  faceBox: FaceBoundingBox | null = null,
  width: number = LOCATION_GRID_WIDTH,
  height: number = LOCATION_GRID_HEIGHT
): number {
  const evalResult = evaluateThreeZoneBackground(
    vecA,
    vecB,
    faceBox,
    width,
    height
  );
  return evalResult.summaryScore;
}
