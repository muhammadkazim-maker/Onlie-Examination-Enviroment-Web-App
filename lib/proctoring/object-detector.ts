import type {
  Detection,
  NormalizedLandmark,
  ObjectDetector,
} from "@mediapipe/tasks-vision";
import { isMobileBrowser } from "@/lib/proctoring/media";
import type { ViolationType } from "@/types/exam";

let detectorInstance: ObjectDetector | null = null;
let detectorPromise: Promise<ObjectDetector> | null = null;
let activeModelVariant: "lite2" | "lite0" = "lite0";
let fallbackDowngradeInFlight = false;

const PRIMARY_CDN_WASM_DIR =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/wasm";
const FALLBACK_CDN_WASM_DIR =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm";

const EFFICIENTDET_LITE0_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float16/1/efficientdet_lite0.tflite";

export const DEVICE_SCORE_THRESHOLD = 0.60;
export const DEVICE_SCAN_INTERVAL_MS = 420;
export const DEVICE_CONSECUTIVE_REQUIRED = 2;

// Staggered 60fps-Safe Sub-1-Second Electronic-Device & Earbud Guard Constants
export const PHONE_SCAN_INTERVAL_MS = 420; // Fast 420ms local efficientdet_lite0 scan cadence for <= 1s violation trigger
export const PHONE_SLOW_SCAN_INTERVAL_MS = 650; // Auto-throttle to 650ms if any single ObjectDetector call takes > 35ms
export const PHONE_SLOW_INFERENCE_THRESHOLD_MS = 35;
export const PHONE_STAGGER_OFFSET_MS = 175;
export const PHONE_MODEL_SCORE_THRESHOLD = 0.20; // Model-level threshold (0.20) so front/back/side phones, earbuds, smartwatches, and gadgets are caught
export const PHONE_INSTANT_LOCAL_STRIKE_SCORE = 0.88; // Path A: ultra-high confidence local phone strike threshold (>= 0.88)
export const PHONE_INSTANT_LOCAL_CONSECUTIVE_TICKS = 2;
export const PHONE_HIGH_CONFIDENCE_SCORE = 0.60;
export const PHONE_MEDIUM_CONFIDENCE_SCORE = 0.20; // cell phone >= 0.20 -> immediate AI vision verification
export const PHONE_REMOTE_BACK_MIN_SCORE = 0.22; // remote >= 0.22 (phone backsides & side profiles frequently trigger COCO 'remote')
export const DEVICE_CLOCK_WATCH_MIN_SCORE = 0.22; // clock >= 0.22 (COCO maps smartwatches to 'clock')
export const DEVICE_LAPTOP_TV_MIN_SCORE = 0.26; // laptop/tv >= 0.26 inside foreground
export const DEVICE_AUX_CANDIDATE_MIN_SCORE = 0.24; // book/mouse/keyboard >= 0.24 inside hand/chest zone (angled/side phones & tablets)
export const DEVICE_HIGH_CONFIDENCE_THRESHOLD = 0.88; // Immediate 1-frame violation trigger if AI confidence >= 0.88
export const DEVICE_MODERATE_CONFIDENCE_THRESHOLD = 0.72; // Moderate confidence (0.72-0.87) requires 2 consecutive positive frames (~800-1000ms)
export const OFFLINE_FALLBACK_CELL_PHONE_SCORE = 0.88; // Offline fallback threshold if verify API unreachable
export const OFFLINE_FALLBACK_CONSECUTIVE_TICKS = 2;
export const INITIAL_EARBUD_SWEEP_DELAY_MS = 1_500; // Channel C1: Automatic initial earbud & hidden-device sweep 1.5s after exam start
export const PERIODIC_HIDDEN_DEVICE_SWEEP_MS = 4_500; // Channel C2: Automatic sweep every 4.5s while student is visible
export const FOREGROUND_MOTION_SURGE_THRESHOLD = 0.022; // Channel B: Foreground chest/hand/ear motion surge threshold
export const FOREGROUND_MOTION_SETTLE_MS = 160; // Channel B: Fast 160ms settle window after motion surge for <= 1s response
export const DEVICE_VERIFY_COOLDOWN_MS = 380; // Fast 380ms minimum cooldown between /api/proctoring/verify-device calls (enables 2-frame ~840ms confirmation)
export const NON_ELECTRONIC_SUPPRESS_DURATION_MS = 8_000; // 8-second suppression for AI-rejected stationary non-electronic boxes (IoU >= 0.75)
export const STATIC_OUTER_BG_EXCLUDE_MS = 20_000; // Only ignore outer-edge static background items motionless (IoU >= 0.85) for > 20s
export const PHONE_CONSECUTIVE_REQUIRED = 1;
export const PHONE_STRIKE_COOLDOWN_MS = 10_000; // 10-second post-violation cooldown between electronic device strikes
export const PHONE_MAX_INFERENCE_MS = 180; // Auto-downgrade lite2 -> lite0 if frame inference exceeds 180ms
export const PHONE_CANVAS_MAX_DIM = 384; // Dynamic aspect-ratio offscreen canvas capped at 384px longest edge
export const COMPOSITE_CANVAS_WIDTH = 512; // Compact 512x384 4-panel multi-view composite canvas (~22-32 KB JPEG)
export const COMPOSITE_CANVAS_HEIGHT = 384;

export type LocalCandidateCategory =
  | "cell phone"
  | "remote"
  | "clock"
  | "laptop"
  | "tv"
  | "book"
  | "mouse"
  | "keyboard";

export type DeviceTriggerChannel =
  | "channel_a_detector"
  | "channel_b_motion"
  | "channel_c_sweep"
  | "channel_d_followup";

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
  aspectRatio: number;
  inActiveForeground: boolean;
  kind:
    | "high_cell_phone"
    | "medium_cell_phone"
    | "foreground_remote"
    | "foreground_watch_clock"
    | "foreground_screen"
    | "foreground_aux_gadget";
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
  compositeCanvas: HTMLCanvasElement | null;
  motionCanvas: HTMLCanvasElement | null;
  candidateStreak: number;
  instantLocalPhoneStreak: number;
  offlineHighCellStreak: number;
  moderateConfirmStreak: number;
  lastModerateConfirmAtMs: number;
  pendingFollowupBox: NormalizedBox | null;
  emptyStreak: number;
  stationaryTracks: StationaryTrackEntry[];
  suppressedBoxes: SuppressedBoxEntry[];
  initialEarbudSweepDone: boolean;
  lastPeriodicSweepAtMs: number;
  lastForegroundLumaGrid: Float32Array | null;
  motionSurgeStartedAtMs: number | null;
  lastMotionTriggeredAtMs: number;
  activeMotionBox: NormalizedBox | null;
}

export interface Stage1DeviceCandidateResult {
  detectedCandidate: boolean;
  shouldInstantLocalPhoneStrike: boolean;
  instantLocalStrikeDescription: string;
  shouldVerifyWithAi: boolean;
  verificationTriggerReason: DeviceTriggerChannel | null;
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

// Ear landmarks in MediaPipe 478-point FaceMesh:
// Image-left ear (anatomical right ear of user facing camera): 234, 127, 93, 132
// Image-right ear (anatomical left ear of user facing camera): 454, 356, 323, 361
const LEFT_EAR_LANDMARK_INDICES = [234, 127, 93, 132, 58, 172];
const RIGHT_EAR_LANDMARK_INDICES = [454, 356, 323, 361, 288, 397];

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

function isOuterBackgroundZone(box: NormalizedBox): boolean {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  return cx < 0.12 || cx > 0.88 || cy < 0.16;
}

function computeBoxAspectRatio(
  box: NormalizedBox,
  frameWidth: number,
  frameHeight: number
): number {
  const pixelW = box.w * Math.max(1, frameWidth);
  const pixelH = box.h * Math.max(1, frameHeight);
  if (pixelH <= 1 || pixelW <= 1) return 0;
  return pixelW / pixelH;
}

function passesPlausibleCandidateGeometry(
  box: NormalizedBox,
  frameWidth: number,
  frameHeight: number
): boolean {
  const areaRatio = box.w * box.h;
  if (areaRatio < 0.0025 || areaRatio > 0.70) {
    return false;
  }
  const aspectRatio = computeBoxAspectRatio(box, frameWidth, frameHeight);
  return aspectRatio >= 0.20 && aspectRatio <= 4.2;
}

/**
 * Never blocks foreground hand/chest/face regions.
 * ONLY ignores an object as a static background item if it sits completely motionless
 * (IoU >= 0.85) in the outer background edge for > 20 seconds.
 */
function isExcludedStaticRoomObject(
  tracker: PhoneGuardTracker,
  box: NormalizedBox,
  nowMs: number
): boolean {
  if (!isOuterBackgroundZone(box)) {
    return false;
  }

  tracker.stationaryTracks = tracker.stationaryTracks.filter(
    (t) => nowMs - t.lastSeenAt <= 25_000
  );

  for (const track of tracker.stationaryTracks) {
    const iou = computeNormalizedBoxIoU(track.box, box);
    if (iou >= 0.85) {
      track.lastSeenAt = nowMs;
      track.hits += 1;
      track.box = {
        x: track.box.x * 0.8 + box.x * 0.2,
        y: track.box.y * 0.8 + box.y * 0.2,
        w: track.box.w * 0.8 + box.w * 0.2,
        h: track.box.h * 0.8 + box.h * 0.2,
      };

      if (nowMs - track.firstSeenAt > STATIC_OUTER_BG_EXCLUDE_MS) {
        track.isStaticExcluded = true;
        return true;
      }
      return false;
    }
  }

  tracker.stationaryTracks.push({
    box,
    firstSeenAt: nowMs,
    lastSeenAt: nowMs,
    hits: 1,
    isStaticExcluded: false,
  });

  return false;
}

function isSuppressedNonElectronicBox(
  tracker: PhoneGuardTracker,
  box: NormalizedBox,
  nowMs: number
): boolean {
  tracker.suppressedBoxes = tracker.suppressedBoxes.filter(
    (s) => s.expiresAt > nowMs
  );
  for (const entry of tracker.suppressedBoxes) {
    if (computeNormalizedBoxIoU(entry.box, box) >= 0.75) {
      return true;
    }
  }
  return false;
}

export function suppressNonElectronicBox(
  tracker: PhoneGuardTracker | null,
  box: NormalizedBox | null,
  itemLabel: string,
  nowMs: number = Date.now()
): void {
  if (!tracker) return;
  tracker.candidateStreak = 0;
  tracker.instantLocalPhoneStreak = 0;
  tracker.offlineHighCellStreak = 0;
  tracker.moderateConfirmStreak = 0;
  tracker.pendingFollowupBox = null;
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
  tracker.instantLocalPhoneStreak = 0;
  tracker.offlineHighCellStreak = 0;
  tracker.moderateConfirmStreak = 0;
  tracker.pendingFollowupBox = null;
}

export function createPhoneGuardTracker(): PhoneGuardTracker {
  let canvas: HTMLCanvasElement | null = null;
  let compositeCanvas: HTMLCanvasElement | null = null;
  let motionCanvas: HTMLCanvasElement | null = null;
  if (typeof document !== "undefined") {
    canvas = document.createElement("canvas");
    canvas.width = PHONE_CANVAS_MAX_DIM;
    canvas.height = 288;
    canvas.getContext("2d", { willReadFrequently: true });

    compositeCanvas = document.createElement("canvas");
    compositeCanvas.width = COMPOSITE_CANVAS_WIDTH;
    compositeCanvas.height = COMPOSITE_CANVAS_HEIGHT;
    compositeCanvas.getContext("2d", { willReadFrequently: true });

    motionCanvas = document.createElement("canvas");
    motionCanvas.width = 32;
    motionCanvas.height = 24;
    motionCanvas.getContext("2d", { willReadFrequently: true });
  }
  const now = Date.now();
  return {
    startedAtMs: now,
    tickCount: 0,
    canvas,
    compositeCanvas,
    motionCanvas,
    candidateStreak: 0,
    instantLocalPhoneStreak: 0,
    offlineHighCellStreak: 0,
    moderateConfirmStreak: 0,
    lastModerateConfirmAtMs: 0,
    pendingFollowupBox: null,
    emptyStreak: 0,
    stationaryTracks: [],
    suppressedBoxes: [],
    initialEarbudSweepDone: false,
    lastPeriodicSweepAtMs: now,
    lastForegroundLumaGrid: null,
    motionSurgeStartedAtMs: null,
    lastMotionTriggeredAtMs: 0,
    activeMotionBox: null,
  };
}

export function disposePhoneGuardTracker(
  tracker: PhoneGuardTracker | null
): void {
  if (!tracker) return;
  for (const c of [
    tracker.canvas,
    tracker.compositeCanvas,
    tracker.motionCanvas,
  ]) {
    if (c) {
      c.width = 0;
      c.height = 0;
    }
  }
  tracker.canvas = null;
  tracker.compositeCanvas = null;
  tracker.motionCanvas = null;
  tracker.stationaryTracks = [];
  tracker.suppressedBoxes = [];
  tracker.lastForegroundLumaGrid = null;
  tracker.activeMotionBox = null;
  tracker.pendingFollowupBox = null;
}

/**
 * Channel B: Foreground Hand/Object/Head-Side Motion & Settle Detector.
 * Computes frame-to-frame motion on a 32x24 grid across the foreground torso, hand,
 * and left/right head-side region (x: 0.06..0.94, y: 0.16..0.98).
 * When a motion surge (meanAbsDiff >= 0.030) occurs and then settles for ~400ms,
 * returns true along with a tight bounding box around the active motion zone.
 */
function evaluateForegroundMotionChannel(
  video: HTMLVideoElement,
  tracker: PhoneGuardTracker,
  nowMs: number
): { shouldTriggerMotionChannel: boolean; motionBox: NormalizedBox | null } {
  const mCanvas = tracker.motionCanvas;
  if (!mCanvas) {
    return { shouldTriggerMotionChannel: false, motionBox: null };
  }
  const ctx = mCanvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    return { shouldTriggerMotionChannel: false, motionBox: null };
  }

  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const gridW = 32;
  const gridH = 24;
  if (mCanvas.width !== gridW) mCanvas.width = gridW;
  if (mCanvas.height !== gridH) mCanvas.height = gridH;

  const roiX = 0.06;
  const roiY = 0.16;
  const roiW = 0.88;
  const roiH = 0.82;

  ctx.drawImage(
    video,
    Math.round(vw * roiX),
    Math.round(vh * roiY),
    Math.round(vw * roiW),
    Math.round(vh * roiH),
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
    return { shouldTriggerMotionChannel: false, motionBox: null };
  }

  let diffSum = 0;
  let minCellX = gridW;
  let maxCellX = 0;
  let minCellY = gridH;
  let maxCellY = 0;
  let activeCells = 0;

  for (let gy = 0; gy < gridH; gy += 1) {
    for (let gx = 0; gx < gridW; gx += 1) {
      const idx = gy * gridW + gx;
      const cellDiff = Math.abs(currentLuma[idx] - prevLuma[idx]);
      diffSum += cellDiff;
      if (cellDiff >= 0.055) {
        activeCells += 1;
        if (gx < minCellX) minCellX = gx;
        if (gx > maxCellX) maxCellX = gx;
        if (gy < minCellY) minCellY = gy;
        if (gy > maxCellY) maxCellY = gy;
      }
    }
  }

  const meanAbsDiff = diffSum / currentLuma.length;

  if (meanAbsDiff >= FOREGROUND_MOTION_SURGE_THRESHOLD && activeCells >= 5) {
    if (tracker.motionSurgeStartedAtMs === null) {
      tracker.motionSurgeStartedAtMs = nowMs;
    }
    const normX = roiX + (minCellX / gridW) * roiW;
    const normY = roiY + (minCellY / gridH) * roiH;
    const normW = Math.max(0.22, ((maxCellX - minCellX + 1) / gridW) * roiW);
    const normH = Math.max(0.22, ((maxCellY - minCellY + 1) / gridH) * roiH);
    tracker.activeMotionBox = {
      x: Math.max(0, Math.min(0.78, normX)),
      y: Math.max(0.15, Math.min(0.78, normY)),
      w: Math.min(1 - Math.max(0, Math.min(0.78, normX)), normW),
      h: Math.min(1 - Math.max(0.15, Math.min(0.78, normY)), normH),
    };
  }

  const strongImmediateMotion =
    meanAbsDiff >= 0.036 &&
    activeCells >= 10 &&
    nowMs - tracker.lastMotionTriggeredAtMs >= DEVICE_VERIFY_COOLDOWN_MS;

  // Trigger immediately on strong hand/object appearance or after fast 160ms settle window
  if (
    strongImmediateMotion ||
    (tracker.motionSurgeStartedAtMs !== null &&
      nowMs - tracker.motionSurgeStartedAtMs >= FOREGROUND_MOTION_SETTLE_MS &&
      nowMs - tracker.lastMotionTriggeredAtMs >= DEVICE_VERIFY_COOLDOWN_MS)
  ) {
    tracker.motionSurgeStartedAtMs = null;
    tracker.lastMotionTriggeredAtMs = nowMs;
    const box = tracker.activeMotionBox ?? {
      x: 0.16,
      y: 0.35,
      w: 0.68,
      h: 0.60,
    };
    return {
      shouldTriggerMotionChannel: true,
      motionBox: box,
    };
  }

  // Expire stale motion surge after 3 seconds if not triggered
  if (
    tracker.motionSurgeStartedAtMs !== null &&
    nowMs - tracker.motionSurgeStartedAtMs > 3000
  ) {
    tracker.motionSurgeStartedAtMs = null;
  }

  return { shouldTriggerMotionChannel: false, motionBox: null };
}

/**
 * Computes a 2.5x–3x zoomed normalized crop box around an ear using live FaceLandmarker landmarks,
 * with generous padding around the ear canal, tragus, lobe, and upper neck so wireless earbuds/AirPods
 * and wired earphones are captured in crisp detail.
 */
function computeEarCropBoxFromLandmarks(
  landmarks: NormalizedLandmark[] | null | undefined,
  side: "left" | "right"
): NormalizedBox {
  const indices =
    side === "left" ? LEFT_EAR_LANDMARK_INDICES : RIGHT_EAR_LANDMARK_INDICES;

  if (landmarks && landmarks.length >= 460) {
    let minX = 1;
    let maxX = 0;
    let minY = 1;
    let maxY = 0;
    let validCount = 0;

    for (const idx of indices) {
      const pt = landmarks[idx];
      if (pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
        validCount += 1;
        if (pt.x < minX) minX = pt.x;
        if (pt.x > maxX) maxX = pt.x;
        if (pt.y < minY) minY = pt.y;
        if (pt.y > maxY) maxY = pt.y;
      }
    }

    if (validCount >= 3) {
      // Calculate face width from cheek-to-cheek (234 to 454) to scale ear crop proportionally (2.5x-3x zoom)
      const leftCheek = landmarks[234];
      const rightCheek = landmarks[454];
      const faceSpanX =
        leftCheek && rightCheek
          ? Math.max(0.14, Math.abs(rightCheek.x - leftCheek.x))
          : 0.24;

      const centerX = (minX + maxX) / 2;
      const centerY = (minY + maxY) / 2;
      // Offset outward slightly from temple/cheek landmarks to center directly over the ear pinna & lobe
      const outwardShiftX =
        side === "left" ? -faceSpanX * 0.14 : faceSpanX * 0.14;
      const downwardShiftY = faceSpanX * 0.06; // Include earlobe & upper neck for earbud stems/wires

      const cropW = Math.max(0.14, Math.min(0.28, faceSpanX * 0.72));
      const cropH = Math.max(0.14, Math.min(0.28, cropW * 0.85));

      const x = Math.max(
        0,
        Math.min(1 - cropW, centerX + outwardShiftX - cropW / 2)
      );
      const y = Math.max(
        0,
        Math.min(1 - cropH, centerY + downwardShiftY - cropH / 2)
      );

      return { x, y, w: cropW, h: cropH };
    }
  }

  // Fallback anatomical ear regions when landmarks are temporarily unavailable
  return side === "left"
    ? { x: 0.24, y: 0.24, w: 0.20, h: 0.22 }
    : { x: 0.56, y: 0.24, w: 0.20, h: 0.22 };
}

function drawPanelBadge(
  ctx: CanvasRenderingContext2D,
  label: string,
  x: number,
  y: number
): void {
  ctx.save();
  ctx.font = "bold 11px sans-serif";
  const textWidth = ctx.measureText(label).width;
  ctx.fillStyle = "rgba(2, 6, 23, 0.78)";
  ctx.fillRect(x + 4, y + 4, textWidth + 10, 18);
  ctx.fillStyle = "#f8fafc";
  ctx.fillText(label, x + 9, y + 17);
  ctx.restore();
}

/**
 * Part 1.1: Builds a compact 512x384 4-Panel Composite JPEG (quality 0.68, ~22-32 KB)
 * right before calling `/api/proctoring/verify-device`:
 * - Left Panel (352x384): Main webcam frame with subtle contrast/brightness boost, labeled "MAIN"
 * - Top-Right (160x128): Zoomed crop of the LEFT EAR, labeled "LEFT EAR"
 * - Middle-Right (160x128): Zoomed crop of the RIGHT EAR, labeled "RIGHT EAR"
 * - Bottom-Right (160x128): Tightly zoomed crop (+25% padding) around candidate box / hand / chest, labeled "OBJECT/HAND"
 */
export function buildMultiViewCompositeSnapshot(
  video: HTMLVideoElement,
  tracker: PhoneGuardTracker,
  primaryLandmarks: NormalizedLandmark[] | null | undefined,
  candidateBox: NormalizedBox | null
): string | null {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (vw <= 0 || vh <= 0) return null;

  if (!tracker.compositeCanvas && typeof document !== "undefined") {
    tracker.compositeCanvas = document.createElement("canvas");
  }
  const canvas = tracker.compositeCanvas;
  if (!canvas) return null;

  if (canvas.width !== COMPOSITE_CANVAS_WIDTH) {
    canvas.width = COMPOSITE_CANVAS_WIDTH;
  }
  if (canvas.height !== COMPOSITE_CANVAS_HEIGHT) {
    canvas.height = COMPOSITE_CANVAS_HEIGHT;
  }

  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  const mainW = 352;
  const sideW = 160;
  const sideH = 128;

  ctx.save();
  ctx.fillStyle = "#020617";
  ctx.fillRect(0, 0, COMPOSITE_CANVAS_WIDTH, COMPOSITE_CANVAS_HEIGHT);

  // 1. Left Panel (352x384): Main Webcam Frame
  ctx.save();
  ctx.filter = "contrast(1.12) brightness(1.05)";
  ctx.drawImage(video, 0, 0, vw, vh, 0, 0, mainW, COMPOSITE_CANVAS_HEIGHT);
  ctx.restore();
  drawPanelBadge(ctx, "MAIN", 0, 0);

  // 2. Top-Right Panel (160x128): Zoomed LEFT EAR crop
  const leftEarBox = computeEarCropBoxFromLandmarks(primaryLandmarks, "left");
  ctx.save();
  ctx.filter = "contrast(1.14) brightness(1.06)";
  ctx.drawImage(
    video,
    Math.round(leftEarBox.x * vw),
    Math.round(leftEarBox.y * vh),
    Math.max(16, Math.round(leftEarBox.w * vw)),
    Math.max(16, Math.round(leftEarBox.h * vh)),
    mainW,
    0,
    sideW,
    sideH
  );
  ctx.restore();
  drawPanelBadge(ctx, "LEFT EAR", mainW, 0);

  // 3. Middle-Right Panel (160x128): Zoomed RIGHT EAR crop
  const rightEarBox = computeEarCropBoxFromLandmarks(primaryLandmarks, "right");
  ctx.save();
  ctx.filter = "contrast(1.14) brightness(1.06)";
  ctx.drawImage(
    video,
    Math.round(rightEarBox.x * vw),
    Math.round(rightEarBox.y * vh),
    Math.max(16, Math.round(rightEarBox.w * vw)),
    Math.max(16, Math.round(rightEarBox.h * vh)),
    mainW,
    sideH,
    sideW,
    sideH
  );
  ctx.restore();
  drawPanelBadge(ctx, "RIGHT EAR", mainW, sideH);

  // 4. Bottom-Right Panel (160x128): Tightly zoomed OBJECT/HAND crop (+25% padding)
  const targetBox = candidateBox ??
    tracker.activeMotionBox ?? {
      x: 0.18,
      y: 0.36,
      w: 0.64,
      h: 0.58,
    };
  const padW = targetBox.w * 0.25;
  const padH = targetBox.h * 0.25;
  const objX0 = Math.max(0, targetBox.x - padW / 2);
  const objY0 = Math.max(0, targetBox.y - padH / 2);
  const objX1 = Math.min(1, targetBox.x + targetBox.w + padW / 2);
  const objY1 = Math.min(1, targetBox.y + targetBox.h + padH / 2);

  ctx.save();
  ctx.filter = "contrast(1.15) brightness(1.06)";
  ctx.drawImage(
    video,
    Math.round(objX0 * vw),
    Math.round(objY0 * vh),
    Math.max(16, Math.round((objX1 - objX0) * vw)),
    Math.max(16, Math.round((objY1 - objY0) * vh)),
    mainW,
    sideH * 2,
    sideW,
    sideH
  );
  ctx.restore();
  drawPanelBadge(ctx, "OBJECT/HAND", mainW, sideH * 2);

  // Divider lines between panels
  ctx.strokeStyle = "rgba(148, 163, 184, 0.45)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(mainW, 0);
  ctx.lineTo(mainW, COMPOSITE_CANVAS_HEIGHT);
  ctx.moveTo(mainW, sideH);
  ctx.lineTo(COMPOSITE_CANVAS_WIDTH, sideH);
  ctx.moveTo(mainW, sideH * 2);
  ctx.lineTo(COMPOSITE_CANVAS_WIDTH, sideH * 2);
  ctx.stroke();

  ctx.restore();

  try {
    return canvas.toDataURL("image/jpeg", 0.68);
  } catch {
    return null;
  }
}

/**
 * Sub-1-Second Electronic Device Pre-Check & Multi-View Verification Engine:
 * - Runs every 420ms via local efficientdet_lite0 + foreground motion + automatic earbud/device sweeps.
 * - Routes all candidates to fast Gemini vision verification (/api/proctoring/verify-device) so non-electronic
 *   objects (cups, mugs, pens, pencils, notebooks, wallets) NEVER trigger false positives.
 * - Supports Channel D immediate next-tick follow-up frame when Frame 1 returns moderate confidence (0.72-0.87).
 */
export function evaluateStage1ElectronicCandidateFrame(
  detector: ObjectDetector,
  video: HTMLVideoElement,
  tracker: PhoneGuardTracker,
  timestampMs: number,
  nowMs: number = Date.now(),
  primaryLandmarks?: NormalizedLandmark[] | null,
  studentVisible: boolean = true
): Stage1DeviceCandidateResult {
  const currentPass: "full_frame" | "hand_zone_crop" =
    tracker.tickCount % 2 === 0 ? "full_frame" : "hand_zone_crop";

  const emptyResult: Stage1DeviceCandidateResult = {
    detectedCandidate: false,
    shouldInstantLocalPhoneStrike: false,
    instantLocalStrikeDescription: "",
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

  // CHANNEL D: Immediate Consecutive-Frame Follow-Up when previous AI frame returned moderate confidence (0.72..0.87)
  if (
    tracker.pendingFollowupBox &&
    nowMs - tracker.lastModerateConfirmAtMs <= 2200
  ) {
    const followupBox = tracker.pendingFollowupBox;
    tracker.pendingFollowupBox = null;
    const compositeBase64 = buildMultiViewCompositeSnapshot(
      video,
      tracker,
      primaryLandmarks,
      followupBox
    );
    if (compositeBase64) {
      return {
        ...emptyResult,
        detectedCandidate: true,
        shouldVerifyWithAi: true,
        verificationTriggerReason: "channel_d_followup",
        candidateLabel: "consecutive_frame_confirmation",
        candidateBox: followupBox,
        verificationFrameBase64: compositeBase64,
      };
    }
  } else if (tracker.pendingFollowupBox) {
    tracker.pendingFollowupBox = null;
    tracker.moderateConfirmStreak = 0;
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

  const cropX0 = isEvenTick ? 0 : 0.08;
  const cropY0 = isEvenTick ? 0 : 0.18;
  const cropW = isEvenTick ? 1.0 : 0.84;
  const cropH = isEvenTick ? 1.0 : 0.82;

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
      ctx.filter = isEvenTick ? "none" : "contrast(1.18) brightness(1.06)";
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

  // Always update Channel B foreground motion state on each scan tick
  const motionEval = evaluateForegroundMotionChannel(video, tracker, nowMs);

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

    const aspectRatio = computeBoxAspectRatio(normBox, vw, vh);
    const centerX = normBox.x + normBox.w / 2;
    const centerY = normBox.y + normBox.h / 2;
    const inActiveForeground =
      centerX >= 0.06 &&
      centerX <= 0.94 &&
      centerY >= 0.10 &&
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
          aspectRatio,
          inActiveForeground,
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
          aspectRatio,
          inActiveForeground,
          kind: "foreground_remote",
        });
      } else if (
        name === "clock" &&
        score >= DEVICE_CLOCK_WATCH_MIN_SCORE &&
        inActiveForeground &&
        normBox.w * normBox.h <= 0.22
      ) {
        validCandidates.push({
          category: "clock",
          score,
          pass: currentPass,
          box: normBox,
          aspectRatio,
          inActiveForeground,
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
          aspectRatio,
          inActiveForeground,
          kind: "foreground_screen",
        });
      } else if (
        (name === "book" || name === "mouse" || name === "keyboard") &&
        score >= DEVICE_AUX_CANDIDATE_MIN_SCORE &&
        inActiveForeground &&
        normBox.w * normBox.h <= 0.35
      ) {
        validCandidates.push({
          category: name as "book" | "mouse" | "keyboard",
          score,
          pass: currentPass,
          box: normBox,
          aspectRatio,
          inActiveForeground,
          kind: "foreground_aux_gadget",
        });
      }
    }
  }

  validCandidates.sort((a, b) => {
    const rank = (k: ElectronicCandidateDetection["kind"]) =>
      k === "high_cell_phone"
        ? 5
        : k === "medium_cell_phone"
          ? 4
          : k === "foreground_remote"
            ? 3
            : k === "foreground_watch_clock"
              ? 2
              : 1;
    const diff = rank(b.kind) - rank(a.kind);
    return diff !== 0 ? diff : b.score - a.score;
  });

  const best = validCandidates[0] ?? null;

  // CHANNEL A: Fast Local ObjectDetector Candidate -> Always verify via Gemini Vision for zero false positives
  if (best) {
    tracker.emptyStreak = 0;
    tracker.candidateStreak += 1;

    if (
      best.category === "cell phone" &&
      best.score >= OFFLINE_FALLBACK_CELL_PHONE_SCORE &&
      best.inActiveForeground &&
      best.aspectRatio >= 0.28 &&
      best.aspectRatio <= 3.2
    ) {
      tracker.offlineHighCellStreak += 1;
    } else {
      tracker.offlineHighCellStreak = 0;
    }
    tracker.instantLocalPhoneStreak = 0;

    const confidencePercent = Math.round(best.score * 100);
    const shouldOfflineFallbackStrike =
      tracker.offlineHighCellStreak >= OFFLINE_FALLBACK_CONSECUTIVE_TICKS;

    const compositeBase64 = buildMultiViewCompositeSnapshot(
      video,
      tracker,
      primaryLandmarks,
      best.box
    );

    return {
      detectedCandidate: true,
      shouldInstantLocalPhoneStrike: false,
      instantLocalStrikeDescription: `Mobile phone detected in active view (${confidencePercent}% local confidence)`,
      shouldVerifyWithAi: Boolean(compositeBase64),
      verificationTriggerReason: "channel_a_detector",
      candidateLabel: best.category,
      candidateBox: best.box,
      score: best.score,
      confidencePercent,
      pass: currentPass,
      verificationFrameBase64: compositeBase64,
      verificationCropBase64: null,
      shouldOfflineFallbackStrike,
      offlineStrikeDescription: `Mobile phone detected in camera view (offline local consensus: ${confidencePercent}%)`,
    };
  }

  // No local ObjectDetector candidate on this tick
  tracker.emptyStreak += 1;
  tracker.instantLocalPhoneStreak = 0;
  tracker.offlineHighCellStreak = 0;
  if (tracker.emptyStreak >= 2) {
    tracker.candidateStreak = 0;
  }

  // CHANNEL C1: Initial Earbud & Hidden-Device Sweep 1.5 seconds after exam start
  if (
    !tracker.initialEarbudSweepDone &&
    studentVisible &&
    nowMs - tracker.startedAtMs >= INITIAL_EARBUD_SWEEP_DELAY_MS
  ) {
    tracker.initialEarbudSweepDone = true;
    tracker.lastPeriodicSweepAtMs = nowMs;
    const defaultBox: NormalizedBox = { x: 0.16, y: 0.28, w: 0.68, h: 0.64 };
    const compositeBase64 = buildMultiViewCompositeSnapshot(
      video,
      tracker,
      primaryLandmarks,
      defaultBox
    );
    if (compositeBase64) {
      return {
        ...emptyResult,
        shouldVerifyWithAi: true,
        verificationTriggerReason: "channel_c_sweep",
        candidateLabel: "initial_earbud_and_device_sweep",
        candidateBox: defaultBox,
        verificationFrameBase64: compositeBase64,
      };
    }
  }

  // CHANNEL B: Foreground Hand/Object/Ear Motion settled (160ms after motion surge or immediate strong surge)
  if (motionEval.shouldTriggerMotionChannel && motionEval.motionBox) {
    if (!isSuppressedNonElectronicBox(tracker, motionEval.motionBox, nowMs)) {
      const compositeBase64 = buildMultiViewCompositeSnapshot(
        video,
        tracker,
        primaryLandmarks,
        motionEval.motionBox
      );
      if (compositeBase64) {
        return {
          ...emptyResult,
          shouldVerifyWithAi: true,
          verificationTriggerReason: "channel_b_motion",
          candidateLabel: "foreground_hand_or_head_motion",
          candidateBox: motionEval.motionBox,
          verificationFrameBase64: compositeBase64,
        };
      }
    }
  }

  // CHANNEL C2: Periodic 4.5-second Earbud & Hidden-Device Sweep while student is visible
  if (
    studentVisible &&
    nowMs - tracker.lastPeriodicSweepAtMs >= PERIODIC_HIDDEN_DEVICE_SWEEP_MS
  ) {
    tracker.lastPeriodicSweepAtMs = nowMs;
    const sweepBox: NormalizedBox = tracker.activeMotionBox ?? {
      x: 0.16,
      y: 0.30,
      w: 0.68,
      h: 0.62,
    };
    const compositeBase64 = buildMultiViewCompositeSnapshot(
      video,
      tracker,
      primaryLandmarks,
      sweepBox
    );
    if (compositeBase64) {
      return {
        ...emptyResult,
        shouldVerifyWithAi: true,
        verificationTriggerReason: "channel_c_sweep",
        candidateLabel: "periodic_earbud_and_device_sweep",
        candidateBox: sweepBox,
        verificationFrameBase64: compositeBase64,
      };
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
    categoryAllowlist: [
      "cell phone",
      "remote",
      "clock",
      "laptop",
      "tv",
      "book",
      "mouse",
      "keyboard",
    ],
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
      onProgress?.(
        mobile
          ? "Loading Mobile AI Device Spotter (efficientdet_lite0)..."
          : "Loading Fast AI Device Spotter (efficientdet_lite0)..."
      );
      let instance: ObjectDetector;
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
  activeModelVariant = "lite0";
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
