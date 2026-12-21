"use client";

import * as React from "react";
import {
  AlertCircle,
  ArrowDown,
  Camera,
  Check,
  CheckCircle2,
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
  REGISTRATION_STEPS,
  type RegisteredPoseKey,
  type RegistrationStepId,
  captureBestFrontalFrame,
  computePoseFromLandmarks,
  createRegistrationState,
  detectFacesFast,
  getFastFaceDetector,
  requestFastCameraStream,
  saveLocalEnrolledFace,
  startAdaptiveFaceLoop,
  stepIdToPoseKey,
  stepRegistrationProgress,
  stopMediaStream,
  waitForVideoFrameReady,
} from "@/lib/fast-face-engine";
import {
  extractFastFaceDescriptor,
  extractSingleFaceDescriptorFromFile,
  loadFaceApiModels,
} from "@/lib/proctoring/face-recognition";
import {
  type RegistrationPhase,
  type StudentFaceProfileBundle,
  saveStudentFaceProfileSync,
  transitionRegistrationPhase,
} from "@/lib/proctoring/face-registration-store";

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

function MiniHeadIcon({ pose, active, done }: { pose: RegistrationStepId; active?: boolean; done?: boolean }) {
  const stroke = done
    ? "stroke-emerald-600 dark:stroke-emerald-400"
    : active
      ? "stroke-indigo-600 dark:stroke-indigo-400"
      : "stroke-slate-500 dark:stroke-zinc-400";
  const fill = done
    ? "fill-emerald-600 dark:fill-emerald-400"
    : active
      ? "fill-indigo-600 dark:fill-indigo-400"
      : "fill-slate-500 dark:fill-zinc-400";

  const shiftX = pose === "left" ? -3.2 : pose === "right" ? 3.2 : 0;
  const shiftY = pose === "up" ? -2.8 : pose === "down" ? 2.8 : 0;

  return (
    <svg viewBox="0 0 36 36" className="h-7 w-7 sm:h-8 sm:w-8" fill="none" aria-hidden="true">
      <circle
        cx="18"
        cy="18"
        r="14"
        className={stroke}
        strokeWidth="1.75"
        strokeDasharray={pose === "center" ? undefined : "3 2"}
      />
      <ellipse
        cx={18 + shiftX * 0.25}
        cy={18 + shiftY * 0.25}
        rx="7.5"
        ry="9.5"
        className={stroke}
        strokeWidth="1.75"
      />
      <circle cx={15.2 + shiftX} cy={16.5 + shiftY} r="1.1" className={fill} />
      <circle cx={20.8 + shiftX} cy={16.5 + shiftY} r="1.1" className={fill} />
      <path
        d={`M ${15.5 + shiftX * 0.85} ${21.8 + shiftY * 0.85} Q ${18 + shiftX * 0.9} ${23.5 + shiftY * 0.85} ${20.5 + shiftX * 0.85} ${21.8 + shiftY * 0.85}`}
        className={stroke}
        strokeWidth="1.5"
        strokeLinecap="round"
      />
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
    pose === "left"
      ? "animate-face-guide-left"
      : pose === "right"
        ? "animate-face-guide-right"
        : pose === "up"
          ? "animate-face-guide-up"
          : pose === "down"
            ? "animate-face-guide-down"
            : "animate-face-guide-center";

  const accent = inZone
    ? "text-emerald-600 dark:text-emerald-400"
    : "text-indigo-600 dark:text-indigo-400";

  const eyeShiftX = pose === "left" ? -4.5 : pose === "right" ? 4.5 : 0;
  const eyeShiftY = pose === "up" ? -3.2 : pose === "down" ? 3.2 : 0;

  return (
    <div
      className={`flex items-center justify-center gap-3 rounded-2xl border px-4 py-2.5 transition-colors duration-200 ${
        inZone
          ? "border-emerald-200 bg-emerald-50/90 dark:border-emerald-500/30 dark:bg-emerald-950/35"
          : "border-slate-200/90 bg-slate-50/90 dark:border-white/10 dark:bg-[#12121A]"
      }`}
    >
      <div className="flex h-12 w-20 shrink-0 items-center justify-center">
        <svg viewBox="0 0 88 48" className="h-12 w-20" fill="none" aria-hidden="true">
          {pose === "left" && (
            <path
              d="M22 24H8M8 24L14 18M8 24L14 30"
              className={`${accent} animate-face-guide-left`}
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}
          {pose === "up" && (
            <path
              d="M44 12V3M44 3L39 8M44 3L49 8"
              className={`${accent} animate-face-guide-up`}
              stroke="currentColor"
              strokeWidth="2.3"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}
          <g className={animClass}>
            <ellipse
              cx="44"
              cy="24"
              rx="11.5"
              ry="14"
              className={accent}
              stroke="currentColor"
              strokeWidth="2.2"
            />
            <circle
              cx={40 + eyeShiftX}
              cy={21 + eyeShiftY}
              r="1.55"
              fill="currentColor"
              className={accent}
            />
            <circle
              cx={48 + eyeShiftX}
              cy={21 + eyeShiftY}
              r="1.55"
              fill="currentColor"
              className={accent}
            />
            <path
              d={`M ${40 + eyeShiftX * 0.75} ${29 + eyeShiftY * 0.75} Q ${44 + eyeShiftX * 0.75} ${31.6 + eyeShiftY * 0.75} ${48 + eyeShiftX * 0.75} ${29 + eyeShiftY * 0.75}`}
              className={accent}
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
            />
          </g>
          {pose === "right" && (
            <path
              d="M66 24H80M80 24L74 18M80 24L74 30"
              className={`${accent} animate-face-guide-right`}
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}
          {pose === "down" && (
            <path
              d="M44 36V45M44 45L39 40M44 45L49 40"
              className={`${accent} animate-face-guide-down`}
              stroke="currentColor"
              strokeWidth="2.3"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}
        </svg>
      </div>
      <div className="min-w-0 text-left">
        <p className={`text-sm font-bold leading-tight ${inZone ? "text-emerald-700 dark:text-emerald-300" : "text-slate-900 dark:text-white"}`}>
          {pose === "center"
            ? "Look Straight"
            : pose === "left"
              ? "← Turn Left"
              : pose === "right"
                ? "Turn Right →"
                : pose === "up"
                  ? "↑ Look Up"
                  : "↓ Look Down"}
        </p>
        <p className="mt-0.5 text-xs text-slate-600 dark:text-zinc-400">
          {pose === "center"
            ? "Face the camera straight ahead"
            : pose === "left"
              ? "Slowly turn slightly to your left"
              : pose === "right"
                ? "Slowly turn slightly to your right"
                : pose === "up"
                  ? "Gently tilt your chin upward"
                  : "Gently tilt your chin downward"}
        </p>
      </div>
    </div>
  );
}

async function dataUrlToFile(dataUrl: string, filename = "face-ref.jpg"): Promise<File> {
  const res = await fetch(dataUrl);
  const blob = await res.blob();
  return new File([blob], filename, { type: blob.type || "image/jpeg" });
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
    capturedPreview ? "completed" : "intro"
  );
  const [completedPreview, setCompletedPreview] = React.useState<string | null>(
    capturedPreview ?? null
  );
  const [cameraReady, setCameraReady] = React.useState(false);
  const [startingCamera, setStartingCamera] = React.useState(false);
  const [processingSelfie, setProcessingSelfie] = React.useState(false);
  const [permissionState, setPermissionState] =
    React.useState<CameraPermState>("unknown");
  const [detectorReady, setDetectorReady] = React.useState(false);
  const [detectorStatus, setDetectorStatus] = React.useState(
    "Preparing fast face scanner..."
  );

  const [stepIndex, setStepIndex] = React.useState<0 | 1 | 2 | 3 | 4>(0);
  const [displayPercent, setDisplayPercent] = React.useState(0);
  const [inTargetZone, setInTargetZone] = React.useState(false);
  const [coachHint, setCoachHint] = React.useState(
    "Center your face inside the circle"
  );
  const [error, setError] = React.useState<string | null>(null);
  const [localContinuing, setLocalContinuing] = React.useState(false);

  const regStateRef = React.useRef(createRegistrationState());
  const bestFrontalRef = React.useRef<CapturedFrontalCandidate | null>(null);
  const bestPoseFramesRef = React.useRef<
    Partial<Record<RegisteredPoseKey, CapturedFrontalCandidate>>
  >({});
  const poseDescriptorPromisesRef = React.useRef<
    Partial<Record<RegisteredPoseKey, Promise<number[] | null>>>
  >({});
  const poseDescriptorsRef = React.useRef<Partial<Record<RegisteredPoseKey, number[]>>>({});
  const frontalDescriptorPromiseRef = React.useRef<Promise<number[] | null> | null>(null);
  const frontalDescriptorRef = React.useRef<number[] | null>(null);
  const lastLoopTimeRef = React.useRef<number>(0);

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

  // Preload shared singleton detector & face-api recognition weights in background
  React.useEffect(() => {
    let active = true;
    let permStatusObj: PermissionStatus | null = null;

    getFastFaceDetector((msg) => {
      if (active) setDetectorStatus(msg);
    })
      .then(() => {
        if (active) {
          setDetectorReady(true);
          setDetectorStatus("Fast scanner ready");
        }
      })
      .catch((err) => {
        if (active) {
          setError(
            err instanceof Error
              ? err.message
              : "Failed to load face detection engine."
          );
        }
      });

    // Load TF.js descriptor model in parallel without blocking camera startup
    loadFaceApiModels().catch(() => {
      // Handled gracefully during finalization if offline/slow
    });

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
        // Safari does not always implement camera permissions query
      }
    })();

    return () => {
      active = false;
      if (permStatusObj) {
        permStatusObj.onchange = null;
      }
      stopMediaStream(streamRef.current);
      streamRef.current = null;
    };
  }, []);

  const stopCamera = React.useCallback(() => {
    stopMediaStream(streamRef.current);
    streamRef.current = null;
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraReady(false);
  }, []);

  // Re-attach live stream to video element whenever cameraReady flips true
  React.useEffect(() => {
    if (cameraReady && videoRef.current && streamRef.current) {
      const video = videoRef.current;
      video.srcObject = streamRef.current;
      video.play().catch(() => {});
    }
  }, [cameraReady]);

  // Smooth 60fps decoupled SVG progress ring animation via requestAnimationFrame
  React.useEffect(() => {
    if (phase !== "capturing" || !cameraReady) return;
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
  }, [cameraReady, phase, ringCircumference]);

  const resetEnrollmentBuffers = React.useCallback(() => {
    hasCompletedRegistrationRef.current = false;
    continuingClickRef.current = false;
    regStateRef.current = createRegistrationState();
    bestFrontalRef.current = null;
    bestPoseFramesRef.current = {};
    poseDescriptorPromisesRef.current = {};
    poseDescriptorsRef.current = {};
    frontalDescriptorPromiseRef.current = null;
    frontalDescriptorRef.current = null;
    targetPctRef.current = 0;
    renderedPctRef.current = 0;
    lastLoopTimeRef.current = 0;
    setStepIndex(0);
    setDisplayPercent(0);
    setInTargetZone(false);
    setCoachHint("Center your face inside the circle");
    setLocalContinuing(false);
    setError(null);
  }, []);

  const handleStartCamera = async () => {
    resetEnrollmentBuffers();
    setCompletedPreview(null);
    setStartingCamera(true);
    try {
      const stream = await requestFastCameraStream();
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
      const errCode =
        err && typeof err === "object" && "code" in err
          ? String((err as { code?: unknown }).code)
          : "";
      if (errCode === "PERMISSION_DENIED") {
        setPermissionState("denied");
      }
      setError(
        err instanceof Error
          ? err.message
          : "Could not access camera. Try the selfie upload option below."
      );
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

    const finalizeEnrollment = async () => {
      if (completed || hasCompletedRegistrationRef.current) return;
      completed = true;
      hasCompletedRegistrationRef.current = true;
      cancelLoop?.();
      cancelLoop = null;
      targetPctRef.current = 100;
      setDisplayPercent(100);
      setCoachHint("Saving your face profile...");
      setPhase((prev) =>
        transitionRegistrationPhase(prev, "step5_completed", true)
      );

      // Snapshot the best frames/descriptors before stopping camera tracks
      const bestPhoto = bestFrontalRef.current;
      const capturedPoseFrames = { ...bestPoseFramesRef.current };
      const pendingFrontalPromise = frontalDescriptorPromiseRef.current;
      const posePromisesSnapshot = { ...poseDescriptorPromisesRef.current };
      const neutralBaseline: EnrolledNeutralBaseline = {
        yawDeg: Number(regStateRef.current.neutralYawDeg.toFixed(2)),
        pitchDeg: Number(regStateRef.current.neutralPitchDeg.toFixed(2)),
        ratio: Number(regStateRef.current.neutralRatio.toFixed(4)),
        verticalRatio: Number(regStateRef.current.neutralVerticalRatio.toFixed(4)),
      };

      // Stop camera cleanly NOW — phase stays locked on "saving" -> "completed"!
      stopCamera();

      try {
        if (!bestPhoto?.dataUrl) {
          throw new Error(
            "Could not capture a clear front-facing photo. Please retry in better lighting."
          );
        }

        // Wait for background Step 1 descriptor (or extract from the sharp frontal JPEG)
        let descriptor: number[] | null = frontalDescriptorRef.current;
        if (!descriptor && pendingFrontalPromise) {
          descriptor = await Promise.race([
            pendingFrontalPromise,
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000)),
          ]);
        }

        if (!descriptor || descriptor.length !== 128) {
          try {
            const file = await dataUrlToFile(bestPhoto.dataUrl);
            const extracted = await Promise.race([
              extractSingleFaceDescriptorFromFile(file),
              new Promise<null>((resolve) => setTimeout(() => resolve(null), 7000)),
            ]);
            if (extracted?.descriptor?.length === 128) {
              descriptor = extracted.descriptor;
            }
          } catch {
            // Keep empty descriptor only if TF.js fails completely; photo is still saved!
          }
        }

        const poseKeys: RegisteredPoseKey[] = ["straight", "left", "right", "up", "down"];
        const pendingPoseEntries = poseKeys
          .filter((key) => !poseDescriptorsRef.current[key] && posePromisesSnapshot[key])
          .map((key) => posePromisesSnapshot[key]!.catch(() => null));
        if (pendingPoseEntries.length > 0) {
          await Promise.race([
            Promise.allSettled(pendingPoseEntries),
            new Promise<void>((resolve) => setTimeout(resolve, 1800)),
          ]);
        }

        const safeDescriptor =
          descriptor && descriptor.length === 128 ? descriptor : [];
        if (safeDescriptor.length === 128 && !poseDescriptorsRef.current.straight) {
          poseDescriptorsRef.current.straight = safeDescriptor;
        }

        const posesPayload: EnrolledPosesMap = {};
        for (const key of poseKeys) {
          const frame = key === "straight" ? bestPhoto : capturedPoseFrames[key];
          const poseDesc = poseDescriptorsRef.current[key];
          if (frame?.dataUrl) {
            posesPayload[key] = {
              photoDataUrl: frame.dataUrl,
              descriptor: poseDesc && poseDesc.length === 128 ? poseDesc : null,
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

    (async () => {
      const video = videoRef.current;
      if (!video) return;

      await waitForVideoFrameReady(video, {
        timeoutMs: 4500,
        requireNonBlack: false,
      });
      if (!active || hasCompletedRegistrationRef.current) return;

      const detector = await getFastFaceDetector().catch(() => null);
      if (!active || !detector || hasCompletedRegistrationRef.current) return;
      setDetectorReady(true);

      lastLoopTimeRef.current = performance.now();

      cancelLoop = startAdaptiveFaceLoop(async () => {
        if (!active || completed || hasCompletedRegistrationRef.current) return 120;
        const liveVideo = videoRef.current;
        if (!liveVideo || liveVideo.readyState < 2 || liveVideo.videoWidth <= 0) {
          return 120;
        }

        const now = performance.now();
        const elapsedMs = Math.max(16, Math.min(250, now - lastLoopTimeRef.current));
        lastLoopTimeRef.current = now;

        const detection = await detectFacesFast(liveVideo, detector);
        if (!active || completed || hasCompletedRegistrationRef.current || !detection) {
          return 140;
        }

        const faces = detection.faceLandmarks;
        const multipleFaces = faces.length > 1;
        const primary = faces[0];
        const poseReading = primary
          ? computePoseFromLandmarks(
              primary,
              detection.facialTransformationMatrixes?.[0]?.data ?? null,
              liveVideo.videoWidth,
              liveVideo.videoHeight
            )
          : null;

        const result = stepRegistrationProgress(
          regStateRef.current,
          poseReading,
          elapsedMs,
          { multipleFaces }
        );
        regStateRef.current = result.state;

        // Smoothly drive 60fps ring ref + throttled React text state
        targetPctRef.current = result.overallPercent;
        setDisplayPercent(result.overallPercent);
        setStepIndex(result.state.stepIndex);
        setInTargetZone(result.inTargetZone);
        if (result.state.coachHint) {
          setCoachHint(result.state.coachHint);
        }

        // Keep sharpest, brightest 224x224 JPEG (0.78) crop with 45% padding for ALL 5 steps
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
            }
          }
        }

        // Fire non-blocking 128-D descriptor extraction the moment each of the 5 poses finishes
        if (result.justCompletedStep) {
          const completedKey = stepIdToPoseKey(result.justCompletedStep);
          if (!poseDescriptorPromisesRef.current[completedKey]) {
            const promise = extractFastFaceDescriptor(liveVideo)
              .then((desc) => {
                if (desc && desc.length === 128) {
                  poseDescriptorsRef.current[completedKey] = desc;
                  if (completedKey === "straight") {
                    frontalDescriptorRef.current = desc;
                  }
                }
                return desc;
              })
              .catch(() => null);
            poseDescriptorPromisesRef.current[completedKey] = promise;
            if (completedKey === "straight") {
              frontalDescriptorPromiseRef.current = promise;
            }
          }
        }

        if (result.state.allCompleted) {
          void finalizeEnrollment();
        }

        return detection.inferenceMs;
      }, 75);
    })();

    return () => {
      active = false;
      cancelLoop?.();
    };
  }, [cameraReady, phase, stopCamera]);

  const handleSelfieFileChange = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    hasCompletedRegistrationRef.current = true;
    setProcessingSelfie(true);
    setError(null);
    setPhase((prev) =>
      transitionRegistrationPhase(prev, "step5_completed", true)
    );
    stopCamera();

    try {
      const res = await extractSingleFaceDescriptorFromFile(file);
      const registeredAt = Date.now();
      const activeUserId = userIdRef.current;

      saveLocalEnrolledFace(activeUserId, {
        photoDataUrl: res.snapshotDataUrl,
        faceDescriptor: res.descriptor,
        confidence: res.confidence,
      });
      const savedBundle = saveStudentFaceProfileSync(activeUserId, {
        photoDataUrl: res.snapshotDataUrl,
        referenceFacePhoto: res.snapshotDataUrl,
        faceDescriptor: res.descriptor,
        confidence: res.confidence,
        registeredAt,
      });

      if (mountedRef.current) {
        setCompletedPreview(res.snapshotDataUrl);
        setPhase((prev) =>
          transitionRegistrationPhase(prev, "save_succeeded", true)
        );
        onCapturedRef.current({
          photoDataUrl: res.snapshotDataUrl,
          faceDescriptor: res.descriptor,
          confidence: res.confidence,
          registeredAt,
        });
        if (savedBundle) {
          onCompleteRef.current?.(savedBundle);
        }
      }
    } catch (err) {
      if (mountedRef.current) {
        setError(
          err instanceof Error
            ? err.message
            : "Could not detect a clear single face in that photo. Retake in good lighting."
        );
        setPhase((prev) =>
          transitionRegistrationPhase(prev, "save_failed", true)
        );
      }
    } finally {
      if (mountedRef.current) setProcessingSelfie(false);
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
    capturedPreview && phase !== "saving" && phase !== "error"
      ? "completed"
      : phase;
  const isContinueBusy = continuing || localContinuing;

  // PHASE: "saving" (camera stopped cleanly; never bounce back to Start Camera)
  if (effectivePhase === "saving") {
    return (
      <div className="flex flex-col items-center justify-center gap-3 rounded-3xl border border-indigo-200/80 bg-white px-6 py-12 text-center shadow-sm dark:border-indigo-500/25 dark:bg-[#0A0A0E]">
        <div className="flex h-16 w-16 items-center justify-center rounded-full border border-indigo-200 bg-indigo-50 text-indigo-600 dark:border-indigo-400/30 dark:bg-indigo-500/15 dark:text-indigo-300">
          <Loader2 className="h-8 w-8 animate-spin" />
        </div>
        <div className="space-y-1">
          <h3 className="portal-display text-base font-bold text-slate-900 dark:text-white">
            Saving your face profile...
          </h3>
          <p className="text-xs text-slate-500 dark:text-zinc-400">
            Locking your 5-angle biometric setup securely.
          </p>
        </div>
      </div>
    );
  }

  // PHASE: "error" (explicit retry — never silently loops to Start Camera)
  if (effectivePhase === "error") {
    return (
      <div className="space-y-4 rounded-3xl border border-rose-200 bg-white p-5 text-center shadow-sm dark:border-rose-500/30 dark:bg-[#0A0A0E]">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-rose-50 text-rose-600 dark:bg-rose-950/40 dark:text-rose-400">
          <AlertCircle className="h-6 w-6" />
        </div>
        <div className="space-y-1">
          <h3 className="portal-display text-base font-bold text-slate-900 dark:text-white">
            Setup Needs a Quick Retry
          </h3>
          <p className="text-xs leading-relaxed text-slate-600 dark:text-zinc-400">
            {error || "Could not finish saving your face profile. Please try again."}
          </p>
        </div>
        <Button
          type="button"
          size="lg"
          onClick={handleRetake}
          className="min-h-[48px] w-full"
        >
          <RefreshCw className="h-4 w-4" />
          Retry Face Setup
        </Button>
      </div>
    );
  }

  // PHASE: "completed" (emerald confirmation — Redo Setup is the ONLY reset to intro)
  if (effectivePhase === "completed" && effectivePreview) {
    return (
      <div className="space-y-4 rounded-3xl border border-emerald-200/90 bg-white p-5 text-center shadow-sm dark:border-emerald-500/25 dark:bg-[#0A0A0E]">
        <div className="relative mx-auto w-fit">
          <div className="h-32 w-32 overflow-hidden rounded-full border-4 border-emerald-500/80 shadow-[0_0_24px_rgba(16,185,129,0.28)] sm:h-36 sm:w-36">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={effectivePreview}
              alt="Registered student reference photo"
              className="h-full w-full -scale-x-100 object-cover"
            />
          </div>
          <div className="absolute -bottom-1 -right-1 flex h-10 w-10 items-center justify-center rounded-full border-2 border-white bg-gradient-to-b from-emerald-500 to-teal-600 text-white shadow-md dark:border-[#0A0A0E]">
            <Check className="h-5 w-5 stroke-[3]" />
          </div>
        </div>

        <div className="space-y-1">
          <h3 className="portal-display text-lg font-bold text-slate-900 dark:text-white">
            Face Registration Complete!
          </h3>
          <p className="text-xs leading-relaxed text-slate-600 dark:text-zinc-400">
            All set! Press the button below to continue.
          </p>
        </div>

        <div className="flex flex-col gap-2.5 pt-1">
          {onContinue && (
            <Button
              type="button"
              variant="success"
              size="lg"
              disabled={isContinueBusy}
              onClick={handleContinueClick}
              className="min-h-[48px] w-full"
            >
              {isContinueBusy ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Saving...
                </>
              ) : (
                <>
                  <CheckCircle2 className="h-4 w-4" />
                  {continueLabel}
                </>
              )}
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            onClick={handleRetake}
            className="min-h-[44px] w-full"
          >
            <RefreshCw className="h-4 w-4" />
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
        aria-label="Capture selfie with phone camera app"
      />

      {/* PHASE: "intro" (Step 0 Guided Start Screen — strictly controlled by phase!) */}
      {effectivePhase === "intro" ? (
        <div className="space-y-5 rounded-3xl border border-slate-200/90 bg-white p-5 shadow-sm dark:border-white/[0.10] dark:bg-[#0A0A0E] sm:p-6">
          <div className="grid grid-cols-5 gap-1.5 sm:gap-2">
            {REGISTRATION_STEPS.map((step, idx) => (
              <div
                key={step.id}
                className="flex flex-col items-center gap-1 rounded-2xl border border-slate-200/80 bg-slate-50/90 px-1 py-2.5 text-center dark:border-white/[0.08] dark:bg-[#12121A]"
              >
                <MiniHeadIcon pose={step.id} active={idx === 0} />
                <span className="truncate max-w-full text-[10px] font-semibold text-slate-700 dark:text-zinc-200 sm:text-[11px]">
                  {idx + 1}. {step.shortLabel}
                </span>
              </div>
            ))}
          </div>

          <div className="flex flex-col items-center gap-2 text-center">
            <div className="inline-flex items-center gap-1.5 rounded-full border border-indigo-200/80 bg-indigo-50 px-3 py-1 text-xs font-medium text-indigo-700 dark:border-indigo-400/25 dark:bg-indigo-500/15 dark:text-indigo-200">
              <ArrowDown className="h-3.5 w-3.5 shrink-0" />
              Step 1: Press the button below to turn on your camera
            </div>
            <p className="max-w-xs text-xs leading-relaxed text-slate-500 dark:text-zinc-400">
              {detectorReady
                ? "Takes ~4 seconds — we automatically capture your face from 5 quick angles."
                : detectorStatus}
            </p>
          </div>

          {permissionState === "denied" && (
            <div className="flex items-start gap-2.5 rounded-2xl border border-amber-300/70 bg-amber-50 px-3.5 py-3 text-left text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/35 dark:text-amber-200">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <p className="leading-relaxed">
                <strong>Camera permission is blocked.</strong> Tap the lock icon in
                your browser address bar, set <strong>Camera → Allow</strong>, then
                press the button below.
              </p>
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2 rounded-2xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-left text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-950/35 dark:text-rose-300">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex flex-col gap-2.5">
            <Button
              type="button"
              size="lg"
              onClick={handleStartCamera}
              disabled={startingCamera}
              className="animate-face-cta-glow min-h-[48px] w-full text-sm sm:text-[15px]"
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

            <Button
              type="button"
              variant="outline"
              onClick={() => fileInputRef.current?.click()}
              disabled={processingSelfie}
              className="min-h-[44px] w-full text-xs sm:text-sm"
            >
              {processingSelfie ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Analyzing Selfie...
                </>
              ) : (
                <>
                  <Smartphone className="h-4 w-4" />
                  Use Phone Camera App (Selfie)
                </>
              )}
            </Button>
          </div>
        </div>
      ) : (
        /* SCREEN 2: Apple Face ID–Style Live Capture Screen */
        <div className="space-y-4 rounded-3xl border border-slate-200/90 bg-white p-4 shadow-sm dark:border-white/[0.10] dark:bg-[#0A0A0E] sm:p-5">
          {/* 5-Step Top Progress Stepper (mobile-safe at 320px) */}
          <div className="grid grid-cols-5 gap-1 sm:gap-1.5">
            {REGISTRATION_STEPS.map((step, idx) => {
              const isDone = idx < stepIndex || displayPercent >= 100;
              const isCurrent = idx === stepIndex && !isDone;
              return (
                <div
                  key={step.id}
                  className={`flex min-w-0 flex-col items-center justify-center gap-0.5 rounded-xl border px-1 py-1.5 text-[10px] font-semibold transition-colors duration-200 sm:flex-row sm:gap-1 sm:px-2 sm:py-2 sm:text-[11px] ${
                    isDone
                      ? "border-emerald-300/80 bg-emerald-50 text-emerald-700 dark:border-emerald-500/35 dark:bg-emerald-950/35 dark:text-emerald-300"
                      : isCurrent
                        ? "border-indigo-300 bg-indigo-50 text-indigo-700 dark:border-indigo-400/40 dark:bg-indigo-500/15 dark:text-indigo-200"
                        : "border-slate-200/80 bg-slate-50/70 text-slate-500 dark:border-white/[0.08] dark:bg-[#12121A] dark:text-zinc-500"
                  }`}
                >
                  {isDone ? (
                    <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-white dark:bg-emerald-500">
                      <Check className="h-2.5 w-2.5 stroke-[3]" />
                    </span>
                  ) : (
                    <span
                      className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[9px] font-bold sm:text-[10px] ${
                        isCurrent
                          ? "bg-indigo-600 text-white dark:bg-indigo-500"
                          : "bg-slate-200 text-slate-600 dark:bg-white/10 dark:text-zinc-400"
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
              className="pointer-events-none absolute inset-0 z-10 h-full w-full -rotate-90"
              viewBox="0 0 300 300"
              aria-hidden="true"
            >
              <defs>
                <linearGradient id="faceRingActive" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stopColor="#6366f1" />
                  <stop offset="100%" stopColor="#8b5cf6" />
                </linearGradient>
                <linearGradient id="faceRingDone" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stopColor="#10b981" />
                  <stop offset="100%" stopColor="#14b8a6" />
                </linearGradient>
              </defs>
              <circle
                cx="150"
                cy="150"
                r={ringRadius}
                fill="none"
                className="stroke-slate-200 dark:stroke-white/10"
                strokeWidth="8"
              />
              <circle
                ref={progressCircleRef}
                cx="150"
                cy="150"
                r={ringRadius}
                fill="none"
                stroke={
                  inTargetZone || displayPercent >= 100
                    ? "url(#faceRingDone)"
                    : "url(#faceRingActive)"
                }
                strokeWidth="8"
                strokeLinecap="round"
                strokeDasharray={ringCircumference}
                strokeDashoffset={ringCircumference}
                style={{
                  filter: inTargetZone
                    ? "drop-shadow(0 0 6px rgba(16,185,129,0.5))"
                    : undefined,
                }}
              />
            </svg>

            <div className="absolute inset-[10px] overflow-hidden rounded-full border border-slate-200/80 bg-slate-950 dark:border-white/10">
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                className="h-full w-full -scale-x-100 object-cover"
              />
              {/* Subtle face alignment oval guide */}
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div
                  className={`h-[70%] w-[54%] rounded-[50%] border-2 border-dashed transition-colors duration-200 ${
                    inTargetZone
                      ? "border-emerald-400/85"
                      : "border-white/45"
                  }`}
                />
              </div>

            </div>
          </div>

          {/* Animated Custom SVG Gesture Coach Banner */}
          <GestureCoachBanner pose={activeStep.id} inZone={inTargetZone} />

          {/* Smart Coaching Pill (fixed min-height -> zero layout shift) */}
          <div className="flex min-h-[42px] items-center justify-between gap-3 rounded-xl border border-slate-200/80 bg-slate-50/90 px-3.5 py-2 dark:border-white/[0.08] dark:bg-[#12121A]">
            <span
              className={`min-w-0 truncate text-xs font-medium ${
                inTargetZone
                  ? "text-emerald-700 dark:text-emerald-300"
                  : "text-slate-700 dark:text-zinc-200"
              }`}
            >
              {coachHint}
            </span>
            <span className="shrink-0 font-mono text-xs font-bold text-slate-900 tabular-nums dark:text-white">
              {displayPercent}%
            </span>
          </div>

          {error && (
            <div className="flex items-start gap-2 rounded-2xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-950/35 dark:text-rose-300">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-0.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={handleCancelCamera}
              className="text-xs text-slate-600 dark:text-zinc-400"
            >
              Cancel Camera
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => fileInputRef.current?.click()}
              disabled={processingSelfie}
              className="text-xs"
            >
              {processingSelfie ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Analyzing...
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
