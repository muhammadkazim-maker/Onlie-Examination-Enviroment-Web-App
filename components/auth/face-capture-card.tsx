"use client";

import * as React from "react";
import { Camera, CheckCircle2, Loader2, RefreshCw, AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  extractSingleFaceDescriptor,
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

export function FaceCaptureCard({
  onCaptured,
  capturedPreview,
  onReset,
}: FaceCaptureCardProps) {
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const streamRef = React.useRef<MediaStream | null>(null);

  const [cameraReady, setCameraReady] = React.useState(false);
  const [modelStatus, setModelStatus] = React.useState<string>("Loading AI face models...");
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
    setCameraReady(false);
  }, []);

  const startCamera = React.useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: "user",
          width: { ideal: 640 },
          height: { ideal: 480 },
        },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
      setError(null);
      setCameraReady(true);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "Unable to access webcam. Please allow camera permission.";
      setError(msg);
    }
  }, []);

  React.useEffect(() => {
    let active = true;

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

    if (!capturedPreview) {
      (async () => {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: "user",
              width: { ideal: 640 },
              height: { ideal: 480 },
            },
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
        } catch (err) {
          if (active) {
            setError(
              err instanceof Error
                ? err.message
                : "Unable to access webcam. Please allow camera permission."
            );
          }
        }
      })();
    }

    return () => {
      active = false;
      stopCamera();
    };
  }, [capturedPreview, stopCamera]);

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

  const handleRetake = () => {
    setError(null);
    onReset?.();
    startCamera();
  };

  return (
    <div className="space-y-3">
      <div className="relative aspect-[4/3] w-full overflow-hidden rounded-2xl border border-slate-200 bg-slate-950 dark:border-slate-800">
        {capturedPreview ? (
          <img
            src={capturedPreview}
            alt="Captured student reference face"
            className="h-full w-full object-cover"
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
              <span className="h-2 w-2 rounded-full bg-emerald-400" />
              {cameraReady ? "Align face inside frame" : "Starting camera..."}
            </>
          ) : (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-400" />
              {modelStatus}
            </>
          )}
        </div>
      </div>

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
        <Button
          type="button"
          onClick={handleCapture}
          disabled={!cameraReady || !modelsReady || capturing}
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
    </div>
  );
}
