import type {
  Detection,
  ObjectDetector,
} from "@mediapipe/tasks-vision";
import { isMobileBrowser } from "@/lib/proctoring/media";
import type { ViolationType } from "@/types/exam";

let detectorInstance: ObjectDetector | null = null;
let detectorPromise: Promise<ObjectDetector> | null = null;
let activeModelVariant: "lite2" | "lite0" = "lite2";
let fallbackDowngradeInFlight = false;

const PRIMARY_CDN_WASM_DIR =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/wasm";
const FALLBACK_CDN_WASM_DIR =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm";

const EFFICIENTDET_LITE2_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite2/float16/1/efficientdet_lite2.tflite";
const EFFICIENTDET_LITE0_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float16/1/efficientdet_lite0.tflite";

export const DEVICE_SCORE_THRESHOLD = 0.60;
export const DEVICE_SCAN_INTERVAL_MS = 500;
export const DEVICE_CONSECUTIVE_REQUIRED = 3;

// Part 1: Two-Stage Intelligent Electronic-Device Guard Constants
export const PHONE_SCAN_INTERVAL_MS = 1500; // 1500ms staggered local scan cadence
export const PHONE_STAGGER_OFFSET_MS = 1100; // Offset +1100ms from Face/Location loops
export const PHONE_MODEL_SCORE_THRESHOLD = 0.25; // Model-level threshold so dark phone backs/smartwatches are spotted
export const PHONE_HIGH_CONFIDENCE_SCORE = 0.55;
export const PHONE_MEDIUM_CONFIDENCE_SCORE = 0.28; // cell phone >= 0.28
export const PHONE_REMOTE_BACK_MIN_SCORE = 0.35; // remote >= 0.35 (candidate only -> verified by AI)
export const DEVICE_CLOCK_WATCH_MIN_SCORE = 0.30; // clock >= 0.30 (COCO maps smartwatches to clock -> verified by AI)
export const DEVICE_LAPTOP_TV_MIN_SCORE = 0.40; // laptop/tv >= 0.40 inside foreground -> verified by AI
export const OFFLINE_FALLBACK_CELL_PHONE_SCORE = 0.78; // Offline-only fallback threshold (>= 0.78 for 3 consecutive ticks)
export const OFFLINE_FALLBACK_CONSECUTIVE_TICKS = 3;
export const PERIODIC_WRIST_SWEEP_INTERVAL_MS = 25_000; // 25s periodic smartwatch/camera sweep when foreground motion changes
export const DEVICE_VERIFY_COOLDOWN_MS = 6_000; // 6-second minimum cooldown between /api/proctoring/verify-device calls
export const NON_ELECTRONIC_SUPPRESS_DURATION_MS = 15_000; // 15-second suppression for AI-rejected non-electronic boxes (e.g., stapler)
export const PHONE_CONSECUTIVE_REQUIRED = 2;
export const PHONE_STRIKE_COOLDOWN_MS = 18_000; // 18-second cooldown between electronic device strikes
export const PHONE_MAX_INFERENCE_MS = 350; // Auto-downgrade lite2 -> lite0 if frame inference exceeds 350ms
export const PHONE_CANVAS_MAX_DIM = 384; // Dynamic aspect-ratio offscreen canvas capped at 384px longest edge

export type LocalCandidateCategory =
  | "cell phone"
  | "remote"
  | "clock"
  | "laptop"
  | "tv";

export interface NormalizedBox {
  x: number; // 0..1 left
  y: number; // 0..1 top
  w: number; // 0..1 width
  h: number; // 0..1 height
}

export interface ElectronicCandidateDetection {
  category: LocalCandidateCategory;
  score: number;
  pass: "full_frame" | "hand_zone_crop";
  box: NormalizedBox;
  kind:
    | "high_cell_phone"
    | "medium_cell_phone"
    | "foreground_remote"
    | "foreground_watch_clock"
    | "foreground_screen";
}

interface StationaryTrackEntry {
  box: NormalizedBox;
  firstSeenAt: number;
  lastSeenAt: number;
  hits: number;
  isStaticExcluded: boolean;
}

interface SuppressedBoxEntry {
  box: NormalizedBox;
  expiresAt: number;
  itemLabel: string;
}

export interface PhoneGuardTracker {
  startedAtMs: number;
  tickCount: number;
  canvas: HTMLCanvasElement | null;
  cropCanvas: HTMLCanvasElement | null;
  motionCanvas: HTMLCanvasElement | null;
  candidateStreak: number;
  offlineHighCellStreak: number;
  emptyStreak: number;
  stationaryTracks: StationaryTrackEntry[];
  suppressedBoxes: SuppressedBoxEntry[];
  lastWristSweepAtMs: number;
  lastForegroundLumaGrid: Float32Array | null;
}

export interface Stage1DeviceCandidateResult {
  detectedCandidate: boolean;
  shouldVerifyWithAi: boolean;
  verificationTriggerReason: "active_candidate" | "periodic_wrist_sweep" | null;
  candidateLabel: string;
  candidateBox: NormalizedBox | null;
  score: number;
  confidencePercent: number;
  pass: "full_frame" | "hand_zone_crop";
  verificationFrameBase64: string | null;
  verificationCropBase64: string | null;
  shouldOfflineFallbackStrike: boolean;
  offlineStrikeDescription: string;
}

export interface DetectedProhibitedDevice {
  category: string;
  label: string;
  score: number;
  violationType: Extract<
    ViolationType,
    | "phone_detected"
    | "mobile_phone_detected"
    | "electronic_device_detected"
    | "book_detected"
    | "device_detected"
  >;
}

export interface ObjectScanResult {
  flagged: DetectedProhibitedDevice | null;
  detections: DetectedProhibitedDevice[];
}

export interface DeviceConsecutiveTracker {
  consecutiveHits: number;
  lastDevice: DetectedProhibitedDevice | null;
}

const ALWAYS_PROHIBITED_MAP: Record<
  string,
  {
    label: string;
    violationType:
      | "phone_detected"
      | "mobile_phone_detected"
      | "book_detected"
      | "device_detected";
  }
> = {
  "cell phone": {
    label: "Mobile Phone",
    violationType: "mobile_phone_detected",
  },
  book: { label: "Book / Study Notes", violationType: "book_detected" },
};

const HELD_UP_SCREEN_DEVICES: Record<
  string,
  {
    label: string;
    violationType: "device_detected";
  }
> = {
  tablet: { label: "Tablet Device", violationType: "device_detected" },
  laptop: { label: "Secondary Laptop", violationType: "device_detected" },
};

export function computeNormalizedBoxIoU(
  a: NormalizedBox,
  b: NormalizedBox
): number {
  const xA = Math.max(a.x, b.x);
  const yA = Math.max(a.y, b.y);
  const xB = Math.min(a.x + a.w, b.x + b.w);
  const yB = Math.min(a.y + a.h, b.y + b.h);

  const interW = Math.max(0, xB - xA);
  const interH = Math.max(0, yB - yA);
  const interArea = interW * interH;
  if (interArea <= 0) return 0;

  const areaA = Math.max(0, a.w * a.h);
  const areaB = Math.max(0, b.w * b.h);
  const unionArea = areaA + areaB - interArea;
  return unionArea > 0 ? interArea / unionArea : 0;
}

/**
 * Checks whether a box sits in the outer room background (outside the central-lower
 * student torso & hand region where a student holds a phone or wears a watch).
 */
function isOuterBackgroundZone(box: NormalizedBox): boolean {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  return cx < 0.14 || cx > 0.86 || cy < 0.22;
}

/**
 * Plausible Geometry Filter:
 * - Box area must be between 0.4% (0.004, accommodates smartwatches/earbuds) and 60% (0.60) of the frame
 * - Aspect ratio (pixelW / pixelH) between 0.22 and 3.8
 */
function passesPlausibleCandidateGeometry(
  box: NormalizedBox,
  frameWidth: number,
  frameHeight: number
): boolean {
  const areaRatio = box.w * box.h;
  if (areaRatio < 0.004 || areaRatio > 0.60) {
    return false;
  }
  const pixelW = box.w * Math.max(1, frameWidth);
  const pixelH = box.h * Math.max(1, frameHeight);
  if (pixelH <= 1 || pixelW <= 1) return false;
  const aspectRatio = pixelW / pixelH;
  return aspectRatio >= 0.22 && aspectRatio <= 3.8;
}

/**
 * Static Room-Object Exclusion:
 * Ignores stationary room objects (wall clocks, TVs on a distant wall, AC remotes on shelves,
 * or switchboards) that sit motionless at the same coordinates (IoU >= 0.80) outside the
 * student's foreground hand/torso area.
 */
function isExcludedStaticRoomObject(
  tracker: PhoneGuardTracker,
  box: NormalizedBox,
  nowMs: number
): boolean {
  const inOuterBg = isOuterBackgroundZone(box);
  const inInitialStabilization = nowMs - tracker.startedAtMs <= 6000;

  tracker.stationaryTracks = tracker.stationaryTracks.filter(
    (t) => t.isStaticExcluded || nowMs - t.lastSeenAt <= 30_000
  );

  for (const track of tracker.stationaryTracks) {
    const iou = computeNormalizedBoxIoU(track.box, box);
    if (iou >= 0.80) {
      track.lastSeenAt = nowMs;
      track.hits += 1;
      track.box = {
        x: track.box.x * 0.7 + box.x * 0.3,
        y: track.box.y * 0.7 + box.y * 0.3,
        w: track.box.w * 0.7 + box.w * 0.3,
        h: track.box.h * 0.7 + box.h * 0.3,
      };

      if (
        inOuterBg &&
        (inInitialStabilization || nowMs - track.firstSeenAt >= 12_000)
      ) {
        track.isStaticExcluded = true;
      }
      if (track.isStaticExcluded) {
        return true;
      }
      return false;
    }
  }

  const immediatelyStatic = inOuterBg && inInitialStabilization;
  tracker.stationaryTracks.push({
    box,
    firstSeenAt: nowMs,
    lastSeenAt: nowMs,
    hits: 1,
    isStaticExcluded: immediatelyStatic,
  });

  return immediatelyStatic;
}

/**
 * Checks if a candidate bounding box overlaps an area recently verified by AI
 * as a harmless non-electronic object (e.g., stapler, pen, mug) within the last 15 seconds.
 */
function isSuppressedNonElectronicBox(
  tracker: PhoneGuardTracker,
  box: NormalizedBox,
  nowMs: number
): boolean {
  tracker.suppressedBoxes = tracker.suppressedBoxes.filter(
    (s) => s.expiresAt > nowMs
  );
  for (const entry of tracker.suppressedBoxes) {
    if (computeNormalizedBoxIoU(entry.box, box) >= 0.58) {
      return true;
    }
  }
  return false;
}

/**
 * Registers a bounding box verified by `/api/proctoring/verify-device` as a non-electronic
 * item (e.g., stapler) so the same region is suppressed for 15 seconds and candidate streaks reset.
 */
export function suppressNonElectronicBox(
  tracker: PhoneGuardTracker | null,
  box: NormalizedBox | null,
  itemLabel: string,
  nowMs: number = Date.now()
): void {
  if (!tracker) return;
  tracker.candidateStreak = 0;
  tracker.offlineHighCellStreak = 0;
  if (box) {
    tracker.suppressedBoxes = [
      ...tracker.suppressedBoxes.filter((s) => s.expiresAt > nowMs),
      {
        box,
        expiresAt: nowMs + NON_ELECTRONIC_SUPPRESS_DURATION_MS,
        itemLabel,
      },
    ];
  }
}

export function resetDeviceCandidateStreak(
  tracker: PhoneGuardTracker | null
): void {
  if (!tracker) return;
  tracker.candidateStreak = 0;
  tracker.offlineHighCellStreak = 0;
}

export function createPhoneGuardTracker(): PhoneGuardTracker {
  let canvas: HTMLCanvasElement | null = null;
  let cropCanvas: HTMLCanvasElement | null = null;
  let motionCanvas: HTMLCanvasElement | null = null;
  if (typeof document !== "undefined") {
    canvas = document.createElement("canvas");
    canvas.width = PHONE_CANVAS_MAX_DIM;
    canvas.height = 288;
    canvas.getContext("2d", { willReadFrequently: true });

    cropCanvas = document.createElement("canvas");
    cropCanvas.width = 224;
    cropCanvas.height = 224;

    motionCanvas = document.createElement("canvas");
    motionCanvas.width = 24;
    motionCanvas.height = 18;
    motionCanvas.getContext("2d", { willReadFrequently: true });
  }
  return {
    startedAtMs: Date.now(),
    tickCount: 0,
    canvas,
    cropCanvas,
    motionCanvas,
    candidateStreak: 0,
    offlineHighCellStreak: 0,
    emptyStreak: 0,
    stationaryTracks: [],
    suppressedBoxes: [],
    lastWristSweepAtMs: Date.now(),
    lastForegroundLumaGrid: null,
  };
}

export function disposePhoneGuardTracker(
  tracker: PhoneGuardTracker | null
): void {
  if (!tracker) return;
  for (const c of [tracker.canvas, tracker.cropCanvas, tracker.motionCanvas]) {
    if (c) {
      c.width = 0;
      c.height = 0;
    }
  }
  tracker.canvas = null;
  tracker.cropCanvas = null;
  tracker.motionCanvas = null;
  tracker.stationaryTracks = [];
  tracker.suppressedBoxes = [];
  tracker.lastForegroundLumaGrid = null;
}

/**
 * Computes whether the student's foreground hand/wrist zone (x: 10%–90%, y: 25%–100%)
 * had meaningful motion since the last periodic 25s sweep.
 */
function hasForegroundWristMotionChanged(
  video: HTMLVideoElement,
  tracker: PhoneGuardTracker
): boolean {
  const mCanvas = tracker.motionCanvas;
  if (!mCanvas) return false;
  const ctx = mCanvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return false;

  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const gridW = 24;
  const gridH = 18;
  if (mCanvas.width !== gridW) mCanvas.width = gridW;
  if (mCanvas.height !== gridH) mCanvas.height = gridH;

  ctx.drawImage(
    video,
    Math.round(vw * 0.10),
    Math.round(vh * 0.25),
    Math.round(vw * 0.80),
    Math.round(vh * 0.75),
    0,
    0,
    gridW,
    gridH
  );

  const img = ctx.getImageData(0, 0, gridW, gridH).data;
  const currentLuma = new Float32Array(gridW * gridH);
  for (let i = 0, p = 0; i < img.length; i += 4, p += 1) {
    currentLuma[p] =
      (0.299 * img[i] + 0.587 * img[i + 1] + 0.114 * img[i + 2]) / 255;
  }

  const prevLuma = tracker.lastForegroundLumaGrid;
  tracker.lastForegroundLumaGrid = currentLuma;

  if (!prevLuma || prevLuma.length !== currentLuma.length) {
    return true;
  }

  let diffSum = 0;
  for (let i = 0; i < currentLuma.length; i += 1) {
    diffSum += Math.abs(currentLuma[i] - prevLuma[i]);
  }
  const meanAbsDiff = diffSum / currentLuma.length;
  return meanAbsDiff >= 0.032;
}

/**
 * Captures a compact 384px-max-edge JPEG (quality 0.6, ~12-20KB) of the full webcam frame
 * preserving exact portrait or landscape aspect ratio, plus an optional zoomed 224x224 crop
 * around the candidate bounding box so Gemini Vision can clearly distinguish a stapler from a phone.
 */
function captureVerificationImages(
  video: HTMLVideoElement,
  tracker: PhoneGuardTracker,
  candidateBox: NormalizedBox | null
): { frameBase64: string | null; cropBase64: string | null } {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (vw <= 0 || vh <= 0) {
    return { frameBase64: null, cropBase64: null };
  }

  let frameBase64: string | null = null;
  let cropBase64: string | null = null;

  const canvas = tracker.canvas;
  if (canvas) {
    const scale = Math.min(1, PHONE_CANVAS_MAX_DIM / Math.max(vw, vh));
    const targetW = Math.max(64, Math.round(vw * scale));
    const targetH = Math.max(64, Math.round(vh * scale));
    if (canvas.width !== targetW) canvas.width = targetW;
    if (canvas.height !== targetH) canvas.height = targetH;

    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (ctx) {
      ctx.save();
      ctx.filter = "none";
      ctx.drawImage(video, 0, 0, vw, vh, 0, 0, targetW, targetH);
      ctx.restore();
      try {
        frameBase64 = canvas.toDataURL("image/jpeg", 0.6);
      } catch {
        frameBase64 = null;
      }
    }
  }

  if (candidateBox && tracker.cropCanvas) {
    const cropCanvas = tracker.cropCanvas;
    const pad = 0.06;
    const x0 = Math.max(0, candidateBox.x - pad);
    const y0 = Math.max(0, candidateBox.y - pad);
    const x1 = Math.min(1, candidateBox.x + candidateBox.w + pad);
    const y1 = Math.min(1, candidateBox.y + candidateBox.h + pad);
    const sw = Math.max(16, Math.round((x1 - x0) * vw));
    const sh = Math.max(16, Math.round((y1 - y0) * vh));

    const cropMax = 224;
    const cropScale = Math.min(1, cropMax / Math.max(sw, sh));
    const cw = Math.max(48, Math.round(sw * cropScale));
    const ch = Math.max(48, Math.round(sh * cropScale));
    if (cropCanvas.width !== cw) cropCanvas.width = cw;
    if (cropCanvas.height !== ch) cropCanvas.height = ch;

    const cctx = cropCanvas.getContext("2d");
    if (cctx) {
      cctx.clearRect(0, 0, cw, ch);
      cctx.drawImage(
        video,
        Math.round(x0 * vw),
        Math.round(y0 * vh),
        sw,
        sh,
        0,
        0,
        cw,
        ch
      );
      try {
        cropBase64 = cropCanvas.toDataURL("image/jpeg", 0.65);
      } catch {
        cropBase64 = null;
      }
    }
  }

  return { frameBase64, cropBase64 };
}

/**
 * Stage 1 Local Candidate Spotter (Part 1.1):
 * - Dynamically sizes the reused offscreen canvas from `video.videoWidth` and `video.videoHeight`
 *   (capped at 384px on the longest edge) so portrait mobile cameras and landscape laptop cameras
 *   both preserve exact aspect ratios.
 * - Never fires a direct Red Strike on raw COCO labels (so staplers, pens, mugs, and books produce 0 strikes).
 * - Triggers Stage 2 AI Verification (`/api/proctoring/verify-device`) when:
 *   1. An active non-static, non-suppressed foreground candidate (`cell phone >= 0.28`, `remote >= 0.35`,
 *      `clock >= 0.30`, `laptop/tv >= 0.40`) is spotted for 1-2 ticks.
 *   2. Or 25 seconds have elapsed since the last periodic wrist/handheld sweep AND foreground motion changed.
 */
export function evaluateStage1ElectronicCandidateFrame(
  detector: ObjectDetector,
  video: HTMLVideoElement,
  tracker: PhoneGuardTracker,
  timestampMs: number,
  nowMs: number = Date.now()
): Stage1DeviceCandidateResult {
  const currentPass: "full_frame" | "hand_zone_crop" =
    tracker.tickCount % 2 === 0 ? "full_frame" : "hand_zone_crop";

  const emptyResult: Stage1DeviceCandidateResult = {
    detectedCandidate: false,
    shouldVerifyWithAi: false,
    verificationTriggerReason: null,
    candidateLabel: "",
    candidateBox: null,
    score: 0,
    confidencePercent: 0,
    pass: currentPass,
    verificationFrameBase64: null,
    verificationCropBase64: null,
    shouldOfflineFallbackStrike: false,
    offlineStrikeDescription: "",
  };

  if (
    !video ||
    video.readyState < 2 ||
    video.videoWidth <= 0 ||
    video.videoHeight <= 0
  ) {
    return emptyResult;
  }

  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const isEvenTick = tracker.tickCount % 2 === 0;
  tracker.tickCount += 1;

  if (!tracker.canvas && typeof document !== "undefined") {
    tracker.canvas = document.createElement("canvas");
  }

  const canvas = tracker.canvas;
  let rawDetections: Detection[] = [];

  // Crop bounds in normalized full-frame space
  const cropX0 = isEvenTick ? 0 : 0.08;
  const cropY0 = isEvenTick ? 0 : 0.20;
  const cropW = isEvenTick ? 1.0 : 0.84;
  const cropH = isEvenTick ? 1.0 : 0.80;

  const srcW = Math.max(1, Math.round(vw * cropW));
  const srcH = Math.max(1, Math.round(vh * cropH));
  const scale = Math.min(1, PHONE_CANVAS_MAX_DIM / Math.max(srcW, srcH));
  const canvasW = Math.max(64, Math.round(srcW * scale));
  const canvasH = Math.max(64, Math.round(srcH * scale));

  const t0 =
    typeof performance !== "undefined" ? performance.now() : Date.now();

  if (canvas) {
    if (canvas.width !== canvasW) canvas.width = canvasW;
    if (canvas.height !== canvasH) canvas.height = canvasH;

    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (ctx) {
      ctx.save();
      ctx.clearRect(0, 0, canvasW, canvasH);
      ctx.filter = isEvenTick ? "none" : "contrast(1.22) brightness(1.08)";
      ctx.drawImage(
        video,
        Math.round(vw * cropX0),
        Math.round(vh * cropY0),
        srcW,
        srcH,
        0,
        0,
        canvasW,
        canvasH
      );
      ctx.restore();

      const res = detector.detectForVideo(canvas, timestampMs);
      rawDetections = res.detections ?? [];
    }
  } else {
    const res = detector.detectForVideo(video, timestampMs);
    rawDetections = res.detections ?? [];
  }

  const inferenceMs =
    (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0;
  if (
    activeModelVariant === "lite2" &&
    inferenceMs > PHONE_MAX_INFERENCE_MS &&
    !fallbackDowngradeInFlight
  ) {
    void downgradeToEfficientDetLite0();
  }

  const validCandidates: ElectronicCandidateDetection[] = [];

  for (const det of rawDetections) {
    const bbox = det.boundingBox;
    if (!bbox || canvasW <= 0 || canvasH <= 0) continue;

    const normBox: NormalizedBox = {
      x: Math.max(0, Math.min(1, cropX0 + (bbox.originX / canvasW) * cropW)),
      y: Math.max(0, Math.min(1, cropY0 + (bbox.originY / canvasH) * cropH)),
      w: Math.max(0, Math.min(1, (bbox.width / canvasW) * cropW)),
      h: Math.max(0, Math.min(1, (bbox.height / canvasH) * cropH)),
    };

    if (!passesPlausibleCandidateGeometry(normBox, vw, vh)) {
      continue;
    }

    if (isExcludedStaticRoomObject(tracker, normBox, nowMs)) {
      continue;
    }

    if (isSuppressedNonElectronicBox(tracker, normBox, nowMs)) {
      continue;
    }

    const centerX = normBox.x + normBox.w / 2;
    const centerY = normBox.y + normBox.h / 2;
    const inActiveForeground =
      centerX >= 0.08 &&
      centerX <= 0.92 &&
      centerY >= 0.14 &&
      centerY <= 1.00;

    for (const cat of det.categories ?? []) {
      const name = (cat.categoryName || "").trim().toLowerCase();
      const score = cat.score ?? 0;

      if (name === "cell phone" && score >= PHONE_MEDIUM_CONFIDENCE_SCORE) {
        validCandidates.push({
          category: "cell phone",
          score,
          pass: currentPass,
          box: normBox,
          kind:
            score >= PHONE_HIGH_CONFIDENCE_SCORE
              ? "high_cell_phone"
              : "medium_cell_phone",
        });
      } else if (
        name === "remote" &&
        score >= PHONE_REMOTE_BACK_MIN_SCORE &&
        inActiveForeground
      ) {
        validCandidates.push({
          category: "remote",
          score,
          pass: currentPass,
          box: normBox,
          kind: "foreground_remote",
        });
      } else if (
        name === "clock" &&
        score >= DEVICE_CLOCK_WATCH_MIN_SCORE &&
        inActiveForeground &&
        normBox.w * normBox.h <= 0.18
      ) {
        // COCO maps smartwatches on wrists to "clock"
        validCandidates.push({
          category: "clock",
          score,
          pass: currentPass,
          box: normBox,
          kind: "foreground_watch_clock",
        });
      } else if (
        (name === "laptop" || name === "tv") &&
        score >= DEVICE_LAPTOP_TV_MIN_SCORE &&
        inActiveForeground
      ) {
        validCandidates.push({
          category: name as "laptop" | "tv",
          score,
          pass: currentPass,
          box: normBox,
          kind: "foreground_screen",
        });
      }
    }
  }

  validCandidates.sort((a, b) => {
    const rank = (k: ElectronicCandidateDetection["kind"]) =>
      k === "high_cell_phone"
        ? 4
        : k === "medium_cell_phone"
          ? 3
          : k === "foreground_watch_clock"
            ? 2
            : 1;
    const diff = rank(b.kind) - rank(a.kind);
    return diff !== 0 ? diff : b.score - a.score;
  });

  const best = validCandidates[0] ?? null;

  if (best) {
    tracker.emptyStreak = 0;
    tracker.candidateStreak += 1;

    if (
      best.category === "cell phone" &&
      best.score >= OFFLINE_FALLBACK_CELL_PHONE_SCORE
    ) {
      tracker.offlineHighCellStreak += 1;
    } else {
      tracker.offlineHighCellStreak = 0;
    }

    // Trigger Stage 2 AI verification immediately on tick 1 for clear cell phone (>= 0.42),
    // or on tick 1-2 for medium cell phone / remote / smartwatch clock / laptop
    const requiredTicksForVerify =
      best.category === "cell phone" && best.score >= 0.42 ? 1 : 2;
    const shouldVerifyWithAi =
      tracker.candidateStreak >= requiredTicksForVerify;

    let verificationFrameBase64: string | null = null;
    let verificationCropBase64: string | null = null;
    if (shouldVerifyWithAi) {
      const imgs = captureVerificationImages(video, tracker, best.box);
      verificationFrameBase64 = imgs.frameBase64;
      verificationCropBase64 = imgs.cropBase64;
    }

    const confidencePercent = Math.round(best.score * 100);
    const shouldOfflineFallbackStrike =
      tracker.offlineHighCellStreak >= OFFLINE_FALLBACK_CONSECUTIVE_TICKS;

    console.debug("[PhoneGuard]", {
      pass: currentPass,
      candidate: {
        category: best.category,
        kind: best.kind,
        score: Number(best.score.toFixed(2)),
      },
      streak: {
        candidateStreak: tracker.candidateStreak,
        offlineHighCellStreak: tracker.offlineHighCellStreak,
        shouldVerifyWithAi,
      },
    });

    return {
      detectedCandidate: true,
      shouldVerifyWithAi,
      verificationTriggerReason: shouldVerifyWithAi ? "active_candidate" : null,
      candidateLabel: best.category,
      candidateBox: best.box,
      score: best.score,
      confidencePercent,
      pass: currentPass,
      verificationFrameBase64,
      verificationCropBase64,
      shouldOfflineFallbackStrike,
      offlineStrikeDescription: `Mobile phone detected in camera view (offline local consensus: ${confidencePercent}%)`,
    };
  }

  // No local candidate on this tick
  tracker.emptyStreak += 1;
  tracker.offlineHighCellStreak = 0;
  if (tracker.emptyStreak >= 2) {
    tracker.candidateStreak = 0;
  }

  // Periodic 25-second Wrist/Handheld Electronic Sweep (catches smartwatches & cameras missed by COCO)
  if (nowMs - tracker.lastWristSweepAtMs >= PERIODIC_WRIST_SWEEP_INTERVAL_MS) {
    tracker.lastWristSweepAtMs = nowMs;
    const motionChanged = hasForegroundWristMotionChanged(video, tracker);
    if (motionChanged) {
      const imgs = captureVerificationImages(video, tracker, {
        x: 0.12,
        y: 0.25,
        w: 0.76,
        h: 0.72,
      });
      if (imgs.frameBase64) {
        return {
          ...emptyResult,
          shouldVerifyWithAi: true,
          verificationTriggerReason: "periodic_wrist_sweep",
          candidateLabel: "periodic_wrist_handheld_sweep",
          candidateBox: { x: 0.12, y: 0.25, w: 0.76, h: 0.72 },
          verificationFrameBase64: imgs.frameBase64,
          verificationCropBase64: imgs.cropBase64,
        };
      }
    }
  }

  return emptyResult;
}

function isHeldUpInForeground(
  detection: Detection,
  videoWidth: number,
  videoHeight: number
): boolean {
  const box = detection.boundingBox;
  if (!box || videoWidth <= 0 || videoHeight <= 0) {
    return false;
  }

  const wRatio = box.width / videoWidth;
  const hRatio = box.height / videoHeight;
  const areaRatio = wRatio * hRatio;
  const topRatio = box.originY / videoHeight;
  const centerX = (box.originX + box.width / 2) / videoWidth;
  const centerY = (box.originY + box.height / 2) / videoHeight;

  return (
    areaRatio >= 0.06 &&
    wRatio >= 0.14 &&
    hRatio >= 0.14 &&
    topRatio < 0.72 &&
    centerX >= 0.1 &&
    centerX <= 0.9 &&
    centerY >= 0.12 &&
    centerY <= 0.82
  );
}

export function evaluateDetectionsForProhibitedDevices(
  detections: Detection[],
  videoWidth: number,
  videoHeight: number,
  minScore: number = DEVICE_SCORE_THRESHOLD
): ObjectScanResult {
  const matched: DetectedProhibitedDevice[] = [];

  for (const det of detections) {
    const primary = det.categories?.[0];
    if (!primary) continue;

    const rawCategory = (primary.categoryName || "").trim().toLowerCase();
    if (primary.score < minScore) {
      continue;
    }

    const directRule = ALWAYS_PROHIBITED_MAP[rawCategory];
    if (directRule) {
      matched.push({
        category: rawCategory,
        label: directRule.label,
        score: primary.score,
        violationType: directRule.violationType,
      });
      continue;
    }

    const screenRule = HELD_UP_SCREEN_DEVICES[rawCategory];
    if (
      screenRule &&
      primary.score >= Math.max(minScore, 0.52) &&
      isHeldUpInForeground(det, videoWidth, videoHeight)
    ) {
      matched.push({
        category: rawCategory,
        label: screenRule.label,
        score: primary.score,
        violationType: screenRule.violationType,
      });
    }
  }

  matched.sort((a, b) => b.score - a.score);

  return {
    flagged: matched[0] ?? null,
    detections: matched,
  };
}

export function createDeviceConsecutiveTracker(): DeviceConsecutiveTracker {
  return {
    consecutiveHits: 0,
    lastDevice: null,
  };
}

export function stepDeviceConsecutiveTracker(
  tracker: DeviceConsecutiveTracker,
  scanResult: ObjectScanResult,
  requiredConsecutive: number = DEVICE_CONSECUTIVE_REQUIRED
): {
  triggered: boolean;
  device: DetectedProhibitedDevice | null;
} {
  if (scanResult.flagged) {
    tracker.consecutiveHits += 1;
    tracker.lastDevice = scanResult.flagged;
    if (tracker.consecutiveHits >= requiredConsecutive) {
      return {
        triggered: true,
        device: tracker.lastDevice,
      };
    }
    return { triggered: false, device: null };
  }

  tracker.consecutiveHits = 0;
  tracker.lastDevice = null;
  return { triggered: false, device: null };
}

async function createDetectorInstance(
  modelUrl: string,
  delegate: "GPU" | "CPU"
): Promise<ObjectDetector> {
  const { FilesetResolver, ObjectDetector } = await import(
    "@mediapipe/tasks-vision"
  );

  let vision;
  try {
    vision = await FilesetResolver.forVisionTasks(PRIMARY_CDN_WASM_DIR);
  } catch {
    vision = await FilesetResolver.forVisionTasks(FALLBACK_CDN_WASM_DIR);
  }

  return ObjectDetector.createFromOptions(vision, {
    baseOptions: {
      modelAssetPath: modelUrl,
      delegate,
    },
    runningMode: "VIDEO",
    scoreThreshold: PHONE_MODEL_SCORE_THRESHOLD,
    categoryAllowlist: ["cell phone", "remote", "laptop", "tv", "clock"],
    maxResults: 8,
  });
}

async function downgradeToEfficientDetLite0(): Promise<void> {
  if (fallbackDowngradeInFlight || activeModelVariant === "lite0") return;
  fallbackDowngradeInFlight = true;
  try {
    let nextDetector: ObjectDetector;
    try {
      nextDetector = await createDetectorInstance(
        EFFICIENTDET_LITE0_MODEL_URL,
        "GPU"
      );
    } catch {
      nextDetector = await createDetectorInstance(
        EFFICIENTDET_LITE0_MODEL_URL,
        "CPU"
      );
    }
    const oldDetector = detectorInstance;
    detectorInstance = nextDetector;
    activeModelVariant = "lite0";
    detectorPromise = Promise.resolve(nextDetector);
    try {
      oldDetector?.close();
    } catch {
      // Ignore old detector disposal error
    }
    console.info(
      "[PhoneGuard] Auto-switched ObjectDetector from efficientdet_lite2 to efficientdet_lite0 for 60fps stability."
    );
  } catch {
    // Keep current detector if downgrade fails
  } finally {
    fallbackDowngradeInFlight = false;
  }
}

/**
 * Device-Aware Model Loading (Part 1.1):
 * - On Mobile (`isMobileBrowser() === true`): Loads lightweight `efficientdet_lite0` directly
 *   (avoiding `lite2` on mobile WebGL to prevent OOM or WebGL context loss) with GPU -> CPU fallback.
 * - On Desktop (`!isMobileBrowser()`): Loads higher-recall `efficientdet_lite2` (float16) on GPU
 *   with automatic fallback to CPU and `efficientdet_lite0`.
 */
export async function loadObjectDetector(
  onProgress?: (msg: string) => void
): Promise<ObjectDetector> {
  if (detectorInstance) return detectorInstance;
  if (detectorPromise) return detectorPromise;

  detectorPromise = (async () => {
    if (typeof window === "undefined") {
      throw new Error("ObjectDetector runs only in a client browser.");
    }

    const mobile = isMobileBrowser();

    try {
      let instance: ObjectDetector;
      if (mobile) {
        onProgress?.("Loading Mobile AI Device Spotter (efficientdet_lite0)...");
        try {
          instance = await createDetectorInstance(
            EFFICIENTDET_LITE0_MODEL_URL,
            "GPU"
          );
          activeModelVariant = "lite0";
        } catch {
          instance = await createDetectorInstance(
            EFFICIENTDET_LITE0_MODEL_URL,
            "CPU"
          );
          activeModelVariant = "lite0";
        }
      } else {
        onProgress?.("Loading AI Device Spotter (efficientdet_lite2)...");
        try {
          instance = await createDetectorInstance(
            EFFICIENTDET_LITE2_MODEL_URL,
            "GPU"
          );
          activeModelVariant = "lite2";
        } catch {
          try {
            instance = await createDetectorInstance(
              EFFICIENTDET_LITE2_MODEL_URL,
              "CPU"
            );
            activeModelVariant = "lite2";
          } catch {
            try {
              instance = await createDetectorInstance(
                EFFICIENTDET_LITE0_MODEL_URL,
                "GPU"
              );
              activeModelVariant = "lite0";
            } catch {
              instance = await createDetectorInstance(
                EFFICIENTDET_LITE0_MODEL_URL,
                "CPU"
              );
              activeModelVariant = "lite0";
            }
          }
        }
      }

      detectorInstance = instance;
      return instance;
    } catch (err) {
      detectorPromise = null;
      throw err;
    }
  })();

  return detectorPromise;
}

export function getActiveObjectDetector(): ObjectDetector | null {
  return detectorInstance;
}

export function closeObjectDetector(): void {
  if (detectorInstance) {
    try {
      detectorInstance.close();
    } catch {
      // Ignore WASM/GL disposal errors
    }
    detectorInstance = null;
  }
  detectorPromise = null;
  activeModelVariant = "lite2";
  fallbackDowngradeInFlight = false;
}

export function detectProhibitedObjects(
  detector: ObjectDetector,
  video: HTMLVideoElement,
  timestampMs: number
): ObjectScanResult {
  if (
    !video ||
    video.readyState < 2 ||
    video.videoWidth === 0 ||
    video.videoHeight === 0
  ) {
    return { flagged: null, detections: [] };
  }

  const result = detector.detectForVideo(video, timestampMs);
  return evaluateDetectionsForProhibitedDevices(
    result.detections ?? [],
    video.videoWidth,
    video.videoHeight,
    DEVICE_SCORE_THRESHOLD
  );
}
