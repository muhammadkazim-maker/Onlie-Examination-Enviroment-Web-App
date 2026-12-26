"use client";

import * as React from "react";
import { useParams } from "next/navigation";
import {
  CheckCircle2,
  Clock,
  Loader2,
  Save,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { useAuth } from "@/components/providers/auth-provider";
import { ScoreRingChart } from "@/components/teacher/score-ring";
import { TeacherShell } from "@/components/teacher/teacher-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  evaluateAttempt,
  getGradingStatusLabel,
  isMcqSelectionCorrect,
  resolveSelectedOptionId,
  validateWrittenGradeInput,
} from "@/lib/exam-grading";
import {
  enforceTwoPhaseOnSavedOrder,
  resolveDisplayedOptionIndices,
} from "@/lib/mcq-randomizer";
import { isExamOwnedByTeacher } from "@/lib/exam-scheduling";
import {
  finalizeAttemptResultLocal,
  hydratePortalAttempt,
  loadPortalAttemptById,
  loadPortalAttemptViolations,
  loadPortalExamById,
  mapExamDocToPortalExam,
  saveWrittenResponseGradeLocal,
} from "@/lib/teacher-portal-repo";
import { formatDateTime } from "@/lib/utils";
import { resilientFetch } from "@/lib/utils/resilient-fetch";
import type { ExamAttempt, ExamDoc, ViolationDoc } from "@/types/exam";
import type {
  PortalAttempt,
  PortalExam,
  PortalQuestion,
  SecurityEventView,
  StudentRecord,
} from "@/types/teacher-portal";

export default function StudentAttemptDetailsPage() {
  const params = useParams<{ examId: string; attemptId: string }>();
  const { examId, attemptId } = params;
  const { profile, getIdToken } = useAuth();

  const [exam, setExam] = React.useState<PortalExam | null>(null);
  const [attempt, setAttempt] = React.useState<PortalAttempt | null>(null);
  const [events, setEvents] = React.useState<SecurityEventView[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  // Stage 2 grading controls
  const [activeGradeQId, setActiveGradeQId] = React.useState<string | null>(null);
  const [draftMarks, setDraftMarks] = React.useState("");
  const [draftFeedback, setDraftFeedback] = React.useState("");
  const [gradeError, setGradeError] = React.useState<string | null>(null);
  const [statusBanner, setStatusBanner] = React.useState<string | null>(null);
  const [questionFilter, setQuestionFilter] = React.useState<
  "all"| "awaiting_review"| "graded">("all");

  React.useEffect(() => {
    let active = true;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const token = await getIdToken().catch(() => null);

        // Primary path: authoritative full single-attempt API (includes full answers JSONB, exam answer keys, student roster info, and violations metadata)
        if (token) {
          const res = await resilientFetch(
            `/api/teacher/grand-records/attempts/${encodeURIComponent(attemptId)}`,
            {
              headers: { Authorization: `Bearer ${token}` },
              cache: "no-store",
            }
          );
          if (res.ok) {
            const body = (await res.json()) as {
              attempt?: ExamAttempt;
              exam?: ExamDoc;
              student?: StudentRecord;
              violations?: ViolationDoc[];
            };
            if (!active) return;
            if (body.attempt && body.exam) {
              const portalExam = mapExamDocToPortalExam(body.exam);
              if (
                profile?.uid &&
                profile.role !== "admin" &&
                !isExamOwnedByTeacher(portalExam, profile.uid)
              ) {
                setError("You do not have permission to review another teacher's exam attempt.");
                setLoading(false);
                return;
              }
              const hydrated = hydratePortalAttempt(
                body.attempt,
                portalExam,
                body.violations ?? []
              );
              const enriched: PortalAttempt = {
                ...hydrated,
                studentCode: body.student?.studentCode ?? hydrated.studentCode,
                classId: body.student?.classId ?? hydrated.classId,
                className: body.student?.className ?? hydrated.className,
              };
              setExam(portalExam);
              setAttempt(enriched);
              setEvents(enriched.securityEvents);
              setLoading(false);
              return;
            }
          }
        }

        // Fallback path: direct full single-attempt lookup (still loads full `answers` JSONB, never slim list)
        const fetchedExam = await loadPortalExamById(examId);
        if (!active) return;
        if (!fetchedExam) {
          setError("Exam not found.");
          setLoading(false);
          return;
        }
        if (
          profile?.uid &&
          profile.role !== "admin" &&
          !isExamOwnedByTeacher(fetchedExam, profile.uid)
        ) {
          setError("You do not have permission to review another teacher's exam attempt.");
          setLoading(false);
          return;
        }
        const [fullAttempt, vioList] = await Promise.all([
          loadPortalAttemptById(attemptId, fetchedExam),
          loadPortalAttemptViolations(attemptId).catch(() => []),
        ]);
        if (!active) return;
        setExam(fetchedExam);
        setAttempt(fullAttempt);
        setEvents(
          vioList.length > 0 ? vioList : (fullAttempt?.securityEvents ?? [])
        );
        setLoading(false);
      } catch (err) {
        if (active) {
          setError(err instanceof Error ? err.message : "Failed to load attempt.");
          setLoading(false);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [examId, attemptId, profile?.uid, profile?.role, getIdToken]);

  if (loading) {
    return (
      <TeacherShell
        title="Loading Attempt..." breadcrumbs={[
          { label: "Dashboard", href: "/teacher"},
          { label: "Published Exams", href: "/teacher/exams"},
          { label: "Attempt"},
        ]}
      >
        <div className="flex items-center justify-center py-24">
          <Loader2 className="h-8 w-8 animate-spin text-primary"/>
        </div>
      </TeacherShell>
    );
  }

  if (error || !exam || !attempt) {
    return (
      <TeacherShell
        title="Attempt Not Found" breadcrumbs={[
          { label: "Dashboard", href: "/teacher"},
          { label: "Published Exams", href: "/teacher/exams"},
          { label: "Attempt"},
        ]}
      >
        <div className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">
          {error || "Student attempt could not be located."}
        </div>
      </TeacherShell>
    );
  }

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
      ? "emerald" : "rose" : "indigo";

  const openGradePanel = (q: PortalQuestion) => {
    const existing = attempt.writtenGrades[q.id];
    setActiveGradeQId(q.id);
    setDraftMarks(
      existing && typeof existing.marksAwarded === "number" ? String(existing.marksAwarded)
        : "");
    setDraftFeedback(existing?.feedback ?? "");
    setGradeError(null);
    setStatusBanner(null);
  };

  const handleSaveGrade = (q: PortalQuestion, jumpNext = false) => {
    const validated = validateWrittenGradeInput(draftMarks, q.marks);
    if (!validated.valid || validated.value === null) {
      setGradeError(validated.error || "Invalid mark.");
      return;
    }

    const updated = saveWrittenResponseGradeLocal({
      attempt,
      exam,
      question: q,
      marksAwarded: validated.value,
      feedback: draftFeedback,
      teacherUid: profile?.uid ?? "local_teacher",
      teacherName: profile?.name ?? "Faculty Member",
    });

    setAttempt(updated);
    setGradeError(null);

    if (jumpNext) {
      const nextUngraded = exam.questions.find(
        (item) =>
          item.type === "written" &&
          item.id !== q.id &&
          updated.writtenGrades[item.id]?.status !== "graded");
      if (nextUngraded) {
        const existing = updated.writtenGrades[nextUngraded.id];
        setActiveGradeQId(nextUngraded.id);
        setDraftMarks(
          existing && typeof existing.marksAwarded === "number" ? String(existing.marksAwarded)
            : "");
        setDraftFeedback(existing?.feedback ?? "");
        setStatusBanner(
          `Saved Q${q.order} (${validated.value}/${q.marks}). Now grading Q${nextUngraded.order}.`
        );
        return;
      }
    }

    setActiveGradeQId(null);
    setStatusBanner(`Saved grade for Question ${q.order}: ${validated.value} / ${q.marks} marks.`);
  };

  const handleFinalize = () => {
    setGradeError(null);
    const res = finalizeAttemptResultLocal({
      attempt,
      exam,
      teacherUid: profile?.uid ?? "local_teacher",
      teacherName: profile?.name ?? "Faculty Member",
    });
    if (!res.ok) {
      setGradeError(res.error || "Unable to finalize result yet.");
      return;
    }
    if (res.updatedAttempt) {
      setAttempt(res.updatedAttempt);
    }
    setStatusBanner(
    "Final exam result calculated, locked, and released! A notification has been recorded.");
  };

  const orderedAttemptQuestions = enforceTwoPhaseOnSavedOrder(
    exam.questions,
    attempt.questionOrder
  )
    .map((id) => exam.questions.find((q) => q.id === id))
    .filter((q): q is PortalQuestion => Boolean(q));

  const visibleQuestions = orderedAttemptQuestions.filter((q) => {
    if (questionFilter === "all") return true;
    if (q.type !== "written") return false;
    const isGraded = attempt.writtenGrades[q.id]?.status === "graded";
    return questionFilter === "awaiting_review" ? !isGraded : isGraded;
  });

  return (
    <TeacherShell
      title={`${attempt.studentName || "Student"} — Attempt Review`}
      subtitle={`${exam.title} · ${attempt.className || "Class"} · ${attempt.studentCode || attempt.studentId}`}
      breadcrumbs={[
        { label: "Dashboard", href: "/teacher"},
        { label: "Published Exams", href: "/teacher/exams"},
        { label: exam.title, href: `/teacher/exams/${exam.id}` },
        { label: attempt.studentName || "Attempt"},
      ]}
      actions={
        summary.hasWrittenQuestions && (
          <Button
            type="button" disabled={!summary.canFinalize}
            onClick={handleFinalize}
            className="min-h-[44px] w-full sm:w-auto lg:h-9 lg:min-h-0 lg:px-3.5 lg:text-xs bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50">
            <CheckCircle2 className="h-4 w-4"/>
            {isFinalized ? "Final Result Released" : "Finalize & Release Final Result"}
          </Button>
        )
      }
    >
      {/* Header Status Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-slate-200/80 bg-white px-4 py-3 sm:px-5 sm:py-3.5 text-xs dark:border-slate-800 dark:bg-slate-900 tabular-nums">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary">Attempt: {attempt.status.replace("_", " ")}</Badge>
          <Badge variant={isFinalized ? "success" : "warning"}>
            {getGradingStatusLabel(summary.gradingStatus)}
          </Badge>
          <Badge variant={summary.resultReleaseStatus === "released" ? "success" : "secondary"}>
            {summary.resultReleaseStatus === "released" ? "Released" : "Release Pending"}
          </Badge>
        </div>
        <span className="text-slate-500 flex items-center gap-1.5">
          <Clock className="h-3.5 w-3.5"/>
          Submitted: {formatDateTime(attempt.submittedAt || attempt.startedAt)}
        </span>
      </div>

      {statusBanner && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200">
          {statusBanner}
        </div>
      )}

      {gradeError && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
          {gradeError}
        </div>
      )}

      {/* Animated Clockwise Circular Score Ring + Marks Breakdown */}
      <section className="grid grid-cols-1 gap-5 sm:gap-6 lg:grid-cols-12 items-center rounded-2xl border border-slate-200/80 bg-white p-4 sm:p-6 dark:border-slate-800 dark:bg-slate-900">
        <div className="lg:col-span-4 flex flex-col items-center justify-center gap-2">
          <ScoreRingChart
            percentage={ringPct}
            label={ringLabel}
            sublabel={
              isFinalized
                ? `${summary.finalScore} / ${summary.totalMaxMarks} marks`
                : summary.hasWrittenQuestions
                  ? "Written Pending" : `${summary.mcqScore} / ${summary.mcqMaxMarks} marks`
            }
            tone={ringTone}
            size={184}
            strokeWidth={15}
          />
          {!isFinalized && summary.hasWrittenQuestions && (
            <p className="text-xs font-medium text-amber-700 dark:text-amber-400 text-center">
              Provisional MCQ score only — final result stays pending until all written responses are graded and finalized.
            </p>
          )}
        </div>

        <div className="lg:col-span-8 space-y-5 tabular-nums">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/60">
              <p className="text-xs text-slate-500">Instant MCQ Score</p>
              <p className="mt-1 portal-display text-2xl font-bold text-primary">
                {summary.mcqMaxMarks > 0
                  ? `${summary.mcqScore} / ${summary.mcqMaxMarks}`
                  : "N/A"}
              </p>
              {summary.mcqMaxMarks > 0 && (
                <p className="text-xs text-slate-500">{summary.mcqPercentage}%</p>
              )}
            </div>

            <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/60">
              <p className="text-xs text-slate-500">Written Questions</p>
              <p className="mt-1 portal-display text-2xl font-bold text-sky-700 dark:text-sky-300">
                {summary.hasWrittenQuestions
                  ? summary.writtenPendingCount > 0
                    ? "Pending" : `${summary.writtenMarksAwarded} / ${summary.writtenMaxMarks}`
                  : "N/A"}
              </p>
              {summary.hasWrittenQuestions && (
                <p className="text-xs text-slate-500">
                  {summary.writtenGradedCount} of {summary.writtenCount} written questions checked
                </p>
              )}
            </div>

            <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/60">
              <p className="text-xs text-slate-500">Final Outcome</p>
              <p className="mt-1 portal-display text-2xl font-bold text-slate-900 dark:text-white">
                {isFinalized && summary.finalScore !== null
                  ? `${summary.finalScore} / ${summary.totalMaxMarks}`
                  : "Pending"}
              </p>
              <p className="text-xs text-slate-500">
                Pass threshold: {summary.passingScorePercent}%
                {isFinalized && summary.passed !== null && (
                  <span
                    className={`ml-2 font-bold ${
                      summary.passed
                        ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"}`}
                  >
                    {summary.passed ? "PASS" : "FAIL"}
                  </span>
                )}
              </p>
            </div>
          </div>

          {/* Real Examination Statistics Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-7 gap-2.5 text-center text-xs">
            {[
              { k: "Correct MCQs", v: summary.mcqCorrectCount },
              { k: "Incorrect MCQs", v: summary.mcqIncorrectCount },
              { k: "Unanswered", v: summary.unansweredCount },
              { k: "Written Graded", v: summary.writtenGradedCount },
              { k: "Awaiting Grade", v: summary.writtenPendingCount },
              {
                k: "Marks Awarded",
                v: isFinalized
                  ? summary.finalScore ?? 0
                  : summary.mcqScore + summary.writtenMarksAwarded,
              },
              { k: "Security Events", v: events.length },
            ].map((item) => (
              <div
                key={item.k}
                className="rounded-xl border border-slate-200/80 px-2 py-2.5 dark:border-slate-800">
                <p className="text-base font-bold text-slate-900 dark:text-white">
                  {item.v}
                </p>
                <p className="text-xs text-slate-500 leading-tight mt-0.5">
                  {item.k}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Exam Security & Activity Log */}
      <section className="rounded-2xl border border-slate-200/80 bg-white p-4 sm:p-6 space-y-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-2">
          {events.length > 0 ? (
            <ShieldAlert className="h-5 w-5 text-amber-600 dark:text-amber-400"/>
          ) : (
            <ShieldCheck className="h-5 w-5 text-emerald-600 dark:text-emerald-400"/>
          )}
          <h2 className="portal-display text-lg font-bold text-slate-900 dark:text-white">
            Exam Security & Activity Log
          </h2>
        </div>

        {events.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 py-8 text-center text-xs text-slate-500 dark:border-slate-800">
            No recorded security events for this attempt.
          </div>
        ) : (
          <ol className="space-y-3">
            {events.map((ev) => (
              <li
                key={ev.id}
                className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 rounded-xl border border-slate-200/80 p-3.5 text-xs dark:border-slate-800">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-slate-900 dark:text-white break-words">
                      {ev.label}
                    </span>
                    <Badge
                      variant={
                        ev.reviewStatus === "confirmed" ? "destructive" : ev.reviewStatus === "needs_review" ? "warning" : "secondary"}
                    >
                      {ev.reviewStatus.replace("_", " ")}
                    </Badge>
                  </div>
                  <p className="text-slate-600 dark:text-slate-300 break-words">{ev.description}</p>
                </div>
                <span className="shrink-0 text-xs text-slate-500 tabular-nums">
                  {formatDateTime(ev.timestamp)}
                </span>
              </li>
            ))}
          </ol>
        )}
      </section>

      {/* Question-by-Question Review & Stage 2 Grading */}
      <section className="rounded-2xl border border-slate-200/80 bg-white p-4 sm:p-6 space-y-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-3">
          <div>
            <h2 className="portal-display text-lg font-bold text-slate-900 dark:text-white">
              Question-by-Question Review
            </h2>
            {summary.hasWrittenQuestions && (
              <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                {summary.writtenGradedCount} of {summary.writtenCount} written questions checked
              </p>
            )}
          </div>

          {summary.hasWrittenQuestions && (
            <div className="flex w-full sm:w-auto items-center gap-1 overflow-x-auto portal-no-scrollbar rounded-xl bg-slate-100 p-1 dark:bg-slate-800 text-xs">
              {[
                { id: "all", label: "All Questions"},
                { id: "awaiting_review", label: "Awaiting Review"},
                { id: "graded", label: "Fully Graded"},
              ].map((f) => (
                <button
                  key={f.id}
                  type="button" onClick={() => setQuestionFilter(f.id as typeof questionFilter)}
                  className={`min-h-[44px] sm:min-h-[30px] whitespace-nowrap shrink-0 rounded-lg px-3 py-1.5 sm:py-1 font-medium cursor-pointer touch-manipulation ${
                    questionFilter === f.id
                      ? "bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-white" : "text-slate-600 dark:text-slate-400"}`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="space-y-4">
          {visibleQuestions.map((q, visIdx) => {
            const qIndex = orderedAttemptQuestions.findIndex((item) => item.id === q.id);
            const prevQ = visIdx > 0 ? visibleQuestions[visIdx - 1] : null;
            const showMcqHeader =
              questionFilter === "all" && q.type !== "written" && visIdx === 0;
            const showWrittenHeader =
              questionFilter === "all" &&
              q.type === "written" &&
              (!prevQ || prevQ.type !== "written");
            const hasBothInExam =
              orderedAttemptQuestions.some((item) => item.type !== "written") &&
              orderedAttemptQuestions.some((item) => item.type === "written");

            if (q.type === "mcq") {
              const selectedOptId = resolveSelectedOptionId(
                q,
                attempt.answersByOptionId,
                attempt.answers
              );
              const isUnanswered = !selectedOptId;
              const isCorrect = isMcqSelectionCorrect(q, selectedOptId);
              // Confirmed Phase 1 choice: render exact student-seen shuffled option order and A-F letters
              const displayedIndices = resolveDisplayedOptionIndices(
                q,
                attempt.optionOrderByQuestionId,
                attempt.optionOrders
              );
              return (
                <React.Fragment key={q.id}>
                  {showMcqHeader && (
                    <div className="flex items-center justify-between gap-2 border-b border-primary/25 pb-2">
                      <span className="inline-flex items-center rounded-lg border border-primary/25 bg-primary/10 px-2.5 py-1 text-xs font-semibold text-primary">
                        {hasBothInExam
                          ? "Phase 1 of 2 • Multiple Choice Questions (MCQs)" : "Phase 1 • Multiple Choice Questions (MCQs)"}
                      </span>
                    </div>
                  )}
                  <div className="rounded-xl border border-slate-200/80 p-4 space-y-3 dark:border-slate-800">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-slate-500 tabular-nums">
                          Q{qIndex + 1}
                        </span>
                        <Badge variant="default">MCQ</Badge>
                        {isUnanswered ? (
                          <Badge variant="secondary">Unanswered</Badge>
                        ) : isCorrect ? (
                          <Badge variant="success">
                            <CheckCircle2 className="h-3 w-3 mr-1"/> Correct
                          </Badge>
                        ) : (
                          <Badge variant="destructive">
                            <XCircle className="h-3 w-3 mr-1"/> Incorrect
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
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                      {displayedIndices.map((origIdx, displayIdx) => {
                        const opt = q.optionObjects[origIdx];
                        if (!opt) return null;
                        const picked = opt.id === selectedOptId;
                        const key = opt.id === q.correctOptionId;
                        return (
                          <div
                            key={opt.id}
                            className={`rounded-lg border px-3 py-2 flex items-center justify-between gap-2 ${
                              key
                                ? "border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200" : picked && !key
                                  ? "border-rose-300 bg-rose-50 text-rose-900 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200" : "border-slate-200 text-slate-600 dark:border-slate-800 dark:text-slate-300"}`}
                          >
                            <span>
                              <strong className="mr-1.5">
                                {String.fromCharCode(65 + displayIdx)}.
                              </strong>
                              {opt.text}
                            </span>
                            <span className="text-xs font-semibold shrink-0">
                              {picked && key
                                ? "Selected · Key" : picked
                                  ? "Selected" : key
                                    ? "Correct Key" : ""}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </React.Fragment>
              );
            }

            // Written Response Question with Stage 2 Teacher Grading Control
            const studentResp = attempt.writtenAnswers[q.id] ?? "";
            const savedGrade = attempt.writtenGrades[q.id];
            const isGraded = savedGrade?.status === "graded";
            const isEditing = activeGradeQId === q.id;

            return (
              <React.Fragment key={q.id}>
                {showWrittenHeader && (
                  <div className="flex items-center justify-between gap-2 border-b border-amber-100 pb-2 pt-2 dark:border-amber-900/50">
                    <span className="inline-flex items-center rounded-lg border border-amber-200/80 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/50 dark:text-amber-200">
                      {hasBothInExam
                        ? "Phase 2 of 2 • Written Response Questions" : "Phase 2 • Written Response Questions"}
                    </span>
                  </div>
                )}
              <div
                className={`rounded-xl border p-4 space-y-3 ${
                  isGraded
                    ? "border-emerald-200 dark:border-emerald-900/60" : "border-amber-300 dark:border-amber-800"}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-slate-500 tabular-nums">
                      Q{qIndex + 1}
                    </span>
                    <Badge variant="warning">Written Response</Badge>
                    <Badge variant={isGraded ? "success" : "warning"}>
                      {isGraded ? "Graded" : "Awaiting Review"}
                    </Badge>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold tabular-nums text-slate-700 dark:text-slate-200">
                      {isGraded ? savedGrade.marksAwarded : " — "} / {q.marks} marks
                    </span>
                    {!isEditing && (
                      <Button
                        type="button" variant={isGraded ? "outline" : "default"}
                        onClick={() => openGradePanel(q)}
                        className="min-h-[40px] sm:h-8.5 sm:min-h-0 sm:px-3 sm:text-xs">
                        {isGraded ? "Edit Grade" : "Grade Response"}
                      </Button>
                    )}
                  </div>
                </div>

                <p className="text-sm font-medium text-slate-900 dark:text-white whitespace-pre-wrap">
                  {q.text}
                </p>

                <div className="rounded-lg bg-slate-50 p-3 text-xs text-slate-800 dark:bg-slate-950 dark:text-slate-200">
                  <p className="font-semibold text-slate-500 mb-1">Student&apos;s Submitted Answer</p>
                  <p className="whitespace-pre-wrap leading-relaxed">
                    {studentResp.trim() || "No answer submitted"}
                  </p>
                </div>

                {(q.markingRubric || q.expectedAnswer) && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    {q.markingRubric && (
                      <div className="rounded-lg bg-amber-50/70 p-2.5 text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                        <p className="font-semibold">Marking Rubric</p>
                        <p>{q.markingRubric}</p>
                      </div>
                    )}
                    {q.expectedAnswer && (
                      <div className="rounded-lg bg-primary/10 p-2.5 text-primary">
                        <p className="font-semibold">Expected Answer</p>
                        <p>{q.expectedAnswer}</p>
                      </div>
                    )}
                  </div>
                )}

                {savedGrade?.feedback && !isEditing && (
                  <div className="rounded-lg bg-emerald-50/60 p-2.5 text-xs text-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200">
                    <p className="font-semibold">Teacher Feedback</p>
                    <p>{savedGrade.feedback}</p>
                  </div>
                )}

                {isEditing && (
                  <div className="rounded-xl border border-primary/25 bg-primary/10 p-4 space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="space-y-1">
                        <Label htmlFor={`marks_${q.id}`} className="text-xs">
                          Marks Awarded (0 – {q.marks})
                        </Label>
                        <Input
                          id={`marks_${q.id}`}
                          type="number" inputMode="decimal" step="0.5" min={0}
                          max={q.marks}
                          value={draftMarks}
                          onChange={(e) => setDraftMarks(e.target.value)}
                          className="h-11 sm:h-9 tabular-nums bg-white dark:bg-slate-900"/>
                      </div>
                      <div className="space-y-1 sm:col-span-2">
                        <Label htmlFor={`fb_${q.id}`} className="text-xs">
                          Teacher Feedback (optional)
                        </Label>
                        <Textarea
                          id={`fb_${q.id}`}
                          rows={2}
                          value={draftFeedback}
                          onChange={(e) => setDraftFeedback(e.target.value)}
                          placeholder="Add constructive feedback or rationale for awarded marks..." className="text-xs bg-white dark:bg-slate-900"/>
                      </div>
                    </div>
                    <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2">
                      <Button
                        type="button" variant="outline" onClick={() => {
                          setActiveGradeQId(null);
                          setGradeError(null);
                        }}
                        className="min-h-[44px] sm:h-9 sm:min-h-0 sm:px-3 sm:text-xs">
                        Cancel
                      </Button>
                      <Button
                        type="button" onClick={() => handleSaveGrade(q, false)}
                        className="min-h-[44px] sm:h-9 sm:min-h-0 sm:px-3.5 sm:text-xs bg-primary hover:bg-primary-hover text-white">
                        <Save className="h-3.5 w-3.5"/>
                        Save Mark
                      </Button>
                      {summary.writtenPendingCount > (isGraded ? 0 : 1) && (
                        <Button
                          type="button" variant="secondary" onClick={() => handleSaveGrade(q, true)}
                          className="min-h-[44px] sm:h-9 sm:min-h-0 sm:px-3.5 sm:text-xs">
                          Save & Next Ungraded
                        </Button>
                      )}
                    </div>
                  </div>
                )}
              </div>
              </React.Fragment>
            );
          })}
        </div>

        {/* Bottom Finalization Convenience Bar for long written reviews */}
        {summary.hasWrittenQuestions && (
          <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-slate-50/80 p-4 sm:flex-row sm:items-center sm:justify-between dark:border-slate-800 dark:bg-slate-950/60">
            <div className="text-xs text-slate-600 dark:text-slate-300 tabular-nums">
              <p className="font-semibold text-slate-900 dark:text-white">
                {summary.writtenGradedCount} of {summary.writtenCount} written questions checked
              </p>
              <p className="mt-0.5 text-slate-500 dark:text-slate-400">
                {summary.canFinalize
                  ? "All written questions are checked. Finalize to calculate and release the final result." : "Check every remaining written question to unlock final result release."}
              </p>
            </div>
            <Button
              type="button" disabled={!summary.canFinalize}
              onClick={handleFinalize}
              className="min-h-[44px] w-full sm:w-auto bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50">
              <CheckCircle2 className="h-4 w-4"/>
              {isFinalized ? "Final Result Released" : "Finalize & Release Final Result"}
            </Button>
          </div>
        )}
      </section>
    </TeacherShell>
  );
}
