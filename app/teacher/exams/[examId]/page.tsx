"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ArrowRight,
  CheckCircle2,
  Clock,
  Edit3,
  Loader2,
  Lock,
  Radio,
  Search,
  ShieldCheck,
  Users,
} from "lucide-react";
import { useAuth } from "@/components/providers/auth-provider";
import { ExamPublisher } from "@/components/teacher/exam-publisher";
import { TeacherShell } from "@/components/teacher/teacher-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  formatDurationReadable,
  getGradingStatusLabel,
} from "@/lib/exam-grading";
import {
  loadPortalExamById,
  readLocalDevStore,
  subscribeLocalDevStore,
  subscribePortalExamAttempts,
} from "@/lib/teacher-portal-repo";
import { formatDateTime } from "@/lib/utils";
import type {
  PortalAttempt,
  PortalExam,
  SchoolClass,
  StudentRecord,
} from "@/types/teacher-portal";

export default function ExamDetailsPage() {
  const params = useParams<{ examId: string }>();
  const examId = params.examId;
  const { isConfigured } = useAuth();

  const [exam, setExam] = React.useState<PortalExam | null>(null);
  const [attempts, setAttempts] = React.useState<PortalAttempt[]>([]);
  const [classes, setClasses] = React.useState<SchoolClass[]>([]);
  const [students, setStudents] = React.useState<StudentRecord[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [editingDraft, setEditingDraft] = React.useState(false);

  const [attemptSearch, setAttemptSearch] = React.useState("");
  const [attemptFilter, setAttemptFilter] = React.useState<
    "all" | "attempted" | "not_attempted" | "mcq_available" | "awaiting_grading" | "finalized"
  >("all");
  const [attemptSort, setAttemptSort] = React.useState<"name" | "submitted" | "mcq" | "final">("submitted");

  React.useEffect(() => {
    let active = true;
    const syncLocal = () => {
      const store = readLocalDevStore();
      setClasses(store.classes);
      setStudents(store.students);
    };
    syncLocal();
    const unsubLocal = subscribeLocalDevStore(syncLocal);

    (async () => {
      try {
        const fetched = await loadPortalExamById(examId);
        if (!active) return;
        if (!fetched) {
          setError("Examination not found.");
        } else {
          setExam(fetched);
        }
      } catch (err) {
        if (active) {
          setError(err instanceof Error ? err.message : "Failed to load examination.");
        }
      } finally {
        if (active) setLoading(false);
      }
    })();

    return () => {
      active = false;
      unsubLocal();
    };
  }, [examId]);

  React.useEffect(() => {
    if (!exam) return;
    return subscribePortalExamAttempts(
      exam,
      isConfigured,
      (list) => setAttempts(list),
      (err) => console.warn("Attempt subscription issue:", err.message)
    );
  }, [exam, isConfigured]);

  const classMap = React.useMemo(() => {
    const m = new Map<string, SchoolClass>();
    for (const c of classes) m.set(c.id, c);
    return m;
  }, [classes]);

  const assignedStudentList = React.useMemo(() => {
    if (!exam) return [];
    if (exam.assignedStudentIds.length > 0) {
      const idSet = new Set(exam.assignedStudentIds);
      return students.filter((s) => idSet.has(s.id));
    }
    const cSet = new Set(exam.assignedClassIds);
    return students.filter((s) => cSet.has(s.classId));
  }, [exam, students]);

  const attemptedStudentIds = React.useMemo(
    () => new Set(attempts.map((a) => a.studentId)),
    [attempts]
  );

  const notAttemptedStudents = React.useMemo(
    () => assignedStudentList.filter((s) => !attemptedStudentIds.has(s.id)),
    [assignedStudentList, attemptedStudentIds]
  );

  const filteredAttempts = React.useMemo(() => {
    const q = attemptSearch.trim().toLowerCase();
    const list = attempts.filter((att) => {
      if (attemptFilter === "not_attempted") return false;
      if (attemptFilter === "mcq_available" && att.mcqMaxMarks <= 0) return false;
      if (
        attemptFilter === "awaiting_grading" &&
        att.gradingStatus !== "awaiting_manual_grading" &&
        att.gradingStatus !== "partially_graded" &&
        att.gradingStatus !== "ready_for_finalization"
      ) {
        return false;
      }
      if (attemptFilter === "finalized" && att.gradingStatus !== "finalized") {
        return false;
      }
      if (q) {
        const hay = `${att.studentName ?? ""} ${att.studentCode ?? ""} ${att.className ?? ""} ${att.studentEmail ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      if (attemptSort === "name") return (a.studentName ?? "").localeCompare(b.studentName ?? "");
      if (attemptSort === "mcq") return b.mcqPercentage - a.mcqPercentage;
      if (attemptSort === "final") return (b.finalPercentage ?? -1) - (a.finalPercentage ?? -1);
      return String(b.submittedAt ?? "").localeCompare(String(a.submittedAt ?? ""));
    });
    return list;
  }, [attempts, attemptFilter, attemptSearch, attemptSort]);

  const filteredNotAttempted = React.useMemo(() => {
    if (attemptFilter !== "all" && attemptFilter !== "not_attempted") return [];
    const q = attemptSearch.trim().toLowerCase();
    return notAttemptedStudents.filter((s) => {
      if (!q) return true;
      return `${s.name} ${s.studentCode} ${s.className}`.toLowerCase().includes(q);
    });
  }, [notAttemptedStudents, attemptFilter, attemptSearch]);

  const canEditDraft = Boolean(exam && exam.status === "draft" && attempts.length === 0);

  if (loading) {
    return (
      <TeacherShell
        title="Loading Examination..."
        breadcrumbs={[
          { label: "Dashboard", href: "/teacher" },
          { label: "Published Exams", href: "/teacher/exams" },
          { label: "Details" },
        ]}
      >
        <div className="flex items-center justify-center py-24">
          <Loader2 className="h-8 w-8 animate-spin text-indigo-600" />
        </div>
      </TeacherShell>
    );
  }

  if (error || !exam) {
    return (
      <TeacherShell
        title="Examination Unavailable"
        breadcrumbs={[
          { label: "Dashboard", href: "/teacher" },
          { label: "Published Exams", href: "/teacher/exams" },
          { label: "Not Found" },
        ]}
      >
        <div className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">
          {error || "Examination could not be loaded."}
        </div>
      </TeacherShell>
    );
  }

  if (editingDraft && canEditDraft) {
    return (
      <TeacherShell
        title={`Edit Draft: ${exam.title}`}
        subtitle="Modify draft questions, marks, shuffle flags, and security settings before publishing"
        breadcrumbs={[
          { label: "Dashboard", href: "/teacher" },
          { label: "Published Exams", href: "/teacher/exams" },
          { label: exam.title },
        ]}
        actions={
          <Button variant="outline" size="sm" onClick={() => setEditingDraft(false)}>
            Cancel Edit
          </Button>
        }
      >
        <ExamPublisher initialExam={exam} />
      </TeacherShell>
    );
  }

  const securityItems = [
    { label: "Voice Violation Detection", enabled: exam.securitySettings.enableVoiceDetection },
    { label: "In-Frame Face Detection", enabled: exam.securitySettings.enableInFrameFace },
    { label: "Face-Turn Detection", enabled: exam.securitySettings.enableFaceTurn },
    { label: "Multiple People Detection", enabled: exam.securitySettings.enableMultiplePeople },
    { label: "Unauthorized Access Detection", enabled: exam.securitySettings.enableUnauthorizedAccess },
  ];

  return (
    <TeacherShell
      title={exam.title}
      subtitle={`${exam.subject} · ${formatDurationReadable(exam.durationMinutes)} · Pass: ${exam.passingScorePercent}%`}
      breadcrumbs={[
        { label: "Dashboard", href: "/teacher" },
        { label: "Published Exams", href: "/teacher/exams" },
        { label: exam.title },
      ]}
      actions={
        <div className="flex items-center gap-2">
          {canEditDraft ? (
            <Button size="sm" variant="outline" onClick={() => setEditingDraft(true)}>
              <Edit3 className="h-3.5 w-3.5" />
              Edit Draft
            </Button>
          ) : (
            <Button asChild size="sm" variant="outline">
              <Link href={`/teacher/war-room?examId=${exam.id}`}>
                <Radio className="h-3.5 w-3.5" />
                Live War Room
              </Link>
            </Button>
          )}
        </div>
      }
    >
      {/* 1. EXAM OVERVIEW */}
      <section className="rounded-2xl border border-slate-200/80 bg-white p-6 space-y-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={exam.status === "draft" ? "warning" : "success"}>
              {exam.status.replace("_", " ")}
            </Badge>
            {exam.isDemo && <Badge variant="warning">Local Dev Demo</Badge>}
            {!canEditDraft && (
              <span className="inline-flex items-center gap-1 text-xs text-slate-500">
                <Lock className="h-3 w-3" />
                Question structure locked to protect grading integrity
              </span>
            )}
          </div>
          <span className="text-xs text-slate-500 tabular-nums">
            Published: {formatDateTime(exam.publishedAt || exam.createdAt)}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6 border-y border-slate-100 py-4 dark:border-slate-800 tabular-nums">
          <div>
            <p className="text-xs text-slate-500">Duration</p>
            <p className="mt-1 text-base font-bold text-slate-900 dark:text-white flex items-center gap-1">
              <Clock className="h-4 w-4 text-indigo-500" />
              {formatDurationReadable(exam.durationMinutes)}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Passing Score</p>
            <p className="mt-1 text-base font-bold text-slate-900 dark:text-white">
              {exam.passingScorePercent}%
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Total Marks</p>
            <p className="mt-1 text-base font-bold text-slate-900 dark:text-white">
              {exam.totalMarks}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">MCQs</p>
            <p className="mt-1 text-base font-bold text-indigo-600 dark:text-indigo-400">
              {exam.mcqCount}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Written</p>
            <p className="mt-1 text-base font-bold text-teal-600 dark:text-teal-400">
              {exam.writtenCount}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Assigned</p>
            <p className="mt-1 text-base font-bold text-slate-900 dark:text-white flex items-center gap-1">
              <Users className="h-4 w-4 text-teal-500" />
              {assignedStudentList.length}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 text-xs">
          <div className="space-y-2">
            <p className="font-semibold text-slate-700 dark:text-slate-200">
              Syllabus & Classes
            </p>
            <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
              {exam.syllabus || "No syllabus details provided."}
            </p>
            {exam.assignedClassIds.length > 0 && (
              <p className="text-slate-500">
                Classes:{" "}
                {exam.assignedClassIds
                  .map((cid) => classMap.get(cid)?.name || cid)
                  .join(" · ")}
              </p>
            )}
            <p className="text-slate-500">
              Shuffle Questions: <strong>{exam.shuffleQuestions ? "Enabled" : "Off"}</strong>
              {" · "}
              Shuffle Options: <strong>{exam.shuffleOptions ? "Enabled" : "Off"}</strong>
            </p>
          </div>

          <div className="space-y-2">
            <p className="font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
              <ShieldCheck className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
              Configured Security & Proctoring
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              {securityItems.map((s) => (
                <div
                  key={s.label}
                  className="flex items-center justify-between rounded-lg bg-slate-50 px-2.5 py-1.5 dark:bg-slate-950"
                >
                  <span className="truncate mr-2 text-slate-700 dark:text-slate-300">
                    {s.label}
                  </span>
                  <span
                    className={
                      s.enabled
                        ? "font-semibold text-emerald-700 dark:text-emerald-400"
                        : "text-slate-400"
                    }
                  >
                    {s.enabled ? "On" : "Off"}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* 2. STUDENT ATTEMPTS SECTION */}
      <section className="rounded-2xl border border-slate-200/80 bg-white p-6 space-y-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <h2 className="portal-display text-lg font-bold text-slate-900 dark:text-white">
              Student Attempts
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              {attempts.length} attempted · {notAttemptedStudents.length} not attempted · Provisional MCQ scores are strictly separated from finalized results.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={attemptSearch}
                onChange={(e) => setAttemptSearch(e.target.value)}
                placeholder="Search student..."
                className="h-9 rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-3 text-xs dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <select
              value={attemptFilter}
              onChange={(e) => setAttemptFilter(e.target.value as typeof attemptFilter)}
              className="h-9 rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-medium dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="all">All</option>
              <option value="attempted">Attempted</option>
              <option value="not_attempted">Not Attempted</option>
              <option value="mcq_available">MCQ Available</option>
              <option value="awaiting_grading">Awaiting Grading</option>
              <option value="finalized">Final Result Released</option>
            </select>
            <select
              value={attemptSort}
              onChange={(e) => setAttemptSort(e.target.value as typeof attemptSort)}
              className="h-9 rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-medium dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="submitted">Sort: Latest</option>
              <option value="name">Sort: Name</option>
              <option value="mcq">Sort: MCQ Score</option>
              <option value="final">Sort: Final Score</option>
            </select>
          </div>
        </div>

        {filteredAttempts.length === 0 && filteredNotAttempted.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 py-10 text-center text-xs text-slate-500 dark:border-slate-800">
            No student attempts match the current filter.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[780px] text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800">
                  <th className="py-2.5 pr-4 font-semibold">Student</th>
                  <th className="py-2.5 px-3 font-semibold">Class</th>
                  <th className="py-2.5 px-3 font-semibold">Submitted</th>
                  <th className="py-2.5 px-3 font-semibold">MCQ Score</th>
                  <th className="py-2.5 px-3 font-semibold">Written Grading</th>
                  <th className="py-2.5 px-3 font-semibold">Final Score</th>
                  <th className="py-2.5 px-3 font-semibold">Status</th>
                  <th className="py-2.5 pl-3 text-right font-semibold">Events</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 tabular-nums">
                {filteredAttempts.map((att) => {
                  const writtenTotal = exam.writtenCount;
                  const writtenGraded = Object.values(att.writtenGrades).filter(
                    (g) => g.status === "graded"
                  ).length;
                  const isFinal = att.gradingStatus === "finalized";
                  return (
                    <tr
                      key={att.id}
                      className="hover:bg-slate-50/80 dark:hover:bg-slate-800/30 transition-colors"
                    >
                      <td className="py-3 pr-4">
                        <Link
                          href={`/teacher/exams/${exam.id}/attempts/${att.id}`}
                          className="font-semibold text-indigo-700 hover:underline dark:text-indigo-300 inline-flex items-center gap-1"
                        >
                          {att.studentName || "Student"}
                          <ArrowRight className="h-3 w-3" />
                        </Link>
                        <p className="text-[11px] text-slate-400">
                          {att.studentCode || att.studentId}
                        </p>
                      </td>
                      <td className="py-3 px-3 text-slate-600 dark:text-slate-300">
                        {att.className || "—"}
                      </td>
                      <td className="py-3 px-3 text-slate-500">
                        {formatDateTime(att.submittedAt || att.startedAt)}
                      </td>
                      <td className="py-3 px-3 font-medium text-slate-900 dark:text-white">
                        {att.mcqMaxMarks > 0
                          ? `${att.mcqScore}/${att.mcqMaxMarks} (${att.mcqPercentage}%)`
                          : "—"}
                      </td>
                      <td className="py-3 px-3 text-slate-600 dark:text-slate-300">
                        {writtenTotal > 0
                          ? `${writtenGraded}/${writtenTotal} written graded`
                          : "MCQ-only"}
                      </td>
                      <td className="py-3 px-3 font-bold text-slate-900 dark:text-white">
                        {isFinal && att.finalScore !== null && att.finalPercentage !== null ? (
                          <span>
                            {att.finalScore}/{exam.totalMarks} ({att.finalPercentage}%)
                          </span>
                        ) : (
                          <span className="font-normal text-amber-700 dark:text-amber-400">
                            Pending
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-3">
                        <div className="flex flex-wrap items-center gap-1">
                          <Badge
                            variant={
                              isFinal
                                ? att.finalPassed
                                  ? "success"
                                  : "destructive"
                                : "warning"
                            }
                          >
                            {isFinal
                              ? att.finalPassed
                                ? "Final · Pass"
                                : "Final · Fail"
                              : getGradingStatusLabel(att.gradingStatus)}
                          </Badge>
                        </div>
                      </td>
                      <td className="py-3 pl-3 text-right text-slate-600 dark:text-slate-300">
                        {att.securityEvents.length || att.strikeCount || 0}
                      </td>
                    </tr>
                  );
                })}

                {filteredNotAttempted.map((stu) => (
                  <tr key={`not_${stu.id}`} className="text-slate-400">
                    <td className="py-3 pr-4">
                      <p className="font-medium text-slate-600 dark:text-slate-300">
                        {stu.name}
                      </p>
                      <p className="text-[11px]">{stu.studentCode}</p>
                    </td>
                    <td className="py-3 px-3">{stu.className}</td>
                    <td className="py-3 px-3">—</td>
                    <td className="py-3 px-3">—</td>
                    <td className="py-3 px-3">—</td>
                    <td className="py-3 px-3">—</td>
                    <td className="py-3 px-3">
                      <Badge variant="secondary">Not Attempted</Badge>
                    </td>
                    <td className="py-3 pl-3 text-right">—</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 3. QUESTIONS SECTION */}
      <section className="rounded-2xl border border-slate-200/80 bg-white p-6 space-y-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="portal-display text-lg font-bold text-slate-900 dark:text-white">
              Examination Questions ({exam.questions.length})
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Teacher-authorized view showing verified answer keys and written marking rubrics.
            </p>
          </div>
        </div>

        <div className="space-y-3">
          {exam.questions.map((q, idx) => (
            <div
              key={q.id}
              className="rounded-xl border border-slate-200/80 p-4 space-y-2.5 dark:border-slate-800"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-bold text-slate-500 tabular-nums">
                    Question {idx + 1}
                  </span>
                  <Badge variant={q.type === "written" ? "warning" : "default"}>
                    {q.type === "written" ? "Written Response" : "MCQ"}
                  </Badge>
                  {q.reviewStatus === "needs_review" && (
                    <Badge variant="warning">Needs Review</Badge>
                  )}
                </div>
                <span className="text-xs font-semibold text-slate-600 dark:text-slate-300 tabular-nums">
                  {q.marks} mark{q.marks === 1 ? "" : "s"}
                </span>
              </div>

              <p className="text-sm font-medium text-slate-900 dark:text-white whitespace-pre-wrap">
                {q.text}
              </p>

              {q.type === "mcq" ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                  {q.optionObjects.map((opt, optIdx) => {
                    const isCorrect = opt.id === q.correctOptionId;
                    return (
                      <div
                        key={opt.id}
                        className={`flex items-center justify-between rounded-lg border px-3 py-2 text-xs ${
                          isCorrect
                            ? "border-emerald-300 bg-emerald-50 text-emerald-900 font-semibold dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200"
                            : "border-slate-200 text-slate-700 dark:border-slate-800 dark:text-slate-300"
                        }`}
                      >
                        <span>
                          <span className="font-bold mr-1.5">
                            {String.fromCharCode(65 + optIdx)}.
                          </span>
                          {opt.text}
                        </span>
                        {isCorrect && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 text-xs">
                  {q.markingRubric && (
                    <div className="rounded-lg bg-amber-50/70 p-3 text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                      <p className="font-semibold mb-0.5">Marking Rubric</p>
                      <p>{q.markingRubric}</p>
                    </div>
                  )}
                  {q.expectedAnswer && (
                    <div className="rounded-lg bg-slate-50 p-3 text-slate-700 dark:bg-slate-950 dark:text-slate-300">
                      <p className="font-semibold mb-0.5">Expected Answer</p>
                      <p>{q.expectedAnswer}</p>
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      </section>
    </TeacherShell>
  );
}
