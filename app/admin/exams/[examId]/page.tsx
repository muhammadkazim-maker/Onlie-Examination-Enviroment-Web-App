"use client";

import * as React from "react";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  Clock,
  Edit3,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  UserCheck,
} from "lucide-react";
import { AdminShell } from "@/components/admin/admin-shell";
import { AdminViolationsPanel } from "@/components/admin/admin-violations-panel";
import { useAuth } from "@/components/providers/auth-provider";
import { ExamPublisher } from "@/components/teacher/exam-publisher";
import { ExamAnalyticsPanel } from "@/components/teacher/teacher-analytics-panels";
import { AnimatedSelect } from "@/components/ui/animated-select";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { ExamQuestionAccuracyItem } from "@/lib/academic-analytics";
import {
  formatDurationReadable,
  getGradingStatusLabel,
  normalizeQuestionToPortal,
  resolveExamReminderSettings,
} from "@/lib/exam-grading";
import {
  evaluateExamScheduleWindow,
  resolveExamOwnerTeacherName,
} from "@/lib/exam-scheduling";
import { hydratePortalAttempt } from "@/lib/teacher-portal-repo";
import { formatDateTime } from "@/lib/utils";
import { isAttemptAwaitingGrading } from "@/lib/utils/exam-grading";
import { resilientFetch } from "@/lib/utils/resilient-fetch";
import type { ExamAttempt, ExamDoc } from "@/types/exam";
import type {
  PortalAttempt,
  PortalExam,
  StudentRecord,
} from "@/types/teacher-portal";

function toPortalExam(doc: ExamDoc): PortalExam {
  const questions = (doc.questions ?? []).map((q, idx) =>
    normalizeQuestionToPortal(q, idx)
  );
  return {
    ...doc,
    status: doc.status ?? "published",
    subject: doc.subject || "General",
    syllabus: doc.syllabus || "",
    assignedClassIds: doc.assignedClassIds ?? [],
    assignedStudentIds: doc.assignedStudentIds ?? [],
    totalMarks:
      doc.totalMarks ?? questions.reduce((s, q) => s + (q.marks || 1), 0),
    mcqCount: questions.filter((q) => q.type !== "written").length,
    writtenCount: questions.filter((q) => q.type === "written").length,
    needsReviewCount: questions.filter((q) => q.reviewStatus === "needs_review")
      .length,
    shuffleQuestions: Boolean(doc.shuffleQuestions),
    shuffleOptions: Boolean(doc.shuffleOptions),
    securitySettings: doc.securitySettings ?? {
      enableVoiceDetection: true,
      enableInFrameFace: true,
      enableFaceTurn: true,
      enableMultiplePeople: true,
      enableUnauthorizedAccess: true,
    },
    reminderSettings: resolveExamReminderSettings(doc),
    resultReleasePolicy: doc.resultReleasePolicy ?? "mcq_immediate_final_manual",
    questions,
  };
}

function AdminExamDetailInner() {
  const params = useParams<{ examId: string }>();
  const router = useRouter();
  const searchParams = useSearchParams();
  const examId = params?.examId ?? "";
  const { getIdToken } = useAuth();

  const [exam, setExam] = React.useState<PortalExam | null>(null);
  const [attempts, setAttempts] = React.useState<PortalAttempt[]>([]);
  const [questionAnalytics, setQuestionAnalytics] = React.useState<
    ExamQuestionAccuracyItem[]
  >([]);
  const [students, setStudents] = React.useState<StudentRecord[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [manualEditing, setManualEditing] = React.useState(false);
  const [reloadTick, setReloadTick] = React.useState(0);

  const [attemptSearch, setAttemptSearch] = React.useState("");
  const [attemptFilter, setAttemptFilter] = React.useState<
    "all" | "attempted" | "not_attempted" | "awaiting_grading" | "finalized"
  >("all");
  const [attemptSort, setAttemptSort] = React.useState<
    "submitted" | "name" | "mcq" | "final"
  >("submitted");

  const editing = manualEditing || searchParams?.get("edit") === "1";

  React.useEffect(() => {
    let active = true;
    async function load() {
      if (reloadTick === 0) {
        setLoading(true);
      } else {
        setRefreshing(true);
      }
      setError(null);
      try {
        const token = await getIdToken();
        if (!token) return;
        const headers = { Authorization: `Bearer ${token}` };

        const [exRes, summaryRes] = await Promise.all([
          resilientFetch(
            `/api/admin/exams?examId=${encodeURIComponent(examId)}&includeQuestions=1`,
            { headers, cache: "no-store" }
          ),
          resilientFetch(
            `/api/exams/${encodeURIComponent(examId)}/attempts-summary`,
            { headers, cache: "no-store" }
          ),
        ]);

        if (!exRes.ok) {
          throw new Error("Failed to load examination.");
        }
        const exJson = (await exRes.json()) as { exams?: ExamDoc[] };
        const found = (exJson.exams ?? []).find((e) => e.id === examId);
        if (!found) {
          throw new Error("Examination not found.");
        }

        const portalExam = toPortalExam(found);

        if (active) {
          setExam(portalExam);
          if (summaryRes.ok) {
            const sJson = (await summaryRes.json()) as {
              students?: StudentRecord[];
              attempts?: ExamAttempt[];
              questionAnalytics?: ExamQuestionAccuracyItem[];
            };
            const stuList = Array.isArray(sJson.students) ? sJson.students : [];
            const stuMap = new Map<string, StudentRecord>();
            for (const s of stuList) stuMap.set(s.id, s);
            setStudents(stuList);
            if (Array.isArray(sJson.questionAnalytics)) {
              setQuestionAnalytics(sJson.questionAnalytics);
            }

            const hydratedAttempts = (
              Array.isArray(sJson.attempts) ? sJson.attempts : []
            ).map((att) => {
              const hydrated = hydratePortalAttempt(att, portalExam, []);
              const stu = stuMap.get(att.studentId);
              return stu
                ? {
                    ...hydrated,
                    studentCode: stu.studentCode || hydrated.studentCode,
                    classId: stu.classId || hydrated.classId,
                    className: stu.className || hydrated.className,
                  }
                : hydrated;
            });
            setAttempts(hydratedAttempts);
          }
        }
      } catch (err) {
        if (active) {
          setError(
            err instanceof Error ? err.message : "Failed to load examination."
          );
        }
      } finally {
        if (active) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [examId, getIdToken, reloadTick]);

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
      if (
        attemptFilter === "awaiting_grading" &&
        !isAttemptAwaitingGrading(att, exam)
      ) {
        return false;
      }
      if (attemptFilter === "finalized" && att.gradingStatus !== "finalized") {
        return false;
      }
      if (q) {
        const hay =
          `${att.studentName ?? ""} ${att.studentCode ?? ""} ${att.className ?? ""} ${att.studentEmail ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      if (attemptSort === "name")
        return (a.studentName ?? "").localeCompare(b.studentName ?? "");
      if (attemptSort === "mcq") return b.mcqPercentage - a.mcqPercentage;
      if (attemptSort === "final")
        return (b.finalPercentage ?? -1) - (a.finalPercentage ?? -1);
      return String(b.submittedAt ?? b.startedAt ?? "").localeCompare(
        String(a.submittedAt ?? a.startedAt ?? "")
      );
    });
    return list;
  }, [attempts, attemptFilter, attemptSearch, attemptSort, exam]);

  const filteredNotAttempted = React.useMemo(() => {
    if (attemptFilter !== "all" && attemptFilter !== "not_attempted") return [];
    const q = attemptSearch.trim().toLowerCase();
    return notAttemptedStudents.filter((s) => {
      if (!q) return true;
      return `${s.name} ${s.studentCode} ${s.className}`.toLowerCase().includes(q);
    });
  }, [notAttemptedStudents, attemptFilter, attemptSearch]);

  if (loading) {
    return (
      <AdminShell
        title="Loading Examination..."
        breadcrumbs={[
          { label: "Overview", href: "/admin" },
          { label: "Exams", href: "/admin/exams" },
          { label: "Inspect" },
        ]}
      >
        <div className="flex items-center justify-center py-20">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
        </div>
      </AdminShell>
    );
  }

  if (error || !exam) {
    return (
      <AdminShell
        title="Examination Unavailable"
        breadcrumbs={[
          { label: "Overview", href: "/admin" },
          { label: "Exams", href: "/admin/exams" },
          { label: "Unavailable" },
        ]}
      >
        <div className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-sm text-rose-800 dark:border-rose-500/30 dark:bg-rose-950/30 dark:text-rose-200">
          {error || "Examination not found."}
        </div>
      </AdminShell>
    );
  }

  if (editing) {
    return (
      <AdminShell
        title={`Edit Exam: ${exam.title}`}
        subtitle="Update questions, schedule window, or security settings. Original teacher attribution is preserved by default."
        breadcrumbs={[
          { label: "Overview", href: "/admin" },
          { label: "Exams", href: "/admin/exams" },
          { label: exam.title },
        ]}
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setManualEditing(false);
              router.replace(`/admin/exams/${exam.id}`);
            }}
          >
            Cancel Edit
          </Button>
        }
      >
        <ExamPublisher
          initialExam={exam}
          adminDelegationMode
          redirectBasePath="/admin/exams"
          onSaved={() => {
            setManualEditing(false);
            setReloadTick((n) => n + 1);
            router.replace(`/admin/exams/${exam.id}`);
          }}
        />
      </AdminShell>
    );
  }

  const win = evaluateExamScheduleWindow(exam);
  const ownerName = resolveExamOwnerTeacherName(exam) || "Faculty";

  return (
    <AdminShell
      title={exam.title}
      subtitle={`${exam.subject} · ${formatDurationReadable(exam.durationMinutes)} · Owner: ${ownerName}`}
      breadcrumbs={[
        { label: "Overview", href: "/admin" },
        { label: "Exams", href: "/admin/exams" },
        { label: exam.title },
      ]}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={refreshing}
            onClick={() => setReloadTick((n) => n + 1)}
          >
            <RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          <Button asChild variant="outline" size="sm">
            <Link href="/admin/exams">
              <ArrowLeft className="h-4 w-4" />
              All Exams
            </Link>
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => setManualEditing(true)}
            className="bg-primary text-white hover:bg-primary-hover"
          >
            <Edit3 className="h-4 w-4" />
            Edit Exam / Schedule
          </Button>
        </div>
      }
    >
      <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4 dark:border-white/[0.10] dark:bg-background">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Badge
              variant={
                win.windowState === "available"
                  ? "success"
                  : win.windowState === "scheduled"
                    ? "warning"
                    : win.windowState === "expired"
                      ? "destructive"
                      : "secondary"
              }
            >
              {win.label}
            </Badge>
            {exam.publishedOnBehalfOfTeacher && (
              <Badge variant="outline">Published by Admin</Badge>
            )}
            <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 dark:text-slate-300">
              <UserCheck className="h-3.5 w-3.5 text-primary" />
              Responsible Teacher: {ownerName}
            </span>
          </div>
          <span className="inline-flex items-center gap-1.5 text-xs text-slate-500 tabular-nums dark:text-slate-400">
            <CalendarClock className="h-3.5 w-3.5" />
            {exam.scheduledAt
              ? `Starts ${formatDateTime(exam.scheduledAt)}`
              : "Opened immediately"}
            {" · "}
            {exam.scheduledEndAt
              ? `Expires ${formatDateTime(exam.scheduledEndAt)}`
              : "No expiry"}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4 border-t border-slate-100 pt-4 dark:border-white/[0.08] tabular-nums">
          <div>
            <p className="text-xs text-slate-500">Duration</p>
            <p className="mt-1 text-base font-bold text-slate-900 dark:text-white flex items-center gap-1">
              <Clock className="h-4 w-4 text-primary" />
              {formatDurationReadable(exam.durationMinutes)}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Questions</p>
            <p className="mt-1 text-base font-bold text-slate-900 dark:text-white">
              {exam.questions.length} ({exam.mcqCount} MCQ / {exam.writtenCount}{" "}
              Written)
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Total Marks</p>
            <p className="mt-1 text-base font-bold text-slate-900 dark:text-white">
              {exam.totalMarks}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Attempts Logged</p>
            <p className="mt-1 text-base font-bold text-slate-900 dark:text-white">
              {attempts.length}
            </p>
          </div>
        </div>

        <div className="border-t border-slate-100 pt-4 space-y-2.5 dark:border-white/[0.08] text-xs">
          <p className="font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
            <ShieldCheck className="h-4 w-4 text-primary" />
            Configured Security &amp; Proctoring
          </p>
          {(() => {
            const resolvedReminders = resolveExamReminderSettings(exam);
            const securityItems = [
              { label: "Voice Violation Detection", enabled: exam.securitySettings.enableVoiceDetection },
              { label: "In-Frame Face Detection", enabled: exam.securitySettings.enableInFrameFace },
              { label: "Face-Turn Detection", enabled: exam.securitySettings.enableFaceTurn },
              { label: "Multiple People Detection", enabled: exam.securitySettings.enableMultiplePeople },
              { label: "Unauthorized Access Detection", enabled: exam.securitySettings.enableUnauthorizedAccess },
            ];
            const reminderItems = [
              { label: "Proctoring Reminders (Master)", enabled: resolvedReminders.enableReminders },
              {
                label: "Lighting & Face Clarity Reminder",
                enabled: resolvedReminders.enableReminders && resolvedReminders.lightingReminder,
              },
              {
                label: "Moderate Head-Turn Reminder",
                enabled: resolvedReminders.enableReminders && resolvedReminders.headTurnReminder,
              },
              {
                label: "Camera Centering Reminder",
                enabled: resolvedReminders.enableReminders && resolvedReminders.frameCenterReminder,
              },
            ];
            return (
              <div className="space-y-2">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5">
                  {securityItems.map((s) => (
                    <div
                      key={s.label}
                      className="flex items-start justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-950"
                    >
                      <span className="leading-snug text-slate-700 dark:text-slate-300">
                        {s.label}
                      </span>
                      <span
                        className={`shrink-0 ${
                          s.enabled
                            ? "font-semibold text-emerald-700 dark:text-emerald-400"
                            : "text-slate-400"
                        }`}
                      >
                        {s.enabled ? "On" : "Off"}
                      </span>
                    </div>
                  ))}
                </div>
                <p className="pt-1 text-xs font-semibold text-slate-600 dark:text-slate-300">
                  Proctoring Reminders (Auto-escalate after 5 min)
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-1.5">
                  {reminderItems.map((r) => (
                    <div
                      key={r.label}
                      className="flex items-start justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-950"
                    >
                      <span className="leading-snug text-slate-700 dark:text-slate-300">
                        {r.label}
                      </span>
                      <span
                        className={`shrink-0 ${
                          r.enabled
                            ? "font-semibold text-emerald-700 dark:text-emerald-400"
                            : "text-slate-400"
                        }`}
                      >
                        {r.enabled ? "On" : "Off"}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            );
          })()}
        </div>
      </section>

      {/* Student Attempts & Verified Scores Table */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4 dark:border-white/[0.10] dark:bg-background">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <h2 className="portal-display text-lg font-bold text-slate-900 dark:text-white">
              Student Attempts
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              {attempts.length} attempted · {notAttemptedStudents.length} not attempted · Click any student to inspect answers, marks breakdown, and proctoring logs.
            </p>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 md:flex md:flex-wrap md:items-center">
            <div className="relative sm:col-span-3 md:col-span-1 md:w-48">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 md:h-3.5 md:w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={attemptSearch}
                onChange={(e) => setAttemptSearch(e.target.value)}
                placeholder="Search student..."
                aria-label="Search student attempts"
                className="h-11 md:h-9 w-full rounded-xl border border-slate-200 bg-slate-50 pl-9 md:pl-8 pr-3 text-xs dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <AnimatedSelect
              value={attemptFilter}
              onChange={(val) => setAttemptFilter(val as typeof attemptFilter)}
              ariaLabel="Filter student attempts"
              size="sm"
              className="w-full md:w-44"
              fullWidth
              options={[
                { value: "all", label: "All" },
                { value: "attempted", label: "Attempted" },
                { value: "not_attempted", label: "Not Attempted" },
                { value: "awaiting_grading", label: "Awaiting Grading" },
                { value: "finalized", label: "Final Result Released" },
              ]}
            />
            <AnimatedSelect
              value={attemptSort}
              onChange={(val) => setAttemptSort(val as typeof attemptSort)}
              ariaLabel="Sort student attempts"
              size="sm"
              align="right"
              className="w-full md:w-40"
              fullWidth
              options={[
                { value: "submitted", label: "Sort: Latest" },
                { value: "name", label: "Sort: Name" },
                { value: "mcq", label: "Sort: MCQ Score" },
                { value: "final", label: "Sort: Final Score" },
              ]}
            />
          </div>
        </div>

        {filteredAttempts.length === 0 && filteredNotAttempted.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 py-10 text-center text-xs text-slate-500 dark:border-slate-800">
            No student attempts match the current filter.
          </div>
        ) : (
          <>
            {/* Mobile Cards */}
            <div className="space-y-3 md:hidden">
              {filteredAttempts.map((att) => {
                const writtenTotal = exam.writtenCount;
                const writtenGraded =
                  typeof att.writtenGradedCount === "number"
                    ? att.writtenGradedCount
                    : Object.values(att.writtenGrades).filter(
                        (g) => g.status === "graded"
                      ).length;
                const isFinal = att.gradingStatus === "finalized";
                const eventCount =
                  typeof att.violationCount === "number"
                    ? Math.max(att.violationCount, att.strikeCount || 0)
                    : att.securityEvents.length || att.strikeCount || 0;
                return (
                  <Link
                    key={att.id}
                    href={`/admin/records/attempts/${att.id}`}
                    className="block rounded-xl border border-slate-200/90 bg-slate-50/50 p-4 space-y-3 transition-colors hover:border-primary/45 dark:border-slate-800 dark:bg-slate-950/50"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className="truncate text-sm font-bold text-primary">
                            {att.studentName || "Student"}
                          </p>
                          {(att.attemptNumber ?? 1) > 1 && (
                            <Badge variant="secondary" className="text-xs px-1.5 py-0">
                              Attempt #{att.attemptNumber}
                            </Badge>
                          )}
                        </div>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          {att.studentCode || att.studentId}
                          {att.className ? ` · ${att.className}` : ""}
                        </p>
                      </div>
                      <Badge
                        variant={
                          isFinal
                            ? att.finalPassed
                              ? "success"
                              : "destructive"
                            : "warning"
                        }
                        className="shrink-0"
                      >
                        {isFinal
                          ? att.finalPassed
                            ? "Final · Pass"
                            : "Final · Fail"
                          : getGradingStatusLabel(att.gradingStatus)}
                      </Badge>
                    </div>
                    <div className="grid grid-cols-2 gap-2.5 text-xs tabular-nums border-t border-slate-200/70 pt-2.5 dark:border-slate-800">
                      <div>
                        <p className="text-xs text-slate-500">MCQ Score</p>
                        <p className="font-semibold text-slate-900 dark:text-white">
                          {att.mcqMaxMarks > 0
                            ? `${att.mcqScore}/${att.mcqMaxMarks} (${att.mcqPercentage}%)`
                            : " — "}
                        </p>
                      </div>
                      <div>
                        <p className="text-xs text-slate-500">Final Score</p>
                        <p className="font-bold text-slate-900 dark:text-white">
                          {isFinal &&
                          att.finalScore !== null &&
                          att.finalPercentage !== null ? (
                            `${att.finalScore}/${exam.totalMarks} (${att.finalPercentage}%)`
                          ) : (
                            <span className="font-medium text-amber-700 dark:text-amber-400">
                              Pending
                            </span>
                          )}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                      <span>
                        {writtenTotal > 0
                          ? `${writtenGraded}/${writtenTotal} written graded`
                          : "MCQ-only"}
                        {eventCount > 0
                          ? ` · ${eventCount} event${eventCount === 1 ? "" : "s"}`
                          : ""}
                      </span>
                      <span className="inline-flex items-center gap-1 font-semibold text-primary">
                        Inspect
                        <ArrowRight className="h-3 w-3" />
                      </span>
                    </div>
                  </Link>
                );
              })}
            </div>

            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto py-2">
              <table className="w-full min-w-[760px] text-left text-xs">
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
                    const writtenGraded =
                      typeof att.writtenGradedCount === "number"
                        ? att.writtenGradedCount
                        : Object.values(att.writtenGrades).filter(
                            (g) => g.status === "graded"
                          ).length;
                    const isFinal = att.gradingStatus === "finalized";
                    const eventCount =
                      typeof att.violationCount === "number"
                        ? Math.max(att.violationCount, att.strikeCount || 0)
                        : att.securityEvents.length || att.strikeCount || 0;
                    return (
                      <tr
                        key={att.id}
                        className="hover:bg-slate-50/80 dark:hover:bg-slate-800/30 transition-colors"
                      >
                        <td className="py-3 pr-4">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Link
                              href={`/admin/records/attempts/${att.id}`}
                              className="font-semibold text-primary hover:underline inline-flex items-center gap-1"
                            >
                              {att.studentName || "Student"}
                              <ArrowRight className="h-3 w-3" />
                            </Link>
                            {((att.attemptNumber ?? 1) > 1 ||
                              attempts.filter((x) => x.studentId === att.studentId)
                                .length > 1) && (
                              <Badge variant="secondary" className="text-xs px-1.5 py-0">
                                Attempt #{att.attemptNumber ?? 1}
                              </Badge>
                            )}
                          </div>
                          <p className="text-xs text-slate-400">
                            {att.studentCode || att.studentId}
                          </p>
                        </td>
                        <td className="py-3 px-3 text-slate-600 dark:text-slate-300">
                          {att.className || " — "}
                        </td>
                        <td className="py-3 px-3 text-slate-500">
                          {formatDateTime(att.submittedAt || att.startedAt)}
                        </td>
                        <td className="py-3 px-3 font-medium text-slate-900 dark:text-white">
                          {att.mcqMaxMarks > 0
                            ? `${att.mcqScore}/${att.mcqMaxMarks} (${att.mcqPercentage}%)`
                            : " — "}
                        </td>
                        <td className="py-3 px-3 text-slate-600 dark:text-slate-300">
                          {writtenTotal > 0
                            ? `${writtenGraded}/${writtenTotal} written graded`
                            : "MCQ-only"}
                        </td>
                        <td className="py-3 px-3 font-bold text-slate-900 dark:text-white">
                          {isFinal &&
                          att.finalScore !== null &&
                          att.finalPercentage !== null ? (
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
                        </td>
                        <td className="py-3 pl-3 text-right text-slate-600 dark:text-slate-300">
                          {eventCount}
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
                        <p className="text-xs">{stu.studentCode}</p>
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
          </>
        )}
      </section>

      <ExamAnalyticsPanel
        exam={exam}
        attempts={attempts}
        totalAssignedCount={Math.max(
          exam.assignedStudentIds.length,
          assignedStudentList.length
        )}
        serverQuestionAnalytics={questionAnalytics}
      />

      <AdminViolationsPanel
        fixedExamId={exam.id}
        compact
        title="Exam Violations & Evidence Snapshots"
        subtitle={`Proctoring violations logged for "${exam.title}" (Owner: ${ownerName}). Snapshots load strictly on demand when clicked.`}
      />
    </AdminShell>
  );
}

export default function AdminExamDetailPage() {
  return (
    <React.Suspense
      fallback={
        <AdminShell
          title="Loading Examination..."
          breadcrumbs={[
            { label: "Overview", href: "/admin" },
            { label: "Exams", href: "/admin/exams" },
            { label: "Inspect" },
          ]}
        >
          <div className="flex items-center justify-center py-20">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
          </div>
        </AdminShell>
      }
    >
      <AdminExamDetailInner />
    </React.Suspense>
  );
}
