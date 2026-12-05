import type {
  Detection,
  ObjectDetector,
} from "@mediapipe/tasks-vision";
import type { ViolationType } from "@/types/exam";

let detectorInstance: ObjectDetector | null = null;
let detectorPromise: Promise<ObjectDetector> | null = null;

const LOCAL_WASM_DIR = "/models/mediapipe/wasm";
const CDN_WASM_DIR =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm";
const EFFICIENTDET_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float16/1/efficientdet_lite0.tflite";

export const DEVICE_SCORE_THRESHOLD = 0.60;
export const DEVICE_SCAN_INTERVAL_MS = 500;
export const DEVICE_CONSECUTIVE_REQUIRED = 3;

// Layer 3: Staggered AI Mobile-Phone Detection Constants
export const PHONE_SCAN_INTERVAL_MS = 2500; // Staggered low-frequency 2500ms interval
export const PHONE_STAGGER_OFFSET_MS = 1100; // Offset +1100ms from Face/Location loops
export const PHONE_DETECTION_MIN_SCORE = 0.48; // Category "cell phone" score >= 0.48
export const PHONE_INSTANT_STRIKE_SCORE = 0.78; // Instant Stage-2 red strike if score >= 0.78
export const PHONE_CONSECUTIVE_REQUIRED = 2; // 2 consecutive detections (~5s) for Stage-2 red strike
export const PHONE_STRIKE_COOLDOWN_MS = 20_000; // 20-second cooldown between phone strikes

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

export interface MobilePhoneScanResult {
  detected: boolean;
  score: number;
  isInstantHighConfidence: boolean;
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
  remote: {
    label: "Remote / Handheld Device",
    violationType: "device_detected",
  },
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
    const effectiveMinScore =
      rawCategory === "cell phone" ? PHONE_DETECTION_MIN_SCORE : minScore;
    if (primary.score < effectiveMinScore) {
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

  matched.sort((a, b) => {
    const rank = (v: DetectedProhibitedDevice["violationType"]) =>
      v === "mobile_phone_detected" || v === "phone_detected"
        ? 3
        : v === "book_detected"
          ? 2
          : 1;
    const rankDiff = rank(b.violationType) - rank(a.violationType);
    if (rankDiff !== 0) return rankDiff;
    return b.score - a.score;
  });

  return {
    flagged: matched[0] ?? null,
    detections: matched,
  };
}

/**
 * Evaluates a single video frame strictly for category "cell phone" with score >= 0.48.
 */
export function detectMobilePhoneInVideo(
  detector: ObjectDetector,
  video: HTMLVideoElement,
  timestampMs: number
): MobilePhoneScanResult {
  if (
    !video ||
    video.readyState < 2 ||
    video.videoWidth === 0 ||
    video.videoHeight === 0
  ) {
    return { detected: false, score: 0, isInstantHighConfidence: false };
  }

  const result = detector.detectForVideo(video, timestampMs);
  let bestPhoneScore = 0;

  for (const det of result.detections ?? []) {
    for (const cat of det.categories ?? []) {
      const name = (cat.categoryName || "").trim().toLowerCase();
      if (name === "cell phone" && cat.score >= PHONE_DETECTION_MIN_SCORE) {
        if (cat.score > bestPhoneScore) {
          bestPhoneScore = cat.score;
        }
      }
    }
  }

  if (bestPhoneScore >= PHONE_DETECTION_MIN_SCORE) {
    return {
      detected: true,
      score: bestPhoneScore,
      isInstantHighConfidence: bestPhoneScore >= PHONE_INSTANT_STRIKE_SCORE,
    };
  }

  return { detected: false, score: 0, isInstantHighConfidence: false };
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
      onProgress?.("Loading AI ObjectDetector...");
      const { FilesetResolver, ObjectDetector } = await import(
        "@mediapipe/tasks-vision"
      );

      let vision;
      try {
        vision = await FilesetResolver.forVisionTasks(LOCAL_WASM_DIR);
      } catch {
        vision = await FilesetResolver.forVisionTasks(CDN_WASM_DIR);
      }

      const createWithDelegate = async (delegate: "GPU" | "CPU") =>
        ObjectDetector.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: EFFICIENTDET_MODEL_URL,
            delegate,
          },
          runningMode: "VIDEO",
          // Lower scoreThreshold to 0.45 so "cell phone" detections >= 0.48 are returned
          scoreThreshold: 0.45,
          maxResults: 10,
        });

      let instance: ObjectDetector;
      try {
        instance = await createWithDelegate("GPU");
      } catch {
        instance = await createWithDelegate("CPU");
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
