export const LOCATION_GRID_WIDTH = 64;
export const LOCATION_GRID_HEIGHT = 48;
export const LOCATION_BASELINE_SAMPLE_INTERVAL_MS = 500;
export const LOCATION_BASELINE_STABLE_FRAMES_REQUIRED = 4;
export const LOCATION_BASELINE_MAX_WAIT_MS = 8000;
export const LOCATION_BG_CHECK_INTERVAL_MS = 500; // 500ms staggered 64x48 background check
export const LOCATION_STAGGER_OFFSET_MS = 250;
export const LOCATION_EDGE_SIMILARITY_THRESHOLD = 0.55;
export const LOCATION_CHROMA_DIFF_THRESHOLD = 0.042;
export const LOCATION_PLAIN_WALL_EDGE_THRESHOLD = 7.0;
export const LOCATION_PLAIN_WALL_CHROMA_THRESHOLD = 0.075;
export const LOCATION_ZONES_FAILED_REQUIRED = 2;
export const LOCATION_BG_WARNING_CONSECUTIVE_REQUIRED = 2; // 2 consecutive 500ms ticks (~1.0s) -> start 3.0s Reminder Phase
export const LOCATION_REMINDER_DURATION_MS = 3_000; // 3.0s live countdown reminder before official strike
export const LOCATION_BG_CONSECUTIVE_REQUIRED = 8; // 1.0s detection + 3.0s reminder (~4.0s total)
export const LOCATION_STRIKE_COOLDOWN_MS = 12_000; // 12-second cooldown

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
  meanEdgeBaseline: number;
  meanEdgeLive: number;
  edgeScore: number;
  chromaDiff: number;
  isPlainWall: boolean;
  structureFailed: boolean;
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
    { edge: number; chromaDiff: number; plainWall: boolean; failed: boolean }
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
 * Wide dynamic student + chair mask:
 * Expands the active MediaPipe face bounding box by 55% horizontally (covering
 * shoulders, chair back, and leaning) and extends all the way down to y = 1.0.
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
    const horizPad = boxW * 0.55;
    const topPad = boxH * 0.15;

    const maskMinX = Math.max(0.0, faceBox.minX - horizPad);
    const maskMaxX = Math.min(1.0, faceBox.maxX + horizPad);
    const maskMinY = Math.max(0.02, faceBox.minY - topPad);

    if (maskMaxX > maskMinX) {
      return nx >= maskMinX && nx <= maskMaxX && ny >= maskMinY && ny <= 1.0;
    }
  }

  // Fallback center-bottom exclusion (used only during perimeter stability calibration)
  return nx >= 0.16 && nx <= 0.84 && ny >= 0.18 && ny <= 1.0;
}

/**
 * Assigns unmasked outer perimeter pixels into 3 independent outer strips:
 * 1. Top Strip: Top 18% of frame (ny <= 0.18)
 * 2. Far-Left Strip: Far-left 16% of frame (nx <= 0.16, ny > 0.18)
 * 3. Far-Right Strip: Far-right 16% of frame (nx >= 0.84, ny > 0.18)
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

  if (ny <= 0.18) {
    return "top";
  }
  if (nx <= 0.16) {
    return "left";
  }
  if (nx >= 0.84) {
    return "right";
  }
  return null;
}

/**
 * Lightweight 3x3 box blur on a 64x48 float buffer to suppress webcam sensor
 * grain, JPEG compression artifacts, and minor 1-2px desk vibration.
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
 * Captures structural edges (doors, wall corners, shelves, frames) while
 * rejecting uniform luminance/auto-exposure shifts.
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
      // Scale down by 4 to keep magnitudes in intuitive [0..255] gradient range
      mag[rowCurr + x] = Math.sqrt(gx * gx + gy * gy) * 0.25;
    }
  }

  return mag;
}

/**
 * Captures a 64x48 exposure-invariant feature frame using a single reused
 * offscreen canvas (`{ willReadFrequently: true }`), returning 3x3 smoothed
 * luminance, Sobel gradient magnitude, and normalized chromaticity (r, g).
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
      if (rgbSum >= 36) {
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
 * Checks whether two consecutive 500ms calibration frames have settled in
 * auto-exposure and auto-white-balance across the outer perimeter strips.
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
        const dr = prev.chromaR[idx] - next.chromaR[idx];
        const dg = prev.chromaG[idx] - next.chromaG[idx];
        chromaDiffSum += Math.sqrt(dr * dr + dg * dg);
        chromaCount += 1;
      }
    }
  }

  if (pixelCount < 16) return true;

  const meanGrayDrift = grayDiffSum / pixelCount;
  const meanEdgeDrift = edgeDiffSum / pixelCount;
  const meanChromaDrift = chromaCount > 0 ? chromaDiffSum / chromaCount : 0;

  return meanGrayDrift < 4.5 && meanEdgeDrift < 3.5 && meanChromaDrift < 0.02;
}

/**
 * Averages multiple stable calibration frames into a clean, noise-free
 * baseline storing smoothed grayscale, Sobel edges, and normalized chromaticity.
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
    meanEdgeBaseline: 0,
    meanEdgeLive: 0,
    edgeScore: 1,
    chromaDiff: 0,
    isPlainWall: true,
    structureFailed: false,
    chromaFailed: false,
    failed: false,
  };
}

/**
 * Evaluates 3 independent outer perimeter strips (Top 18%, Far-Left 16%, Far-Right 16%)
 * using exposure-invariant Sobel edge similarity + normalized chromaticity (R/(R+G+B), G/(R+G+B)):
 * - Completely skips evaluation if no MediaPipe face box is active on this tick.
 * - Masks out the student + shoulders + chair back (face box expanded 55% horizontally to bottom).
 * - Plain-wall protection: blank walls never fail on edge noise; only strong chromaticity shifts fail them.
 * - Textured zones must fail BOTH edge similarity AND chromaticity similarity simultaneously.
 * - Consensus requires >= 2 of 3 zones (or all visible perimeter zones) to fail simultaneously.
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
    top: { edge: 1, chromaDiff: 0, plainWall: true, failed: false },
    left: { edge: 1, chromaDiff: 0, plainWall: true, failed: false },
    right: { edge: 1, chromaDiff: 0, plainWall: true, failed: false },
  };

  // Fix #2: Never compare background if no face box is detected on this tick
  if (!faceBox) {
    return {
      skipped: true,
      skipReason: "no_face_box",
      visibleZoneCount: 0,
      failedZoneCount: 0,
      failedZones: [],
      isMismatch: false,
      zones: emptyZones,
      zoneScores: emptyZoneScores,
    };
  }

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

  // Avoid outer 1px border where Sobel gradient is 0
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
    if (count < 6) {
      zoneDetails[zone] = {
        ...makeEmptyZoneDetail(zone),
        pixelCount: count,
      };
      continue;
    }

    visibleZones.push(zone);

    let sumEdgeA = 0;
    let sumEdgeB = 0;
    let dotEdge = 0;
    let normSqA = 0;
    let normSqB = 0;
    let chromaDiffSum = 0;
    let chromaValidCount = 0;

    for (let i = 0; i < count; i += 1) {
      const idx = indices[i];
      const ea = baseline.sobel[idx];
      const eb = live.sobel[idx];

      sumEdgeA += ea;
      sumEdgeB += eb;
      dotEdge += ea * eb;
      normSqA += ea * ea;
      normSqB += eb * eb;

      if (baseline.validChroma[idx] && live.validChroma[idx]) {
        const dr = baseline.chromaR[idx] - live.chromaR[idx];
        const dg = baseline.chromaG[idx] - live.chromaG[idx];
        chromaDiffSum += Math.sqrt(dr * dr + dg * dg);
        chromaValidCount += 1;
      }
    }

    const meanEdgeA = sumEdgeA / count;
    const meanEdgeB = sumEdgeB / count;
    const denom = Math.sqrt(normSqA * normSqB);
    const edgeScore =
      denom > 1e-3 && Number.isFinite(dotEdge / denom)
        ? clamp01(dotEdge / denom)
        : 1;
    const chromaDiff =
      chromaValidCount >= 4 ? chromaDiffSum / chromaValidCount : 0;

    const isPlainWall =
      meanEdgeA < LOCATION_PLAIN_WALL_EDGE_THRESHOLD &&
      meanEdgeB < LOCATION_PLAIN_WALL_EDGE_THRESHOLD;

    let structureFailed = false;
    let chromaFailed = false;
    let failed = false;

    if (isPlainWall) {
      // Plain blank wall protection: never fail on edge/sensor grain.
      // Fail ONLY if normalized chromaticity shifted strongly (e.g. moved to a differently colored wall/room).
      chromaFailed =
        chromaValidCount >= 4 &&
        chromaDiff > LOCATION_PLAIN_WALL_CHROMA_THRESHOLD;
      structureFailed = chromaFailed;
      failed = chromaFailed;
    } else {
      const edgeTextureChangedDramatically =
        Math.abs(meanEdgeB - meanEdgeA) > 12 &&
        (meanEdgeA < LOCATION_PLAIN_WALL_EDGE_THRESHOLD ||
          meanEdgeB < LOCATION_PLAIN_WALL_EDGE_THRESHOLD);

      structureFailed =
        edgeScore < LOCATION_EDGE_SIMILARITY_THRESHOLD ||
        edgeTextureChangedDramatically;
      chromaFailed =
        chromaValidCount >= 4 && chromaDiff > LOCATION_CHROMA_DIFF_THRESHOLD;

      // Require BOTH structural edge shift AND normalized chromaticity shift simultaneously
      failed = structureFailed && chromaFailed;
    }

    if (failed) {
      failedZones.push(zone);
    }

    zoneDetails[zone] = {
      zone,
      pixelCount: count,
      meanEdgeBaseline: Number(meanEdgeA.toFixed(2)),
      meanEdgeLive: Number(meanEdgeB.toFixed(2)),
      edgeScore: Number(edgeScore.toFixed(3)),
      chromaDiff: Number(chromaDiff.toFixed(4)),
      isPlainWall,
      structureFailed,
      chromaFailed,
      failed,
    };

    zoneScores[zone] = {
      edge: Number(edgeScore.toFixed(3)),
      chromaDiff: Number(chromaDiff.toFixed(4)),
      plainWall: isPlainWall,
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
