"use client";

import * as React from "react";
import Image from "next/image";
import {
  AlertCircle,
  Camera,
  CheckCircle2,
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
  const [capturing, setCapturing] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const stopCamera = React.useCallback(() => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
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
      // Safari and some browsers do not support querying "camera" permission
      return "unknown";
    }
  }, []);

  // Preload Face API models and attach stream immediately ONLY if permission is already granted
  React.useEffect(() => {
    let active = true;
    let permStatusObj: PermissionStatus | null = null;

    (async () => {
      try {
        await loadFaceApiModels((msg) => {
          if (active) setModelStatus(msg);
        });
        if (active) {
          setModelsReady(true);
          setModelStatus("AI Face Verification ready");
        }
      } catch (err) {
        if (active) {
          setError(
            err instanceof Error
              ? err.message
              : "Failed to load facial recognition models."
          );
        }
      }
    })();

    (async () => {
      if (typeof navigator === "undefined" || !navigator.permissions?.query) {
        return;
      }
      try {
        const status = await navigator.permissions.query({
          name: "camera" as PermissionName,
        });
        if (!active) return;
        permStatusObj = status;
        const currentState = status.state as CameraPermState;
        setPermissionState(currentState);
        status.onchange = () => {
          if (active) {
            setPermissionState(status.state as CameraPermState);
          }
        };

        if (
          currentState === "granted" &&
          !capturedPreview &&
          navigator.mediaDevices?.getUserMedia
        ) {
          const stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: "user" },
            audio: false,
          });
          if (!active) {
            stream.getTracks().forEach((t) => t.stop());
            return;
          }
          streamRef.current = stream;
          if (videoRef.current) {
            videoRef.current.srcObject = stream;
            await videoRef.current.play().catch(() => {});
          }
          setError(null);
          setCameraReady(true);
        }
      } catch {
        // Ignore in Safari / unsupported Permissions API browsers
      }
    })();

    return () => {
      active = false;
      if (permStatusObj) {
        permStatusObj.onchange = null;
      }
      stopCamera();
    };
  }, [capturedPreview, stopCamera]);

  // Directly invokes getUserMedia inside user click gesture (required by iOS Safari & Chrome Mobile)
  const handleStartCameraClick = async () => {
    setError(null);

    if (typeof window === "undefined" || !window.isSecureContext) {
      setError(
        "Live camera requires HTTPS. Open the https:// link directly in Chrome or Safari, or use 'Use Phone Camera App (Selfie)' below."
      );
      return;
    }

    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== "function"
    ) {
      setError(
        "Live camera stream is blocked in this browser/WebView. Open in Chrome or Safari, or tap 'Use Phone Camera App (Selfie)' below."
      );
      return;
    }

    setStartingCamera(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user" },
        audio: false,
      });

      if (!mountedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
      setPermissionState("granted");
      setCameraReady(true);
    } catch (err) {
      const perm = await queryCameraPermission();
      const errName =
        err && typeof err === "object" && "name" in err
          ? String((err as { name?: unknown }).name)
          : "";
      if (
        perm === "denied" ||
        errName === "NotAllowedError" ||
        errName === "PermissionDeniedError"
      ) {
        setPermissionState("denied");
        setError(
          "Camera permission is blocked. Tap the lock/tune icon in your browser address bar → Permissions → Camera → Allow, then retry or use 'Use Phone Camera App (Selfie)'."
        );
      } else {
        setError(
          err instanceof Error
            ? err.message
            : "Could not start live camera. Try 'Use Phone Camera App (Selfie)' below."
        );
      }
      setCameraReady(false);
    } finally {
      setStartingCamera(false);
    }
  };

  const handleCapture = async () => {
    if (!videoRef.current || !modelsReady) return;
    setCapturing(true);
    setError(null);
    try {
      const res = await extractSingleFaceDescriptor(videoRef.current);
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
          : "Could not capture face. Adjust lighting and try again."
      );
    } finally {
      setCapturing(false);
    }
  };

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
    onReset?.();
  };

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
          <Image
            src={capturedPreview}
            alt="Captured student reference face"
            fill
            unoptimized
            className="object-cover"
          />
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
              <div className="h-44 w-36 rounded-[48%] border-2 border-dashed border-indigo-400/80 shadow-[0_0_0_9999px_rgba(2,6,23,0.35)] sm:h-52 sm:w-44" />
            </div>
          </>
        )}

        <div className="absolute left-3 top-3 flex items-center gap-1.5 rounded-full bg-slate-950/75 px-3 py-1 text-xs font-medium text-white backdrop-blur-sm">
          {capturedPreview ? (
            <>
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
              Face ID Captured (128-D Vector)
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
                ? "Align face inside frame"
                : startingCamera
                  ? "Requesting camera access..."
                  : permissionState === "denied"
                    ? "Camera blocked — unlock or use Selfie"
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
        <div className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="space-y-1">
            <p className="font-semibold">Camera Permission Blocked</p>
            <p>
              Tap the icon in your browser address bar →{" "}
              <strong>Permissions</strong> → <strong>Camera</strong> →{" "}
              <strong>Allow</strong>, then tap{" "}
              <strong>Allow / Start Camera</strong> again — or use your{" "}
              <strong>Phone Camera App (Selfie)</strong> below.
            </p>
          </div>
        </div>
      )}

      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {capturedPreview ? (
        <Button
          type="button"
          variant="outline"
          onClick={handleRetake}
          className="w-full"
        >
          <RefreshCw className="h-4 w-4" />
          Retake Face Photo
        </Button>
      ) : (
        <div className="space-y-2">
          {!cameraReady ? (
            <Button
              type="button"
              onClick={handleStartCameraClick}
              disabled={startingCamera || processingSelfie}
              className="w-full"
            >
              {startingCamera ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Starting Camera...
                </>
              ) : (
                <>
                  <Camera className="h-4 w-4" />
                  Allow / Start Camera
                </>
              )}
            </Button>
          ) : (
            <Button
              type="button"
              onClick={handleCapture}
              disabled={!modelsReady || capturing || processingSelfie}
              className="w-full"
            >
              {capturing ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Extracting Facial Vector...
                </>
              ) : (
                <>
                  <Camera className="h-4 w-4" />
                  Capture & Register Face ID
                </>
              )}
            </Button>
          )}

          <Button
            type="button"
            variant="outline"
            disabled={processingSelfie}
            onClick={() => fileInputRef.current?.click()}
            className="w-full"
          >
            {processingSelfie ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Extracting Face ID from Selfie...
              </>
            ) : (
              <>
                <Smartphone className="h-4 w-4" />
                Use Phone Camera App (Selfie)
              </>
            )}
          </Button>
        </div>
      )}
    </div>
  );
}
