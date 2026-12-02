"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Bookmark,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Eye,
  Flag,
  Grid,
  Loader2,
  Lock,
  MapPin,
  Maximize2,
  Mic,
  Radio,
  Send,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  X,
  XCircle,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { useLiveKitPublisher } from "@/hooks/use-livekit-publisher";
import { useProctoring } from "@/hooks/use-proctoring";
import {
  dismissTeacherWarning,
  finalizeAttempt,
  subscribeAttempt,
  syncAttemptProgress,
} from "@/lib/firebase-db";
import { formatDuration, toEpochMs } from "@/lib/utils";
import {
  isAttemptTerminated,
  type AttemptStatus,
  type BaselineLocation,
  type ExamAttempt,
  type ExamDoc,
  type ExamQuestion,
  type UserProfile,
  type ViolationLogEntry,
} from "@/types/exam";

interface SecureExamRoomProps {
  exam: ExamDoc;
  student: UserProfile;
  initialAttempt: ExamAttempt;
  stream: MediaStream;
  audioContext?: AudioContext | null;
  initialBaselineLocation?: BaselineLocation | null;
  initialLocationDenied?: boolean;
  fullscreenSupported: boolean;
}

const OPTION_LETTERS = ["A", "B", "C", "D", "E", "F"];

export function SecureExamRoom({
  exam,
  student,
  initialAttempt,
  stream,
  audioContext = null,
  initialBaselineLocation = null,
  initialLocationDenied = false,
  fullscreenSupported,
}: SecureExamRoomProps) {
  const router = useRouter();
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const submitLockRef = React.useRef(false);

  const [attempt, setAttempt] = React.useState<ExamAttempt>(initialAttempt);
  const [answers, setAnswers] = React.useState<Record<string, number>>(
    initialAttempt.answers ?? {}
  );
  const [markedForReview, setMarkedForReview] = React.useState<string[]>(
    initialAttempt.markedForReview ?? []
  );
  const [currentIndex, setCurrentIndex] = React.useState<number>(
    initialAttempt.currentQuestionIndex ?? 0
  );
  const [mobilePaletteOpen, setMobilePaletteOpen] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const [submitError, setSubmitError] = React.useState<string | null>(null);
  const [finalResult, setFinalResult] = React.useState<{
    status: AttemptStatus;
    score: number;
    correctCount: number;
    totalQuestions: number;
    passed: boolean;
    reason?: string;
    strikes?: number;
    faceStrikes?: number;
    audioStrikes?: number;
    deviceStrikes?: number;
    locationStrikes?: number;
    violationLog?: ViolationLogEntry[];
    saveWarning?: string | null;
  } | null>(null);

  const answersRef = React.useRef(answers);
  React.useEffect(() => {
    answersRef.current = answers;
  }, [answers]);

  // Build ordered question list respecting per-attempt shuffle order
  const orderedQuestions = React.useMemo<ExamQuestion[]>(() => {
    const byId = new Map(exam.questions.map((q) => [q.id, q]));
    const order = attempt.questionOrder;
    if (!order || order.length === 0) return exam.questions;
    const list: ExamQuestion[] = [];
    for (const qid of order) {
      const q = byId.get(qid);
      if (q) list.push(q);
    }
    for (const q of exam.questions) {
      if (!order.includes(q.id)) list.push(q);
    }
    return list;
  }, [attempt.questionOrder, exam.questions]);

  const currentQuestion = orderedQuestions[currentIndex];

  // Attach approved camera stream to preview video
  React.useEffect(() => {
    if (videoRef.current && stream) {
      videoRef.current.srcObject = stream;
      videoRef.current.play().catch(() => {});
    }
  }, [stream]);

  // Stop media tracks, close AudioContext cleanly when finished, and exit fullscreen
  const cleanupHardware = React.useCallback(() => {
    stream.getTracks().forEach((t) => t.stop());
    if (audioContext && audioContext.state !== "closed") {
      audioContext.close().catch(() => {});
    }
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
  }, [audioContext, stream]);

  React.useEffect(() => {
    return () => {
      cleanupHardware();
    };
  }, [cleanupHardware]);

  const handleFinishExam = React.useCallback(
    async (
      status: Extract<
        AttemptStatus,
        "submitted" | "terminated" | "terminated_violation"
      >,
      reason?: string,
      extra?: {
        strikes?: number;
        faceStrikes?: number;
        audioStrikes?: number;
        deviceStrikes?: number;
        locationStrikes?: number;
        violationLog?: ViolationLogEntry[];
      }
    ) => {
      if (submitLockRef.current) return;
      submitLockRef.current = true;
      setSubmitting(true);
      setSubmitError(null);

      try {
        const res = await finalizeAttempt({
          attemptId: attempt.id,
          exam,
          answers: answersRef.current,
          status,
          terminatedReason: reason,
          strikes: extra?.strikes,
          faceStrikes: extra?.faceStrikes,
          audioStrikes: extra?.audioStrikes,
          deviceStrikes: extra?.deviceStrikes,
          locationStrikes: extra?.locationStrikes,
          violationLog: extra?.violationLog,
        });
        cleanupHardware();
        setFinalResult({
          status,
          score: res.score,
          correctCount: res.correctCount,
          totalQuestions: res.totalQuestions,
          passed: res.passed,
          reason,
          strikes: extra?.strikes,
          faceStrikes: extra?.faceStrikes,
          audioStrikes: extra?.audioStrikes,
          deviceStrikes: extra?.deviceStrikes,
          locationStrikes: extra?.locationStrikes,
          violationLog: extra?.violationLog,
          saveWarning: null,
        });
      } catch (err) {
        console.warn("Failed to finalize attempt:", err);
        const msg =
          err instanceof Error
            ? err.message
            : "Could not submit exam to Firestore. Please retry.";
        if (isAttemptTerminated(status)) {
          // Lock & transition to result even if network write hit an error so student cannot continue cheating
          cleanupHardware();
          const totalQ = exam.questions.length;
          let correct = 0;
          for (const q of exam.questions) {
            if (answersRef.current[q.id] === q.correctOptionIndex) correct += 1;
          }
          const score = totalQ > 0 ? Math.round((correct / totalQ) * 100) : 0;
          setFinalResult({
            status,
            score,
            correctCount: correct,
            totalQuestions: totalQ,
            passed: score >= (exam.passingScorePercent ?? 50),
            reason,
            strikes: extra?.strikes,
            faceStrikes: extra?.faceStrikes,
            audioStrikes: extra?.audioStrikes,
            deviceStrikes: extra?.deviceStrikes,
            locationStrikes: extra?.locationStrikes,
            violationLog: extra?.violationLog,
            saveWarning: `Firestore sync warning: ${msg}`,
          });
        } else {
          setSubmitError(msg);
          submitLockRef.current = false;
        }
      } finally {
        setSubmitting(false);
      }
    },
    [attempt.id, cleanupHardware, exam]
  );

  // Subscribe to remote teacher commands (warnings, force-submit/termination) & live strike sync
  React.useEffect(() => {
    const unsub = subscribeAttempt(attempt.id, (liveAttempt) => {
      if (!liveAttempt) return;
      setAttempt(liveAttempt);
      if (
        (isAttemptTerminated(liveAttempt.status) ||
          liveAttempt.status === "submitted") &&
        !submitLockRef.current
      ) {
        submitLockRef.current = true;
        cleanupHardware();
        setFinalResult({
          status: liveAttempt.status,
          score: liveAttempt.score ?? 0,
          correctCount: liveAttempt.correctCount ?? 0,
          totalQuestions: liveAttempt.totalQuestions ?? exam.questions.length,
          passed: Boolean(liveAttempt.passed),
          reason:
            liveAttempt.terminationReason ||
            liveAttempt.terminatedReason ||
            "Session finalized by the exam proctor.",
          strikes: liveAttempt.strikes ?? liveAttempt.strikeCount,
          faceStrikes: liveAttempt.faceStrikes,
          audioStrikes: liveAttempt.audioStrikes,
          deviceStrikes: liveAttempt.deviceStrikes,
          locationStrikes: liveAttempt.locationStrikes,
          violationLog: liveAttempt.violationLog,
        });
      }
    });
    return () => unsub();
  }, [attempt.id, cleanupHardware, exam.questions.length]);

  // Countdown Timer
  const [fallbackStartMs] = React.useState(() => Date.now());
  const startedAtMs = React.useMemo(() => {
    const parsed = toEpochMs(attempt.startedAt);
    return parsed > 0 ? parsed : fallbackStartMs;
  }, [attempt.startedAt, fallbackStartMs]);

  const [remainingSec, setRemainingSec] = React.useState<number>(() => {
    const endMs = startedAtMs + exam.durationMinutes * 60_000;
    return Math.max(0, Math.floor((endMs - Date.now()) / 1000));
  });

  React.useEffect(() => {
    if (finalResult) return;
    const endMs = startedAtMs + exam.durationMinutes * 60_000;
    const interval = window.setInterval(() => {
      const left = Math.max(0, Math.floor((endMs - Date.now()) / 1000));
      setRemainingSec(left);
      if (left === 0) {
        window.clearInterval(interval);
        handleFinishExam("submitted", "Exam duration expired (auto-submitted).");
      }
    }, 1000);
    return () => window.clearInterval(interval);
  }, [exam.durationMinutes, finalResult, handleFinishExam, startedAtMs]);

  // Heartbeat every 15s for War Room live status
  React.useEffect(() => {
    if (finalResult) return;
    const timer = window.setInterval(() => {
      syncAttemptProgress(attempt.id, {
        currentQuestionIndex: currentIndex,
      }).catch(() => {});
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [attempt.id, currentIndex, finalResult]);

  const effectiveMaxStrikes = exam.maxStrikes > 0 ? exam.maxStrikes : 3;

  // AI Proctoring Hook (Step 1: Face, Step 2: Audio/Mic, Step 3: Device & Dual Location Lock)
  const proctoring = useProctoring({
    enabled: !finalResult,
    examId: exam.id,
    attemptId: attempt.id,
    studentId: student.uid,
    studentName: student.name,
    maxStrikes: effectiveMaxStrikes,
    fullscreenSupported,
    stream,
    audioContext,
    initialBaselineLocation: attempt.baselineLocation ?? initialBaselineLocation,
    initialLocationDenied,
    videoRef,
    initialFaceStrikes: attempt.faceStrikes ?? 0,
    initialAudioStrikes: attempt.audioStrikes ?? 0,
    initialDeviceStrikes: attempt.deviceStrikes ?? 0,
    initialLocationStrikes: attempt.locationStrikes ?? 0,
    onMaxStrikesReached: ({
      reason,
      strikes,
      faceStrikes,
      audioStrikes,
      deviceStrikes,
      locationStrikes,
      violationLog,
    }) => {
      void handleFinishExam("terminated_violation", reason, {
        strikes,
        faceStrikes,
        audioStrikes,
        deviceStrikes,
        locationStrikes,
        violationLog,
      });
    },
  });

  // LiveKit WebRTC Stream Publisher
  const livekit = useLiveKitPublisher({
    enabled: !finalResult,
    examId: exam.id,
    attemptId: attempt.id,
    studentId: student.uid,
    studentName: student.name,
    stream,
  });

  const handleSelectOption = (questionId: string, originalOptionIndex: number) => {
    const nextAnswers = { ...answers, [questionId]: originalOptionIndex };
    setAnswers(nextAnswers);
    syncAttemptProgress(attempt.id, {
      answers: nextAnswers,
      currentQuestionIndex: currentIndex,
    }).catch((err) => console.warn("Auto-save failed:", err));
  };

  const handleToggleMarkReview = (questionId: string) => {
    const nextMarked = markedForReview.includes(questionId)
      ? markedForReview.filter((id) => id !== questionId)
      : [...markedForReview, questionId];
    setMarkedForReview(nextMarked);
    syncAttemptProgress(attempt.id, { markedForReview: nextMarked }).catch(
      () => {}
    );
  };

  const goToQuestion = (idx: number) => {
    const clamped = Math.max(0, Math.min(orderedQuestions.length - 1, idx));
    setCurrentIndex(clamped);
    setMobilePaletteOpen(false);
    syncAttemptProgress(attempt.id, { currentQuestionIndex: clamped }).catch(
      () => {}
    );
  };

  if (finalResult) {
    const wasTerminated = isAttemptTerminated(finalResult.status);
    const totalFaceStrikes =
      finalResult.faceStrikes ??
      Math.max(attempt.faceStrikes ?? 0, proctoring.faceStrikes);
    const totalAudioStrikes =
      finalResult.audioStrikes ??
      Math.max(attempt.audioStrikes ?? 0, proctoring.audioStrikes);
    const totalDeviceStrikes =
      finalResult.deviceStrikes ??
      Math.max(attempt.deviceStrikes ?? 0, proctoring.deviceStrikes);
    const totalLocationStrikes =
      finalResult.locationStrikes ??
      Math.max(attempt.locationStrikes ?? 0, proctoring.locationStrikes);
    const totalLoggedStrikes =
      finalResult.strikes ??
      Math.max(
        totalFaceStrikes,
        totalAudioStrikes,
        totalDeviceStrikes,
        totalLocationStrikes
      );

    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 px-4 py-10 dark:bg-slate-950">
        <Card className="w-full max-w-lg text-center shadow-xl">
          <CardHeader className="space-y-3">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-slate-100 dark:bg-slate-800">
              {wasTerminated ? (
                <XCircle className="h-9 w-9 text-red-500" />
              ) : (
                <CheckCircle2 className="h-9 w-9 text-emerald-500" />
              )}
            </div>
            <Badge
              variant={
                wasTerminated
                  ? "destructive"
                  : finalResult.passed
                    ? "success"
                    : "secondary"
              }
              className="mx-auto"
            >
              {wasTerminated
                ? "Auto-Terminated (Proctoring Violations)"
                : finalResult.passed
                  ? "Exam Passed"
                  : "Exam Submitted"}
            </Badge>
            <CardTitle className="text-2xl">{exam.title}</CardTitle>
            {wasTerminated ? (
              <div className="rounded-xl border border-red-300 bg-red-50 p-3.5 text-left text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200">
                <p className="font-bold">
                  Exam Auto-Terminated After {totalLoggedStrikes}/{effectiveMaxStrikes} Proctoring Violations
                </p>
                <p className="mt-1">
                  {finalResult.reason ||
                    "Exceeded maximum allowed proctoring strikes."}
                </p>
              </div>
            ) : (
              finalResult.reason && (
                <p className="text-sm text-slate-600 dark:text-slate-300">
                  {finalResult.reason}
                </p>
              )
            )}
            {finalResult.saveWarning && (
              <p className="text-xs text-amber-600 dark:text-amber-400">
                {finalResult.saveWarning}
              </p>
            )}
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="grid grid-cols-2 gap-3 rounded-2xl bg-slate-50 p-4 sm:grid-cols-3 dark:bg-slate-950">
              <div>
                <p className="text-xs text-slate-500">Score</p>
                <p className="mt-1 text-2xl font-extrabold text-indigo-600 dark:text-indigo-400">
                  {finalResult.score}%
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Correct</p>
                <p className="mt-1 text-2xl font-bold text-slate-900 dark:text-white">
                  {finalResult.correctCount}/{finalResult.totalQuestions}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Face Strikes</p>
                <p className="mt-1 text-xl font-bold text-slate-900 dark:text-white">
                  {totalFaceStrikes}/{effectiveMaxStrikes}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Audio Strikes</p>
                <p className="mt-1 text-xl font-bold text-slate-900 dark:text-white">
                  {totalAudioStrikes}/{effectiveMaxStrikes}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Device Strikes</p>
                <p className="mt-1 text-xl font-bold text-slate-900 dark:text-white">
                  {totalDeviceStrikes}/{effectiveMaxStrikes}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Location Strikes</p>
                <p className="mt-1 text-xl font-bold text-slate-900 dark:text-white">
                  {totalLocationStrikes}/{effectiveMaxStrikes}
                </p>
              </div>
            </div>

            {finalResult.violationLog && finalResult.violationLog.length > 0 && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-left text-xs dark:border-slate-800 dark:bg-slate-950/60">
                <p className="font-semibold text-slate-700 dark:text-slate-200">
                  Recorded Violations
                </p>
                <ul className="mt-1.5 space-y-1 text-slate-600 dark:text-slate-400">
                  {finalResult.violationLog.map((v, i) => (
                    <li key={`${v.timestamp}-${i}`}>
                      • Strike {v.strikeNumber}: {v.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <Button
              size="lg"
              className="w-full"
              onClick={() => router.push("/student")}
            >
              Return to Student Portal
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const answeredCount = Object.keys(answers).length;
  const activeFaceStrikes = Math.max(
    attempt.faceStrikes ?? 0,
    proctoring.faceStrikes
  );
  const activeAudioStrikes = Math.max(
    attempt.audioStrikes ?? 0,
    proctoring.audioStrikes
  );
  const activeDeviceStrikes = Math.max(
    attempt.deviceStrikes ?? 0,
    proctoring.deviceStrikes
  );
  const activeLocationStrikes = Math.max(
    attempt.locationStrikes ?? 0,
    proctoring.locationStrikes
  );
  const optionOrderForCurrent =
    (currentQuestion && attempt.optionOrders?.[currentQuestion.id]) ||
    currentQuestion?.options.map((_, i) => i) ||
    [];

  return (
    <div className="exam-lockdown-surface min-h-screen flex flex-col bg-slate-50 dark:bg-slate-950">
      {/* Smooth Face Violation Overlay (Strikes 1 & 2, pauses counting until Continue Exam) */}
      {proctoring.faceOverlay && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-sm transition-all duration-200">
          <Card className="w-full max-w-md border-amber-500/70 bg-slate-900/95 text-white shadow-2xl">
            <CardHeader className="text-center space-y-3">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-red-500/20 text-red-400 ring-1 ring-red-500/40">
                <ShieldAlert className="h-8 w-8" />
              </div>
              <Badge variant="destructive" className="mx-auto px-3 py-1">
                Face Violation {proctoring.faceOverlay.strikeNumber} of{" "}
                {proctoring.faceOverlay.maxStrikes}
              </Badge>
              <CardTitle className="text-xl text-white">
                {proctoring.faceOverlay.title}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 text-center">
              <p className="text-sm leading-relaxed text-slate-200">
                {proctoring.faceOverlay.message}
              </p>

              <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-3 text-xs text-slate-300">
                Reason:{" "}
                <span className="font-semibold text-amber-300">
                  {proctoring.faceOverlay.detail}
                </span>
              </div>

              <Button
                type="button"
                size="lg"
                onClick={proctoring.continueFromFaceViolation}
                className="w-full bg-indigo-600 text-white hover:bg-indigo-500"
              >
                <Eye className="h-4 w-4" />
                Continue Exam
              </Button>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Smooth Audio Violation Overlay (Strikes 1 & 2, pauses counting until Continue Exam) */}
      {!proctoring.faceOverlay && proctoring.audioOverlay && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-sm transition-all duration-200">
          <Card className="w-full max-w-md border-amber-500/70 bg-slate-900/95 text-white shadow-2xl">
            <CardHeader className="text-center space-y-3">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-red-500/20 text-red-400 ring-1 ring-red-500/40">
                <Mic className="h-8 w-8" />
              </div>
              <Badge variant="destructive" className="mx-auto px-3 py-1">
                Audio Violation {proctoring.audioOverlay.strikeNumber} of{" "}
                {proctoring.audioOverlay.maxStrikes}
              </Badge>
              <CardTitle className="text-xl text-white">
                {proctoring.audioOverlay.title}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 text-center">
              <p className="text-sm leading-relaxed text-slate-200">
                {proctoring.audioOverlay.message}
              </p>

              <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-3 text-xs text-slate-300">
                Detected:{" "}
                <span className="font-semibold text-amber-300">
                  {proctoring.audioOverlay.detail}
                </span>
              </div>

              <Button
                type="button"
                size="lg"
                onClick={proctoring.continueFromAudioViolation}
                className="w-full bg-indigo-600 text-white hover:bg-indigo-500"
              >
                <Mic className="h-4 w-4" />
                Continue Exam
              </Button>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Step 3 Feature A: Prohibited Device Overlay (Strikes 1 & 2, pauses counting until Continue Exam) */}
      {!proctoring.faceOverlay &&
        !proctoring.audioOverlay &&
        proctoring.deviceOverlay && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-sm transition-all duration-200">
          <Card className="w-full max-w-md border-amber-500/70 bg-slate-900/95 text-white shadow-2xl">
            <CardHeader className="text-center space-y-3">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-red-500/20 text-red-400 ring-1 ring-red-500/40">
                <Smartphone className="h-8 w-8" />
              </div>
              <Badge variant="destructive" className="mx-auto px-3 py-1">
                Device Violation {proctoring.deviceOverlay.strikeNumber} of{" "}
                {proctoring.deviceOverlay.maxStrikes}
              </Badge>
              <CardTitle className="text-xl text-white">
                {proctoring.deviceOverlay.title}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 text-center">
              <p className="text-sm leading-relaxed text-slate-200">
                {proctoring.deviceOverlay.message}
              </p>

              <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-3 text-xs text-slate-300">
                Detected:{" "}
                <span className="font-semibold text-amber-300">
                  {proctoring.deviceOverlay.detail}
                </span>
              </div>

              <Button
                type="button"
                size="lg"
                onClick={proctoring.continueFromDeviceViolation}
                className="w-full bg-indigo-600 text-white hover:bg-indigo-500"
              >
                <Smartphone className="h-4 w-4" />
                Continue Exam
              </Button>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Step 3 Feature B: Dual Location / Environment Lock Overlay (Strikes 1 & 2) */}
      {!proctoring.faceOverlay &&
        !proctoring.audioOverlay &&
        !proctoring.deviceOverlay &&
        proctoring.locationOverlay && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-sm transition-all duration-200">
          <Card className="w-full max-w-md border-amber-500/70 bg-slate-900/95 text-white shadow-2xl">
            <CardHeader className="text-center space-y-3">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-red-500/20 text-red-400 ring-1 ring-red-500/40">
                <MapPin className="h-8 w-8" />
              </div>
              <Badge variant="destructive" className="mx-auto px-3 py-1">
                Location Violation {proctoring.locationOverlay.strikeNumber} of{" "}
                {proctoring.locationOverlay.maxStrikes}
              </Badge>
              <CardTitle className="text-xl text-white">
                {proctoring.locationOverlay.title}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 text-center">
              <p className="text-sm leading-relaxed text-slate-200">
                {proctoring.locationOverlay.message}
              </p>

              <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-3 text-xs text-slate-300">
                Detail:{" "}
                <span className="font-semibold text-amber-300">
                  {proctoring.locationOverlay.detail}
                </span>
              </div>

              <Button
                type="button"
                size="lg"
                onClick={proctoring.continueFromLocationViolation}
                className="w-full bg-indigo-600 text-white hover:bg-indigo-500"
              >
                <MapPin className="h-4 w-4" />
                Continue Exam
              </Button>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Separate Browser / Fullscreen Overlay (never increments AI Strike counters) */}
      {!proctoring.faceOverlay &&
        !proctoring.audioOverlay &&
        !proctoring.deviceOverlay &&
        !proctoring.locationOverlay &&
        proctoring.browserOverlay && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-sm transition-all duration-200">
          <Card className="w-full max-w-md border-indigo-500/60 bg-slate-900/95 text-white shadow-2xl">
            <CardHeader className="text-center space-y-3">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-500/20 text-amber-400">
                <AlertTriangle className="h-8 w-8" />
              </div>
              <Badge variant="warning" className="mx-auto">
                Environment Alert
              </Badge>
              <CardTitle className="text-xl text-white">
                {proctoring.browserOverlay.title}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 text-center">
              <p className="text-sm leading-relaxed text-slate-300">
                {proctoring.browserOverlay.message}
              </p>
              <Button
                type="button"
                size="lg"
                onClick={proctoring.dismissBrowserOverlay}
                className="w-full bg-indigo-600 text-white hover:bg-indigo-500"
              >
                {proctoring.browserOverlay.requiresFullscreenRestore ? (
                  <>
                    <Maximize2 className="h-4 w-4" />
                    Re-enter Fullscreen &amp; Continue
                  </>
                ) : (
                  <>
                    <Eye className="h-4 w-4" />
                    Continue Exam
                  </>
                )}
              </Button>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Teacher Remote Warning Banner */}
      {attempt.teacherWarning && (
        <div className="sticky top-0 z-40 border-b border-amber-400 bg-amber-500 px-4 py-3 text-slate-950 shadow-md">
          <div className="mx-auto flex max-w-7xl items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 text-sm font-semibold">
              <AlertTriangle className="h-5 w-5 shrink-0" />
              <span>Proctor Message: {attempt.teacherWarning.message}</span>
            </div>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => dismissTeacherWarning(attempt.id)}
            >
              Acknowledge
            </Button>
          </div>
        </div>
      )}

      {/* Compact Sticky Exam & Proctoring Top Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-md dark:border-slate-800 dark:bg-slate-900/95">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-2 px-3 py-2.5 sm:px-6">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="relative h-10 w-13 shrink-0 overflow-hidden rounded-lg border border-slate-300 bg-slate-950 sm:h-11 sm:w-14 dark:border-slate-700">
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                className="h-full w-full -scale-x-100 object-cover"
              />
              <span
                className={`absolute right-1 top-1 h-2 w-2 rounded-full ${
                  proctoring.gazeTelemetry.status === "ok"
                    ? "bg-emerald-400"
                    : "bg-red-500 animate-ping"
                }`}
              />
            </div>
            <div className="min-w-0">
              <p className="truncate text-xs font-bold text-slate-900 dark:text-white sm:text-sm">
                {exam.title}
              </p>
              <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                <span className="inline-flex items-center gap-1">
                  <Lock className="h-3 w-3 text-indigo-500" />
                  Exam Session
                </span>
                {proctoring.modelsLoading && (
                  <span className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    <span className="hidden sm:inline">
                      {proctoring.modelStatus}
                    </span>
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-1.5 sm:gap-2">
            <Badge
              variant={
                proctoring.visionStatus === "error"
                  ? "destructive"
                  : proctoring.visionStatus === "loading"
                    ? "secondary"
                    : activeFaceStrikes >= effectiveMaxStrikes - 1
                      ? "destructive"
                      : activeFaceStrikes > 0
                        ? "warning"
                        : "success"
              }
              className="gap-1.5 whitespace-nowrap"
            >
              {proctoring.visionStatus === "active" && (
                <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
              )}
              {proctoring.visionStatus === "loading" && (
                <Loader2 className="h-3 w-3 animate-spin" />
              )}
              {proctoring.visionStatus === "error" ? (
                <span>AI Proctoring Error</span>
              ) : proctoring.visionStatus === "loading" ? (
                <span>
                  AI Loading... | Face: {activeFaceStrikes}/{effectiveMaxStrikes}
                </span>
              ) : (
                <span>
                  <span className="hidden md:inline">
                    AI Proctoring Active |{" "}
                  </span>
                  Face Strikes: {activeFaceStrikes}/{effectiveMaxStrikes}
                </span>
              )}
            </Badge>

            <Badge
              variant={
                proctoring.micStatus !== "active"
                  ? "destructive"
                  : activeAudioStrikes >= effectiveMaxStrikes - 1
                    ? "destructive"
                    : activeAudioStrikes > 0
                      ? "warning"
                      : "success"
              }
              className="gap-1.5 whitespace-nowrap"
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  proctoring.micStatus !== "active"
                    ? "bg-red-400"
                    : proctoring.micLevel > 15
                      ? "bg-emerald-300 animate-ping"
                      : "bg-emerald-400"
                }`}
              />
              {proctoring.micStatus !== "active" ? (
                <span>Mic {proctoring.micStatus}</span>
              ) : (
                <span className="inline-flex items-center gap-1.5">
                  <span className="hidden md:inline">
                    {proctoring.audioCalibrating
                      ? "Mic Calibrating... |"
                      : "Mic Active |"}
                  </span>
                  Audio Strikes: {activeAudioStrikes}/{effectiveMaxStrikes}
                  <span
                    aria-hidden="true"
                    className="hidden h-1.5 w-6 overflow-hidden rounded-full bg-emerald-950/30 sm:inline-block"
                  >
                    <span
                      className="block h-full rounded-full bg-emerald-400 transition-all duration-100"
                      style={{ width: `${Math.min(100, proctoring.micLevel)}%` }}
                    />
                  </span>
                </span>
              )}
            </Badge>

            <Badge
              variant={
                proctoring.deviceDetectorStatus === "error"
                  ? "destructive"
                  : proctoring.deviceDetectorStatus === "loading"
                    ? "secondary"
                    : activeDeviceStrikes >= effectiveMaxStrikes - 1
                      ? "destructive"
                      : activeDeviceStrikes > 0
                        ? "warning"
                        : "success"
              }
              className="gap-1.5 whitespace-nowrap"
            >
              {proctoring.deviceDetectorStatus === "loading" ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Smartphone className="h-3 w-3" />
              )}
              <span>
                Device Strikes: {activeDeviceStrikes}/{effectiveMaxStrikes}
              </span>
            </Badge>

            <Badge
              variant={
                proctoring.locationStatus === "denied"
                  ? "warning"
                  : activeLocationStrikes >= effectiveMaxStrikes - 1
                    ? "destructive"
                    : activeLocationStrikes > 0
                      ? "warning"
                      : "success"
              }
              className="gap-1.5 whitespace-nowrap"
            >
              {proctoring.locationStatus === "calibrating" ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <MapPin className="h-3 w-3" />
              )}
              <span>
                Location Strikes: {activeLocationStrikes}/{effectiveMaxStrikes}
              </span>
            </Badge>

            <div
              className={`flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 font-mono text-xs font-bold sm:px-3 sm:text-sm ${
                remainingSec <= 120
                  ? "bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300"
                  : "bg-slate-100 text-slate-900 dark:bg-slate-800 dark:text-slate-100"
              }`}
            >
              <Clock className="h-3.5 w-3.5" />
              {formatDuration(remainingSec)}
            </div>

            <Button
              type="button"
              size="icon"
              variant="outline"
              className="lg:hidden"
              onClick={() => setMobilePaletteOpen(true)}
              aria-label="Open question palette"
            >
              <Grid className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </header>

      {/* Non-blocking Live Alert Toast */}
      {submitError && (
        <div className="mx-auto mt-3 w-full max-w-7xl px-4 sm:px-6">
          <div className="flex items-center justify-between gap-2 rounded-xl border border-red-300 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
            <span className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              {submitError}
            </span>
            <button
              type="button"
              onClick={() => setSubmitError(null)}
              className="font-semibold underline"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}
      {proctoring.visionError && (
        <div className="mx-auto mt-3 w-full max-w-7xl px-4 sm:px-6">
          <div className="flex items-center gap-2 rounded-xl border border-red-300 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>AI Proctoring Model Failed to Load: {proctoring.visionError}</span>
          </div>
        </div>
      )}
      {proctoring.deviceDetectorError && (
        <div className="mx-auto mt-3 w-full max-w-7xl px-4 sm:px-6">
          <div className="flex items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300">
            <Smartphone className="h-4 w-4 shrink-0" />
            <span>
              AI Device Scanner Failed to Load: {proctoring.deviceDetectorError}
            </span>
          </div>
        </div>
      )}
      {proctoring.locationWarning && (
        <div className="mx-auto mt-3 w-full max-w-7xl px-4 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300">
            <span className="flex items-center gap-2">
              <MapPin className="h-4 w-4 shrink-0" />
              {proctoring.locationWarning}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={proctoring.retryLocationPermission}
              className="h-7 px-2.5 text-xs"
            >
              Retry Location Lock
            </Button>
          </div>
        </div>
      )}
      {proctoring.micWarning && (
        <div className="mx-auto mt-3 w-full max-w-7xl px-4 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-300 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
            <span className="flex items-center gap-2">
              <Mic className="h-4 w-4 shrink-0" />
              {proctoring.micWarning}
            </span>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              onClick={proctoring.reEnableMicrophone}
              className="h-7 px-2.5 text-xs"
            >
              Re-enable Microphone
            </Button>
          </div>
        </div>
      )}
      {proctoring.recentAlert && !proctoring.isBlurred && (
        <div className="mx-auto mt-3 w-full max-w-7xl px-4 sm:px-6">
          <div className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-medium text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>Proctor Event Logged: {proctoring.recentAlert}</span>
          </div>
        </div>
      )}

      {/* Split Desktop / Thumb-Friendly Mobile Main Area */}
      <main
        className={`mx-auto grid w-full max-w-7xl flex-1 grid-cols-1 gap-6 px-3 py-4 sm:px-6 sm:py-6 lg:grid-cols-12 transition-all duration-200 ${
          proctoring.isBlurred ? "blur-xl pointer-events-none select-none" : ""
        }`}
      >
        {/* Question Panel */}
        <section className="flex flex-col justify-between gap-4 lg:col-span-8">
          {currentQuestion && (
            <Card className="flex-1">
              <CardHeader className="flex flex-row items-center justify-between gap-2 border-b border-slate-100 pb-4 dark:border-slate-800">
                <div className="flex items-center gap-2">
                  <Badge variant="default">
                    Question {currentIndex + 1} of {orderedQuestions.length}
                  </Badge>
                  {markedForReview.includes(currentQuestion.id) && (
                    <Badge variant="warning">
                      <Flag className="h-3 w-3" />
                      Marked for Review
                    </Badge>
                  )}
                </div>

                <Button
                  type="button"
                  size="sm"
                  variant={
                    markedForReview.includes(currentQuestion.id)
                      ? "secondary"
                      : "outline"
                  }
                  onClick={() => handleToggleMarkReview(currentQuestion.id)}
                >
                  <Bookmark className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">
                    {markedForReview.includes(currentQuestion.id)
                      ? "Unmark Review"
                      : "Mark for Review"}
                  </span>
                </Button>
              </CardHeader>

              <CardContent className="space-y-5 pt-6">
                <p className="text-base font-medium leading-relaxed text-slate-900 dark:text-slate-100 sm:text-lg">
                  {currentQuestion.text}
                </p>

                <div className="space-y-3">
                  {optionOrderForCurrent.map((originalIdx, displayIdx) => {
                    const optionText = currentQuestion.options[originalIdx];
                    if (optionText === undefined) return null;
                    const selected =
                      answers[currentQuestion.id] === originalIdx;

                    return (
                      <button
                        key={originalIdx}
                        type="button"
                        onClick={() =>
                          handleSelectOption(currentQuestion.id, originalIdx)
                        }
                        className={`flex w-full items-center gap-3.5 rounded-2xl border p-4 text-left transition-all cursor-pointer ${
                          selected
                            ? "border-indigo-600 bg-indigo-50/90 text-indigo-950 shadow-xs ring-1 ring-indigo-600 dark:border-indigo-400 dark:bg-indigo-950/60 dark:text-indigo-100"
                            : "border-slate-200 bg-white text-slate-800 hover:border-indigo-300 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-slate-700"
                        }`}
                      >
                        <span
                          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-xs font-bold ${
                            selected
                              ? "bg-indigo-600 text-white"
                              : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                          }`}
                        >
                          {OPTION_LETTERS[displayIdx] ?? displayIdx + 1}
                        </span>
                        <span className="text-sm font-medium leading-snug sm:text-base">
                          {optionText}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </CardContent>
            </Card>
          )}

          {/* Thumb-Friendly Bottom Question Controls */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-3 sm:p-4 dark:border-slate-800 dark:bg-slate-900">
            <Button
              type="button"
              variant="outline"
              disabled={currentIndex === 0}
              onClick={() => goToQuestion(currentIndex - 1)}
            >
              <ChevronLeft className="h-4 w-4" />
              Previous
            </Button>

            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              {answeredCount} / {orderedQuestions.length} answered
            </div>

            {currentIndex < orderedQuestions.length - 1 ? (
              <Button
                type="button"
                onClick={() => goToQuestion(currentIndex + 1)}
              >
                Next
                <ChevronRight className="h-4 w-4" />
              </Button>
            ) : (
              <Button
                type="button"
                variant="success"
                disabled={submitting}
                onClick={() => {
                  if (
                    window.confirm(
                      `Submit exam now? (${answeredCount} of ${orderedQuestions.length} answered)`
                    )
                  ) {
                    handleFinishExam("submitted");
                  }
                }}
              >
                {submitting ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Send className="h-4 w-4" />
                )}
                Submit Exam
              </Button>
            )}
          </div>
        </section>

        {/* Desktop Right Sidebar: Question Palette + Compact Proctoring Bar */}
        <aside className="hidden space-y-4 lg:col-span-4 lg:block">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center justify-between text-sm">
                <span className="flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-emerald-500" />
                  Live AI Proctoring Telemetry
                </span>
                <Badge
                  variant={
                    livekit.status === "connected" ? "success" : "secondary"
                  }
                  className="text-[10px]"
                >
                  <Radio className="h-3 w-3" />
                  {livekit.status === "connected" ? "LiveKit" : "Local AI"}
                </Badge>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              <div className="flex items-center justify-between rounded-xl bg-slate-50 p-2.5 dark:bg-slate-950">
                <span className="flex items-center gap-1.5 text-slate-500">
                  <Eye className="h-3.5 w-3.5 text-indigo-500" />
                  Head & Gaze
                </span>
                <span
                  className={`font-semibold ${
                    proctoring.gazeTelemetry.status === "ok"
                      ? "text-emerald-600 dark:text-emerald-400"
                      : "text-amber-600 dark:text-amber-400"
                  }`}
                >
                  {proctoring.gazeTelemetry.reason}
                </span>
              </div>

              <div className="space-y-1.5 rounded-xl bg-slate-50 p-2.5 dark:bg-slate-950">
                <div className="flex items-center justify-between text-slate-500">
                  <span className="flex items-center gap-1.5">
                    <Mic className="h-3.5 w-3.5 text-emerald-500" />
                    Always-On Mic VAD
                  </span>
                  <span className="font-mono">{proctoring.micLevel}%</span>
                </div>
                <Progress
                  value={proctoring.micLevel}
                  indicatorClassName="bg-emerald-500"
                />
              </div>

              {proctoring.fallbackNotices.length > 0 && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-2.5 text-[11px] text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-300">
                  {proctoring.fallbackNotices.join(" • ")}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-sm">
                Question Navigation Palette
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-5 gap-2">
                {orderedQuestions.map((q, idx) => {
                  const isCurrent = idx === currentIndex;
                  const isAnswered = answers[q.id] !== undefined;
                  const isMarked = markedForReview.includes(q.id);
                  return (
                    <button
                      key={q.id}
                      type="button"
                      onClick={() => goToQuestion(idx)}
                      className={`h-9 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                        isCurrent
                          ? "bg-indigo-600 text-white ring-2 ring-indigo-300 dark:ring-indigo-700"
                          : isMarked
                            ? "bg-amber-100 text-amber-800 border border-amber-300 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-700"
                            : isAnswered
                              ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                              : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
                      }`}
                    >
                      {idx + 1}
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap gap-3 text-[11px] text-slate-500 dark:text-slate-400">
                <span className="flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-xs bg-emerald-400" />
                  Answered
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-xs bg-amber-400" />
                  Review
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-xs bg-slate-300 dark:bg-slate-700" />
                  Unanswered
                </span>
              </div>

              <Button
                type="button"
                variant="success"
                className="w-full"
                disabled={submitting}
                onClick={() => {
                  if (
                    window.confirm(
                      `Submit exam now? (${answeredCount} of ${orderedQuestions.length} answered)`
                    )
                  ) {
                    handleFinishExam("submitted");
                  }
                }}
              >
                {submitting ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Send className="h-4 w-4" />
                )}
                Submit Final Exam
              </Button>
            </CardContent>
          </Card>
        </aside>
      </main>

      {/* Mobile Question Palette Drawer */}
      {mobilePaletteOpen && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div
            className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs"
            onClick={() => setMobilePaletteOpen(false)}
          />
          <div className="fixed inset-x-0 bottom-0 rounded-t-3xl border-t border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-800 dark:bg-slate-900">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                Question Palette ({answeredCount}/{orderedQuestions.length})
              </h3>
              <button
                type="button"
                onClick={() => setMobilePaletteOpen(false)}
                className="rounded-lg p-1 text-slate-500"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="grid grid-cols-6 gap-2 max-h-64 overflow-y-auto pb-2">
              {orderedQuestions.map((q, idx) => {
                const isCurrent = idx === currentIndex;
                const isAnswered = answers[q.id] !== undefined;
                const isMarked = markedForReview.includes(q.id);
                return (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() => goToQuestion(idx)}
                    className={`h-10 rounded-xl text-xs font-bold ${
                      isCurrent
                        ? "bg-indigo-600 text-white"
                        : isMarked
                          ? "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                          : isAnswered
                            ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                            : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                    }`}
                  >
                    {idx + 1}
                  </button>
                );
              })}
            </div>
            <Button
              type="button"
              variant="success"
              className="mt-4 w-full"
              disabled={submitting}
              onClick={() => {
                setMobilePaletteOpen(false);
                if (
                  window.confirm(
                    `Submit exam now? (${answeredCount} of ${orderedQuestions.length} answered)`
                  )
                ) {
                  handleFinishExam("submitted");
                }
              }}
            >
              <Send className="h-4 w-4" />
              Submit Exam
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
