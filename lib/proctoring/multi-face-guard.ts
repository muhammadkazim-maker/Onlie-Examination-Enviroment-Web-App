/**
 * Pure, SSR-safe Multi-Face Deduplication, Secondary Human Face Validation,
 * and Rapid 3-Frame Confirmation Guard.
 *
 * Zero DOM/window/browser imports so it runs identically in browser workers,
 * React hooks, and Node unit tests.
 */

export const MULTI_FACE_NMS_IOU_THRESHOLD = 0.25;
export const MULTI_FACE_CONTAINMENT_THRESHOLD = 0.45;
export const MULTI_FACE_SAME_HEAD_CENTER_RATIO = 0.55;
export const MULTI_FACE_MIN_CONFIDENCE = 0.68;
export const MULTI_FACE_MIN_ASPECT_RATIO = 0.55;
export const MULTI_FACE_MAX_ASPECT_RATIO = 1.65;
export const MULTI_FACE_MIN_PIXEL_SIZE = 48;
export const MULTI_FACE_MIN_FRAME_WIDTH_RATIO = 0.07;
export const MULTI_FACE_MIN_PRIMARY_WIDTH_RATIO = 0.28;
export const MULTI_FACE_CONFIRMATION_FRAMES = 3;
export const MULTI_FACE_CONFIRMATION_MAX_MS = 500;
export const MULTI_FACE_BURST_RECHECK_MS = 130;
export const MULTI_FACE_MAX_CONFIRMATION_GAP_MS = 480;

export interface MultiFaceLandmarkPoint {
  x: number;
  y: number;
  z?: number;
}

export interface MultiFaceCandidateBox {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Optional detector confidence score in [0, 1]. */
  score?: number | null;
  /** Optional landmarks in the same coordinate space as the box. */
  landmarks?: ReadonlyArray<MultiFaceLandmarkPoint> | null;
  /** Optional source tag for diagnostics. */
  source?: string;
}

export interface FilterGenuineFacesOptions {
  /** Frame width in CSS/video pixels (used for 48px and 7% frame-width gates). */
  frameWidth: number;
  /** Frame height in CSS/video pixels. */
  frameHeight: number;
  /**
   * Whether box coordinates and landmarks are normalized in [0, 1].
   * When omitted, inferred safely if frame dimensions exceed 2 and box width <= 1.5.
   */
  normalized?: boolean;
  /**
   * When true, secondary faces without a numeric score are rejected.
   * Defaults to false so landmark-only MediaPipe boxes still pass geometry + landmark sanity.
   */
  requireSecondaryConfidence?: boolean;
}

export interface MultiFaceFilterResult<T extends MultiFaceCandidateBox = MultiFaceCandidateBox> {
  primaryFace: T | null;
  genuineFaces: T[];
  secondaryFaces: T[];
  rejectedReasons: string[];
  suppressedDuplicates: number;
}

export interface MultiFaceConfirmationState {
  streak: number;
  firstSeenMs: number;
  lastSeenMs: number;
  maxFaceCount: number;
}

export interface MultiFaceConfirmationStepResult {
  state: MultiFaceConfirmationState;
  triggered: boolean;
  elapsedMs: number;
  shouldBurstRecheck: boolean;
}

function isFinitePositive(n: number): boolean {
  return Number.isFinite(n) && n > 0;
}

function toPixelBox(
  box: MultiFaceCandidateBox,
  frameWidth: number,
  frameHeight: number,
  normalized: boolean
): { x: number; y: number; width: number; height: number } {
  if (normalized) {
    return {
      x: box.x * frameWidth,
      y: box.y * frameHeight,
      width: box.width * frameWidth,
      height: box.height * frameHeight,
    };
  }
  return { x: box.x, y: box.y, width: box.width, height: box.height };
}

function inferNormalized(
  boxes: ReadonlyArray<MultiFaceCandidateBox>,
  frameWidth: number,
  frameHeight: number,
  explicit?: boolean
): boolean {
  if (typeof explicit === "boolean") return explicit;
  if (frameWidth <= 2 || frameHeight <= 2) return false;
  if (boxes.length === 0) return true;
  return boxes.every((b) => b.width <= 1.5 && b.height <= 1.5 && b.x <= 1.5 && b.y <= 1.5);
}

function intersectionArea(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number }
): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  if (x2 <= x1 || y2 <= y1) return 0;
  return (x2 - x1) * (y2 - y1);
}

export function computeBoxIoU(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number }
): number {
  const areaA = Math.max(0, a.width) * Math.max(0, a.height);
  const areaB = Math.max(0, b.width) * Math.max(0, b.height);
  if (areaA <= 0 || areaB <= 0) return 0;
  const inter = intersectionArea(a, b);
  const union = areaA + areaB - inter;
  return union > 0 ? inter / union : 0;
}

/** Intersection divided by the smaller box's area (catches nested/partial sub-boxes). */
export function computeBoxContainment(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number }
): number {
  const areaA = Math.max(0, a.width) * Math.max(0, a.height);
  const areaB = Math.max(0, b.width) * Math.max(0, b.height);
  const minArea = Math.min(areaA, areaB);
  if (minArea <= 0) return 0;
  return intersectionArea(a, b) / minArea;
}

export function computeBoxCenterDistance(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number }
): number {
  const ax = a.x + a.width * 0.5;
  const ay = a.y + a.height * 0.5;
  const bx = b.x + b.width * 0.5;
  const by = b.y + b.height * 0.5;
  return Math.hypot(ax - bx, ay - by);
}

/**
 * Checks whether two face boxes represent the same physical head/person
 * via strict IoU, containment, or center-distance rules.
 */
export function isSameHeadDuplicate(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number }
): boolean {
  if (computeBoxIoU(a, b) >= MULTI_FACE_NMS_IOU_THRESHOLD) return true;
  if (computeBoxContainment(a, b) >= MULTI_FACE_CONTAINMENT_THRESHOLD) return true;
  const maxWidth = Math.max(a.width, b.width);
  if (maxWidth > 0 && computeBoxCenterDistance(a, b) < MULTI_FACE_SAME_HEAD_CENTER_RATIO * maxWidth) {
    return true;
  }
  return false;
}

/**
 * Sanity check for secondary face landmarks (MediaPipe 468/478-point or 5+ keypoint arrays).
 * Rejects distorted/ghost landmark clusters where eyes, nose, and mouth lack human geometry.
 */
export function hasValidSecondaryLandmarks(
  box: { x: number; y: number; width: number; height: number },
  landmarks: ReadonlyArray<MultiFaceLandmarkPoint> | null | undefined,
  frameWidth: number,
  frameHeight: number,
  normalized: boolean
): boolean {
  if (!landmarks || landmarks.length === 0) {
    return true;
  }
  if (landmarks.length < 5) {
    return false;
  }
  if (!isFinitePositive(box.width) || !isFinitePositive(box.height)) {
    return false;
  }

  const px = (p: MultiFaceLandmarkPoint) => ({
    x: normalized ? p.x * frameWidth : p.x,
    y: normalized ? p.y * frameHeight : p.y,
  });

  // Pad box slightly (20%) to accommodate chin/forehead margin from different detectors
  const padX = box.width * 0.22;
  const padY = box.height * 0.22;
  const minX = box.x - padX;
  const maxX = box.x + box.width + padX;
  const minY = box.y - padY;
  const maxY = box.y + box.height + padY;

  let finiteCount = 0;
  let insideCount = 0;
  let lMinX = Infinity;
  let lMaxX = -Infinity;
  let lMinY = Infinity;
  let lMaxY = -Infinity;

  const sampleStep = landmarks.length > 80 ? Math.max(1, Math.floor(landmarks.length / 64)) : 1;
  for (let i = 0; i < landmarks.length; i += sampleStep) {
    const raw = landmarks[i];
    if (!raw || !Number.isFinite(raw.x) || !Number.isFinite(raw.y)) continue;
    const pt = px(raw);
    finiteCount += 1;
    if (pt.x >= minX && pt.x <= maxX && pt.y >= minY && pt.y <= maxY) {
      insideCount += 1;
    }
    if (pt.x < lMinX) lMinX = pt.x;
    if (pt.x > lMaxX) lMaxX = pt.x;
    if (pt.y < lMinY) lMinY = pt.y;
    if (pt.y > lMaxY) lMaxY = pt.y;
  }

  if (finiteCount < 5 || insideCount / finiteCount < 0.72) {
    return false;
  }

  const lmW = lMaxX - lMinX;
  const lmH = lMaxY - lMinY;
  if (lmW < box.width * 0.28 || lmH < box.height * 0.28) {
    return false;
  }

  // MediaPipe 468/478-point mesh check: left eye (33), right eye (263), nose tip (1), chin (152)
  if (landmarks.length >= 264) {
    const leftEye = px(landmarks[33]);
    const rightEye = px(landmarks[263]);
    const nose = px(landmarks[1]);
    const chin = px(landmarks[152]);
    const forehead = px(landmarks[10]);

    const eyeDist = Math.hypot(rightEye.x - leftEye.x, rightEye.y - leftEye.y);
    if (eyeDist < box.width * 0.14 || eyeDist > box.width * 0.92) {
      return false;
    }

    const eyeMidY = (leftEye.y + rightEye.y) * 0.5;
    const faceSpanY = chin.y - forehead.y;
    if (faceSpanY < box.height * 0.35) {
      return false;
    }
    // Nose should sit below or near eye line and above chin
    if (nose.y < eyeMidY - box.height * 0.08 || nose.y > chin.y + box.height * 0.05) {
      return false;
    }
    return true;
  }

  // Generic 5+ keypoint check (e.g., BlazeFace/TinyFace: 0=rightEye, 1=leftEye, 2=nose, 3=mouth)
  const p0 = px(landmarks[0]);
  const p1 = px(landmarks[1]);
  const eyeDist = Math.hypot(p1.x - p0.x, p1.y - p0.y);
  if (eyeDist < box.width * 0.12 || eyeDist > box.width * 0.95) {
    return false;
  }
  return true;
}

/**
 * Step 1: Strict NMS & same-head deduplication.
 * Step 2: Genuine human secondary-face geometry, confidence, size, spatial & landmark gate.
 */
export function filterGenuineDistinctFaces<T extends MultiFaceCandidateBox>(
  candidates: ReadonlyArray<T>,
  options: FilterGenuineFacesOptions
): MultiFaceFilterResult<T> {
  const frameWidth = isFinitePositive(options.frameWidth) ? options.frameWidth : 640;
  const frameHeight = isFinitePositive(options.frameHeight) ? options.frameHeight : 480;
  const normalized = inferNormalized(candidates, frameWidth, frameHeight, options.normalized);
  const requireSecondaryConfidence = Boolean(options.requireSecondaryConfidence);

  const rejectedReasons: string[] = [];
  let suppressedDuplicates = 0;

  // Keep only finite, positive-area boxes
  const entries: Array<{ item: T; px: { x: number; y: number; width: number; height: number }; rankScore: number; area: number }> = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const item = candidates[i];
    if (
      !item ||
      !Number.isFinite(item.x) ||
      !Number.isFinite(item.y) ||
      !isFinitePositive(item.width) ||
      !isFinitePositive(item.height)
    ) {
      rejectedReasons.push("invalid_box");
      continue;
    }
    const px = toPixelBox(item, frameWidth, frameHeight, normalized);
    if (!isFinitePositive(px.width) || !isFinitePositive(px.height)) {
      rejectedReasons.push("invalid_pixel_box");
      continue;
    }
    const hasScore = typeof item.score === "number" && Number.isFinite(item.score);
    const rankScore = hasScore ? (item.score as number) : 0.72;
    entries.push({ item, px, rankScore, area: px.width * px.height });
  }

  if (entries.length === 0) {
    return {
      primaryFace: null,
      genuineFaces: [],
      secondaryFaces: [],
      rejectedReasons,
      suppressedDuplicates,
    };
  }

  // Sort by confidence descending, then box area descending
  entries.sort((a, b) => {
    const scoreDiff = b.rankScore - a.rankScore;
    if (Math.abs(scoreDiff) > 0.02) return scoreDiff;
    return b.area - a.area;
  });

  // Step 1: Strict NMS & same-head deduplication across all boxes
  const deduped: typeof entries = [];
  for (let i = 0; i < entries.length; i += 1) {
    const candidate = entries[i];
    let isDup = false;
    for (let j = 0; j < deduped.length; j += 1) {
      if (isSameHeadDuplicate(deduped[j].px, candidate.px)) {
        isDup = true;
        break;
      }
    }
    if (isDup) {
      suppressedDuplicates += 1;
      rejectedReasons.push("nms_same_head_duplicate");
      continue;
    }
    deduped.push(candidate);
  }

  // Step 2: Select primary student face (largest/highest confidence) and validate secondaries
  // Prefer the largest box among high-confidence deduped faces if top scores are comparable.
  let primaryIdx = 0;
  for (let i = 1; i < deduped.length; i += 1) {
    const current = deduped[i];
    const best = deduped[primaryIdx];
    const currentOkScore =
      typeof current.item.score !== "number" ||
      !Number.isFinite(current.item.score) ||
      current.item.score >= MULTI_FACE_MIN_CONFIDENCE;
    if (currentOkScore && current.area > best.area * 1.15) {
      primaryIdx = i;
    }
  }

  const primary = deduped[primaryIdx];
  const minFrameWidthPx = frameWidth * MULTI_FACE_MIN_FRAME_WIDTH_RATIO;
  const minPrimaryWidthPx = primary.px.width * MULTI_FACE_MIN_PRIMARY_WIDTH_RATIO;

  const secondaryFaces: T[] = [];
  for (let i = 0; i < deduped.length; i += 1) {
    if (i === primaryIdx) continue;
    const sec = deduped[i];
    const hasScore = typeof sec.item.score === "number" && Number.isFinite(sec.item.score);

    // 2a. Confidence gate
    if (hasScore) {
      if ((sec.item.score as number) < MULTI_FACE_MIN_CONFIDENCE) {
        rejectedReasons.push("secondary_low_confidence");
        continue;
      }
    } else if (requireSecondaryConfidence) {
      rejectedReasons.push("secondary_missing_confidence");
      continue;
    }

    // 2b. Realistic human face aspect ratio
    const aspect = sec.px.width / sec.px.height;
    if (aspect < MULTI_FACE_MIN_ASPECT_RATIO || aspect > MULTI_FACE_MAX_ASPECT_RATIO) {
      rejectedReasons.push("secondary_bad_aspect_ratio");
      continue;
    }

    // 2c. Min absolute pixel size & min frame width ratio
    if (
      sec.px.width < MULTI_FACE_MIN_PIXEL_SIZE ||
      sec.px.height < MULTI_FACE_MIN_PIXEL_SIZE ||
      sec.px.width < minFrameWidthPx
    ) {
      rejectedReasons.push("secondary_too_small_in_frame");
      continue;
    }

    // 2d. Min relative size vs primary student face width
    if (sec.px.width < minPrimaryWidthPx) {
      rejectedReasons.push("secondary_too_small_vs_primary");
      continue;
    }

    // 2e. Clear spatial separation (ensure secondary isn't a touching sub-region of primary)
    if (isSameHeadDuplicate(primary.px, sec.px)) {
      suppressedDuplicates += 1;
      rejectedReasons.push("secondary_overlaps_primary");
      continue;
    }

    // 2f. Facial landmark sanity check (when landmarks are present)
    if (!hasValidSecondaryLandmarks(sec.px, sec.item.landmarks, frameWidth, frameHeight, normalized)) {
      rejectedReasons.push("secondary_invalid_landmarks");
      continue;
    }

    secondaryFaces.push(sec.item);
  }

  return {
    primaryFace: primary.item,
    genuineFaces: [primary.item, ...secondaryFaces],
    secondaryFaces,
    rejectedReasons,
    suppressedDuplicates,
  };
}

export function createMultiFaceConfirmationState(): MultiFaceConfirmationState {
  return {
    streak: 0,
    firstSeenMs: 0,
    lastSeenMs: 0,
    maxFaceCount: 0,
  };
}

/**
 * Step 3: Rapid 3-frame confirmation tracker (< 500ms at ~130ms burst cadence).
 * Immediately resets to 0 on any frame that returns to 1 (or 0) valid faces, or while blocked by a modal.
 */
export function stepMultiFaceConfirmation(
  prevState: MultiFaceConfirmationState,
  input: {
    distinctFaceCount: number;
    nowMs: number;
    blockedByModal?: boolean;
    requiredFrames?: number;
    maxGapMs?: number;
  }
): MultiFaceConfirmationStepResult {
  const requiredFrames = input.requiredFrames ?? MULTI_FACE_CONFIRMATION_FRAMES;
  const maxGapMs = input.maxGapMs ?? MULTI_FACE_MAX_CONFIRMATION_GAP_MS;

  if (input.blockedByModal || input.distinctFaceCount < 2) {
    return {
      state: createMultiFaceConfirmationState(),
      triggered: false,
      elapsedMs: 0,
      shouldBurstRecheck: false,
    };
  }

  const gapTooLarge = prevState.streak > 0 && input.nowMs - prevState.lastSeenMs > maxGapMs;
  const nextStreak = prevState.streak === 0 || gapTooLarge ? 1 : prevState.streak + 1;
  const firstSeenMs = prevState.streak === 0 || gapTooLarge ? input.nowMs : prevState.firstSeenMs;
  const elapsedMs = Math.max(0, input.nowMs - firstSeenMs);

  const nextState: MultiFaceConfirmationState = {
    streak: nextStreak,
    firstSeenMs,
    lastSeenMs: input.nowMs,
    maxFaceCount: Math.max(gapTooLarge ? 0 : prevState.maxFaceCount, input.distinctFaceCount),
  };

  const triggered = nextStreak >= requiredFrames;
  return {
    state: nextState,
    triggered,
    elapsedMs,
    shouldBurstRecheck: !triggered,
  };
}
