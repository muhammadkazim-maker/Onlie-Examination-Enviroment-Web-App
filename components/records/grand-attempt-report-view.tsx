"use client";

import * as React from "react";
import Link from "next/link";
import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  Eye,
  Lock,
  Printer,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { useAuth } from "@/components/providers/auth-provider";
import { ScoreRingChart } from "@/components/teacher/score-ring";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  evaluateAttempt,
  getGradingStatusLabel,
  isMcqSelectionCorrect,
  resolveSelectedOptionId,
} from "@/lib/exam-grading";
import {
  enforceTwoPhaseOnSavedOrder,
  resolveDisplayedOptionIndices,
} from "@/lib/mcq-randomizer";
import {
  hydratePortalAttempt,
  mapExamDocToPortalExam,
} from "@/lib/teacher-portal-repo";
import { formatDateTime } from "@/lib/utils";
import type { ExamAttempt, ExamDoc, ViolationDoc } from "@/types/exam";
import type {
  PortalAttempt,
  PortalExam,
  PortalQuestion,
  StudentRecord,
} from "@/types/teacher-portal";

export function useGrandAttemptReportData(attemptId: string) {
  const { getIdToken, isConfigured, profile } = useAuth();
  const [attempt, setAttempt] = React.useState<PortalAttempt | null>(null);
  const [exam, setExam] = React.useState<PortalExam | null>(null);
  const [student, setStudent] = React.useState<StudentRecord | null>(null);
  const [canEditGrades, setCanEditGrades] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!isConfigured || !profile || !attemptId) return;
    let active = true;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const token = await getIdToken();
        if (!token) throw new Error("Authentication session missing.");
        const res = await fetch(
          `/api/teacher/grand-records/attempts/${encodeURIComponent(attemptId)}`,
          {
            headers: { Authorization: `Bearer ${token}` },
            cache: "no-store",
          }
        );
        const body = (await res.json().catch(() => ({}))) as {
          attempt?: ExamAttempt;
          exam?: ExamDoc;
          student?: StudentRecord;
          violations?: ViolationDoc[];
          canEditGrades?: boolean;
          error?: string;
        };
        if (!res.ok || !body.attempt || !body.exam) {
          throw new Error(body.error || "Unable to load attempt report.");
        }
        if (!active) return;
        const portalExam = mapExamDocToPortalExam(body.exam);
        const portalAttempt = hydratePortalAttempt(
          body.attempt,
          portalExam,
          body.violations ?? []
        );
        setExam(portalExam);
        setAttempt({
          ...portalAttempt,
          studentCode: body.student?.studentCode ?? portalAttempt.studentCode,
          classId: body.student?.classId ?? portalAttempt.classId,
          className: body.student?.className ?? portalAttempt.className,
        });
        setStudent(body.student ?? null);
        setCanEditGrades(Boolean(body.canEditGrades));
      } catch (err) {
        if (active) {
          setError(err instanceof Error ? err.message : "Unable to load attempt report.");
        }
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [attemptId, getIdToken, isConfigured, profile]);

  return { attempt, exam, student, canEditGrades, loading, error };
}

export function GrandAttemptReportContent({
  attempt,
  exam,
  student,
  canEditGrades,
  isTeacherPortal,
  backHref,
}: {
  attempt: PortalAttempt;
  exam: PortalExam;
  student: StudentRecord | null;
  canEditGrades: boolean;
  isTeacherPortal: boolean;
  backHref: string;
}) {
  const summary = evaluateAttempt({
    questions: exam.questions,
    answersByOptionId: attempt.answersByOptionId,
    answersByIndex: attempt.answers,
    writtenAnswers: attempt.writtenAnswers,
    writtenGrades: attempt.writtenGrades,
    passingScorePercent: exam.passingScorePercent,
    isExplicitlyFinalized: attempt.gradingStatus === "finalized",
    releasePolicy: exam.resultReleasePolicy,
  });

  const isFinalized = summary.gradingStatus === "finalized";
  const ringPct = isFinalized
    ? summary.finalPercentage
    : summary.mcqMaxMarks > 0
      ? summary.mcqPercentage
      : null;
  const ringLabel = isFinalized ? "Final Exam Score" : "MCQ Provisional Score";
  const ringTone = isFinalized
    ? summary.passed
      ? "emerald"
      : "rose"
    : "indigo";

  const orderedQuestions = enforceTwoPhaseOnSavedOrder(
    exam.questions,
    attempt.questionOrder
  )
    .map((id) => exam.questions.find((q) => q.id === id))
    .filter((q): q is PortalQuestion => Boolean(q));

  const events = attempt.securityEvents ?? [];
  const hasBothTypes =
    orderedQuestions.some((q) => q.type !== "written") &&
    orderedQuestions.some((q) => q.type === "written");

  return (
    <div className="report-printable space-y-6">
      {/* Top Toolbar */}
      <div className="print-hide flex flex-wrap items-center justify-between gap-3">
        <Button asChild variant="outline" className="min-h-[44px] sm:h-9 sm:min-h-0 gap-1.5">
          <Link href={backHref}>
            <ArrowLeft className="h-4 w-4" />
            Back to Student Report
          </Link>
        </Button>
        <div className="flex flex-wrap items-center gap-2">
          {isTeacherPortal && canEditGrades && (
            <Button asChild variant="outline" className="min-h-[44px] sm:h-9 sm:min-h-0 gap-1.5">
              <Link href={`/teacher/exams/${exam.id}/attempts/${attempt.id}`}>
                Open Grading Workspace
              </Link>
            </Button>
          )}
          <Button
            type="button"
            onClick={() => window.print()}
            className="min-h-[44px] sm:h-9 sm:min-h-0 gap-1.5"
          >
            <Printer className="h-4 w-4" />
            Print Report
          </Button>
        </div>
      </div>

      {/* Read-Only Governance Banner */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-xs dark:border-white/[0.10] dark:bg-[#0A0A0E] tabular-nums">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary" className="gap-1">
            {canEditGrades ? (
              <Eye className="h-3 w-3" />
            ) : (
              <Lock className="h-3 w-3" />
            )}
            {canEditGrades ? "Read-Only Audit Report" : "Cross-Subject Read-Only Report"}
          </Badge>
          <Badge variant={isFinalized ? "success" : "warning"}>
            {getGradingStatusLabel(summary.gradingStatus)}
          </Badge>
          {exam.ownerTeacherName && (
            <span className="text-slate-600 dark:text-slate-300">
              Subject Teacher: <strong className="text-slate-900 dark:text-white">{exam.ownerTeacherName}</strong>
            </span>
          )}
        </div>
        <span className="flex items-center gap-1.5 text-slate-500 dark:text-slate-400">
          <Clock className="h-3.5 w-3.5" />
          Submitted: {formatDateTime(attempt.submittedAt || attempt.startedAt)}
        </span>
      </div>

      {!canEditGrades && (
        <div className="rounded-xl border border-indigo-200/80 bg-indigo-50/70 px-4 py-3 text-xs text-indigo-900 dark:border-indigo-500/30 dark:bg-indigo-950/30 dark:text-indigo-200">
          You are viewing another faculty member&apos;s examination inside your authorized class Grand Report. Full responses and security logs are displayed in read-only mode without modifying their grading workspace or exposing external exams in Published Exams.
        </div>
      )}

      {/* Score Ring + Marks Breakdown */}
      <section className="report-page-break grid grid-cols-1 gap-6 lg:grid-cols-12 items-center rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/[0.10] dark:bg-[#0A0A0E]">
        <div className="lg:col-span-4 flex flex-col items-center justify-center gap-2">
          <ScoreRingChart
            percentage={ringPct}
            label={ringLabel}
            sublabel={
              isFinalized
                ? `${summary.finalScore} / ${summary.totalMaxMarks} marks`
                : summary.hasWrittenQuestions
                  ? "Written Pending"
                  : `${summary.mcqScore} / ${summary.mcqMaxMarks} marks`
            }
            tone={ringTone}
            size={176}
            strokeWidth={14}
          />
          {!isFinalized && summary.hasWrittenQuestions && (
            <p className="text-[11px] font-medium text-amber-700 dark:text-amber-400 text-center">
              Provisional MCQ score only until written grading is finalized.
            </p>
          )}
        </div>

        <div className="lg:col-span-8 space-y-4 tabular-nums">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3 dark:border-white/[0.08]">
            <div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {exam.subject || "General"} · {student?.className || attempt.className || "Class"}
              </p>
              <h2 className="portal-display text-lg font-bold text-slate-900 dark:text-white">
                {exam.title}
              </h2>
            </div>
            <div className="text-right text-xs">
              <p className="font-semibold text-slate-900 dark:text-white">
                {student?.name || attempt.studentName}
              </p>
              <p className="font-mono text-slate-500 dark:text-slate-400">
                {student?.studentCode || attempt.studentCode}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 dark:border-white/[0.08] dark:bg-[#101018]">
              <p className="text-xs text-slate-500 dark:text-slate-400">MCQ Section</p>
              <p className="mt-1 portal-display text-2xl font-bold text-indigo-700 dark:text-indigo-300">
                {summary.mcqMaxMarks > 0
                  ? `${summary.mcqScore} / ${summary.mcqMaxMarks}`
                  : "N/A"}
              </p>
              {summary.mcqMaxMarks > 0 && (
                <p className="text-xs text-slate-500">{summary.mcqPercentage}%</p>
              )}
            </div>

            <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 dark:border-white/[0.08] dark:bg-[#101018]">
              <p className="text-xs text-slate-500 dark:text-slate-400">Written Section</p>
              <p className="mt-1 portal-display text-2xl font-bold text-teal-700 dark:text-teal-300">
                {summary.hasWrittenQuestions
                  ? summary.writtenPendingCount > 0
                    ? "Pending"
                    : `${summary.writtenMarksAwarded} / ${summary.writtenMaxMarks}`
                  : "N/A"}
              </p>
              {summary.hasWrittenQuestions && (
                <p className="text-xs text-slate-500">
                  {summary.writtenGradedCount} of {summary.writtenCount} checked
                </p>
              )}
            </div>

            <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 dark:border-white/[0.08] dark:bg-[#101018]">
              <p className="text-xs text-slate-500 dark:text-slate-400">Final Outcome</p>
              <p className="mt-1 portal-display text-2xl font-bold text-slate-900 dark:text-white">
                {isFinalized && summary.finalScore !== null
                  ? `${summary.finalScore} / ${summary.totalMaxMarks}`
                  : "Pending"}
              </p>
              <p className="text-xs text-slate-500">
                Pass {summary.passingScorePercent}%
                {isFinalized && summary.passed !== null && (
                  <span
                    className={`ml-2 font-bold ${
                      summary.passed
                        ? "text-emerald-600 dark:text-emerald-400"
                        : "text-rose-600 dark:text-rose-400"
                    }`}
                  >
                    {summary.passed ? "PASS" : "FAIL"}
                  </span>
                )}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-center text-xs">
            {[
              { k: "Correct MCQs", v: summary.mcqCorrectCount },
              { k: "Incorrect MCQs", v: summary.mcqIncorrectCount },
              { k: "Unanswered", v: summary.unansweredCount },
              { k: "Security Events", v: events.length },
            ].map((item) => (
              <div
                key={item.k}
                className="rounded-xl border border-slate-200/80 px-2.5 py-2 dark:border-white/[0.08]"
              >
                <p className="text-base font-bold text-slate-900 dark:text-white">{item.v}</p>
                <p className="text-[10px] text-slate-500">{item.k}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Proctoring & Security Summary */}
      <section className="report-page-break rounded-2xl border border-slate-200 bg-white p-5 space-y-3.5 dark:border-white/[0.10] dark:bg-[#0A0A0E]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {events.length > 0 ? (
              <ShieldAlert className="h-5 w-5 text-amber-600 dark:text-amber-400" />
            ) : (
              <ShieldCheck className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
            )}
            <h3 className="portal-display text-base font-bold text-slate-900 dark:text-white">
              Proctoring &amp; Security Summary
            </h3>
          </div>
          <span className="text-xs text-slate-500 tabular-nums dark:text-slate-400">
            Strikes: {attempt.strikeCount ?? attempt.strikes ?? 0} · Identity Flags:{" "}
            {attempt.identityStrikes ?? 0}
          </span>
        </div>

        {attempt.terminationReason && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800 dark:border-rose-500/30 dark:bg-rose-950/30 dark:text-rose-200">
            Session Termination Note: {attempt.terminationReason}
          </div>
        )}

        {events.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 py-7 text-center text-xs text-slate-500 dark:border-white/[0.10]">
            No security or proctoring alerts were recorded during this attempt.
          </div>
        ) : (
          <ol className="space-y-2.5">
            {events.map((ev) => (
              <li
                key={ev.id}
                className="flex flex-col sm:flex-row sm:items-start justify-between gap-2 rounded-xl border border-slate-200/80 p-3 text-xs dark:border-white/[0.08]"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-slate-900 dark:text-white">
                      {ev.label}
                    </span>
                    <Badge
                      variant={
                        ev.reviewStatus === "confirmed"
                          ? "destructive"
                          : ev.reviewStatus === "needs_review"
                            ? "warning"
                            : "secondary"
                      }
                    >
                      {ev.severity}
                    </Badge>
                  </div>
                  <p className="text-slate-600 dark:text-slate-300 break-words">
                    {ev.description}
                  </p>
                </div>
                <span className="shrink-0 text-[11px] text-slate-500 tabular-nums">
                  {formatDateTime(ev.timestamp)}
                </span>
              </li>
            ))}
          </ol>
        )}
      </section>

      {/* Read-Only Question-by-Question Review */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4 dark:border-white/[0.10] dark:bg-[#0A0A0E]">
        <div>
          <h3 className="portal-display text-base font-bold text-slate-900 dark:text-white">
            Question-by-Question Read-Only Breakdown
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Student responses, answer verification, and released teacher marks.
          </p>
        </div>

        <div className="space-y-4">
          {orderedQuestions.map((q, idx) => {
            const prev = idx > 0 ? orderedQuestions[idx - 1] : null;
            const showMcqHeader = q.type !== "written" && idx === 0;
            const showWrittenHeader =
              q.type === "written" && (!prev || prev.type !== "written");

            if (q.type === "mcq") {
              const selectedOptId = resolveSelectedOptionId(
                q,
                attempt.answersByOptionId,
                attempt.answers
              );
              const isUnanswered = !selectedOptId;
              const isCorrect = isMcqSelectionCorrect(q, selectedOptId);
              const displayedIndices = resolveDisplayedOptionIndices(
                q,
                attempt.optionOrderByQuestionId,
                attempt.optionOrders
              );

              return (
                <React.Fragment key={q.id}>
                  {showMcqHeader && (
                    <div className="border-b border-indigo-100 pb-2 dark:border-indigo-900/50">
                      <span className="inline-flex items-center rounded-lg border border-indigo-200/80 bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700 dark:border-indigo-800/60 dark:bg-indigo-950/50 dark:text-indigo-200">
                        {hasBothTypes
                          ? "Phase 1 of 2 • Multiple Choice Questions (MCQs)"
                          : "Multiple Choice Questions (MCQs)"}
                      </span>
                    </div>
                  )}
                  <div className="report-page-break rounded-xl border border-slate-200/80 p-4 space-y-3 dark:border-white/[0.08]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-slate-500 tabular-nums">
                          Q{idx + 1}
                        </span>
                        <Badge variant="default">MCQ</Badge>
                        {isUnanswered ? (
                          <Badge variant="secondary">Unanswered</Badge>
                        ) : isCorrect ? (
                          <Badge variant="success">
                            <CheckCircle2 className="h-3 w-3 mr-1" /> Correct
                          </Badge>
                        ) : (
                          <Badge variant="destructive">
                            <XCircle className="h-3 w-3 mr-1" /> Incorrect
                          </Badge>
                        )}
                      </div>
                      <span className="text-xs font-semibold tabular-nums text-slate-700 dark:text-slate-200">
                        {isCorrect ? q.marks : 0} / {q.marks} marks
                      </span>
                    </div>
                    <p className="text-sm font-medium text-slate-900 dark:text-white whitespace-pre-wrap">
                      {q.text}
                    </p>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {displayedIndices.map((origIdx, dispPos) => {
                        const opt = q.optionObjects[origIdx];
                        if (!opt) return null;
                        const isSelected = selectedOptId === opt.id;
                        const isTrue = opt.id === q.correctOptionId;
                        const letter = String.fromCharCode(65 + dispPos);
                        return (
                          <div
                            key={opt.id}
                            className={`rounded-lg border px-3 py-2 text-xs flex items-center justify-between gap-2 ${
                              isTrue
                                ? "border-emerald-300 bg-emerald-50/70 text-emerald-900 dark:border-emerald-700/60 dark:bg-emerald-950/30 dark:text-emerald-200"
                                : isSelected
                                  ? "border-rose-300 bg-rose-50/70 text-rose-900 dark:border-rose-700/60 dark:bg-rose-950/30 dark:text-rose-200"
                                  : "border-slate-200/80 text-slate-600 dark:border-white/[0.08] dark:text-slate-300"
                            }`}
                          >
                            <span className="min-w-0 break-words">
                              <strong className="mr-1.5 font-mono">{letter}.</strong>
                              {opt.text}
                            </span>
                            <span className="shrink-0 text-[10px] font-semibold">
                              {isSelected && isTrue
                                ? "Selected ✓"
                                : isTrue
                                  ? "Correct Key"
                                  : isSelected
                                    ? "Selected ✗"
                                    : ""}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </React.Fragment>
              );
            }

            const studentAnswer = attempt.writtenAnswers?.[q.id] ?? "";
            const grade = attempt.writtenGrades?.[q.id];
            const isGraded = grade?.status === "graded";

            return (
              <React.Fragment key={q.id}>
                {showWrittenHeader && (
                  <div className="border-b border-teal-100 pt-2 pb-2 dark:border-teal-900/50">
                    <span className="inline-flex items-center rounded-lg border border-teal-200/80 bg-teal-50 px-2.5 py-1 text-xs font-semibold text-teal-700 dark:border-teal-800/60 dark:bg-teal-950/50 dark:text-teal-200">
                      {hasBothTypes
                        ? "Phase 2 of 2 • Written / Free-Response Questions"
                        : "Written / Free-Response Questions"}
                    </span>
                  </div>
                )}
                <div className="report-page-break rounded-xl border border-slate-200/80 p-4 space-y-3 dark:border-white/[0.08]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold text-slate-500 tabular-nums">
                        Q{idx + 1}
                      </span>
                      <Badge variant="warning">Written</Badge>
                      <Badge variant={isGraded ? "success" : "secondary"}>
                        {isGraded ? "Graded" : "Awaiting Grading"}
                      </Badge>
                    </div>
                    <span className="text-xs font-semibold tabular-nums text-slate-700 dark:text-slate-200">
                      {isGraded && typeof grade?.marksAwarded === "number"
                        ? `${grade.marksAwarded} / ${q.marks} marks`
                        : `Pending / ${q.marks} marks`}
                    </span>
                  </div>
                  <p className="text-sm font-medium text-slate-900 dark:text-white whitespace-pre-wrap">
                    {q.text}
                  </p>
                  <div className="rounded-lg border border-slate-200/80 bg-slate-50/70 p-3 dark:border-white/[0.08] dark:bg-[#101018]">
                    <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                      Student Written Response
                    </p>
                    <p className="text-xs text-slate-800 dark:text-slate-200 whitespace-pre-wrap">
                      {studentAnswer.trim() ? studentAnswer : "No response written."}
                    </p>
                  </div>
                  {grade?.feedback?.trim() && (
                    <div className="rounded-lg border border-emerald-200/70 bg-emerald-50/50 p-3 text-xs text-emerald-900 dark:border-emerald-800/40 dark:bg-emerald-950/20 dark:text-emerald-200">
                      <p className="font-semibold mb-0.5">Faculty Feedback</p>
                      <p className="whitespace-pre-wrap">{grade.feedback}</p>
                    </div>
                  )}
                </div>
              </React.Fragment>
            );
          })}
        </div>
      </section>
    </div>
  );
}
