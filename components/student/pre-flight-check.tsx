"use client";

import * as React from "react";
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  Loader2,
  MapPin,
  Maximize2,
  Mic,
  ScanFace,
  ShieldCheck,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import {
  loadFaceApiModels,
  verifyFaceAgainstStoredDescriptor,
} from "@/lib/proctoring/face-recognition";
import { requestCurrentBaselineLocation } from "@/lib/proctoring/location-monitor";
import {
  requestCameraStream,
  requestMicrophoneStream,
} from "@/lib/proctoring/media";
import type { BaselineLocation, ExamDoc, UserProfile } from "@/types/exam";

interface PreFlightCheckProps {
  exam: ExamDoc;
  student: UserProfile;
  onUnlock: (result: {
    stream: MediaStream;
    fullscreenSupported: boolean;
    audioContext: AudioContext | null;
    baselineLocation: BaselineLocation | null;
    locationPermissionDenied: boolean;
  }) => Promise<void> | void;
}

export function PreFlightCheck({
  exam,
  student,
  onUnlock,
}: PreFlightCheckProps) {
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const videoStreamRef = React.useRef<MediaStream | null>(null);
  const audioStreamRef = React.useRef<MediaStream | null>(null);
  const unlockedRef = React.useRef(false);
  const mountedRef = React.useRef(true);

  const [cameraGranted, setCameraGranted] = React.useState(false);
  const [micGranted, setMicGranted] = React.useState(false);
  const [micLevel, setMicLevel] = React.useState(0);
  const [faceVerified, setFaceVerified] = React.useState(false);
  const [similarityPercent, setSimilarityPercent] = React.useState<
    number | null
  >(null);
  const [fullscreenReady, setFullscreenReady] = React.useState(false);
  const [fullscreenSupported, setFullscreenSupported] = React.useState(true);
  const baselineLocationRef = React.useRef<BaselineLocation | null>(null);
  const [locationDenied, setLocationDenied] = React.useState(false);
  const [locationStatusText, setLocationStatusText] = React.useState(
    "Will lock GPS & room baseline at exam start"
  );

  const [faceModelsReady, setFaceModelsReady] = React.useState(false);
  const [faceModelStatus, setFaceModelStatus] = React.useState(
    "Preparing facial recognition models..."
  );
  const [busyStep, setBusyStep] = React.useState<number | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let active = true;
    mountedRef.current = true;
    loadFaceApiModels((msg) => {
      if (active) setFaceModelStatus(msg);
    })
      .then(() => {
        if (active) {
          setFaceModelsReady(true);
          setFaceModelStatus("Face ID models ready");
        }
      })
      .catch((err) => {
        if (active) {
          setError(
            err instanceof Error
              ? err.message
              : "Failed to preload facial verification models."
          );
        }
      });

    return () => {
      active = false;
      mountedRef.current = false;
      if (!unlockedRef.current) {
        videoStreamRef.current?.getTracks().forEach((t) => t.stop());
        audioStreamRef.current?.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  // Re-attach video preview whenever stream is granted
  React.useEffect(() => {
    if (cameraGranted && videoRef.current && videoStreamRef.current) {
      videoRef.current.srcObject = videoStreamRef.current;
      videoRef.current.play().catch(() => {});
    }
  }, [cameraGranted]);

  // Live microphone audio bar visualizer in Step 2+
  React.useEffect(() => {
    if (!micGranted || !audioStreamRef.current) return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    const ctx = new AudioCtx();
    const src = ctx.createMediaStreamSource(audioStreamRef.current);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    src.connect(analyser);
    const data = new Uint8Array(analyser.frequencyBinCount);

    const timer = window.setInterval(() => {
      analyser.getByteFrequencyData(data);
      const avg =
        data.reduce((acc, val) => acc + val, 0) / Math.max(1, data.length);
      setMicLevel(Math.min(100, Math.round((avg / 90) * 100)));
    }, 120);

    return () => {
      window.clearInterval(timer);
      src.disconnect();
      analyser.disconnect();
      ctx.close().catch(() => {});
    };
  }, [micGranted]);

  const requestCamera = async () => {
    setError(null);
    setBusyStep(1);
    try {
      const stream = await requestCameraStream();
      if (!mountedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      videoStreamRef.current?.getTracks().forEach((t) => t.stop());
      videoStreamRef.current = stream;
      setCameraGranted(true);
    } catch (err) {
      if (!mountedRef.current) return;
      setError(
        err instanceof Error
          ? `Camera denied: ${err.message}`
          : "Camera permission is required to proceed."
      );
    } finally {
      if (mountedRef.current) setBusyStep(null);
    }
  };

  const requestMicrophone = async () => {
    setError(null);
    setBusyStep(2);
    try {
      const stream = await requestMicrophoneStream();
      if (!mountedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      audioStreamRef.current?.getTracks().forEach((t) => t.stop());
      audioStreamRef.current = stream;
      setMicGranted(true);
    } catch (err) {
      if (!mountedRef.current) return;
      setError(
        err instanceof Error
          ? `Microphone denied: ${err.message}`
          : "Microphone permission is required and stays active during the exam."
      );
    } finally {
      if (mountedRef.current) setBusyStep(null);
    }
  };

  const verifyFace = async () => {
    setError(null);
    if (!videoRef.current || !cameraGranted) {
      setError("Complete Step 1 (Camera permission) first.");
      return;
    }
    if (!student.faceDescriptor || student.faceDescriptor.length === 0) {
      setError(
        "No stored Face ID found on your profile. Return to the Student Portal to complete biometric onboarding."
      );
      return;
    }

    setBusyStep(3);
    try {
      const result = await verifyFaceAgainstStoredDescriptor(
        videoRef.current,
        student.faceDescriptor,
        0.52
      );
      setSimilarityPercent(result.similarityPercent);
      if (!result.matched) {
        setFaceVerified(false);
        setError(
          `Face verification failed (${result.similarityPercent}% match, distance ${result.distance}). Improve lighting, remove glasses glare, and try again.`
        );
        return;
      }
      setFaceVerified(true);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Face verification failed. Look directly at the webcam."
      );
    } finally {
      setBusyStep(null);
    }
  };

  const enterFullscreen = async () => {
    setError(null);
    setBusyStep(4);
    try {
      const el = document.documentElement;
      if (typeof el.requestFullscreen === "function") {
        await el.requestFullscreen();
        setFullscreenSupported(true);
        setFullscreenReady(true);
      } else {
        // Fallback for mobile Safari iPhones where requestFullscreen is unsupported on documentElement
        setFullscreenSupported(false);
        setFullscreenReady(true);
      }
    } catch {
      setFullscreenSupported(false);
      setFullscreenReady(true);
    } finally {
      setBusyStep(null);
    }

    // Request baseline GPS lock right inside the Step 4 setup gesture
    setLocationStatusText("Acquiring baseline GPS coordinates...");
    void requestCurrentBaselineLocation(4500).then((res) => {
      if (res.location) {
        baselineLocationRef.current = res.location;
        setLocationDenied(false);
        setLocationStatusText(
          `GPS Locked (±${Math.round(res.location.accuracy)}m)`
        );
      } else if (res.permissionDenied) {
        setLocationDenied(true);
        setLocationStatusText(
          "GPS permission denied — please allow Location access (Scene Lock still active)"
        );
      } else {
        setLocationStatusText(
          "GPS unavailable — Camera Scene Lock will verify room position"
        );
      }
    });
  };

  const launchExam = async () => {
    if (
      !cameraGranted ||
      !micGranted ||
      !faceVerified ||
      !fullscreenReady ||
      !videoStreamRef.current ||
      !audioStreamRef.current
    ) {
      setError("Complete all 4 pre-flight security checks to unlock the exam.");
      return;
    }

    setError(null);
    setBusyStep(5);
    try {
      // Create & resume AudioContext directly inside the Start Exam click gesture
      let unlockedAudioCtx: AudioContext | null = null;
      if (typeof window !== "undefined") {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext })
            .webkitAudioContext;
        if (AudioCtx) {
          try {
            unlockedAudioCtx = new AudioCtx();
            void unlockedAudioCtx.resume().catch(() => {});
          } catch {
            unlockedAudioCtx = null;
          }
        }
      }

      if (
        fullscreenSupported &&
        !document.fullscreenElement &&
        typeof document.documentElement.requestFullscreen === "function"
      ) {
        await document.documentElement.requestFullscreen().catch(() => {});
      }

      let resolvedLocation = baselineLocationRef.current;
      let resolvedDenied = locationDenied;
      if (!resolvedLocation && !locationDenied) {
        const gpsRes = await requestCurrentBaselineLocation(1800);
        if (gpsRes.location) {
          resolvedLocation = gpsRes.location;
          baselineLocationRef.current = gpsRes.location;
        } else if (gpsRes.permissionDenied) {
          resolvedDenied = true;
        }
      }

      const combined = new MediaStream([
        ...videoStreamRef.current.getVideoTracks(),
        ...audioStreamRef.current.getAudioTracks(),
      ]);
      unlockedRef.current = true;
      await onUnlock({
        stream: combined,
        fullscreenSupported,
        audioContext: unlockedAudioCtx,
        baselineLocation: resolvedLocation,
        locationPermissionDenied: resolvedDenied,
      });
    } catch (err) {
      unlockedRef.current = false;
      setError(
        err instanceof Error ? err.message : "Failed to unlock exam session."
      );
    } finally {
      setBusyStep(null);
    }
  };

  const completedSteps =
    Number(cameraGranted) +
    Number(micGranted) +
    Number(faceVerified) +
    Number(fullscreenReady);

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-4 py-6 sm:px-6 lg:py-10">
      <div className="space-y-2 text-center">
        <Badge variant="default" className="px-3 py-1">
          <ShieldCheck className="h-3.5 w-3.5" />
          4-Step Pre-Flight Security Check
        </Badge>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-white sm:text-3xl">
          {exam.title}
        </h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          {exam.questions.length} Questions • {exam.durationMinutes} Minutes •
          Max {exam.maxStrikes} Strikes ({exam.gracePeriodSec}s gaze grace)
        </p>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-xs font-medium text-slate-600 dark:text-slate-400">
          <span>Security Verification Progress</span>
          <span>{completedSteps} / 4 Checks Passed</span>
        </div>
        <Progress value={(completedSteps / 4) * 100} />
      </div>

      {error && (
        <div className="flex items-start gap-2.5 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
          <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Live Webcam Monitor */}
        <Card className="lg:col-span-5">
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Live Biometric Preview</CardTitle>
            <CardDescription className="text-xs">
              {faceModelsReady ? faceModelStatus : faceModelStatus}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="relative aspect-[4/3] overflow-hidden rounded-2xl border border-slate-200 bg-slate-950 dark:border-slate-800">
              {cameraGranted ? (
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  className="h-full w-full -scale-x-100 object-cover"
                />
              ) : (
                <div className="flex h-full flex-col items-center justify-center gap-2 text-slate-400">
                  <Camera className="h-9 w-9" />
                  <p className="text-xs">Camera preview inactive</p>
                </div>
              )}

              {similarityPercent !== null && (
                <div className="absolute bottom-3 left-3 rounded-full bg-slate-950/80 px-3 py-1 text-xs font-semibold text-white backdrop-blur-sm">
                  Face Similarity: {similarityPercent}%
                </div>
              )}
            </div>

            {micGranted && (
              <div className="space-y-1.5 rounded-xl bg-slate-50 p-3 dark:bg-slate-950">
                <div className="flex items-center justify-between text-xs font-medium text-slate-600 dark:text-slate-300">
                  <span className="flex items-center gap-1.5">
                    <Mic className="h-3.5 w-3.5 text-emerald-500" />
                    Live Microphone Input
                  </span>
                  <span>{micLevel}%</span>
                </div>
                <Progress
                  value={micLevel}
                  indicatorClassName="bg-emerald-500 dark:bg-emerald-400"
                />
              </div>
            )}

            <div className="flex items-center gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:bg-slate-950 dark:text-slate-300">
              <MapPin
                className={`h-3.5 w-3.5 shrink-0 ${
                  locationDenied
                    ? "text-amber-500"
                    : "text-indigo-500"
                }`}
              />
              <span>{locationStatusText}</span>
            </div>
          </CardContent>
        </Card>

        {/* 4 Check Steps */}
        <div className="space-y-3 lg:col-span-7">
          {/* Step 1 */}
          <Card
            className={
              cameraGranted
                ? "border-emerald-300 dark:border-emerald-800"
                : undefined
            }
          >
            <CardContent className="flex items-center justify-between gap-4 p-4">
              <div className="flex items-start gap-3">
                <div
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                    cameraGranted
                      ? "bg-emerald-100 text-emerald-600 dark:bg-emerald-950 dark:text-emerald-400"
                      : "bg-indigo-50 text-indigo-600 dark:bg-indigo-950 dark:text-indigo-400"
                  }`}
                >
                  {cameraGranted ? (
                    <CheckCircle2 className="h-5 w-5" />
                  ) : (
                    <Camera className="h-5 w-5" />
                  )}
                </div>
                <div>
                  <p className="text-sm font-semibold text-slate-900 dark:text-white">
                    1. Grant Camera Permission
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Continuous AI face, gaze, and object monitoring.
                  </p>
                </div>
              </div>
              <Button
                type="button"
                size="sm"
                variant={cameraGranted ? "outline" : "default"}
                disabled={busyStep === 1 || cameraGranted}
                onClick={requestCamera}
              >
                {busyStep === 1 ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : cameraGranted ? (
                  "Granted"
                ) : (
                  "Allow Camera"
                )}
              </Button>
            </CardContent>
          </Card>

          {/* Step 2 */}
          <Card
            className={
              micGranted
                ? "border-emerald-300 dark:border-emerald-800"
                : undefined
            }
          >
            <CardContent className="flex items-center justify-between gap-4 p-4">
              <div className="flex items-start gap-3">
                <div
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                    micGranted
                      ? "bg-emerald-100 text-emerald-600 dark:bg-emerald-950 dark:text-emerald-400"
                      : "bg-indigo-50 text-indigo-600 dark:bg-indigo-950 dark:text-indigo-400"
                  }`}
                >
                  {micGranted ? (
                    <CheckCircle2 className="h-5 w-5" />
                  ) : (
                    <Mic className="h-5 w-5" />
                  )}
                </div>
                <div>
                  <p className="text-sm font-semibold text-slate-900 dark:text-white">
                    2. Grant Microphone Permission
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Always-on voice activity detection & War Room listen.
                  </p>
                </div>
              </div>
              <Button
                type="button"
                size="sm"
                variant={micGranted ? "outline" : "default"}
                disabled={!cameraGranted || busyStep === 2 || micGranted}
                onClick={requestMicrophone}
              >
                {busyStep === 2 ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : micGranted ? (
                  "Active"
                ) : (
                  "Allow Mic"
                )}
              </Button>
            </CardContent>
          </Card>

          {/* Step 3 */}
          <Card
            className={
              faceVerified
                ? "border-emerald-300 dark:border-emerald-800"
                : undefined
            }
          >
            <CardContent className="flex items-center justify-between gap-4 p-4">
              <div className="flex items-start gap-3">
                <div
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                    faceVerified
                      ? "bg-emerald-100 text-emerald-600 dark:bg-emerald-950 dark:text-emerald-400"
                      : "bg-indigo-50 text-indigo-600 dark:bg-indigo-950 dark:text-indigo-400"
                  }`}
                >
                  {faceVerified ? (
                    <CheckCircle2 className="h-5 w-5" />
                  ) : (
                    <ScanFace className="h-5 w-5" />
                  )}
                </div>
                <div>
                  <p className="text-sm font-semibold text-slate-900 dark:text-white">
                    3. Facial Identity Verification
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Matches live webcam against your registered Firestore Face
                    ID.
                  </p>
                </div>
              </div>
              <Button
                type="button"
                size="sm"
                variant={faceVerified ? "outline" : "default"}
                disabled={
                  !cameraGranted ||
                  !micGranted ||
                  !faceModelsReady ||
                  busyStep === 3 ||
                  faceVerified
                }
                onClick={verifyFace}
              >
                {busyStep === 3 ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : !faceModelsReady ? (
                  "Loading AI..."
                ) : faceVerified ? (
                  "Verified"
                ) : (
                  "Verify Face"
                )}
              </Button>
            </CardContent>
          </Card>

          {/* Step 4 */}
          <Card
            className={
              fullscreenReady
                ? "border-emerald-300 dark:border-emerald-800"
                : undefined
            }
          >
            <CardContent className="flex items-center justify-between gap-4 p-4">
              <div className="flex items-start gap-3">
                <div
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                    fullscreenReady
                      ? "bg-emerald-100 text-emerald-600 dark:bg-emerald-950 dark:text-emerald-400"
                      : "bg-indigo-50 text-indigo-600 dark:bg-indigo-950 dark:text-indigo-400"
                  }`}
                >
                  {fullscreenReady ? (
                    <CheckCircle2 className="h-5 w-5" />
                  ) : (
                    <Maximize2 className="h-5 w-5" />
                  )}
                </div>
                <div>
                  <p className="text-sm font-semibold text-slate-900 dark:text-white">
                    4. Enter Mandatory Fullscreen Mode
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Locks browser view and monitors tab switches or exits.
                  </p>
                </div>
              </div>
              <Button
                type="button"
                size="sm"
                variant={fullscreenReady ? "outline" : "default"}
                disabled={!faceVerified || busyStep === 4 || fullscreenReady}
                onClick={enterFullscreen}
              >
                {busyStep === 4 ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : fullscreenReady ? (
                  fullscreenSupported ? "Fullscreen On" : "Locked Mode"
                ) : (
                  "Go Fullscreen"
                )}
              </Button>
            </CardContent>
          </Card>

          <Button
            type="button"
            size="lg"
            className="mt-2 min-h-[44px] w-full transition-all duration-200 ease-out"
            disabled={completedSteps < 4 || busyStep === 5}
            onClick={launchExam}
          >
            {busyStep === 5 ? (
              <>
                <Loader2 className="h-5 w-5 animate-spin" />
                Starting Secure Exam...
              </>
            ) : (
              <>
                <ShieldCheck className="h-5 w-5" />
                Unlock &amp; Start Exam Now
              </>
            )}
          </Button>
        </div>
      </div>
    </div>
  );
}
