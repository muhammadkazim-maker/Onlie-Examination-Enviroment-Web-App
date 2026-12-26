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
export const FACE_FRAME_BLACK_LUMA_THRESHOLD = 10;
export const FACE_MIN_VISIBLE_RATIO = 0.5;

export const FACE_OUT_OF_FRAME_TITLE = "Face Out of Frame Detected";
export const FACE_OUT_OF_FRAME_MESSAGE =
  "Your face disappeared from the camera frame. Stay clearly visible in front of the camera throughout the exam.";

export interface FaceFrameBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface FaceFrameVisibilityResult {
  isInFrame: boolean;
  visibleAreaRatio: number;
  centerInFrame: boolean;
  centerX: number;
  centerY: number;
}

/**
 * Evaluates realistic face framing bounds inside the normalized [0, 1] x [0, 1] viewport:
 * - A student is IN FRAME whenever >= 50% of their detected face box lies inside the viewport
 *   AND the face center remains inside the viewport (even if slightly off-center, looking down
 *   to read questions on mobile, or with chin/forehead touching the border).
 * - Classified OUT OF FRAME only when > 50% of the face is clipped/exited or center leaves frame.
 */
export function evaluateFaceFrameVisibility(
  box: FaceFrameBounds | null | undefined,
  minVisibleRatio = FACE_MIN_VISIBLE_RATIO
): FaceFrameVisibilityResult {
  if (
    !box ||
    !Number.isFinite(box.minX) ||
    !Number.isFinite(box.minY) ||
    !Number.isFinite(box.maxX) ||
    !Number.isFinite(box.maxY)
  ) {
    return {
      isInFrame: false,
      visibleAreaRatio: 0,
      centerInFrame: false,
      centerX: 0.5,
      centerY: 0.5,
    };
  }

  const width = Math.max(0, box.maxX - box.minX);
  const height = Math.max(0, box.maxY - box.minY);
  const totalArea = width * height;
  if (totalArea <= 1e-6) {
    return {
      isInFrame: false,
      visibleAreaRatio: 0,
      centerInFrame: false,
      centerX: 0.5,
      centerY: 0.5,
    };
  }

  const clampedMinX = Math.max(0, Math.min(1, box.minX));
  const clampedMaxX = Math.max(0, Math.min(1, box.maxX));
  const clampedMinY = Math.max(0, Math.min(1, box.minY));
  const clampedMaxY = Math.max(0, Math.min(1, box.maxY));
  const visibleW = Math.max(0, clampedMaxX - clampedMinX);
  const visibleH = Math.max(0, clampedMaxY - clampedMinY);
  const visibleAreaRatio = Math.max(
    0,
    Math.min(1, (visibleW * visibleH) / totalArea)
  );

  const centerX = (box.minX + box.maxX) * 0.5;
  const centerY = (box.minY + box.maxY) * 0.5;
  const centerInFrame =
    centerX >= 0 && centerX <= 1 && centerY >= 0 && centerY <= 1;

  return {
    isInFrame: centerInFrame && visibleAreaRatio >= minVisibleRatio,
    visibleAreaRatio: Number(visibleAreaRatio.toFixed(4)),
    centerInFrame,
    centerX: Number(centerX.toFixed(4)),
    centerY: Number(centerY.toFixed(4)),
  };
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
  faceBox?: FaceFrameBounds | null;
  frameReady?: boolean;
  nowPerfMs: number;
  minTicks?: number;
  minMs?: number;
  blackLumaThreshold?: number;
}

export interface FaceAbsenceEvaluationResult {
  nextState: FaceAbsenceTrackerState;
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
 * - Treats `faceCount <= 0`, a black/covered camera (`meanFrameLuma < 10`), OR a face box
 *   genuinely exited/clipped > 50% outside the viewport as absent.
 * - Ignores 1–2 dropped/flicker frames (`absentTicks < 3` or `absentMs < 260ms`).
 * - Triggers immediately on `absentTicks >= 3` AND `absentMs >= 260ms` (~360ms–450ms total, strictly < 500ms).
 * - Resets immediately to `{ absentTicks: 0, absentSincePerfMs: null }` the moment a valid face is visible.
 */
export function evaluateFaceAbsenceTick(
  state: FaceAbsenceTrackerState,
  input: FaceAbsenceEvaluationInput
): FaceAbsenceEvaluationResult {
  if (input.frameReady === false) {
    return {
      nextState: state,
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
    typeof input.meanFrameLuma === "number" &&
    Number.isFinite(input.meanFrameLuma) &&
    input.meanFrameLuma < blackThreshold;

  const isClippedOutOfFrame =
    input.faceCount >= 1 && input.faceBox
      ? !evaluateFaceFrameVisibility(input.faceBox).isInFrame
      : false;

  const isAbsent =
    input.faceCount <= 0 || isFrameBlackOrCovered || isClippedOutOfFrame;

  if (!isAbsent) {
    return {
      nextState: createFaceAbsenceTracker(),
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
