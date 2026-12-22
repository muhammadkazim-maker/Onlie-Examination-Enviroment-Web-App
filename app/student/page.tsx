"use client";

import * as React from "react";
import Link from "next/link";
import {
  ArrowRight,
  BarChart3,
  BookOpenCheck,
  Clock,
  Play,
  ScanFace,
  ShieldCheck,
} from "lucide-react";
import {
  MiniTrendSparkline,
  ScoreRingChart,
} from "@/components/analytics/academic-charts";
import {
  FaceCaptureCard,
  type FaceCaptureResult,
} from "@/components/auth/face-capture-card";
import { useAuth } from "@/components/providers/auth-provider";
import { StudentShell } from "@/components/student/student-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  computeStudentAnalytics,
  getExamAvailabilityView,
} from "@/lib/academic-analytics";
import { saveLocalEnrolledFace } from "@/lib/fast-face-engine";
import { updateUserFaceProfile } from "@/lib/firebase-db";
import {
  formatPktDateTime,
  resolveExamOwnerTeacherName,
} from "@/lib/exam-availability";
import {
  hasStudentFaceProfile,
  saveStudentFaceProfile,
} from "@/lib/proctoring/face-registration-store";
import { useStudentPortalData } from "@/lib/student-portal-data";

export default function StudentDashboardPage() {
  const { profile, loading: authLoading, isConfigured, refreshProfile } = useAuth();
  const dataset = useStudentPortalData(profile?.uid, isConfigured, profile?.classId);

  const [pendingFace, setPendingFace] =
    React.useState<FaceCaptureResult | null>(null);
  const [optimisticFaceEnrolled, setOptimisticFaceEnrolled] =
    React.useState(false);
  const [savingFace, setSavingFace] = React.useState(false);
  const [faceError, setFaceError] = React.useState<string | null>(null);
  const savingFaceRef = React.useRef(false);

  const hasFaceEnrolled =
    optimisticFaceEnrolled ||
    Boolean(profile && hasStudentFaceProfile(profile.uid, profile));

  const handleSaveMissingFace = () => {
    if (!profile || !pendingFace || savingFaceRef.current) return;
    savingFaceRef.current = true;
    setSavingFace(true);
    setFaceError(null);

    const captured = pendingFace;
    const registeredAt = captured.registeredAt ?? Date.now();
    const uid = profile.uid.trim();

    saveLocalEnrolledFace(uid, {
      photoDataUrl: captured.photoDataUrl,
      faceDescriptor:
        captured.faceDescriptor.length === 128 ? captured.faceDescriptor : null,
      confidence: captured.confidence,
      poses: captured.poses,
      neutralBaseline: captured.neutralBaseline,
    });

    // Write complete 5-pose v5 bundle locally FIRST (sync before first await),
    // then sync remote Supabase in the background without blocking Dashboard entry.
    void saveStudentFaceProfile(
      uid,
      {
        photoDataUrl: captured.photoDataUrl,
        referenceFacePhoto: captured.photoDataUrl,
        faceDescriptor:
          captured.faceDescriptor.length === 128
            ? captured.faceDescriptor
            : null,
        confidence: captured.confidence,
        poses: captured.poses,
        neutralBaseline: captured.neutralBaseline,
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
    )
      .then(() => {
        void refreshProfile().catch(() => {});
      })
      .catch(() => {
        // Local/session profile is already saved and unlocks Dashboard immediately
      });

    // Proceed immediately using the saved local profile
    setOptimisticFaceEnrolled(true);
    setPendingFace(null);
    setSavingFace(false);
  };

  const examViews = React.useMemo(() => {
    return dataset.exams.map((exam) => ({
      exam,
      view: getExamAvailabilityView(exam, dataset.attempts, dataset.nowMs),
    }));
  }, [dataset.exams, dataset.attempts, dataset.nowMs]);

  const openOrActiveExams = React.useMemo(
    () =>
      examViews.filter(
        ({ view }) =>
          view.state === "available" ||
          view.state === "in_progress" ||
          view.state === "upcoming"
      ),
    [examViews]
  );

  const availableNowCount = examViews.filter(
    ({ view }) => view.state === "available" || view.state === "in_progress"
  ).length;
  const upcomingCount = examViews.filter(
    ({ view }) => view.state === "upcoming"
  ).length;
  const inProgressEntry = examViews.find(
    ({ view }) => view.state === "in_progress"
  );

  const analytics = React.useMemo(
    () =>
      computeStudentAnalytics({
        assignedExams: dataset.exams,
        attempts: dataset.attempts,
      }),
    [dataset.exams, dataset.attempts]
  );

  const recentFinalized = React.useMemo(
    () => analytics.trendPoints.slice(-2).reverse(),
    [analytics.trendPoints]
  );

  const studentDisplayName = profile?.name?.trim() || "Student";

  return (
    <StudentShell
      title="Student Dashboard"
      subtitle="Online Examination System · Student Portal"
      notifications={dataset.notifications}
    >
      {authLoading || dataset.loading ? (
        <div className="space-y-6">
          <div className="h-36 animate-pulse rounded-3xl bg-slate-200/70 dark:bg-slate-800/60" />
          <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
            <div className="h-80 animate-pulse rounded-3xl bg-slate-200/70 dark:bg-slate-800/60" />
            <div className="h-80 animate-pulse rounded-3xl bg-slate-200/70 dark:bg-slate-800/60" />
          </div>
        </div>
      ) : dataset.error ? (
        <Card className="border-rose-200 dark:border-rose-900/60">
          <CardContent className="py-10 text-center space-y-2">
            <p className="text-sm font-semibold text-rose-700 dark:text-rose-300">
              Unable to load your dashboard data
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {dataset.error}
            </p>
          </CardContent>
        </Card>
      ) : profile && profile.role === "student" && !hasFaceEnrolled ? (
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
              Capture a clear front-facing photo so exam-day facial verification
              can confirm your identity.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {faceError && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-300">
                {faceError}
              </div>
            )}
            <FaceCaptureCard
              userId={profile.uid}
              capturedPreview={pendingFace?.photoDataUrl ?? null}
              onCaptured={(res) => {
                setFaceError(null);
                setPendingFace(res);
              }}
              onReset={() => {
                savingFaceRef.current = false;
                setPendingFace(null);
              }}
              onContinue={pendingFace ? handleSaveMissingFace : undefined}
              continueLabel="Save & Continue"
              continuing={savingFace}
            />
          </CardContent>
        </Card>
      ) : (
        <>
          {/* Personalized Welcome Hero */}
          <section className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-[#0f172a] via-[#1e1b4b] to-[#312e81] px-5 py-6 text-white shadow-lg sm:px-8 sm:py-8">
            <div className="flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 space-y-2.5 max-w-2xl">
                <p className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-200">
                  <ShieldCheck className="h-4 w-4 text-emerald-400" />
                  Verified Student Session
                </p>
                <h2 className="portal-display text-2xl font-bold tracking-tight text-balance sm:text-3xl lg:text-4xl">
                  Welcome Back, {studentDisplayName}
                </h2>
                <p className="text-sm leading-relaxed text-indigo-100/90 sm:text-[15px]">
                  Your academic journey, upcoming examinations, and achievements — all in one place.
                </p>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-xs text-indigo-200/90 tabular-nums">
                  <span>{dataset.exams.length} Assigned</span>
                  <span aria-hidden="true">·</span>
                  <span>{analytics.totalAttempted} Attempted</span>
                  <span aria-hidden="true">·</span>
                  <span>{analytics.finalizedCount} Finalized</span>
                  {analytics.awaitingReviewCount > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-amber-300">
                        {analytics.awaitingReviewCount} Awaiting Review
                      </span>
                    </>
                  )}
                </div>
              </div>

              {analytics.overallRing.percentage !== null && (
                <div className="flex shrink-0 flex-col items-center rounded-2xl bg-white/10 p-4 glass-chrome ring-1 ring-white/20 shadow-[inset_0_1px_0_rgba(255,255,255,0.2)]">
                  <ScoreRingChart
                    percentage={analytics.overallRing.percentage}
                    label="Finalized Avg"
                    tone="emerald"
                    size={122}
                    strokeWidth={11}
                    onDark
                  />
                  <p className="mt-2 text-[11px] text-indigo-100/90 tabular-nums">
                    Across {analytics.overallRing.finalizedCount} finalized{" "}
                    {analytics.overallRing.finalizedCount === 1 ? "exam" : "exams"}
                  </p>
                </div>
              )}
            </div>
          </section>

          {/* Two Primary Signature Feature Cards */}
          <section className="stagger-grid grid grid-cols-1 gap-6 md:grid-cols-2 items-stretch">
            {/* CARD 1 — New Exam Available */}
            <div className="group relative flex min-w-0 flex-col rounded-3xl border border-slate-200/90 bg-white/95 shadow-[inset_0_1px_0_rgba(255,255,255,0.9),0_2px_8px_rgba(15,23,42,0.04),0_14px_34px_-18px_rgba(79,70,229,0.16)] transition-[transform,box-shadow,border-color] duration-200 ease-out [@media(hover:hover)]:hover:-translate-y-0.5 hover:border-indigo-300 hover:shadow-[0_18px_40px_-18px_rgba(79,70,229,0.24)] dark:border-slate-800/90 dark:bg-slate-900/92 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.04),0_14px_36px_-18px_rgba(0,0,0,0.65)] dark:hover:border-indigo-700">
              <div className="overflow-hidden rounded-t-[calc(1.5rem-1px)] bg-gradient-to-r from-[#2563eb] via-[#4f46e5] to-[#7c3aed] px-6 py-5 text-white">
                <div className="flex items-start justify-between gap-4">
                  <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-white/15 ring-1 ring-white/25">
                    <BookOpenCheck className="h-6 w-6" />
                  </div>
                  <div className="text-right tabular-nums">
                    <p className="portal-display text-3xl font-bold leading-none">
                      {availableNowCount}
                    </p>
                    <p className="mt-1 text-[11px] font-medium text-blue-100">
                      {availableNowCount === 1 ? "Exam Open" : "Exams Open"}
                    </p>
                  </div>
                </div>
                <h3 className="portal-display mt-4 text-xl font-bold tracking-tight sm:text-2xl">
                  New Exam Available
                </h3>
                <p className="mt-1.5 text-sm leading-relaxed text-indigo-100">
                  View your available examinations and check their details.
                </p>
              </div>

              <div className="flex flex-1 flex-col justify-between gap-5 p-6">
                {openOrActiveExams.length === 0 ? (
                  <div className="space-y-1.5">
                    <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                      No new examinations are available right now.
                    </p>
                    <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                      New examinations will appear here automatically when your teacher assigns or schedules them.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-medium text-slate-600 dark:text-slate-300 tabular-nums">
                      <span>{availableNowCount} Available Now</span>
                      {upcomingCount > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-amber-700 dark:text-amber-400">
                            {upcomingCount} Upcoming
                          </span>
                        </>
                      )}
                      {inProgressEntry && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-blue-700 dark:text-blue-400">
                            1 In Progress
                          </span>
                        </>
                      )}
                    </div>
                    <div className="divide-y divide-slate-100 dark:divide-slate-800">
                      {openOrActiveExams.slice(0, 2).map(({ exam, view }) => {
                        const teacherName = resolveExamOwnerTeacherName(exam);
                        return (
                          <div
                            key={exam.id}
                            className="flex items-center justify-between gap-3 py-2.5 text-xs"
                          >
                            <div className="min-w-0">
                              <p className="truncate font-semibold text-slate-900 dark:text-white">
                                {exam.title}
                              </p>
                              <p className="truncate text-slate-500 dark:text-slate-400">
                                {exam.subject || "General"}
                                {teacherName ? ` · Teacher: ${teacherName}` : ""} ·{" "}
                                {exam.durationMinutes} min
                              </p>
                            </div>
                            <span className="shrink-0 font-semibold text-indigo-600 dark:text-indigo-400">
                              {view.label}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                <Button
                  asChild
                  size="lg"
                  className="min-h-[48px] w-full"
                >
                  <Link href="/student/exams">
                    View Available Exams
                    <ArrowRight className="h-4 w-4" />
                  </Link>
                </Button>
              </div>
            </div>

            {/* CARD 2 — Grand Previous Record */}
            <div className="group relative flex min-w-0 flex-col rounded-3xl border border-slate-200/90 bg-white/95 shadow-[inset_0_1px_0_rgba(255,255,255,0.9),0_2px_8px_rgba(15,23,42,0.04),0_14px_34px_-18px_rgba(13,148,136,0.16)] transition-[transform,box-shadow,border-color] duration-200 ease-out [@media(hover:hover)]:hover:-translate-y-0.5 hover:border-teal-300 hover:shadow-[0_18px_40px_-18px_rgba(13,148,136,0.24)] dark:border-slate-800/90 dark:bg-slate-900/92 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.04),0_14px_36px_-18px_rgba(0,0,0,0.65)] dark:hover:border-teal-700">
              <div className="overflow-hidden rounded-t-[calc(1.5rem-1px)] bg-gradient-to-r from-[#0d9488] via-[#4f46e5] to-[#2563eb] px-6 py-5 text-white">
                <div className="flex items-start justify-between gap-4">
                  <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-white/15 ring-1 ring-white/25">
                    <BarChart3 className="h-6 w-6" />
                  </div>
                  <div className="text-right tabular-nums">
                    <p className="portal-display text-3xl font-bold leading-none">
                      {analytics.finalizedCount}
                    </p>
                    <p className="mt-1 text-[11px] font-medium text-teal-100">
                      {analytics.finalizedCount === 1
                        ? "Finalized Result"
                        : "Finalized Results"}
                    </p>
                  </div>
                </div>
                <h3 className="portal-display mt-4 text-xl font-bold tracking-tight sm:text-2xl">
                  Grand Previous Record
                </h3>
                <p className="mt-1.5 text-sm leading-relaxed text-teal-50">
                  Explore your examination history, academic progress, and detailed performance reports.
                </p>
              </div>

              <div className="flex flex-1 flex-col justify-between gap-5 p-6">
                <div className="space-y-4">
                  <div className="grid grid-cols-3 gap-3 text-center tabular-nums">
                    <div className="rounded-xl bg-slate-50 px-2 py-2.5 dark:bg-slate-800/60">
                      <p className="text-lg font-bold text-slate-900 dark:text-white">
                        {analytics.totalAttempted}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Attempts
                      </p>
                    </div>
                    <div className="rounded-xl bg-emerald-50 px-2 py-2.5 dark:bg-emerald-950/30">
                      <p className="text-lg font-bold text-emerald-700 dark:text-emerald-300">
                        {analytics.finalizedCount}
                      </p>
                      <p className="text-[11px] text-emerald-700/80 dark:text-emerald-400">
                        Finalized
                      </p>
                    </div>
                    <div className="rounded-xl bg-amber-50 px-2 py-2.5 dark:bg-amber-950/30">
                      <p className="text-lg font-bold text-amber-700 dark:text-amber-300">
                        {analytics.awaitingReviewCount}
                      </p>
                      <p className="text-[11px] text-amber-700/80 dark:text-amber-400">
                        Pending
                      </p>
                    </div>
                  </div>

                  {analytics.recentFinalizedSpark.length >= 2 ? (
                    <div className="space-y-1">
                      <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                        Recent finalized performance trend
                      </p>
                      <MiniTrendSparkline values={analytics.recentFinalizedSpark} />
                    </div>
                  ) : (
                    <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                      {analytics.finalizedCount === 0
                        ? "Previous examination results and interactive charts will appear here once results are finalized and released."
                        : "Complete one more finalized examination to display your trend preview curve."}
                    </p>
                  )}
                </div>

                <Button
                  asChild
                  size="lg"
                  className="min-h-[48px] w-full rounded-xl bg-gradient-to-r from-teal-600 to-indigo-600 text-white hover:from-teal-500 hover:to-indigo-500"
                >
                  <Link href="/student/records">
                    View My Academic Record
                    <ArrowRight className="h-4 w-4" />
                  </Link>
                </Button>
              </div>
            </div>
          </section>

          {/* Compact Resume Banner / Recent Released Results */}
          {(inProgressEntry || recentFinalized.length > 0) && (
            <section className="space-y-3">
              <h3 className="portal-display text-base font-bold text-slate-900 dark:text-white">
                Quick Access
              </h3>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {inProgressEntry && (
                  <Card className="min-w-0 border-blue-200 bg-blue-50/50 dark:border-blue-900/60 dark:bg-blue-950/20">
                    <CardContent className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-blue-700 dark:text-blue-300">
                          Active Attempt Ready
                        </p>
                        <p className="mt-0.5 truncate text-sm font-bold text-slate-900 dark:text-white">
                          {inProgressEntry.exam.title}
                        </p>
                        <p className="text-xs text-slate-600 dark:text-slate-400 flex items-center gap-1 mt-0.5">
                          <Clock className="h-3.5 w-3.5" />
                          Resume where you left off
                        </p>
                      </div>
                      <Button asChild className="min-h-[44px] shrink-0">
                        <Link href={`/student/exam/${inProgressEntry.exam.id}`}>
                          <Play className="h-4 w-4" />
                          Continue Exam
                        </Link>
                      </Button>
                    </CardContent>
                  </Card>
                )}

                {recentFinalized.slice(0, inProgressEntry ? 1 : 2).map((pt) => (
                  <Card key={pt.attemptId} className="min-w-0">
                    <CardContent className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
                          Final Result Released · {formatPktDateTime(pt.timestamp)}
                        </p>
                        <p className="mt-0.5 truncate text-sm font-bold text-slate-900 dark:text-white">
                          {pt.title}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                          {pt.subject} · {pt.percentage}% ({pt.scoreObtained}/{pt.scoreMax} marks)
                        </p>
                      </div>
                      <Button asChild variant="outline" className="min-h-[44px] shrink-0">
                        <Link href={`/student/records/attempts/${pt.attemptId}`}>
                          View Report
                        </Link>
                      </Button>
                    </CardContent>
                  </Card>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </StudentShell>
  );
}
