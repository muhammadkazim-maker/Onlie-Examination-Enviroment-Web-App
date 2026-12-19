"use client";

import * as React from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Award,
  BookOpen,
  CheckCircle2,
  Clock,
  Loader2,
  LogOut,
  Play,
  RotateCcw,
  ScanFace,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { FaceCaptureCard } from "@/components/auth/face-capture-card";
import { useAuth } from "@/components/providers/auth-provider";
import { SetupBanner } from "@/components/shared/setup-banner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import {
  getStoredUserRole,
  subscribePublishedExams,
  subscribeStudentAttempts,
  updateUserFaceProfile,
} from "@/lib/firebase-db";
import { formatDateTime } from "@/lib/utils";
import {
  clearExamSessionState,
  isAttemptTerminated,
  type ExamAttempt,
  type ExamDoc,
} from "@/types/exam";

export default function StudentPortalPage() {
  const router = useRouter();
  const { profile, loading, isConfigured, signOut, refreshProfile } = useAuth();

  const [exams, setExams] = React.useState<ExamDoc[]>([]);
  const [attempts, setAttempts] = React.useState<ExamAttempt[]>([]);
  const [dataLoading, setDataLoading] = React.useState(true);

  const [pendingFace, setPendingFace] = React.useState<{
    photoDataUrl: string;
    faceDescriptor: number[];
  } | null>(null);
  const [savingFace, setSavingFace] = React.useState(false);
  const [faceError, setFaceError] = React.useState<string | null>(null);

  const effectiveRole =
    (profile ? getStoredUserRole(profile.uid) : null) ?? profile?.role;

  const handleRetakeExam = React.useCallback(
    (examId: string) => {
      clearExamSessionState(examId, profile?.uid);
      router.push(`/student/exam/${examId}?retake=1`);
    },
    [profile?.uid, router]
  );

  React.useEffect(() => {
    if (!loading && isConfigured) {
      if (!profile) {
        router.replace("/");
      } else if (effectiveRole === "teacher" || profile.role !== "student") {
        router.replace("/teacher");
      }
    }
  }, [loading, isConfigured, profile, effectiveRole, router]);

  React.useEffect(() => {
    if (!profile || !isConfigured || effectiveRole === "teacher") {
      return;
    }

    const unsubExams = subscribePublishedExams(
      (list) => {
        setExams(list);
        setDataLoading(false);
      },
      () => setDataLoading(false)
    );

    const unsubAttempts = subscribeStudentAttempts(profile.uid, (list) => {
      setAttempts(list);
    });

    return () => {
      unsubExams();
      unsubAttempts();
    };
  }, [profile, isConfigured, effectiveRole]);

  const effectiveDataLoading = Boolean(profile && isConfigured) && dataLoading;

  const handleSaveMissingFace = async () => {
    if (!profile || !pendingFace) return;
    setSavingFace(true);
    setFaceError(null);
    try {
      await updateUserFaceProfile(
        profile.uid,
        pendingFace.photoDataUrl,
        pendingFace.faceDescriptor
      );
      await refreshProfile();
      setPendingFace(null);
    } catch (err) {
      setFaceError(
        err instanceof Error ? err.message : "Failed to save face enrollment."
      );
    } finally {
      setSavingFace(false);
    }
  };

  const hasFaceEnrolled = Boolean(
    profile?.faceDescriptor && profile.faceDescriptor.length > 0
  );

  const publishedExamIds = React.useMemo(
    () => new Set(exams.map((e) => e.id)),
    [exams]
  );

  if (
    isConfigured &&
    (loading || !profile || effectiveRole === "teacher" || profile.role !== "student")
  ) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950">
        <Loader2 className="h-8 w-8 animate-spin text-indigo-600" />
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 dark:bg-slate-950">
      <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/85 backdrop-blur-md dark:border-slate-800/80 dark:bg-slate-950/85">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-slate-200/80 bg-white p-0.5 shadow-xs">
              <Image
                src="/assets/aistudio/images__1__bd74c3d5.jfif"
                alt="Online Examination System logo"
                width={36}
                height={36}
                unoptimized
                priority
                className="h-full w-full object-contain"
              />
            </div>
            <div>
              <span className="text-base font-bold text-slate-900 dark:text-white">
                Online Examination System
              </span>
              <p className="hidden text-[11px] text-slate-500 dark:text-slate-400 sm:block">
                Secure Examination Portal
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3">
            {profile && (
              <div className="hidden items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 sm:flex dark:border-slate-800 dark:bg-slate-900">
                {profile.photoUrl ? (
                  <Image
                    src={profile.photoUrl}
                    alt={profile.name}
                    width={24}
                    height={24}
                    unoptimized
                    className="h-6 w-6 rounded-full object-cover"
                  />
                ) : (
                  <ScanFace className="h-4 w-4 text-slate-400" />
                )}
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  {profile.name}
                </span>
              </div>
            )}
            <ThemeToggle />
            <Button variant="outline" size="sm" onClick={signOut}>
              <LogOut className="h-4 w-4" />
              <span className="hidden sm:inline">Sign Out</span>
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-7xl flex-1 space-y-8 px-4 py-6 sm:px-6 lg:px-8">
        {!isConfigured && <SetupBanner />}

        {loading || effectiveDataLoading ? (
          <div className="flex items-center justify-center py-24">
            <Loader2 className="h-8 w-8 animate-spin text-indigo-600" />
          </div>
        ) : profile && effectiveRole === "student" && !hasFaceEnrolled ? (
          <Card className="mx-auto max-w-lg border-indigo-200 dark:border-indigo-900/60">
            <CardHeader>
              <Badge variant="warning" className="w-fit">
                Biometric Enrollment Required
              </Badge>
              <CardTitle className="mt-2 flex items-center gap-2">
                <ScanFace className="h-5 w-5 text-indigo-600" />
                Complete Face ID Setup
              </CardTitle>
              <CardDescription>
                Capture a clear front-facing photo so exam-day facial
                verification can verify your identity on Web and Android.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {faceError && (
                <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300">
                  {faceError}
                </div>
              )}
              <FaceCaptureCard
                capturedPreview={pendingFace?.photoDataUrl ?? null}
                onCaptured={(res) =>
                  setPendingFace({
                    photoDataUrl: res.photoDataUrl,
                    faceDescriptor: res.faceDescriptor,
                  })
                }
                onReset={() => setPendingFace(null)}
              />
              <Button
                type="button"
                className="w-full"
                disabled={!pendingFace || savingFace}
                onClick={handleSaveMissingFace}
              >
                {savingFace ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Saving Biometric Profile...
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="h-4 w-4" />
                    Save Face ID & Unlock Exams
                  </>
                )}
              </Button>
            </CardContent>
          </Card>
        ) : (
          <>
            {/* Available Published Exams */}
            <section className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h1 className="text-xl font-bold text-slate-900 dark:text-white sm:text-2xl">
                    Available Examinations
                  </h1>
                  <p className="text-sm text-slate-500 dark:text-slate-400">
                    Each exam requires camera, microphone, facial verification,
                    and fullscreen lockdown.
                  </p>
                </div>
                <Badge variant="success">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Face ID Verified Ready
                </Badge>
              </div>

              {exams.length === 0 ? (
                <Card>
                  <CardContent className="flex flex-col items-center justify-center py-14 text-center">
                    <BookOpen className="h-10 w-10 text-slate-400" />
                    <p className="mt-3 text-sm font-medium text-slate-600 dark:text-slate-400">
                      No published exams are available right now. Check back
                      when your instructor publishes an assessment.
                    </p>
                  </CardContent>
                </Card>
              ) : (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                  {exams.map((exam) => {
                    const examAttempts = attempts.filter(
                      (a) => a.examId === exam.id
                    );
                    const inProgress = examAttempts.find(
                      (a) => a.status === "in_progress"
                    );
                    const latestCompleted = examAttempts.find(
                      (a) => a.status !== "in_progress"
                    );
                    const latestWasTerminated = latestCompleted
                      ? isAttemptTerminated(
                          latestCompleted.status,
                          latestCompleted
                        )
                      : false;
                    const isPendingManual =
                      Boolean(latestCompleted) &&
                      !latestWasTerminated &&
                      (latestCompleted?.gradingStatus === "awaiting_manual_grading" ||
                        latestCompleted?.gradingStatus === "partially_graded" ||
                        latestCompleted?.gradingStatus === "ready_for_finalization");
                    const isFinalizedMixed =
                      Boolean(latestCompleted) &&
                      !latestWasTerminated &&
                      latestCompleted?.gradingStatus === "finalized" &&
                      latestCompleted?.resultReleaseStatus === "released";
                    const effectivePassed = isFinalizedMixed
                      ? Boolean(latestCompleted?.finalPassed ?? latestCompleted?.passed)
                      : Boolean(latestCompleted?.passed);
                    const canRetake =
                      Boolean(latestCompleted && !inProgress) &&
                      !isPendingManual &&
                      (latestWasTerminated || !effectivePassed);
                    const mcqQCount = exam.questions.filter((q) => q.type !== "written").length;
                    const writtenQCount = exam.questions.filter((q) => q.type === "written").length;

                    return (
                      <Card
                        key={exam.id}
                        className={`flex flex-col justify-between transition-all hover:shadow-md ${
                          latestWasTerminated && !inProgress
                            ? "border-red-300 dark:border-red-900/60"
                            : ""
                        }`}
                      >
                        <CardHeader className="pb-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <Badge variant="default" className="tabular-nums">
                              {writtenQCount > 0 && mcqQCount > 0
                                ? `${mcqQCount} MCQ · ${writtenQCount} Written`
                                : writtenQCount > 0
                                  ? `${writtenQCount} Written`
                                  : `${mcqQCount} MCQs`}
                            </Badge>
                            {inProgress ? (
                              <Badge variant="warning">In Progress</Badge>
                            ) : latestCompleted ? (
                              <Badge
                                variant={
                                  latestWasTerminated
                                    ? "destructive"
                                    : isPendingManual
                                      ? "warning"
                                      : effectivePassed
                                        ? "success"
                                        : "warning"
                                }
                                className="tabular-nums"
                              >
                                {latestWasTerminated
                                  ? "Terminated"
                                  : isPendingManual
                                    ? (latestCompleted.mcqMaxMarks ?? 0) > 0
                                      ? `MCQ: ${latestCompleted.mcqPercentage ?? 0}% · Checking`
                                      : "Pending Marking"
                                    : effectivePassed
                                      ? `Passed: ${latestCompleted.finalPercentage ?? latestCompleted.score}%`
                                      : `Score: ${latestCompleted.finalPercentage ?? latestCompleted.score}%`}
                              </Badge>
                            ) : (
                              <Badge variant="outline">Not Started</Badge>
                            )}
                          </div>
                          <CardTitle className="mt-2 text-base">
                            {exam.title}
                          </CardTitle>
                          <CardDescription className="line-clamp-2 text-xs">
                            {exam.description ||
                              "AI-proctored examination."}
                          </CardDescription>
                        </CardHeader>

                        <CardContent className="space-y-2.5 pb-4">
                          <div className="grid grid-cols-3 gap-2 rounded-xl bg-slate-50 p-2.5 text-center text-xs tabular-nums dark:bg-slate-950">
                            <div>
                              <span className="text-slate-400 flex items-center justify-center gap-1">
                                <Clock className="h-3 w-3" /> Duration
                              </span>
                              <p className="mt-0.5 font-bold text-slate-900 dark:text-white">
                                {exam.durationMinutes} min
                              </p>
                            </div>
                            <div>
                              <span className="text-slate-400 flex items-center justify-center gap-1">
                                <Award className="h-3 w-3" /> Pass
                              </span>
                              <p className="mt-0.5 font-bold text-slate-900 dark:text-white">
                                {exam.passingScorePercent ?? 50}%
                              </p>
                            </div>
                            <div>
                              <span className="text-slate-400 flex items-center justify-center gap-1">
                                <ShieldAlert className="h-3 w-3" /> Strikes
                              </span>
                              <p className="mt-0.5 font-bold text-slate-900 dark:text-white">
                                Max {exam.maxStrikes}
                              </p>
                            </div>
                          </div>

                          {latestWasTerminated && !inProgress && (
                            <div className="rounded-xl border border-red-200 bg-red-50/80 px-3 py-2 text-[11px] text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
                              <span className="font-semibold">
                                Previous attempt terminated:
                              </span>{" "}
                              {latestCompleted?.terminationReason ||
                                latestCompleted?.terminatedReason ||
                                "Exceeded maximum proctoring strikes."}
                            </div>
                          )}
                        </CardContent>

                        <CardFooter className="border-t border-slate-100 pt-3 dark:border-slate-800">
                          {inProgress ? (
                            <Button asChild className="w-full">
                              <Link href={`/student/exam/${exam.id}`}>
                                <Play className="h-4 w-4" />
                                Resume Proctored Exam
                              </Link>
                            </Button>
                          ) : canRetake ? (
                            <Button
                              type="button"
                              className="w-full bg-indigo-600 text-white hover:bg-indigo-500"
                              onClick={() => handleRetakeExam(exam.id)}
                            >
                              <RotateCcw className="h-4 w-4" />
                              Retake Exam
                            </Button>
                          ) : isPendingManual ? (
                            <Button
                              variant="outline"
                              className="w-full"
                              disabled
                            >
                              <Clock className="h-4 w-4 text-amber-500" />
                              Awaiting Teacher Checking
                            </Button>
                          ) : latestCompleted ? (
                            <Button
                              variant="outline"
                              className="w-full"
                              disabled
                            >
                              <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                              Completed (Passed)
                            </Button>
                          ) : (
                            <Button asChild className="w-full">
                              <Link href={`/student/exam/${exam.id}`}>
                                <Play className="h-4 w-4" />
                                Begin Pre-Flight Check
                              </Link>
                            </Button>
                          )}
                        </CardFooter>
                      </Card>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Past Results */}
            <section className="space-y-4">
              <h2 className="text-lg font-bold text-slate-900 dark:text-white sm:text-xl">
                Past Exam Results & Integrity Summary
              </h2>
              {attempts.length === 0 ? (
                <Card>
                  <CardContent className="py-10 text-center text-sm text-slate-500 dark:text-slate-400">
                    You haven&apos;t attempted any exams yet.
                  </CardContent>
                </Card>
              ) : (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {attempts.map((attempt) => {
                    const attemptTerminated = isAttemptTerminated(
                      attempt.status,
                      attempt
                    );
                    const isPendingManual =
                      !attemptTerminated &&
                      attempt.status !== "in_progress" &&
                      (attempt.gradingStatus === "awaiting_manual_grading" ||
                        attempt.gradingStatus === "partially_graded" ||
                        attempt.gradingStatus === "ready_for_finalization");
                    const isReleased =
                      attempt.gradingStatus === "finalized" &&
                      attempt.resultReleaseStatus === "released";
                    const hasWrittenMarks = (attempt.writtenMaxMarks ?? 0) > 0;
                    const displayPct = isReleased
                      ? (attempt.finalPercentage ?? attempt.score)
                      : attempt.score;
                    const effectivePassed = isReleased
                      ? Boolean(attempt.finalPassed ?? attempt.passed)
                      : Boolean(attempt.passed);
                    const feedbackEntries = isReleased && attempt.writtenGrades
                      ? Object.values(attempt.writtenGrades).filter(
                          (g) => g.status === "graded" && g.feedback?.trim()
                        )
                      : [];
                    const canRetakeAttempt =
                      publishedExamIds.has(attempt.examId) &&
                      attempt.status !== "in_progress" &&
                      !isPendingManual &&
                      (attemptTerminated || !effectivePassed);

                    return (
                      <Card key={attempt.id}>
                        <CardContent className="flex flex-col gap-3 p-4 sm:p-5">
                          <div className="flex items-start justify-between gap-4">
                            <div className="min-w-0 space-y-1.5">
                              <div className="flex flex-wrap items-center gap-2">
                                <h3 className="truncate text-sm font-semibold text-slate-900 dark:text-white">
                                  {attempt.examTitle || attempt.examId}
                                </h3>
                                <Badge
                                  variant={
                                    attemptTerminated
                                      ? "destructive"
                                      : attempt.status === "in_progress"
                                        ? "warning"
                                        : isPendingManual
                                          ? "warning"
                                          : effectivePassed
                                            ? "success"
                                            : "secondary"
                                  }
                                >
                                  {attemptTerminated
                                    ? "Terminated"
                                    : attempt.status === "in_progress"
                                      ? "In Progress"
                                      : isPendingManual
                                        ? "Pending Checking"
                                        : effectivePassed
                                          ? "Passed"
                                          : isReleased
                                            ? "Final Released"
                                            : "Submitted"}
                                </Badge>
                              </div>
                              <p className="text-xs tabular-nums text-slate-500 dark:text-slate-400">
                                Submitted:{" "}
                                {formatDateTime(
                                  attempt.submittedAt ?? attempt.startedAt
                                )}{" "}
                                · Strikes: {attempt.strikes ?? attempt.strikeCount}
                              </p>
                              {isPendingManual && (
                                <p className="text-xs text-amber-700 dark:text-amber-300">
                                  {(attempt.mcqMaxMarks ?? 0) > 0
                                    ? `Instant MCQ: ${attempt.mcqScore ?? 0}/${attempt.mcqMaxMarks} (${attempt.mcqPercentage ?? 0}%) · Written answers pending teacher checking.`
                                    : "Written answers submitted — awaiting teacher marking."}
                                </p>
                              )}
                              {isReleased && hasWrittenMarks && (
                                <p className="text-xs tabular-nums text-slate-600 dark:text-slate-300">
                                  MCQ: {attempt.mcqScore ?? 0}/{attempt.mcqMaxMarks ?? 0} · Written:{" "}
                                  {attempt.writtenMarksAwarded ?? 0}/{attempt.writtenMaxMarks ?? 0} · Final:{" "}
                                  <strong>
                                    {attempt.finalScore ?? 0}/
                                    {(attempt.mcqMaxMarks ?? 0) + (attempt.writtenMaxMarks ?? 0)}
                                  </strong>
                                </p>
                              )}
                              {(attempt.terminationReason ||
                                attempt.terminatedReason) && (
                                <p className="text-xs text-red-600 dark:text-red-400">
                                  {attempt.terminationReason ||
                                    attempt.terminatedReason}
                                </p>
                              )}
                              {canRetakeAttempt && (
                                <div className="pt-1">
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    className="h-8 gap-1.5 text-xs font-semibold text-indigo-600 border-indigo-200 hover:bg-indigo-50 dark:border-indigo-800 dark:text-indigo-300 dark:hover:bg-indigo-950/50"
                                    onClick={() =>
                                      handleRetakeExam(attempt.examId)
                                    }
                                  >
                                    <RotateCcw className="h-3.5 w-3.5" />
                                    Retake Exam
                                  </Button>
                                </div>
                              )}
                            </div>

                            <div className="text-right shrink-0 tabular-nums">
                              <div className="flex items-center justify-end gap-1.5">
                                {attemptTerminated ? (
                                  <XCircle className="h-5 w-5 text-red-500" />
                                ) : isPendingManual ? (
                                  <span className="text-lg font-extrabold text-amber-600 dark:text-amber-400">
                                    {(attempt.mcqMaxMarks ?? 0) > 0
                                      ? `${attempt.mcqPercentage ?? 0}%`
                                      : "Pending"}
                                  </span>
                                ) : (
                                  <span className="text-xl font-extrabold text-indigo-600 dark:text-indigo-400">
                                    {displayPct}%
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] text-slate-400">
                                {isPendingManual
                                  ? (attempt.mcqMaxMarks ?? 0) > 0
                                    ? "MCQ only · Final pending"
                                    : "Awaiting mark"
                                  : isReleased && hasWrittenMarks
                                    ? "Final Result"
                                    : `${attempt.correctCount ?? 0}/${attempt.totalQuestions ?? 0} correct`}
                              </p>
                            </div>
                          </div>

                          {feedbackEntries.length > 0 && (
                            <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/60 p-3 text-xs text-emerald-900 space-y-1 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-200">
                              <p className="font-semibold">Teacher Feedback</p>
                              {feedbackEntries.map((fb) => (
                                <p key={fb.questionId} className="leading-relaxed">
                                  {fb.feedback} ({fb.marksAwarded}/{fb.maxMarks})
                                </p>
                              ))}
                            </div>
                          )}
                        </CardContent>
                      </Card>
                    );
                  })}
                </div>
              )}
            </section>
          </>
        )}
      </main>
    </div>
  );
}
