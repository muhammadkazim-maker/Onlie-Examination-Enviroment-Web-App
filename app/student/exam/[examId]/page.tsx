"use client";

import * as React from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { Loader2, ArrowLeft } from "lucide-react";
import { useAuth } from "@/components/providers/auth-provider";
import { PreFlightCheck } from "@/components/student/pre-flight-check";
import { SecureExamRoom } from "@/components/student/secure-exam-room";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ErrorBoundary } from "@/components/ui/error-boundary";
import { getExamById, startOrResumeAttempt } from "@/lib/firebase-db";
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
  const { profile, loading: authLoading, isConfigured } = useAuth();

  const [exam, setExam] = React.useState<ExamDoc | null>(null);
  const [attempt, setAttempt] = React.useState<ExamAttempt | null>(null);
  const forceNewAttemptRef = React.useRef<boolean>(isRetakeParam);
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
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (isRetakeParam && params.examId) {
      forceNewAttemptRef.current = true;
      clearExamSessionState(params.examId, profile?.uid);
    }
  }, [isRetakeParam, params.examId, profile?.uid]);

  React.useEffect(() => {
    if (!authLoading && isConfigured) {
      if (!profile) {
        router.replace("/");
      } else if (profile.role !== "student") {
        router.replace("/teacher");
      }
    }
  }, [authLoading, isConfigured, profile, router]);

  React.useEffect(() => {
    if (!profile || !isConfigured) return;
    let active = true;

    (async () => {
      try {
        const fetched = await getExamById(params.examId);
        if (!active) return;
        if (!fetched) {
          setError("Exam not found.");
        } else if (fetched.status !== "published") {
          setError("This exam is not currently published.");
        } else {
          setExam(fetched);
        }
      } catch (err) {
        if (active) {
          setError(
            err instanceof Error ? err.message : "Failed to load exam details."
          );
        }
      } finally {
        if (active) setLoading(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [params.examId, profile, isConfigured]);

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
    setError(null);
    try {
      const shouldForceNew = forceNewAttemptRef.current || isRetakeParam;
      if (shouldForceNew) {
        clearExamSessionState(exam.id, profile.uid);
      }
      const createdAttempt = await startOrResumeAttempt({
        exam,
        student: profile,
        baselineLocation: gpsBaseline,
        forceNew: shouldForceNew,
      });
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
      setError(
        err instanceof Error ? err.message : "Unable to start exam attempt."
      );
    }
  };

  if (authLoading || loading) {
    return (
      <div className="min-h-[100dvh] overflow-x-hidden flex items-center justify-center bg-slate-50 dark:bg-slate-950">
        <Loader2 className="h-8 w-8 animate-spin text-indigo-600" />
      </div>
    );
  }

  if (error || !exam || !profile) {
    return (
      <div className="min-h-[100dvh] overflow-x-hidden flex items-center justify-center bg-slate-50 px-4 dark:bg-slate-950">
        <Card className="w-full max-w-md text-center">
          <CardContent className="space-y-4 py-8">
            <p className="text-sm font-medium text-red-600 dark:text-red-400">
              {error || "Unable to load exam."}
            </p>
            <Button variant="outline" onClick={() => router.push("/student")}>
              <ArrowLeft className="h-4 w-4" />
              Back to Student Portal
            </Button>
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
        clearExamSessionState(exam.id, profile.uid);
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
      title="Something went wrong — Reload without losing answers"
      preserveHint="All selected answers, timer progress, and strike logs remain safely saved locally."
    >
      <React.Suspense
        fallback={
          <div className="min-h-[100dvh] overflow-x-hidden flex items-center justify-center bg-slate-50 dark:bg-slate-950">
            <Loader2 className="h-8 w-8 animate-spin text-indigo-600" />
          </div>
        }
      >
        <StudentExamPageContent />
      </React.Suspense>
    </ErrorBoundary>
  );
}
