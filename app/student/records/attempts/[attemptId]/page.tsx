"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  Loader2,
  Lock,
  MessageSquare,
  Printer,
  XCircle,
} from "lucide-react";
import { ScoreRingChart } from "@/components/analytics/academic-charts";
import { useAuth } from "@/components/providers/auth-provider";
import { StudentShell } from "@/components/student/student-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  canStudentReviewAnswers,
  getStudentHistoryStatus,
  isAttemptFinalized,
  toEpochMs,
} from "@/lib/academic-analytics";
import {
  evaluateAttempt,
  isMcqSelectionCorrect,
  resolveSelectedOptionId,
} from "@/lib/exam-grading";
import {
  enforceTwoPhaseOnSavedOrder,
  resolveDisplayedOptionIndices,
} from "@/lib/mcq-randomizer";
import { useStudentPortalData } from "@/lib/student-portal-data";
import { formatDateTime } from "@/lib/utils";
import type { PortalQuestion } from "@/types/teacher-portal";

export default function StudentAttemptReportPage() {
  const params = useParams<{ attemptId: string }>();
  const attemptId = params.attemptId;
  const { profile, isConfigured } = useAuth();
  const dataset = useStudentPortalData(profile?.uid, isConfigured);

  // Strict ownership guarantee: useStudentPortalData only ever contains profile.uid's own attempts!
  const attempt = React.useMemo(
    () =>
      dataset.attempts.find(
        (a) => a.id === attemptId && a.studentId === profile?.uid
      ) ?? null,
    [dataset.attempts, attemptId, profile?.uid]
  );

  const exam = React.useMemo(
    () =>
      attempt
        ? dataset.exams.find((e) => e.id === attempt.examId) ?? null
        : null,
    [dataset.exams, attempt]
  );

  const summary = React.useMemo(() => {
    if (!attempt || !exam) return null;
    return evaluateAttempt({
      questions: exam.questions,
      answersByOptionId: attempt.answersByOptionId,
      answersByIndex: attempt.answers,
      writtenAnswers: attempt.writtenAnswers,
      writtenGrades: attempt.writtenGrades,
      passingScorePercent: exam.passingScorePercent,
      isExplicitlyFinalized: attempt.gradingStatus === "finalized",
      releasePolicy: exam.resultReleasePolicy,
    });
  }, [attempt, exam]);

  const finalized = Boolean(attempt && isAttemptFinalized(attempt));
  const reviewUnlocked = Boolean(
    exam && attempt && canStudentReviewAnswers(exam, attempt)
  );
  const statusMeta = attempt ? getStudentHistoryStatus(attempt, exam) : null;

  const orderedQuestions = React.useMemo<PortalQuestion[]>(() => {
    if (!exam || !attempt) return [];
    const byId = new Map(exam.questions.map((q) => [q.id, q]));
    const safeOrder = enforceTwoPhaseOnSavedOrder(
      exam.questions,
      attempt.questionOrder
    );
    const out: PortalQuestion[] = [];
    for (const qId of safeOrder) {
      const q = byId.get(qId);
      if (q) out.push(q);
    }
    return out.length > 0 ? out : exam.questions;
  }, [exam, attempt]);

  const phase1Mcqs = React.useMemo(
    () => orderedQuestions.filter((q) => q.type !== "written"),
    [orderedQuestions]
  );
  const phase2Written = React.useMemo(
    () => orderedQuestions.filter((q) => q.type === "written"),
    [orderedQuestions]
  );

  const releasedFeedbackItems = React.useMemo(() => {
    if (!finalized || !attempt || !exam) return [];
    return phase2Written
      .map((q, idx) => {
        const grade = attempt.writtenGrades?.[q.id];
        if (!grade || !grade.feedback?.trim()) return null;
        return {
          questionId: q.id,
          label: `Q${phase1Mcqs.length + idx + 1}`,
          feedback: grade.feedback.trim(),
        };
      })
      .filter((x): x is { questionId: string; label: string; feedback: string } => Boolean(x));
  }, [finalized, attempt, exam, phase2Written, phase1Mcqs.length]);

  const hasWritten = (exam?.writtenCount ?? 0) > 0 || (attempt?.writtenMaxMarks ?? 0) > 0;
  const submittedMs = attempt
    ? toEpochMs(attempt.submittedAt ?? attempt.finalizedAt ?? attempt.startedAt)
    : null;

  // Ring value & label strictly obey Provisional vs Finalized rules
  const ringPct =
    finalized && typeof attempt?.finalPercentage === "number"
      ? attempt.finalPercentage
      : !finalized && attempt && attempt.mcqMaxMarks > 0
        ? attempt.mcqPercentage
        : null;
  const ringLabel = finalized
    ? "Final Examination Percentage"
    : ringPct !== null
      ? "MCQ Percentage (Provisional)"
      : "Score Unavailable";
  const ringTone = finalized
    ? attempt?.finalPassed === false
      ? "rose"
      : "emerald"
    : ringPct !== null
      ? "indigo"
      : "amber";

  return (
    <StudentShell
      title={exam?.title || attempt?.examTitle || "Examination Report"}
      subtitle="Individual Academic Report · Private Student View"
      breadcrumbs={[
        { label: "Dashboard", href: "/student" },
        { label: "Grand Previous Record", href: "/student/records" },
        { label: "Examination Report" },
      ]}
      actions={
        attempt ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => window.print()}
            className="min-h-[40px]"
          >
            <Printer className="h-4 w-4" />
            Print / Save PDF Report
          </Button>
        ) : undefined
      }
      notifications={dataset.notifications}
      hasLocalDemoData={dataset.hasLocalDemoData}
    >
      {dataset.loading ? (
        <div className="flex items-center justify-center py-24">
          <Loader2 className="h-8 w-8 animate-spin text-indigo-600" />
        </div>
      ) : !attempt ? (
        <Card className="mx-auto max-w-lg text-center">
          <CardContent className="space-y-4 py-12">
            <AlertCircle className="mx-auto h-10 w-10 text-rose-500" />
            <div className="space-y-1">
              <p className="text-base font-bold text-slate-900 dark:text-white">
                Report unavailable or unauthorized
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                You can only view examination reports belonging to your own authenticated student account.
              </p>
            </div>
            <Button asChild variant="outline" className="min-h-[44px]">
              <Link href="/student/records">
                <ArrowLeft className="h-4 w-4" />
                Back to Grand Previous Record
              </Link>
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="report-printable space-y-6">
          {/* Report Header Card */}
          <Card className="overflow-hidden report-page-break">
            <div className="bg-gradient-to-r from-[#0f172a] via-[#1e1b4b] to-[#312e81] px-6 py-6 text-white">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1.5 min-w-0">
                  <p className="text-xs font-medium text-indigo-200">
                    {exam?.subject || "General"}
                    {submittedMs ? ` · ${formatDateTime(submittedMs)}` : ""}
                  </p>
                  <h2 className="portal-display text-2xl font-bold tracking-tight break-words">
                    {exam?.title || attempt.examTitle || "Examination Report"}
                  </h2>
                  <p className="text-xs text-indigo-100/90">
                    Student: <strong className="text-white">{profile?.name || attempt.studentName || "Student"}</strong>
                    {attempt.finalizedAt && finalized
                      ? ` · Finalized ${formatDateTime(attempt.finalizedAt)}`
                      : ""}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={finalized ? "success" : "warning"}>
                    {statusMeta?.label || (finalized ? "Final Result Released" : "Pending")}
                  </Badge>
                  {finalized && typeof attempt.finalPassed === "boolean" && (
                    <Badge variant={attempt.finalPassed ? "success" : "destructive"}>
                      {attempt.finalPassed ? "Passed" : "Not Passed"}
                    </Badge>
                  )}
                </div>
              </div>
            </div>

            <CardContent className="flex flex-col items-center justify-between gap-6 p-6 md:flex-row">
              <div className="flex flex-col items-center shrink-0">
                <ScoreRingChart
                  percentage={ringPct}
                  label={ringLabel}
                  tone={ringTone}
                  size={184}
                  strokeWidth={15}
                />
              </div>

              <div className="flex-1 w-full space-y-4">
                {/* Explicit Two-Stage Mixed Exam Banner */}
                {!finalized && hasWritten ? (
                  <div className="rounded-2xl border border-amber-200 bg-amber-50/80 p-4 space-y-3 dark:border-amber-900/60 dark:bg-amber-950/30">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 tabular-nums">
                      <div className="rounded-xl bg-white p-3 dark:bg-slate-900">
                        <p className="text-[11px] font-medium text-slate-500">MCQ Result</p>
                        <p className="mt-0.5 text-lg font-bold text-indigo-700 dark:text-indigo-400">
                          {attempt.mcqMaxMarks > 0
                            ? `${attempt.mcqScore} / ${attempt.mcqMaxMarks}`
                            : "—"}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          {attempt.mcqMaxMarks > 0
                            ? `${Math.round(attempt.mcqPercentage)}% MCQ score`
                            : "No MCQs"}
                        </p>
                      </div>
                      <div className="rounded-xl bg-white p-3 dark:bg-slate-900">
                        <p className="text-[11px] font-medium text-slate-500">Written Responses</p>
                        <p className="mt-0.5 text-sm font-bold text-amber-700 dark:text-amber-400">
                          Awaiting Teacher Review
                        </p>
                      </div>
                      <div className="rounded-xl bg-white p-3 dark:bg-slate-900">
                        <p className="text-[11px] font-medium text-slate-500">
                          Final Examination Result
                        </p>
                        <p className="mt-0.5 text-sm font-bold text-amber-700 dark:text-amber-400">
                          Pending
                        </p>
                      </div>
                    </div>
                    <p className="text-xs leading-relaxed text-amber-900 dark:text-amber-200">
                      Your objective questions have been checked automatically. Your final result will be available after your written responses have been reviewed by your teacher.
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 tabular-nums">
                    <div className="rounded-xl bg-slate-50 p-3.5 dark:bg-slate-800/60">
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Total Final Marks
                      </p>
                      <p className="mt-1 text-xl font-bold text-slate-900 dark:text-white">
                        {finalized && attempt.finalScore !== null
                          ? `${attempt.finalScore} / ${(attempt.mcqMaxMarks || 0) + (attempt.writtenMaxMarks || 0)}`
                          : "Pending"}
                      </p>
                    </div>
                    <div className="rounded-xl bg-slate-50 p-3.5 dark:bg-slate-800/60">
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Passing Threshold
                      </p>
                      <p className="mt-1 text-xl font-bold text-slate-900 dark:text-white">
                        {exam?.passingScoreVisible === false
                          ? "Private"
                          : `${exam?.passingScorePercent ?? 50}%`}
                      </p>
                    </div>
                    <div className="rounded-xl bg-slate-50 p-3.5 dark:bg-slate-800/60 col-span-2 sm:col-span-1">
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Outcome
                      </p>
                      <p
                        className={`mt-1 text-xl font-bold ${
                          !finalized
                            ? "text-amber-600 dark:text-amber-400"
                            : attempt.finalPassed
                              ? "text-emerald-600 dark:text-emerald-400"
                              : "text-rose-600 dark:text-rose-400"
                        }`}
                      >
                        {!finalized
                          ? "Pending"
                          : attempt.finalPassed
                            ? "Passed"
                            : "Not Passed"}
                      </p>
                    </div>
                  </div>
                )}

                <div className="print-hide flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-[44px] sm:hidden"
                    onClick={() => window.print()}
                  >
                    <Printer className="h-4 w-4" />
                    Print / Save PDF
                  </Button>
                  <Button asChild variant="outline" className="min-h-[44px]">
                    <Link href="/student/records">
                      <ArrowLeft className="h-4 w-4" />
                      Back to Grand Previous Record
                    </Link>
                  </Button>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Detailed Score Breakdown Cards */}
          {summary && (
            <section className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6 tabular-nums report-page-break">
              <BreakdownCard
                label="Correct MCQs"
                value={String(summary.mcqCorrectCount)}
                tone="emerald"
              />
              <BreakdownCard
                label="Incorrect MCQs"
                value={String(summary.mcqIncorrectCount)}
                tone="rose"
              />
              <BreakdownCard
                label="Unanswered MCQs"
                value={String(summary.unansweredMcqCount ?? 0)}
                tone="slate"
              />
              <BreakdownCard
                label="MCQ Marks"
                value={
                  summary.mcqMaxMarks > 0
                    ? `${summary.mcqScore}/${summary.mcqMaxMarks}`
                    : "—"
                }
                tone="indigo"
              />
              <BreakdownCard
                label="Written Marks"
                value={
                  summary.writtenMaxMarks === 0
                    ? "—"
                    : finalized
                      ? `${summary.writtenMarksAwarded}/${summary.writtenMaxMarks}`
                      : "Pending Review"
                }
                tone={summary.writtenMaxMarks > 0 && !finalized ? "amber" : "teal"}
              />
              <BreakdownCard
                label="Written Status"
                value={
                  summary.writtenMaxMarks === 0
                    ? "N/A"
                    : finalized
                      ? "Graded"
                      : "Awaiting Review"
                }
                tone={finalized || summary.writtenMaxMarks === 0 ? "emerald" : "amber"}
              />
            </section>
          )}

          {/* Authorized Teacher Feedback (Released only) */}
          {releasedFeedbackItems.length > 0 && (
            <Card className="report-page-break">
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <MessageSquare className="h-4 w-4 text-indigo-600" />
                  Teacher Feedback
                </CardTitle>
                <CardDescription className="text-xs">
                  Authorized comments released with your final result
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {releasedFeedbackItems.map((item) => (
                  <div
                    key={item.questionId}
                    className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 text-sm dark:border-slate-800 dark:bg-slate-900/50"
                  >
                    <p className="text-xs font-semibold text-indigo-600 dark:text-indigo-400">
                      {item.label}
                    </p>
                    <p className="mt-1 text-slate-700 dark:text-slate-200 whitespace-pre-wrap">
                      {item.feedback}
                    </p>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          {/* Policy-Gated Question-by-Question Review */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                {reviewUnlocked ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                ) : (
                  <Lock className="h-4 w-4 text-amber-600" />
                )}
                Question-by-Question Review
              </CardTitle>
              <CardDescription className="text-xs">
                {reviewUnlocked
                  ? "Your submitted responses, released grading, and question breakdown."
                  : exam?.answerReviewPolicy === "scores_only"
                    ? "Detailed answer review is disabled by your school's examination policy."
                    : "Answer review unlocks automatically once your final examination result is released."}
              </CardDescription>
            </CardHeader>

            <CardContent>
              {!reviewUnlocked ? (
                <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/70 px-6 py-10 text-center dark:border-slate-800 dark:bg-slate-900/40">
                  <Clock className="mb-3 h-8 w-8 text-amber-500" />
                  <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                    {exam?.answerReviewPolicy === "scores_only"
                      ? "Scores-only report policy"
                      : "Waiting for final result release"}
                  </p>
                  <p className="mt-1 max-w-md text-xs text-slate-500 dark:text-slate-400">
                    {exam?.answerReviewPolicy === "scores_only"
                      ? "Only released summary scores are shown for this examination."
                      : "To protect examination integrity, correct answers and full question review are withheld until final grading is released."}
                  </p>
                </div>
              ) : (
                <div className="space-y-6">
                  {phase1Mcqs.length > 0 && (
                    <div className="space-y-3">
                      <h3 className="portal-display text-sm font-bold text-slate-900 dark:text-white">
                        Phase 1 · Multiple-Choice Questions ({phase1Mcqs.length})
                      </h3>
                      {phase1Mcqs.map((q, idx) => {
                        const selectedId = resolveSelectedOptionId(
                          q,
                          attempt.answersByOptionId,
                          attempt.answers
                        );
                        const isCorrect = isMcqSelectionCorrect(q, selectedId);
                        const isUnanswered = !selectedId;
                        const displayedIndices = resolveDisplayedOptionIndices(
                          q,
                          attempt.optionOrderByQuestionId,
                          attempt.optionOrders
                        );
                        const maxMarks = q.marks ?? 1;

                        return (
                          <div
                            key={q.id}
                            className="report-page-break rounded-2xl border border-slate-200 p-4 space-y-3 dark:border-slate-800"
                          >
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <p className="text-sm font-semibold text-slate-900 dark:text-white flex-1 min-w-0 break-words">
                                <span className="text-slate-500 mr-1.5">Q{idx + 1}.</span>
                                {q.text}
                              </p>
                              <div className="flex items-center gap-2 shrink-0">
                                <Badge
                                  variant={
                                    isUnanswered
                                      ? "secondary"
                                      : isCorrect
                                        ? "success"
                                        : "destructive"
                                  }
                                >
                                  {isUnanswered ? (
                                    "Unanswered"
                                  ) : isCorrect ? (
                                    <>
                                      <CheckCircle2 className="h-3 w-3" /> Correct
                                    </>
                                  ) : (
                                    <>
                                      <XCircle className="h-3 w-3" /> Incorrect
                                    </>
                                  )}
                                </Badge>
                                <span className="text-xs font-bold text-slate-700 dark:text-slate-300 tabular-nums">
                                  {isCorrect ? maxMarks : 0}/{maxMarks}
                                </span>
                              </div>
                            </div>

                            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                              {displayedIndices.map((origIdx, dispIdx) => {
                                const opt = q.optionObjects[origIdx];
                                if (!opt) return null;
                                const letter = String.fromCharCode(65 + dispIdx);
                                const isSelected = opt.id === selectedId;
                                const isKey =
                                  opt.id === q.correctOptionId ||
                                  origIdx === q.correctOptionIndex;

                                const cls = isKey
                                  ? "border-emerald-400 bg-emerald-50 text-emerald-900 dark:border-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-200"
                                  : isSelected && !isCorrect
                                    ? "border-rose-400 bg-rose-50 text-rose-900 dark:border-rose-700 dark:bg-rose-950/40 dark:text-rose-200"
                                    : "border-slate-200 bg-slate-50/60 text-slate-700 dark:border-slate-800 dark:bg-slate-900/40 dark:text-slate-300";

                                return (
                                  <div
                                    key={opt.id}
                                    className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-xs ${cls}`}
                                  >
                                    <span className="font-bold shrink-0">{letter}.</span>
                                    <span className="flex-1 break-words">{opt.text}</span>
                                    {isSelected && (
                                      <span className="shrink-0 font-semibold">(Your answer)</span>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {phase2Written.length > 0 && (
                    <div className="space-y-3">
                      <h3 className="portal-display text-sm font-bold text-slate-900 dark:text-white">
                        {phase1Mcqs.length > 0 ? "Phase 2 · Written Responses" : "Written Responses"} ({phase2Written.length})
                      </h3>
                      {phase2Written.map((q, idx) => {
                        const grade = attempt.writtenGrades?.[q.id];
                        const responseText = (attempt.writtenAnswers?.[q.id] ?? "").trim();
                        const maxMarks = q.marks ?? 1;
                        const isGraded =
                          grade?.status === "graded" && typeof grade.marksAwarded === "number";

                        return (
                          <div
                            key={q.id}
                            className="report-page-break rounded-2xl border border-slate-200 p-4 space-y-3 dark:border-slate-800"
                          >
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <p className="text-sm font-semibold text-slate-900 dark:text-white flex-1 min-w-0 break-words">
                                <span className="text-slate-500 mr-1.5">
                                  Q{phase1Mcqs.length + idx + 1}.
                                </span>
                                {q.text}
                              </p>
                              <div className="flex items-center gap-2 shrink-0">
                                <Badge variant={isGraded ? "success" : "warning"}>
                                  {isGraded ? "Graded" : "Pending Review"}
                                </Badge>
                                <span className="text-xs font-bold text-slate-700 dark:text-slate-300 tabular-nums">
                                  {isGraded ? `${grade.marksAwarded}/${maxMarks}` : `—/${maxMarks}`}
                                </span>
                              </div>
                            </div>

                            <div className="rounded-xl bg-slate-50 p-3 text-xs text-slate-700 dark:bg-slate-900/60 dark:text-slate-200 whitespace-pre-wrap break-words">
                              <p className="mb-1 text-[11px] font-semibold text-slate-500">
                                Your Submitted Response
                              </p>
                              {responseText || (
                                <span className="italic text-slate-400">No response entered.</span>
                              )}
                            </div>

                            {grade?.feedback?.trim() && (
                              <div className="rounded-xl bg-indigo-50/70 p-3 text-xs text-indigo-900 dark:bg-indigo-950/30 dark:text-indigo-200">
                                <p className="mb-1 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300">
                                  Teacher Feedback
                                </p>
                                {grade.feedback}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}
    </StudentShell>
  );
}

function BreakdownCard({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone: "emerald" | "rose" | "slate" | "indigo" | "amber" | "teal";
}) {
  const valueClass =
    tone === "emerald"
      ? "text-emerald-700 dark:text-emerald-400"
      : tone === "rose"
        ? "text-rose-700 dark:text-rose-400"
        : tone === "indigo"
          ? "text-indigo-700 dark:text-indigo-400"
          : tone === "amber"
            ? "text-amber-700 dark:text-amber-400"
            : tone === "teal"
              ? "text-teal-700 dark:text-teal-400"
              : "text-slate-700 dark:text-slate-200";

  return (
    <Card className="min-w-0">
      <CardContent className="p-3.5 text-center">
        <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
          {label}
        </p>
        <p className={`portal-display mt-1 text-base font-bold sm:text-lg ${valueClass}`}>
          {value}
        </p>
      </CardContent>
    </Card>
  );
}
