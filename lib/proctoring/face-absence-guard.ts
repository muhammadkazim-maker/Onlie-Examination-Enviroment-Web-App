import {
  matchAlternativeAgainstDictionary,
  precomputeActiveQuestionDictionary,
} from "@/lib/proctoring/speech-monitor";

export const FACE_OUT_OF_FRAME_MIN_TICKS = 3;
export const FACE_OUT_OF_FRAME_MIN_MS = 260;
export const FACE_OUT_OF_FRAME_RAPID_BURST_MS = 130;
export const FACE_OUT_OF_FRAME_COOLDOWN_MS = 4500;
export const FACE_ABSENCE_STARTUP_GRACE_MS = 1500;
export const FACE_ABSENCE_RESUME_GRACE_MS = 800;
export const FACE_FRAME_BLACK_LUMA_THRESHOLD = 15;
export const FACE_OUT_OF_FRAME_DISAPPEARED_THRESHOLD = 0.6;
export const FACE_MIN_VISIBLE_RATIO = 0.4;
export const FACE_EDGE_TOUCH_EPSILON = 0.015;
export const FACE_EDGE_REMINDER_DISAPPEARED_MIN = 0.04;

export const FACE_OUT_OF_FRAME_TITLE = "Face Out of Frame Detected";
export const FACE_OUT_OF_FRAME_MESSAGE =
  "Your face disappeared from the camera frame. Stay clearly visible in front of the camera throughout the exam.";

export const FACE_EDGE_REMINDER_MESSAGE =
  "Reminder: Please adjust your camera so your full face stays clearly visible inside the frame.";
export const LIGHTING_REMINDER_MESSAGE =
  "Lighting Reminder: Your face is hard to see due to low light or bright light behind you. Please move to a well-lit area so your face is clearly visible.";
export const COMBINED_FRAMING_LIGHTING_REMINDER_MESSAGE =
  "Reminder: Adjust your camera so your full face stays centered inside the frame, and move to a well-lit area away from bright light behind you.";

export type FaceFramingState =
  | "FULLY_IN_FRAME"
  | "PARTIAL_EDGE_REMINDER"
  | "OUT_OF_FRAME_VIOLATION";

export type ClippedFrameEdge = "top" | "bottom" | "left" | "right";

export interface FaceFrameBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface FaceRectBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type FaceBoxInput = FaceFrameBounds | FaceRectBounds;

export interface FaceFramingResult {
  state: FaceFramingState;
  disappearedRatio: number;
  visibleRatio: number;
  clippedEdges: ClippedFrameEdge[];
  centerX: number;
  centerY: number;
}

export interface FaceFrameVisibilityResult {
  isInFrame: boolean;
  state: FaceFramingState;
  visibleAreaRatio: number;
  disappearedRatio: number;
  clippedEdges: ClippedFrameEdge[];
  centerInFrame: boolean;
  centerX: number;
  centerY: number;
}

function normalizeFaceBoxInput(
  box: FaceBoxInput | null | undefined,
  frameWidth = 1,
  frameHeight = 1
): FaceFrameBounds | null {
  if (!box) return null;
  const safeW = Number.isFinite(frameWidth) && frameWidth > 0 ? frameWidth : 1;
  const safeH = Number.isFinite(frameHeight) && frameHeight > 0 ? frameHeight : 1;

  let rawMinX: number;
  let rawMinY: number;
  let rawMaxX: number;
  let rawMaxY: number;

  if ("minX" in box) {
    rawMinX = box.minX;
    rawMinY = box.minY;
    rawMaxX = box.maxX;
    rawMaxY = box.maxY;
  } else {
    rawMinX = box.x;
    rawMinY = box.y;
    rawMaxX = box.x + box.width;
    rawMaxY = box.y + box.height;
  }

  if (
    !Number.isFinite(rawMinX) ||
    !Number.isFinite(rawMinY) ||
    !Number.isFinite(rawMaxX) ||
    !Number.isFinite(rawMaxY)
  ) {
    return null;
  }

  // If caller passed normalized [0, 1] box coordinates alongside pixel frame dimensions,
  // detect that automatically so pixel dimensions are still used for aspect-ratio clamping.
  const looksAlreadyNormalized =
    safeW > 1 &&
    safeH > 1 &&
    rawMinX >= -1.5 &&
    rawMaxX <= 2.5 &&
    rawMinY >= -1.5 &&
    rawMaxY <= 2.5 &&
    rawMaxX - rawMinX <= 2.0 &&
    rawMaxY - rawMinY <= 2.0;

  if (looksAlreadyNormalized || (safeW === 1 && safeH === 1)) {
    return {
      minX: rawMinX,
      minY: rawMinY,
      maxX: rawMaxX,
      maxY: rawMaxY,
    };
  }

  return {
    minX: rawMinX / safeW,
    minY: rawMinY / safeH,
    maxX: rawMaxX / safeW,
    maxY: rawMaxY / safeH,
  };
}

/**
 * Pure, testable 3-state face framing classifier calibrated to the strict >=60% disappeared rule:
 * - `FULLY_IN_FRAME`: comfortably inside frame (0 strikes, no banner).
 * - `PARTIAL_EDGE_REMINDER`: slight/moderate clipping (<60% disappeared, e.g., chin/forehead
 *   grazing edge) -> 0 strikes, NEVER logs a violation, shows non-strike amber Reminder.
 * - `OUT_OF_FRAME_VIOLATION`: >=60% of the face has disappeared outside the frame (<=40% visible)
 *   -> feeds the strict <500ms 3-frame violation burst.
 *
 * Accounts for BOTH unclamped out-of-bounds box coordinates (MediaPipe landmarks) AND
 * clamped border-touching detector boxes (via aspect-ratio truncation estimation when a
 * single axis touches a frame edge).
 */
export function evaluateFaceFraming(
  box: FaceBoxInput | null | undefined,
  frameWidth = 1,
  frameHeight = 1,
  disappearedThreshold = FACE_OUT_OF_FRAME_DISAPPEARED_THRESHOLD
): FaceFramingResult {
  const norm = normalizeFaceBoxInput(box, frameWidth, frameHeight);
  if (!norm) {
    return {
      state: "OUT_OF_FRAME_VIOLATION",
      disappearedRatio: 1,
      visibleRatio: 0,
      clippedEdges: [],
      centerX: 0.5,
      centerY: 0.5,
    };
  }

  const width = Math.max(0, norm.maxX - norm.minX);
  const height = Math.max(0, norm.maxY - norm.minY);
  const totalArea = width * height;
  if (totalArea <= 1e-6) {
    return {
      state: "OUT_OF_FRAME_VIOLATION",
      disappearedRatio: 1,
      visibleRatio: 0,
      clippedEdges: [],
      centerX: 0.5,
      centerY: 0.5,
    };
  }

  const clampedMinX = Math.max(0, Math.min(1, norm.minX));
  const clampedMaxX = Math.max(0, Math.min(1, norm.maxX));
  const clampedMinY = Math.max(0, Math.min(1, norm.minY));
  const clampedMaxY = Math.max(0, Math.min(1, norm.maxY));
  const visibleW = Math.max(0, clampedMaxX - clampedMinX);
  const visibleH = Math.max(0, clampedMaxY - clampedMinY);
  const outOfBoundsVisibleRatio = Math.max(
    0,
    Math.min(1, (visibleW * visibleH) / totalArea)
  );
  const outOfBoundsDisappeared = 1 - outOfBoundsVisibleRatio;

  const touchesLeft = norm.minX <= FACE_EDGE_TOUCH_EPSILON;
  const touchesRight = norm.maxX >= 1 - FACE_EDGE_TOUCH_EPSILON;
  const touchesTop = norm.minY <= FACE_EDGE_TOUCH_EPSILON;
  const touchesBottom = norm.maxY >= 1 - FACE_EDGE_TOUCH_EPSILON;

  const clippedEdges: ClippedFrameEdge[] = [];
  if (touchesTop) clippedEdges.push("top");
  if (touchesBottom) clippedEdges.push("bottom");
  if (touchesLeft) clippedEdges.push("left");
  if (touchesRight) clippedEdges.push("right");

  // Estimate clamped-detector truncation ONLY when the box is clamped at a border
  // (i.e. doesn't already extend significantly past [0,1]) and only one side of that axis touches.
  let clampedDisappeared = 0;
  if (outOfBoundsDisappeared < 0.05 && clippedEdges.length > 0) {
    const hasPixelAspect =
      Number.isFinite(frameWidth) &&
      Number.isFinite(frameHeight) &&
      frameWidth > 1 &&
      frameHeight > 1;
    const effW = hasPixelAspect ? visibleW * frameWidth : visibleW;
    const effH = hasPixelAspect ? visibleH * frameHeight : visibleH;

    let clampedV = 0;
    if ((touchesTop || touchesBottom) && !(touchesTop && touchesBottom) && effW > 1e-4) {
      // Natural face height is ~1.18x width in pixel space; use conservative 0.90x when aspect unknown.
      const expectedH = effW * (hasPixelAspect ? 1.18 : 0.9);
      if (effH < expectedH) {
        clampedV = Math.max(0, Math.min(1, 1 - effH / expectedH));
      }
    }

    let clampedH = 0;
    if ((touchesLeft || touchesRight) && !(touchesLeft && touchesRight) && effH > 1e-4) {
      // Natural face width is ~0.78x height in pixel space; use conservative 0.60x when aspect unknown.
      const expectedW = effH * (hasPixelAspect ? 0.78 : 0.6);
      if (effW < expectedW) {
        clampedH = Math.max(0, Math.min(1, 1 - effW / expectedW));
      }
    }

    clampedDisappeared = 1 - (1 - clampedV) * (1 - clampedH);
  }

  const rawDisappeared = Math.max(
    0,
    Math.min(1, Math.max(outOfBoundsDisappeared, clampedDisappeared))
  );
  const disappearedRatio = Number(rawDisappeared.toFixed(4));
  const visibleRatio = Number(Math.max(0, 1 - rawDisappeared).toFixed(4));
  const centerX = Number(((norm.minX + norm.maxX) * 0.5).toFixed(4));
  const centerY = Number(((norm.minY + norm.maxY) * 0.5).toFixed(4));

  // Use tiny epsilon so floating-point 0.6000 always triggers strictly at >= 60% disappeared
  const state: FaceFramingState =
    rawDisappeared >= disappearedThreshold - 1e-6
      ? "OUT_OF_FRAME_VIOLATION"
      : rawDisappeared > FACE_EDGE_REMINDER_DISAPPEARED_MIN ||
          clippedEdges.length > 0
        ? "PARTIAL_EDGE_REMINDER"
        : "FULLY_IN_FRAME";

  return {
    state,
    disappearedRatio,
    visibleRatio,
    clippedEdges,
    centerX,
    centerY,
  };
}

/**
 * Evaluates realistic face framing bounds using the strict >=60% disappeared rule:
 * - A student stays IN FRAME (`isInFrame === true`) whenever < 60% of their face has
 *   disappeared (> 40% visible), even if their chin or forehead lightly grazes an edge
 *   (which emits `PARTIAL_EDGE_REMINDER` with 0 strikes).
 * - Classified OUT OF FRAME (`isInFrame === false`) strictly when >= 60% of the face
 *   has disappeared (`<= 40%` visible).
 */
export function evaluateFaceFrameVisibility(
  box: FaceBoxInput | null | undefined,
  minVisibleRatio = FACE_MIN_VISIBLE_RATIO,
  frameWidth = 1,
  frameHeight = 1
): FaceFrameVisibilityResult {
  const disappearedThreshold = Math.max(
    0.05,
    Math.min(0.95, 1 - minVisibleRatio)
  );
  const framing = evaluateFaceFraming(
    box,
    frameWidth,
    frameHeight,
    disappearedThreshold
  );
  const centerInFrame =
    framing.centerX >= 0 &&
    framing.centerX <= 1 &&
    framing.centerY >= 0 &&
    framing.centerY <= 1;

  return {
    isInFrame: framing.state !== "OUT_OF_FRAME_VIOLATION",
    state: framing.state,
    visibleAreaRatio: framing.visibleRatio,
    disappearedRatio: framing.disappearedRatio,
    clippedEdges: framing.clippedEdges,
    centerInFrame,
    centerX: framing.centerX,
    centerY: framing.centerY,
  };
}

/**
 * Synchronous frozen-frame snapshot binder:
 * Always preserves a frozen offending-frame snapshot captured at the exact detection moment
 * and ONLY invokes `captureNow()` synchronously if no frozen snapshot was already supplied.
 * Guarantees late async re-captures can never overwrite the offending-moment photo.
 */
export function resolveViolationSnapshotDataUrl(
  frozenSnapshotDataUrl: string | null | undefined,
  captureNow: () => string | null
): string | null {
  if (typeof frozenSnapshotDataUrl === "string" && frozenSnapshotDataUrl.trim().length > 0) {
    return frozenSnapshotDataUrl;
  }
  return captureNow();
}

/**
 * Verifies the live HTMLVideoElement actually has a decoded, active frame
 * before evaluating face presence/absence so transient camera startup,
 * paused playback, or track transitions never cause false violations.
 */
export function isVideoFrameReadyForFaceCheck(
  video: HTMLVideoElement | null | undefined
): boolean {
  if (!video) return false;
  if (
    video.readyState < 2 ||
    video.videoWidth <= 0 ||
    video.videoHeight <= 0 ||
    video.paused ||
    video.ended
  ) {
    return false;
  }
  const srcObj = video.srcObject as MediaStream | null | undefined;
  if (srcObj && typeof srcObj.getVideoTracks === "function") {
    const tracks = srcObj.getVideoTracks();
    if (tracks.length > 0 && !tracks.some((t) => t.readyState === "live" && t.enabled)) {
      return false;
    }
  }
  return true;
}

export interface FaceAbsenceTrackerState {
  absentTicks: number;
  absentSincePerfMs: number | null;
}

export interface FaceAbsenceEvaluationInput {
  faceCount: number;
  meanFrameLuma?: number | null;
  /**
   * Explicit covered/pitch-black lens verdict from live pixel-variance lighting analysis.
   * When provided, distinguishes a flat covered lens (strict violation) from a dim/backlit room
   * (non-strike Lighting Reminder). Falls back to `meanFrameLuma < blackLumaThreshold` if omitted.
   */
  isCameraCovered?: boolean | null;
  faceBox?: FaceBoxInput | null;
  frameWidth?: number;
  frameHeight?: number;
  frameReady?: boolean;
  nowPerfMs: number;
  minTicks?: number;
  minMs?: number;
  blackLumaThreshold?: number;
}

export interface FaceAbsenceEvaluationResult {
  nextState: FaceAbsenceTrackerState;
  framingState: FaceFramingState;
  disappearedRatio: number;
  isAbsent: boolean;
  isFrameBlackOrCovered: boolean;
  isClippedOutOfFrame: boolean;
  isRapidBurstActive: boolean;
  skippedUnready: boolean;
  shouldTrigger: boolean;
  absentTicks: number;
  absentMs: number;
}

export function createFaceAbsenceTracker(): FaceAbsenceTrackerState {
  return {
    absentTicks: 0,
    absentSincePerfMs: null,
  };
}

/**
 * Pure, deterministic tracker for sudden sub-0.5s Face Out of Frame detection.
 * - Skips unready/paused/transitioning video frames (`frameReady === false`) without incrementing.
 * - Treats `faceCount <= 0`, a covered/pitch-black lens, OR a face box with >=60% disappeared
 *   (`OUT_OF_FRAME_VIOLATION`) as absent.
 * - NEVER counts slight/moderate edge clipping (`PARTIAL_EDGE_REMINDER`, <60% disappeared)
 *   as absent or a strike!
 * - Ignores 1–2 dropped/flicker frames (`absentTicks < 3` or `absentMs < 260ms`).
 * - Triggers immediately on `absentTicks >= 3` AND `absentMs >= 260ms` (~260ms–450ms total, strictly < 500ms).
 * - Resets immediately to `{ absentTicks: 0, absentSincePerfMs: null }` the moment a valid face is visible.
 */
export function evaluateFaceAbsenceTick(
  state: FaceAbsenceTrackerState,
  input: FaceAbsenceEvaluationInput
): FaceAbsenceEvaluationResult {
  if (input.frameReady === false) {
    return {
      nextState: state,
      framingState: "FULLY_IN_FRAME",
      disappearedRatio: 0,
      isAbsent: false,
      isFrameBlackOrCovered: false,
      isClippedOutOfFrame: false,
      isRapidBurstActive: false,
      skippedUnready: true,
      shouldTrigger: false,
      absentTicks: state.absentTicks,
      absentMs:
        state.absentSincePerfMs !== null
          ? Math.max(0, input.nowPerfMs - state.absentSincePerfMs)
          : 0,
    };
  }

  const minTicks = input.minTicks ?? FACE_OUT_OF_FRAME_MIN_TICKS;
  const minMs = input.minMs ?? FACE_OUT_OF_FRAME_MIN_MS;
  const blackThreshold =
    input.blackLumaThreshold ?? FACE_FRAME_BLACK_LUMA_THRESHOLD;

  const isFrameBlackOrCovered =
    typeof input.isCameraCovered === "boolean"
      ? input.isCameraCovered
      : typeof input.meanFrameLuma === "number" &&
        Number.isFinite(input.meanFrameLuma) &&
        input.meanFrameLuma < blackThreshold;

  const framing: FaceFramingResult =
    input.faceCount >= 1 && input.faceBox
      ? evaluateFaceFraming(
          input.faceBox,
          input.frameWidth ?? 1,
          input.frameHeight ?? 1
        )
      : input.faceCount >= 1
        ? {
            state: "FULLY_IN_FRAME",
            disappearedRatio: 0,
            visibleRatio: 1,
            clippedEdges: [],
            centerX: 0.5,
            centerY: 0.5,
          }
        : {
            state: "OUT_OF_FRAME_VIOLATION",
            disappearedRatio: 1,
            visibleRatio: 0,
            clippedEdges: [],
            centerX: 0.5,
            centerY: 0.5,
          };

  const isClippedOutOfFrame =
    input.faceCount >= 1 &&
    Boolean(input.faceBox) &&
    framing.state === "OUT_OF_FRAME_VIOLATION";

  const isAbsent =
    input.faceCount <= 0 || isFrameBlackOrCovered || isClippedOutOfFrame;

  if (!isAbsent) {
    return {
      nextState: createFaceAbsenceTracker(),
      framingState: framing.state,
      disappearedRatio: framing.disappearedRatio,
      isAbsent: false,
      isFrameBlackOrCovered: false,
      isClippedOutOfFrame: false,
      isRapidBurstActive: false,
      skippedUnready: false,
      shouldTrigger: false,
      absentTicks: 0,
      absentMs: 0,
    };
  }

  const absentTicks = state.absentTicks + 1;
  const absentSincePerfMs =
    state.absentSincePerfMs !== null ? state.absentSincePerfMs : input.nowPerfMs;
  const absentMs = Math.max(0, input.nowPerfMs - absentSincePerfMs);
  const shouldTrigger = absentTicks >= minTicks && absentMs >= minMs;

  return {
    nextState: {
      absentTicks,
      absentSincePerfMs,
    },
    framingState: isFrameBlackOrCovered ? "OUT_OF_FRAME_VIOLATION" : framing.state,
    disappearedRatio: isFrameBlackOrCovered ? 1 : framing.disappearedRatio,
    isAbsent: true,
    isFrameBlackOrCovered,
    isClippedOutOfFrame,
    isRapidBurstActive: !shouldTrigger && absentTicks > 0,
    skippedUnready: false,
    shouldTrigger,
    absentTicks,
    absentMs,
  };
}

/**
 * Fast 16x16 luma probe over the full webcam frame to catch covered/black cameras
 * even if stale pixels or glare keep the video element playing.
 * Returns `null` if video frame isn't ready yet or canvas context is unavailable.
 */
export function computeFullFrameMeanLuma(
  video: HTMLVideoElement,
  reusableCanvas: HTMLCanvasElement | null
): number | null {
  try {
    if (
      !video ||
      video.readyState < 2 ||
      video.videoWidth <= 0 ||
      video.videoHeight <= 0
    ) {
      return null;
    }
    const canvas =
      reusableCanvas ??
      (typeof document !== "undefined" ? document.createElement("canvas") : null);
    if (!canvas) return null;
    const size = 16;
    if (canvas.width !== size) canvas.width = size;
    if (canvas.height !== size) canvas.height = size;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, size, size);
    const { data } = ctx.getImageData(0, 0, size, size);
    if (!data || data.length === 0) return null;
    let lumaSum = 0;
    const pixelCount = data.length / 4;
    for (let i = 0; i < data.length; i += 4) {
      lumaSum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    }
    return lumaSum / Math.max(1, pixelCount);
  } catch {
    return null;
  }
}

export interface InterimSpeechTriggerResult {
  matched: boolean;
  matchedWord: string;
  matchedWords: string[];
  triggeredSynchronously: boolean;
}

/**
 * Pure synchronous matcher for interim SpeechRecognition packets.
 * Never waits for `isFinal` or any Promise/debounce before firing `onTrigger`.
 */
export function matchInterimSpeechInstant(
  transcript: string,
  questionText: string,
  options: string[],
  onTrigger: (matchedWord: string, matchedWords: string[]) => void
): InterimSpeechTriggerResult {
  const cleaned = transcript.trim();
  if (!cleaned) {
    return {
      matched: false,
      matchedWord: "",
      matchedWords: [],
      triggeredSynchronously: false,
    };
  }
  const dict = precomputeActiveQuestionDictionary(questionText, options);
  const res = matchAlternativeAgainstDictionary(cleaned, dict);
  if (!res.matched) {
    return {
      matched: false,
      matchedWord: "",
      matchedWords: [],
      triggeredSynchronously: false,
    };
  }
  const matchedWords =
    res.matchedWords.length > 0
      ? res.matchedWords
      : [res.matchedWord].filter(Boolean);
  onTrigger(res.matchedWord || matchedWords[0] || cleaned, matchedWords);
  return {
    matched: true,
    matchedWord: res.matchedWord || matchedWords[0] || "",
    matchedWords,
    triggeredSynchronously: true,
  };
}
