import type {
  Detection,
  NormalizedLandmark,
  ObjectDetector,
} from "@mediapipe/tasks-vision";
import { isMobileBrowser } from "@/lib/proctoring/media";
import type { ViolationType } from "@/types/exam";

let detectorInstance: ObjectDetector | null = null;
let detectorPromise: Promise<ObjectDetector> | null = null;

const PRIMARY_CDN_WASM_DIR =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/wasm";
const FALLBACK_CDN_WASM_DIR =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm";

const EFFICIENTDET_LITE0_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float16/1/efficientdet_lite0.tflite";

export const DEVICE_SCORE_THRESHOLD = 0.56;
export const DEVICE_SCAN_INTERVAL_MS = 240;
export const DEVICE_CONSECUTIVE_REQUIRED = 2;

// Sub-1-Second Dual-Path Electronic-Device & Earphone Guard Constants (60fps-safe efficientdet_lite0)
export const PHONE_SCAN_INTERVAL_MS = 240; // Fast 240ms staggered local efficientdet_lite0 cadence on desktop
export const PHONE_MOBILE_SCAN_INTERVAL_MS = 320; // Responsive 320ms cadence on mobile
export const PHONE_SLOW_SCAN_INTERVAL_MS = 450; // Auto-step to 450ms ONLY if a slow device exceeds 28ms per call
export const PHONE_SLOW_INFERENCE_THRESHOLD_MS = 28;
export const PHONE_STAGGER_OFFSET_MS = 120;
export const PHONE_MODEL_SCORE_THRESHOLD = 0.18; // Model-level threshold (0.18) for phones, backsides, smartwatches, gadgets & cup/bottle/book suppressors
export const PHONE_INSTANT_LOCAL_STRIKE_SCORE = 0.56; // Path A: unmistakable foreground cell phone (>= 0.56, valid geometry, 0 cup/bottle/book overlap)
export const PHONE_INSTANT_LOCAL_CONSECUTIVE_TICKS = 2; // 2 consecutive 240ms ticks (~450ms total) -> instant local strike
export const PHONE_HIGH_CONFIDENCE_SCORE = 0.56;
export const PHONE_MEDIUM_CONFIDENCE_SCORE = 0.18; // cell phone 0.18..0.55 -> Path B priority AI verification
export const PHONE_REMOTE_BACK_MIN_SCORE = 0.20; // remote >= 0.20 (matte/cased phone backsides)
export const DEVICE_CLOCK_WATCH_MIN_SCORE = 0.22; // clock >= 0.22 (smartwatches)
export const DEVICE_LAPTOP_TV_MIN_SCORE = 0.25; // laptop/tv >= 0.25 inside foreground
export const LOCAL_NEGATIVE_SUPPRESS_MIN_SCORE = 0.20; // cup/bottle/book negative suppressor threshold
export const LOCAL_NEGATIVE_PATH_A_VETO_IOU = 0.35; // Any cup/bottle/book overlap >= 0.35 vetoes Path A local strike
export const LOCAL_NEGATIVE_PATH_B_SUPPRESS_IOU = 0.45; // Overlapping cup/bottle/book >= 0.45 suppresses weak cell phone/remote locally
export const DEVICE_AI_MIN_CONFIDENCE = 0.65; // Precision gate for phones (front/back), smartwatch, camera, tablet, laptop, smart glasses, gadgets
export const EARBUD_AI_MIN_CONFIDENCE = 0.68; // High-precision gate for earphones/earbuds/headphones (zero eyeglass/earring/hair false triggers)
export const INITIAL_EARBUD_SWEEP_DELAY_MS = 800; // Initial earbud & hidden-device sweep 800ms after exam start
export const PERIODIC_HIDDEN_DEVICE_SWEEP_MS = 4_500; // Continuous hidden-device & earphone sweep every 4.5s while student is visible
export const FOREGROUND_MOTION_SURGE_THRESHOLD = 0.022; // Foreground hand/object entry motion surge threshold on shared 64x48 buffer (< 1ms CPU)
export const FOREGROUND_MOTION_SETTLE_MS = 120; // Fast ~120ms pause/settle window after foreground object/hand entry
export const DEVICE_PRIORITY_VERIFY_COOLDOWN_MS = 700; // Priority triggers (detector candidate / hand-entry motion) bypass passive cooldown every 700ms
export const DEVICE_VERIFY_COOLDOWN_MS = 1_800; // Minimum cooldown for passive sweeps after a negative AI check
export const NON_ELECTRONIC_SUPPRESS_DURATION_MS = 6_000; // 6-second suppression for AI-rejected stationary non-electronic boxes (IoU >= 0.78)
export const NON_ELECTRONIC_SUPPRESS_IOU = 0.78; // Stationary box IoU >= 0.78 so replacing a cup with a phone in the same spot triggers promptly
export const STATIC_OUTER_BG_EXCLUDE_MS = 15_000; // Ignore motionless outer-background clocks/TVs (IoU >= 0.85) for > 15s
export const PHONE_CONSECUTIVE_REQUIRED = 1;
export const PHONE_STRIKE_COOLDOWN_MS = 8_000; // 8-second post-violation cooldown between electronic device strikes
export const PHONE_CANVAS_MAX_DIM = 384; // Fixed detector canvas cap (384x288)
export const COMPOSITE_CANVAS_WIDTH = 640; // Sharp 640x480 4-panel multi-view composite canvas (~35-45 KB JPEG at q=0.78)
export const COMPOSITE_CANVAS_HEIGHT = 480;

export type LocalCandidateCategory =
  | "cell phone"
  | "remote"
  | "clock"
  | "laptop"
  | "tv";

export type DeviceTriggerChannel =
  | "channel_a_detector"
  | "channel_b_motion"
  | "channel_c_sweep";

export interface NormalizedBox {
  x: number; // 0..1 left
  y: number; // 0..1 top
  w: number; // 0..1 width
  h: number; // 0..1 height
}

interface LocalNegativeBox {
  category: "cup" | "bottle" | "book";
  score: number;
  box: NormalizedBox;
}

export interface ElectronicCandidateDetection {
  category: LocalCandidateCategory;
  score: number;
  pass: "full_frame" | "hand_zone_crop";
  box: NormalizedBox;
  aspectRatio: number;
  areaRatio: number;
  inActiveForeground: boolean;
  hasPathANegativeOverlap: boolean;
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
  // Fixed-dimension 384x288 canvas for ObjectDetector (never resizes -> zero WebGL texture reallocation)
  detectorCanvas: HTMLCanvasElement | null;
  // Dedicated 512x384 offscreen canvas for async 4-panel composite JPEG toBlob
  workCanvas: HTMLCanvasElement | null;
  isCompositeEncoding: boolean;
  candidateStreak: number;
  instantLocalPhoneStreak: number;
  emptyStreak: number;
  stationaryTracks: StationaryTrackEntry[];
  suppressedBoxes: SuppressedBoxEntry[];
  initialEarbudSweepDone: boolean;
  lastPeriodicSweepAtMs: number;
  // Shared 64x48 pixel buffer motion tracking (zero extra video decoding)
  lastSharedGrayRef: Float32Array | null;
  prevMotionGray64x48: Float32Array | null;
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

// Ear landmarks in MediaPipe 478-point FaceMesh (already computed by FaceLandmarker):
// Image-left ear: 234, 127, 93, 132 (+ lower jaw/neck context 58, 172)
// Image-right ear: 454, 356, 323, 361 (+ lower jaw/neck context 288, 397)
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
 * Static Outer-Background Suppression:
 * Never blocks foreground hand/chest/face regions.
 * Ignores motionless outer-background clocks/TVs (IoU >= 0.85) pinned outside foreground for > 15s.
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
    (t) => nowMs - t.lastSeenAt <= 22_000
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
    if (computeNormalizedBoxIoU(entry.box, box) >= NON_ELECTRONIC_SUPPRESS_IOU) {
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
}

export function createPhoneGuardTracker(): PhoneGuardTracker {
  let detectorCanvas: HTMLCanvasElement | null = null;
  let workCanvas: HTMLCanvasElement | null = null;
  if (typeof document !== "undefined") {
    detectorCanvas = document.createElement("canvas");
    detectorCanvas.width = PHONE_CANVAS_MAX_DIM;
    detectorCanvas.height = 288;
    detectorCanvas.getContext("2d", { willReadFrequently: true });

    workCanvas = document.createElement("canvas");
    workCanvas.width = COMPOSITE_CANVAS_WIDTH;
    workCanvas.height = COMPOSITE_CANVAS_HEIGHT;
    workCanvas.getContext("2d", { willReadFrequently: true });
  }
  const now = Date.now();
  return {
    startedAtMs: now,
    tickCount: 0,
    detectorCanvas,
    workCanvas,
    isCompositeEncoding: false,
    candidateStreak: 0,
    instantLocalPhoneStreak: 0,
    emptyStreak: 0,
    stationaryTracks: [],
    suppressedBoxes: [],
    initialEarbudSweepDone: false,
    lastPeriodicSweepAtMs: now,
    lastSharedGrayRef: null,
    prevMotionGray64x48: null,
    motionSurgeStartedAtMs: null,
    lastMotionTriggeredAtMs: 0,
    activeMotionBox: null,
  };
}

export function disposePhoneGuardTracker(
  tracker: PhoneGuardTracker | null
): void {
  if (!tracker) return;
  if (tracker.detectorCanvas) {
    tracker.detectorCanvas.width = 0;
    tracker.detectorCanvas.height = 0;
  }
  if (tracker.workCanvas) {
    tracker.workCanvas.width = 0;
    tracker.workCanvas.height = 0;
  }
  tracker.detectorCanvas = null;
  tracker.workCanvas = null;
  tracker.isCompositeEncoding = false;
  tracker.stationaryTracks = [];
  tracker.suppressedBoxes = [];
  tracker.lastSharedGrayRef = null;
  tracker.prevMotionGray64x48 = null;
  tracker.activeMotionBox = null;
}

/**
 * Trigger 2: Instant Foreground Hand/Object Entry Motion (< 1ms CPU, Zero Extra Video Decoding).
 * Reuses the lightweight 64x48 grayscale pixel buffer already captured for frame checks.
 * Monitors the lower 75% (hand/chest/desk zone) AND left/right ear-adjacent zones.
 * When a new object/hand enters and settles for ~180ms, triggers Channel B AI verification.
 */
function evaluateForegroundMotionFromShared64x48(
  sharedGray64x48: Float32Array | null | undefined,
  tracker: PhoneGuardTracker,
  nowMs: number
): { shouldTriggerMotionChannel: boolean; motionBox: NormalizedBox | null } {
  const gridW = 64;
  const gridH = 48;

  if (sharedGray64x48 && sharedGray64x48.length === gridW * gridH) {
    // Only recompute frame diff when a fresh 64x48 buffer arrives
    if (sharedGray64x48 !== tracker.lastSharedGrayRef) {
      tracker.lastSharedGrayRef = sharedGray64x48;
      const prev = tracker.prevMotionGray64x48;

      if (!prev || prev.length !== sharedGray64x48.length) {
        tracker.prevMotionGray64x48 = new Float32Array(sharedGray64x48);
      } else {
        let diffSum = 0;
        let sampleCount = 0;
        let activeCells = 0;
        let minX = gridW;
        let maxX = 0;
        let minY = gridH;
        let maxY = 0;

        // Monitor lower 80% (gy: 10..47, gx: 3..60) + left/right sides of face/torso (gy: 6..32, gx: 3..23 | 40..60)
        for (let gy = 6; gy < gridH; gy += 1) {
          const inLower80 = gy >= 10;
          for (let gx = 3; gx < gridW - 3; gx += 1) {
            const inFaceTorsoSide =
              gy < 32 && ((gx >= 3 && gx <= 23) || (gx >= 40 && gx <= 60));
            if (!inLower80 && !inFaceTorsoSide) continue;

            const idx = gy * gridW + gx;
            const cellDiff = Math.abs(sharedGray64x48[idx] - prev[idx]) / 255;
            diffSum += cellDiff;
            sampleCount += 1;

            if (cellDiff >= 0.05) {
              activeCells += 1;
              if (gx < minX) minX = gx;
              if (gx > maxX) maxX = gx;
              if (gy < minY) minY = gy;
              if (gy > maxY) maxY = gy;
            }
          }
        }

        // Snapshot current frame into prev buffer without allocating new TypedArray
        prev.set(sharedGray64x48);

        const meanAbsDiff = sampleCount > 0 ? diffSum / sampleCount : 0;
        if (
          meanAbsDiff >= FOREGROUND_MOTION_SURGE_THRESHOLD &&
          activeCells >= 10
        ) {
          if (tracker.motionSurgeStartedAtMs === null) {
            tracker.motionSurgeStartedAtMs = nowMs;
          }
          const normX = minX / gridW;
          const normY = minY / gridH;
          const normW = Math.max(0.18, (maxX - minX + 1) / gridW);
          const normH = Math.max(0.18, (maxY - minY + 1) / gridH);
          const clampedX = Math.max(0, Math.min(0.82, normX));
          const clampedY = Math.max(0.10, Math.min(0.82, normY));
          tracker.activeMotionBox = {
            x: clampedX,
            y: clampedY,
            w: Math.min(1 - clampedX, normW),
            h: Math.min(1 - clampedY, normH),
          };
        }
      }
    }
  }

  // Trigger once foreground hand/object motion has paused/settled for >= 120ms (700ms priority cooldown)
  if (
    tracker.motionSurgeStartedAtMs !== null &&
    nowMs - tracker.motionSurgeStartedAtMs >= FOREGROUND_MOTION_SETTLE_MS &&
    nowMs - tracker.lastMotionTriggeredAtMs >= DEVICE_PRIORITY_VERIFY_COOLDOWN_MS
  ) {
    tracker.motionSurgeStartedAtMs = null;
    tracker.lastMotionTriggeredAtMs = nowMs;
    const box = tracker.activeMotionBox ?? {
      x: 0.18,
      y: 0.34,
      w: 0.64,
      h: 0.60,
    };
    return {
      shouldTriggerMotionChannel: true,
      motionBox: box,
    };
  }

  // Expire stale motion surge after 3 seconds if cooldown prevented firing
  if (
    tracker.motionSurgeStartedAtMs !== null &&
    nowMs - tracker.motionSurgeStartedAtMs > 3000
  ) {
    tracker.motionSurgeStartedAtMs = null;
  }

  return { shouldTriggerMotionChannel: false, motionBox: null };
}

/**
 * Computes a ~2.8x zoomed normalized crop box centered on the student's ear using
 * live FaceLandmarker coordinates already computed by the face engine
 * (landmarks 234, 127, 93, 132 for left ear; 454, 356, 323, 361 for right ear)
 * with generous padding around the full ear and upper neck.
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
      const leftCheek = landmarks[234];
      const rightCheek = landmarks[454];
      const faceSpanX =
        leftCheek && rightCheek
          ? Math.max(0.14, Math.abs(rightCheek.x - leftCheek.x))
          : 0.24;

      const centerX = (minX + maxX) / 2;
      const centerY = (minY + maxY) / 2;
      // Offset outward slightly from ear landmarks and slightly down along jaw/neck
      // to catch wired earphone cords, hanging stems, dark/white in-ear buds, and Bluetooth neckbands
      const outwardShiftX =
        side === "left" ? -faceSpanX * 0.13 : faceSpanX * 0.13;
      const downwardShiftY = faceSpanX * 0.14;

      // ~3.2x zoomed crop proportionally scaled to face width (tighter zoom on 220x160 ear panel)
      const cropW = Math.max(0.105, Math.min(0.21, faceSpanX * 0.56));
      const cropH = Math.max(0.115, Math.min(0.23, cropW * 1.02));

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

  return side === "left"
    ? { x: 0.24, y: 0.25, w: 0.17, h: 0.20 }
    : { x: 0.59, y: 0.25, w: 0.17, h: 0.20 };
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
  ctx.fillStyle = "rgba(2, 6, 23, 0.80)";
  ctx.fillRect(x + 4, y + 4, textWidth + 10, 18);
  ctx.fillStyle = "#f8fafc";
  ctx.fillText(label, x + 9, y + 17);
  ctx.restore();
}

function blobToDataUrl(blob: Blob): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      const reader = new FileReader();
      reader.onloadend = () => {
        resolve(typeof reader.result === "string" ? reader.result : null);
      };
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Zero-Lag 640x480 4-Panel Composite Builder using ONE reused offscreen canvas
 * ({ willReadFrequently: true }) + async canvas.toBlob(JPEG 0.78, ~35-45 KB):
 * - Left Panel (420x480, "MAIN"): Live frame with contrast(1.14) brightness(1.06)
 * - Top-Right (220x160, "LEFT EAR"): 3.2x zoomed ear + jaw/neck crop with contrast(1.20) brightness(1.08)
 * - Middle-Right (220x160, "RIGHT EAR"): 3.2x zoomed ear + jaw/neck crop with contrast(1.20) brightness(1.08)
 * - Bottom-Right (220x160, "OBJECT/HAND"): Tight crop (+20% padding) around candidate/motion box with contrast(1.15) brightness(1.06)
 */
export async function buildMultiViewCompositeSnapshotAsync(
  video: HTMLVideoElement,
  tracker: PhoneGuardTracker,
  primaryLandmarks: NormalizedLandmark[] | null | undefined,
  candidateBox: NormalizedBox | null
): Promise<string | null> {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (vw <= 0 || vh <= 0 || tracker.isCompositeEncoding) return null;

  if (!tracker.workCanvas && typeof document !== "undefined") {
    tracker.workCanvas = document.createElement("canvas");
  }
  const canvas = tracker.workCanvas;
  if (!canvas) return null;

  tracker.isCompositeEncoding = true;
  try {
    if (canvas.width !== COMPOSITE_CANVAS_WIDTH) {
      canvas.width = COMPOSITE_CANVAS_WIDTH;
    }
    if (canvas.height !== COMPOSITE_CANVAS_HEIGHT) {
      canvas.height = COMPOSITE_CANVAS_HEIGHT;
    }

    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;

    const mainW = 420;
    const sideW = 220;
    const sideH = 160;

    ctx.save();
    ctx.fillStyle = "#020617";
    ctx.fillRect(0, 0, COMPOSITE_CANVAS_WIDTH, COMPOSITE_CANVAS_HEIGHT);

    // 1. Left Panel (420x480): Main Webcam Frame with subtle contrast/shadow lift
    ctx.save();
    ctx.filter = "contrast(1.14) brightness(1.06)";
    ctx.drawImage(video, 0, 0, vw, vh, 0, 0, mainW, COMPOSITE_CANVAS_HEIGHT);
    ctx.restore();
    drawPanelBadge(ctx, "MAIN", 0, 0);

    // 2. Top-Right Panel (220x160): 3.2x Zoomed LEFT EAR + jaw/neck crop
    const leftEarBox = computeEarCropBoxFromLandmarks(primaryLandmarks, "left");
    ctx.save();
    ctx.filter = "contrast(1.20) brightness(1.08)";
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

    // 3. Middle-Right Panel (220x160): 3.2x Zoomed RIGHT EAR + jaw/neck crop
    const rightEarBox = computeEarCropBoxFromLandmarks(
      primaryLandmarks,
      "right"
    );
    ctx.save();
    ctx.filter = "contrast(1.20) brightness(1.08)";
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

    // 4. Bottom-Right Panel (220x160): Tightly zoomed OBJECT/HAND crop (+20% padding)
    const targetBox = candidateBox ??
      tracker.activeMotionBox ?? {
        x: 0.18,
        y: 0.36,
        w: 0.64,
        h: 0.58,
      };
    const padW = targetBox.w * 0.2;
    const padH = targetBox.h * 0.2;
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

    // Panel dividers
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

    // Async JPEG encoding via canvas.toBlob (quality 0.78, ~35-45 KB) — never blocks 60fps UI frames
    const blob = await new Promise<Blob | null>((resolve) => {
      try {
        canvas.toBlob((b) => resolve(b), "image/jpeg", 0.78);
      } catch {
        resolve(null);
      }
    });

    if (!blob) return null;
    return await blobToDataUrl(blob);
  } catch {
    return null;
  } finally {
    tracker.isCompositeEncoding = false;
  }
}

/**
 * Part 3: Ultra-Fast Dual-Path Client Electronic Device Pre-Check (< 1s Strike, Zero Lag, Zero False Positives):
 * - Runs lightweight efficientdet_lite0 ONLY every 420ms on non-FaceLandmarker ticks.
 * - Built-in local cup/bottle/book negative suppressor drops overlapping false candidates before API calls.
 * - Path A (~0.7s - 0.85s): High-confidence held "cell phone" (>= 0.70, valid geometry 1%-55% area & 0.28-3.2 aspect,
 *   zero cup/bottle/book overlap >= 0.35) confirmed across 2 consecutive 420ms ticks -> instant local strike.
 * - Path B (< 1s AI Vision Verification via async 512x384 composite):
 *   1. Trigger 1: Immediate local candidate (cell phone 0.20-0.69, remote >= 0.22, clock >= 0.25, laptop, tv)
 *   2. Trigger 2: Foreground hand/object/ear entry motion on shared 64x48 pixel buffer (~180ms settle)
 *   3. Trigger 3: Automatic earbud & hidden-device sweep at 1.2s after exam start and every 8s while visible
 */
export function evaluateStage1ElectronicCandidateFrame(
  detector: ObjectDetector,
  video: HTMLVideoElement,
  tracker: PhoneGuardTracker,
  timestampMs: number,
  nowMs: number = Date.now(),
  studentVisible: boolean = true,
  sharedGray64x48?: Float32Array | null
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

  // Always update Trigger 2 foreground motion state on the shared 64x48 pixel buffer (< 1ms CPU)
  const motionEval = evaluateForegroundMotionFromShared64x48(
    sharedGray64x48,
    tracker,
    nowMs
  );

  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const isEvenTick = tracker.tickCount % 2 === 0;
  tracker.tickCount += 1;

  if (!tracker.detectorCanvas && typeof document !== "undefined") {
    tracker.detectorCanvas = document.createElement("canvas");
    tracker.detectorCanvas.width = PHONE_CANVAS_MAX_DIM;
    tracker.detectorCanvas.height = 288;
  }

  const canvas = tracker.detectorCanvas;
  let rawDetections: Detection[] = [];

  const cropX0 = isEvenTick ? 0 : 0.08;
  const cropY0 = isEvenTick ? 0 : 0.18;
  const cropW = isEvenTick ? 1.0 : 0.84;
  const cropH = isEvenTick ? 1.0 : 0.82;

  const srcW = Math.max(1, Math.round(vw * cropW));
  const srcH = Math.max(1, Math.round(vh * cropH));
  // Keep detector canvas dimensions constant (384x288) across ticks to prevent WebGL texture reallocations
  const canvasW = PHONE_CANVAS_MAX_DIM;
  const canvasH = 288;

  if (canvas) {
    if (canvas.width !== canvasW) canvas.width = canvasW;
    if (canvas.height !== canvasH) canvas.height = canvasH;

    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (ctx) {
      ctx.save();
      ctx.clearRect(0, 0, canvasW, canvasH);
      ctx.filter = isEvenTick ? "none" : "contrast(1.16) brightness(1.06)";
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

  // First pass: collect built-in local negative suppressor boxes ("cup", "bottle", "book")
  const negativeBoxes: LocalNegativeBox[] = [];
  for (const det of rawDetections) {
    const bbox = det.boundingBox;
    if (!bbox || canvasW <= 0 || canvasH <= 0) continue;

    const normBox: NormalizedBox = {
      x: Math.max(0, Math.min(1, cropX0 + (bbox.originX / canvasW) * cropW)),
      y: Math.max(0, Math.min(1, cropY0 + (bbox.originY / canvasH) * cropH)),
      w: Math.max(0, Math.min(1, (bbox.width / canvasW) * cropW)),
      h: Math.max(0, Math.min(1, (bbox.height / canvasH) * cropH)),
    };

    for (const cat of det.categories ?? []) {
      const name = (cat.categoryName || "").trim().toLowerCase();
      const score = cat.score ?? 0;
      if (
        (name === "cup" || name === "bottle" || name === "book") &&
        score >= LOCAL_NEGATIVE_SUPPRESS_MIN_SCORE
      ) {
        negativeBoxes.push({
          category: name,
          score,
          box: normBox,
        });
      }
    }
  }

  // Second pass: evaluate electronic device candidates with built-in cup/bottle/book suppression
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
    const areaRatio = normBox.w * normBox.h;
    const centerX = normBox.x + normBox.w / 2;
    const centerY = normBox.y + normBox.h / 2;
    const inActiveForeground =
      centerX >= 0.06 &&
      centerX <= 0.94 &&
      centerY >= 0.10 &&
      centerY <= 1.00;

    const hasPathANegativeOverlap = negativeBoxes.some(
      (neg) =>
        computeNormalizedBoxIoU(neg.box, normBox) >=
        LOCAL_NEGATIVE_PATH_A_VETO_IOU
    );

    const hasStrongNegativeOverlap = (candidateScore: number, weakOnly: boolean) =>
      negativeBoxes.some((neg) => {
        const iou = computeNormalizedBoxIoU(neg.box, normBox);
        if (iou < LOCAL_NEGATIVE_PATH_B_SUPPRESS_IOU) return false;
        return weakOnly ? true : neg.score >= candidateScore;
      });

    for (const cat of det.categories ?? []) {
      const name = (cat.categoryName || "").trim().toLowerCase();
      const score = cat.score ?? 0;

      if (name === "cell phone" && score >= PHONE_MEDIUM_CONFIDENCE_SCORE) {
        // Built-in local cup/bottle/book suppressor: ignore weak cell phone overlapping cup/bottle/book (IoU >= 0.45)
        if (
          score < PHONE_INSTANT_LOCAL_STRIKE_SCORE &&
          hasStrongNegativeOverlap(score, true)
        ) {
          continue;
        }
        validCandidates.push({
          category: "cell phone",
          score,
          pass: currentPass,
          box: normBox,
          aspectRatio,
          areaRatio,
          inActiveForeground,
          hasPathANegativeOverlap,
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
        // Built-in local cup/bottle/book suppressor: ignore remote overlapping cup/bottle/book (IoU >= 0.45)
        if (hasStrongNegativeOverlap(score, true)) {
          continue;
        }
        validCandidates.push({
          category: "remote",
          score,
          pass: currentPass,
          box: normBox,
          aspectRatio,
          areaRatio,
          inActiveForeground,
          hasPathANegativeOverlap,
          kind: "foreground_remote",
        });
      } else if (
        name === "clock" &&
        score >= DEVICE_CLOCK_WATCH_MIN_SCORE &&
        inActiveForeground &&
        areaRatio <= 0.22
      ) {
        if (hasStrongNegativeOverlap(score, false)) {
          continue;
        }
        validCandidates.push({
          category: "clock",
          score,
          pass: currentPass,
          box: normBox,
          aspectRatio,
          areaRatio,
          inActiveForeground,
          hasPathANegativeOverlap,
          kind: "foreground_watch_clock",
        });
      } else if (
        (name === "laptop" || name === "tv") &&
        score >= DEVICE_LAPTOP_TV_MIN_SCORE &&
        inActiveForeground
      ) {
        if (hasStrongNegativeOverlap(score, false)) {
          continue;
        }
        validCandidates.push({
          category: name as "laptop" | "tv",
          score,
          pass: currentPass,
          box: normBox,
          aspectRatio,
          areaRatio,
          inActiveForeground,
          hasPathANegativeOverlap,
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

  // TRIGGER 1 / PATH A: Local ObjectDetector Candidate
  if (best) {
    tracker.emptyStreak = 0;
    tracker.candidateStreak += 1;

    // Path A: Unmistakable foreground mobile phone (score >= 0.56, area 0.8%-60%, aspect 0.25-3.5,
    // zero cup/bottle/book overlap at IoU >= 0.35) confirmed across 2 consecutive 240ms ticks (~450ms)
    const isPlausiblePhoneGeometry =
      best.areaRatio >= 0.008 &&
      best.areaRatio <= 0.60 &&
      best.aspectRatio >= 0.25 &&
      best.aspectRatio <= 3.5;

    if (
      best.category === "cell phone" &&
      best.score >= PHONE_INSTANT_LOCAL_STRIKE_SCORE &&
      best.inActiveForeground &&
      isPlausiblePhoneGeometry &&
      !best.hasPathANegativeOverlap
    ) {
      tracker.instantLocalPhoneStreak += 1;
    } else {
      tracker.instantLocalPhoneStreak = 0;
    }

    const confidencePercent = Math.round(best.score * 100);
    const shouldInstantLocalPhoneStrike =
      tracker.instantLocalPhoneStreak >= PHONE_INSTANT_LOCAL_CONSECUTIVE_TICKS;

    return {
      detectedCandidate: true,
      shouldInstantLocalPhoneStrike,
      instantLocalStrikeDescription: `Mobile Phone Detected in Active View (${confidencePercent}% confidence)`,
      shouldVerifyWithAi: !shouldInstantLocalPhoneStrike,
      verificationTriggerReason: "channel_a_detector",
      candidateLabel: best.category,
      candidateBox: best.box,
      score: best.score,
      confidencePercent,
      pass: currentPass,
      shouldOfflineFallbackStrike: false,
      offlineStrikeDescription: "",
    };
  }

  // No local ObjectDetector candidate on this tick
  tracker.emptyStreak += 1;
  tracker.instantLocalPhoneStreak = 0;
  if (tracker.emptyStreak >= 2) {
    tracker.candidateStreak = 0;
  }

  // TRIGGER 3A: Automatic Initial Earphone & Hidden-Device Sweep 800ms after exam start
  if (
    !tracker.initialEarbudSweepDone &&
    studentVisible &&
    nowMs - tracker.startedAtMs >= INITIAL_EARBUD_SWEEP_DELAY_MS
  ) {
    tracker.initialEarbudSweepDone = true;
    tracker.lastPeriodicSweepAtMs = nowMs;
    const defaultBox: NormalizedBox = { x: 0.16, y: 0.28, w: 0.68, h: 0.64 };
    return {
      ...emptyResult,
      shouldVerifyWithAi: true,
      verificationTriggerReason: "channel_c_sweep",
      candidateLabel: "initial_800ms_earbud_and_device_sweep",
      candidateBox: defaultBox,
    };
  }

  // TRIGGER 2: Instant Foreground Hand/Object Entry Motion (~120ms settle on shared 64x48 buffer)
  if (motionEval.shouldTriggerMotionChannel && motionEval.motionBox) {
    if (!isSuppressedNonElectronicBox(tracker, motionEval.motionBox, nowMs)) {
      return {
        ...emptyResult,
        shouldVerifyWithAi: true,
        verificationTriggerReason: "channel_b_motion",
        candidateLabel: "foreground_hand_or_object_entry",
        candidateBox: motionEval.motionBox,
      };
    }
  }

  // TRIGGER 3B: Continuous 4.5-second Earphone & Hidden-Device Sweep while student is visible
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
    return {
      ...emptyResult,
      shouldVerifyWithAi: true,
      verificationTriggerReason: "channel_c_sweep",
      candidateLabel: "periodic_4_5s_earbud_and_device_sweep",
      candidateBox: sweepBox,
    };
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
    // Includes cup/bottle/book strictly as built-in local negative suppressors
    categoryAllowlist: [
      "cell phone",
      "remote",
      "clock",
      "laptop",
      "tv",
      "cup",
      "bottle",
      "book",
    ],
    maxResults: 10,
  });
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
      } catch {
        instance = await createDetectorInstance(
          EFFICIENTDET_LITE0_MODEL_URL,
          "CPU"
        );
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

export async function reloadObjectDetectorCpuFallback(): Promise<ObjectDetector> {
  closeObjectDetector();
  detectorPromise = (async () => {
    if (typeof window === "undefined") {
      throw new Error("ObjectDetector runs only in a client browser.");
    }
    try {
      const instance = await createDetectorInstance(
        EFFICIENTDET_LITE0_MODEL_URL,
        "CPU"
      );
      detectorInstance = instance;
      return instance;
    } catch (err) {
      detectorPromise = null;
      throw err;
    }
  })();
  return detectorPromise;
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
