import type { FaceLandmarker, NormalizedLandmark } from "@mediapipe/tasks-vision";
import {
  closeHeadGazeTracker,
  computeBlendedFaceTurnRatio,
  extractEulerAnglesFromMatrix,
  getActiveHeadGazeTrackerRunningMode,
  loadHeadGazeTracker,
  reloadHeadGazeTrackerCpuFallback,
} from "@/lib/proctoring/head-gaze-tracker";

// ---------------------------------------------------------------------------
// Constants — Tuned for fast, smooth enrollment & pre-flight verification
// across older phones, iPads, Macs, and low-end laptops (active exam untouched)
// ---------------------------------------------------------------------------

export const FAST_FRAME_MAX_WIDTH = 320;
export const FAST_FRAME_MAX_HEIGHT = 320;
export const FAST_MOBILE_FRAME_MAX_WIDTH = 224;
export const FAST_MOBILE_FRAME_MAX_HEIGHT = 224;
export const FAST_CAMERA_READY_TIMEOUT_MS = 12_000;
export const FAST_MODEL_INIT_TIMEOUT_MS = 45_000;
export const FAST_FRAME_INFERENCE_TIMEOUT_MS = 3_500;
export const FAST_MIN_BRIGHTNESS = 22;
export const FAST_SLOW_INFERENCE_MS = 400;
export const FAST_SLOW_TICK_WINDOW = 3;

export interface FaceScannerStageProgress {
  percent: 15 | 40 | 75 | 100;
  label: string;
}

export const FACE_SCANNER_STAGES = {
  CAMERA: { percent: 15, label: "Starting camera..." },
  DETECTOR: { percent: 40, label: "Loading face detector..." },
  ENGINE: { percent: 75, label: "Initializing verification engine..." },
  READY: { percent: 100, label: "Ready — Look Straight" },
} as const satisfies Record<string, FaceScannerStageProgress>;

export const REGISTRATION_STEPS = [
  {
    id: "center",
    title: "Look Straight",
    shortLabel: "Straight",
    instruction: "Center your face inside the oval and look at the camera",
  },
  {
    id: "left",
    title: "Turn Left",
    shortLabel: "Left",
    instruction: "Slowly turn your head slightly to the left",
  },
  {
    id: "right",
    title: "Turn Right",
    shortLabel: "Right",
    instruction: "Slowly turn your head slightly to the right",
  },
  {
    id: "up",
    title: "Look Up",
    shortLabel: "Up",
    instruction: "Gently tilt your chin upward",
  },
  {
    id: "down",
    title: "Look Down",
    shortLabel: "Down",
    instruction: "Gently tilt your chin downward",
  },
] as const;

export type RegistrationStepId = (typeof REGISTRATION_STEPS)[number]["id"];
export type RegisteredPoseKey = "straight" | "left" | "right" | "up" | "down";

export function stepIdToPoseKey(stepId: RegistrationStepId): RegisteredPoseKey {
  return stepId === "center" ? "straight" : stepId;
}

// Wall-clock hold & grace windows tuned for smooth ~3 FPS mobile sequential inference
export const REGISTRATION_STEP_TARGET_MS = 500;
export const REGISTRATION_PAUSE_GRACE_MS = 400;
export const REGISTRATION_DECAY_DELAY_MS = 400;
export const REGISTRATION_DECAY_PCT_PER_SEC = 18; // gentle decay only after >400ms grace window
export const REGISTRATION_CALIBRATION_FRAMES = 4;
export const REGISTRATION_MAX_NEUTRAL_CLAMP_DEG = 16;
export const REGISTRATION_MAX_NEUTRAL_RATIO_CLAMP = 0.18;
export const REGISTRATION_DEFAULT_VERTICAL_RATIO = 0.38;

// Forgiving mirror-aware tolerances (handheld portrait-safe, screen-space: left < 0, right > 0)
export const STRAIGHT_MAX_YAW_DEG = 18;
export const STRAIGHT_MAX_PITCH_DEG = 20;
export const STRAIGHT_MAX_RATIO_DELTA = 0.18;
export const STRAIGHT_MIN_FACE_WIDTH = 0.14;
export const TURN_MIN_YAW_DEG = 11;
export const TURN_MAX_YAW_DEG = 58; // Accept wide turns up to 55°+ without rejecting
export const TURN_MIN_RATIO_DELTA = 0.08;
export const TURN_MAX_RATIO_DELTA = 0.72;

// Forgiving vertical tilt tolerances (Up/Down registration only; active exam Head Posture untouched)
export const TILT_UP_MIN_PITCH_DEG = 8;
export const TILT_UP_MAX_PITCH_DEG = 55;
export const TILT_UP_MIN_VERTICAL_DELTA = 0.045; // negative delta (nose closer to eye line)
export const TILT_DOWN_MIN_PITCH_DEG = 8;
export const TILT_DOWN_MAX_PITCH_DEG = 55;
export const TILT_DOWN_MIN_VERTICAL_DELTA = 0.05; // positive delta (nose closer to chin)

export const ENROLLED_FACE_STORAGE_PREFIX = "sentinelexam_enrolled_face_v1:";

// ---------------------------------------------------------------------------
// Local Storage Reference Backup (keyed consistently by userId)
// ---------------------------------------------------------------------------

export interface EnrolledPoseEntry {
  photoDataUrl: string;
  descriptor?: number[] | null;
}

export type EnrolledPosesMap = Partial<Record<RegisteredPoseKey, EnrolledPoseEntry>>;

export interface EnrolledNeutralBaseline {
  yawDeg: number;
  pitchDeg: number;
  ratio: number;
  verticalRatio: number;
}

export interface LocalEnrolledFaceRecord {
  photoDataUrl: string;
  faceDescriptor: number[] | null;
  confidence: number;
  updatedAt: string;
  schemaVersion?: number;
  poses?: EnrolledPosesMap;
  neutralBaseline?: EnrolledNeutralBaseline;
}

function getStorageKey(userId: string): string {
  return `${ENROLLED_FACE_STORAGE_PREFIX}${userId.trim()}`;
}

function isValidDescriptor128(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length === 128 &&
    value.every((n) => typeof n === "number" && Number.isFinite(n))
  );
}

function sanitizePosesMap(raw: unknown): EnrolledPosesMap | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const keys: RegisteredPoseKey[] = ["straight", "left", "right", "up", "down"];
  const cleaned: EnrolledPosesMap = {};
  let hasAny = false;
  for (const key of keys) {
    const entry = obj[key];
    if (!entry || typeof entry !== "object") continue;
    const candidate = entry as { photoDataUrl?: unknown; descriptor?: unknown };
    if (typeof candidate.photoDataUrl !== "string" || !candidate.photoDataUrl) {
      continue;
    }
    cleaned[key] = {
      photoDataUrl: candidate.photoDataUrl,
      descriptor: isValidDescriptor128(candidate.descriptor)
        ? candidate.descriptor
        : null,
    };
    hasAny = true;
  }
  return hasAny ? cleaned : undefined;
}

/**
 * Extracts all unique valid 128-D descriptors from an enrolled face record
 * (primary straight descriptor + all captured 5-angle pose descriptors).
 */
export function getEnrolledPoseDescriptors(
  record: LocalEnrolledFaceRecord | null | undefined,
  fallbackPrimary?: number[] | null
): number[][] {
  const result: number[][] = [];
  if (isValidDescriptor128(fallbackPrimary)) {
    result.push(fallbackPrimary);
  }
  if (record && isValidDescriptor128(record.faceDescriptor)) {
    if (record.faceDescriptor !== fallbackPrimary) {
      result.push(record.faceDescriptor);
    }
  }
  if (record?.poses) {
    const keys: RegisteredPoseKey[] = ["straight", "left", "right", "up", "down"];
    for (const key of keys) {
      const desc = record.poses[key]?.descriptor;
      if (isValidDescriptor128(desc) && !result.includes(desc)) {
        result.push(desc);
      }
    }
  }
  return result;
}

export function saveLocalEnrolledFace(
  userId: string | null | undefined,
  payload: {
    photoDataUrl: string;
    faceDescriptor?: number[] | null;
    confidence?: number;
    poses?: EnrolledPosesMap;
    neutralBaseline?: EnrolledNeutralBaseline;
  }
): boolean {
  if (!userId || !userId.trim() || !payload.photoDataUrl) return false;
  if (typeof window === "undefined") {
    return false;
  }
  try {
    const poses = sanitizePosesMap(payload.poses);
    const record: LocalEnrolledFaceRecord = {
      photoDataUrl: payload.photoDataUrl,
      faceDescriptor:
        Array.isArray(payload.faceDescriptor) && payload.faceDescriptor.length > 0
          ? payload.faceDescriptor
          : null,
      confidence:
        typeof payload.confidence === "number" && Number.isFinite(payload.confidence)
          ? Number(payload.confidence.toFixed(3))
          : 0.9,
      updatedAt: new Date().toISOString(),
      schemaVersion: poses ? 2 : 1,
      ...(poses ? { poses } : {}),
      ...(payload.neutralBaseline ? { neutralBaseline: payload.neutralBaseline } : {}),
    };
    const serialized = JSON.stringify(record);
    const key = getStorageKey(userId);
    let savedAny = false;
    if (typeof window.localStorage !== "undefined") {
      try {
        window.localStorage.setItem(key, serialized);
        savedAny = true;
      } catch {
        // Fallback: save compact straight-only record if quota exceeded
        const compact: LocalEnrolledFaceRecord = {
          photoDataUrl: record.photoDataUrl,
          faceDescriptor: record.faceDescriptor,
          confidence: record.confidence,
          updatedAt: record.updatedAt,
          schemaVersion: 1,
        };
        try {
          window.localStorage.setItem(key, JSON.stringify(compact));
          savedAny = true;
        } catch {
          // Ignore storage quota errors
        }
      }
    }
    if (typeof window.sessionStorage !== "undefined") {
      try {
        window.sessionStorage.setItem(key, serialized);
        savedAny = true;
      } catch {
        // Ignore sessionStorage quota errors
      }
    }
    return savedAny;
  } catch {
    return false;
  }
}

export function loadLocalEnrolledFace(
  userId: string | null | undefined
): LocalEnrolledFaceRecord | null {
  if (!userId || !userId.trim()) return null;
  if (typeof window === "undefined") return null;
  const key = getStorageKey(userId);
  const sources = [
    typeof window.sessionStorage !== "undefined" ? window.sessionStorage : null,
    typeof window.localStorage !== "undefined" ? window.localStorage : null,
  ];
  for (const storage of sources) {
    if (!storage) continue;
    try {
      const raw = storage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as Partial<LocalEnrolledFaceRecord>;
      if (!parsed || typeof parsed.photoDataUrl !== "string" || !parsed.photoDataUrl) {
        continue;
      }
      const faceDescriptor = isValidDescriptor128(parsed.faceDescriptor)
        ? parsed.faceDescriptor
        : null;
      const poses = sanitizePosesMap(parsed.poses);
      return {
        photoDataUrl: parsed.photoDataUrl,
        faceDescriptor,
        confidence:
          typeof parsed.confidence === "number" && Number.isFinite(parsed.confidence)
            ? parsed.confidence
            : 0.9,
        updatedAt:
          typeof parsed.updatedAt === "string"
            ? parsed.updatedAt
            : new Date().toISOString(),
        ...(typeof parsed.schemaVersion === "number"
          ? { schemaVersion: parsed.schemaVersion }
          : {}),
        ...(poses ? { poses } : {}),
        ...(parsed.neutralBaseline ? { neutralBaseline: parsed.neutralBaseline } : {}),
      };
    } catch {
      // Try next storage fallback
    }
  }
  return null;
}

export function clearLocalEnrolledFace(userId: string | null | undefined): void {
  if (!userId || !userId.trim()) return;
  if (typeof window === "undefined") return;
  const key = getStorageKey(userId);
  try {
    if (typeof window.localStorage !== "undefined") {
      window.localStorage.removeItem(key);
    }
    if (typeof window.sessionStorage !== "undefined") {
      window.sessionStorage.removeItem(key);
    }
  } catch {
    // Ignore storage removal errors
  }
}

// ---------------------------------------------------------------------------
// Hardware-Friendly Camera Stream + Frame Readiness
// ---------------------------------------------------------------------------

function isCameraPermissionDenied(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = "name" in err ? String((err as { name?: unknown }).name) : "";
  return (
    name === "NotAllowedError" ||
    name === "PermissionDeniedError" ||
    name === "SecurityError"
  );
}

export function stopMediaStream(stream: MediaStream | null | undefined): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore already stopped tracks
    }
  }
}

/**
 * Pure SSR-safe mobile & iPadOS detection (catches iPadOS 13+ desktop UA with maxTouchPoints > 1).
 */
export function isMobileOrIpadUserAgent(userAgent: string, maxTouchPoints = 0): boolean {
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(userAgent)) return true;
  if (/Macintosh/i.test(userAgent) && maxTouchPoints > 1) return true;
  return false;
}

/**
 * Pure SSR-safe in-app WebView detector (WhatsApp, Facebook, Instagram, TikTok, etc.).
 */
export function isInAppWebViewUserAgent(userAgent: string): boolean {
  return /FBAN|FBAV|FB_IAB|Instagram|WhatsApp|Line\/|Snapchat|BytedanceWebview|TikTok|LinkedInApp|Twitter|; wv\)/i.test(
    userAgent
  );
}

export type FaceScannerErrorKind =
  | "permission"
  | "webview"
  | "timeout"
  | "camera"
  | "generic";

/**
 * Pure actionable error classifier distinguishing permission blocks, in-app WebViews,
 * and slow-network model download timeouts.
 */
export function classifyFaceScannerError(
  err: unknown,
  context?: { userAgent?: string; hasMediaDevices?: boolean }
): { kind: FaceScannerErrorKind; message: string } {
  const errName =
    err && typeof err === "object" && "name" in err
      ? String((err as { name?: unknown }).name)
      : "";
  const errCode =
    err && typeof err === "object" && "code" in err
      ? String((err as { code?: unknown }).code)
      : "";
  const rawMessage = err instanceof Error ? err.message : String(err ?? "");
  const lower = rawMessage.toLowerCase();

  const ua =
    context?.userAgent ??
    (typeof navigator !== "undefined" ? navigator.userAgent : "");
  const hasMediaDevices =
    context?.hasMediaDevices ??
    (typeof navigator !== "undefined" &&
      Boolean(navigator.mediaDevices) &&
      typeof navigator.mediaDevices.getUserMedia === "function");

  if (
    errCode === "PERMISSION_DENIED" ||
    errName === "NotAllowedError" ||
    errName === "PermissionDeniedError" ||
    errName === "SecurityError" ||
    lower.includes("permission") ||
    lower.includes("not allowed") ||
    lower.includes("blocked")
  ) {
    return {
      kind: "permission",
      message:
        "Camera permission is blocked. Tap the lock/AA icon in your browser address bar, set Camera to Allow, and retry — or use Upload Selfie Instead.",
    };
  }

  if (
    errCode === "WEBVIEW_UNSUPPORTED" ||
    (!hasMediaDevices && isInAppWebViewUserAgent(ua)) ||
    lower.includes("in-app browser") ||
    lower.includes("examnova.dev")
  ) {
    return {
      kind: "webview",
      message:
        "In-app browsers (WhatsApp, Facebook, or Instagram) often block camera access. Open examnova.dev in Safari or Chrome, or tap Upload Selfie Instead.",
    };
  }

  if (
    errCode === "MODEL_TIMEOUT" ||
    errCode === "TIMEOUT" ||
    lower.includes("timed out") ||
    lower.includes("took too long") ||
    lower.includes("timeout")
  ) {
    return {
      kind: "timeout",
      message:
        "Slow internet connection: the face scanner took too long to finish downloading. Tap Retry Verification or use Upload Selfie Instead.",
    };
  }

  if (
    !hasMediaDevices ||
    errName === "NotFoundError" ||
    errName === "NotReadableError" ||
    errName === "OverconstrainedError" ||
    lower.includes("camera stream is unavailable")
  ) {
    return {
      kind: "camera",
      message:
        "Could not start the live camera. Close any other app using it, open examnova.dev in Safari or Chrome, or use Upload Selfie Instead.",
    };
  }

  return {
    kind: "generic",
    message:
      rawMessage.trim() ||
      "Could not start face verification. Tap Retry Verification or use Upload Selfie Instead.",
  };
}

/**
 * Lightweight mobile / iPadOS / low-memory device detection helpers for safe inference throttling.
 */
export function isMobileFaceDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  return isMobileOrIpadUserAgent(
    navigator.userAgent,
    typeof navigator.maxTouchPoints === "number" ? navigator.maxTouchPoints : 0
  );
}

export function isLowMemoryMobileDevice(): boolean {
  if (!isMobileFaceDevice()) return false;
  const nav = navigator as Navigator & { deviceMemory?: number; hardwareConcurrency?: number };
  if (typeof nav.deviceMemory === "number" && nav.deviceMemory <= 4) return true;
  if (typeof nav.hardwareConcurrency === "number" && nav.hardwareConcurrency <= 4) return true;
  return false;
}

/**
 * Hardware-friendly front camera stream with automatic fallback:
 * 640x480 ideal (mobile/iOS-safe) -> { facingMode: "user" } -> { video: true }.
 */
export async function requestFastCameraStream(): Promise<MediaStream> {
  if (typeof window !== "undefined" && !window.isSecureContext) {
    const err = new Error(
      "Camera requires a secure HTTPS connection. Open examnova.dev over https:// in Safari or Chrome."
    );
    (err as Error & { code?: string }).code = "WEBVIEW_UNSUPPORTED";
    throw err;
  }
  const hasMediaDevices =
    typeof navigator !== "undefined" &&
    Boolean(navigator.mediaDevices) &&
    typeof navigator.mediaDevices.getUserMedia === "function";

  if (!hasMediaDevices) {
    const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
    const isWebView = isInAppWebViewUserAgent(ua);
    const err = new Error(
      isWebView
        ? "In-app browsers (WhatsApp, Facebook, or Instagram) often block camera access. Open examnova.dev in Safari or Chrome, or tap Upload Selfie Instead."
        : "Live camera streaming is unavailable in this browser. Open examnova.dev in Safari or Chrome, or tap Upload Selfie Instead."
    );
    (err as Error & { code?: string }).code = isWebView
      ? "WEBVIEW_UNSUPPORTED"
      : "CAMERA_UNAVAILABLE";
    throw err;
  }

  const attempts: MediaStreamConstraints[] = [
    {
      video: {
        facingMode: "user",
        width: { ideal: 640 },
        height: { ideal: 480 },
      },
      audio: false,
    },
    { video: { facingMode: "user" }, audio: false },
    { video: true, audio: false },
  ];

  let lastError: unknown;
  for (const constraints of attempts) {
    try {
      return await navigator.mediaDevices.getUserMedia(constraints);
    } catch (err) {
      lastError = err;
      if (isCameraPermissionDenied(err)) {
        const deniedErr = new Error(
          "Camera permission is blocked. Tap the lock/AA icon in your browser address bar, set Camera to Allow, and retry — or use Upload Selfie Instead."
        );
        (deniedErr as Error & { code?: string }).code = "PERMISSION_DENIED";
        throw deniedErr;
      }
    }
  }

  throw new Error(
    lastError instanceof Error
      ? lastError.message
      : "Could not start the camera. Close any other app using it and try again."
  );
}

let sharedWorkCanvas: HTMLCanvasElement | null = null;
let sharedMetricCanvas: HTMLCanvasElement | null = null;
let workCanvasContextLostBound = false;

function attachWebglContextLostHandler(canvas: HTMLCanvasElement): void {
  if (workCanvasContextLostBound) return;
  workCanvasContextLostBound = true;
  canvas.addEventListener(
    "webglcontextlost",
    (event) => {
      event.preventDefault();
      void switchFastDetectorToCpu();
    },
    false
  );
}

function getWorkCanvas(width: number, height: number): HTMLCanvasElement | null {
  if (typeof document === "undefined") return null;
  if (!sharedWorkCanvas) {
    sharedWorkCanvas = document.createElement("canvas");
    workCanvasContextLostBound = false;
    attachWebglContextLostHandler(sharedWorkCanvas);
  }
  if (sharedWorkCanvas.width !== width) sharedWorkCanvas.width = width;
  if (sharedWorkCanvas.height !== height) sharedWorkCanvas.height = height;
  return sharedWorkCanvas;
}

function getMetricCanvas(width: number, height: number): HTMLCanvasElement | null {
  if (typeof document === "undefined") return null;
  if (!sharedMetricCanvas) {
    sharedMetricCanvas = document.createElement("canvas");
  }
  if (sharedMetricCanvas.width !== width) sharedMetricCanvas.width = width;
  if (sharedMetricCanvas.height !== height) sharedMetricCanvas.height = height;
  return sharedMetricCanvas;
}

/**
 * Pure SSR-safe iOS / iPadOS WebKit detector.
 */
export function isIosSafariUserAgent(
  userAgent: string,
  maxTouchPoints = 0,
  platform = ""
): boolean {
  if (/iPhone|iPad|iPod/i.test(userAgent)) return true;
  if (
    (platform === "MacIntel" || /Macintosh/i.test(userAgent)) &&
    maxTouchPoints > 1
  ) {
    return true;
  }
  return false;
}

export function isIosSafariDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  return isIosSafariUserAgent(
    navigator.userAgent,
    typeof navigator.maxTouchPoints === "number" ? navigator.maxTouchPoints : 0,
    navigator.platform || ""
  );
}

/**
 * Pure aspect-preserving canvas dimensions helper (keeps iPhone portrait 480x640 -> 168x224
 * and desktop landscape 640x480 -> 320x240 without squishing or cropping).
 */
export function computeAspectPreservingSize(
  videoWidth: number,
  videoHeight: number,
  maxDimension: number
): { width: number; height: number } {
  const safeW = Number.isFinite(videoWidth) && videoWidth > 0 ? videoWidth : 320;
  const safeH = Number.isFinite(videoHeight) && videoHeight > 0 ? videoHeight : 240;
  const safeMax = Math.max(64, maxDimension);
  const longest = Math.max(safeW, safeH);
  const scale = Math.min(1, safeMax / longest);
  return {
    width: Math.max(64, Math.round(safeW * scale)),
    height: Math.max(64, Math.round(safeH * scale)),
  };
}

/**
 * Pure validator guaranteeing a 128-D face descriptor contains only finite numbers (no NaN/Infinity).
 */
export function isFiniteDescriptor128(desc: unknown): desc is number[] {
  return (
    Array.isArray(desc) &&
    desc.length === 128 &&
    desc.every((v) => typeof v === "number" && Number.isFinite(v))
  );
}

/**
 * Pure tracker deciding when consecutive MediaPipe timeouts trigger automatic fallback to face-api.
 */
export function createMediaPipeFallbackTracker(maxTimeouts = 2) {
  let consecutiveFailures = 0;
  return {
    recordFailure(): boolean {
      consecutiveFailures += 1;
      return consecutiveFailures >= maxTimeouts;
    },
    recordSuccess(): void {
      consecutiveFailures = 0;
    },
    getFailureCount(): number {
      return consecutiveFailures;
    },
    reset(): void {
      consecutiveFailures = 0;
    },
  };
}

export function drawVideoToOffscreenCanvas(
  video: HTMLVideoElement,
  maxWidth = isMobileFaceDevice() ? FAST_MOBILE_FRAME_MAX_WIDTH : FAST_FRAME_MAX_WIDTH,
  maxHeight = isMobileFaceDevice() ? FAST_MOBILE_FRAME_MAX_HEIGHT : FAST_FRAME_MAX_HEIGHT
): HTMLCanvasElement | null {
  if (!video || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
    return null;
  }
  const maxDimension = Math.max(maxWidth, maxHeight);
  const { width: targetW, height: targetH } = computeAspectPreservingSize(
    video.videoWidth,
    video.videoHeight,
    maxDimension
  );
  const canvas = getWorkCanvas(targetW, targetH);
  if (!canvas) return null;
  const ctx = canvas.getContext("2d", { willReadFrequently: false });
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, targetW, targetH);
  return canvas;
}

export interface FrameQualityMetrics {
  brightness: number; // 0..255 mean luminance
  sharpness: number; // edge gradient score (higher = sharper)
}

/**
 * Pure pixel-buffer brightness & sharpness estimator (safe to unit-test in Node/Bun).
 */
export function computeBrightnessAndSharpnessFromRgba(
  data: ArrayLike<number>,
  width: number,
  height: number
): FrameQualityMetrics {
  if (width < 2 || height < 2 || data.length < width * height * 4) {
    return { brightness: 0, sharpness: 0 };
  }

  let lumSum = 0;
  let pixelCount = 0;
  let gradSum = 0;
  let gradCount = 0;

  // Step by 2 pixels for <0.2ms execution on older phones
  for (let y = 0; y < height - 1; y += 2) {
    const rowOffset = y * width * 4;
    const nextRowOffset = (y + 1) * width * 4;
    for (let x = 0; x < width - 1; x += 2) {
      const idx = rowOffset + x * 4;
      const lum =
        0.299 * (data[idx] ?? 0) +
        0.587 * (data[idx + 1] ?? 0) +
        0.114 * (data[idx + 2] ?? 0);
      lumSum += lum;
      pixelCount += 1;

      const rightIdx = idx + 4;
      const downIdx = nextRowOffset + x * 4;
      const lumRight =
        0.299 * (data[rightIdx] ?? 0) +
        0.587 * (data[rightIdx + 1] ?? 0) +
        0.114 * (data[rightIdx + 2] ?? 0);
      const lumDown =
        0.299 * (data[downIdx] ?? 0) +
        0.587 * (data[downIdx + 1] ?? 0) +
        0.114 * (data[downIdx + 2] ?? 0);

      gradSum += Math.abs(lum - lumRight) + Math.abs(lum - lumDown);
      gradCount += 1;
    }
  }

  return {
    brightness: pixelCount > 0 ? Number((lumSum / pixelCount).toFixed(1)) : 0,
    sharpness: gradCount > 0 ? Number((gradSum / gradCount).toFixed(2)) : 0,
  };
}

export function measureVideoFrameQuality(video: HTMLVideoElement): FrameQualityMetrics {
  if (!video || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
    return { brightness: 0, sharpness: 0 };
  }
  const w = 96;
  const h = Math.max(54, Math.round((video.videoHeight / video.videoWidth) * w));
  const canvas = getMetricCanvas(w, h);
  if (!canvas) return { brightness: 0, sharpness: 0 };
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return { brightness: 0, sharpness: 0 };
  try {
    ctx.drawImage(video, 0, 0, w, h);
    const img = ctx.getImageData(0, 0, w, h);
    return computeBrightnessAndSharpnessFromRgba(img.data, w, h);
  } catch {
    return { brightness: 0, sharpness: 0 };
  }
}

export async function waitForVideoFrameReady(
  video: HTMLVideoElement,
  options?: {
    timeoutMs?: number;
    minBrightness?: number;
    requireNonBlack?: boolean;
  }
): Promise<{ ready: boolean; brightness: number; width: number; height: number }> {
  const timeoutMs = options?.timeoutMs ?? FAST_CAMERA_READY_TIMEOUT_MS;
  const minBrightness = options?.minBrightness ?? FAST_MIN_BRIGHTNESS;
  const requireNonBlack = options?.requireNonBlack ?? true;
  const startedAt = Date.now();

  if (video.paused) {
    void video.play().catch(() => {});
  }

  // Wait safely for loadedmetadata or readyState >= 2 first so iOS Safari unlocks dimensions quickly
  if (video.readyState < 2 || video.videoWidth <= 0) {
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        video.removeEventListener("loadedmetadata", done);
        video.removeEventListener("canplay", done);
        video.removeEventListener("playing", done);
        resolve();
      };
      const timer = window.setTimeout(done, Math.min(timeoutMs, FAST_CAMERA_READY_TIMEOUT_MS));
      video.addEventListener("loadedmetadata", done, { once: true });
      video.addEventListener("canplay", done, { once: true });
      video.addEventListener("playing", done, { once: true });
    });
  }

  while (Date.now() - startedAt < timeoutMs) {
    if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
      if (!requireNonBlack) {
        return {
          ready: true,
          brightness: 128,
          width: video.videoWidth,
          height: video.videoHeight,
        };
      }
      const { brightness } = measureVideoFrameQuality(video);
      if (brightness >= minBrightness) {
        return {
          ready: true,
          brightness,
          width: video.videoWidth,
          height: video.videoHeight,
        };
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 80));
  }

  const finalQuality = measureVideoFrameQuality(video);
  return {
    ready:
      video.readyState >= 2 &&
      video.videoWidth > 0 &&
      video.videoHeight > 0 &&
      (!requireNonBlack || finalQuality.brightness >= minBrightness),
    brightness: finalQuality.brightness,
    width: video.videoWidth,
    height: video.videoHeight,
  };
}

// ---------------------------------------------------------------------------
// Singleton Fast Face Detector with Automatic GPU -> CPU Fallback
// ---------------------------------------------------------------------------

interface DetectorState {
  instance: FaceLandmarker | null;
  loadingPromise: Promise<FaceLandmarker> | null;
  cpuFallbackUsed: boolean;
  cpuReloadPromise: Promise<FaceLandmarker | null> | null;
  recentInferenceMs: number[];
}

const detectorState: DetectorState = {
  instance: null,
  loadingPromise: null,
  cpuFallbackUsed: false,
  cpuReloadPromise: null,
  recentInferenceMs: [],
};

function raceWithTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error(message));
    }, ms);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export function computeAdaptiveLoopDelay(inferenceMs: number): number {
  const safeMs = Number.isFinite(inferenceMs) && inferenceMs > 0 ? inferenceMs : 40;
  if (isMobileFaceDevice()) {
    // Enforce a mandatory 220ms breathing gap on iOS/mobile so UI controls stay 100% responsive.
    return Math.max(220, Math.min(320, Math.round(Math.max(220, safeMs * 1.1))));
  }
  return Math.max(100, Math.min(220, Math.round(Math.max(100, safeMs * 1.1))));
}

export async function getFastFaceDetector(
  onProgress?: (status: string) => void
): Promise<FaceLandmarker> {
  if (detectorState.instance) return detectorState.instance;
  if (detectorState.loadingPromise) return detectorState.loadingPromise;

  const isIos = isIosSafariDevice();
  const preferCpu = isMobileFaceDevice();
  if (preferCpu) {
    detectorState.cpuFallbackUsed = true;
  }

  detectorState.loadingPromise = raceWithTimeout(
    (async () => {
      try {
        const detector = await loadHeadGazeTracker(onProgress, {
          preferCpu,
          runningMode: isIos ? "IMAGE" : "VIDEO",
          timeoutMs: FAST_MODEL_INIT_TIMEOUT_MS,
        });
        detectorState.instance = detector;
        return detector;
      } catch (err) {
        detectorState.loadingPromise = null;
        throw err;
      }
    })(),
    FAST_MODEL_INIT_TIMEOUT_MS,
    "Slow internet connection: the face scanner took too long to finish downloading. Tap Retry Verification or use Upload Selfie Instead."
  ).catch((err) => {
    detectorState.loadingPromise = null;
    if (err && typeof err === "object" && !("code" in err)) {
      (err as Error & { code?: string }).code = "MODEL_TIMEOUT";
    }
    throw err;
  });

  return detectorState.loadingPromise;
}

/**
 * Releases the MediaPipe FaceLandmarker instance and resets cached state so
 * 100% of WASM/GPU memory is freed before starting TF.js / face-api extraction.
 */
export function closeFastFaceDetector(): void {
  closeHeadGazeTracker();
  detectorState.instance = null;
  detectorState.loadingPromise = null;
  detectorState.cpuReloadPromise = null;
  detectorState.recentInferenceMs = [];
  detectorState.cpuFallbackUsed = false;
  releaseSharedFaceCanvases();
}

export async function switchFastDetectorToCpu(): Promise<FaceLandmarker | null> {
  if (detectorState.cpuFallbackUsed && detectorState.instance) {
    return detectorState.instance;
  }
  if (detectorState.cpuReloadPromise) return detectorState.cpuReloadPromise;

  detectorState.cpuFallbackUsed = true;
  detectorState.recentInferenceMs = [];
  detectorState.cpuReloadPromise = (async () => {
    try {
      const cpuDetector = await reloadHeadGazeTrackerCpuFallback();
      detectorState.instance = cpuDetector;
      detectorState.loadingPromise = Promise.resolve(cpuDetector);
      return cpuDetector;
    } catch {
      return detectorState.instance;
    } finally {
      detectorState.cpuReloadPromise = null;
    }
  })();

  return detectorState.cpuReloadPromise;
}

/**
 * Tracks per-tick inference latency; if 3 consecutive ticks average > 400ms,
 * automatically switches the shared singleton detector to CPU delegate.
 */
export function recordDetectorInferenceTime(durationMs: number): boolean {
  if (detectorState.cpuFallbackUsed || !Number.isFinite(durationMs)) {
    return false;
  }
  detectorState.recentInferenceMs.push(durationMs);
  if (detectorState.recentInferenceMs.length > FAST_SLOW_TICK_WINDOW) {
    detectorState.recentInferenceMs.shift();
  }
  if (detectorState.recentInferenceMs.length === FAST_SLOW_TICK_WINDOW) {
    const avg =
      detectorState.recentInferenceMs.reduce((sum, v) => sum + v, 0) /
      FAST_SLOW_TICK_WINDOW;
    if (avg > FAST_SLOW_INFERENCE_MS) {
      return true;
    }
  }
  return false;
}

export interface AdaptiveFaceDetectionTick {
  faceLandmarks: NormalizedLandmark[][];
  facialTransformationMatrixes?: Array<{ data: number[] | Float32Array }>;
  inferenceMs: number;
  canvasWidth: number;
  canvasHeight: number;
}

/**
 * Runs a single downscaled detection pass via the reusable offscreen 2D canvas ONLY
 * (never passes live <video> directly to MediaPipe). On iOS Safari uses IMAGE mode
 * with `detector.detect(canvas)` to eliminate WebKit detectForVideo freezes.
 */
export async function detectFacesFast(
  video: HTMLVideoElement,
  detector: FaceLandmarker
): Promise<AdaptiveFaceDetectionTick | null> {
  if (!video || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
    return null;
  }
  const offscreen = drawVideoToOffscreenCanvas(video);
  if (!offscreen) {
    return null;
  }
  const useImageMode =
    isIosSafariDevice() || getActiveHeadGazeTrackerRunningMode() === "IMAGE";
  const startedAt = performance.now();

  try {
    // Hard 3500ms per-frame Promise.race timeout prevents slow frames from stalling the loop
    const raw = await raceWithTimeout(
      Promise.resolve().then(() =>
        useImageMode
          ? detector.detect(offscreen)
          : detector.detectForVideo(offscreen as unknown as HTMLVideoElement, startedAt)
      ),
      FAST_FRAME_INFERENCE_TIMEOUT_MS,
      "Frame face inference timed out."
    );
    const inferenceMs = Math.max(1, performance.now() - startedAt);
    if (recordDetectorInferenceTime(inferenceMs)) {
      void switchFastDetectorToCpu();
    }
    return {
      faceLandmarks: raw.faceLandmarks ?? [],
      facialTransformationMatrixes: raw.facialTransformationMatrixes,
      inferenceMs,
      canvasWidth: offscreen.width,
      canvasHeight: offscreen.height,
    };
  } catch {
    if (!detectorState.cpuFallbackUsed) {
      const cpu = await raceWithTimeout(
        switchFastDetectorToCpu(),
        FAST_MODEL_INIT_TIMEOUT_MS,
        "CPU fallback init timed out."
      ).catch(() => null);
      if (cpu) {
        try {
          const retryStart = performance.now();
          const retryImageMode =
            isIosSafariDevice() || getActiveHeadGazeTrackerRunningMode() === "IMAGE";
          const raw = await raceWithTimeout(
            Promise.resolve().then(() =>
              retryImageMode
                ? cpu.detect(offscreen)
                : cpu.detectForVideo(offscreen as unknown as HTMLVideoElement, retryStart)
            ),
            FAST_FRAME_INFERENCE_TIMEOUT_MS,
            "CPU fallback inference timed out."
          );
          return {
            faceLandmarks: raw.faceLandmarks ?? [],
            facialTransformationMatrixes: raw.facialTransformationMatrixes,
            inferenceMs: Math.max(1, performance.now() - retryStart),
            canvasWidth: offscreen.width,
            canvasHeight: offscreen.height,
          };
        } catch {
          return null;
        }
      }
    }
    return null;
  }
}

export function releaseSharedFaceCanvases(): void {
  if (sharedWorkCanvas) {
    sharedWorkCanvas.width = 0;
    sharedWorkCanvas.height = 0;
    sharedWorkCanvas = null;
    workCanvasContextLostBound = false;
  }
  if (sharedMetricCanvas) {
    sharedMetricCanvas.width = 0;
    sharedMetricCanvas.height = 0;
    sharedMetricCanvas = null;
  }
}

/**
 * Non-overlapping adaptive `setTimeout` runner wrapped in `try/finally` with an
 * explicit inference mutex lock so two vision passes never overlap on mobile.
 */
export function startAdaptiveFaceLoop(
  tick: () => Promise<number | void> | number | void,
  initialDelayMs = 150,
  options?: { isInferringRef?: { current: boolean } }
): () => void {
  let stopped = false;
  let timerId: number | null = null;
  const fallbackLock = { current: false };
  const lockRef = options?.isInferringRef ?? fallbackLock;

  const schedule = (delay: number) => {
    if (stopped) return;
    timerId = window.setTimeout(runOnce, delay);
  };

  const runOnce = async () => {
    if (stopped) return;
    if (lockRef.current) {
      schedule(isMobileFaceDevice() ? 240 : 150);
      return;
    }
    lockRef.current = true;
    let nextDelay = isMobileFaceDevice()
      ? Math.max(220, Math.min(300, initialDelayMs))
      : Math.max(150, initialDelayMs);
    try {
      const res = await tick();
      if (typeof res === "number" && Number.isFinite(res)) {
        nextDelay = computeAdaptiveLoopDelay(res);
      }
    } catch {
      nextDelay = isMobileFaceDevice() ? 280 : 180;
    } finally {
      lockRef.current = false;
      // Yield a macrotask so button taps/scrolls are always processed between frames.
      if (!stopped) {
        schedule(nextDelay);
      }
    }
  };

  schedule(isMobileFaceDevice() ? Math.max(220, Math.min(300, initialDelayMs)) : Math.min(120, initialDelayMs));

  return () => {
    stopped = true;
    if (timerId !== null) {
      window.clearTimeout(timerId);
      timerId = null;
    }
  };
}

// ---------------------------------------------------------------------------
// Pose Estimation (3D Matrix + 2D Landmark Symmetry Fallback)
// ---------------------------------------------------------------------------

export interface FaceBoxNormalized {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
}

export interface PoseReading {
  yawDeg: number; // mirrored screen-space: negative = ← Left, positive = → Right
  pitchDeg: number; // positive = up, negative = down
  faceTurnRatio: number; // mirrored screen-space: negative = ← Left, positive = → Right
  screenYawOffset?: number; // explicit screenX offset (nose vs face mid) ÷ faceWidth: < 0 Left, > 0 Right
  isMirrored?: boolean;
  verticalRatio?: number; // (nose.y - eyeMid.y) / (chin.y - eyeMid.y); lower = looking UP, higher = looking DOWN
  used3DMatrix: boolean;
  box: FaceBoxNormalized;
}

export function computeFaceBox(landmarks: NormalizedLandmark[]): FaceBoxNormalized {
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  for (let i = 0; i < landmarks.length; i += 1) {
    const p = landmarks[i];
    if (!p) continue;
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  if (minX > maxX || minY > maxY) {
    return {
      minX: 0.25,
      minY: 0.2,
      maxX: 0.75,
      maxY: 0.8,
      width: 0.5,
      height: 0.6,
      centerX: 0.5,
      centerY: 0.5,
    };
  }
  const width = Math.max(0.01, maxX - minX);
  const height = Math.max(0.01, maxY - minY);
  return {
    minX,
    minY,
    maxX,
    maxY,
    width,
    height,
    centerX: (minX + maxX) * 0.5,
    centerY: (minY + maxY) * 0.5,
  };
}

/**
 * Explicit screen-space horizontal offset matching the mirrored selfie preview:
 *   screenX(lm) = isMirrored ? 1 - lm.x : lm.x
 *   • Turning toward ← Turn Left  (nose moves LEFT on screen)  -> NEGATIVE (< 0)
 *   • Turning toward → Turn Right (nose moves RIGHT on screen) -> POSITIVE (> 0)
 */
export function computeScreenSpaceYawOffset(
  landmarks: NormalizedLandmark[],
  isMirrored = true
): number {
  const nose = landmarks[1];
  const cheekA = landmarks[234];
  const cheekB = landmarks[454];
  const eyeA = landmarks[33];
  const eyeB = landmarks[263];
  if (!nose || (!cheekA && !eyeA) || (!cheekB && !eyeB)) return 0;

  const toScreenX = (x: number) => (isMirrored ? 1 - x : x);
  const noseX = toScreenX(nose.x);

  const cheekSpan =
    cheekA && cheekB ? Math.abs(toScreenX(cheekA.x) - toScreenX(cheekB.x)) : 0;
  const eyeSpan =
    eyeA && eyeB ? Math.abs(toScreenX(eyeA.x) - toScreenX(eyeB.x)) : 0;
  const faceWidth = Math.max(cheekSpan, eyeSpan * 1.6, 0.08);

  let cheekOffset = 0;
  let cheekWeight = 0;
  if (cheekA && cheekB) {
    const cheekMidX = (toScreenX(cheekA.x) + toScreenX(cheekB.x)) * 0.5;
    cheekOffset = (noseX - cheekMidX) / faceWidth;
    cheekWeight = 0.6;
  }

  let eyeOffset = 0;
  let eyeWeight = 0;
  if (eyeA && eyeB) {
    const eyeMidX = (toScreenX(eyeA.x) + toScreenX(eyeB.x)) * 0.5;
    eyeOffset = (noseX - eyeMidX) / faceWidth;
    eyeWeight = 0.4;
  }

  const totalWeight = cheekWeight + eyeWeight;
  if (totalWeight <= 0) return 0;
  return Number(((cheekOffset * cheekWeight + eyeOffset * eyeWeight) / totalWeight).toFixed(4));
}

/**
 * Pure 2D nose-to-cheek symmetry ratio fallback normalized to screen-space.
 * Sign convention: negative (< 0) = ← Left on preview, positive (> 0) = → Right on preview.
 */
export function compute2DSymmetryYawRatio(
  landmarks: NormalizedLandmark[],
  isMirrored = true
): number {
  const nose = landmarks[1];
  const rawA = landmarks[234];
  const rawB = landmarks[454];
  if (!nose || !rawA || !rawB) return 0;

  const toScreenX = (x: number) => (isMirrored ? 1 - x : x);
  const noseX = toScreenX(nose.x);
  const ax = toScreenX(rawA.x);
  const bx = toScreenX(rawB.x);

  // Assign whichever cheek is actually on the viewer-LEFT / viewer-RIGHT side of screen
  const screenLeftX = ax <= bx ? ax : bx;
  const screenLeftY = ax <= bx ? rawA.y : rawB.y;
  const screenRightX = ax <= bx ? bx : ax;
  const screenRightY = ax <= bx ? rawB.y : rawA.y;

  const dToScreenLeft = Math.hypot(noseX - screenLeftX, nose.y - screenLeftY);
  const dToScreenRight = Math.hypot(noseX - screenRightX, nose.y - screenRightY);
  const denom = Math.max(1e-4, dToScreenLeft + dToScreenRight);
  // Closer to screen-left edge -> dToScreenLeft < dToScreenRight -> NEGATIVE (< 0)
  return Number(((dToScreenLeft - dToScreenRight) / denom).toFixed(4));
}

/**
 * Normalized 2D vertical tilt ratio: `(noseTip.y - eyeMid.y) / max(0.001, chin.y - eyeMid.y)`.
 * Looking UP moves the nose closer to the eye line (smaller / negative delta);
 * looking DOWN moves the nose closer to the chin (larger / positive delta).
 */
export function compute2DVerticalRatio(landmarks: NormalizedLandmark[]): number {
  const nose = landmarks[1];
  const leftEye = landmarks[33];
  const rightEye = landmarks[263];
  const chin = landmarks[152];
  if (!nose || !leftEye || !rightEye || !chin) {
    return REGISTRATION_DEFAULT_VERTICAL_RATIO;
  }
  const eyeMidY = (leftEye.y + rightEye.y) * 0.5;
  const span = Math.max(0.001, chin.y - eyeMidY);
  return Number(clamp((nose.y - eyeMidY) / span, 0.05, 0.95).toFixed(4));
}

export function compute2DPitchDegFallback(landmarks: NormalizedLandmark[]): number {
  const nose = landmarks[1];
  const leftEye = landmarks[33];
  const rightEye = landmarks[263];
  const forehead = landmarks[10];
  const chin = landmarks[152];
  if (!nose || !leftEye || !rightEye || !forehead || !chin) return 0;
  const eyeMidY = (leftEye.y + rightEye.y) * 0.5;
  const faceH = Math.max(0.05, chin.y - forehead.y);
  const ratio = (nose.y - eyeMidY) / faceH;
  // Neutral straight ratio is ~0.27; smaller ratio = tilted UP (+), larger = DOWN (-)
  return Number(((0.27 - ratio) * 140).toFixed(1));
}

export function computePoseFromLandmarks(
  landmarks: NormalizedLandmark[],
  matrixData?: number[] | Float32Array | null,
  videoWidth = 320,
  videoHeight = 240,
  options?: { isMirrored?: boolean }
): PoseReading {
  const isMirrored = options?.isMirrored ?? true;
  const box = computeFaceBox(landmarks);
  const screenYawOffset = computeScreenSpaceYawOffset(landmarks, isMirrored);
  const ratioFallback = compute2DSymmetryYawRatio(landmarks, isMirrored);
  const blended = computeBlendedFaceTurnRatio(landmarks, videoWidth, videoHeight);

  // Align blended ratio sign strictly to mirrored screen-space coordinates
  let faceTurnRatio =
    Math.abs(blended.faceTurnRatio) > 0.001 ? blended.faceTurnRatio : ratioFallback;
  if (
    Math.abs(screenYawOffset) >= 0.035 &&
    Math.abs(faceTurnRatio) >= 0.025 &&
    Math.sign(faceTurnRatio) !== Math.sign(screenYawOffset)
  ) {
    faceTurnRatio = -faceTurnRatio;
  }

  const verticalRatio = compute2DVerticalRatio(landmarks);

  const euler = extractEulerAnglesFromMatrix(
    matrixData,
    landmarks,
    videoWidth,
    videoHeight
  );

  if (euler) {
    let yawDeg = euler.yawDeg;
    // Guarantee 3D yaw sign always agrees with what the user sees on the mirrored preview
    if (
      Math.abs(screenYawOffset) >= 0.035 &&
      Math.abs(yawDeg) >= 3 &&
      Math.sign(yawDeg) !== Math.sign(screenYawOffset)
    ) {
      yawDeg = -yawDeg;
    }
    return {
      yawDeg: Number(yawDeg.toFixed(2)),
      pitchDeg: euler.pitchDeg,
      faceTurnRatio,
      screenYawOffset,
      isMirrored,
      verticalRatio,
      used3DMatrix: true,
      box,
    };
  }

  const derivedYawDeg =
    Math.abs(screenYawOffset) >= 0.001
      ? screenYawOffset * 135
      : faceTurnRatio * 88;

  return {
    yawDeg: Number(clamp(derivedYawDeg, -85, 85).toFixed(1)),
    pitchDeg: compute2DPitchDegFallback(landmarks),
    faceTurnRatio,
    screenYawOffset,
    isMirrored,
    verticalRatio,
    used3DMatrix: false,
    box,
  };
}

// ---------------------------------------------------------------------------
// Smooth 5-Step Cumulative Registration State Machine (Zero Hard-Reset Drops)
// ---------------------------------------------------------------------------

export interface RegistrationProgressState {
  stepIndex: 0 | 1 | 2 | 3 | 4;
  capturedMs: number;
  pausedMs: number;
  absentMs: number;
  neutralYawSamples: number[];
  neutralPitchSamples: number[];
  neutralRatioSamples: number[];
  neutralScreenYawSamples: number[];
  neutralVerticalRatioSamples: number[];
  neutralYawDeg: number;
  neutralPitchDeg: number;
  neutralRatio: number;
  neutralScreenYawOffset: number;
  neutralVerticalRatio: number;
  calibrated: boolean;
  stepCompleted: boolean;
  allCompleted: boolean;
  coachHint: string;
}

export function createRegistrationState(): RegistrationProgressState {
  return {
    stepIndex: 0,
    capturedMs: 0,
    pausedMs: 0,
    absentMs: 0,
    neutralYawSamples: [],
    neutralPitchSamples: [],
    neutralRatioSamples: [],
    neutralScreenYawSamples: [],
    neutralVerticalRatioSamples: [],
    neutralYawDeg: 0,
    neutralPitchDeg: 0,
    neutralRatio: 0,
    neutralScreenYawOffset: 0,
    neutralVerticalRatio: REGISTRATION_DEFAULT_VERTICAL_RATIO,
    calibrated: false,
    stepCompleted: false,
    allCompleted: false,
    coachHint: "",
  };
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((acc, v) => acc + v, 0) / values.length;
}

export interface StepRegistrationResult {
  state: RegistrationProgressState;
  stepProgress: number; // 0..1
  overallPercent: number; // 0..100
  justCompletedStep: RegistrationStepId | null;
  activeStepId: RegistrationStepId;
  shouldCaptureFrontalCandidate: boolean;
  shouldCapturePoseCandidate: boolean;
  inTargetZone: boolean;
}

/**
 * Pure, deterministic 5-step registration progress engine (Straight -> Left -> Right -> Up -> Down):
 * - Wall-clock duration (`450ms` per step) safe at ~3 FPS mobile inference.
 * - `350ms` grace buffer prevents a single noisy/missed frame from resetting progress.
 * - Locks relative baseline yaw/pitch/screen-offset at Step 1 (Center) completion.
 * - Accepts wide head turns up to `55°+` with OR-based yaw/screen-offset matching.
 */
export function stepRegistrationProgress(
  prev: RegistrationProgressState,
  reading: PoseReading | null,
  elapsedMsRaw: number,
  options?: { multipleFaces?: boolean }
): StepRegistrationResult {
  // Allow full mobile 3 FPS frame intervals (300–650ms) without truncating wall-clock hold time
  const dt = clamp(Number.isFinite(elapsedMsRaw) ? elapsedMsRaw : 180, 16, 650);
  const next: RegistrationProgressState = {
    ...prev,
    neutralYawSamples: prev.neutralYawSamples.slice(),
    neutralPitchSamples: prev.neutralPitchSamples.slice(),
    neutralRatioSamples: prev.neutralRatioSamples.slice(),
    neutralScreenYawSamples: prev.neutralScreenYawSamples.slice(),
    neutralVerticalRatioSamples: prev.neutralVerticalRatioSamples.slice(),
    stepCompleted: false,
  };

  if (prev.allCompleted) {
    return {
      state: next,
      stepProgress: 1,
      overallPercent: 100,
      justCompletedStep: null,
      activeStepId: "down",
      shouldCaptureFrontalCandidate: false,
      shouldCapturePoseCandidate: false,
      inTargetZone: true,
    };
  }

  const currentStep = REGISTRATION_STEPS[next.stepIndex];
  const computeOverall = (s: RegistrationProgressState) => {
    const stepFrac = clamp(s.capturedMs / REGISTRATION_STEP_TARGET_MS, 0, 1);
    return Math.round(((s.stepIndex + stepFrac) / REGISTRATION_STEPS.length) * 100);
  };

  const applyNotInZone = (hint: string): StepRegistrationResult => {
    next.pausedMs += dt;
    next.absentMs += dt;
    next.coachHint = hint;

    // 350ms grace window: never drop progress on a single noisy/missed frame on mobile
    if (next.absentMs > REGISTRATION_PAUSE_GRACE_MS && next.capturedMs > 0) {
      const decayMs =
        (REGISTRATION_DECAY_PCT_PER_SEC / 100) * REGISTRATION_STEP_TARGET_MS * (dt / 1000);
      next.capturedMs = Math.max(0, next.capturedMs - decayMs);
    }

    return {
      state: next,
      stepProgress: clamp(next.capturedMs / REGISTRATION_STEP_TARGET_MS, 0, 1),
      overallPercent: computeOverall(next),
      justCompletedStep: null,
      activeStepId: currentStep.id,
      shouldCaptureFrontalCandidate: false,
      shouldCapturePoseCandidate: false,
      inTargetZone: false,
    };
  };

  if (options?.multipleFaces) {
    return applyNotInZone("Only one person should be in frame");
  }

  if (!reading) {
    return applyNotInZone("Center your face inside the circle");
  }

  // Distance/size check (forgiving)
  if (reading.box.width < STRAIGHT_MIN_FACE_WIDTH) {
    return applyNotInZone("Move slightly closer to the camera");
  }

  const liveVerticalRatio =
    typeof reading.verticalRatio === "number" && Number.isFinite(reading.verticalRatio)
      ? reading.verticalRatio
      : REGISTRATION_DEFAULT_VERTICAL_RATIO;
  const liveScreenYawOffset =
    typeof reading.screenYawOffset === "number" && Number.isFinite(reading.screenYawOffset)
      ? reading.screenYawOffset
      : 0;

  // Continuously collect neutral samples while centered in Step 1 so the baseline
  // locked when Step 1 succeeds reflects the user's true resting head pose.
  const commitNeutralBaseline = () => {
    if (next.neutralYawSamples.length > 0) {
      next.neutralYawDeg = clamp(
        mean(next.neutralYawSamples),
        -REGISTRATION_MAX_NEUTRAL_CLAMP_DEG,
        REGISTRATION_MAX_NEUTRAL_CLAMP_DEG
      );
      next.neutralPitchDeg = clamp(
        mean(next.neutralPitchSamples),
        -REGISTRATION_MAX_NEUTRAL_CLAMP_DEG,
        REGISTRATION_MAX_NEUTRAL_CLAMP_DEG
      );
      next.neutralRatio = clamp(
        mean(next.neutralRatioSamples),
        -REGISTRATION_MAX_NEUTRAL_RATIO_CLAMP,
        REGISTRATION_MAX_NEUTRAL_RATIO_CLAMP
      );
      next.neutralScreenYawOffset = clamp(
        mean(next.neutralScreenYawSamples),
        -0.18,
        0.18
      );
      next.neutralVerticalRatio = clamp(
        mean(next.neutralVerticalRatioSamples),
        0.18,
        0.62
      );
      next.calibrated = true;
    }
  };

  const yawDelta = reading.yawDeg - next.neutralYawDeg;
  const pitchDelta = reading.pitchDeg - next.neutralPitchDeg; // positive = UP, negative = DOWN
  const ratioDelta = reading.faceTurnRatio - next.neutralRatio;
  const screenOffsetDelta = liveScreenYawOffset - next.neutralScreenYawOffset;
  const verticalDelta = liveVerticalRatio - next.neutralVerticalRatio; // negative = UP, positive = DOWN

  let inTargetZone = false;
  let hint = "";

  if (currentStep.id === "center") {
    const yawOk =
      Math.abs(yawDelta) <= STRAIGHT_MAX_YAW_DEG &&
      Math.abs(screenOffsetDelta) <= STRAIGHT_MAX_RATIO_DELTA;
    const pitchOk = Math.abs(pitchDelta) <= STRAIGHT_MAX_PITCH_DEG;
    const centeredOk =
      reading.box.centerX >= 0.15 &&
      reading.box.centerX <= 0.85 &&
      reading.box.centerY >= 0.12 &&
      reading.box.centerY <= 0.88;

    if (yawOk && pitchOk && centeredOk) {
      inTargetZone = true;
      hint = "Face detected — hold steady...";
      next.neutralYawSamples.push(reading.yawDeg);
      next.neutralPitchSamples.push(reading.pitchDeg);
      next.neutralRatioSamples.push(reading.faceTurnRatio);
      next.neutralScreenYawSamples.push(liveScreenYawOffset);
      next.neutralVerticalRatioSamples.push(liveVerticalRatio);
      if (next.neutralYawSamples.length > 8) {
        next.neutralYawSamples.shift();
        next.neutralPitchSamples.shift();
        next.neutralRatioSamples.shift();
        next.neutralScreenYawSamples.shift();
        next.neutralVerticalRatioSamples.shift();
      }
      if (!next.calibrated && next.neutralYawSamples.length >= REGISTRATION_CALIBRATION_FRAMES) {
        commitNeutralBaseline();
      }
    } else if (!centeredOk) {
      hint = "Center your face in the oval";
    } else if (!yawOk) {
      hint = "Look straight ahead at the camera";
    } else {
      hint = pitchDelta > 0 ? "Lower your chin slightly" : "Lift your chin slightly";
    }
  } else if (currentStep.id === "left") {
    // Mirrored screen-space LEFT = NEGATIVE delta (nose moves toward left edge of preview)
    const turnedLeftByYaw = reading.used3DMatrix && -yawDelta >= TURN_MIN_YAW_DEG;
    const turnedLeftByOffset = -screenOffsetDelta >= TURN_MIN_RATIO_DELTA;
    const turnedLeftByRatio = -ratioDelta >= TURN_MIN_RATIO_DELTA;
    const turnedRightStrong =
      (reading.used3DMatrix && yawDelta >= TURN_MIN_YAW_DEG) ||
      screenOffsetDelta >= TURN_MIN_RATIO_DELTA;

    if (
      (turnedLeftByYaw || turnedLeftByOffset || turnedLeftByRatio) &&
      !turnedRightStrong
    ) {
      inTargetZone = true;
      hint = "Great — holding left...";
    } else if (turnedRightStrong) {
      hint = "Turn the other way →";
    } else {
      hint = "← Slowly turn slightly left";
    }
  } else if (currentStep.id === "right") {
    // Mirrored screen-space RIGHT = POSITIVE delta (nose moves toward right edge of preview)
    const turnedRightByYaw = reading.used3DMatrix && yawDelta >= TURN_MIN_YAW_DEG;
    const turnedRightByOffset = screenOffsetDelta >= TURN_MIN_RATIO_DELTA;
    const turnedRightByRatio = ratioDelta >= TURN_MIN_RATIO_DELTA;
    const turnedLeftStrong =
      (reading.used3DMatrix && -yawDelta >= TURN_MIN_YAW_DEG) ||
      -screenOffsetDelta >= TURN_MIN_RATIO_DELTA;

    if (
      (turnedRightByYaw || turnedRightByOffset || turnedRightByRatio) &&
      !turnedLeftStrong
    ) {
      inTargetZone = true;
      hint = "Great — holding right...";
    } else if (turnedLeftStrong) {
      hint = "← Turn the other way";
    } else {
      hint = "Slowly turn slightly right →";
    }
  } else if (currentStep.id === "up") {
    // Looking UP: verticalDelta <= -0.045 OR 3D pitchDelta >= +8° (accept wide tilts up to 55°+)
    const upByRatio =
      typeof reading.verticalRatio === "number" &&
      verticalDelta <= -TILT_UP_MIN_VERTICAL_DELTA &&
      verticalDelta >= -0.45;
    const upBy3D =
      reading.used3DMatrix &&
      pitchDelta >= TILT_UP_MIN_PITCH_DEG &&
      pitchDelta <= TILT_UP_MAX_PITCH_DEG + 15;
    const lookingDown =
      (reading.used3DMatrix && pitchDelta <= -TILT_DOWN_MIN_PITCH_DEG) ||
      verticalDelta >= TILT_DOWN_MIN_VERTICAL_DELTA;

    if ((upByRatio || upBy3D) && !lookingDown) {
      inTargetZone = true;
      hint = "Great — holding up...";
    } else if (lookingDown) {
      hint = "Tilt upward instead ↑";
    } else {
      hint = "↑ Gently tilt your chin upward";
    }
  } else {
    // Looking DOWN: verticalDelta >= +0.05 OR 3D -pitchDelta >= +8° (accept wide tilts up to 55°+)
    const downByRatio =
      typeof reading.verticalRatio === "number" &&
      verticalDelta >= TILT_DOWN_MIN_VERTICAL_DELTA &&
      verticalDelta <= 0.5;
    const downPitchMag = -pitchDelta;
    const downBy3D =
      reading.used3DMatrix &&
      downPitchMag >= TILT_DOWN_MIN_PITCH_DEG &&
      downPitchMag <= TILT_DOWN_MAX_PITCH_DEG + 15;
    const lookingUp =
      (reading.used3DMatrix && pitchDelta >= TILT_UP_MIN_PITCH_DEG) ||
      verticalDelta <= -TILT_UP_MIN_VERTICAL_DELTA;

    if ((downByRatio || downBy3D) && !lookingUp) {
      inTargetZone = true;
      hint = "Great — holding down...";
    } else if (lookingUp) {
      hint = "Tilt downward instead ↓";
    } else {
      hint = "↓ Gently tilt your chin downward";
    }
  }

  if (!inTargetZone) {
    return applyNotInZone(hint);
  }

  next.pausedMs = 0;
  next.absentMs = 0;
  next.capturedMs = Math.min(REGISTRATION_STEP_TARGET_MS, next.capturedMs + dt);
  next.coachHint = hint;

  const shouldCapturePoseCandidate = next.capturedMs >= 60;
  const shouldCaptureFrontalCandidate =
    currentStep.id === "center" && shouldCapturePoseCandidate;

  if (next.capturedMs >= REGISTRATION_STEP_TARGET_MS) {
    const completedId = currentStep.id;
    next.stepCompleted = true;

    // Lock the exact neutral resting baseline when Step 1 (Center) succeeds
    if (completedId === "center") {
      commitNeutralBaseline();
    }

    const maxStepIndex = REGISTRATION_STEPS.length - 1;
    if (next.stepIndex < maxStepIndex) {
      next.stepIndex = (next.stepIndex + 1) as 0 | 1 | 2 | 3 | 4;
      next.capturedMs = 0;
      next.pausedMs = 0;
      next.absentMs = 0;
      const nextId = REGISTRATION_STEPS[next.stepIndex].id;
      next.coachHint =
        completedId === "center"
          ? "Step 1/5 Verified ✓ — Slowly turn left"
          : nextId === "left"
            ? "← Slowly turn slightly left"
            : nextId === "right"
              ? "Slowly turn slightly right →"
              : nextId === "up"
                ? "↑ Gently tilt your chin upward"
                : "↓ Gently tilt your chin downward";
      return {
        state: next,
        stepProgress: 0,
        overallPercent: computeOverall(next),
        justCompletedStep: completedId,
        activeStepId: completedId,
        shouldCaptureFrontalCandidate,
        shouldCapturePoseCandidate,
        inTargetZone: true,
      };
    }

    next.allCompleted = true;
    next.coachHint = "Face registration complete!";
    return {
      state: next,
      stepProgress: 1,
      overallPercent: 100,
      justCompletedStep: completedId,
      activeStepId: completedId,
      shouldCaptureFrontalCandidate: false,
      shouldCapturePoseCandidate,
      inTargetZone: true,
    };
  }

  return {
    state: next,
    stepProgress: clamp(next.capturedMs / REGISTRATION_STEP_TARGET_MS, 0, 1),
    overallPercent: computeOverall(next),
    justCompletedStep: null,
    activeStepId: currentStep.id,
    shouldCaptureFrontalCandidate,
    shouldCapturePoseCandidate,
    inTargetZone: true,
  };
}

// ---------------------------------------------------------------------------
// High-Quality Padded Frontal Frame Capture + Side-by-Side Composite Builder
// ---------------------------------------------------------------------------

export interface CapturedFrontalCandidate {
  dataUrl: string;
  brightness: number;
  sharpness: number;
  centeredScore: number;
  qualityScore: number;
  canvas?: HTMLCanvasElement;
}

/**
 * Captures a compact `224x224` JPEG (`0.78`) with generous `45%` head padding
 * around the detected face box, scored for sharpness, brightness, and centering.
 */
export function captureBestFrontalFrame(
  video: HTMLVideoElement,
  faceBox?: FaceBoxNormalized | null,
  options?: { size?: number; quality?: number }
): CapturedFrontalCandidate | null {
  if (
    typeof document === "undefined" ||
    !video ||
    video.readyState < 2 ||
    video.videoWidth <= 0 ||
    video.videoHeight <= 0
  ) {
    return null;
  }

  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const size = options?.size ?? 224;
  const quality = options?.quality ?? 0.78;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  let sx = 0;
  let sy = 0;
  let sw = Math.min(vw, vh);
  let sh = sw;

  if (faceBox) {
    const bw = faceBox.width * vw;
    const bh = faceBox.height * vh;
    const baseSide = Math.max(bw, bh);
    // Generous 45% padding around head & hairline
    const paddedSide = Math.min(Math.max(vw, vh), baseSide * 1.45);
    const side = Math.max(Math.min(vw, vh) * 0.45, Math.min(paddedSide, Math.min(vw, vh)));
    const cx = faceBox.centerX * vw;
    const cy = faceBox.centerY * vh - bh * 0.06; // slightly lift crop for forehead
    sx = clamp(cx - side * 0.5, 0, Math.max(0, vw - side));
    sy = clamp(cy - side * 0.5, 0, Math.max(0, vh - side));
    sw = side;
    sh = side;
  } else {
    sx = (vw - sw) * 0.5;
    sy = (vh - sh) * 0.5;
  }

  ctx.fillStyle = "#0f172a";
  ctx.fillRect(0, 0, size, size);
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, size, size);

  let brightness = 120;
  let sharpness = 10;
  try {
    const img = ctx.getImageData(0, 0, size, size);
    const metrics = computeBrightnessAndSharpnessFromRgba(img.data, size, size);
    brightness = metrics.brightness;
    sharpness = metrics.sharpness;
  } catch {
    // Ignore taint errors
  }

  const centeredScore = faceBox
    ? Math.max(
        0,
        1 - (Math.abs(faceBox.centerX - 0.5) + Math.abs(faceBox.centerY - 0.5))
      )
    : 0.7;
  // Reward ideal balanced brightness around 115-165 and sharp edges
  const brightnessScore = Math.max(0, 1 - Math.abs(brightness - 135) / 135);
  const sharpnessScore = Math.min(1, sharpness / 18);
  const qualityScore = Number(
    (sharpnessScore * 0.45 + brightnessScore * 0.35 + centeredScore * 0.2).toFixed(4)
  );

  return {
    dataUrl: canvas.toDataURL("image/jpeg", quality),
    brightness,
    sharpness,
    centeredScore: Number(centeredScore.toFixed(3)),
    qualityScore,
    canvas,
  };
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not decode face image."));
    img.src = src;
  });
}

function drawCoverWithLabel(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  label: string
) {
  const iw = img.naturalWidth || img.width || dw;
  const ih = img.naturalHeight || img.height || dh;
  const scale = Math.max(dw / iw, dh / ih);
  const sw = dw / scale;
  const sh = dh / scale;
  const sx = Math.max(0, (iw - sw) * 0.5);
  const sy = Math.max(0, (ih - sh) * 0.5);

  ctx.save();
  ctx.beginPath();
  ctx.rect(dx, dy, dw, dh);
  ctx.clip();

  // Mild lighting normalization so dark/backlit webcams compare fairly
  if (typeof ctx.filter === "string") {
    ctx.filter = "contrast(1.06) brightness(1.04)";
  }
  ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
  if (typeof ctx.filter === "string") {
    ctx.filter = "none";
  }

  // Subtle top label strip matching verify-identity server prompt
  ctx.fillStyle = "rgba(15, 23, 42, 0.72)";
  ctx.fillRect(dx, dy, dw, 22);
  ctx.fillStyle = "#f8fafc";
  ctx.font = "600 11px ui-sans-serif, system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, dx + dw * 0.5, dy + 11);
  ctx.restore();
}

/**
 * Builds a fast, compact `384x192` side-by-side lighting-equalized JPEG composite (quality `0.74`)
 * for `/api/proctoring/verify-identity`.
 */
export async function buildSideBySideComposite(
  referenceDataUrl: string,
  liveDataUrl: string
): Promise<string> {
  const [refImg, liveImg] = await Promise.all([
    loadImageElement(referenceDataUrl),
    loadImageElement(liveDataUrl),
  ]);

  const WIDTH = 384;
  const HEIGHT = 192;
  const HALF = 192;
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Unable to initialize verification canvas.");
  }

  ctx.fillStyle = "#0f172a";
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  drawCoverWithLabel(ctx, refImg, 0, 0, HALF, HEIGHT, "REGISTERED STUDENT");
  drawCoverWithLabel(ctx, liveImg, HALF, 0, HALF, HEIGHT, "LIVE CANDIDATE");

  // Crisp divider line
  ctx.fillStyle = "rgba(255,255,255,0.65)";
  ctx.fillRect(HALF - 1, 0, 2, HEIGHT);

  return canvas.toDataURL("image/jpeg", 0.74);
}
