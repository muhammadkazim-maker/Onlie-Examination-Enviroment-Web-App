import type { NormalizedLandmark } from "@mediapipe/tasks-vision";

export const IDENTITY_REF_MAX_YAW_DEG = 12.0;
export const IDENTITY_REF_MAX_PITCH_DEG = 12.0;
export const IDENTITY_REF_MAX_ROLL_DEG = 15.0;
export const IDENTITY_REF_MIN_FACE_WIDTH = 0.14;
export const IDENTITY_REF_MAX_CENTER_MOTION = 0.025;

export const IDENTITY_LIVE_MAX_YAW_DEG = 26.0;
export const IDENTITY_LIVE_MAX_PITCH_DEG = 24.0;
export const IDENTITY_LIVE_MAX_ROLL_DEG = 18.0;
export const IDENTITY_LIVE_MIN_FACE_WIDTH = 0.08;
export const IDENTITY_LIVE_MAX_CENTER_MOTION = 0.055;

export const IDENTITY_MIN_FACE_LUMA = 35;

export const IDENTITY_IMMEDIATE_STRIKE_CONFIDENCE = 0.76;
export const IDENTITY_BORDERLINE_MIN_CONFIDENCE = 0.65;
export const IDENTITY_RECHECK_DELAY_MS = 150;

export const IDENTITY_LOCAL_CLEAR_MISMATCH_DIST = 0.62;
export const IDENTITY_LOCAL_BORDERLINE_MIN_DIST = 0.54;

export interface IdentityQualityInput {
  faceCount: number;
  isClipped: boolean;
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;
  faceBoxWidth: number;
  centerMotionDelta: number;
  averageLuma: number;
}

export interface IdentityQualityResult {
  passed: boolean;
  reason: string | null;
}

/**
 * Strict quality gate for locking the initial reference face or dispatching live
 * unauthorized-person verification frames. Rejects blurry, dark, clipped, tiny,
 * or non-frontal captures so false strikes and missed swaps are minimized.
 */
export function evaluateIdentityQualityGate(
  input: IdentityQualityInput,
  mode: "reference" | "live"
): IdentityQualityResult {
  if (input.faceCount !== 1) {
    return { passed: false, reason: "Requires exactly 1 valid face" };
  }
  if (input.isClipped) {
    return { passed: false, reason: "Face clipped at frame edge" };
  }

  const maxYaw =
    mode === "reference" ? IDENTITY_REF_MAX_YAW_DEG : IDENTITY_LIVE_MAX_YAW_DEG;
  const maxPitch =
    mode === "reference"
      ? IDENTITY_REF_MAX_PITCH_DEG
      : IDENTITY_LIVE_MAX_PITCH_DEG;
  const maxRoll =
    mode === "reference"
      ? IDENTITY_REF_MAX_ROLL_DEG
      : IDENTITY_LIVE_MAX_ROLL_DEG;
  const minWidth =
    mode === "reference"
      ? IDENTITY_REF_MIN_FACE_WIDTH
      : IDENTITY_LIVE_MIN_FACE_WIDTH;
  const maxMotion =
    mode === "reference"
      ? IDENTITY_REF_MAX_CENTER_MOTION
      : IDENTITY_LIVE_MAX_CENTER_MOTION;

  if (input.faceBoxWidth < minWidth) {
    return {
      passed: false,
      reason: `Face width ${(input.faceBoxWidth * 100).toFixed(1)}% below ${(minWidth * 100).toFixed(0)}% minimum`,
    };
  }
  if (Math.abs(input.yawDeg) > maxYaw) {
    return {
      passed: false,
      reason: `Yaw ${input.yawDeg.toFixed(1)}° exceeds ±${maxYaw}°`,
    };
  }
  if (Math.abs(input.pitchDeg) > maxPitch) {
    return {
      passed: false,
      reason: `Pitch ${input.pitchDeg.toFixed(1)}° exceeds ±${maxPitch}°`,
    };
  }
  if (Math.abs(input.rollDeg) > maxRoll) {
    return {
      passed: false,
      reason: `Roll ${input.rollDeg.toFixed(1)}° exceeds ±${maxRoll}°`,
    };
  }
  if (input.centerMotionDelta >= maxMotion) {
    return {
      passed: false,
      reason: `Motion ${input.centerMotionDelta.toFixed(3)} exceeds ${maxMotion}`,
    };
  }
  if (
    !Number.isFinite(input.averageLuma) ||
    input.averageLuma < IDENTITY_MIN_FACE_LUMA
  ) {
    return {
      passed: false,
      reason: `Face brightness ${Number.isFinite(input.averageLuma) ? input.averageLuma.toFixed(0) : "NaN"} below ${IDENTITY_MIN_FACE_LUMA}`,
    };
  }

  return { passed: true, reason: null };
}

export type IdentityDecisionAction = "pass" | "recheck" | "strike";

export interface IdentityDecisionResult {
  action: IdentityDecisionAction;
  normalizedConfidence: number;
  isSamePerson: boolean;
}

/**
 * Fast Precision Identity Confirmation Gate:
 * - isSamePerson === false && confidence >= 0.76 => immediate strike on 1st check
 * - isSamePerson === false && 0.65 <= confidence < 0.76 => 1 fast confirmation re-check (150ms)
 *   - On confirmation re-check, isSamePerson === false && confidence >= 0.65 => strike
 *   - Otherwise => pass (0 strikes)
 * - isSamePerson === true or confidence < 0.65 => pass (0 strikes)
 */
export function decideIdentityVerificationAction(params: {
  isSamePerson?: boolean;
  confidence?: number;
  isConfirmationRecheck?: boolean;
}): IdentityDecisionResult {
  const rawConf =
    typeof params.confidence === "number" && Number.isFinite(params.confidence)
      ? params.confidence
      : 0.9;
  const scaled = rawConf > 1 ? rawConf / 100 : rawConf;
  const normalizedConfidence = Number(
    Math.max(0, Math.min(1, scaled)).toFixed(3)
  );

  const reportedSame = params.isSamePerson !== false;
  if (reportedSame || normalizedConfidence < IDENTITY_BORDERLINE_MIN_CONFIDENCE) {
    return {
      action: "pass",
      normalizedConfidence,
      isSamePerson: true,
    };
  }

  if (
    params.isConfirmationRecheck ||
    normalizedConfidence >= IDENTITY_IMMEDIATE_STRIKE_CONFIDENCE
  ) {
    return {
      action: "strike",
      normalizedConfidence,
      isSamePerson: false,
    };
  }

  return {
    action: "recheck",
    normalizedConfidence,
    isSamePerson: false,
  };
}

export type LocalMultiAngleMatchAction = "match" | "borderline" | "mismatch";

export interface LocalMultiAngleMatchResult {
  action: LocalMultiAngleMatchAction;
  minDist: number;
  bestIndex: number;
  comparedCount: number;
}

/**
 * Computes minimum Euclidean distance between a live 128-D face descriptor and
 * ALL enrolled 5-angle descriptors (straight, left, right, up, down):
 * - minDist >= 0.62 => clear mismatch ("mismatch")
 * - 0.54 <= minDist < 0.62 => borderline ("borderline", bypass cooldown -> AI verify)
 * - minDist < 0.54 => match ("match")
 */
export function evaluateMultiAngleLocalMatch(
  liveDescriptor: number[],
  poseDescriptors: number[][]
): LocalMultiAngleMatchResult {
  if (!liveDescriptor || liveDescriptor.length !== 128 || !poseDescriptors.length) {
    return { action: "match", minDist: 0, bestIndex: -1, comparedCount: 0 };
  }

  let minDist = Infinity;
  let bestIndex = -1;
  let comparedCount = 0;

  for (let idx = 0; idx < poseDescriptors.length; idx += 1) {
    const ref = poseDescriptors[idx];
    if (!ref || ref.length !== 128) continue;
    let sumSq = 0;
    for (let i = 0; i < 128; i += 1) {
      const diff = (liveDescriptor[i] ?? 0) - (ref[i] ?? 0);
      sumSq += diff * diff;
    }
    const dist = Math.sqrt(sumSq);
    if (Number.isFinite(dist)) {
      comparedCount += 1;
      if (dist < minDist) {
        minDist = dist;
        bestIndex = idx;
      }
    }
  }

  if (comparedCount === 0 || !Number.isFinite(minDist)) {
    return { action: "match", minDist: 0, bestIndex: -1, comparedCount: 0 };
  }

  const rounded = Number(minDist.toFixed(4));
  if (rounded >= IDENTITY_LOCAL_CLEAR_MISMATCH_DIST) {
    return { action: "mismatch", minDist: rounded, bestIndex, comparedCount };
  }
  if (rounded >= IDENTITY_LOCAL_BORDERLINE_MIN_DIST) {
    return { action: "borderline", minDist: rounded, bestIndex, comparedCount };
  }
  return { action: "match", minDist: rounded, bestIndex, comparedCount };
}

/**
 * Builds the attempt-scoped sessionStorage key for locking the registered reference face.
 */
export function buildReferenceFaceStorageKey(
  examId: string,
  attemptId: string,
  userId: string
): string {
  return `sentinel_ref_face_${examId}_${attemptId}_${userId}`;
}

/**
 * Strictly isolated per-category strike incrementer.
 * Guarantees reaching 2/3 in one category + 2/3 in another NEVER terminates.
 * Termination occurs strictly when a single independent category reaches `limit` (3).
 */
export function applyIsolatedCategoryStrike<
  T extends Record<string, number>,
  K extends keyof T & string,
>(
  prevMap: T,
  category: K,
  limit = 3
): {
  nextMap: T;
  nextCount: number;
  isTerminated: boolean;
} {
  const current = prevMap[category] ?? 0;
  const nextCount = Math.min(limit, current + 1);
  const nextMap: T = {
    ...prevMap,
    [category]: nextCount,
  };
  return {
    nextMap,
    nextCount,
    isTerminated: nextCount >= limit,
  };
}

/**
 * Fast 32x32 brightness probe over the detected face bounding box (returns 0..255 average luma).
 * Used only by the identity quality gate; does not touch head pose tracking.
 */
export function computeAverageFaceLuma(
  video: HTMLVideoElement,
  landmarks: NormalizedLandmark[],
  reusableCanvas?: HTMLCanvasElement | null
): number {
  if (
    typeof document === "undefined" ||
    video.readyState < 2 ||
    video.videoWidth <= 0 ||
    video.videoHeight <= 0 ||
    !landmarks ||
    landmarks.length < 10
  ) {
    return 0;
  }

  let minX = 1;
  let maxX = 0;
  let minY = 1;
  let maxY = 0;
  for (let i = 0; i < landmarks.length; i += 1) {
    const pt = landmarks[i];
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }

  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const sx = Math.max(0, Math.floor(minX * vw));
  const sy = Math.max(0, Math.floor(minY * vh));
  const sw = Math.max(1, Math.min(vw - sx, Math.ceil((maxX - minX) * vw)));
  const sh = Math.max(1, Math.min(vh - sy, Math.ceil((maxY - minY) * vh)));

  const SIZE = 32;
  const canvas = reusableCanvas ?? document.createElement("canvas");
  if (canvas.width !== SIZE) canvas.width = SIZE;
  if (canvas.height !== SIZE) canvas.height = SIZE;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return 0;

  try {
    ctx.drawImage(video, sx, sy, sw, sh, 0, 0, SIZE, SIZE);
    const data = ctx.getImageData(0, 0, SIZE, SIZE).data;
    let sum = 0;
    const pixels = SIZE * SIZE;
    for (let i = 0; i < data.length; i += 4) {
      sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    }
    return sum / pixels;
  } catch {
    return 0;
  }
}
