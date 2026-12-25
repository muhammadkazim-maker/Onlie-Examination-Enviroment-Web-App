"use client";

import * as React from "react";
import {
  AlertCircle,
  ArrowDown,
  Camera,
  CameraOff,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  ImagePlus,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Smartphone,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  type CapturedFrontalCandidate,
  type EnrolledNeutralBaseline,
  type EnrolledPosesMap,
  FACE_SCANNER_STAGES,
  FAST_CAMERA_READY_TIMEOUT_MS,
  FAST_FRAME_INFERENCE_TIMEOUT_MS,
  FAST_MODEL_INIT_TIMEOUT_MS,
  type FaceScannerStageProgress,
  type PoseReading,
  REGISTRATION_STEPS,
  type RegisteredPoseKey,
  type RegistrationStepId,
  captureBestFrontalFrame,
  classifyFaceScannerError,
  closeFastFaceDetector,
  computePoseFromLandmarks,
  createMediaPipeFallbackTracker,
  createRegistrationState,
  detectFacesFast,
  drawVideoToOffscreenCanvas,
  getFastFaceDetector,
  isFiniteDescriptor128,
  isMobileFaceDevice,
  releaseSharedFaceCanvases,
  saveLocalEnrolledFace,
  startAdaptiveFaceLoop,
  stepIdToPoseKey,
  stepRegistrationProgress,
  stopMediaStream,
  waitForVideoFrameReady,
} from "@/lib/fast-face-engine";
import {
  type RegistrationPhase,
  type StudentFaceProfileBundle,
  saveStudentFaceProfileSync,
  transitionRegistrationPhase,
} from "@/lib/proctoring/face-registration-store";
import {
  type CameraEnvironment,
  type CameraRecoveryErrorKind,
  DEFAULT_CAMERA_ENVIRONMENT,
  buildAndroidChromeIntentUrl,
  classifyCameraRecoveryError,
  readClientCameraEnvironment,
} from "@/lib/utils/browser-env";
import {
  DEFAULT_LIVE_CAMERA_SUPPORT,
  type LiveCameraSupport,
  dataUrlToJpegFile,
  processSelfieFileForUpload,
  readLiveCameraSupport,
  resolveFaceCaptureUiMode,
  runWithTimeout,
} from "@/lib/utils/camera-fallback";

export interface FaceCaptureResult {
  photoDataUrl: string;
  faceDescriptor: number[];
  confidence: number;
  poses?: EnrolledPosesMap;
  neutralBaseline?: EnrolledNeutralBaseline;
  registeredAt?: number;
}

interface FaceCaptureCardProps {
  onCaptured: (result: FaceCaptureResult) => void;
  onComplete?: (profile: StudentFaceProfileBundle) => void;
  capturedPreview?: string | null;
  onReset?: () => void;
  userId?: string | null;
  onContinue?: () => void;
  continueLabel?: string;
  continuing?: boolean;
}

type CameraPermState = "granted" | "denied" | "prompt" | "unknown";

/**
 * Progressive front-camera request preserving raw DOMException names
 * (`NotAllowedError`, `NotReadableError`, `AbortError`, `TrackStartError`,
 * `NotFoundError`) so the setup UI can display the exact recovery card.
 */
async function requestCameraStreamWithRawError(): Promise<MediaStream> {
  if (typeof window !== "undefined" && !window.isSecureContext) {
    const err = new Error(
      "Camera requires a secure HTTPS connection. Open this page over https:// in Chrome or Safari."
    ) as Error & { code?: string };
    err.name = "SecurityError";
    err.code = "INSECURE_CONTEXT";
    throw err;
  }

  if (
    typeof navigator === "undefined" ||
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.getUserMedia !== "function"
  ) {
    const err = new Error(
      "Live camera streaming is unavailable in this browser."
    ) as Error & { code?: string };
    err.code = "CAMERA_UNAVAILABLE";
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
      const errName =
        err && typeof err === "object" && "name" in err
          ? String((err as { name?: unknown }).name ?? "")
          : "";
      if (
        errName === "NotAllowedError" ||
        errName === "PermissionDeniedError" ||
        errName === "NotReadableError" ||
        errName === "AbortError" ||
        errName === "TrackStartError" ||
        errName === "NotFoundError" ||
        errName === "DevicesNotFoundError" ||
        errName === "SecurityError"
      ) {
        throw err;
      }
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("Could not start the live camera.");
}

function MiniHeadIcon({ pose, active, done }: { pose: RegistrationStepId; active?: boolean; done?: boolean }) {
  const stroke = done
    ? "stroke-success" : active
      ? "stroke-primary" : "stroke-muted-foreground";
  const fill = done
    ? "fill-success" : active
      ? "fill-primary" : "fill-muted-foreground";

  const shiftX = pose === "left" ? -3.2 : pose === "right" ? 3.2 : 0;
  const shiftY = pose === "up" ? -2.8 : pose === "down" ? 2.8 : 0;

  return (
    <svg viewBox="0 0 36 36" className="h-7 w-7 sm:h-8 sm:w-8" fill="none" aria-hidden="true">
      <circle
        cx="18" cy="18" r="14" className={stroke}
        strokeWidth="1.75" strokeDasharray={pose === "center" ? undefined : "3 2"}
      />
      <ellipse
        cx={18 + shiftX * 0.25}
        cy={18 + shiftY * 0.25}
        rx="7.5" ry="9.5" className={stroke}
        strokeWidth="1.75"/>
      <circle cx={15.2 + shiftX} cy={16.5 + shiftY} r="1.1" className={fill} />
      <circle cx={20.8 + shiftX} cy={16.5 + shiftY} r="1.1" className={fill} />
      <path
        d={`M ${15.5 + shiftX * 0.85} ${21.8 + shiftY * 0.85} Q ${18 + shiftX * 0.9} ${23.5 + shiftY * 0.85} ${20.5 + shiftX * 0.85} ${21.8 + shiftY * 0.85}`}
        className={stroke}
        strokeWidth="1.5" strokeLinecap="round"/>
    </svg>
  );
}

function GestureCoachBanner({
  pose,
  inZone,
}: {
  pose: RegistrationStepId;
  inZone: boolean;
}) {
  const animClass =
    pose === "left" ? "animate-face-guide-left" : pose === "right" ? "animate-face-guide-right" : pose === "up" ? "animate-face-guide-up" : pose === "down" ? "animate-face-guide-down" : "animate-face-guide-center";

  const accent = inZone
    ? "text-success" : "text-primary";

  const eyeShiftX = pose === "left" ? -4.5 : pose === "right" ? 4.5 : 0;
  const eyeShiftY = pose === "up" ? -3.2 : pose === "down" ? 3.2 : 0;

  return (
    <div
      className={`flex items-center justify-center gap-3 rounded-[14px] border px-4 py-2.5 transition-colors duration-[160ms] ${
        inZone
          ? "border-success-border bg-success-soft" : "border-border bg-muted/60"}`}
    >
      <div className="flex h-12 w-20 shrink-0 items-center justify-center">
        <svg viewBox="0 0 88 48" className="h-12 w-20" fill="none" aria-hidden="true">
          {pose === "left" && (
            <path
              d="M22 24H8M8 24L14 18M8 24L14 30" className={`${accent} animate-face-guide-left`}
              stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
          )}
          {pose === "up" && (
            <path
              d="M44 12V3M44 3L39 8M44 3L49 8" className={`${accent} animate-face-guide-up`}
              stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round"/>
          )}
          <g className={animClass}>
            <ellipse
              cx="44" cy="24" rx="11.5" ry="14" className={accent}
              stroke="currentColor" strokeWidth="2.2"/>
            <circle
              cx={40 + eyeShiftX}
              cy={21 + eyeShiftY}
              r="1.55" fill="currentColor" className={accent}
            />
            <circle
              cx={48 + eyeShiftX}
              cy={21 + eyeShiftY}
              r="1.55" fill="currentColor" className={accent}
            />
            <path
              d={`M ${40 + eyeShiftX * 0.75} ${29 + eyeShiftY * 0.75} Q ${44 + eyeShiftX * 0.75} ${31.6 + eyeShiftY * 0.75} ${48 + eyeShiftX * 0.75} ${29 + eyeShiftY * 0.75}`}
              className={accent}
              stroke="currentColor" strokeWidth="1.9" strokeLinecap="round"/>
          </g>
          {pose === "right" && (
            <path
              d="M66 24H80M80 24L74 18M80 24L74 30" className={`${accent} animate-face-guide-right`}
              stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
          )}
          {pose === "down" && (
            <path
              d="M44 36V45M44 45L39 40M44 45L49 40" className={`${accent} animate-face-guide-down`}
              stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round"/>
          )}
        </svg>
      </div>
      <div className="min-w-0 text-left">
        <p className={`text-sm font-bold leading-tight ${inZone ? "text-success-text" : "text-foreground"}`}>
          {pose === "center" ? "Look Straight" : pose === "left" ? "← Turn Left" : pose === "right" ? "Turn Right →" : pose === "up" ? "↑ Look Up" : "↓ Look Down"}
        </p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {pose === "center" ? "Face the camera straight ahead" : pose === "left" ? "Slowly turn slightly to your left" : pose === "right" ? "Slowly turn slightly to your right" : pose === "up" ? "Gently tilt your chin upward" : "Gently tilt your chin downward"}
        </p>
      </div>
    </div>
  );
}

export function FaceCaptureCard({
  onCaptured,
  onComplete,
  capturedPreview,
  onReset,
  userId,
  onContinue,
  continueLabel = "Save & Continue",
  continuing = false,
}: FaceCaptureCardProps) {
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const streamRef = React.useRef<MediaStream | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const uploadInputRef = React.useRef<HTMLInputElement | null>(null);
  const copyTimerRef = React.useRef<number | null>(null);
  const mountedRef = React.useRef(true);
  const progressCircleRef = React.useRef<SVGCircleElement | null>(null);
  const targetPctRef = React.useRef(0);
  const renderedPctRef = React.useRef(0);

  const hasCompletedRegistrationRef = React.useRef(Boolean(capturedPreview));
  const continuingClickRef = React.useRef(false);
  const onCapturedRef = React.useRef(onCaptured);
  const onCompleteRef = React.useRef(onComplete);
  const userIdRef = React.useRef(userId);
  React.useLayoutEffect(() => {
    onCapturedRef.current = onCaptured;
    onCompleteRef.current = onComplete;
    userIdRef.current = userId;
  });

  const [phase, setPhase] = React.useState<RegistrationPhase>(
    capturedPreview ? "completed" : "intro");
  const [completedPreview, setCompletedPreview] = React.useState<string | null>(
    capturedPreview ?? null
  );
  const [cameraReady, setCameraReady] = React.useState(false);
  const [startingCamera, setStartingCamera] = React.useState(false);
  const [processingSelfie, setProcessingSelfie] = React.useState(false);
  const [permissionState, setPermissionState] =
    React.useState<CameraPermState>("unknown");
  const [cameraEnv, setCameraEnv] = React.useState<CameraEnvironment>(
    DEFAULT_CAMERA_ENVIRONMENT
  );
  const [currentHref, setCurrentHref] = React.useState("");
  const [cameraSupport, setCameraSupport] = React.useState<LiveCameraSupport>(
    DEFAULT_LIVE_CAMERA_SUPPORT
  );
  const [cameraErrorKind, setCameraErrorKind] =
    React.useState<CameraRecoveryErrorKind>("none");
  const [selfieFeedback, setSelfieFeedback] = React.useState<string | null>(null);
  const [copiedLink, setCopiedLink] = React.useState(false);
  const [detectorReady, setDetectorReady] = React.useState(false);
  const [detectorStatus, setDetectorStatus] = React.useState(
    "Preparing fast face scanner..."
  );
  const [loadProgress, setLoadProgress] = React.useState<FaceScannerStageProgress>(
    FACE_SCANNER_STAGES.CAMERA
  );
  const [selfieStatus, setSelfieStatus] = React.useState("Analyzing Selfie...");

  const [stepIndex, setStepIndex] = React.useState<0 | 1 | 2 | 3 | 4>(0);
  const [displayPercent, setDisplayPercent] = React.useState(0);
  const [inTargetZone, setInTargetZone] = React.useState(false);
  const [coachHint, setCoachHint] = React.useState(
  "Center your face inside the circle");
  const [error, setError] = React.useState<string | null>(null);
  const [localContinuing, setLocalContinuing] = React.useState(false);

  const regStateRef = React.useRef(createRegistrationState());
  const bestFrontalRef = React.useRef<CapturedFrontalCandidate | null>(null);
  const bestFrontalCanvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const bestPoseFramesRef = React.useRef<
    Partial<Record<RegisteredPoseKey, CapturedFrontalCandidate>>
  >({});
  const isInferringRef = React.useRef(false);
  const watchdogTimerRef = React.useRef<number | null>(null);
  const lastLoopTimeRef = React.useRef<number>(0);
  const lastRenderedStepRef = React.useRef<0 | 1 | 2 | 3 | 4>(0);
  const lastRenderedPercentRef = React.useRef<number>(0);
  const lastRenderedInZoneRef = React.useRef<boolean>(false);
  const lastRenderedHintRef = React.useRef<string>("Center your face inside the circle");
  const stepStartedAtRef = React.useRef<number>(0);
  const stepSawFaceRef = React.useRef<boolean>(false);
  const manualConfirmTriggerRef = React.useRef<(() => void) | null>(null);
  const [stalledTimeout, setStalledTimeout] = React.useState(false);
  const [showStepRescue, setShowStepRescue] = React.useState(false);
  const showStepRescueRef = React.useRef(false);
  const [showSlowPhoneHelper, setShowSlowPhoneHelper] = React.useState(false);
  const noFrameTimerRef = React.useRef<number | null>(null);
  const firstFrameSucceededRef = React.useRef(false);
  const trackerModeRef = React.useRef<"mediapipe" | "faceapi">("mediapipe");
  const fallbackTrackerRef = React.useRef(createMediaPipeFallbackTracker(2));
  const [finalizingLabel, setFinalizingLabel] = React.useState("Extracting Face ID...");

  const clearNoFrameTimer = React.useCallback(() => {
    if (noFrameTimerRef.current !== null) {
      window.clearTimeout(noFrameTimerRef.current);
      noFrameTimerRef.current = null;
    }
  }, []);

  const clearWatchdog = React.useCallback(() => {
    if (watchdogTimerRef.current !== null) {
      window.clearTimeout(watchdogTimerRef.current);
      watchdogTimerRef.current = null;
    }
  }, []);

  // Lock ref immediately when parent explicitly passes a preview (never downgrade completed -> intro)
  React.useEffect(() => {
    if (capturedPreview) {
      hasCompletedRegistrationRef.current = true;
    }
  }, [capturedPreview]);

  const ringRadius = 142;
  const ringCircumference = 2 * Math.PI * ringRadius;

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Preload ONLY the lightweight MediaPipe pose tracker on mount (never TF.js/face-api in parallel!)
  React.useEffect(() => {
    let active = true;
    let permStatusObj: PermissionStatus | null = null;

    // Detect browser / in-app WebView / standalone PWA / secure camera support strictly client-side
    const detectedEnv = readClientCameraEnvironment();
    const detectedSupport = readLiveCameraSupport();
    const detectedHref = typeof window !== "undefined" ? window.location.href : "";
    queueMicrotask(() => {
      if (!active) return;
      setCameraEnv(detectedEnv);
      setCameraSupport(detectedSupport);
      setCurrentHref(detectedHref);
    });

    // Skip heavy live detector preload when browser cannot run live camera (older phones / HTTP / WebView)
    if (
      !detectedEnv.isInAppBrowser &&
      detectedSupport.isSecureContext &&
      detectedSupport.hasGetUserMedia
    ) {
      getFastFaceDetector((msg) => {
        if (!active) return;
        setDetectorStatus(msg);
        const lower = msg.toLowerCase();
        if (lower.includes("engine")) {
          setLoadProgress(FACE_SCANNER_STAGES.ENGINE);
        } else {
          setLoadProgress(FACE_SCANNER_STAGES.DETECTOR);
        }
      })
        .then(() => {
          if (active) {
            setDetectorReady(true);
            setLoadProgress(FACE_SCANNER_STAGES.READY);
            setDetectorStatus("Ready — Look Straight");
          }
        })
        .catch((err) => {
          if (active) {
            const classified = classifyFaceScannerError(err);
            setDetectorStatus(classified.message);
          }
        });
    }

    (async () => {
      try {
        if (typeof navigator !== "undefined" && navigator.permissions?.query) {
          permStatusObj = await navigator.permissions.query({
            name: "camera" as PermissionName,
          });
          if (!active) return;
          const initialState = permStatusObj.state as CameraPermState;
          setPermissionState(initialState);
          if (initialState === "granted") {
            setCameraErrorKind((prev) =>
              prev === "permission_pwa" || prev === "permission_browser" ? "none" : prev
            );
          }
          permStatusObj.onchange = () => {
            if (active && permStatusObj) {
              const nextState = permStatusObj.state as CameraPermState;
              setPermissionState(nextState);
              if (nextState === "granted") {
                setCameraErrorKind((prev) =>
                  prev === "permission_pwa" || prev === "permission_browser" ? "none" : prev
                );
                setError(null);
              }
            }
          };
        }
      } catch {
        // Safari and older WebViews may reject camera permissions query
      }
    })();

    return () => {
      active = false;
      clearWatchdog();
      clearNoFrameTimer();
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
      if (typeof document !== "undefined") {
        delete document.documentElement.dataset.cameraActive;
      }
      if (permStatusObj) {
        permStatusObj.onchange = null;
      }
      isInferringRef.current = false;
      stopMediaStream(streamRef.current);
      streamRef.current = null;
      if (bestFrontalCanvasRef.current) {
        bestFrontalCanvasRef.current.width = 0;
        bestFrontalCanvasRef.current.height = 0;
        bestFrontalCanvasRef.current = null;
      }
      releaseSharedFaceCanvases();
    };
  }, [clearNoFrameTimer, clearWatchdog]);

  // Pause decorative floating CSS animations while live camera capture is active
  React.useEffect(() => {
    if (typeof document === "undefined") return;
    if (phase === "capturing" && cameraReady) {
      document.documentElement.dataset.cameraActive = "true";
    } else {
      delete document.documentElement.dataset.cameraActive;
    }
    return () => {
      delete document.documentElement.dataset.cameraActive;
    };
  }, [cameraReady, phase]);

  const stopCamera = React.useCallback(() => {
    clearWatchdog();
    clearNoFrameTimer();
    isInferringRef.current = false;
    manualConfirmTriggerRef.current = null;
    stopMediaStream(streamRef.current);
    streamRef.current = null;
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    if (typeof document !== "undefined") {
      delete document.documentElement.dataset.cameraActive;
    }
    releaseSharedFaceCanvases();
    setCameraReady(false);
  }, [clearNoFrameTimer, clearWatchdog]);

  // Re-attach live stream to video element whenever cameraReady flips true
  // Apply iOS Safari-safe inline/muted/autoplay flags BEFORE setting srcObject.
  React.useEffect(() => {
    const video = videoRef.current;
    if (cameraReady && video && streamRef.current) {
      video.setAttribute("playsinline", "true");
      video.setAttribute("webkit-playsinline", "true");
      video.playsInline = true;
      video.muted = true;
      video.autoplay = true;
      if (video.srcObject !== streamRef.current) {
        video.srcObject = streamRef.current;
      }
      void video.play().catch(() => {});
      return () => {
        video.srcObject = null;
      };
    }
  }, [cameraReady]);

  // Update SVG ring directly via CSS transition on mobile (zero competing rAF work)
  // and smooth requestAnimationFrame interpolation on desktop.
  React.useEffect(() => {
    if (phase !== "capturing" || !cameraReady) return;
    const activePercent = detectorReady ? displayPercent : loadProgress.percent;
    if (!detectorReady || isMobileFaceDevice()) {
      targetPctRef.current = activePercent;
      renderedPctRef.current = activePercent;
      if (progressCircleRef.current) {
        const offset =
          ringCircumference * (1 - Math.max(0, Math.min(100, activePercent)) / 100);
        progressCircleRef.current.style.strokeDashoffset = String(offset);
      }
      return;
    }
    let rafId = 0;

    const animate = () => {
      const diff = targetPctRef.current - renderedPctRef.current;
      if (Math.abs(diff) > 0.05) {
        renderedPctRef.current += diff * 0.22;
      } else {
        renderedPctRef.current = targetPctRef.current;
      }
      if (progressCircleRef.current) {
        const offset =
          ringCircumference * (1 - Math.max(0, Math.min(100, renderedPctRef.current)) / 100);
        progressCircleRef.current.style.strokeDashoffset = String(offset);
      }
      rafId = window.requestAnimationFrame(animate);
    };

    rafId = window.requestAnimationFrame(animate);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [cameraReady, detectorReady, displayPercent, loadProgress.percent, phase, ringCircumference]);

  const resetEnrollmentBuffers = React.useCallback(() => {
    clearWatchdog();
    clearNoFrameTimer();
    isInferringRef.current = false;
    hasCompletedRegistrationRef.current = false;
    continuingClickRef.current = false;
    firstFrameSucceededRef.current = false;
    trackerModeRef.current = "mediapipe";
    fallbackTrackerRef.current.reset();
    regStateRef.current = createRegistrationState();
    bestFrontalRef.current = null;
    if (bestFrontalCanvasRef.current) {
      bestFrontalCanvasRef.current.width = 0;
      bestFrontalCanvasRef.current.height = 0;
      bestFrontalCanvasRef.current = null;
    }
    bestPoseFramesRef.current = {};
    targetPctRef.current = 0;
    renderedPctRef.current = 0;
    lastLoopTimeRef.current = 0;
    lastRenderedStepRef.current = 0;
    lastRenderedPercentRef.current = 0;
    lastRenderedInZoneRef.current = false;
    lastRenderedHintRef.current = "Center your face in the oval";
    stepStartedAtRef.current = 0;
    stepSawFaceRef.current = false;
    showStepRescueRef.current = false;
    manualConfirmTriggerRef.current = null;
    setShowStepRescue(false);
    setShowSlowPhoneHelper(false);
    setStalledTimeout(false);
    setFinalizingLabel("Extracting Face ID...");
    setStepIndex(0);
    setDisplayPercent(0);
    setInTargetZone(false);
    setCoachHint("Center your face in the oval");
    setLocalContinuing(false);
    setCameraErrorKind("none");
    setError(null);
  }, [clearNoFrameTimer, clearWatchdog]);

  const handleCopyLink = async () => {
    const hrefToCopy =
      currentHref || (typeof window !== "undefined" ? window.location.href : "");
    if (!hrefToCopy) return;

    let copied = false;
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(hrefToCopy);
        copied = true;
      }
    } catch {
      copied = false;
    }

    if (!copied && typeof document !== "undefined") {
      try {
        const textarea = document.createElement("textarea");
        textarea.value = hrefToCopy;
        textarea.setAttribute("readonly", "true");
        textarea.style.position = "fixed";
        textarea.style.left = "-9999px";
        textarea.style.opacity = "0";
        document.body.appendChild(textarea);
        textarea.select();
        textarea.setSelectionRange(0, hrefToCopy.length);
        copied = document.execCommand("copy");
        document.body.removeChild(textarea);
      } catch {
        copied = false;
      }
    }

    if (copied && mountedRef.current) {
      setCopiedLink(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        if (mountedRef.current) setCopiedLink(false);
        copyTimerRef.current = null;
      }, 2200);
    }
  };

  const handleStartCamera = async () => {
    // Always clear previous error and refresh environment before a fresh getUserMedia attempt
    const freshEnv = readClientCameraEnvironment();
    setCameraEnv(freshEnv);
    if (typeof window !== "undefined") {
      setCurrentHref(window.location.href);
    }
    resetEnrollmentBuffers();
    setCompletedPreview(null);
    setStartingCamera(true);
    setLoadProgress(FACE_SCANNER_STAGES.CAMERA);
    try {
      // Open live camera IMMEDIATELY — never block preview on AI model download!
      const stream = await requestCameraStreamWithRawError();
      if (!mountedRef.current || hasCompletedRegistrationRef.current) {
        stopMediaStream(stream);
        return;
      }
      stopMediaStream(streamRef.current);
      streamRef.current = stream;
      setCameraReady(true);
      setPhase((prev) =>
        transitionRegistrationPhase(
          prev,
          "camera_started",
          hasCompletedRegistrationRef.current
        )
      );
      setPermissionState("granted");
    } catch (err) {
      const kind = classifyCameraRecoveryError(err, freshEnv);
      setCameraErrorKind(kind);
      if (kind === "permission_pwa" || kind === "permission_browser") {
        setPermissionState("denied");
        setError(null);
      } else if (kind === "generic") {
        setError(
          err instanceof Error && err.message.trim()
            ? err.message.trim()
            : "Could not start the live camera. Please retry or use Take Selfie / Upload Photo below."
        );
      } else {
        setError(null);
      }
    } finally {
      if (mountedRef.current) setStartingCamera(false);
    }
  };

  // Adaptive non-overlapping detection & cumulative 5-step capture loop
  // CRITICAL: Do NOT include saving/finalizing state in this effect's dependency array —
  // previously setting `finalizing = true` triggered cleanup (`active = false`), which
  // silently skipped `onCaptured(...)` right after `stopCamera()` and looped back to Start Camera!
  React.useEffect(() => {
    if (phase !== "capturing" || !cameraReady || hasCompletedRegistrationRef.current) {
      return;
    }
    let active = true;
    let cancelLoop: (() => void) | null = null;
    let completed = false;
    const isMobile = isMobileFaceDevice();

    const triggerStallAbort = (msg: string, hintLabel = "Slow internet connection") => {
      if (!active || completed || hasCompletedRegistrationRef.current) return;
      active = false;
      cancelLoop?.();
      cancelLoop = null;
      stopCamera();
      if (mountedRef.current) {
        setStalledTimeout(true);
        setError(msg);
        setCoachHint(hintLabel);
      }
    };

    const armWatchdog = (msg: string, timeoutMs: number, hintLabel?: string) => {
      clearWatchdog();
      watchdogTimerRef.current = window.setTimeout(() => {
        triggerStallAbort(msg, hintLabel);
      }, timeoutMs);
    };

    const finalizeEnrollment = async () => {
      if (completed || hasCompletedRegistrationRef.current) return;
      completed = true;
      hasCompletedRegistrationRef.current = true;
      clearWatchdog();
      cancelLoop?.();
      cancelLoop = null;
      manualConfirmTriggerRef.current = null;
      showStepRescueRef.current = false;
      setShowStepRescue(false);
      targetPctRef.current = 100;
      lastRenderedPercentRef.current = 100;
      setDisplayPercent(100);
      setFinalizingLabel("Extracting Face ID...");
      setCoachHint("Extracting Face ID...");
      setPhase((prev) =>
        transitionRegistrationPhase(prev, "step5_completed", true)
      );

      // Snapshot the best frames & static <=320px frontal canvas BEFORE stopping camera/MediaPipe
      const bestPhoto = bestFrontalRef.current;
      const savedFrontalCanvas = bestFrontalCanvasRef.current;
      const capturedPoseFrames = { ...bestPoseFramesRef.current };
      const neutralBaseline: EnrolledNeutralBaseline = {
        yawDeg: Number(regStateRef.current.neutralYawDeg.toFixed(2)),
        pitchDeg: Number(regStateRef.current.neutralPitchDeg.toFixed(2)),
        ratio: Number(regStateRef.current.neutralRatio.toFixed(4)),
        verticalRatio: Number(regStateRef.current.neutralVerticalRatio.toFixed(4)),
      };

      // Step A: Stop camera tracks AND close MediaPipe FaceLandmarker to free 100% of WASM/GPU memory
      stopCamera();
      closeFastFaceDetector();

      // Step B: Brief 80ms release pause so mobile browsers reclaim GPU/WASM memory before TF.js starts
      await new Promise<void>((resolve) => window.setTimeout(resolve, 80));

      try {
        if (!bestPhoto?.dataUrl) {
          throw new Error(
            "Could not capture a clear front-facing photo. Please retry in better lighting."
          );
        }

        // Step C: Dynamically load face-recognition ONLY now, and extract ONCE from the static frontal canvas
        let safeDescriptor: number[] = [];
        try {
          const faceRec = await import("@/lib/proctoring/face-recognition");
          if (savedFrontalCanvas && savedFrontalCanvas.width > 0) {
            const desc = await Promise.race([
              faceRec.extractSingleFaceDescriptorFromCanvas(savedFrontalCanvas, {
                inferenceTimeoutMs: FAST_FRAME_INFERENCE_TIMEOUT_MS,
              }),
              new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 16_000)),
            ]);
            if (isFiniteDescriptor128(desc)) {
              safeDescriptor = desc;
            }
          }
          faceRec.disposeFaceVerifyCanvas();
        } catch {
          // Keep photo saved cleanly even if TF.js fails/times out on very low-RAM phones
        } finally {
          if (savedFrontalCanvas) {
            savedFrontalCanvas.width = 0;
            savedFrontalCanvas.height = 0;
            bestFrontalCanvasRef.current = null;
          }
        }

        const poseKeys: RegisteredPoseKey[] = ["straight", "left", "right", "up", "down"];
        const posesPayload: EnrolledPosesMap = {};
        for (const key of poseKeys) {
          const frame = key === "straight" ? bestPhoto : capturedPoseFrames[key];
          if (frame?.dataUrl) {
            posesPayload[key] = {
              photoDataUrl: frame.dataUrl,
              descriptor:
                key === "straight" && safeDescriptor.length === 128
                  ? safeDescriptor
                  : null,
            };
          }
        }

        const confidence = Math.min(
          0.99,
          Math.max(0.75, Number((0.78 + bestPhoto.qualityScore * 0.2).toFixed(2)))
        );
        const registeredAt = Date.now();
        const activeUserId = userIdRef.current;

        // Persist locally FIRST using normalized userId key (both legacy key & v5 bundle)
        saveLocalEnrolledFace(activeUserId, {
          photoDataUrl: bestPhoto.dataUrl,
          faceDescriptor: safeDescriptor.length === 128 ? safeDescriptor : null,
          confidence,
          poses: posesPayload,
          neutralBaseline,
        });
        const savedBundle = saveStudentFaceProfileSync(activeUserId, {
          photoDataUrl: bestPhoto.dataUrl,
          referenceFacePhoto: bestPhoto.dataUrl,
          faceDescriptor: safeDescriptor.length === 128 ? safeDescriptor : null,
          confidence,
          poses: posesPayload,
          neutralBaseline,
          registeredAt,
        });

        const payload: FaceCaptureResult = {
          photoDataUrl: bestPhoto.dataUrl,
          faceDescriptor: safeDescriptor,
          confidence,
          poses: posesPayload,
          neutralBaseline,
          registeredAt,
        };

        if (mountedRef.current) {
          setCompletedPreview(bestPhoto.dataUrl);
          setPhase((prev) =>
            transitionRegistrationPhase(prev, "save_succeeded", true)
          );
          onCapturedRef.current(payload);
          if (savedBundle) {
            onCompleteRef.current?.(savedBundle);
          }
        }
      } catch (err) {
        if (mountedRef.current) {
          setError(
            err instanceof Error
              ? err.message
              : "Could not complete registration. Please try again."
          );
          setPhase((prev) =>
            transitionRegistrationPhase(prev, "save_failed", true)
          );
        }
      }
    };

    const advanceStepManually = () => {
      if (!active || completed || hasCompletedRegistrationRef.current) return;
      const cur = regStateRef.current;
      const liveVideo = videoRef.current;
      const currentStepId = REGISTRATION_STEPS[cur.stepIndex]?.id ?? "center";
      const poseKey = stepIdToPoseKey(currentStepId);

      if (liveVideo && liveVideo.readyState >= 2 && liveVideo.videoWidth > 0) {
        const candidate = captureBestFrontalFrame(liveVideo, null, {
          size: 224,
          quality: 0.78,
        });
        if (candidate) {
          if (!bestPoseFramesRef.current[poseKey]) {
            bestPoseFramesRef.current[poseKey] = candidate;
          }
          if (poseKey === "straight" && !bestFrontalRef.current) {
            bestFrontalRef.current = candidate;
            if (candidate.canvas) {
              bestFrontalCanvasRef.current = candidate.canvas;
            }
          }
        }
      }

      showStepRescueRef.current = false;
      setShowStepRescue(false);
      stepStartedAtRef.current = Date.now();
      stepSawFaceRef.current = false;

      if (cur.stepIndex < REGISTRATION_STEPS.length - 1) {
        const nextIndex = (cur.stepIndex + 1) as 0 | 1 | 2 | 3 | 4;
        regStateRef.current = {
          ...cur,
          stepIndex: nextIndex,
          capturedMs: 0,
          pausedMs: 0,
          absentMs: 0,
          calibrated: cur.stepIndex === 0 ? true : cur.calibrated,
          coachHint:
            nextIndex === 1
              ? "← Slowly turn slightly left"
              : nextIndex === 2
                ? "Slowly turn slightly right →"
                : nextIndex === 3
                  ? "↑ Gently tilt your chin upward"
                  : "↓ Gently tilt your chin downward",
        };
        const pct = Math.round((nextIndex / REGISTRATION_STEPS.length) * 100);
        targetPctRef.current = pct;
        lastRenderedStepRef.current = nextIndex;
        lastRenderedPercentRef.current = pct;
        lastRenderedHintRef.current = regStateRef.current.coachHint;
        setStepIndex(nextIndex);
        setDisplayPercent(pct);
        setCoachHint(regStateRef.current.coachHint);
        setInTargetZone(false);
      } else {
        regStateRef.current = { ...cur, allCompleted: true };
        void finalizeEnrollment();
      }
    };

    manualConfirmTriggerRef.current = advanceStepManually;

    const yieldToMainThread = () =>
      new Promise<void>((resolve) => {
        window.setTimeout(resolve, 0);
      });

    (async () => {
      const video = videoRef.current;
      if (!video) return;

      // Stage 1: Camera preview readiness (12s camera-only timeout, decoupled from AI models)
      setLoadProgress(FACE_SCANNER_STAGES.CAMERA);
      setCoachHint(FACE_SCANNER_STAGES.CAMERA.label);
      armWatchdog(
        "Could not start the camera preview within 12 seconds. Tap Retry Verification or use Upload Selfie Instead.",
        FAST_CAMERA_READY_TIMEOUT_MS,
        "Camera preview timed out"
      );
      await waitForVideoFrameReady(video, {
        timeoutMs: FAST_CAMERA_READY_TIMEOUT_MS,
        requireNonBlack: false,
      });
      if (!active || hasCompletedRegistrationRef.current) {
        clearWatchdog();
        return;
      }

      // Stage 2 & 3: AI model loading in background while live camera stays visible (45s timeout + retry)
      setLoadProgress(FACE_SCANNER_STAGES.DETECTOR);
      setCoachHint(FACE_SCANNER_STAGES.DETECTOR.label);
      armWatchdog(
        "Slow internet connection: the face scanner took too long to finish downloading. Tap Retry Verification or use Upload Selfie Instead.",
        FAST_MODEL_INIT_TIMEOUT_MS,
        "Slow internet connection"
      );

      let detector = null;
      let loadError: unknown = null;
      try {
        detector = await getFastFaceDetector((msg) => {
          if (!active || hasCompletedRegistrationRef.current) return;
          setDetectorStatus(msg);
          const lower = msg.toLowerCase();
          if (lower.includes("engine")) {
            setLoadProgress(FACE_SCANNER_STAGES.ENGINE);
            setCoachHint(FACE_SCANNER_STAGES.ENGINE.label);
          } else {
            setLoadProgress(FACE_SCANNER_STAGES.DETECTOR);
            setCoachHint(FACE_SCANNER_STAGES.DETECTOR.label);
          }
        });
      } catch (err) {
        loadError = err;
      }

      clearWatchdog();
      if (!active || hasCompletedRegistrationRef.current) return;
      if (!detector) {
        const classified = classifyFaceScannerError(
          loadError ?? new Error("Slow internet connection: model load timed out.")
        );
        triggerStallAbort(
          classified.message,
          classified.kind === "timeout" ? "Slow internet connection" : "Scanner failed to load"
        );
        return;
      }

      // Stage 4: Ready — Look Straight! Reset ring smoothly to 0% for the 5-step capture loop.
      setLoadProgress(FACE_SCANNER_STAGES.READY);
      setDetectorReady(true);
      setDetectorStatus(FACE_SCANNER_STAGES.READY.label);
      targetPctRef.current = 0;
      renderedPctRef.current = 0;
      setDisplayPercent(0);
      setCoachHint(FACE_SCANNER_STAGES.READY.label);

      lastLoopTimeRef.current = performance.now();
      stepStartedAtRef.current = Date.now();
      stepSawFaceRef.current = false;

      // Non-blocking rescue link if no frame succeeds within 12 seconds on an older phone
      clearNoFrameTimer();
      noFrameTimerRef.current = window.setTimeout(() => {
        if (active && mountedRef.current && !firstFrameSucceededRef.current && !completed) {
          setShowSlowPhoneHelper(true);
        }
      }, 12_000);

      cancelLoop = startAdaptiveFaceLoop(
        async () => {
          if (!active || completed || hasCompletedRegistrationRef.current) {
            return isMobile ? 220 : 100;
          }
          const liveVideo = videoRef.current;
          if (!liveVideo || liveVideo.readyState < 2 || liveVideo.videoWidth <= 0 || liveVideo.videoHeight <= 0) {
            return isMobile ? 220 : 100;
          }

          const now = performance.now();
          const rawDelta = now - lastLoopTimeRef.current;
          // Accept real mobile 3 FPS wall-clock deltas (300–650ms), ignore long background-tab spikes
          const elapsedMs = rawDelta > 1500 ? 180 : Math.max(16, Math.min(650, rawDelta));
          lastLoopTimeRef.current = now;

          let multipleFaces = false;
          let poseReading: PoseReading | null = null;
          let frameInferenceMs = isMobile ? 220 : 100;
          let frameSucceeded = false;

          if (trackerModeRef.current === "mediapipe") {
            // Hard 3500ms per-frame inference timeout prevents any frame from stalling the loop
            const detection = await Promise.race([
              detectFacesFast(liveVideo, detector),
              new Promise<null>((resolve) =>
                window.setTimeout(() => resolve(null), FAST_FRAME_INFERENCE_TIMEOUT_MS)
              ),
            ]).catch(() => null);

            if (!active || completed || hasCompletedRegistrationRef.current) {
              return isMobile ? 220 : 100;
            }

            if (!detection) {
              if (fallbackTrackerRef.current.recordFailure()) {
                // Auto-switch from MediaPipe to lightweight face-api pose tracking after 2 timeouts
                trackerModeRef.current = "faceapi";
                if (mountedRef.current) {
                  setCoachHint("Switching to lightweight scanner...");
                }
              }
              return isMobile ? 220 : 100;
            }

            fallbackTrackerRef.current.recordSuccess();
            frameSucceeded = true;
            frameInferenceMs = detection.inferenceMs;
            const faces = detection.faceLandmarks;
            multipleFaces = faces.length > 1;
            const primary = faces[0];
            if (primary && !multipleFaces) {
              stepSawFaceRef.current = true;
            }
            poseReading = primary
              ? computePoseFromLandmarks(
                  primary,
                  detection.facialTransformationMatrixes?.[0]?.data ?? null,
                  detection.canvasWidth,
                  detection.canvasHeight,
                  { isMirrored: true }
                )
              : null;
          } else {
            // Pure face-api fallback (TinyFaceDetector 160 + faceLandmark68TinyNet on reusable 2D canvas)
            const offscreen = drawVideoToOffscreenCanvas(liveVideo);
            if (!offscreen) {
              return isMobile ? 220 : 100;
            }
            const faceRec = await import("@/lib/proctoring/face-recognition");
            const fallbackRes = await faceRec.detectPoseFromCanvasWithFaceApi(offscreen, {
              timeoutMs: FAST_FRAME_INFERENCE_TIMEOUT_MS,
              isMirrored: true,
            });
            if (!active || completed || hasCompletedRegistrationRef.current || !fallbackRes) {
              return isMobile ? 220 : 100;
            }
            frameSucceeded = true;
            frameInferenceMs = fallbackRes.inferenceMs;
            multipleFaces = fallbackRes.faceCount > 1;
            if (fallbackRes.box && !multipleFaces) {
              stepSawFaceRef.current = true;
              poseReading = {
                yawDeg: fallbackRes.yawDeg,
                pitchDeg: fallbackRes.pitchDeg,
                faceTurnRatio: fallbackRes.faceTurnRatio,
                screenYawOffset: fallbackRes.screenYawOffset,
                isMirrored: true,
                verticalRatio: fallbackRes.verticalRatio,
                used3DMatrix: false,
                box: fallbackRes.box,
              };
            }
          }

          if (frameSucceeded && !firstFrameSucceededRef.current) {
            firstFrameSucceededRef.current = true;
            clearNoFrameTimer();
            if (mountedRef.current) {
              setShowSlowPhoneHelper(false);
            }
          }

          const prevStepIdx = regStateRef.current.stepIndex;
          const result = stepRegistrationProgress(
            regStateRef.current,
            poseReading,
            elapsedMs,
            { multipleFaces }
          );
          regStateRef.current = result.state;

          if (result.state.stepIndex !== prevStepIdx) {
            stepStartedAtRef.current = Date.now();
            stepSawFaceRef.current = false;
            if (showStepRescueRef.current) {
              showStepRescueRef.current = false;
              setShowStepRescue(false);
            }
          } else if (
            !result.state.allCompleted &&
            stepSawFaceRef.current &&
            !showStepRescueRef.current &&
            Date.now() - stepStartedAtRef.current >= 12_000
          ) {
            showStepRescueRef.current = true;
            setShowStepRescue(true);
          }

          // Keep sharpest, brightest 224x224 canvas + JPEG (0.78) crop with 45% padding for ALL 5 steps
          if (result.shouldCapturePoseCandidate && poseReading) {
            const poseKey = stepIdToPoseKey(result.activeStepId);
            const candidate = captureBestFrontalFrame(liveVideo, poseReading.box, {
              size: 224,
              quality: 0.78,
            });
            if (candidate) {
              const existing = bestPoseFramesRef.current[poseKey];
              if (!existing || candidate.qualityScore > existing.qualityScore) {
                bestPoseFramesRef.current[poseKey] = candidate;
              }
              if (
                poseKey === "straight" &&
                (!bestFrontalRef.current ||
                  candidate.qualityScore > bestFrontalRef.current.qualityScore)
              ) {
                bestFrontalRef.current = candidate;
                if (candidate.canvas) {
                  bestFrontalCanvasRef.current = candidate.canvas;
                }
              }
            }
          }

          // Mandatory yield before throttled React state updates so buttons stay 100% responsive
          await yieldToMainThread();
          if (!active || completed || hasCompletedRegistrationRef.current) {
            return isMobile ? 220 : 100;
          }

          targetPctRef.current = result.overallPercent;
          if (
            result.overallPercent === 100 ||
            Math.abs(result.overallPercent - lastRenderedPercentRef.current) >= 5
          ) {
            lastRenderedPercentRef.current = result.overallPercent;
            setDisplayPercent(result.overallPercent);
          }
          if (result.state.stepIndex !== lastRenderedStepRef.current) {
            lastRenderedStepRef.current = result.state.stepIndex;
            setStepIndex(result.state.stepIndex);
          }
          if (result.inTargetZone !== lastRenderedInZoneRef.current) {
            lastRenderedInZoneRef.current = result.inTargetZone;
            setInTargetZone(result.inTargetZone);
          }
          if (
            result.state.coachHint &&
            result.state.coachHint !== lastRenderedHintRef.current
          ) {
            lastRenderedHintRef.current = result.state.coachHint;
            setCoachHint(result.state.coachHint);
          }

          if (result.state.allCompleted) {
            void finalizeEnrollment();
          }

          return frameInferenceMs;
        },
        isMobile ? 220 : 100,
        { isInferringRef }
      );
    })();

    return () => {
      active = false;
      clearWatchdog();
      clearNoFrameTimer();
      cancelLoop?.();
      cancelLoop = null;
      manualConfirmTriggerRef.current = null;
      isInferringRef.current = false;
    };
  }, [cameraReady, clearNoFrameTimer, clearWatchdog, phase, stopCamera]);

  const handleSelfieFileChange = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    setProcessingSelfie(true);
    setSelfieStatus("Checking photo lighting...");
    setSelfieFeedback(null);
    setError(null);
    stopCamera();

    try {
      // Safe cross-device downscale (<= 640px, JPEG 0.80) + lighting analysis
      const processed = await processSelfieFileForUpload(file, 640, 0.8);

      if (processed.lighting.status === "too_dark") {
        hasCompletedRegistrationRef.current = false;
        if (mountedRef.current) {
          setSelfieFeedback(
            "This photo is too dark. Please move to a well-lit area and tap Take Selfie again."
          );
          setPhase("intro");
        }
        return;
      }

      hasCompletedRegistrationRef.current = true;
      if (mountedRef.current) {
        setSelfieStatus("Saving your photo...");
      }

      // Best-effort local face descriptor extraction with strict 8s timeout.
      // If an older phone's WebGL/WASM engine fails or times out, still accept
      // the well-lit compressed photo so registration never dead-ends.
      let finalDescriptor: number[] = [];
      let finalConfidence = 0.75;
      try {
        const compressedFile = dataUrlToJpegFile(processed.dataUrl, "selfie.jpg") || file;
        const extractionTask = (async () => {
          const { extractSingleFaceDescriptorFromFile } = await import(
            "@/lib/proctoring/face-recognition"
          );
          return extractSingleFaceDescriptorFromFile(compressedFile, {
            onStage: ({ percent, label }) => {
              if (mountedRef.current) {
                setSelfieStatus(`${label} (${percent}%)`);
              }
            },
          });
        })();

        const outcome = await runWithTimeout(extractionTask, 8000);
        if (!outcome.timedOut && isFiniteDescriptor128(outcome.value.descriptor)) {
          finalDescriptor = outcome.value.descriptor;
          finalConfidence = outcome.value.confidence;
        }
      } catch {
        // Photo-only fallback accepted cleanly on older/low-RAM devices
      }

      const registeredAt = Date.now();
      const activeUserId = userIdRef.current;

      saveLocalEnrolledFace(activeUserId, {
        photoDataUrl: processed.dataUrl,
        faceDescriptor: finalDescriptor,
        confidence: finalConfidence,
      });
      const savedBundle = saveStudentFaceProfileSync(activeUserId, {
        photoDataUrl: processed.dataUrl,
        referenceFacePhoto: processed.dataUrl,
        faceDescriptor: finalDescriptor,
        confidence: finalConfidence,
        registeredAt,
      });

      if (mountedRef.current) {
        setCompletedPreview(processed.dataUrl);
        setSelfieFeedback(null);
        setPhase((prev) =>
          transitionRegistrationPhase(prev, "save_succeeded", true)
        );
        onCapturedRef.current({
          photoDataUrl: processed.dataUrl,
          faceDescriptor: finalDescriptor,
          confidence: finalConfidence,
          registeredAt,
        });
        if (savedBundle) {
          onCompleteRef.current?.(savedBundle);
        }
      }
    } catch {
      hasCompletedRegistrationRef.current = false;
      if (mountedRef.current) {
        setSelfieFeedback(
          "Could not read that photo. Please tap Take Selfie again or choose another clear photo from your gallery."
        );
        setPhase("intro");
      }
    } finally {
      if (mountedRef.current) {
        setProcessingSelfie(false);
        setSelfieStatus("Analyzing Selfie...");
      }
    }
  };

  const handleCancelCamera = () => {
    stopCamera();
    if (!hasCompletedRegistrationRef.current) {
      setPhase((prev) =>
        transitionRegistrationPhase(prev, "cancel_camera", false)
      );
    }
  };

  const handleRetake = () => {
    stopCamera();
    resetEnrollmentBuffers();
    setCompletedPreview(null);
    setPhase((prev) =>
      transitionRegistrationPhase(prev, "redo_setup", hasCompletedRegistrationRef.current)
    );
    onReset?.();
  };

  const handleContinueClick = () => {
    if (!onContinue || continuing || continuingClickRef.current) return;
    continuingClickRef.current = true;
    setLocalContinuing(true);
    try {
      const maybePromise = onContinue() as unknown as Promise<void> | void;
      if (maybePromise && typeof (maybePromise as Promise<void>).finally === "function") {
        (maybePromise as Promise<void>).finally(() => {
          continuingClickRef.current = false;
          if (mountedRef.current) setLocalContinuing(false);
        });
      }
    } catch {
      continuingClickRef.current = false;
      if (mountedRef.current) setLocalContinuing(false);
    }
  };

  const activeStep = REGISTRATION_STEPS[stepIndex] ?? REGISTRATION_STEPS[0];
  const effectivePreview = completedPreview ?? capturedPreview ?? null;
  const effectivePhase: RegistrationPhase =
    capturedPreview && phase !== "saving" && phase !== "error" ? "completed" : phase;
  const isContinueBusy = continuing || localContinuing;

  // Strictly ONE recovery / UI mode state at a time
  const rawRecoveryKind: CameraRecoveryErrorKind = cameraEnv.isInAppBrowser
    ? "in_app"
    : cameraErrorKind !== "none"
      ? cameraErrorKind
      : permissionState === "denied"
        ? cameraEnv.isStandalonePwa
          ? "permission_pwa"
          : "permission_browser"
        : "none";
  const uiMode = resolveFaceCaptureUiMode({
    isInAppBrowser: cameraEnv.isInAppBrowser,
    isSecureContext: cameraSupport.isSecureContext,
    hasGetUserMedia: cameraSupport.hasGetUserMedia,
    cameraErrorKind: rawRecoveryKind,
  });
  const effectiveRecoveryKind: CameraRecoveryErrorKind = uiMode.reason;
  const chromeIntentUrl = React.useMemo(
    () => (currentHref ? buildAndroidChromeIntentUrl(currentHref) : null),
    [currentHref]
  );
  const inAppLabel = cameraEnv.inAppName || "In-App Browser";

  // PHASE:"saving"(camera stopped cleanly; never bounce back to Start Camera)
  if (effectivePhase === "saving") {
    return (
      <div className="flex flex-col items-center justify-center gap-3 rounded-[14px] border border-primary-border bg-card px-6 py-12 text-center shadow-[var(--shadow-resting)]">
        <div className="flex h-14 w-14 items-center justify-center rounded-full border border-primary-border bg-primary-soft text-primary">
          <Loader2 className="h-7 w-7 animate-spin"/>
        </div>
        <div className="space-y-1">
          <h3 className="portal-display text-base font-bold text-foreground">
            {finalizingLabel}
          </h3>
          <p className="text-xs text-muted-foreground">
            Locking your 5-angle biometric setup securely.
          </p>
        </div>
      </div>
    );
  }

  // PHASE:"error"(explicit retry — never silently loops to Start Camera)
  if (effectivePhase === "error") {
    return (
      <div className="space-y-4 rounded-[14px] border border-danger-border bg-card p-5 text-center shadow-[var(--shadow-resting)]">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-danger-soft text-danger-text">
          <AlertCircle className="h-6 w-6"/>
        </div>
        <div className="space-y-1">
          <h3 className="portal-display text-base font-bold text-foreground">
            Setup Needs a Quick Retry
          </h3>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {error || "Could not finish saving your face profile. Please try again."}
          </p>
        </div>
        <Button
          type="button" size="lg" onClick={handleRetake}
          className="min-h-[48px] w-full">
          <RefreshCw className="h-4 w-4"/>
          Retry Face Setup
        </Button>
      </div>
    );
  }

  // PHASE:"completed"(success confirmation — Redo Setup is the ONLY reset to intro)
  if (effectivePhase === "completed" && effectivePreview) {
    return (
      <div className="space-y-4 rounded-[14px] border border-success-border bg-card p-5 text-center shadow-[var(--shadow-resting)]">
        <div className="relative mx-auto w-fit">
          <div className="h-32 w-32 overflow-hidden rounded-full border-4 border-success sm:h-36 sm:w-36">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={effectivePreview}
              alt="Registered student reference photo" className="h-full w-full -scale-x-100 object-cover"/>
          </div>
          <div className="absolute -bottom-1 -right-1 flex h-10 w-10 items-center justify-center rounded-full border-2 border-card bg-success text-success-foreground">
            <Check className="h-5 w-5 stroke-[3]"/>
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="mx-auto inline-flex items-center gap-1.5 rounded-full border border-success-border bg-success-soft px-3 py-1 text-xs font-semibold text-success-text">
            <CheckCircle2 className="h-3.5 w-3.5" />
            Photo Ready
          </div>
          <h3 className="portal-display text-lg font-bold text-foreground">
            Face Registration Complete!
          </h3>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Your well-lit photo is ready. Tap the green button below to finish.
          </p>
        </div>

        <div className="flex flex-col gap-2.5 pt-1">
          {onContinue && (
            <Button
              type="button" variant="success" size="lg" disabled={isContinueBusy}
              onClick={handleContinueClick}
              className="min-h-[48px] w-full">
              {isContinueBusy ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin"/>
                  Saving...
                </>
              ) : (
                <>
                  <CheckCircle2 className="h-4 w-4"/>
                  {continueLabel}
                </>
              )}
            </Button>
          )}
          <Button
            type="button" variant="outline" onClick={handleRetake}
            className="min-h-[44px] w-full">
            <RefreshCw className="h-4 w-4"/>
            Redo Setup
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        capture="user"
        onChange={handleSelfieFileChange}
        className="hidden"
        aria-label="Take selfie with phone camera app"
      />
      <input
        ref={uploadInputRef}
        type="file"
        accept="image/*"
        onChange={handleSelfieFileChange}
        className="hidden"
        aria-label="Upload selfie photo from gallery"
      />

      {/* PHASE:"intro"(Guided Start or Zero-Dead-End Quick Selfie Mode) */}
      {effectivePhase === "intro" ? (
        <div className="space-y-4 rounded-[14px] border border-border bg-card p-5 pb-6 shadow-[var(--shadow-resting)] dark:bg-[#0a0a0a] sm:p-6">
          {/* 5-Pose Guide — hidden in Quick Selfie Mode; clean single-row bar on mobile */}
          {uiMode.showPoseStrip && (
            <>
              <div className="space-y-2.5 sm:hidden">
                <div className="flex items-center justify-between text-xs font-semibold">
                  <span className="text-foreground">
                    Step 1 of {REGISTRATION_STEPS.length} — {REGISTRATION_STEPS[0].shortLabel}
                  </span>
                  <span className="text-muted-foreground">5 quick angles</span>
                </div>
                <div className="grid grid-cols-5 gap-1.5" aria-hidden="true">
                  {REGISTRATION_STEPS.map((step, idx) => (
                    <div
                      key={step.id}
                      className={`h-1.5 rounded-full transition-colors ${
                        idx === 0 ? "bg-primary" : "bg-muted"
                      }`}
                    />
                  ))}
                </div>
              </div>
              <div className="hidden sm:grid sm:grid-cols-5 sm:gap-2">
                {REGISTRATION_STEPS.map((step, idx) => (
                  <div
                    key={step.id}
                    className="flex flex-col items-center gap-1 rounded-[10px] border border-border bg-muted/60 px-2 py-2.5 text-center"
                  >
                    <MiniHeadIcon pose={step.id} active={idx === 0} />
                    <span className="max-w-full text-xs font-semibold text-foreground">
                      {idx + 1}. {step.shortLabel}
                    </span>
                  </div>
                ))}
              </div>
            </>
          )}

          {uiMode.mode === "live" && (
            <div className="flex flex-col items-center gap-2 text-center">
              <div className="inline-flex items-center gap-1.5 rounded-[8px] border border-primary-border bg-primary-soft px-3 py-1 text-xs font-semibold text-primary">
                <ArrowDown className="h-3.5 w-3.5 shrink-0" />
                Step 1: Press the button below to turn on your camera
              </div>
              <p className="max-w-xs text-xs leading-relaxed text-muted-foreground">
                {detectorReady
                  ? "Takes ~4 seconds — we automatically capture your face from 5 quick angles."
                  : detectorStatus}
              </p>
            </div>
          )}

          {/* Case A — Real In-App Browser Detected */}
          {effectiveRecoveryKind === "in_app" && (
            <div className="space-y-3 rounded-[12px] border border-primary-border bg-primary-soft p-4 text-left text-xs text-foreground">
              <div className="flex items-start gap-2.5">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                <div className="space-y-1">
                  <p className="text-sm font-bold leading-snug">
                    Quick Selfie Verification
                  </p>
                  <p className="leading-relaxed text-muted-foreground">
                    You opened this page inside {inAppLabel}. Move to a well-lit area and tap <strong>Take Selfie</strong> below, or open this page in{" "}
                    {cameraEnv.isAndroid ? "Google Chrome" : "Safari"}.
                  </p>
                </div>
              </div>

              <div className="flex flex-col gap-2 pt-0.5">
                {cameraEnv.isAndroid && chromeIntentUrl && (
                  <a
                    href={chromeIntentUrl}
                    className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-primary-border bg-card px-4 text-xs font-semibold text-primary transition-colors hover:bg-muted dark:bg-[#0a0a0a]"
                  >
                    <ExternalLink className="h-4 w-4 shrink-0" />
                    Open in Google Chrome
                  </a>
                )}

                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void handleCopyLink()}
                  className="min-h-[44px] w-full bg-card text-xs text-foreground hover:bg-muted dark:bg-[#0a0a0a]"
                >
                  {copiedLink ? (
                    <>
                      <Check className="h-4 w-4 text-success" />
                      Copied!
                    </>
                  ) : (
                    <>
                      <Copy className="h-4 w-4" />
                      {cameraEnv.isIOS ? "Copy Link for Safari" : "Copy Link"}
                    </>
                  )}
                </Button>
              </div>
            </div>
          )}

          {/* Case B — Calm Soft-Blue Quick Selfie Verification (Insecure HTTP or Older Browser without getUserMedia) */}
          {effectiveRecoveryKind === "insecure" && (
            <div className="flex flex-col items-center gap-2.5 rounded-[12px] border border-primary-border bg-primary-soft p-4 text-center">
              <div className="flex h-11 w-11 items-center justify-center rounded-full bg-primary/15 text-primary">
                <Camera className="h-5 w-5" />
              </div>
              <div className="space-y-1">
                <h3 className="text-sm font-bold text-foreground">
                  Quick Selfie Verification
                </h3>
                <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">
                  Move to a well-lit area, then tap{" "}
                  <strong className="text-foreground">&ldquo;Take Selfie&rdquo;</strong>{" "}
                  below to capture your photo with your phone camera.
                </p>
              </div>
            </div>
          )}

          {/* Case C — Camera Busy / Permission Denied / Not Found / Generic */}
          {effectiveRecoveryKind === "busy" && (
            <div className="flex items-start gap-2.5 rounded-[12px] border border-primary-border bg-primary-soft p-4 text-left text-xs text-foreground">
              <CameraOff className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
              <div className="space-y-1">
                <p className="text-sm font-bold leading-snug">
                  Quick Selfie Verification
                </p>
                <p className="leading-relaxed text-muted-foreground">
                  Another app is using your camera right now. Tap <strong>Take Selfie</strong> below to finish immediately, or close any active call and switch back to live camera.
                </p>
              </div>
            </div>
          )}

          {effectiveRecoveryKind === "permission_pwa" && (
            <div className="flex items-start gap-2.5 rounded-[12px] border border-primary-border bg-primary-soft p-4 text-left text-xs text-foreground">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
              <div className="space-y-1">
                <p className="text-sm font-bold leading-snug">
                  Quick Selfie Verification
                </p>
                <p className="leading-relaxed text-muted-foreground">
                  Live camera permission is turned off. Tap <strong>Take Selfie</strong> below to finish right away, or allow Camera in Phone Settings → Apps → Permissions.
                </p>
              </div>
            </div>
          )}

          {effectiveRecoveryKind === "permission_browser" && (
            <div className="flex items-start gap-2.5 rounded-[12px] border border-primary-border bg-primary-soft p-4 text-left text-xs text-foreground">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
              <div className="space-y-1">
                <p className="text-sm font-bold leading-snug">
                  Quick Selfie Verification
                </p>
                <p className="leading-relaxed text-muted-foreground">
                  Live camera permission is turned off. Tap <strong>Take Selfie</strong> below to finish immediately, or allow Camera from the address-bar icon.
                </p>
              </div>
            </div>
          )}

          {effectiveRecoveryKind === "not_found" && (
            <div className="flex items-start gap-2.5 rounded-[12px] border border-primary-border bg-primary-soft p-4 text-left text-xs text-foreground">
              <CameraOff className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
              <div className="space-y-1">
                <p className="text-sm font-bold leading-snug">
                  Quick Selfie Verification
                </p>
                <p className="leading-relaxed text-muted-foreground">
                  Tap <strong>Take Selfie</strong> or <strong>Choose Photo from Gallery</strong> below to select a clear, well-lit photo.
                </p>
              </div>
            </div>
          )}

          {effectiveRecoveryKind === "generic" && (
            <div className="flex items-start gap-2.5 rounded-[12px] border border-primary-border bg-primary-soft p-4 text-left text-xs text-foreground">
              <Camera className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
              <div className="space-y-1">
                <p className="text-sm font-bold leading-snug">
                  Quick Selfie Verification
                </p>
                <p className="leading-relaxed text-muted-foreground">
                  Move to a well-lit area and tap <strong>Take Selfie</strong> below to finish registration smoothly.
                </p>
              </div>
            </div>
          )}

          {/* Inline calm darkness / unreadable-photo feedback */}
          {selfieFeedback && (
            <div className="flex items-start gap-2.5 rounded-[12px] border border-amber-300 bg-amber-50 p-3.5 text-left text-xs leading-relaxed text-amber-900 dark:border-amber-800/70 dark:bg-amber-950/40 dark:text-amber-200">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <span>{selfieFeedback}</span>
            </div>
          )}

          {uiMode.mode === "live" ? (
            <div className="flex flex-col gap-3 pb-1">
              <Button
                type="button"
                size="lg"
                onClick={() => void handleStartCamera()}
                disabled={startingCamera}
                className="animate-face-cta-glow min-h-[48px] w-full text-sm transition-colors active:scale-[0.99] sm:text-[15px]"
              >
                {startingCamera ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Turning on Camera...
                  </>
                ) : (
                  <>
                    <Camera className="h-4 w-4" />
                    Start Camera &amp; Begin Setup
                  </>
                )}
              </Button>

              {processingSelfie ? (
                <Button
                  type="button"
                  variant="outline"
                  disabled
                  className="min-h-[48px] w-full text-sm"
                >
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {selfieStatus}
                </Button>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => fileInputRef.current?.click()}
                    className="min-h-[48px] w-full text-sm transition-colors active:scale-[0.99]"
                  >
                    <Smartphone className="h-4 w-4 shrink-0" />
                    Take Selfie
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => uploadInputRef.current?.click()}
                    className="min-h-[48px] w-full text-sm transition-colors active:scale-[0.99]"
                  >
                    <ImagePlus className="h-4 w-4 shrink-0" />
                    Choose Photo from Gallery
                  </Button>
                </div>
              )}
            </div>
          ) : (
            /* Zero-Dead-End Quick Selfie Mode CTA Stack */
            <div className="flex flex-col gap-3 pb-1">
              {processingSelfie ? (
                <Button
                  type="button"
                  size="lg"
                  disabled
                  className="min-h-[48px] w-full text-sm"
                >
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {selfieStatus}
                </Button>
              ) : (
                <>
                  <Button
                    type="button"
                    size="lg"
                    onClick={() => fileInputRef.current?.click()}
                    className="min-h-[48px] w-full text-sm font-semibold transition-colors active:scale-[0.99] sm:text-[15px]"
                  >
                    <Smartphone className="h-4 w-4 shrink-0" />
                    Take Selfie
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="lg"
                    onClick={() => uploadInputRef.current?.click()}
                    className="min-h-[48px] w-full text-sm font-medium transition-colors active:scale-[0.99]"
                  >
                    <ImagePlus className="h-4 w-4 shrink-0" />
                    Choose Photo from Gallery
                  </Button>
                </>
              )}

              {uiMode.showSwitchToLiveCamera && !processingSelfie && (
                <button
                  type="button"
                  onClick={() => {
                    setCameraErrorKind("none");
                    setError(null);
                    void handleStartCamera();
                  }}
                  className="mx-auto min-h-[44px] px-3 text-xs font-medium text-primary underline underline-offset-4 transition-opacity hover:opacity-80 active:opacity-60"
                >
                  Switch to Live Camera
                </button>
              )}
            </div>
          )}
        </div>
      ) : (
        /* Live Capture Screen */
        <div className="space-y-4 rounded-[14px] border border-border bg-card p-4 shadow-[var(--shadow-resting)] dark:bg-[#0a0a0a] sm:p-5">
          {/* Mobile: clean single-row active step header + 5 sleek progress bars */}
          <div className="space-y-2.5 sm:hidden">
            <div className="flex items-center justify-between text-xs font-semibold">
              <span className="text-foreground">
                Step {stepIndex + 1} of {REGISTRATION_STEPS.length} — {activeStep.shortLabel}
              </span>
              <span className="font-mono tabular-nums text-primary">
                {displayPercent >= 100 ? "Done" : `${displayPercent}%`}
              </span>
            </div>
            <div className="grid grid-cols-5 gap-1.5" aria-hidden="true">
              {REGISTRATION_STEPS.map((step, idx) => {
                const isDone = idx < stepIndex || displayPercent >= 100;
                const isCurrent = idx === stepIndex && !isDone;
                return (
                  <div
                    key={step.id}
                    className={`h-1.5 rounded-full transition-colors duration-[160ms] ${
                      isDone
                        ? "bg-success"
                        : isCurrent
                          ? "bg-primary"
                          : "bg-muted"
                    }`}
                  />
                );
              })}
            </div>
          </div>

          {/* Desktop: full readable 5-Step Progress Stepper */}
          <div className="hidden sm:grid sm:grid-cols-5 sm:gap-1.5">
            {REGISTRATION_STEPS.map((step, idx) => {
              const isDone = idx < stepIndex || displayPercent >= 100;
              const isCurrent = idx === stepIndex && !isDone;
              return (
                <div
                  key={step.id}
                  className={`flex min-w-0 items-center justify-center gap-1 rounded-[10px] border px-2 py-2 text-xs font-semibold transition-colors duration-[160ms] ${
                    isDone
                      ? "border-success-border bg-success-soft text-success-text"
                      : isCurrent
                        ? "border-primary-border bg-primary-soft text-primary"
                        : "border-border bg-muted/60 text-muted-foreground"
                  }`}
                >
                  {isDone ? (
                    <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-success text-success-foreground">
                      <Check className="h-3 w-3 stroke-[3]" />
                    </span>
                  ) : (
                    <span
                      className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                        isCurrent
                          ? "bg-primary text-primary-foreground"
                          : "bg-border text-foreground"
                      }`}
                    >
                      {idx + 1}
                    </span>
                  )}
                  <span className="max-w-full truncate">{step.shortLabel}</span>
                </div>
              );
            })}
          </div>

          {/* Circular Live Camera Frame + 60fps SVG Progress Ring */}
          <div className="relative mx-auto aspect-square w-full max-w-[260px] sm:max-w-[300px]">
            <svg
              className="pointer-events-none absolute inset-0 z-10 h-full w-full -rotate-90" viewBox="0 0 300 300" aria-hidden="true">
              <circle
                cx="150" cy="150" r={ringRadius}
                fill="none" className="stroke-border" strokeWidth="8"/>
              <circle
                ref={progressCircleRef}
                cx="150" cy="150" r={ringRadius}
                fill="none" className={`transition-[stroke-dashoffset,stroke] duration-150 ease-out ${
                  inTargetZone || displayPercent >= 100
                    ? "stroke-success" : "stroke-primary"}`}
                strokeWidth="8" strokeLinecap="round" strokeDasharray={ringCircumference}
                strokeDashoffset={ringCircumference}
              />
            </svg>

            <div className="absolute inset-[10px] overflow-hidden rounded-full border border-border bg-nav">
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                className="h-full w-full -scale-x-100 object-cover"/>
              {/* Subtle face alignment oval guide */}
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div
                  className={`h-[70%] w-[54%] rounded-[50%] border-2 border-dashed transition-colors duration-[160ms] ${
                    inTargetZone
                      ? "border-success" : "border-white/50"}`}
                />
              </div>
            </div>
          </div>

          {/* Animated Custom SVG Gesture Coach Banner */}
          <GestureCoachBanner pose={activeStep.id} inZone={inTargetZone} />

          {/* Smart Coaching Pill (fixed min-height -> zero layout shift) */}
          <div className="flex min-h-[42px] items-center justify-between gap-3 rounded-[10px] border border-border bg-muted/60 px-3.5 py-2">
            <span
              className={`min-w-0 truncate text-xs font-medium ${
                detectorReady && inTargetZone
                  ? "text-success-text" : "text-foreground"}`}
            >
              {detectorReady ? coachHint : loadProgress.label}
            </span>
            <span className="shrink-0 font-mono text-xs font-bold text-foreground tabular-nums">
              {detectorReady ? displayPercent : loadProgress.percent}%
            </span>
          </div>

          {showSlowPhoneHelper && !error && (
            <p className="text-center text-xs text-muted-foreground">
              Having trouble?{" "}
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="font-semibold text-primary underline underline-offset-2 hover:opacity-80"
              >
                Tap Upload Selfie Instead
              </button>
            </p>
          )}

          {showStepRescue && !error && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-primary-border bg-primary-soft px-3.5 py-2.5 text-xs text-foreground">
              <span className="font-medium">
                Taking longer on this angle?
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  onClick={() => manualConfirmTriggerRef.current?.()}
                  className="min-h-[34px] text-xs"
                >
                  Tap to Confirm Step
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void handleStartCamera()}
                  className="min-h-[34px] text-xs"
                >
                  Retry Camera
                </Button>
              </div>
            </div>
          )}

          {error && (
            <div className="space-y-2.5 rounded-[10px] border border-danger-border bg-danger-soft px-3.5 py-3 text-xs text-danger-text">
              <div className="flex items-start gap-2">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span className="leading-relaxed">{error}</span>
              </div>
              {stalledTimeout && (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void handleStartCamera()}
                  className="min-h-[38px] w-full"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Retry Verification
                </Button>
              )}
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-0.5">
            <Button
              type="button" variant="ghost" size="sm" onClick={handleCancelCamera}
              className="text-xs text-muted-foreground">
              Cancel Camera
            </Button>
            <Button
              type="button" variant="outline" size="sm" onClick={() => fileInputRef.current?.click()}
              disabled={processingSelfie}
              className="text-xs">
              {processingSelfie ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin"/>
                  {selfieStatus}
                </>
              ) : (
                <>
                  <Smartphone className="h-3.5 w-3.5" />
                  Upload Selfie Instead
                </>
              )}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
