import {
  matchAlternativeAgainstDictionary,
  precomputeActiveQuestionDictionary,
} from "@/lib/proctoring/speech-monitor";

export const FACE_OUT_OF_FRAME_MIN_TICKS = 3;
export const FACE_OUT_OF_FRAME_MIN_MS = 260;
export const FACE_OUT_OF_FRAME_COOLDOWN_MS = 4500;
export const FACE_ABSENCE_STARTUP_GRACE_MS = 1500;
export const FACE_ABSENCE_RESUME_GRACE_MS = 800;
export const FACE_FRAME_BLACK_LUMA_THRESHOLD = 10;

export const FACE_OUT_OF_FRAME_TITLE = "Face Out of Frame Detected";
export const FACE_OUT_OF_FRAME_MESSAGE =
  "Your face disappeared from the camera frame. Stay clearly visible in front of the camera throughout the exam.";

export interface FaceAbsenceTrackerState {
  absentTicks: number;
  absentSincePerfMs: number | null;
}

export interface FaceAbsenceEvaluationInput {
  faceCount: number;
  meanFrameLuma?: number | null;
  nowPerfMs: number;
  minTicks?: number;
  minMs?: number;
  blackLumaThreshold?: number;
}

export interface FaceAbsenceEvaluationResult {
  nextState: FaceAbsenceTrackerState;
  isAbsent: boolean;
  isFrameBlackOrCovered: boolean;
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
 * - Treats `faceCount <= 0` OR a black/covered camera frame (`meanFrameLuma < 10`) as absent.
 * - Ignores 1–2 dropped frames (`absentTicks < 3` or `absentMs < 240ms`).
 * - Triggers immediately on `absentTicks >= 3` AND `absentMs >= 240ms`.
 * - Resets to `{ absentTicks: 0, absentSincePerfMs: null }` the moment a face is cleanly visible.
 */
export function evaluateFaceAbsenceTick(
  state: FaceAbsenceTrackerState,
  input: FaceAbsenceEvaluationInput
): FaceAbsenceEvaluationResult {
  const minTicks = input.minTicks ?? FACE_OUT_OF_FRAME_MIN_TICKS;
  const minMs = input.minMs ?? FACE_OUT_OF_FRAME_MIN_MS;
  const blackThreshold =
    input.blackLumaThreshold ?? FACE_FRAME_BLACK_LUMA_THRESHOLD;

  const isFrameBlackOrCovered =
    typeof input.meanFrameLuma === "number" &&
    Number.isFinite(input.meanFrameLuma) &&
    input.meanFrameLuma < blackThreshold;

  const isAbsent = input.faceCount <= 0 || isFrameBlackOrCovered;

  if (!isAbsent) {
    return {
      nextState: createFaceAbsenceTracker(),
      isAbsent: false,
      isFrameBlackOrCovered: false,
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
