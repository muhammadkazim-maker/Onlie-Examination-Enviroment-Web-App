import type {
  Detection,
  ObjectDetector,
} from "@mediapipe/tasks-vision";
import type { ViolationType } from "@/types/exam";

let detectorInstance: ObjectDetector | null = null;
let detectorPromise: Promise<ObjectDetector> | null = null;
let activeModelVariant: "lite2" | "lite0" = "lite2";
let fallbackDowngradeInFlight = false;

const LOCAL_WASM_DIR = "/models/mediapipe/wasm";
const CDN_WASM_DIR =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm";

const EFFICIENTDET_LITE2_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite2/float16/1/efficientdet_lite2.tflite";
const EFFICIENTDET_LITE0_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float16/1/efficientdet_lite0.tflite";

export const DEVICE_SCORE_THRESHOLD = 0.60;
export const DEVICE_SCAN_INTERVAL_MS = 500;
export const DEVICE_CONSECUTIVE_REQUIRED = 3;

// Part 3: Ultra-Sensitive Dual-Pass Front & Back Mobile-Phone Detection Constants
export const PHONE_SCAN_INTERVAL_MS = 1200; // Faster staggered 1200ms cadence
export const PHONE_STAGGER_OFFSET_MS = 1100; // Offset +1100ms from Face/Location loops
export const PHONE_MODEL_SCORE_THRESHOLD = 0.25; // Model-level threshold so dark phone backs/cases are never dropped early
export const PHONE_HIGH_CONFIDENCE_SCORE = 0.55; // High-confidence "cell phone" threshold
export const PHONE_MEDIUM_CONFIDENCE_SCORE = 0.28; // Medium-confidence "cell phone" threshold (phone back, matte case, angled phone)
export const PHONE_REMOTE_BACK_MIN_SCORE = 0.40; // Guarded foreground "remote" co-detector threshold for back of smartphone
export const PHONE_CONSECUTIVE_REQUIRED = 2; // 2 consecutive ticks for medium/high cell phone
export const PHONE_STRIKE_COOLDOWN_MS = 18_000; // 18-second cooldown between phone strikes
export const PHONE_MAX_INFERENCE_MS = 350; // Auto-downgrade lite2 -> lite0 if frame inference exceeds 350ms on low-end mobile
export const PHONE_CANVAS_MAX_DIM = 448; // Reused 448x448 offscreen canvas max dimension

export interface NormalizedBox {
  x: number; // 0..1 left
  y: number; // 0..1 top
  w: number; // 0..1 width
  h: number; // 0..1 height
}

export interface PhoneCandidateDetection {
  category: "cell phone" | "remote";
  score: number;
  pass: "full_frame" | "hand_zone_crop";
  box: NormalizedBox;
  kind: "high_cell_phone" | "medium_cell_phone" | "foreground_remote";
}

interface StationaryTrackEntry {
  box: NormalizedBox;
  firstSeenAt: number;
  lastSeenAt: number;
  hits: number;
  isStaticExcluded: boolean;
}

export interface PhoneGuardTracker {
  startedAtMs: number;
  tickCount: number;
  canvas: HTMLCanvasElement | null;
  cellPhoneStreak: number;
  remoteBackStreak: number;
  emptyStreak: number;
  rollingHistory: Array<"high_cell" | "med_cell" | "remote_back" | "none">;
  stationaryTracks: StationaryTrackEntry[];
  lastWarningActive: boolean;
}

export interface MobilePhoneConsensusResult {
  detected: boolean;
  shouldWarn: boolean;
  shouldStrike: boolean;
  score: number;
  confidencePercent: number;
  pass: "full_frame" | "hand_zone_crop";
  matchedKind:
    | "high_cell_phone"
    | "medium_cell_phone"
    | "foreground_remote"
    | null;
  warningMessage: string;
  strikeBannerMessage: string;
  strikeDescription: string;
}

export interface DetectedProhibitedDevice {
  category: string;
  label: string;
  score: number;
  violationType: Extract<
    ViolationType,
    "phone_detected" | "mobile_phone_detected" | "book_detected" | "device_detected"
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
 * student torso & hand region where a student holds a phone).
 */
function isOuterBackgroundZone(box: NormalizedBox): boolean {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  return cx < 0.16 || cx > 0.84 || cy < 0.24;
}

/**
 * Plausible Geometry Filter (Part 3.3.1):
 * - Box area must be between 0.6% (0.006) and 55% (0.55) of the full frame
 * - Aspect ratio (pixelW / pixelH) must be between 0.28 and 3.4 (portrait or landscape phone)
 */
function passesPlausiblePhoneGeometry(
  box: NormalizedBox,
  frameWidth: number,
  frameHeight: number
): boolean {
  const areaRatio = box.w * box.h;
  if (areaRatio < 0.006 || areaRatio > 0.55) {
    return false;
  }
  const pixelW = box.w * Math.max(1, frameWidth);
  const pixelH = box.h * Math.max(1, frameHeight);
  if (pixelH <= 1 || pixelW <= 1) return false;
  const aspectRatio = pixelW / pixelH;
  return aspectRatio >= 0.28 && aspectRatio <= 3.4;
}

/**
 * Static Room-Object Exclusion (Part 3.3.2):
 * Registers persistent stationary boxes (IoU >= 0.80) seen during the initial 6s
 * camera stabilization in the outer background or pinned motionless for > 15s
 * in the outer background so wall switches, AC remotes on shelves, or frames
 * never trigger false positives.
 */
function isExcludedStaticRoomObject(
  tracker: PhoneGuardTracker,
  box: NormalizedBox,
  nowMs: number
): boolean {
  const inOuterBg = isOuterBackgroundZone(box);
  const inInitialStabilization = nowMs - tracker.startedAtMs <= 6000;

  // Prune stale non-static tracks older than 30s
  tracker.stationaryTracks = tracker.stationaryTracks.filter(
    (t) => t.isStaticExcluded || nowMs - t.lastSeenAt <= 30_000
  );

  for (const track of tracker.stationaryTracks) {
    const iou = computeNormalizedBoxIoU(track.box, box);
    if (iou >= 0.80) {
      track.lastSeenAt = nowMs;
      track.hits += 1;
      // Smooth box coordinates slightly
      track.box = {
        x: track.box.x * 0.7 + box.x * 0.3,
        y: track.box.y * 0.7 + box.y * 0.3,
        w: track.box.w * 0.7 + box.w * 0.3,
        h: track.box.h * 0.7 + box.h * 0.3,
      };

      if (
        inOuterBg &&
        (inInitialStabilization || nowMs - track.firstSeenAt >= 15_000)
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

export function createPhoneGuardTracker(): PhoneGuardTracker {
  let canvas: HTMLCanvasElement | null = null;
  if (typeof document !== "undefined") {
    canvas = document.createElement("canvas");
    canvas.width = PHONE_CANVAS_MAX_DIM;
    canvas.height = PHONE_CANVAS_MAX_DIM;
    canvas.getContext("2d", { willReadFrequently: true });
  }
  return {
    startedAtMs: Date.now(),
    tickCount: 0,
    canvas,
    cellPhoneStreak: 0,
    remoteBackStreak: 0,
    emptyStreak: 0,
    rollingHistory: [],
    stationaryTracks: [],
    lastWarningActive: false,
  };
}

export function disposePhoneGuardTracker(
  tracker: PhoneGuardTracker | null
): void {
  if (!tracker) return;
  if (tracker.canvas) {
    tracker.canvas.width = 0;
    tracker.canvas.height = 0;
    tracker.canvas = null;
  }
  tracker.rollingHistory = [];
  tracker.stationaryTracks = [];
}

/**
 * Dual-Pass Full-Frame + Contrast-Boosted Hand-Zone Mobile Phone Detector (Part 3.2 & 3.3).
 * - Even ticks: Full-Frame pass (448x448 max) catches phones held anywhere in front of the webcam.
 * - Odd ticks: Central-lower foreground/hand-zone crop (x: 8%–92%, y: 20%–100%) with
 *   `contrast(1.22) brightness(1.08)` so matte black phone backs and camera lenses stand out clearly.
 * - Passes every candidate through Plausible Geometry, Static Room-Object Exclusion (IoU >= 0.80),
 *   and Front + Back Consensus Scoring.
 */
export function evaluateDualPassMobilePhoneFrame(
  detector: ObjectDetector,
  video: HTMLVideoElement,
  tracker: PhoneGuardTracker,
  timestampMs: number,
  nowMs: number = Date.now()
): MobilePhoneConsensusResult {
  const emptyResult: MobilePhoneConsensusResult = {
    detected: false,
    shouldWarn: false,
    shouldStrike: false,
    score: 0,
    confidencePercent: 0,
    pass: tracker.tickCount % 2 === 0 ? "full_frame" : "hand_zone_crop",
    matchedKind: null,
    warningMessage:
      "Mobile phone detected — remove it from view immediately",
    strikeBannerMessage: "",
    strikeDescription: "",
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
  const currentPass: "full_frame" | "hand_zone_crop" = isEvenTick
    ? "full_frame"
    : "hand_zone_crop";

  if (!tracker.canvas && typeof document !== "undefined") {
    tracker.canvas = document.createElement("canvas");
  }

  const canvas = tracker.canvas;
  let rawDetections: Detection[] = [];
  let canvasW = vw;
  let canvasH = vh;

  // Crop bounds in normalized full-frame space
  const cropX0 = isEvenTick ? 0 : 0.08;
  const cropY0 = isEvenTick ? 0 : 0.20;
  const cropW = isEvenTick ? 1.0 : 0.84;
  const cropH = isEvenTick ? 1.0 : 0.80;

  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();

  if (canvas) {
    const scale = Math.min(
      1,
      PHONE_CANVAS_MAX_DIM / Math.max(1, vw * cropW),
      PHONE_CANVAS_MAX_DIM / Math.max(1, vh * cropH)
    );
    canvasW = Math.max(64, Math.round(vw * cropW * scale));
    canvasH = Math.max(64, Math.round(vh * cropH * scale));
    if (canvas.width !== canvasW) canvas.width = canvasW;
    if (canvas.height !== canvasH) canvas.height = canvasH;

    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (ctx) {
      ctx.save();
      ctx.clearRect(0, 0, canvasW, canvasH);
      if (!isEvenTick) {
        // Odd Ticks: mild contrast & brightness boost so matte black phone backs stand out
        ctx.filter = "contrast(1.22) brightness(1.08)";
      } else {
        ctx.filter = "none";
      }
      ctx.drawImage(
        video,
        Math.round(vw * cropX0),
        Math.round(vh * cropY0),
        Math.round(vw * cropW),
        Math.round(vh * cropH),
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
    // Low-end mobile safety: transparently downgrade efficientdet_lite2 -> efficientdet_lite0
    void downgradeToEfficientDetLite0();
  }

  const validCandidates: PhoneCandidateDetection[] = [];

  for (const det of rawDetections) {
    const bbox = det.boundingBox;
    if (!bbox || canvasW <= 0 || canvasH <= 0) continue;

    // Map bounding box back to normalized [0..1] full-frame coordinates
    const normBox: NormalizedBox = {
      x: Math.max(0, Math.min(1, cropX0 + (bbox.originX / canvasW) * cropW)),
      y: Math.max(0, Math.min(1, cropY0 + (bbox.originY / canvasH) * cropH)),
      w: Math.max(0, Math.min(1, (bbox.width / canvasW) * cropW)),
      h: Math.max(0, Math.min(1, (bbox.height / canvasH) * cropH)),
    };

    // Filter 1: Plausible phone geometry (0.6%..55% area, 0.28..3.4 aspect ratio)
    if (!passesPlausiblePhoneGeometry(normBox, vw, vh)) {
      continue;
    }

    // Filter 2: Static Room-Object Exclusion (IoU >= 0.80 in outer background)
    if (isExcludedStaticRoomObject(tracker, normBox, nowMs)) {
      continue;
    }

    const centerX = normBox.x + normBox.w / 2;
    const centerY = normBox.y + normBox.h / 2;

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
        centerX >= 0.10 &&
        centerX <= 0.90 &&
        centerY >= 0.15 &&
        centerY <= 1.00
      ) {
        // Back-of-Phone "remote" Co-Detector (strictly inside active foreground zone & non-static)
        validCandidates.push({
          category: "remote",
          score,
          pass: currentPass,
          box: normBox,
          kind: "foreground_remote",
        });
      }
    }
  }

  // Sort candidates by priority: high_cell_phone -> medium_cell_phone -> foreground_remote, then score
  validCandidates.sort((a, b) => {
    const rank = (k: PhoneCandidateDetection["kind"]) =>
      k === "high_cell_phone" ? 3 : k === "medium_cell_phone" ? 2 : 1;
    const diff = rank(b.kind) - rank(a.kind);
    return diff !== 0 ? diff : b.score - a.score;
  });

  const best = validCandidates[0] ?? null;

  if (!best) {
    tracker.emptyStreak += 1;
    tracker.rollingHistory = [
      ...tracker.rollingHistory,
      "none" as const,
    ].slice(-4);

    // Reset counters cleanly once 2 consecutive ticks show no phone
    if (tracker.emptyStreak >= 2) {
      tracker.cellPhoneStreak = 0;
      tracker.remoteBackStreak = 0;
      tracker.rollingHistory = [];
      tracker.lastWarningActive = false;
    }

    return {
      ...emptyResult,
      pass: currentPass,
      shouldWarn: tracker.lastWarningActive && tracker.emptyStreak < 2,
    };
  }

  tracker.emptyStreak = 0;
  const confidencePercent = Math.round(best.score * 100);
  let shouldWarn = false;
  let shouldStrike = false;

  if (best.kind === "high_cell_phone") {
    tracker.cellPhoneStreak += 1;
    tracker.remoteBackStreak = 0;
    tracker.rollingHistory = [
      ...tracker.rollingHistory,
      "high_cell" as const,
    ].slice(-4);

    // High confidence (score >= 0.55):
    // Stage 1 Yellow Warning on tick 1; Stage 2 Red Strike on 2 detections within any rolling 3-tick window (~3.6s)
    const last3 = tracker.rollingHistory.slice(-3);
    const cellHitsInLast3 = last3.filter(
      (h) => h === "high_cell" || h === "med_cell"
    ).length;

    shouldWarn = true;
    if (cellHitsInLast3 >= 2 || tracker.cellPhoneStreak >= 2) {
      shouldStrike = true;
    }
  } else if (best.kind === "medium_cell_phone") {
    tracker.cellPhoneStreak += 1;
    tracker.remoteBackStreak = 0;
    tracker.rollingHistory = [
      ...tracker.rollingHistory,
      "med_cell" as const,
    ].slice(-4);

    // Medium confidence (0.28 <= score < 0.55, phone back / matte case / tilted phone):
    // Stage 1 Yellow Warning on tick 1; Stage 2 Red Strike on 2 consecutive ticks (~2.4s) OR 3 detections in 4-tick window
    const cellHitsInLast4 = tracker.rollingHistory.filter(
      (h) => h === "high_cell" || h === "med_cell"
    ).length;

    shouldWarn = true;
    if (tracker.cellPhoneStreak >= 2 || cellHitsInLast4 >= 3) {
      shouldStrike = true;
    }
  } else {
    // Back-of-phone "remote" co-detector (score >= 0.40, foreground hand zone, non-static):
    // Stage 1 Yellow Warning after 2 consecutive ticks; Stage 2 Red Strike after 3 consecutive ticks (~3.6s)
    tracker.remoteBackStreak += 1;
    tracker.rollingHistory = [
      ...tracker.rollingHistory,
      "remote_back" as const,
    ].slice(-4);

    if (tracker.remoteBackStreak >= 2) {
      shouldWarn = true;
    }
    if (tracker.remoteBackStreak >= 3) {
      shouldStrike = true;
    }
  }

  tracker.lastWarningActive = shouldWarn && !shouldStrike;

  console.debug("[PhoneGuard]", {
    pass: currentPass,
    detections: validCandidates.map((c) => ({
      category: c.category,
      kind: c.kind,
      score: Number(c.score.toFixed(2)),
    })),
    streak: {
      cellPhoneStreak: tracker.cellPhoneStreak,
      remoteBackStreak: tracker.remoteBackStreak,
      rollingWindow: tracker.rollingHistory,
    },
  });

  if (shouldStrike) {
    tracker.cellPhoneStreak = 0;
    tracker.remoteBackStreak = 0;
    tracker.rollingHistory = [];
    tracker.lastWarningActive = false;
  }

  const msg = `Mobile phone detected in camera view (confidence: ${confidencePercent}%)`;
  return {
    detected: true,
    shouldWarn,
    shouldStrike,
    score: best.score,
    confidencePercent,
    pass: currentPass,
    matchedKind: best.kind,
    warningMessage:
      "Mobile phone detected — remove it from view immediately",
    strikeBannerMessage: msg,
    strikeDescription: msg,
  };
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
    vision = await FilesetResolver.forVisionTasks(LOCAL_WASM_DIR);
  } catch {
    vision = await FilesetResolver.forVisionTasks(CDN_WASM_DIR);
  }

  return ObjectDetector.createFromOptions(vision, {
    baseOptions: {
      modelAssetPath: modelUrl,
      delegate,
    },
    runningMode: "VIDEO",
    scoreThreshold: PHONE_MODEL_SCORE_THRESHOLD,
    categoryAllowlist: ["cell phone", "remote"],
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
      "[PhoneGuard] Auto-switched ObjectDetector from efficientdet_lite2 to efficientdet_lite0 for 60fps mobile stability."
    );
  } catch {
    // Keep current detector if downgrade fails
  } finally {
    fallbackDowngradeInFlight = false;
  }
}

/**
 * Loads MediaPipe ObjectDetector starting with higher-recall `efficientdet_lite2` (float16)
 * on GPU, with automatic fallback to CPU and `efficientdet_lite0` if WebGL or lite2 is unsupported.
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

    try {
      onProgress?.("Loading AI Phone Detector (efficientdet_lite2)...");
      let instance: ObjectDetector;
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
