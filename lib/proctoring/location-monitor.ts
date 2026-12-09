export const LOCATION_GRID_WIDTH = 64;
export const LOCATION_GRID_HEIGHT = 48;
export const LOCATION_BASELINE_SAMPLE_INTERVAL_MS = 250;
export const LOCATION_BASELINE_STABLE_FRAMES_REQUIRED = 4; // ~1.0s at 250ms cadence
export const LOCATION_BASELINE_MAX_WAIT_MS = 5000;
export const LOCATION_BG_CHECK_INTERVAL_MS = 250; // Fast 250ms 64x48 background check (< 1ms CPU)
export const LOCATION_STAGGER_OFFSET_MS = 0;

// Calibrated stationary-safe multi-signal thresholds (lighting/auto-exposure invariant)
export const LOCATION_LUMA_DIFF_THRESHOLD = 0.34; // 1 - ZNCC_luma >= 0.34
export const LOCATION_SOBEL_DIFF_THRESHOLD = 0.42; // 1 - ZNCC_sobel >= 0.42
export const LOCATION_EDGE_DENSITY_DELTA_THRESHOLD = 5.5; // Textured <-> plain wall edge density shift
export const LOCATION_CHROMA_L1_THRESHOLD = 0.055; // |r_now - r_base| + |g_now - g_base| >= 0.055

export const LOCATION_ZONES_FAILED_REQUIRED = 2; // >= 2 of 3 outer zones (Top 20%, Left 20%, Right 20%)
export const LOCATION_BG_WARNING_CONSECUTIVE_REQUIRED = 2; // 2 consecutive 250ms ticks (500ms, < 1s) -> show amber countdown
export const LOCATION_BG_CLEAN_RESET_CONSECUTIVE_REQUIRED = 2; // 2 consecutive clean ticks -> clear reminder
export const LOCATION_REMINDER_DURATION_MS = 3_000; // Official violation at exactly 3.0s elapsed
export const LOCATION_STRIKE_COOLDOWN_MS = 12_000; // 12-second cooldown
export const LOCATION_FACE_MASK_FALLBACK_MS = 2_500; // Keep last known face center mask for 2.5s during brief face loss

export type BackgroundZoneId = "top" | "left" | "right";

export interface FaceBoundingBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface LocationFrameData {
  width: number;
  height: number;
  gray: Float32Array;
  sobel: Float32Array;
  chromaR: Float32Array;
  chromaG: Float32Array;
  validChroma: Uint8Array;
}

export interface ZoneVerificationDetail {
  zone: BackgroundZoneId;
  pixelCount: number;
  lumaDiff: number;
  sobelDiff: number;
  edgeDensityDelta: number;
  meanEdgeBaseline: number;
  meanEdgeLive: number;
  edgeScore: number;
  chromaDiff: number;
  lumaFailed: boolean;
  sobelFailed: boolean;
  chromaFailed: boolean;
  failed: boolean;
}

export interface ThreeZoneBackgroundEvaluation {
  skipped: boolean;
  skipReason?: string;
  visibleZoneCount: number;
  failedZoneCount: number;
  failedZones: BackgroundZoneId[];
  isMismatch: boolean;
  zones: Record<BackgroundZoneId, ZoneVerificationDetail>;
  zoneScores: Record<
    BackgroundZoneId,
    {
      lumaDiff: number;
      sobelDiff: number;
      edgeDelta: number;
      chromaDiff: number;
      failed: boolean;
    }
  >;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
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
 * Masks ONLY the student's central body/head column (`centerX ± 23%`, 46% width total),
 * keeping the outer perimeter strips (`Top 20%`, `Left 20%`, `Right 20%`) reliably open.
 * When `faceBox` is null (e.g. student briefly loses face tracking while carrying/rotating laptop),
 * cleanly falls back to the default center column (`x: 27%–73%`).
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

  const rawCenterX = faceBox ? (faceBox.minX + faceBox.maxX) / 2 : 0.5;
  // Keep center column clamped so at least one side strip always stays exposed
  const centerX = Math.max(0.26, Math.min(0.74, rawCenterX));
  const maskMinX = Math.max(0.0, centerX - 0.23);
  const maskMaxX = Math.min(1.0, centerX + 0.23);
  // Protect Top 20% ceiling/upper wall unless the student's head is very high
  const maskMinY = faceBox ? Math.max(0.16, faceBox.minY - 0.05) : 0.20;

  return nx >= maskMinX && nx <= maskMaxX && ny >= maskMinY && ny <= 1.0;
}

/**
 * Assigns unmasked outer perimeter pixels into 3 independent outer zones:
 * 1. Top 20%: ny <= 0.20
 * 2. Left 20%: nx <= 0.20 (ny > 0.20)
 * 3. Right 20%: nx >= 0.80 (ny > 0.20)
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

  if (ny <= 0.20) {
    return "top";
  }
  if (nx <= 0.20) {
    return "left";
  }
  if (nx >= 0.80) {
    return "right";
  }
  return null;
}

/**
 * Lightweight 3x3 box blur on a 64x48 float buffer to suppress webcam sensor
 * grain, JPEG compression artifacts, and minor desk vibration.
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
 * Captures a 64x48 exposure-invariant feature frame using a single reused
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

    const rawGray = new Float32Array(total);
    const rawChromaR = new Float32Array(total);
    const rawChromaG = new Float32Array(total);
    const validChroma = new Uint8Array(total);

    for (let i = 0; i < total; i += 1) {
      const p = i * 4;
      const r = imgData[p];
      const g = imgData[p + 1];
      const b = imgData[p + 2];
      rawGray[i] = 0.299 * r + 0.587 * g + 0.114 * b;

      const rgbSum = r + g + b;
      if (rgbSum >= 30) {
        rawChromaR[i] = r / rgbSum;
        rawChromaG[i] = g / rgbSum;
        validChroma[i] = 1;
      } else {
        rawChromaR[i] = 1 / 3;
        rawChromaG[i] = 1 / 3;
        validChroma[i] = 0;
      }
    }

    const gray = applyBoxBlur3x3(rawGray, width, height);
    const chromaR = applyBoxBlur3x3(rawChromaR, width, height);
    const chromaG = applyBoxBlur3x3(rawChromaG, width, height);
    const sobel = computeSobelMagnitudeMap(gray, width, height);

    return {
      width,
      height,
      gray,
      sobel,
      chromaR,
      chromaG,
      validChroma,
    };
  } catch {
    return null;
  }
}

/**
 * Checks whether two consecutive 250ms calibration frames have settled across
 * the outer perimeter zones.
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
  let chromaDiffSum = 0;
  let pixelCount = 0;
  let chromaCount = 0;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const zone = getBackgroundPerimeterZone(x, y, width, height, faceBox);
      if (!zone) continue;

      const idx = y * width + x;
      grayDiffSum += Math.abs(prev.gray[idx] - next.gray[idx]);
      edgeDiffSum += Math.abs(prev.sobel[idx] - next.sobel[idx]);
      pixelCount += 1;

      if (prev.validChroma[idx] && next.validChroma[idx]) {
        chromaDiffSum +=
          Math.abs(prev.chromaR[idx] - next.chromaR[idx]) +
          Math.abs(prev.chromaG[idx] - next.chromaG[idx]);
        chromaCount += 1;
      }
    }
  }

  if (pixelCount < 16) return true;

  const meanGrayDrift = grayDiffSum / pixelCount;
  const meanEdgeDrift = edgeDiffSum / pixelCount;
  const meanChromaDrift = chromaCount > 0 ? chromaDiffSum / chromaCount : 0;

  return meanGrayDrift < 5.5 && meanEdgeDrift < 4.0 && meanChromaDrift < 0.025;
}

/**
 * Averages multiple stable calibration frames into a clean baseline.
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

  const avgGray = new Float32Array(total);
  const avgChromaR = new Float32Array(total);
  const avgChromaG = new Float32Array(total);
  const validVotes = new Uint16Array(total);
  const count = validFrames.length;

  for (let f = 0; f < count; f += 1) {
    const frame = validFrames[f];
    for (let i = 0; i < total; i += 1) {
      avgGray[i] += frame.gray[i];
      avgChromaR[i] += frame.chromaR[i];
      avgChromaG[i] += frame.chromaG[i];
      if (frame.validChroma[i]) {
        validVotes[i] += 1;
      }
    }
  }

  const validChroma = new Uint8Array(total);
  const minVotes = Math.ceil(count / 2);
  for (let i = 0; i < total; i += 1) {
    avgGray[i] /= count;
    avgChromaR[i] /= count;
    avgChromaG[i] /= count;
    validChroma[i] = validVotes[i] >= minVotes ? 1 : 0;
  }

  const gray = applyBoxBlur3x3(avgGray, width, height);
  const chromaR = applyBoxBlur3x3(avgChromaR, width, height);
  const chromaG = applyBoxBlur3x3(avgChromaG, width, height);
  const sobel = computeSobelMagnitudeMap(gray, width, height);

  return {
    width,
    height,
    gray,
    sobel,
    chromaR,
    chromaG,
    validChroma,
  };
}

function makeEmptyZoneDetail(zone: BackgroundZoneId): ZoneVerificationDetail {
  return {
    zone,
    pixelCount: 0,
    lumaDiff: 0,
    sobelDiff: 0,
    edgeDensityDelta: 0,
    meanEdgeBaseline: 0,
    meanEdgeLive: 0,
    edgeScore: 1,
    chromaDiff: 0,
    lumaFailed: false,
    sobelFailed: false,
    chromaFailed: false,
    failed: false,
  };
}

/**
 * Evaluates 3 outer perimeter zones (Top 20%, Left 20%, Right 20%) using 3 lighting-invariant signals:
 * 1. Zero-Mean Luma Correlation (1 - ZNCC_luma) + contrast-collapse detection
 * 2. Sobel Edge Structure (1 - ZNCC_sobel) + edge density delta (|meanEdgeLive - meanEdgeBase|)
 * 3. Normalized Chromaticity Shift (mean(|r_now - r_base| + |g_now - g_base|))
 *
 * - Masks ONLY the student's center column (`centerX ± 23%`) and falls back to `x: 27%–73%`
 *   when face tracking is temporarily absent (NEVER skips/resets during laptop movement).
 * - Marks a zone CHANGED if ANY normalized signal crosses its calibrated threshold.
 * - Requires >= 2 of 3 outer zones to be CHANGED simultaneously.
 */
export function evaluateThreeZoneBackground(
  baseline: LocationFrameData,
  live: LocationFrameData,
  faceBox: FaceBoundingBox | null
): ThreeZoneBackgroundEvaluation {
  const zoneIds: BackgroundZoneId[] = ["top", "left", "right"];
  const emptyZones: Record<BackgroundZoneId, ZoneVerificationDetail> = {
    top: makeEmptyZoneDetail("top"),
    left: makeEmptyZoneDetail("left"),
    right: makeEmptyZoneDetail("right"),
  };
  const emptyZoneScores: ThreeZoneBackgroundEvaluation["zoneScores"] = {
    top: { lumaDiff: 0, sobelDiff: 0, edgeDelta: 0, chromaDiff: 0, failed: false },
    left: { lumaDiff: 0, sobelDiff: 0, edgeDelta: 0, chromaDiff: 0, failed: false },
    right: { lumaDiff: 0, sobelDiff: 0, edgeDelta: 0, chromaDiff: 0, failed: false },
  };

  const { width, height } = baseline;
  if (live.width !== width || live.height !== height) {
    return {
      skipped: true,
      skipReason: "dimension_mismatch",
      visibleZoneCount: 0,
      failedZoneCount: 0,
      failedZones: [],
      isMismatch: false,
      zones: emptyZones,
      zoneScores: emptyZoneScores,
    };
  }

  const zoneIndices: Record<BackgroundZoneId, number[]> = {
    top: [],
    left: [],
    right: [],
  };

  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const zone = getBackgroundPerimeterZone(x, y, width, height, faceBox);
      if (zone) {
        zoneIndices[zone].push(y * width + x);
      }
    }
  }

  const zoneDetails = { ...emptyZones };
  const zoneScores = { ...emptyZoneScores };
  const visibleZones: BackgroundZoneId[] = [];
  const failedZones: BackgroundZoneId[] = [];

  for (const zone of zoneIds) {
    const indices = zoneIndices[zone];
    const count = indices.length;
    if (count < 8) {
      zoneDetails[zone] = {
        ...makeEmptyZoneDetail(zone),
        pixelCount: count,
      };
      continue;
    }

    visibleZones.push(zone);

    // Pass 1: Compute means for zero-mean normalization (immune to uniform brightness/exposure shifts)
    let sumGrayA = 0;
    let sumGrayB = 0;
    let sumEdgeA = 0;
    let sumEdgeB = 0;
    let chromaDiffSum = 0;
    let chromaValidCount = 0;

    for (let i = 0; i < count; i += 1) {
      const idx = indices[i];
      sumGrayA += baseline.gray[idx];
      sumGrayB += live.gray[idx];
      sumEdgeA += baseline.sobel[idx];
      sumEdgeB += live.sobel[idx];

      if (baseline.validChroma[idx] && live.validChroma[idx]) {
        chromaDiffSum +=
          Math.abs(baseline.chromaR[idx] - live.chromaR[idx]) +
          Math.abs(baseline.chromaG[idx] - live.chromaG[idx]);
        chromaValidCount += 1;
      }
    }

    const meanGrayA = sumGrayA / count;
    const meanGrayB = sumGrayB / count;
    const meanEdgeA = sumEdgeA / count;
    const meanEdgeB = sumEdgeB / count;

    // Pass 2: Zero-mean normalized cross-correlation (ZNCC) for Luma & Sobel Edges
    let covGray = 0;
    let varGrayA = 0;
    let varGrayB = 0;
    let covEdge = 0;
    let varEdgeA = 0;
    let varEdgeB = 0;

    for (let i = 0; i < count; i += 1) {
      const idx = indices[i];
      const dga = baseline.gray[idx] - meanGrayA;
      const dgb = live.gray[idx] - meanGrayB;
      covGray += dga * dgb;
      varGrayA += dga * dga;
      varGrayB += dgb * dgb;

      const dea = baseline.sobel[idx] - meanEdgeA;
      const deb = live.sobel[idx] - meanEdgeB;
      covEdge += dea * deb;
      varEdgeA += dea * dea;
      varEdgeB += deb * deb;
    }

    const stdGrayA = Math.sqrt(varGrayA / count);
    const stdGrayB = Math.sqrt(varGrayB / count);
    const grayDenom = Math.sqrt(varGrayA * varGrayB);

    let lumaDiff = 0;
    const hasLumaContrast = stdGrayA >= 6.0 || stdGrayB >= 6.0;
    const bothHaveLumaContrast = stdGrayA >= 5.0 && stdGrayB >= 5.0;
    if (bothHaveLumaContrast && grayDenom > 1e-3) {
      const znccLuma = Math.max(-1, Math.min(1, covGray / grayDenom));
      lumaDiff = clamp01(1 - Math.max(0, znccLuma));
    } else if (hasLumaContrast && Math.abs(stdGrayB - stdGrayA) >= 11.0) {
      // Textured room rotated to a plain wall (or vice-versa)
      lumaDiff = 0.85;
    }

    const edgeDenom = Math.sqrt(varEdgeA * varEdgeB);
    const edgeDensityDelta = Math.abs(meanEdgeB - meanEdgeA);
    let sobelScore = 1;
    let sobelDiff = 0;

    const hasEdgeTexture = meanEdgeA >= 5.5 || meanEdgeB >= 5.5;
    const bothHaveEdgeTexture = meanEdgeA >= 5.0 && meanEdgeB >= 5.0;
    if (bothHaveEdgeTexture && edgeDenom > 1e-3) {
      const znccSobel = Math.max(-1, Math.min(1, covEdge / edgeDenom));
      sobelScore = clamp01(znccSobel);
      sobelDiff = clamp01(1 - sobelScore);
    } else if (hasEdgeTexture && edgeDensityDelta >= LOCATION_EDGE_DENSITY_DELTA_THRESHOLD) {
      // Sharp textured-to-plain or plain-to-textured structural change
      sobelScore = 0.15;
      sobelDiff = 0.85;
    }

    const chromaDiff =
      chromaValidCount >= 4 ? chromaDiffSum / chromaValidCount : 0;

    const lumaFailed = lumaDiff >= LOCATION_LUMA_DIFF_THRESHOLD;
    const sobelFailed =
      (hasEdgeTexture && sobelDiff >= LOCATION_SOBEL_DIFF_THRESHOLD) ||
      (edgeDensityDelta >= LOCATION_EDGE_DENSITY_DELTA_THRESHOLD &&
        Math.min(meanEdgeA, meanEdgeB) < 6.0) ||
      edgeDensityDelta >= 8.5;
    const chromaFailed =
      chromaValidCount >= 4 && chromaDiff >= LOCATION_CHROMA_L1_THRESHOLD;

    // ANY lighting-invariant signal crossing its calibrated threshold marks the zone CHANGED
    const failed = lumaFailed || sobelFailed || chromaFailed;

    if (failed) {
      failedZones.push(zone);
    }

    zoneDetails[zone] = {
      zone,
      pixelCount: count,
      lumaDiff: Number(lumaDiff.toFixed(3)),
      sobelDiff: Number(sobelDiff.toFixed(3)),
      edgeDensityDelta: Number(edgeDensityDelta.toFixed(2)),
      meanEdgeBaseline: Number(meanEdgeA.toFixed(2)),
      meanEdgeLive: Number(meanEdgeB.toFixed(2)),
      edgeScore: Number(sobelScore.toFixed(3)),
      chromaDiff: Number(chromaDiff.toFixed(4)),
      lumaFailed,
      sobelFailed,
      chromaFailed,
      failed,
    };

    zoneScores[zone] = {
      lumaDiff: Number(lumaDiff.toFixed(3)),
      sobelDiff: Number(sobelDiff.toFixed(3)),
      edgeDelta: Number(edgeDensityDelta.toFixed(2)),
      chromaDiff: Number(chromaDiff.toFixed(4)),
      failed,
    };
  }

  if (visibleZones.length === 0) {
    return {
      skipped: true,
      skipReason: "no_visible_perimeter",
      visibleZoneCount: 0,
      failedZoneCount: 0,
      failedZones: [],
      isMismatch: false,
      zones: zoneDetails,
      zoneScores,
    };
  }

  const requiredFailed = Math.min(
    LOCATION_ZONES_FAILED_REQUIRED,
    visibleZones.length
  );
  const failedZoneCount = failedZones.length;
  const isMismatch = failedZoneCount >= requiredFailed;

  return {
    skipped: false,
    visibleZoneCount: visibleZones.length,
    failedZoneCount,
    failedZones,
    isMismatch,
    zones: zoneDetails,
    zoneScores,
  };
}
