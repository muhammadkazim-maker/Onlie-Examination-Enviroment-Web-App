"use client";

import * as React from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { Loader2, ArrowLeft, RefreshCw } from "lucide-react";
import { useAuth } from "@/components/providers/auth-provider";
import { PreFlightCheck } from "@/components/student/pre-flight-check";
import { SecureExamRoom } from "@/components/student/secure-exam-room";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ErrorBoundary } from "@/components/ui/error-boundary";
import { sanitizeExamForStudentActiveAttempt } from "@/lib/academic-analytics";
import {
  evaluateExamScheduleWindow,
  formatPktDateTime,
  isStudentAssignedToExam,
} from "@/lib/exam-availability";
import { getExamById, startOrResumeAttempt } from "@/lib/firebase-db";
import { evaluateExamPageAuthDecision } from "@/lib/proctoring/mobile-exam-safety";
import { sanitizeUserError } from "@/lib/utils/safe-error-message";
import {
  clearExamSessionState,
  type BaselineLocation,
  type ExamAttempt,
  type ExamDoc,
} from "@/types/exam";

function StudentExamPageContent() {
  const params = useParams<{ examId: string }>();
  const router = useRouter();
  const searchParams = useSearchParams();
  const isRetakeParam = searchParams.get("retake") === "1";
  const {
    firebaseUser,
    profile,
    profileError,
    loading: authLoading,
    isConfigured,
    getIdToken,
    refreshProfile,
  } = useAuth();

  const [exam, setExam] = React.useState<ExamDoc | null>(null);
  const [attempt, setAttempt] = React.useState<ExamAttempt | null>(null);
  const forceNewAttemptRef = React.useRef<boolean>(isRetakeParam);
  const unlockInFlightRef = React.useRef<boolean>(false);
  const activeAttemptRef = React.useRef<boolean>(false);
  const [unlockedStream, setUnlockedStream] =
    React.useState<MediaStream | null>(null);
  const [unlockedAudioCtx, setUnlockedAudioCtx] =
    React.useState<AudioContext | null>(null);
  const [baselineLocation, setBaselineLocation] =
    React.useState<BaselineLocation | null>(null);
  const [locationPermissionDenied, setLocationPermissionDenied] =
    React.useState(false);
  const [fullscreenSupported, setFullscreenSupported] = React.useState(true);
  const [preFlightFaceSnapshot, setPreFlightFaceSnapshot] = React.useState<
    string | null
  >(null);
  const [loading, setLoading] = React.useState(true);
  const [retrying, setRetrying] = React.useState(false);
  const [retryTick, setRetryTick] = React.useState(0);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    activeAttemptRef.current = Boolean(attempt && unlockedStream);
  }, [attempt, unlockedStream]);

  React.useEffect(() => {
    if (isRetakeParam) {
      forceNewAttemptRef.current = true;
    }
  }, [isRetakeParam]);

  const authDecision = React.useMemo(
    () =>
      evaluateExamPageAuthDecision({
        authLoading,
        isConfigured,
        hasProfile: Boolean(profile),
        profileRole: profile?.role ?? null,
        hasFirebaseUser: Boolean(firebaseUser),
        profileError,
        hasActiveAttempt: Boolean(attempt && unlockedStream),
      }),
    [
      authLoading,
      isConfigured,
      profile,
      firebaseUser,
      profileError,
      attempt,
      unlockedStream,
    ]
  );

  React.useEffect(() => {
    if (authDecision.action === "redirect" && authDecision.redirectTo) {
      router.replace(authDecision.redirectTo);
    }
  }, [authDecision, router]);

  const profileUid = profile?.uid ?? null;
  const profileClassId = profile?.classId ?? null;

  React.useEffect(() => {
    if (!profileUid || !isConfigured) return;
    // Never overwrite exam state or bounce if an active exam room is already mounted
    if (activeAttemptRef.current) return;
    let active = true;
    setLoading(true);
    setError(null);

    (async () => {
      try {
        let fetched: ExamDoc | null = null;
        let deniedError: string | null = null;
        // Prefer server-side sanitized endpoint so MCQ answer keys NEVER reach the browser
        try {
          const token = await getIdToken().catch(() => null);
          const headers: HeadersInit = {};
          if (token) {
            headers.Authorization = `Bearer ${token}`;
          }
          const res = await fetch(
            `/api/student/exams/${encodeURIComponent(params.examId)}`,
            { cache: "no-store", headers }
          );
          if (res.ok) {
            const data = (await res.json()) as { exam?: ExamDoc };
            if (data.exam) fetched = data.exam;
          } else if (res.status === 403 || res.status === 401) {
            const data = (await res.json().catch(() => ({}))) as { error?: string };
            deniedError = data.error || "You do not have permission to open this examination.";
          } else if (res.status === 404) {
            fetched = null;
          } else {
            const direct = await getExamById(params.examId, { skipCache: true });
            fetched = direct ? sanitizeExamForStudentActiveAttempt(direct) : null;
          }
        } catch {
          const direct = await getExamById(params.examId, { skipCache: true });
          fetched = direct ? sanitizeExamForStudentActiveAttempt(direct) : null;
        }

        if (!active) return;
        if (deniedError) {
          setError(deniedError);
        } else if (!fetched) {
          setError("Exam not found.");
        } else if (
          !isStudentAssignedToExam(fetched, {
            uid: profileUid,
            classId: profileClassId ?? undefined,
          })
        ) {
          setError("You are not assigned to this examination.");
        } else {
          const scheduleWin = evaluateExamScheduleWindow(fetched);
          if (scheduleWin.windowState === "draft" || scheduleWin.windowState === "archived") {
            setError("This exam is not currently published.");
          } else if (scheduleWin.isScheduledFuture) {
            setError(
              scheduleWin.startsAtMs
                ? `This examination is scheduled to open at ${formatPktDateTime(scheduleWin.startsAtMs)}. You cannot enter early.`
                : "This examination is scheduled for a future date and has not opened yet.");
          } else if (scheduleWin.isExpired) {
            setError(
              scheduleWin.endsAtMs
                ? `This examination expired at ${formatPktDateTime(scheduleWin.endsAtMs)} and is no longer accepting submissions.`
                : "This examination has expired.");
          } else {
            setExam(sanitizeExamForStudentActiveAttempt(fetched));
          }
        }
      } catch (err) {
        if (active) {
          setError(sanitizeUserError(err, "exam"));
        }
      } finally {
        if (active) {
          setLoading(false);
          setRetrying(false);
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [params.examId, profileUid, profileClassId, isConfigured, getIdToken, retryTick]);

  const handleRetryExamLoad = React.useCallback(async () => {
    if (retrying) return;
    setRetrying(true);
    setError(null);
    try {
      if (!profile) {
        await refreshProfile().catch(() => null);
      }
      setRetryTick((t) => t + 1);
    } finally {
      window.setTimeout(() => {
        setRetrying(false);
      }, 350);
    }
  }, [profile, refreshProfile, retrying]);

  const handleUnlockExam = async ({
    stream,
    fullscreenSupported: fsSupported,
    audioContext,
    baselineLocation: gpsBaseline,
    locationPermissionDenied: gpsDenied,
    verifiedFaceSnapshot,
  }: {
    stream: MediaStream;
    fullscreenSupported: boolean;
    audioContext: AudioContext | null;
    baselineLocation: BaselineLocation | null;
    locationPermissionDenied: boolean;
    verifiedFaceSnapshot?: string | null;
  }) => {
    if (!exam || !profile) return;
    if (unlockInFlightRef.current) return;
    unlockInFlightRef.current = true;
    setError(null);
    try {
      const shouldForceNew = forceNewAttemptRef.current || isRetakeParam;
      let createdAttempt: ExamAttempt | null = null;
      let isResumed = false;

      // Authoritative server-side attempt creation enforces maxAttempts & increments attemptNumber
      try {
        const token = await getIdToken();
        const headers: HeadersInit = {"Content-Type": "application/json"};
        if (token) {
          headers.Authorization = `Bearer ${token}`;
        }
        const res = await fetch(
          `/api/student/exams/${encodeURIComponent(exam.id)}/attempts`,
          {
            method: "POST",
            headers,
            body: JSON.stringify({
              studentUid: profile.uid,
              studentName: profile.name,
              studentEmail: profile.email,
              studentPhotoUrl: profile.photoUrl ?? null,
              baselineLocation: gpsBaseline,
            }),
          }
        );
        const body = (await res.json().catch(() => ({}))) as {
          attempt?: ExamAttempt;
          isResumed?: boolean;
          error?: string;
          fallback?: string;
        };
        if (res.status === 403) {
          throw Object.assign(
            new Error(body.error || "No retakes remaining for this examination."),
            { isAuthoritative403: true }
          );
        }
        if (res.ok && body.attempt) {
          createdAttempt = body.attempt;
          isResumed = Boolean(body.isResumed);
        } else if (body.fallback !== "client" && !res.ok && res.status >= 400 && res.status < 500) {
          throw Object.assign(
            new Error(body.error || "Unable to start exam attempt."),
            { isAuthoritative403: res.status === 403 }
          );
        }
      } catch (serverErr) {
        if (
          serverErr &&
          typeof serverErr === "object" &&
          "isAuthoritative403" in serverErr &&
          (serverErr as { isAuthoritative403?: boolean }).isAuthoritative403
        ) {
          throw serverErr;
        }
        if (
          serverErr instanceof Error &&
          (serverErr.message.includes("Maximum attempts reached") ||
            serverErr.message.includes("retakes") ||
            serverErr.message.includes("Retakes") ||
            serverErr.message.includes("not currently open") ||
            serverErr.message.includes("scheduled") ||
            serverErr.message.includes("expired"))
        ) {
          throw serverErr;
        }
        // Fall through to repository fallback when server proxy env isn't configured
      }

      if (!createdAttempt) {
        createdAttempt = await startOrResumeAttempt({
          exam,
          student: profile,
          baselineLocation: gpsBaseline,
          forceNew: shouldForceNew,
        });
      }

      // Clear previous draft storage when starting a brand-new attempt (including a server-hydrated termination resume)
      if (!isResumed && (shouldForceNew || Boolean(createdAttempt.resumedFromAttemptId))) {
        clearExamSessionState(exam.id, profile.uid, createdAttempt.id);
      }

      forceNewAttemptRef.current = false;
      setFullscreenSupported(fsSupported);
      setAttempt(createdAttempt);
      setBaselineLocation(
        createdAttempt.baselineLocation ?? gpsBaseline ?? null
      );
      setLocationPermissionDenied(gpsDenied);
      setPreFlightFaceSnapshot(verifiedFaceSnapshot ?? null);
      setUnlockedAudioCtx(audioContext);
      setUnlockedStream(stream);
    } catch (err) {
      stream.getTracks().forEach((t) => t.stop());
      audioContext?.close().catch(() => {});
      setError(sanitizeUserError(err, "exam"));
    } finally {
      unlockInFlightRef.current = false;
    }
  };

  if (
    authDecision.action === "wait" ||
    (authDecision.action === "allow" && loading)
  ) {
    return (
      <div className="min-h-[100dvh] overflow-x-hidden flex items-center justify-center bg-slate-50 dark:bg-slate-950">
        <Loader2 className="h-8 w-8 animate-spin text-primary"/>
      </div>
    );
  }

  if (authDecision.action === "recover" || error || !exam || !profile) {
    const recoveryMessage =
      authDecision.action === "recover"
        ? authDecision.reason || "Unable to verify your session right now."
        : error || "Unable to load exam right now.";

    return (
      <div className="min-h-[100dvh] overflow-x-hidden flex items-center justify-center bg-slate-50 px-4 dark:bg-slate-950">
        <Card className="w-full max-w-md text-center">
          <CardContent className="space-y-4 py-8">
            <p className="text-sm font-medium text-red-600 dark:text-red-400">
              {recoveryMessage}
            </p>
            <div className="flex flex-col justify-center gap-2.5 sm:flex-row">
              <Button
                type="button"
                disabled={retrying}
                onClick={() => void handleRetryExamLoad()}
              >
                {retrying ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <RefreshCw className="h-4 w-4" />
                )}
                Retry
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => router.push("/student")}
              >
                <ArrowLeft className="h-4 w-4" />
                Back to Student Portal
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (!unlockedStream || !attempt) {
    return (
      <div className="min-h-[100dvh] overflow-x-hidden bg-slate-50 dark:bg-slate-950">
        <PreFlightCheck
          exam={exam}
          student={profile}
          onUnlock={handleUnlockExam}
        />
      </div>
    );
  }

  return (
    <SecureExamRoom
      key={attempt.id}
      exam={exam}
      student={profile}
      initialAttempt={attempt}
      stream={unlockedStream}
      audioContext={unlockedAudioCtx}
      initialBaselineLocation={baselineLocation}
      initialLocationDenied={locationPermissionDenied}
      fullscreenSupported={fullscreenSupported}
      preFlightFaceSnapshot={preFlightFaceSnapshot}
      onRetake={() => {
        // Clear completed attempt draft only; eligibility is re-verified server-side on unlock
        clearExamSessionState(exam.id, profile.uid, attempt.id);
        forceNewAttemptRef.current = true;
        setAttempt(null);
        setUnlockedStream(null);
        setUnlockedAudioCtx(null);
        setBaselineLocation(null);
        setPreFlightFaceSnapshot(null);
      }}
    />
  );
}

export default function StudentExamPage() {
  return (
    <ErrorBoundary
      title="Something went wrong — Reload without losing answers" preserveHint="All selected answers, timer progress, and strike logs remain safely saved locally.">
      <React.Suspense
        fallback={
          <div className="min-h-[100dvh] overflow-x-hidden flex items-center justify-center bg-slate-50 dark:bg-slate-950">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
          </div>
        }
      >
        <StudentExamPageContent />
      </React.Suspense>
    </ErrorBoundary>
  );
}
