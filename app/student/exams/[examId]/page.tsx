"use client";

import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Calendar,
  CheckCircle2,
  Clock,
  FileText,
  Loader2,
  Play,
  RotateCcw,
  ShieldCheck,
} from "lucide-react";
import { useAuth } from "@/components/providers/auth-provider";
import { StudentShell } from "@/components/student/student-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  getExamAvailabilityView,
  isExamEligibleForStudent,
} from "@/lib/academic-analytics";
import { useStudentPortalData } from "@/lib/student-portal-data";
import { formatDateTime } from "@/lib/utils";

export default function StudentExamDetailsPage() {
  const params = useParams<{ examId: string }>();
  const router = useRouter();
  const examId = params.examId;
  const { profile, isConfigured } = useAuth();
  const dataset = useStudentPortalData(profile?.uid, isConfigured, profile?.classId);
  const [readyChecked, setReadyChecked] = React.useState(false);

  const exam = React.useMemo(
    () => dataset.exams.find((e) => e.id === examId) ?? null,
    [dataset.exams, examId]
  );

  const isEligible = Boolean(
    exam &&
      profile?.uid &&
      isExamEligibleForStudent(exam, profile.uid, dataset.studentClassIds)
  );

  const view = React.useMemo(() => {
    if (!exam) return null;
    return getExamAvailabilityView(exam, dataset.attempts, dataset.nowMs);
  }, [exam, dataset.attempts, dataset.nowMs]);

  const instructionsList = React.useMemo(() => {
    if (!exam) return [];
    const custom =
      exam.instructions && exam.instructions.length > 0
        ? exam.instructions
        : exam.sourcePdfMeta?.instructions && exam.sourcePdfMeta.instructions.length > 0
          ? exam.sourcePdfMeta.instructions
          : [];
    const baseline = [
      exam.writtenCount > 0 && exam.mcqCount > 0
        ? `This examination runs in two ordered phases: Phase 1 (${exam.mcqCount} MCQs) followed by Phase 2 (${exam.writtenCount} Written Questions).`
        : exam.writtenCount > 0
          ? `This examination contains ${exam.writtenCount} written-response questions.`
          : `This examination contains ${exam.mcqCount} multiple-choice questions.`,
      exam.writtenCount > 0
        ? "Objective questions are checked automatically on submission; final examination results are released after teacher review of written responses."
        : "Your answers are evaluated automatically after final submission per the school's release policy.",
      "Keep your camera, microphone, and exam window active throughout the session. Answers save automatically.",
      view?.canRetake
        ? "Retakes are explicitly enabled for this examination."
        : "Only one attempt is permitted for this examination.",
    ];
    return [...custom, ...baseline];
  }, [exam, view?.canRetake]);

  const canLaunchExam = Boolean(
    exam &&
      view &&
      (view.eligibility.canStart ||
        view.eligibility.canContinue ||
        view.eligibility.canRetake)
  );

  return (
    <StudentShell
      title={exam?.title || "Examination Details"}
      subtitle={exam ? `${exam.subject || "General"} · Pre-Exam Briefing` : "Examination Details"}
      breadcrumbs={[
        { label: "Dashboard", href: "/student" },
        { label: "New Exam Available", href: "/student/exams" },
        { label: exam?.title || "Details" },
      ]}
      notifications={dataset.notifications}
    >
      {dataset.loading ? (
        <div className="flex items-center justify-center py-24">
          <Loader2 className="h-8 w-8 animate-spin text-indigo-600" />
        </div>
      ) : !exam || !isEligible || !view ? (
        <Card className="mx-auto max-w-lg text-center">
          <CardContent className="space-y-4 py-12">
            <AlertCircle className="mx-auto h-10 w-10 text-rose-500" />
            <div className="space-y-1">
              <p className="text-base font-bold text-slate-900 dark:text-white">
                Examination unavailable
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                This examination is either unpublished, not assigned to your account, or no longer exists.
              </p>
            </div>
            <Button asChild variant="outline" className="min-h-[44px]">
              <Link href="/student/exams">
                <ArrowLeft className="h-4 w-4" />
                Back to Available Exams
              </Link>
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          {/* Left: Details & Instructions */}
          <div className="space-y-5 lg:col-span-2">
            <Card className="min-w-0">
              <div className="overflow-hidden rounded-t-[calc(1rem-1px)] bg-gradient-to-r from-[#0f172a] via-[#1e1b4b] to-[#312e81] px-6 py-6 text-white">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-indigo-200">
                    {exam.subject || "General"}
                  </span>
                  <Badge
                    variant={
                      view.state === "completed"
                        ? "success"
                        : view.state === "upcoming" || view.state === "result_pending"
                          ? "warning"
                          : "default"
                    }
                  >
                    {view.label}
                  </Badge>
                </div>
                <h2 className="portal-display mt-2 text-2xl font-bold tracking-tight break-words sm:text-3xl">
                  {exam.title}
                </h2>
                {exam.syllabus && (
                  <p className="mt-2 text-sm leading-relaxed text-indigo-100/90">
                    {exam.syllabus}
                  </p>
                )}
              </div>

              <CardContent className="grid grid-cols-2 gap-4 p-6 sm:grid-cols-4 tabular-nums">
                <div>
                  <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    Duration
                  </p>
                  <p className="mt-1 flex items-center gap-1.5 text-base font-bold text-slate-900 dark:text-white">
                    <Clock className="h-4 w-4 text-indigo-500" />
                    {exam.durationMinutes} min
                  </p>
                </div>
                <div>
                  <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    Questions
                  </p>
                  <p className="mt-1 flex items-center gap-1.5 text-base font-bold text-slate-900 dark:text-white">
                    <FileText className="h-4 w-4 text-blue-500" />
                    {exam.questions.length}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    Total Marks
                  </p>
                  <p className="mt-1 text-base font-bold text-slate-900 dark:text-white">
                    {exam.totalMarks}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    Passing Score
                  </p>
                  <p className="mt-1 text-base font-bold text-slate-900 dark:text-white">
                    {exam.passingScoreVisible === false
                      ? "Private"
                      : `${exam.passingScorePercent}%`}
                  </p>
                </div>
              </CardContent>
            </Card>

            {/* Phase Structure & Schedule */}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Examination Format & Schedule</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {exam.mcqCount > 0 && (
                    <div className="rounded-xl bg-indigo-50/70 p-3.5 dark:bg-indigo-950/30">
                      <p className="text-xs font-semibold text-indigo-700 dark:text-indigo-300">
                        Phase 1 · Multiple Choice
                      </p>
                      <p className="mt-1 text-sm font-bold text-slate-900 dark:text-white tabular-nums">
                        {exam.mcqCount} {exam.mcqCount === 1 ? "Question" : "Questions"}
                      </p>
                      <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
                        Auto-checked on submission
                      </p>
                    </div>
                  )}
                  {exam.writtenCount > 0 && (
                    <div className="rounded-xl bg-teal-50/70 p-3.5 dark:bg-teal-950/30">
                      <p className="text-xs font-semibold text-teal-700 dark:text-teal-300">
                        {exam.mcqCount > 0 ? "Phase 2 · Written Responses" : "Written Responses"}
                      </p>
                      <p className="mt-1 text-sm font-bold text-slate-900 dark:text-white tabular-nums">
                        {exam.writtenCount} {exam.writtenCount === 1 ? "Question" : "Questions"}
                      </p>
                      <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
                        Reviewed and graded by teacher
                      </p>
                    </div>
                  )}
                </div>

                {(view.scheduledStartMs !== null || view.scheduledEndMs !== null) && (
                  <div className="flex flex-wrap items-center gap-4 pt-2 text-xs text-slate-600 dark:text-slate-300 tabular-nums">
                    {view.scheduledStartMs !== null && (
                      <span className="inline-flex items-center gap-1.5">
                        <Calendar className="h-3.5 w-3.5 text-slate-400" />
                        Opens: {formatDateTime(view.scheduledStartMs)}
                      </span>
                    )}
                    {view.scheduledEndMs !== null && (
                      <span className="inline-flex items-center gap-1.5">
                        <Calendar className="h-3.5 w-3.5 text-slate-400" />
                        Closes: {formatDateTime(view.scheduledEndMs)}
                      </span>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Instructions */}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <ShieldCheck className="h-4 w-4 text-emerald-600" />
                  Instructions & Security Notice
                </CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="space-y-2.5 text-sm text-slate-600 dark:text-slate-300">
                  {instructionsList.map((line, i) => (
                    <li key={i} className="flex items-start gap-2.5">
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-indigo-500" />
                      <span>{line}</span>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          </div>

          {/* Right: Ready Confirmation & Single Action */}
          <div className="space-y-4">
            <Card className="sticky top-20">
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Attempt & Action</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="rounded-xl bg-slate-50 p-3.5 text-xs space-y-2 dark:bg-slate-800/60">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500 dark:text-slate-400">Exam Status</span>
                    <span className="font-semibold text-slate-900 dark:text-white">{view.label}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500 dark:text-slate-400">Attempt Policy</span>
                    <span className="font-semibold text-slate-900 dark:text-white text-right">
                      {view.eligibility.policy.shortBadge}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500 dark:text-slate-400">Your Attempts</span>
                    <span
                      className={`font-semibold text-right ${
                        view.eligibility.attemptsExhausted
                          ? "text-rose-600 dark:text-rose-400"
                          : "text-indigo-700 dark:text-indigo-300"
                      }`}
                    >
                      {view.eligibility.attemptBadgeText}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500 dark:text-slate-400">Answer Review</span>
                    <span className="font-semibold text-slate-900 dark:text-white">
                      Score Summary (Keys Hidden)
                    </span>
                  </div>
                </div>

                {view.state === "upcoming" && view.scheduledStartMs && (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
                    This examination opens at {formatDateTime(view.scheduledStartMs)}. You cannot start early.
                  </div>
                )}

                {view.eligibility.state === "closed" && (
                  <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-medium text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-200">
                    {view.scheduledEndMs
                      ? `This examination closed at ${formatDateTime(view.scheduledEndMs)} and is no longer accepting submissions.`
                      : "This examination window has closed and is no longer accepting submissions."}
                  </div>
                )}

                {view.eligibility.attemptsExhausted && (
                  <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-medium text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-200">
                    Maximum attempts reached ({view.eligibility.usedAttempts} of{" "}
                    {view.eligibility.maxAttempts}). No further retakes are available.
                  </div>
                )}

                {view.eligibility.latestCompletedAttempt &&
                  view.eligibility.state !== "in_progress" && (
                    <Button asChild variant={canLaunchExam ? "outline" : "default"} className="min-h-[46px] w-full">
                      <Link
                        href={`/student/records/attempts/${view.eligibility.latestCompletedAttempt.id}`}
                      >
                        {view.canRetake
                          ? "View Last Report"
                          : view.state === "completed"
                            ? "View Final Report"
                            : "View Submission"}
                        <ArrowRight className="h-4 w-4" />
                      </Link>
                    </Button>
                  )}

                {canLaunchExam && (
                  <div className="space-y-3">
                    {view.state !== "in_progress" && (
                      <label className="flex min-h-[44px] items-start gap-2.5 rounded-xl border border-slate-200 p-3 text-xs text-slate-700 cursor-pointer dark:border-slate-700 dark:text-slate-300">
                        <input
                          type="checkbox"
                          checked={readyChecked}
                          onChange={(e) => setReadyChecked(e.target.checked)}
                          className="mt-0.5 h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                        />
                        <span>
                          I have read the instructions and am ready to begin this proctored examination.
                        </span>
                      </label>
                    )}

                    <Button
                      type="button"
                      size="lg"
                      className="min-h-[48px] w-full"
                      disabled={view.state !== "in_progress" && !readyChecked}
                      onClick={() => {
                        const isRetake = view.eligibility.canRetake;
                        router.push(
                          isRetake
                            ? `/student/exam/${exam.id}?retake=1`
                            : `/student/exam/${exam.id}`
                        );
                      }}
                    >
                      {view.eligibility.canContinue ? (
                        <>
                          <Play className="h-4 w-4" />
                          Continue Exam
                        </>
                      ) : view.eligibility.canRetake ? (
                        <>
                          <RotateCcw className="h-4 w-4" />
                          {view.eligibility.maxAttempts === null
                            ? "Retake Exam (Unlimited Left)"
                            : `Retake Exam (${view.eligibility.remainingAttempts} ${view.eligibility.remainingAttempts === 1 ? "Retake" : "Retakes"} Left)`}
                        </>
                      ) : (
                        <>
                          <Play className="h-4 w-4" />
                          Start Exam
                        </>
                      )}
                    </Button>
                  </div>
                )}

                <Button asChild variant="outline" className="min-h-[44px] w-full">
                  <Link href="/student/exams">
                    <ArrowLeft className="h-4 w-4" />
                    Back to Exams
                  </Link>
                </Button>
              </CardContent>
            </Card>
          </div>
        </div>
      )}
    </StudentShell>
  );
}
