/**
 * Pure, SSR-safe Smart Biometric Identity Matching Guard (128-D L2 Euclidean).
 *
 * Designed to eliminate false `Face Mismatch / Unauthorized Access` strikes during:
 * - Coughing, yawning, talking, sneezing (Mouth Aspect Ratio MAR > 0.55)
 * - Hand near/over mouth (lower-face landmark collapse / contrast anomaly)
 * - Brief head motion / scale jumps (centerShift > 0.06)
 * - Non-frontal pose (farCheekRatio < 0.28)
 * - Dim / backlit lighting (routed strictly to Lighting Reminder, never strike)
 * - Glasses or subtle session lighting shifts (matched via poison-proof session baseline)
 *
 * While strictly catching a genuine different person (imposter) sitting cleanly in front
 * of the camera across 3 consecutive clean confirmation frames (mean dist > 0.68).
 */

export const IDENTITY_MIN_DETECTION_CONFIDENCE = 0.65;
export const IDENTITY_MAX_INTER_FRAME_CENTER_SHIFT = 0.06;
export const IDENTITY_MAX_SCALE_JUMP_RATIO = 0.2;
export const IDENTITY_COUGH_MAR_THRESHOLD = 0.55;
export const IDENTITY_MIN_FAR_CHEEK_RATIO = 0.28;
export const IDENTITY_MAX_PITCH_DEG = 24;
export const IDENTITY_MAX_ROLL_DEG = 26;
export const IDENTITY_MIN_LOWER_FACE_RATIO = 0.14;
export const IDENTITY_MIN_LOWER_FACE_CONTRAST = 0.035;

export const IDENTITY_STRONG_SESSION_SEED_DIST = 0.5;
export const IDENTITY_MATCH_MAX_DIST = 0.56;
export const IDENTITY_BORDERLINE_MAX_DIST = 0.68;
export const IDENTITY_IMPOSTER_MIN_REG_DIST = 0.68;
export const IDENTITY_IMPOSTER_MIN_SESSION_DIST = 0.65;
export const IDENTITY_CONFIRMATION_CLEAN_FRAMES = 3;
export const IDENTITY_SESSION_BASELINE_MAX_SAMPLES = 3;
export const IDENTITY_CONFIRMATION_RECHECK_MS = 150;
export const IDENTITY_MAX_CONFIRMATION_GAP_MS = 1400;

export interface IdentityLandmarkPoint {
  x: number;
  y: number;
  z?: number;
}

export type IdentitySkipReason =
  | "low_confidence"
  | "poor_lighting"
  | "non_frontal_pose"
  | "high_motion"
  | "cough_or_yawn"
  | "lower_face_occluded";

export type IdentityMatchBand =
  | "VERIFIED_SAME_STUDENT"
  | "BORDERLINE_UNCERTAIN"
  | "GENUINE_IMPOSTER_CANDIDATE";

export interface IdentityFaceBox {
  centerX: number;
  centerY: number;
  width: number;
  height: number;
}

export interface IdentitySampleValidityInput {
  detectionScore?: number | null;
  isFaceClearlyVisible?: boolean;
  farCheekRatio?: number | null;
  pitchDeg?: number | null;
  rollDeg?: number | null;
  currentBox?: IdentityFaceBox | null;
  previousBox?: IdentityFaceBox | null;
  landmarks?: ReadonlyArray<IdentityLandmarkPoint> | null;
  /** Optional explicit MAR override (useful for precomputed metrics or unit tests). */
  mouthAspectRatio?: number | null;
  /** Optional lower-face contrast metric (0..1 std dev / range). */
  lowerFaceContrast?: number | null;
  /** Explicit flag from upstream occlusion detector if available. */
  handNearMouth?: boolean;
}

export interface IdentitySampleValidityResult {
  valid: boolean;
  reason: IdentitySkipReason | null;
  routeToLightingReminder: boolean;
  mouthAspectRatio: number | null;
  centerShift: number;
  scaleJumpRatio: number;
}

export interface SessionBaselineState {
  samples: number[][];
  descriptor: number[] | null;
}

export interface IdentityConfirmationState {
  streak: number;
  firstSeenMs: number;
  lastSeenMs: number;
  regDistances: number[];
  sessionDistances: number[];
}

export interface IdentityConfirmationStepResult {
  state: IdentityConfirmationState;
  band: IdentityMatchBand | "SKIPPED";
  action: "reset" | "skip" | "lighting_reminder" | "wait_borderline" | "confirming" | "trigger_imposter";
  triggered: boolean;
  meanRegisteredDistance: number | null;
  meanSessionDistance: number | null;
  shouldRapidRecheck: boolean;
}

/** Fast, NaN-safe 128-D L2 Euclidean distance (lower = closer identity match). */
export function computeEuclideanDistance128(
  a: ArrayLike<number> | null | undefined,
  b: ArrayLike<number> | null | undefined
): number {
  if (!a || !b || a.length === 0 || b.length === 0 || a.length !== b.length) {
    return Number.POSITIVE_INFINITY;
  }
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) {
    const va = a[i];
    const vb = b[i];
    if (!Number.isFinite(va) || !Number.isFinite(vb)) {
      return Number.POSITIVE_INFINITY;
    }
    const diff = va - vb;
    sum += diff * diff;
  }
  return Math.sqrt(sum);
}

/**
 * Computes Mouth Aspect Ratio (MAR) from MediaPipe 468/478-point or 68-point landmarks.
 * MAR > 0.55 strongly indicates coughing, yawning, sneezing, or wide-open speech distortion.
 */
export function computeMouthAspectRatio(
  landmarks: ReadonlyArray<IdentityLandmarkPoint> | null | undefined
): number | null {
  if (!landmarks || landmarks.length < 68) return null;

  // MediaPipe 468/478-point FaceMesh indices
  if (landmarks.length >= 309) {
    const upper = landmarks[13];
    const lower = landmarks[14];
    const leftOuter = landmarks[61];
    const rightOuter = landmarks[291];
    const leftInner = landmarks[78];
    const rightInner = landmarks[308];

    if (upper && lower && leftOuter && rightOuter) {
      const vertical = Math.hypot(upper.x - lower.x, upper.y - lower.y);
      const outerW = Math.hypot(rightOuter.x - leftOuter.x, rightOuter.y - leftOuter.y);
      const innerW =
        leftInner && rightInner
          ? Math.hypot(rightInner.x - leftInner.x, rightInner.y - leftInner.y)
          : outerW;
      const denom = Math.max(outerW, innerW);
      if (Number.isFinite(denom) && denom > 1e-4 && Number.isFinite(vertical)) {
        return vertical / denom;
      }
    }
    return null;
  }

  // Standard 68-point face-api.js landmarks (mouth outer 48..59, inner 60..67)
  const upper = landmarks[62] ?? landmarks[51];
  const lower = landmarks[66] ?? landmarks[57];
  const left = landmarks[48] ?? landmarks[60];
  const right = landmarks[54] ?? landmarks[64];
  if (!upper || !lower || !left || !right) return null;
  const vertical = Math.hypot(upper.x - lower.x, upper.y - lower.y);
  const horizontal = Math.hypot(right.x - left.x, right.y - left.y);
  if (!Number.isFinite(horizontal) || horizontal <= 1e-4 || !Number.isFinite(vertical)) {
    return null;
  }
  return vertical / horizontal;
}

/**
 * Detects hand-over-mouth or lower-face landmark collapse that distorts embeddings
 * on the SAME student without representing an imposter.
 */
export function evaluateLowerFaceOcclusion(input: {
  landmarks?: ReadonlyArray<IdentityLandmarkPoint> | null;
  lowerFaceContrast?: number | null;
  handNearMouth?: boolean;
}): boolean {
  if (input.handNearMouth) return true;

  if (
    typeof input.lowerFaceContrast === "number" &&
    Number.isFinite(input.lowerFaceContrast) &&
    input.lowerFaceContrast < IDENTITY_MIN_LOWER_FACE_CONTRAST
  ) {
    return true;
  }

  const lm = input.landmarks;
  if (lm && lm.length >= 264) {
    const forehead = lm[10];
    const noseTip = lm[1];
    const chin = lm[152];
    const upperLip = lm[13];
    const lowerLip = lm[14];
    if (forehead && noseTip && chin && upperLip && lowerLip) {
      const fullH = Math.hypot(chin.x - forehead.x, chin.y - forehead.y);
      const lowerH = Math.hypot(chin.x - noseTip.x, chin.y - noseTip.y);
      if (fullH > 1e-4) {
        const lowerRatio = lowerH / fullH;
        // Collapsed chin/nose lower face strongly suggests hand or sleeve blocking mouth/chin
        if (lowerRatio < IDENTITY_MIN_LOWER_FACE_RATIO) {
          return true;
        }
      }
      // Check degenerate/inverted lips (hand occlusion pushing landmark mesh)
      if (lowerLip.y < upperLip.y - 0.015 * Math.max(fullH, 1)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Layer 1: Sample Validity, Stability, Lighting & Cough/Expression Gate.
 * If invalid, identity mismatch scoring MUST be skipped (0 violations / 0 strikes).
 */
export function evaluateIdentitySampleValidity(
  input: IdentitySampleValidityInput
): IdentitySampleValidityResult {
  const mar =
    typeof input.mouthAspectRatio === "number" && Number.isFinite(input.mouthAspectRatio)
      ? input.mouthAspectRatio
      : computeMouthAspectRatio(input.landmarks);

  let centerShift = 0;
  let scaleJumpRatio = 0;
  if (input.currentBox && input.previousBox) {
    centerShift = Math.hypot(
      input.currentBox.centerX - input.previousBox.centerX,
      input.currentBox.centerY - input.previousBox.centerY
    );
    const prevW = input.previousBox.width;
    const prevH = input.previousBox.height;
    if (Number.isFinite(prevW) && prevW > 1e-4 && Number.isFinite(prevH) && prevH > 1e-4) {
      const widthJump = Math.abs(input.currentBox.width - prevW) / prevW;
      const heightJump = Math.abs(input.currentBox.height - prevH) / prevH;
      scaleJumpRatio = Math.max(widthJump, heightJump);
    }
  }

  // 1. Low detection confidence
  if (
    typeof input.detectionScore === "number" &&
    Number.isFinite(input.detectionScore) &&
    input.detectionScore < IDENTITY_MIN_DETECTION_CONFIDENCE
  ) {
    return {
      valid: false,
      reason: "low_confidence",
      routeToLightingReminder: false,
      mouthAspectRatio: mar,
      centerShift,
      scaleJumpRatio,
    };
  }

  // 2. Dim / backlit / unclear lighting -> strictly Lighting Reminder (never strike)
  if (input.isFaceClearlyVisible === false) {
    return {
      valid: false,
      reason: "poor_lighting",
      routeToLightingReminder: true,
      mouthAspectRatio: mar,
      centerShift,
      scaleJumpRatio,
    };
  }

  // 3. Non-frontal pose (farCheekRatio < 0.28 or strong pitch/roll tilt)
  if (
    (typeof input.farCheekRatio === "number" &&
      Number.isFinite(input.farCheekRatio) &&
      input.farCheekRatio < IDENTITY_MIN_FAR_CHEEK_RATIO) ||
    (typeof input.pitchDeg === "number" &&
      Number.isFinite(input.pitchDeg) &&
      Math.abs(input.pitchDeg) > IDENTITY_MAX_PITCH_DEG) ||
    (typeof input.rollDeg === "number" &&
      Number.isFinite(input.rollDeg) &&
      Math.abs(input.rollDeg) > IDENTITY_MAX_ROLL_DEG)
  ) {
    return {
      valid: false,
      reason: "non_frontal_pose",
      routeToLightingReminder: false,
      mouthAspectRatio: mar,
      centerShift,
      scaleJumpRatio,
    };
  }

  // 4. High inter-frame head motion or sudden box scale jump
  if (
    centerShift > IDENTITY_MAX_INTER_FRAME_CENTER_SHIFT ||
    scaleJumpRatio > IDENTITY_MAX_SCALE_JUMP_RATIO
  ) {
    return {
      valid: false,
      reason: "high_motion",
      routeToLightingReminder: false,
      mouthAspectRatio: mar,
      centerShift,
      scaleJumpRatio,
    };
  }

  // 5. Active cough / yawn / sneezing / wide-open mouth
  if (mar !== null && mar > IDENTITY_COUGH_MAR_THRESHOLD) {
    return {
      valid: false,
      reason: "cough_or_yawn",
      routeToLightingReminder: false,
      mouthAspectRatio: mar,
      centerShift,
      scaleJumpRatio,
    };
  }

  // 6. Hand-over-mouth / lower-face occlusion
  if (
    evaluateLowerFaceOcclusion({
      landmarks: input.landmarks,
      lowerFaceContrast: input.lowerFaceContrast,
      handNearMouth: input.handNearMouth,
    })
  ) {
    return {
      valid: false,
      reason: "lower_face_occluded",
      routeToLightingReminder: false,
      mouthAspectRatio: mar,
      centerShift,
      scaleJumpRatio,
    };
  }

  return {
    valid: true,
    reason: null,
    routeToLightingReminder: false,
    mouthAspectRatio: mar,
    centerShift,
    scaleJumpRatio,
  };
}

export function createSessionBaselineState(): SessionBaselineState {
  return {
    samples: [],
    descriptor: null,
  };
}

/**
 * Layer 2: Poison-proof rolling session baseline (max 3 clean, frontal, well-lit samples).
 * NEVER updates from borderline, imposter, coughing, or poorly lit frames.
 */
export function updateSessionBaselineDescriptor(
  prevState: SessionBaselineState,
  candidateDescriptor: ArrayLike<number> | null | undefined,
  distToRegistered: number,
  isCleanWellLitFrontal: boolean
): SessionBaselineState {
  if (
    !isCleanWellLitFrontal ||
    !candidateDescriptor ||
    candidateDescriptor.length < 32 ||
    !Number.isFinite(distToRegistered) ||
    distToRegistered > IDENTITY_STRONG_SESSION_SEED_DIST
  ) {
    return prevState;
  }

  const copy = new Array<number>(candidateDescriptor.length);
  for (let i = 0; i < candidateDescriptor.length; i += 1) {
    const val = candidateDescriptor[i];
    if (!Number.isFinite(val)) return prevState;
    copy[i] = val;
  }

  // Ensure consistent vector length
  const compatible = prevState.samples.filter((s) => s.length === copy.length);
  const nextSamples =
    compatible.length >= IDENTITY_SESSION_BASELINE_MAX_SAMPLES
      ? [...compatible.slice(compatible.length - (IDENTITY_SESSION_BASELINE_MAX_SAMPLES - 1)), copy]
      : [...compatible, copy];

  const dims = copy.length;
  const mean = new Array<number>(dims).fill(0);
  for (let s = 0; s < nextSamples.length; s += 1) {
    const sample = nextSamples[s];
    for (let d = 0; d < dims; d += 1) {
      mean[d] += sample[d];
    }
  }
  const inv = 1 / nextSamples.length;
  for (let d = 0; d < dims; d += 1) {
    mean[d] *= inv;
  }

  return {
    samples: nextSamples,
    descriptor: mean,
  };
}

/**
 * Layer 3: 3-Tier Decision Band using BOTH Registered and Session Baseline distances.
 */
export function classifyIdentityMatchBand(input: {
  distToRegistered: number;
  distToSession: number | null;
}): IdentityMatchBand {
  const { distToRegistered, distToSession } = input;
  const hasSession = typeof distToSession === "number" && Number.isFinite(distToSession);
  const bestDist = hasSession ? Math.min(distToRegistered, distToSession) : distToRegistered;

  if (bestDist <= IDENTITY_MATCH_MAX_DIST) {
    return "VERIFIED_SAME_STUDENT";
  }

  const regImposter = distToRegistered > IDENTITY_IMPOSTER_MIN_REG_DIST;
  const sessionImposter = !hasSession || (distToSession as number) > IDENTITY_IMPOSTER_MIN_SESSION_DIST;
  if (regImposter && sessionImposter) {
    return "GENUINE_IMPOSTER_CANDIDATE";
  }

  return "BORDERLINE_UNCERTAIN";
}

export function createIdentityConfirmationState(): IdentityConfirmationState {
  return {
    streak: 0,
    firstSeenMs: 0,
    lastSeenMs: 0,
    regDistances: [],
    sessionDistances: [],
  };
}

function averageOf(values: ReadonlyArray<number>): number | null {
  if (values.length === 0) return null;
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) {
    sum += values[i];
  }
  return sum / values.length;
}

/**
 * Layer 3 Confirmation Engine:
 * - Requires 3 consecutive CLEAN frames inside Band 3 (`GENUINE_IMPOSTER_CANDIDATE`).
 * - Any clean frame in Band 1 or Band 2 immediately resets streak & distance buffers to 0.
 * - Mean distance across the 3 confirmation frames MUST remain > 0.68.
 * - Invalid/cough/motion/dark frames are skipped without incrementing streak or firing a strike.
 */
export function stepIdentityMismatchConfirmation(
  prevState: IdentityConfirmationState,
  input: {
    nowMs: number;
    blockedByModal?: boolean;
    sampleValidity: IdentitySampleValidityResult;
    distToRegistered: number;
    distToSession: number | null;
    requiredCleanFrames?: number;
    maxGapMs?: number;
  }
): IdentityConfirmationStepResult {
  const requiredCleanFrames = input.requiredCleanFrames ?? IDENTITY_CONFIRMATION_CLEAN_FRAMES;
  const maxGapMs = input.maxGapMs ?? IDENTITY_MAX_CONFIRMATION_GAP_MS;

  if (input.blockedByModal) {
    return {
      state: createIdentityConfirmationState(),
      band: "SKIPPED",
      action: "reset",
      triggered: false,
      meanRegisteredDistance: null,
      meanSessionDistance: null,
      shouldRapidRecheck: false,
    };
  }

  if (!input.sampleValidity.valid) {
    return {
      state: prevState,
      band: "SKIPPED",
      action: input.sampleValidity.routeToLightingReminder ? "lighting_reminder" : "skip",
      triggered: false,
      meanRegisteredDistance: averageOf(prevState.regDistances),
      meanSessionDistance: averageOf(prevState.sessionDistances),
      shouldRapidRecheck: false,
    };
  }

  const band = classifyIdentityMatchBand({
    distToRegistered: input.distToRegistered,
    distToSession: input.distToSession,
  });

  // Band 1 or Band 2 immediately clears any imposter confirmation streak
  if (band === "VERIFIED_SAME_STUDENT") {
    return {
      state: createIdentityConfirmationState(),
      band,
      action: "reset",
      triggered: false,
      meanRegisteredDistance: null,
      meanSessionDistance: null,
      shouldRapidRecheck: false,
    };
  }

  if (band === "BORDERLINE_UNCERTAIN") {
    return {
      state: createIdentityConfirmationState(),
      band,
      action: "wait_borderline",
      triggered: false,
      meanRegisteredDistance: null,
      meanSessionDistance: null,
      shouldRapidRecheck: false,
    };
  }

  // Band 3: Genuine Imposter Candidate on a clean, steady, well-lit, non-coughing frame
  const gapTooLarge = prevState.streak > 0 && input.nowMs - prevState.lastSeenMs > maxGapMs;
  const baseState = gapTooLarge ? createIdentityConfirmationState() : prevState;
  const nextReg = [...baseState.regDistances, input.distToRegistered];
  const nextSession =
    typeof input.distToSession === "number" && Number.isFinite(input.distToSession)
      ? [...baseState.sessionDistances, input.distToSession]
      : baseState.sessionDistances;

  const nextState: IdentityConfirmationState = {
    streak: baseState.streak + 1,
    firstSeenMs: baseState.streak === 0 ? input.nowMs : baseState.firstSeenMs,
    lastSeenMs: input.nowMs,
    regDistances: nextReg,
    sessionDistances: nextSession,
  };

  const meanReg = averageOf(nextReg);
  const meanSession = averageOf(nextSession);

  const enoughFrames = nextState.streak >= requiredCleanFrames;
  const regMeanExceeds = meanReg !== null && meanReg > IDENTITY_IMPOSTER_MIN_REG_DIST;
  const sessionMeanExceeds =
    meanSession === null || meanSession > IDENTITY_IMPOSTER_MIN_SESSION_DIST;

  if (enoughFrames && regMeanExceeds && sessionMeanExceeds) {
    return {
      state: nextState,
      band,
      action: "trigger_imposter",
      triggered: true,
      meanRegisteredDistance: meanReg,
      meanSessionDistance: meanSession,
      shouldRapidRecheck: false,
    };
  }

  return {
    state: nextState,
    band,
    action: "confirming",
    triggered: false,
    meanRegisteredDistance: meanReg,
    meanSessionDistance: meanSession,
    shouldRapidRecheck: true,
  };
}
