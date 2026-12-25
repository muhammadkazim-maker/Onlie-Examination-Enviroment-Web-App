"use client";

import * as React from "react";
import Link from "next/link";
import {
  ArrowRight,
  BarChart3,
  BookOpenCheck,
  Clock,
  Play,
  RefreshCw,
  ScanFace,
  ShieldCheck,
  Sun,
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
import {
  DARK_PHOTO_BLOCK_MESSAGE,
  LIGHTING_TIP_TEXT,
  analyzeDataUrlLighting,
} from "@/lib/utils/lighting-check";
import { sanitizeUserError } from "@/lib/utils/safe-error-message";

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

  const handleSaveMissingFace = async () => {
    if (!profile || !pendingFace || savingFaceRef.current) return;
    savingFaceRef.current = true;
    setSavingFace(true);
    setFaceError(null);

    const captured = pendingFace;
    try {
      const lighting = await analyzeDataUrlLighting(captured.photoDataUrl);
      if (lighting.status === "too_dark") {
        setPendingFace(null);
        setFaceError(DARK_PHOTO_BLOCK_MESSAGE);
        savingFaceRef.current = false;
        setSavingFace(false);
        return;
      }
    } catch {
      // Allow continue if lighting canvas check unavailable
    }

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
      subtitle="HES Examination System · Student Portal"
      notifications={dataset.notifications}
      actions={
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={dataset.refreshing || dataset.loading || !profile?.uid}
          onClick={dataset.refresh}
        >
          <RefreshCw
            className={`h-4 w-4 ${dataset.refreshing ? "animate-spin" : ""}`}
          />
          <span className="hidden sm:inline">Refresh</span>
        </Button>
      }
    >
      {authLoading || dataset.loading ? (
        <div className="space-y-6">
          <div className="h-36 animate-pulse rounded-[20px] bg-muted" />
          <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
            <div className="h-80 animate-pulse rounded-[20px] bg-muted" />
            <div className="h-80 animate-pulse rounded-[20px] bg-muted" />
          </div>
        </div>
      ) : dataset.error ? (
        <Card className="border-danger-border">
          <CardContent className="py-10 text-center space-y-2">
            <p className="text-sm font-semibold text-danger-text">
              Unable to load your dashboard data
            </p>
            <p className="text-xs text-muted-foreground">
              {sanitizeUserError(dataset.error, "exam")}
            </p>
          </CardContent>
        </Card>
      ) : profile && profile.role === "student" && !hasFaceEnrolled ? (
        <Card className="mx-auto max-w-lg border-primary/30">
          <CardHeader>
            <Badge variant="warning" className="w-fit">
              Biometric Enrollment Required
            </Badge>
            <CardTitle className="mt-2 flex items-center gap-2">
              <ScanFace className="h-5 w-5 text-primary" />
              Complete Face ID Setup
            </CardTitle>
            <CardDescription>
              Capture a clear front-facing photo so exam-day facial verification
              can confirm your identity.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex w-full max-w-full items-start gap-2.5 overflow-hidden break-words rounded-2xl border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/35 dark:text-amber-200">
              <Sun className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <span className="min-w-0 flex-1 break-words">{LIGHTING_TIP_TEXT}</span>
            </div>
            {faceError && (
              <div className="w-full max-w-full overflow-hidden break-words rounded-2xl border border-danger-border bg-danger-soft p-3 text-xs leading-relaxed text-danger-text">
                {faceError}
              </div>
            )}
            <FaceCaptureCard
              userId={profile.uid}
              capturedPreview={pendingFace?.photoDataUrl ?? null}
              onCaptured={(res) => {
                setFaceError(null);
                void analyzeDataUrlLighting(res.photoDataUrl).then((lighting) => {
                  if (lighting.status === "too_dark") {
                    setPendingFace(null);
                    setFaceError(DARK_PHOTO_BLOCK_MESSAGE);
                    return;
                  }
                  setPendingFace(res);
                });
              }}
              onReset={() => {
                savingFaceRef.current = false;
                setFaceError(null);
                setPendingFace(null);
              }}
              onContinue={pendingFace ? () => void handleSaveMissingFace() : undefined}
              continueLabel="Save & Continue"
              continuing={savingFace}
            />
          </CardContent>
        </Card>
      ) : (
        <>
          {/* Personalized Welcome Hero */}
          <section className="rounded-[20px] border border-white/10 bg-nav px-5 py-6 text-white sm:px-8 sm:py-8">
            <div className="flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 space-y-2.5 max-w-2xl">
                <p className="inline-flex items-center gap-1.5 text-xs font-medium text-nav-foreground">
                  <ShieldCheck className="h-4 w-4 text-accent" />
                  Verified Student Session
                </p>
                <h2 className="portal-display text-2xl font-bold tracking-tight text-balance sm:text-3xl">
                  Welcome back, {studentDisplayName}
                </h2>
                <p className="text-sm leading-relaxed text-nav-foreground">
                  Your upcoming examinations, academic record, and finalized reports in one calm workspace.
                </p>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-xs text-nav-foreground tabular-nums">
                  <span>{dataset.exams.length} Assigned</span>
                  <span aria-hidden="true">·</span>
                  <span>{analytics.totalAttempted} Attempted</span>
                  <span aria-hidden="true">·</span>
                  <span>{analytics.finalizedCount} Finalized</span>
                  {analytics.awaitingReviewCount > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-accent">
                        {analytics.awaitingReviewCount} Awaiting Review
                      </span>
                    </>
                  )}
                </div>
              </div>

              {analytics.overallRing.percentage !== null && (
                <div className="flex shrink-0 flex-col items-center rounded-[14px] border border-white/15 bg-white/5 p-4">
                  <ScoreRingChart
                    percentage={analytics.overallRing.percentage}
                    label="Finalized Avg"
                    tone="emerald"
                    size={122}
                    strokeWidth={11}
                    onDark
                  />
                  <p className="mt-2 text-xs text-nav-foreground tabular-nums">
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
            <div className="group flex min-w-0 flex-col rounded-[20px] border border-border bg-card shadow-[var(--shadow-resting)] transition-[transform,border-color] duration-160 ease-[cubic-bezier(0.22,1,0.36,1)] [@media(hover:hover)]:hover:-translate-y-0.5 hover:border-primary/45">
              <div className="border-b border-border px-6 py-5">
                <div className="flex items-start justify-between gap-4">
                  <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[10px] bg-primary/10 text-primary">
                    <BookOpenCheck className="h-5 w-5" />
                  </div>
                  <div className="text-right tabular-nums">
                    <p className="portal-display text-3xl font-bold leading-none text-foreground">
                      {availableNowCount}
                    </p>
                    <p className="mt-1 text-xs font-medium text-muted-foreground">
                      {availableNowCount === 1 ? "Exam Open" : "Exams Open"}
                    </p>
                  </div>
                </div>
                <h3 className="portal-display mt-4 text-xl font-bold tracking-tight text-foreground">
                  New Exam Available
                </h3>
                <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
                  View your available examinations and check their details.
                </p>
              </div>

              <div className="flex flex-1 flex-col justify-between gap-5 p-6">
                {openOrActiveExams.length === 0 ? (
                  <div className="space-y-1.5">
                    <p className="text-sm font-semibold text-foreground">
                      No new examinations are available right now.
                    </p>
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      New examinations will appear here automatically when your teacher assigns or schedules them.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-medium text-muted-foreground tabular-nums">
                      <span>{availableNowCount} Available Now</span>
                      {upcomingCount > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-warning-text">
                            {upcomingCount} Upcoming
                          </span>
                        </>
                      )}
                      {inProgressEntry && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-info-text">
                            1 In Progress
                          </span>
                        </>
                      )}
                    </div>
                    <div className="divide-y divide-border">
                      {openOrActiveExams.slice(0, 2).map(({ exam, view }) => {
                        const teacherName = resolveExamOwnerTeacherName(exam);
                        return (
                          <div
                            key={exam.id}
                            className="flex items-center justify-between gap-3 py-2.5 text-xs"
                          >
                            <div className="min-w-0">
                              <p className="truncate font-semibold text-foreground">
                                {exam.title}
                              </p>
                              <p className="truncate text-muted-foreground">
                                {exam.subject || "General"}
                                {teacherName ? ` · Teacher: ${teacherName}` : ""} ·{" "}
                                {exam.durationMinutes} min
                              </p>
                            </div>
                            <span className="shrink-0 font-semibold text-primary">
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
            <div className="group flex min-w-0 flex-col rounded-[20px] border border-border bg-card shadow-[var(--shadow-resting)] transition-[transform,border-color] duration-160 ease-[cubic-bezier(0.22,1,0.36,1)] [@media(hover:hover)]:hover:-translate-y-0.5 hover:border-primary/45">
              <div className="border-b border-border px-6 py-5">
                <div className="flex items-start justify-between gap-4">
                  <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[10px] bg-accent/15 text-warning-text">
                    <BarChart3 className="h-5 w-5" />
                  </div>
                  <div className="text-right tabular-nums">
                    <p className="portal-display text-3xl font-bold leading-none text-foreground">
                      {analytics.finalizedCount}
                    </p>
                    <p className="mt-1 text-xs font-medium text-muted-foreground">
                      {analytics.finalizedCount === 1
                        ? "Finalized Result"
                        : "Finalized Results"}
                    </p>
                  </div>
                </div>
                <h3 className="portal-display mt-4 text-xl font-bold tracking-tight text-foreground">
                  Grand Previous Record
                </h3>
                <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
                  Explore your examination history, academic progress, and detailed performance reports.
                </p>
              </div>

              <div className="flex flex-1 flex-col justify-between gap-5 p-6">
                <div className="space-y-4">
                  <div className="grid grid-cols-3 gap-3 text-center tabular-nums">
                    <div className="rounded-[10px] border border-border bg-muted px-2 py-2.5">
                      <p className="text-lg font-bold text-foreground">
                        {analytics.totalAttempted}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        Attempts
                      </p>
                    </div>
                    <div className="rounded-[10px] border border-success-border bg-success-soft px-2 py-2.5">
                      <p className="text-lg font-bold text-success-text">
                        {analytics.finalizedCount}
                      </p>
                      <p className="text-xs text-success-text">
                        Finalized
                      </p>
                    </div>
                    <div className="rounded-[10px] border border-warning-border bg-warning-soft px-2 py-2.5">
                      <p className="text-lg font-bold text-warning-text">
                        {analytics.awaitingReviewCount}
                      </p>
                      <p className="text-xs text-warning-text">
                        Pending
                      </p>
                    </div>
                  </div>

                  {analytics.recentFinalizedSpark.length >= 2 ? (
                    <div className="space-y-1">
                      <p className="text-xs font-medium text-muted-foreground">
                        Recent finalized performance trend
                      </p>
                      <MiniTrendSparkline values={analytics.recentFinalizedSpark} />
                    </div>
                  ) : (
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      {analytics.finalizedCount === 0
                        ? "Previous examination results and interactive charts will appear here once results are finalized and released."
                        : "Complete one more finalized examination to display your trend preview curve."}
                    </p>
                  )}
                </div>

                <Button
                  asChild
                  variant="outline"
                  size="lg"
                  className="min-h-[48px] w-full"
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
              <h3 className="portal-display text-base font-bold text-foreground">
                Quick Access
              </h3>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {inProgressEntry && (
                  <Card className="min-w-0 border-info-border bg-info-soft">
                    <CardContent className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-info-text">
                          Active Attempt Ready
                        </p>
                        <p className="mt-0.5 truncate text-sm font-bold text-foreground">
                          {inProgressEntry.exam.title}
                        </p>
                        <p className="text-xs text-muted-foreground flex items-center gap-1 mt-0.5">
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
                        <p className="text-xs font-medium text-success-text">
                          Final Result Released · {formatPktDateTime(pt.timestamp)}
                        </p>
                        <p className="mt-0.5 truncate text-sm font-bold text-foreground">
                          {pt.title}
                        </p>
                        <p className="text-xs text-muted-foreground tabular-nums">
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
