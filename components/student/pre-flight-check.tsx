"use client";

import * as React from "react";
import {
  AlertCircle,
  Camera,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Loader2,
  Maximize2,
  Mic,
  RefreshCw,
  ScanFace,
  ShieldCheck,
  Sun,
  X,
} from "lucide-react";
import {
  FaceCaptureCard,
  type FaceCaptureResult,
} from "@/components/auth/face-capture-card";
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
  captureBestFrontalFrame,
  computePoseFromLandmarks,
  detectFacesFast,
  getFastFaceDetector,
  loadLocalEnrolledFace,
  requestFastCameraStream,
  saveLocalEnrolledFace,
  startAdaptiveFaceLoop,
  stopMediaStream,
  waitForVideoFrameReady,
} from "@/lib/fast-face-engine";
import { getUserBiometrics, updateUserFaceProfile } from "@/lib/firebase-db";
import { computeTimeDomainRms } from "@/lib/proctoring/audio-monitor";
import {
  extractSingleFaceDescriptorFromCanvas,
  isValidFaceDescriptor,
  loadFaceApiModels,
  verifyFaceAgainstStoredDescriptor,
} from "@/lib/proctoring/face-recognition";
import {
  isFreshFaceRegistration,
  saveStudentFaceProfile,
} from "@/lib/proctoring/face-registration-store";
import {
  formatPktDateTime,
  resolveExamOwnerTeacherName,
} from "@/lib/exam-availability";
import {
  isDocumentInFullscreen,
  isFullscreenApiSupported,
  requestBrowserFullscreen,
} from "@/lib/proctoring/fullscreen";
import {
  applyMobileInlineVideoAttributes,
  shouldUseMobileSecureMode,
} from "@/lib/proctoring/mobile-exam-safety";
import {
  createOrResumeGestureAudioContext,
  isMobileBrowser,
  requestMicrophoneStream,
} from "@/lib/proctoring/media";
import {
  DARK_PHOTO_BLOCK_MESSAGE,
  LIGHTING_TIP_TEXT,
  PRE_EXAM_GOOD_LIGHT_MISMATCH_MESSAGE,
  PRE_EXAM_TOO_DARK_MESSAGE,
  analyzeDataUrlLighting,
  analyzeFrameLighting,
} from "@/lib/utils/lighting-check";
import {
  type CameraEnvironment,
  DEFAULT_CAMERA_ENVIRONMENT,
  buildAndroidChromeIntentUrl,
  readClientCameraEnvironment,
} from "@/lib/utils/browser-env";
import {
  DEFAULT_LIVE_CAMERA_SUPPORT,
  type LiveCameraSupport,
  readLiveCameraSupport,
} from "@/lib/utils/camera-fallback";
import { sanitizeUserError } from "@/lib/utils/safe-error-message";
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
    verifiedFaceSnapshot?: string | null;
  }) => Promise<void> | void;
}

const MIC_SAMPLE_TICK_MS = 75;
const VERIFY_TIMEOUT_MS = 18000;
const VERIFY_MAX_CAPTURE_ATTEMPTS = 3;
const VERIFY_RETRY_DELAY_MS = 650;
const LOCAL_VERIFY_DISTANCE_THRESHOLD = 0.58;

async function extractDescriptorFromPhotoUrl(
  photoUrl: string
): Promise<number[] | null> {
  if (typeof document === "undefined" || !photoUrl || !photoUrl.trim()) {
    return null;
  }

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.crossOrigin = "anonymous";
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not load profile photo."));
      el.src = photoUrl;
    });

    const maxDim = 480;
    const scale = Math.min(
      1,
      maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1)
    );
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round((img.naturalWidth || 320) * scale));
    canvas.height = Math.max(1, Math.round((img.naturalHeight || 240) * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    const descriptor = await extractSingleFaceDescriptorFromCanvas(canvas, {
      inferenceTimeoutMs: 6500,
    });
    canvas.width = 0;
    canvas.height = 0;
    return descriptor && isValidFaceDescriptor(descriptor) ? descriptor : null;
  } catch {
    return null;
  }
}

export function PreFlightCheck({
  exam,
  student,
  onUnlock,
}: PreFlightCheckProps) {
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const videoStreamRef = React.useRef<MediaStream | null>(null);
  const audioStreamRef = React.useRef<MediaStream | null>(null);
  const audioContextRef = React.useRef<AudioContext | null>(null);
  const micBarFillRef = React.useRef<HTMLDivElement | null>(null);
  const micPercentTextRef = React.useRef<HTMLSpanElement | null>(null);
  const unlockedRef = React.useRef(false);
  const launchInFlightRef = React.useRef(false);
  const mountedRef = React.useRef(true);
  const verifiedFaceSnapshotRef = React.useRef<string | null>(null);

  const [cameraGranted, setCameraGranted] = React.useState(false);
  const [micGranted, setMicGranted] = React.useState(false);
  const [micLevel, setMicLevel] = React.useState(0);
  const [faceVerified, setFaceVerified] = React.useState(false);
  const [faceFailed, setFaceFailed] = React.useState(false);
  const [faceStatusMessage, setFaceStatusMessage] = React.useState<string>("");
  const [liveFaceDetected, setLiveFaceDetected] = React.useState(false);
  const [similarityPercent, setSimilarityPercent] = React.useState<
    number | null
  >(null);
  const [fullscreenReady, setFullscreenReady] = React.useState(false);
  const [fullscreenSupported, setFullscreenSupported] = React.useState(true);

  const [detectorReady, setDetectorReady] = React.useState(false);
  const [faceModelStatus, setFaceModelStatus] = React.useState(
    "Preparing fast face scanner..."
  );
  const [busyStep, setBusyStep] = React.useState<number | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [cameraSupport, setCameraSupport] = React.useState<LiveCameraSupport>(
    DEFAULT_LIVE_CAMERA_SUPPORT
  );
  const [cameraEnv, setCameraEnv] = React.useState<CameraEnvironment>(
    DEFAULT_CAMERA_ENVIRONMENT
  );
  const [currentHref, setCurrentHref] = React.useState("");
  const [copiedExamLink, setCopiedExamLink] = React.useState(false);

  // Local re-registration escape hatch modal state
  const [reRegisterOpen, setReRegisterOpen] = React.useState(false);
  const [reRegisterPending, setReRegisterPending] =
    React.useState<FaceCaptureResult | null>(null);
  const [reRegisterError, setReRegisterError] = React.useState<string | null>(
    null
  );
  const [savingReRegister, setSavingReRegister] = React.useState(false);
  const savingReRegisterRef = React.useRef(false);
  const freshFaceVerifiedRef = React.useRef(false);
  const [freshFaceVerified, setFreshFaceVerified] = React.useState(false);
  const [localOverrideFace, setLocalOverrideFace] = React.useState<{
    photoDataUrl: string | null;
    faceDescriptor: number[] | null;
  } | null>(null);

  React.useEffect(() => {
    let active = true;
    mountedRef.current = true;

    const detectedSupport = readLiveCameraSupport();
    const detectedEnv = readClientCameraEnvironment();
    const detectedHref = typeof window !== "undefined" ? window.location.href : "";
    const detectedMobileSecure = shouldUseMobileSecureMode({
      fullscreenApiSupported: isFullscreenApiSupported(),
    });
    queueMicrotask(() => {
      if (!active) return;
      setCameraSupport(detectedSupport);
      setCameraEnv(detectedEnv);
      setCurrentHref(detectedHref);
      if (detectedMobileSecure) {
        setFullscreenSupported(false);
      }
    });

    const canRunLiveProctoring =
      detectedSupport.isSecureContext &&
      detectedSupport.hasGetUserMedia &&
      !detectedEnv.isInAppBrowser;

    const mobileDevice = isMobileBrowser();
    if (canRunLiveProctoring) {
      getFastFaceDetector((msg) => {
        if (active) setFaceModelStatus(msg);
      })
        .then(() => {
          if (active) {
            setDetectorReady(true);
            setFaceModelStatus("Face scanner ready");
          }
          // On mobile, never initialize TF.js/face-api concurrently with MediaPipe
          if (!mobileDevice && active) {
            loadFaceApiModels((msg) => {
              if (active) setFaceModelStatus(msg);
            })
              .then(() => {
                if (active) {
                  setFaceModelStatus("Face ID models ready");
                }
              })
              .catch((err) => {
                if (active) {
                  console.warn("[PreFlightCheck] face-api preload warning:", err);
                }
              });
          }
        })
        .catch(() => {
          // Non-fatal: face-api or local photo check can still run
        });
    }

    const resumePreFlightVideo = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      const v = videoRef.current;
      if (v && v.srcObject && v.paused) {
        void v.play().catch(() => {});
      }
    };
    document.addEventListener("visibilitychange", resumePreFlightVideo);
    window.addEventListener("orientationchange", resumePreFlightVideo);
    window.addEventListener("resize", resumePreFlightVideo);

    return () => {
      active = false;
      mountedRef.current = false;
      document.removeEventListener("visibilitychange", resumePreFlightVideo);
      window.removeEventListener("orientationchange", resumePreFlightVideo);
      window.removeEventListener("resize", resumePreFlightVideo);
      if (!unlockedRef.current) {
        stopMediaStream(videoStreamRef.current);
        stopMediaStream(audioStreamRef.current);
        if (
          audioContextRef.current &&
          audioContextRef.current.state !== "closed") {
          void audioContextRef.current.close().catch(() => {});
        }
      }
    };
  }, []);

  // Fetch single-student 128-D descriptor ONCE via cached opt-in helper (never during login/dashboard)
  React.useEffect(() => {
    let active = true;
    const cachedLocalFace = loadLocalEnrolledFace(student.uid);
    const hasLocalVector =
      (student.faceDescriptor && student.faceDescriptor.length === 128) ||
      (cachedLocalFace?.faceDescriptor && cachedLocalFace.faceDescriptor.length === 128);
    if (hasLocalVector || !student.uid) return;

    void getUserBiometrics(student.uid)
      .then((bio) => {
        if (!active || !bio.faceDescriptor || bio.faceDescriptor.length !== 128) return;
        setLocalOverrideFace((prev) => ({
          photoDataUrl: prev?.photoDataUrl ?? bio.photoUrl ?? student.photoUrl ?? null,
          faceDescriptor: bio.faceDescriptor,
        }));
        saveLocalEnrolledFace(student.uid, {
          photoDataUrl: bio.photoUrl ?? student.photoUrl ?? "",
          faceDescriptor: bio.faceDescriptor,
          confidence: 0.9,
        });
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [student.faceDescriptor, student.photoUrl, student.uid]);

  // Re-attach video preview whenever stream is granted (enforcing iOS inline playback)
  React.useEffect(() => {
    if (cameraGranted && videoRef.current && videoStreamRef.current) {
      applyMobileInlineVideoAttributes(videoRef.current);
      videoRef.current.srcObject = videoStreamRef.current;
      videoRef.current.play().catch(() => {});
    }
  }, [cameraGranted]);

  // Lightweight live face presence indicator via shared singleton detector
  React.useEffect(() => {
    if (!cameraGranted || !detectorReady || faceVerified || reRegisterOpen) {
      return;
    }
    let active = true;
    let cancelLoop: (() => void) | null = null;

    (async () => {
      const video = videoRef.current;
      if (!video) return;
      const detector = await getFastFaceDetector().catch(() => null);
      if (!active || !detector) return;

      cancelLoop = startAdaptiveFaceLoop(async () => {
        if (!active || busyStep === 3) return 180;
        const liveVideo = videoRef.current;
        if (!liveVideo || liveVideo.readyState < 2 || liveVideo.videoWidth <= 0) {
          return 180;
        }
        const detection = await detectFacesFast(liveVideo, detector);
        if (!active || !detection) return 200;
        setLiveFaceDetected(detection.faceLandmarks.length === 1);
        return Math.max(120, detection.inferenceMs);
      }, 150);
    })();

    return () => {
      active = false;
      cancelLoop?.();
    };
  }, [cameraGranted, detectorReady, faceVerified, reRegisterOpen, busyStep]);

  // Passive live microphone time-domain RMS audio bar visualizer once mic permission is granted.
  React.useEffect(() => {
    if (!micGranted || !audioStreamRef.current) return;

    let stopped = false;
    let source: MediaStreamAudioSourceNode | null = null;
    let analyser: AnalyserNode | null = null;
    let timer: number | null = null;

    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtx) return;

      const ctx =
        audioContextRef.current && audioContextRef.current.state !== "closed" ? audioContextRef.current
          : new AudioCtx();
      audioContextRef.current = ctx;

      if (ctx.state === "suspended") {
        void ctx.resume().catch(() => {});
      }

      source = ctx.createMediaStreamSource(audioStreamRef.current);
      analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.45;
      source.connect(analyser);

      const timeData = new Uint8Array(analyser.fftSize);
      const floatTimeData =
        typeof analyser.getFloatTimeDomainData === "function" ? new Float32Array(analyser.fftSize)
          : null;
      const mobile = isMobileBrowser();
      let lastReactLevelUpdateAt = 0;

      timer = window.setInterval(() => {
        if (stopped || !analyser) return;
        try {
          if (ctx.state === "suspended") {
            void ctx.resume().catch(() => {});
          }

          analyser.getByteTimeDomainData(timeData);
          if (floatTimeData) {
            analyser.getFloatTimeDomainData(floatTimeData);
          }

          const rms = computeTimeDomainRms(timeData, floatTimeData);
          const gainMultiplier = mobile ? 320 : 340;
          const level = Math.min(100, Math.round(rms * gainMultiplier));

          if (micBarFillRef.current) {
            micBarFillRef.current.style.width = `${level}%`;
          }
          if (micPercentTextRef.current) {
            micPercentTextRef.current.textContent = `${level}%`;
          }

          const now = Date.now();
          if (now - lastReactLevelUpdateAt >= 180) {
            lastReactLevelUpdateAt = now;
            setMicLevel(level);
          }
        } catch {
          // Ignore transient buffer read errors
        }
      }, MIC_SAMPLE_TICK_MS);
    } catch {
      // Ignore Web Audio visualizer errors; mic stream is already verified live
    }

    return () => {
      stopped = true;
      if (timer !== null) {
        window.clearInterval(timer);
      }
      try {
        source?.disconnect();
        analyser?.disconnect();
      } catch {
        // Keep shared audioContextRef open
      }
    };
  }, [micGranted]);

  const resolveEnrolledReference = React.useCallback(() => {
    const cached = loadLocalEnrolledFace(student.uid);
    const descriptor =
      localOverrideFace?.faceDescriptor &&
      localOverrideFace.faceDescriptor.length === 128
        ? localOverrideFace.faceDescriptor
        : student.faceDescriptor && student.faceDescriptor.length === 128
          ? student.faceDescriptor
          : cached?.faceDescriptor && cached.faceDescriptor.length === 128
            ? cached.faceDescriptor
            : null;
    const photoUrl =
      localOverrideFace?.photoDataUrl ||
      student.photoUrl ||
      cached?.photoDataUrl ||
      null;
    const poseDescriptors: number[][] = [];
    if (descriptor && descriptor.length === 128) poseDescriptors.push(descriptor);
    if (cached?.poses) {
      for (const entry of Object.values(cached.poses)) {
        if (entry?.descriptor && entry.descriptor.length === 128) {
          poseDescriptors.push(entry.descriptor);
        }
      }
    }
    return { descriptor, photoUrl, poseDescriptors };
  }, [localOverrideFace, student.faceDescriptor, student.photoUrl, student.uid]);

  const requestCamera = async () => {
    setError(null);
    setBusyStep(1);
    try {
      // Stop any previous registration/preview tracks cleanly & wait 200ms before acquiring
      if (videoStreamRef.current) {
        stopMediaStream(videoStreamRef.current);
        videoStreamRef.current = null;
        await new Promise((r) => setTimeout(r, 200));
      }
      const stream = await requestFastCameraStream();
      if (!mountedRef.current) {
        stopMediaStream(stream);
        return;
      }
      videoStreamRef.current = stream;
      setCameraGranted(true);
    } catch (err) {
      if (!mountedRef.current) return;
      setError(
        sanitizeUserError(
          err instanceof Error
            ? `Camera denied: ${err.message}`
            : "Camera permission is required to proceed.",
          "face"
        )
      );
    } finally {
      if (mountedRef.current) setBusyStep(null);
    }
  };

  const requestMicrophone = async () => {
    setError(null);
    setBusyStep(2);
    try {
      audioContextRef.current = await createOrResumeGestureAudioContext(
        audioContextRef.current
      );

      const stream = await requestMicrophoneStream(audioStreamRef.current);
      if (!mountedRef.current) {
        stopMediaStream(stream);
        return;
      }

      if (audioStreamRef.current && audioStreamRef.current !== stream) {
        stopMediaStream(audioStreamRef.current);
      }
      audioStreamRef.current = stream;

      const liveAudioTracks = stream
        .getAudioTracks()
        .filter((t) => t.readyState === "live");
      if (liveAudioTracks.length === 0) {
        throw new Error(
        "No live microphone track detected. Check your input device and try again.");
      }
      liveAudioTracks.forEach((t) => {
        t.enabled = true;
      });

      if (
        audioContextRef.current &&
        audioContextRef.current.state === "suspended") {
        await audioContextRef.current.resume().catch(() => {});
      }

      setMicGranted(true);
    } catch (err) {
      if (!mountedRef.current) return;
      setMicGranted(false);
      setError(
        sanitizeUserError(
          err instanceof Error
            ? `Microphone denied: ${err.message}`
            : "Microphone permission is required and stays active during the exam.",
          "exam"
        )
      );
    } finally {
      if (mountedRef.current) setBusyStep(null);
    }
  };

  const verifyFace = async () => {
    setError(null);
    setFaceFailed(false);
    setFaceStatusMessage("");

    const video = videoRef.current;
    if (!video || !cameraGranted) {
      setError("Complete Step 1 (Camera permission) first.");
      return;
    }

    const { descriptor: initialDescriptor, photoUrl: enrolledPhotoUrl } =
      resolveEnrolledReference();

    if (!initialDescriptor && !enrolledPhotoUrl) {
      setFaceFailed(true);
      setError(
        "No registered Face ID photo found. Tap Re-Register Face below to complete quick setup."
      );
      return;
    }

    setBusyStep(3);
    setFaceStatusMessage("Checking lighting and camera clarity...");

    let aborted = false;
    const timeoutId = window.setTimeout(() => {
      aborted = true;
    }, VERIFY_TIMEOUT_MS);

    try {
      // 1. Wait for a real non-black camera frame
      const frameStatus = await waitForVideoFrameReady(video, {
        timeoutMs: 4000,
        minBrightness: 22,
        requireNonBlack: true,
      });
      if (!frameStatus.ready) {
        setFaceFailed(true);
        setError(
          frameStatus.brightness < 55
            ? PRE_EXAM_TOO_DARK_MESSAGE
            : "Camera video is still warming up. Wait a moment and tap Retry Verification."
        );
        return;
      }

      // 2. Real-time darkness / lighting check before matching
      const initialLighting = analyzeFrameLighting(video);
      if (initialLighting.status === "too_dark") {
        verifiedFaceSnapshotRef.current = null;
        setFaceVerified(false);
        setFaceFailed(true);
        setFaceStatusMessage("");
        setError(PRE_EXAM_TOO_DARK_MESSAGE);
        return;
      }

      // 3. Resolve 128-D descriptor strictly on-device (extract from saved photo for legacy profiles)
      let activeDescriptor =
        initialDescriptor && isValidFaceDescriptor(initialDescriptor)
          ? initialDescriptor
          : null;

      if (!activeDescriptor && enrolledPhotoUrl) {
        setFaceStatusMessage("Preparing your registered profile photo...");
        const extracted = await extractDescriptorFromPhotoUrl(enrolledPhotoUrl);
        if (extracted && isValidFaceDescriptor(extracted)) {
          activeDescriptor = extracted;
          setLocalOverrideFace({
            photoDataUrl: enrolledPhotoUrl,
            faceDescriptor: extracted,
          });
          const uid = student.uid.trim();
          saveLocalEnrolledFace(uid, {
            photoDataUrl: enrolledPhotoUrl,
            faceDescriptor: extracted,
            confidence: 0.9,
          });
          // Safely backfill descriptor only if the student profile had none stored
          if (
            !student.faceDescriptor ||
            student.faceDescriptor.length !== 128
          ) {
            void updateUserFaceProfile(uid, enrolledPhotoUrl, extracted).catch(
              () => {}
            );
          }
        }
      }

      if (!activeDescriptor) {
        verifiedFaceSnapshotRef.current = null;
        setFaceVerified(false);
        setFaceFailed(true);
        setFaceStatusMessage("");
        setError(
          "Your registered photo could not be verified clearly. Please move to a well-lit area and tap Re-Register Face."
        );
        return;
      }

      // 4. Local-only on-device 128-D face descriptor verification (zero external quota calls)
      const detector = await getFastFaceDetector().catch(() => null);
      let bestLiveSnapshot: string | null = null;
      let lastLocalResult: {
        matched: boolean;
        distance: number;
        similarityPercent: number;
        snapshotDataUrl: string;
      } | null = null;
      let lastFailureReason = "";

      for (
        let attempt = 1;
        attempt <= VERIFY_MAX_CAPTURE_ATTEMPTS;
        attempt += 1
      ) {
        if (aborted) {
          throw new Error(
            "Face verification took too long. Please check your lighting and tap Retry Verification."
          );
        }

        const attemptLighting = analyzeFrameLighting(video);
        if (attemptLighting.status === "too_dark") {
          verifiedFaceSnapshotRef.current = null;
          setFaceVerified(false);
          setFaceFailed(true);
          setFaceStatusMessage("");
          setError(PRE_EXAM_TOO_DARK_MESSAGE);
          return;
        }

        setFaceStatusMessage(
          attempt === 1
            ? "Face Detected — Verifying Identity..."
            : `Adjusting scan (attempt ${attempt} of ${VERIFY_MAX_CAPTURE_ATTEMPTS})...`
        );

        if (detector) {
          const det = await detectFacesFast(video, detector);
          const face = det?.faceLandmarks?.[0];
          if (face) {
            setLiveFaceDetected(true);
            const pose = computePoseFromLandmarks(
              face,
              det.facialTransformationMatrixes?.[0]?.data ?? null,
              video.videoWidth,
              video.videoHeight
            );
            const candidate = captureBestFrontalFrame(video, pose.box);
            if (candidate?.dataUrl && candidate.brightness >= 20) {
              bestLiveSnapshot = candidate.dataUrl;
            }
          }
        }

        try {
          const res = await verifyFaceAgainstStoredDescriptor(
            video,
            activeDescriptor,
            LOCAL_VERIFY_DISTANCE_THRESHOLD
          );
          lastLocalResult = res;
          if (res.snapshotDataUrl) {
            bestLiveSnapshot = res.snapshotDataUrl;
          }
          if (res.matched) {
            setSimilarityPercent(res.similarityPercent);
            verifiedFaceSnapshotRef.current =
              res.snapshotDataUrl || bestLiveSnapshot;
            setFaceVerified(true);
            setFaceFailed(false);
            setFaceStatusMessage("Identity Verified!");
            return;
          }
          lastFailureReason = PRE_EXAM_GOOD_LIGHT_MISMATCH_MESSAGE;
        } catch (localErr) {
          lastFailureReason = sanitizeUserError(localErr, "face");
        }

        if (attempt < VERIFY_MAX_CAPTURE_ATTEMPTS) {
          await new Promise((r) => setTimeout(r, VERIFY_RETRY_DELAY_MS));
        }
      }

      if (lastLocalResult) {
        setSimilarityPercent(lastLocalResult.similarityPercent);
      }

      const finalLighting = analyzeFrameLighting(video);
      verifiedFaceSnapshotRef.current = null;
      setFaceVerified(false);
      setFaceFailed(true);
      setFaceStatusMessage("");

      if (finalLighting.status === "too_dark") {
        setError(PRE_EXAM_TOO_DARK_MESSAGE);
      } else if (lastLocalResult) {
        setError(PRE_EXAM_GOOD_LIGHT_MISMATCH_MESSAGE);
      } else {
        setError(sanitizeUserError(lastFailureReason, "face"));
      }
    } catch (err) {
      if (!mountedRef.current) return;
      verifiedFaceSnapshotRef.current = null;
      setFaceVerified(false);
      setFaceFailed(true);
      setFaceStatusMessage("");
      setError(sanitizeUserError(err, "face"));
    } finally {
      window.clearTimeout(timeoutId);
      if (mountedRef.current) setBusyStep(null);
    }
  };

  const handleSaveReRegistration = async () => {
    if (!reRegisterPending || savingReRegisterRef.current) return;
    savingReRegisterRef.current = true;
    setSavingReRegister(true);
    setError(null);
    setReRegisterError(null);
    const pending = reRegisterPending;

    try {
      const lighting = await analyzeDataUrlLighting(pending.photoDataUrl);
      if (lighting.status === "too_dark") {
        setReRegisterPending(null);
        setReRegisterError(DARK_PHOTO_BLOCK_MESSAGE);
        return;
      }

      const registeredAt = pending.registeredAt ?? Date.now();
      const uid = student.uid.trim();
      const validDesc =
        pending.faceDescriptor.length === 128 ? pending.faceDescriptor : null;

      saveLocalEnrolledFace(uid, {
        photoDataUrl: pending.photoDataUrl,
        faceDescriptor: validDesc,
        confidence: pending.confidence,
        poses: pending.poses,
        neutralBaseline: pending.neutralBaseline,
      });

      void saveStudentFaceProfile(
        uid,
        {
          photoDataUrl: pending.photoDataUrl,
          referenceFacePhoto: pending.photoDataUrl,
          faceDescriptor: validDesc,
          confidence: pending.confidence,
          poses: pending.poses,
          neutralBaseline: pending.neutralBaseline,
          registeredAt,
        },
        {
          persistRemote: async (bundle) => {
            await updateUserFaceProfile(
              uid,
              bundle.photoDataUrl,
              bundle.faceDescriptor ?? []
            );
          },
          persistRemoteFallback: async (bundle) => {
            await updateUserFaceProfile(
              uid,
              bundle.photoDataUrl,
              bundle.faceDescriptor ?? []
            );
          },
        }
      ).catch(() => {
        // Local backup is already saved for immediate exam-entry verification
      });

      setLocalOverrideFace({
        photoDataUrl: pending.photoDataUrl,
        faceDescriptor: validDesc,
      });

      const isFresh = isFreshFaceRegistration(registeredAt);
      setReRegisterOpen(false);
      setReRegisterPending(null);
      setReRegisterError(null);
      setFaceFailed(false);
      setError(null);

      if (isFresh) {
        // Skip redundant face re-verification and keep camera off until Enter Exam Now
        verifiedFaceSnapshotRef.current = pending.photoDataUrl;
        freshFaceVerifiedRef.current = true;
        setFreshFaceVerified(true);
        setFaceVerified(true);
        setSimilarityPercent(
          Math.round(Math.max(85, Math.min(99, pending.confidence * 100)))
        );
        setFaceStatusMessage("Identity Verified — Ready to Begin");
      } else {
        await requestCamera();
      }
    } catch (err) {
      setReRegisterError(sanitizeUserError(err, "face"));
    } finally {
      savingReRegisterRef.current = false;
      if (mountedRef.current) setSavingReRegister(false);
    }
  };

  const openReRegisterModal = () => {
    // Release exam-entry camera stream cleanly so FaceCaptureCard has sole ownership
    stopMediaStream(videoStreamRef.current);
    videoStreamRef.current = null;
    setCameraGranted(false);
    savingReRegisterRef.current = false;
    setReRegisterPending(null);
    setReRegisterError(null);
    setReRegisterOpen(true);
  };

  const closeReRegisterModal = () => {
    savingReRegisterRef.current = false;
    setReRegisterOpen(false);
    setReRegisterPending(null);
    setReRegisterError(null);
  };

  const enterFullscreen = async () => {
    setError(null);
    setBusyStep(4);
    try {
      const mobileSecure = shouldUseMobileSecureMode({
        fullscreenApiSupported: isFullscreenApiSupported(),
      });
      if (mobileSecure) {
        // iPhone / iOS Safari does not support document Fullscreen API -> cleanly enter Mobile Secure Mode
        setFullscreenSupported(false);
        setFullscreenReady(true);
        return;
      }
      setFullscreenSupported(true);
      const entered = await requestBrowserFullscreen();
      if (entered) {
        setFullscreenReady(true);
      } else if (isMobileBrowser()) {
        // Mobile browser rejected fullscreen request -> gracefully use Mobile Secure Mode
        setFullscreenSupported(false);
        setFullscreenReady(true);
      } else {
        setError("Please allow fullscreen mode to continue into the exam.");
      }
    } finally {
      setBusyStep(null);
    }
  };

  const effectiveFullscreenReady =
    fullscreenReady || (faceVerified && !fullscreenSupported);

  const launchExam = async () => {
    if (launchInFlightRef.current) return;
    const step1Satisfied = cameraGranted || freshFaceVerifiedRef.current;
    if (
      !step1Satisfied ||
      !micGranted ||
      !faceVerified ||
      !effectiveFullscreenReady ||
      !audioStreamRef.current
    ) {
      setError("Complete all 4 pre-flight security checks to unlock the exam.");
      return;
    }

    launchInFlightRef.current = true;
    setError(null);
    setBusyStep(5);
    try {
      const unlockedAudioCtx = await createOrResumeGestureAudioContext(
        audioContextRef.current
      );
      audioContextRef.current = unlockedAudioCtx;

      let activeVideoStream = videoStreamRef.current;
      const liveVideoTracks = activeVideoStream
        ? activeVideoStream
            .getVideoTracks()
            .filter((t) => t.readyState === "live")
        : [];
      if (!activeVideoStream || liveVideoTracks.length === 0) {
        activeVideoStream = await requestFastCameraStream();
        videoStreamRef.current = activeVideoStream;
        setCameraGranted(true);
      } else {
        liveVideoTracks.forEach((t) => {
          t.enabled = true;
        });
      }

      let activeAudioStream = audioStreamRef.current;
      const liveAudioTracks = activeAudioStream
        .getAudioTracks()
        .filter((t) => t.readyState === "live");
      if (liveAudioTracks.length === 0) {
        activeAudioStream = await requestMicrophoneStream(null);
        audioStreamRef.current = activeAudioStream;
      } else {
        liveAudioTracks.forEach((t) => {
          t.enabled = true;
        });
      }

      if (
        unlockedAudioCtx &&
        unlockedAudioCtx.state === "suspended") {
        await unlockedAudioCtx.resume().catch(() => {});
      }

      if (
        fullscreenSupported &&
        isFullscreenApiSupported() &&
        !isDocumentInFullscreen()
      ) {
        await requestBrowserFullscreen().catch(() => false);
      }

      const combined = new MediaStream([
        ...activeVideoStream.getVideoTracks().filter((t) => t.readyState === "live"),
        ...activeAudioStream.getAudioTracks().filter((t) => t.readyState === "live"),
      ]);
      unlockedRef.current = true;
      await onUnlock({
        stream: combined,
        fullscreenSupported: fullscreenSupported && isFullscreenApiSupported(),
        audioContext: unlockedAudioCtx,
        baselineLocation: null,
        locationPermissionDenied: false,
        verifiedFaceSnapshot: verifiedFaceSnapshotRef.current,
      });
    } catch (err) {
      unlockedRef.current = false;
      setError(sanitizeUserError(err, "exam"));
    } finally {
      launchInFlightRef.current = false;
      setBusyStep(null);
    }
  };

  const step1Satisfied = cameraGranted || freshFaceVerified;
  const completedSteps =
    Number(step1Satisfied) +
    Number(micGranted) +
    Number(faceVerified) +
    Number(effectiveFullscreenReady);

  const needsHttpsOrChromeUpgrade =
    !cameraSupport.isSecureContext ||
    !cameraSupport.hasGetUserMedia ||
    cameraEnv.isInAppBrowser;
  const preferredSecureUrl = currentHref
    ? currentHref.replace(/^http:\/\//i, "https://")
    : "";
  const androidChromeUpgradeUrl = preferredSecureUrl
    ? buildAndroidChromeIntentUrl(preferredSecureUrl)
    : null;

  const handleCopyExamLink = async () => {
    const linkToCopy = preferredSecureUrl || (typeof window !== "undefined" ? window.location.href : "");
    if (!linkToCopy) return;
    try {
      await navigator.clipboard.writeText(linkToCopy);
      setCopiedExamLink(true);
      window.setTimeout(() => {
        if (mountedRef.current) setCopiedExamLink(false);
      }, 2200);
    } catch {
      // Clipboard blocked on restricted WebView — ignore gracefully
    }
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-4 py-6 sm:px-6 lg:py-10">
      <div className="space-y-2 text-center">
        <Badge variant="default" className="px-3 py-1">
          <ShieldCheck className="h-3.5 w-3.5"/>
          4-Step Pre-Flight Security Check
        </Badge>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-white sm:text-3xl">
          {exam.title}
        </h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          {resolveExamOwnerTeacherName(exam)
            ? `Teacher: ${resolveExamOwnerTeacherName(exam)} • `
            : ""}
          {exam.questions.length} Questions • {exam.durationMinutes} Minutes •
          Max {exam.maxStrikes} Strikes ({exam.gracePeriodSec}s gaze grace)
          {exam.scheduledEndAt ? ` • Closes ${formatPktDateTime(exam.scheduledEndAt)}` : ""}
        </p>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-xs font-medium text-slate-600 dark:text-slate-400">
          <span>Security Verification Progress</span>
          <span className="tabular-nums">{completedSteps} / 4 Checks Passed</span>
        </div>
        <Progress value={(completedSteps / 4) * 100} />
      </div>

      {needsHttpsOrChromeUpgrade && (
        <div className="space-y-3 rounded-2xl border border-primary-border bg-primary-soft p-4 text-left text-sm text-foreground sm:p-5">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-primary">
              <Camera className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1 space-y-1">
              <h2 className="text-sm font-bold text-foreground sm:text-base">
                Open This Exam in Google Chrome (Secure HTTPS)
              </h2>
              <p className="text-xs leading-relaxed text-muted-foreground sm:text-sm">
                Live exams require a secure camera connection.{" "}
                {cameraEnv.isInAppBrowser
                  ? `You opened this link inside ${cameraEnv.inAppName || "an in-app browser"}, which blocks live exam cameras.`
                  : "Please open this page using the latest Google Chrome (or Safari on iPhone) over a secure https:// connection."}{" "}
                After opening it there, your exam check-in will start right away.
              </p>
            </div>
          </div>
          <div className="flex flex-col gap-2.5 sm:flex-row sm:pl-13">
            {cameraEnv.isAndroid && androidChromeUpgradeUrl && (
              <a
                href={androidChromeUpgradeUrl}
                className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground transition-colors hover:opacity-95 active:scale-[0.99] sm:w-auto"
              >
                <ExternalLink className="h-4 w-4 shrink-0" />
                Open in Google Chrome
              </a>
            )}
            <Button
              type="button"
              variant="outline"
              onClick={() => void handleCopyExamLink()}
              className="min-h-[48px] w-full bg-card text-sm text-foreground dark:bg-[#0a0a0a] sm:w-auto"
            >
              {copiedExamLink ? (
                <>
                  <Check className="h-4 w-4 text-success" />
                  Secure Link Copied!
                </>
              ) : (
                <>
                  <Copy className="h-4 w-4" />
                  {cameraEnv.isIOS ? "Copy Link for Safari" : "Copy Secure Exam Link"}
                </>
              )}
            </Button>
          </div>
        </div>
      )}

      <div className="flex w-full max-w-full items-start gap-2.5 overflow-hidden break-words rounded-2xl border border-amber-200 bg-amber-50 p-3.5 text-xs leading-relaxed text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/35 dark:text-amber-200">
        <Sun className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
        <span className="min-w-0 flex-1 break-words">{LIGHTING_TIP_TEXT}</span>
      </div>

      {error && (
        <div className="w-full max-w-full space-y-3 overflow-hidden break-words rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
          <div className="flex min-w-0 items-start gap-2.5">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" />
            <span className="min-w-0 flex-1 break-words">{error}</span>
          </div>
          {faceFailed && (
            <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:pl-7">
              <Button
                type="button"
                size="sm"
                className="w-full sm:w-auto"
                onClick={verifyFace}
                disabled={busyStep === 3 || !cameraGranted || !micGranted}
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Retry Verification
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="w-full sm:w-auto"
                onClick={openReRegisterModal}
              >
                <ScanFace className="h-3.5 w-3.5" />
                Re-Register Face
              </Button>
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Live Webcam Monitor */}
        <Card className="lg:col-span-5">
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Live Biometric Preview</CardTitle>
            <CardDescription className="text-xs">
              {faceVerified
                ? "Identity Verified!" : faceStatusMessage || faceModelStatus}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div
              className={`relative aspect-[4/3] overflow-hidden rounded-[14px] border-2 bg-nav transition-colors duration-160 ${
                faceVerified
                  ? "border-success" : liveFaceDetected && cameraGranted
                    ? "border-success/80" : "border-border"}`}
            >
              {cameraGranted ? (
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  className="h-full w-full -scale-x-100 object-cover"/>
              ) : freshFaceVerified ? (
                <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-success">
                  <CheckCircle2 className="h-10 w-10 text-success"/>
                  <p className="text-sm font-semibold text-white">
                    Identity Verified — Ready to Begin
                  </p>
                  <p className="text-xs text-nav-foreground">
                    Camera starts automatically when you tap Enter Exam Now.
                  </p>
                </div>
              ) : (
                <div className="flex h-full flex-col items-center justify-center gap-2 text-nav-foreground/75">
                  <Camera className="h-9 w-9"/>
                  <p className="text-xs">Camera preview inactive</p>
                </div>
              )}

              {/* Live detection pill */}
              {cameraGranted && !faceVerified && (
                <div className="absolute left-3 top-3 flex items-center gap-1.5 rounded-full bg-nav/90 px-3 py-1 text-xs font-semibold text-white border border-white/15">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      busyStep === 3
                        ? "animate-pulse bg-primary" : liveFaceDetected
                          ? "bg-success" : "bg-accent"}`}
                  />
                  {busyStep === 3
                    ? "Verifying Identity..." : liveFaceDetected
                      ? "Face Detected — Ready" : "Look straight at camera"}
                </div>
              )}

              {faceVerified && (
                <div className="absolute left-3 top-3 flex items-center gap-1.5 rounded-full bg-success px-3 py-1 text-xs font-semibold text-white">
                  <CheckCircle2 className="h-3.5 w-3.5"/>
                  Identity Verified!
                </div>
              )}

              {similarityPercent !== null && (
                <div className="absolute bottom-3 left-3 rounded-full bg-nav/90 border border-white/15 px-3 py-1 text-xs font-semibold text-white tabular-nums">
                  Face Similarity: {similarityPercent}%
                </div>
              )}
            </div>

            {micGranted && (
              <div className="space-y-2 rounded-[10px] border border-border bg-muted p-3">
                <div className="flex items-center justify-between text-xs font-medium text-foreground">
                  <span className="flex items-center gap-1.5">
                    <Mic className="h-3.5 w-3.5 text-success"/>
                    Live Microphone RMS Input
                  </span>
                  <span ref={micPercentTextRef} className="font-mono tabular-nums">
                    {micLevel}%
                  </span>
                </div>
                <div className="h-2.5 w-full overflow-hidden rounded-full bg-border">
                  <div
                    ref={micBarFillRef}
                    className="h-full rounded-full bg-success transition-[width] duration-75" style={{ width: `${micLevel}%` }}
                  />
                </div>
                <p className="text-xs font-medium text-success-text">
                  Microphone connected &amp; ready — live input verified.
                </p>
              </div>
            )}
          </CardContent>
        </Card>

        {/* 4 Check Steps */}
        <div className="space-y-3 lg:col-span-7">
          {/* Step 1 */}
          <Card
            className={step1Satisfied ? "border-success-border" : undefined}
          >
            <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 flex-1 items-start gap-3">
                <div
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] ${
                    step1Satisfied
                      ? "bg-success-soft text-success-text"
                      : "bg-primary/10 text-primary"
                  }`}
                >
                  {step1Satisfied ? (
                    <CheckCircle2 className="h-5 w-5" />
                  ) : (
                    <Camera className="h-5 w-5" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-foreground">
                    1. Grant Camera Permission
                  </p>
                  <p className="break-words text-xs text-muted-foreground">
                    {needsHttpsOrChromeUpgrade
                      ? "Open this exam in Chrome over HTTPS using the guide above."
                      : freshFaceVerified && !cameraGranted
                        ? "Camera ready — activates automatically on Enter Exam Now."
                        : "Continuous face, gaze, and object monitoring."}
                  </p>
                </div>
              </div>
              <div className="flex w-full shrink-0 flex-col gap-2 sm:w-auto sm:flex-row">
                <Button
                  type="button"
                  size="sm"
                  className="min-h-[44px] w-full sm:w-auto"
                  variant={step1Satisfied || needsHttpsOrChromeUpgrade ? "outline" : "default"}
                  disabled={busyStep === 1 || step1Satisfied || needsHttpsOrChromeUpgrade}
                  onClick={requestCamera}
                >
                  {busyStep === 1 ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : cameraGranted ? (
                    "Granted"
                  ) : freshFaceVerified ? (
                    "Ready"
                  ) : needsHttpsOrChromeUpgrade ? (
                    "Open in Chrome"
                  ) : (
                    "Allow Camera"
                  )}
                </Button>
              </div>
            </CardContent>
          </Card>

          {/* Step 2 */}
          <Card className={micGranted ? "border-success-border" : undefined}>
            <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 flex-1 items-start gap-3">
                <div
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] ${
                    micGranted
                      ? "bg-success-soft text-success-text"
                      : "bg-primary/10 text-primary"
                  }`}
                >
                  {micGranted ? (
                    <CheckCircle2 className="h-5 w-5" />
                  ) : (
                    <Mic className="h-5 w-5" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-foreground">
                    2. Grant Microphone Permission
                  </p>
                  <p className="break-words text-xs text-muted-foreground">
                    {micGranted
                      ? "Microphone live & ready • Context-Word Audio Guard active."
                      : "Always-on context-word voice guard & War Room audio."}
                  </p>
                </div>
              </div>
              <div className="flex w-full shrink-0 flex-col gap-2 sm:w-auto sm:flex-row">
                <Button
                  type="button"
                  size="sm"
                  className="w-full sm:w-auto"
                  variant={micGranted ? "outline" : "default"}
                  disabled={!step1Satisfied || busyStep === 2 || micGranted}
                  onClick={requestMicrophone}
                >
                  {busyStep === 2 ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : micGranted ? (
                    "Granted"
                  ) : (
                    "Allow Mic"
                  )}
                </Button>
              </div>
            </CardContent>
          </Card>

          {/* Step 3 */}
          <Card
            className={
              faceVerified
                ? "border-success-border"
                : faceFailed
                  ? "border-danger-border"
                  : undefined
            }
          >
            <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 flex-1 items-start gap-3">
                <div
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] ${
                    faceVerified
                      ? "bg-success-soft text-success-text"
                      : faceFailed
                        ? "bg-danger-soft text-danger-text"
                        : "bg-primary/10 text-primary"
                  }`}
                >
                  {faceVerified ? (
                    <CheckCircle2 className="h-5 w-5" />
                  ) : (
                    <ScanFace className="h-5 w-5" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-foreground">
                    3. Facial Identity Verification
                  </p>
                  <p
                    className={`break-words text-xs ${
                      faceFailed && !faceVerified
                        ? "font-medium text-danger-text"
                        : "text-muted-foreground"
                    }`}
                  >
                    {faceVerified
                      ? freshFaceVerified
                        ? "Identity Verified — Ready to Begin"
                        : "Identity Verified! You are cleared for Step 4."
                      : faceStatusMessage ||
                        "Matches live webcam against your registered Face ID."}
                  </p>
                </div>
              </div>
              <div className="flex w-full shrink-0 flex-col gap-2 sm:w-auto sm:flex-row">
                {faceFailed && !faceVerified && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={openReRegisterModal}
                    className="w-full text-xs sm:w-auto"
                  >
                    Re-Register Face
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  className="w-full sm:w-auto"
                  variant={faceVerified ? "outline" : "default"}
                  disabled={
                    !cameraGranted ||
                    !micGranted ||
                    busyStep === 3 ||
                    faceVerified
                  }
                  onClick={verifyFace}
                >
                  {busyStep === 3 ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Verifying...
                    </>
                  ) : faceVerified ? (
                    "Verified"
                  ) : faceFailed ? (
                    "Retry Verification"
                  ) : (
                    "Verify Face"
                  )}
                </Button>
              </div>
            </CardContent>
          </Card>

          {/* Step 4 */}
          <Card
            className={effectiveFullscreenReady ? "border-success-border" : undefined}
          >
            <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 flex-1 items-start gap-3">
                <div
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] ${
                    effectiveFullscreenReady
                      ? "bg-success-soft text-success-text"
                      : "bg-primary/10 text-primary"
                  }`}
                >
                  {effectiveFullscreenReady ? (
                    <CheckCircle2 className="h-5 w-5" />
                  ) : (
                    <Maximize2 className="h-5 w-5" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-foreground">
                    {fullscreenSupported
                      ? "4. Enter Mandatory Fullscreen Mode"
                      : "4. Mobile Secure Mode"}
                  </p>
                  <p className="break-words text-xs text-muted-foreground">
                    {fullscreenSupported
                      ? "Locks browser view and monitors tab switches or exits."
                      : "iPhone & mobile browsers enter Mobile Secure Mode with live camera, audio & focus monitoring."}
                  </p>
                </div>
              </div>
              <div className="flex w-full shrink-0 flex-col gap-2 sm:w-auto sm:flex-row">
                <Button
                  type="button"
                  size="sm"
                  className="w-full sm:w-auto"
                  variant={effectiveFullscreenReady ? "outline" : "default"}
                  disabled={!faceVerified || busyStep === 4 || effectiveFullscreenReady}
                  onClick={enterFullscreen}
                >
                  {busyStep === 4 ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : effectiveFullscreenReady ? (
                    fullscreenSupported ? (
                      "Fullscreen On"
                    ) : (
                      "Mobile Secure Mode"
                    )
                  ) : fullscreenSupported ? (
                    "Go Fullscreen"
                  ) : (
                    "Enable Mobile Secure Mode"
                  )}
                </Button>
              </div>
            </CardContent>
          </Card>

          <Button
            type="button" size="lg" variant={completedSteps >= 4 ? "success" : "default"}
            className="mt-2 min-h-[48px] w-full transition-[transform,opacity,background-color,border-color] duration-200 ease-out" disabled={completedSteps < 4 || busyStep === 5}
            onClick={launchExam}
          >
            {busyStep === 5 ? (
              <>
                <Loader2 className="h-5 w-5 animate-spin"/>
                Starting Secure Exam...
              </>
            ) : (
              <>
                <ShieldCheck className="h-5 w-5"/>
                {completedSteps >= 4 ? "Enter Exam Now" : "Unlock & Start Exam Now"}
              </>
            )}
          </Button>
        </div>
      </div>

      {/* Inline Re-Register Face Modal (unmounted when closed for 60fps smoothness) */}
      {reRegisterOpen && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/55 p-4" role="dialog" aria-modal="true" aria-label="Re-Register Face ID">
          <div className="relative z-[70] max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-[20px] border border-border bg-card p-5 shadow-[var(--shadow-floating)]">
            <button
              type="button" onClick={closeReRegisterModal}
              aria-label="Close re-registration" className="absolute right-3 top-3 flex h-11 w-11 sm:h-9 sm:w-9 sm:right-4 sm:top-4 items-center justify-center rounded-full border border-border text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer touch-manipulation">
              <X className="h-4 w-4"/>
            </button>
            <div className="mb-4 pr-10">
              <h2 className="portal-display text-lg font-bold text-foreground">
                Re-Register Face ID
              </h2>
              <p className="mt-1 text-xs text-muted-foreground">
                Complete the quick 3-angle scan to update your reference photo.
              </p>
            </div>
            <div className="mb-3 flex w-full max-w-full items-start gap-2.5 overflow-hidden break-words rounded-2xl border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/35 dark:text-amber-200">
              <Sun className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <span className="min-w-0 flex-1 break-words">{LIGHTING_TIP_TEXT}</span>
            </div>
            {reRegisterError && (
              <div className="mb-3 flex w-full max-w-full items-start gap-2 overflow-hidden break-words rounded-2xl border border-red-200 bg-red-50 p-3 text-xs leading-relaxed text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span className="min-w-0 flex-1 break-words">{reRegisterError}</span>
              </div>
            )}
            <FaceCaptureCard
              userId={student.uid}
              capturedPreview={reRegisterPending?.photoDataUrl ?? null}
              onCaptured={(res) => {
                setReRegisterError(null);
                void analyzeDataUrlLighting(res.photoDataUrl).then((lighting) => {
                  if (lighting.status === "too_dark") {
                    setReRegisterPending(null);
                    setReRegisterError(DARK_PHOTO_BLOCK_MESSAGE);
                    return;
                  }
                  setReRegisterPending(res);
                });
              }}
              onReset={() => {
                setReRegisterError(null);
                setReRegisterPending(null);
              }}
              onContinue={reRegisterPending ? handleSaveReRegistration : undefined}
              continueLabel="Continue to Exam Check"
              continuing={savingReRegister}
            />
          </div>
        </div>
      )}
    </div>
  );
}
