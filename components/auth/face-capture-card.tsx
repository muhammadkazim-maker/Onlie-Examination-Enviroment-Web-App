"use client";

import * as React from "react";
import {
  AlertCircle,
  Camera,
  Check,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Smartphone,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  extractSingleFaceDescriptor,
  extractSingleFaceDescriptorFromFile,
  loadFaceApiModels,
} from "@/lib/proctoring/face-recognition";
import { loadHeadGazeTracker } from "@/lib/proctoring/head-gaze-tracker";

interface FaceCaptureCardProps {
  onCaptured: (result: {
    photoDataUrl: string;
    faceDescriptor: number[];
    confidence: number;
  }) => void;
  capturedPreview?: string | null;
  onReset?: () => void;
}

type CameraPermState = "granted" | "denied" | "prompt" | "unknown";

interface PoseStep {
  id: "center" | "up" | "down" | "left" | "right";
  title: string;
  instruction: string;
}

const POSE_STEPS: PoseStep[] = [
  {
    id: "center",
    title: "Look Straight",
    instruction: "Center your face inside the oval",
  },
  {
    id: "up",
    title: "Look Slightly Up",
    instruction: "Slowly tilt your head slightly up",
  },
  {
    id: "down",
    title: "Look Slightly Down",
    instruction: "Slowly tilt your head slightly down",
  },
  {
    id: "left",
    title: "Turn Head Left",
    instruction: "Slowly turn your head slightly left",
  },
  {
    id: "right",
    title: "Turn Head Right",
    instruction: "Slowly turn your head slightly right",
  },
];

const POSE_HOLD_MS = 500;

function averageAndNormalizeDescriptors(descriptors: number[][]): number[] {
  if (descriptors.length === 0) return [];
  const len = descriptors[0].length;
  const avg = new Array<number>(len).fill(0);
  for (const desc of descriptors) {
    for (let i = 0; i < len; i += 1) {
      avg[i] += desc[i] ?? 0;
    }
  }
  let normSq = 0;
  for (let i = 0; i < len; i += 1) {
    avg[i] /= descriptors.length;
    normSq += avg[i] * avg[i];
  }
  const norm = Math.sqrt(normSq) || 1;
  return avg.map((v) => v / norm);
}

function matchesPose(
  pose: PoseStep["id"],
  landmarks: Array<{ x: number; y: number }>
): boolean {
  const nose = landmarks[1];
  const leftEye = landmarks[33];
  const rightEye = landmarks[263];
  const forehead = landmarks[10];
  const chin = landmarks[152];
  if (!nose || !leftEye || !rightEye || !forehead || !chin) return false;

  const eyeSpan = Math.max(0.05, Math.abs(rightEye.x - leftEye.x));
  const faceHeight = Math.max(0.05, chin.y - forehead.y);
  const eyeMidY = (leftEye.y + rightEye.y) / 2;
  const yawRatio = (nose.x - Math.min(leftEye.x, rightEye.x)) / eyeSpan;
  const pitchRatio = (nose.y - eyeMidY) / faceHeight;

  switch (pose) {
    case "center":
      return (
        nose.x >= 0.38 &&
        nose.x <= 0.62 &&
        yawRatio >= 0.38 &&
        yawRatio <= 0.62 &&
        pitchRatio >= 0.16 &&
        pitchRatio <= 0.35
      );
    case "up":
      return pitchRatio < 0.20;
    case "down":
      return pitchRatio > 0.30;
    case "left":
      // Mirrored front camera: physical left shifts nose toward right in raw video
      return yawRatio > 0.59;
    case "right":
      return yawRatio < 0.41;
    default:
      return false;
  }
}

export function FaceCaptureCard({
  onCaptured,
  capturedPreview,
  onReset,
}: FaceCaptureCardProps) {
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const streamRef = React.useRef<MediaStream | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const mountedRef = React.useRef(true);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const [cameraReady, setCameraReady] = React.useState(false);
  const [startingCamera, setStartingCamera] = React.useState(false);
  const [processingSelfie, setProcessingSelfie] = React.useState(false);
  const [permissionState, setPermissionState] =
    React.useState<CameraPermState>("unknown");
  const [modelStatus, setModelStatus] = React.useState<string>(
    "Loading AI face models..."
  );
  const [modelsReady, setModelsReady] = React.useState(false);
  const [poseIndex, setPoseIndex] = React.useState(0);
  const [poseHoldProgress, setPoseHoldProgress] = React.useState(0);
  const [finalizing, setFinalizing] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const collectedDescriptorsRef = React.useRef<number[][]>([]);
  const lastPhotoRef = React.useRef<string>("");
  const lastConfidenceRef = React.useRef<number>(0.9);
  const poseHoldStartRef = React.useRef<number | null>(null);
  const capturingAngleRef = React.useRef(false);

  const stopCamera = React.useCallback(() => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore track stop errors
        }
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraReady(false);
  }, []);

  const queryCameraPermission = React.useCallback(async (): Promise<CameraPermState> => {
    if (typeof navigator === "undefined" || !navigator.permissions?.query) {
      return "unknown";
    }
    try {
      const status = await navigator.permissions.query({
        name: "camera" as PermissionName,
      });
      const state = status.state as CameraPermState;
      setPermissionState(state);
      return state;
    } catch {
      return "unknown";
    }
  }, []);

  React.useEffect(() => {
    let active = true;
    let permStatusObj: PermissionStatus | null = null;

    (async () => {
      try {
        await Promise.all([
          loadFaceApiModels((msg) => {
            if (active) setModelStatus(msg);
          }),
          loadHeadGazeTracker().catch(() => null),
        ]);
        if (active) {
          setModelsReady(true);
          setModelStatus("AI face models ready");
        }
      } catch (err) {
        if (active) {
          setError(
            err instanceof Error
              ? err.message
              : "Failed to load face recognition models."
          );
        }
      }
    })();

    (async () => {
      try {
        if (typeof navigator !== "undefined" && navigator.permissions?.query) {
          permStatusObj = await navigator.permissions.query({
            name: "camera" as PermissionName,
          });
          if (!active) return;
          setPermissionState(permStatusObj.state as CameraPermState);
          permStatusObj.onchange = () => {
            if (active && permStatusObj) {
              setPermissionState(permStatusObj.state as CameraPermState);
            }
          };
        }
      } catch {
        // Ignore on Safari
      }
    })();

    return () => {
      active = false;
      if (permStatusObj) {
        permStatusObj.onchange = null;
      }
      stopCamera();
    };
  }, [stopCamera]);

  const handleStartCamera = async () => {
    setError(null);
    setStartingCamera(true);
    setPoseIndex(0);
    setPoseHoldProgress(0);
    collectedDescriptorsRef.current = [];
    poseHoldStartRef.current = null;
    capturingAngleRef.current = false;

    try {
      if (
        typeof navigator === "undefined" ||
        !navigator.mediaDevices ||
        !navigator.mediaDevices.getUserMedia
      ) {
        throw new Error(
          "Live camera streaming is unavailable here. Use 'Use Phone Camera App (Selfie)' below."
        );
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user" },
        audio: false,
      });

      if (!mountedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
      setCameraReady(true);
      setPermissionState("granted");
    } catch (err) {
      const perm = await queryCameraPermission();
      const errName = err instanceof DOMException ? err.name : "";
      if (perm === "denied" || errName === "NotAllowedError") {
        setPermissionState("denied");
        setError(
          "Camera permission is blocked. Tap the lock/site icon in your browser address bar -> Permissions -> Camera -> Allow, or use 'Use Phone Camera App (Selfie)' below."
        );
      } else {
        setError(
          err instanceof Error
            ? err.message
            : "Could not access camera. Use 'Use Phone Camera App (Selfie)' below."
        );
      }
    } finally {
      setStartingCamera(false);
    }
  };

  // Guided 5-step auto-capture loop using MediaPipe FaceLandmarker
  React.useEffect(() => {
    if (!cameraReady || !modelsReady || capturedPreview || finalizing) return;
    let active = true;
    let rafId = 0;
    let lastTick = 0;
    const landmarkerPromise = loadHeadGazeTracker().catch(() => null);

    const loop = async (now: number) => {
      if (!active) return;
      rafId = window.requestAnimationFrame(loop);

      if (now - lastTick < 110) return;
      lastTick = now;

      const video = videoRef.current;
      if (!video || video.readyState < 2 || video.videoWidth <= 0) return;
      if (capturingAngleRef.current) return;

      const landmarker = await landmarkerPromise;
      if (!active || !landmarker) return;

      try {
        const res = landmarker.detectForVideo(video, performance.now());
        const face = res.faceLandmarks?.[0];
        const currentStep = POSE_STEPS[poseIndex];
        if (!face || !currentStep) {
          poseHoldStartRef.current = null;
          setPoseHoldProgress(0);
          return;
        }

        if (matchesPose(currentStep.id, face)) {
          if (poseHoldStartRef.current === null) {
            poseHoldStartRef.current = now;
          }
          const heldMs = now - poseHoldStartRef.current;
          setPoseHoldProgress(Math.min(1, heldMs / POSE_HOLD_MS));

          if (heldMs >= POSE_HOLD_MS) {
            capturingAngleRef.current = true;
            try {
              const extracted = await extractSingleFaceDescriptor(video);
              if (!active) return;
              collectedDescriptorsRef.current.push(extracted.descriptor);
              lastPhotoRef.current = extracted.snapshotDataUrl;
              lastConfidenceRef.current = extracted.confidence;

              const nextIndex = poseIndex + 1;
              if (nextIndex >= POSE_STEPS.length) {
                setFinalizing(true);
                const combined = averageAndNormalizeDescriptors(
                  collectedDescriptorsRef.current
                );
                stopCamera();
                onCaptured({
                  photoDataUrl: lastPhotoRef.current,
                  faceDescriptor: combined,
                  confidence: lastConfidenceRef.current,
                });
                setFinalizing(false);
              } else {
                poseHoldStartRef.current = null;
                setPoseHoldProgress(0);
                setPoseIndex(nextIndex);
              }
            } catch {
              // Retry same pose cleanly on brief blur
              poseHoldStartRef.current = null;
              setPoseHoldProgress(0);
            } finally {
              capturingAngleRef.current = false;
            }
          }
        } else {
          poseHoldStartRef.current = null;
          setPoseHoldProgress(0);
        }
      } catch {
        // Ignore transient frame errors
      }
    };

    rafId = window.requestAnimationFrame(loop);
    return () => {
      active = false;
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [cameraReady, modelsReady, capturedPreview, finalizing, poseIndex, onCaptured, stopCamera]);

  const handleSelfieFileChange = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    setProcessingSelfie(true);
    setError(null);
    try {
      const res = await extractSingleFaceDescriptorFromFile(file);
      stopCamera();
      onCaptured({
        photoDataUrl: res.snapshotDataUrl,
        faceDescriptor: res.descriptor,
        confidence: res.confidence,
      });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not detect a clear single face in that photo. Retake in good lighting."
      );
    } finally {
      setProcessingSelfie(false);
    }
  };

  const handleRetake = () => {
    setError(null);
    setPoseIndex(0);
    setPoseHoldProgress(0);
    collectedDescriptorsRef.current = [];
    onReset?.();
  };

  const overallPercent = capturedPreview
    ? 100
    : Math.round(((poseIndex + poseHoldProgress * 0.9) / POSE_STEPS.length) * 100);
  const currentPose = POSE_STEPS[poseIndex] ?? POSE_STEPS[0];
  const ringRadius = 86;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringOffset = ringCircumference * (1 - overallPercent / 100);

  return (
    <div className="space-y-3">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        capture="user"
        onChange={handleSelfieFileChange}
        className="hidden"
        aria-label="Capture selfie with phone camera app"
      />

      <div className="relative aspect-[4/3] w-full overflow-hidden rounded-2xl border border-slate-200 bg-slate-950 dark:border-slate-800">
        {capturedPreview ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-emerald-950/30 p-6 text-center">
            <div className="flex h-20 w-20 items-center justify-center rounded-full bg-emerald-500/20 ring-4 ring-emerald-500/40 animate-in zoom-in-75 duration-300">
              <Check className="h-10 w-10 text-emerald-400 stroke-[3]" />
            </div>
            <p className="text-base font-semibold text-emerald-300">
              Face data saved
            </p>
            <p className="text-xs text-slate-400">
              Multi-angle biometric profile encrypted and ready
            </p>
          </div>
        ) : (
          <>
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className="h-full w-full -scale-x-100 object-cover"
            />
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <svg className="h-52 w-52 -rotate-90" viewBox="0 0 200 200">
                <circle
                  cx="100"
                  cy="100"
                  r={ringRadius}
                  fill="none"
                  stroke="rgba(148, 163, 184, 0.28)"
                  strokeWidth="6"
                />
                <circle
                  cx="100"
                  cy="100"
                  r={ringRadius}
                  fill="none"
                  stroke="#34d399"
                  strokeWidth="6"
                  strokeLinecap="round"
                  strokeDasharray={ringCircumference}
                  strokeDashoffset={ringOffset}
                  className="transition-all duration-150 ease-out"
                />
              </svg>
            </div>
            {cameraReady && modelsReady && (
              <div className="pointer-events-none absolute inset-x-3 bottom-3 flex flex-col items-center">
                <div className="rounded-xl bg-slate-950/80 px-3.5 py-2 text-center glass-chrome tabular-nums">
                  <p className="text-xs font-semibold text-emerald-300">
                    Step {poseIndex + 1} of {POSE_STEPS.length}: {currentPose.title} ({overallPercent}%)
                  </p>
                  <p className="text-[11px] text-slate-200">
                    {currentPose.instruction}
                  </p>
                </div>
              </div>
            )}
          </>
        )}

        <div className="absolute left-3 top-3 flex items-center gap-1.5 rounded-full bg-slate-950/75 px-3 py-1 text-xs font-medium text-white glass-chrome">
          {capturedPreview ? (
            <>
              <Check className="h-3.5 w-3.5 text-emerald-400" />
              Face data saved
            </>
          ) : modelsReady ? (
            <>
              <span
                className={`h-2 w-2 rounded-full ${
                  cameraReady
                    ? "bg-emerald-400"
                    : permissionState === "denied"
                      ? "bg-red-400"
                      : "bg-amber-400"
                }`}
              />
              {cameraReady
                ? "Auto-capturing angles..."
                : permissionState === "denied"
                  ? "Camera blocked in browser"
                  : "Tap 'Allow / Start Camera' below"}
            </>
          ) : (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-400" />
              {modelStatus}
            </>
          )}
        </div>
      </div>

      {permissionState === "denied" && !capturedPreview && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-300">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <p className="font-semibold">Camera permission is blocked</p>
            <p className="mt-0.5 leading-relaxed">
              Tap the lock/site icon in your browser address bar →{" "}
              <strong>Permissions</strong> → <strong>Camera</strong> →{" "}
              <strong>Allow</strong>, or use{" "}
              <strong>Use Phone Camera App (Selfie)</strong> below.
            </p>
          </div>
        </div>
      )}

      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-400">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="flex flex-col gap-2">
        {!capturedPreview ? (
          <>
            {!cameraReady && (
              <Button
                type="button"
                onClick={handleStartCamera}
                disabled={startingCamera}
                className="w-full min-h-[44px] bg-indigo-600 text-white hover:bg-indigo-500"
              >
                {startingCamera ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Requesting Camera...
                  </>
                ) : (
                  <>
                    <Camera className="h-4 w-4" />
                    Allow / Start Camera
                  </>
                )}
              </Button>
            )}

            <Button
              type="button"
              variant="outline"
              onClick={() => fileInputRef.current?.click()}
              disabled={!modelsReady || processingSelfie}
              className="w-full min-h-[44px]"
            >
              {processingSelfie ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Processing Selfie...
                </>
              ) : (
                <>
                  <Smartphone className="h-4 w-4" />
                  Use Phone Camera App (Selfie)
                </>
              )}
            </Button>
          </>
        ) : (
          <Button
            type="button"
            variant="outline"
            onClick={handleRetake}
            className="w-full min-h-[44px]"
          >
            <RefreshCw className="h-4 w-4" />
            Re-enroll Face Data
          </Button>
        )}
      </div>
    </div>
  );
}
