import type { BaselineLocation } from "@/types/exam";

export const SCENE_GRID_WIDTH = 32;
export const SCENE_GRID_HEIGHT = 24;
export const SCENE_CALIBRATION_MS = 2500;
export const SCENE_POLL_INTERVAL_MS = 1500;
export const SCENE_VIOLATION_CONTINUOUS_MS = 3000;
export const SCENE_DIFF_THRESHOLD = 0.24;

export const GPS_MIN_RADIUS_METERS = 80;
export const GPS_ACCURACY_BUFFER_METERS = 40;
export const GPS_CONSECUTIVE_REQUIRED = 3;
export const GPS_POLL_INTERVAL_MS = 15000;

export interface GeoCoordsReading {
  lat: number;
  lng: number;
  accuracy: number;
  capturedAt: number;
}

export interface GpsTrackerState {
  consecutiveOutOfBounds: number;
  lastDistanceMeters: number;
  lastAllowedMeters: number;
}

export interface SceneLockState {
  calibrationStartedAtMs: number;
  calibratedBaseline: Float32Array | null;
  accumulator: Float32Array;
  calibrationSampleCount: number;
  mismatchStartedAtMs: number | null;
  consecutiveMismatchCount: number;
  lastDiffScore: number;
}

export interface SceneEvaluationResult {
  phase: "calibrating" | "monitoring";
  diffScore: number;
  mismatchActive: boolean;
  triggered: boolean;
}

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function haversineMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const earthRadiusMeters = 6_371_000;
  const dLat = toRadians(lat2 - lat1);
  const dLng = toRadians(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return earthRadiusMeters * c;
}

export function computeGeofenceLimitMeters(accuracyMeters: number): number {
  const validAcc =
    Number.isFinite(accuracyMeters) && accuracyMeters > 0 ? accuracyMeters : 0;
  return Math.max(GPS_MIN_RADIUS_METERS, validAcc + GPS_ACCURACY_BUFFER_METERS);
}

export function createGpsTrackerState(): GpsTrackerState {
  return {
    consecutiveOutOfBounds: 0,
    lastDistanceMeters: 0,
    lastAllowedMeters: GPS_MIN_RADIUS_METERS,
  };
}

export function evaluateGpsSample(
  baseline: Pick<BaselineLocation, "lat" | "lng">,
  current: GeoCoordsReading
): {
  distanceMeters: number;
  allowedMeters: number;
  outOfBounds: boolean;
} {
  const distanceMeters = haversineMeters(
    baseline.lat,
    baseline.lng,
    current.lat,
    current.lng
  );
  const allowedMeters = computeGeofenceLimitMeters(current.accuracy);
  return {
    distanceMeters,
    allowedMeters,
    outOfBounds: distanceMeters > allowedMeters,
  };
}

export function stepGpsConsecutiveCheck(
  state: GpsTrackerState,
  baseline: Pick<BaselineLocation, "lat" | "lng">,
  current: GeoCoordsReading,
  requiredConsecutive: number = GPS_CONSECUTIVE_REQUIRED
): {
  triggered: boolean;
  distanceMeters: number;
  allowedMeters: number;
  nextState: GpsTrackerState;
} {
  const evalResult = evaluateGpsSample(baseline, current);
  if (!evalResult.outOfBounds) {
    return {
      triggered: false,
      distanceMeters: evalResult.distanceMeters,
      allowedMeters: evalResult.allowedMeters,
      nextState: {
        consecutiveOutOfBounds: 0,
        lastDistanceMeters: evalResult.distanceMeters,
        lastAllowedMeters: evalResult.allowedMeters,
      },
    };
  }

  const nextConsecutive = state.consecutiveOutOfBounds + 1;
  return {
    triggered: nextConsecutive >= requiredConsecutive,
    distanceMeters: evalResult.distanceMeters,
    allowedMeters: evalResult.allowedMeters,
    nextState: {
      consecutiveOutOfBounds: nextConsecutive,
      lastDistanceMeters: evalResult.distanceMeters,
      lastAllowedMeters: evalResult.allowedMeters,
    },
  };
}

export async function requestCurrentBaselineLocation(
  timeoutMs: number = 8000
): Promise<{
  location: BaselineLocation | null;
  permissionDenied: boolean;
  error: string | null;
}> {
  if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
    return {
      location: null,
      permissionDenied: false,
      error: "Geolocation API is not supported on this browser.",
    };
  }

  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        resolve({
          location: {
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            accuracy: pos.coords.accuracy ?? 0,
            capturedAt: pos.timestamp || Date.now(),
          },
          permissionDenied: false,
          error: null,
        });
      },
      (err) => {
        resolve({
          location: null,
          permissionDenied: err.code === 1,
          error: err.message || "Unable to read GPS location.",
        });
      },
      {
        enableHighAccuracy: true,
        maximumAge: 10_000,
        timeout: timeoutMs,
      }
    );
  });
}

/**
 * Masks out the center ~50% student head/torso seating zone so minor leaning,
 * breathing, or nodding inside the chair does not distort background comparison.
 */
export function isStudentCenterMasked(
  x: number,
  y: number,
  width: number = SCENE_GRID_WIDTH,
  height: number = SCENE_GRID_HEIGHT
): boolean {
  const nx = (x + 0.5) / width;
  const ny = (y + 0.5) / height;
  return nx >= 0.175 && nx <= 0.825 && ny >= 0.12 && ny <= 0.94;
}

export function captureGrayscaleSceneFrame(
  video: HTMLVideoElement,
  canvas?: HTMLCanvasElement | null,
  width: number = SCENE_GRID_WIDTH,
  height: number = SCENE_GRID_HEIGHT
): Float32Array | null {
  if (
    !video ||
    video.readyState < 2 ||
    video.videoWidth === 0 ||
    video.videoHeight === 0 ||
    typeof document === "undefined"
  ) {
    return null;
  }

  const targetCanvas = canvas ?? document.createElement("canvas");
  if (targetCanvas.width !== width) targetCanvas.width = width;
  if (targetCanvas.height !== height) targetCanvas.height = height;

  const ctx = targetCanvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  ctx.drawImage(video, 0, 0, width, height);
  const imgData = ctx.getImageData(0, 0, width, height).data;
  const out = new Float32Array(width * height);

  for (let i = 0; i < out.length; i += 1) {
    const p = i * 4;
    out[i] = 0.299 * imgData[p] + 0.587 * imgData[p + 1] + 0.114 * imgData[p + 2];
  }

  return out;
}

/**
 * Computes brightness-normalized Mean Absolute Difference over ONLY the outer-border
 * background pixels (skipping the center student region). Clamped brightness compensation
 * absorbs room lamp/auto-exposure fluctuations (+/-45 luma) while catching camera
 * blocking, room moves, or turning toward another wall.
 */
export function computeNormalizedBackgroundDiff(
  baseline: ArrayLike<number>,
  current: ArrayLike<number>,
  width: number = SCENE_GRID_WIDTH,
  height: number = SCENE_GRID_HEIGHT
): number {
  const total = width * height;
  if (baseline.length < total || current.length < total) {
    return 0;
  }

  let borderCount = 0;
  let sumA = 0;
  let sumB = 0;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (isStudentCenterMasked(x, y, width, height)) continue;
      const idx = y * width + x;
      sumA += baseline[idx];
      sumB += current[idx];
      borderCount += 1;
    }
  }

  if (borderCount === 0) return 0;

  const meanA = sumA / borderCount;
  const meanB = sumB / borderCount;
  const rawShift = meanB - meanA;
  const clampedExposureShift = Math.max(-45, Math.min(45, rawShift));

  let absDiffSum = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (isStudentCenterMasked(x, y, width, height)) continue;
      const idx = y * width + x;
      const compensatedCurrent = current[idx] - clampedExposureShift;
      absDiffSum += Math.abs(baseline[idx] - compensatedCurrent);
    }
  }

  return absDiffSum / (borderCount * 255);
}

export function createSceneLockState(
  nowMs: number,
  width: number = SCENE_GRID_WIDTH,
  height: number = SCENE_GRID_HEIGHT
): SceneLockState {
  return {
    calibrationStartedAtMs: nowMs,
    calibratedBaseline: null,
    accumulator: new Float32Array(width * height),
    calibrationSampleCount: 0,
    mismatchStartedAtMs: null,
    consecutiveMismatchCount: 0,
    lastDiffScore: 0,
  };
}

export function resetSceneMismatchWindow(state: SceneLockState): void {
  state.mismatchStartedAtMs = null;
  state.consecutiveMismatchCount = 0;
  state.lastDiffScore = 0;
}

export function evaluateSceneSample(
  state: SceneLockState,
  frame: Float32Array,
  nowMs: number,
  threshold: number = SCENE_DIFF_THRESHOLD,
  calibrationMs: number = SCENE_CALIBRATION_MS,
  continuousViolationMs: number = SCENE_VIOLATION_CONTINUOUS_MS
): SceneEvaluationResult {
  const elapsedCal = nowMs - state.calibrationStartedAtMs;

  if (!state.calibratedBaseline) {
    for (let i = 0; i < frame.length; i += 1) {
      state.accumulator[i] += frame[i];
    }
    state.calibrationSampleCount += 1;

    if (elapsedCal >= calibrationMs && state.calibrationSampleCount > 0) {
      const avg = new Float32Array(frame.length);
      for (let i = 0; i < frame.length; i += 1) {
        avg[i] = state.accumulator[i] / state.calibrationSampleCount;
      }
      state.calibratedBaseline = avg;
    }

    return {
      phase: "calibrating",
      diffScore: 0,
      mismatchActive: false,
      triggered: false,
    };
  }

  const diffScore = computeNormalizedBackgroundDiff(
    state.calibratedBaseline,
    frame
  );
  state.lastDiffScore = diffScore;

  if (diffScore >= threshold) {
    if (state.mismatchStartedAtMs === null) {
      state.mismatchStartedAtMs = nowMs;
      state.consecutiveMismatchCount = 1;
    } else {
      state.consecutiveMismatchCount += 1;
    }

    const mismatchDuration = nowMs - state.mismatchStartedAtMs;
    const triggered =
      state.consecutiveMismatchCount >= 2 &&
      mismatchDuration >= continuousViolationMs;

    return {
      phase: "monitoring",
      diffScore,
      mismatchActive: true,
      triggered,
    };
  }

  state.mismatchStartedAtMs = null;
  state.consecutiveMismatchCount = 0;
  return {
    phase: "monitoring",
    diffScore,
    mismatchActive: false,
    triggered: false,
  };
}
