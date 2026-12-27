"use client";

import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  Clock,
  Edit3,
  Loader2,
  Lock,
  Radio,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  Users,
} from "lucide-react";
import { useAuth } from "@/components/providers/auth-provider";
import { DeleteExamDialog } from "@/components/teacher/delete-exam-dialog";
import { ExamPublisher } from "@/components/teacher/exam-publisher";
import { ExamAnalyticsPanel } from "@/components/teacher/teacher-analytics-panels";
import { TeacherShell } from "@/components/teacher/teacher-shell";
import { AnimatedSelect } from "@/components/ui/animated-select";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  normalizeExamRetakePolicy,
  type ExamQuestionAccuracyItem,
} from "@/lib/academic-analytics";
import {
  formatDurationReadable,
  getGradingStatusLabel,
  resolveExamReminderSettings,
} from "@/lib/exam-grading";
import {
  evaluateExamScheduleWindow,
  isExamOwnedByTeacher,
} from "@/lib/exam-scheduling";
import { partitionQuestionsTwoPhase } from "@/lib/mcq-randomizer";
import {
  deletePortalExam,
  hydratePortalAttempt,
  loadPortalExamById,
  subscribePortalExamAttempts,
} from "@/lib/teacher-portal-repo";
import { formatDateTime } from "@/lib/utils";
import { sortSchoolClasses } from "@/lib/utils/class-order";
import { isAttemptAwaitingGrading } from "@/lib/utils/exam-grading";
import { resilientFetch } from "@/lib/utils/resilient-fetch";
import type { ExamAttempt } from "@/types/exam";
import type {
  PortalAttempt,
  PortalExam,
  SchoolClass,
  StudentRecord,
} from "@/types/teacher-portal";

export default function ExamDetailsPage() {
  const params = useParams<{ examId: string }>();
  const router = useRouter();
  const examId = params.examId;
  const { profile, isConfigured, getIdToken } = useAuth();

  const [exam, setExam] = React.useState<PortalExam | null>(null);
  const [attempts, setAttempts] = React.useState<PortalAttempt[]>([]);
  const [questionAnalytics, setQuestionAnalytics] = React.useState<
    ExamQuestionAccuracyItem[]
  >([]);
  const [classes, setClasses] = React.useState<SchoolClass[]>([]);
  const [students, setStudents] = React.useState<StudentRecord[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [editingDraft, setEditingDraft] = React.useState(false);

  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);
  const [deleteError, setDeleteError] = React.useState<string | null>(null);
  const [toastError, setToastError] = React.useState<string | null>(null);

  const [attemptSearch, setAttemptSearch] = React.useState("");
  const [attemptFilter, setAttemptFilter] = React.useState<
  "all"| "attempted"| "not_attempted"| "mcq_available"| "awaiting_grading"| "finalized">("all");
  const [attemptSort, setAttemptSort] = React.useState<"name"| "submitted"| "mcq"| "final">("submitted");
  const [reloadTick, setReloadTick] = React.useState(0);
  const [refreshing, setRefreshing] = React.useState(false);
  const [summaryLoadedFromServer, setSummaryLoadedFromServer] = React.useState(false);

  const handleConfirmDelete = async () => {
    if (!exam || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    setToastError(null);
    try {
      await deletePortalExam(
        exam,
        attempts.map((a) => a.id)
      );
      setDeleteOpen(false);
      try {
        window.sessionStorage.setItem("sentinelexam_deleted_exam_toast", exam.title);
      } catch {
        // Ignore storage restrictions
      }
      router.replace("/teacher/exams");
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "Failed to delete exam. Please check your connection and try again.";
      setDeleteError(msg);
      setToastError(msg);
    } finally {
      setDeleting(false);
    }
  };

  React.useEffect(() => {
    let active = true;

    (async () => {
      if (reloadTick > 0) setRefreshing(true);
      try {
        const token = await getIdToken();
        const [fetched, summaryRes] = await Promise.all([
          loadPortalExamById(examId),
          token
            ? resilientFetch(
                `/api/exams/${encodeURIComponent(examId)}/attempts-summary`,
                {
                  headers: { Authorization: `Bearer ${token}` },
                  cache: "no-store",
                }
              )
            : Promise.resolve(null),
        ]);

        if (!active) return;

        if (!fetched) {
          setError("Examination not found.");
          return;
        }
        if (
          profile?.uid &&
          profile.role !== "admin" &&
          !isExamOwnedByTeacher(fetched, profile.uid)
        ) {
          setError("You do not have permission to view or manage another teacher's examination.");
          return;
        }

        setExam(fetched);

        if (summaryRes?.ok) {
          const sJson = (await summaryRes.json()) as {
            classes?: SchoolClass[];
            students?: StudentRecord[];
            attempts?: ExamAttempt[];
            questionAnalytics?: ExamQuestionAccuracyItem[];
          };
          if (Array.isArray(sJson.classes)) setClasses(sJson.classes);
          if (Array.isArray(sJson.students)) setStudents(sJson.students);
          if (Array.isArray(sJson.questionAnalytics)) {
            setQuestionAnalytics(sJson.questionAnalytics);
          }
          const hydratedAttempts = (
            Array.isArray(sJson.attempts) ? sJson.attempts : []
          ).map((att) => hydratePortalAttempt(att, fetched, []));
          setAttempts(hydratedAttempts);
          setSummaryLoadedFromServer(true);
        } else {
          setSummaryLoadedFromServer(false);
        }
      } catch (err) {
        if (active) {
          setError(err instanceof Error ? err.message : "Failed to load examination.");
        }
      } finally {
        if (active) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [examId, profile?.uid, profile?.role, getIdToken, reloadTick]);

  // Fallback ONLY if server summary endpoint was unavailable (e.g., local dev mode)
  React.useEffect(() => {
    if (!exam || summaryLoadedFromServer) return;
    return subscribePortalExamAttempts(
      exam,
      isConfigured,
      (list) => setAttempts(list),
      (err) => console.warn("Attempt subscription issue:", err.message)
    );
  }, [exam, isConfigured, summaryLoadedFromServer]);

  const studentMap = React.useMemo(() => {
    const m = new Map<string, StudentRecord>();
    for (const s of students) m.set(s.id, s);
    return m;
  }, [students]);

  const enrichedAttempts = React.useMemo(
    () =>
      attempts.map((att) => {
        const stu = studentMap.get(att.studentId);
        if (!stu) return att;
        return {
          ...att,
          studentCode: stu.studentCode || att.studentCode,
          classId: stu.classId || att.classId,
          className: stu.className || att.className,
        };
      }),
    [attempts, studentMap]
  );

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
    () => new Set(enrichedAttempts.map((a) => a.studentId)),
    [enrichedAttempts]
  );

  const notAttemptedStudents = React.useMemo(
    () => assignedStudentList.filter((s) => !attemptedStudentIds.has(s.id)),
    [assignedStudentList, attemptedStudentIds]
  );

  const filteredAttempts = React.useMemo(() => {
    const q = attemptSearch.trim().toLowerCase();
    const list = enrichedAttempts.filter((att) => {
      if (attemptFilter === "not_attempted") return false;
      if (attemptFilter === "mcq_available" && att.mcqMaxMarks <= 0) return false;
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
  }, [enrichedAttempts, attemptFilter, attemptSearch, attemptSort, exam]);

  const filteredNotAttempted = React.useMemo(() => {
    if (attemptFilter !== "all" && attemptFilter !== "not_attempted") return [];
    const q = attemptSearch.trim().toLowerCase();
    return notAttemptedStudents.filter((s) => {
      if (!q) return true;
      return `${s.name} ${s.studentCode} ${s.className}`.toLowerCase().includes(q);
    });
  }, [notAttemptedStudents, attemptFilter, attemptSearch]);

  const canEditDraft = Boolean(exam && exam.status === "draft" && enrichedAttempts.length === 0);

  if (loading) {
    return (
      <TeacherShell
        title="Loading Examination..." breadcrumbs={[
          { label: "Dashboard", href: "/teacher"},
          { label: "Published Exams", href: "/teacher/exams"},
          { label: "Details"},
        ]}
      >
        <div className="flex items-center justify-center py-24">
          <Loader2 className="h-8 w-8 animate-spin text-primary"/>
        </div>
      </TeacherShell>
    );
  }

  if (error || !exam) {
    return (
      <TeacherShell
        title="Examination Unavailable" breadcrumbs={[
          { label: "Dashboard", href: "/teacher"},
          { label: "Published Exams", href: "/teacher/exams"},
          { label: "Not Found"},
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
        subtitle="Modify draft questions, marks, schedule window, shuffle flags, and security settings before publishing" breadcrumbs={[
          { label: "Dashboard", href: "/teacher"},
          { label: "Published Exams", href: "/teacher/exams"},
          { label: exam.title },
        ]}
        actions={
          <Button
            variant="outline" onClick={() => setEditingDraft(false)}
            className="min-h-[44px] lg:h-9 lg:min-h-0">
            Cancel Edit
          </Button>
        }
        hasStickyFooter
      >
        <ExamPublisher initialExam={exam} />
      </TeacherShell>
    );
  }

  const winEval = evaluateExamScheduleWindow(exam);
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
    <TeacherShell
      title={exam.title}
      subtitle={`${exam.subject} · ${formatDurationReadable(exam.durationMinutes)} · Pass: ${exam.passingScorePercent}%`}
      breadcrumbs={[
        { label: "Dashboard", href: "/teacher"},
        { label: "Published Exams", href: "/teacher/exams"},
        { label: exam.title },
      ]}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={refreshing}
            onClick={() => setReloadTick((n) => n + 1)}
            className="min-h-[44px] lg:h-9 lg:min-h-0 lg:px-3 lg:text-xs"
          >
            <RefreshCw className={`h-4 w-4 lg:h-3.5 lg:w-3.5 ${refreshing ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          {canEditDraft ? (
            <Button
              variant="outline" onClick={() => setEditingDraft(true)}
              className="min-h-[44px] lg:h-9 lg:min-h-0 lg:px-3 lg:text-xs">
              <Edit3 className="h-4 w-4 lg:h-3.5 lg:w-3.5"/>
              Edit Draft
            </Button>
          ) : (
            <Button
              asChild
              variant="outline" className="min-h-[44px] lg:h-9 lg:min-h-0 lg:px-3 lg:text-xs">
              <Link href={`/teacher/war-room?examId=${exam.id}`}>
                <Radio className="h-4 w-4 lg:h-3.5 lg:w-3.5"/>
                Live War Room
              </Link>
            </Button>
          )}
          <Button
            type="button" variant="destructive" onClick={() => {
              setDeleteError(null);
              setDeleteOpen(true);
            }}
            className="min-h-[44px] lg:h-9 lg:min-h-0 lg:px-3 lg:text-xs">
            <Trash2 className="h-4 w-4 lg:h-3.5 lg:w-3.5"/>
            Delete Exam
          </Button>
        </div>
      }
    >
      {/* 1. EXAM OVERVIEW */}
      <section className="rounded-2xl border border-slate-200/80 bg-white p-4 sm:p-6 space-y-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Badge
              variant={
                winEval.windowState === "available" ? "success" : winEval.windowState === "draft" ? "warning" : winEval.windowState === "scheduled" ? "default" : "secondary"}
            >
              {winEval.label}
            </Badge>
            {exam.publishedOnBehalfOfTeacher && (
              <Badge variant="default">
                <ShieldCheck className="mr-1 h-3 w-3"/>
                Published by Admin on your behalf
              </Badge>
            )}
            {!canEditDraft && (
              <span className="inline-flex items-center gap-1 text-xs text-slate-500">
                <Lock className="h-3 w-3"/>
                Question structure locked to protect grading integrity
              </span>
            )}
          </div>
          <span className="text-xs text-slate-500 tabular-nums">
            Published: {formatDateTime(exam.publishedAt || exam.createdAt)}
          </span>
        </div>

        {(exam.scheduledAt || exam.scheduledEndAt) && (
          <div className="flex flex-wrap items-center gap-4 rounded-xl border border-primary/25 bg-primary/10 px-4 py-2.5 text-xs text-primary tabular-nums">
            {exam.scheduledAt && (
              <span className="inline-flex items-center gap-1.5">
                <CalendarClock className="h-3.5 w-3.5 text-primary"/>
                <strong>Starts:</strong> {formatDateTime(exam.scheduledAt)}
              </span>
            )}
            {exam.scheduledEndAt && (
              <span className="inline-flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400"/>
                <strong>Expires:</strong> {formatDateTime(exam.scheduledEndAt)}
              </span>
            )}
          </div>
        )}

        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6 border-y border-slate-100 py-4 dark:border-slate-800 tabular-nums">
          <div>
            <p className="text-xs text-slate-500">Duration</p>
            <p className="mt-1 text-base font-bold text-slate-900 dark:text-white flex items-center gap-1">
              <Clock className="h-4 w-4 text-primary"/>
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
            <p className="mt-1 text-base font-bold text-primary">
              {exam.mcqCount}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Written</p>
            <p className="mt-1 text-base font-bold text-sky-600 dark:text-sky-400">
              {exam.writtenCount}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Assigned</p>
            <p className="mt-1 text-base font-bold text-slate-900 dark:text-white flex items-center gap-1">
              <Users className="h-4 w-4 text-sky-500" />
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
                {sortSchoolClasses(
                  exam.assignedClassIds.map((cid) => ({
                    name: classMap.get(cid)?.name || cid,
                  }))
                )
                  .map((c) => c.name)
                  .join(" · ")}
              </p>
            )}
            <p className="text-slate-500">
              Shuffle Questions: <strong>{exam.shuffleQuestions ? "Enabled" : "Off"}</strong>
              {" · "}
              Shuffle Options: <strong>{exam.shuffleOptions ? "Enabled" : "Off"}</strong>
            </p>
            <p className="text-slate-500">
              Retake Policy:{" "}
              <strong className="text-slate-800 dark:text-slate-200">
                {normalizeExamRetakePolicy(exam).shortBadge}
              </strong>
              {" — "}
              {normalizeExamRetakePolicy(exam).summaryText}
            </p>
          </div>

          <div className="space-y-2">
            <p className="font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
              <ShieldCheck className="h-4 w-4 text-primary"/>
              Configured Security & Proctoring
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              {securityItems.map((s) => (
                <div
                  key={s.label}
                  className="flex items-start justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-950">
                  <span className="leading-snug text-slate-700 dark:text-slate-300">
                    {s.label}
                  </span>
                  <span
                    className={`shrink-0 ${
                      s.enabled
                        ? "font-semibold text-emerald-700 dark:text-emerald-400" : "text-slate-400"}`}
                  >
                    {s.enabled ? "On" : "Off"}
                  </span>
                </div>
              ))}
            </div>
            <p className="pt-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300">
              Proctoring Reminders (Auto-escalate after 5 min)
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              {reminderItems.map((r) => (
                <div
                  key={r.label}
                  className="flex items-start justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-950">
                  <span className="leading-snug text-slate-700 dark:text-slate-300">
                    {r.label}
                  </span>
                  <span
                    className={`shrink-0 ${
                      r.enabled
                        ? "font-semibold text-emerald-700 dark:text-emerald-400" : "text-slate-400"}`}
                  >
                    {r.enabled ? "On" : "Off"}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* 2. STUDENT ATTEMPTS SECTION */}
      <section className="rounded-2xl border border-slate-200/80 bg-white p-4 sm:p-6 space-y-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <h2 className="portal-display text-lg font-bold text-slate-900 dark:text-white">
              Student Attempts
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums leading-relaxed">
              {enrichedAttempts.length} attempted · {notAttemptedStudents.length} not attempted · Provisional MCQ scores are strictly separated from finalized results.
            </p>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 md:flex md:flex-wrap md:items-center">
            <div className="relative sm:col-span-3 md:col-span-1 md:w-48">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 md:h-3.5 md:w-3.5 -translate-y-1/2 text-slate-400"/>
              <input
                type="search" value={attemptSearch}
                onChange={(e) => setAttemptSearch(e.target.value)}
                placeholder="Search student..." aria-label="Search student attempts" className="h-11 md:h-9 w-full rounded-xl border border-slate-200 bg-slate-50 pl-9 md:pl-8 pr-3 text-xs dark:border-slate-700 dark:bg-slate-950"/>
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
                { value: "mcq_available", label: "MCQ Available" },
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
            {/* Mobile Responsive Attempt Cards (< md) */}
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
                    href={`/teacher/exams/${exam.id}/attempts/${att.id}`}
                    className="block rounded-xl border border-slate-200/90 bg-slate-50/50 p-4 space-y-3 transition-colors active:bg-primary/15 hover:border-primary/45 dark:border-slate-800 dark:bg-slate-950/50">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                          <p className="truncate text-sm font-bold text-primary">
                            {att.studentName || "Student"}
                          </p>
                          {((att.attemptNumber ?? 1) > 1 ||
                            enrichedAttempts.filter((x) => x.studentId === att.studentId).length > 1) && (
                            <Badge variant="secondary" className="text-xs px-1.5 py-0">
                              Attempt #{att.attemptNumber ?? 1}
                            </Badge>
                          )}
                        </div>
                        <p className="text-xs text-slate-500 dark:text-slate-400 break-words">
                          {att.studentCode || att.studentId}
                          {att.className ? ` · ${att.className}` : ""}
                        </p>
                      </div>
                      <Badge
                        variant={
                          isFinal
                            ? att.finalPassed
                              ? "success" : "destructive" : "warning"}
                        className="shrink-0">
                        {isFinal
                          ? att.finalPassed
                            ? "Pass" : "Fail" : getGradingStatusLabel(att.gradingStatus)}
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
                          {isFinal && att.finalScore !== null && att.finalPercentage !== null ? (
                            `${att.finalScore}/${exam.totalMarks} (${att.finalPercentage}%)`
                          ) : (
                            <span className="font-medium text-amber-700 dark:text-amber-400">
                              Pending
                            </span>
                          )}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                      <span>
                        {writtenTotal > 0
                          ? `${writtenGraded}/${writtenTotal} written graded`
                          : "MCQ-only"}
                        {eventCount > 0 ? ` · ${eventCount} event${eventCount === 1 ? "" : "s"}` : ""}
                      </span>
                      <span className="inline-flex items-center gap-1 font-semibold text-primary">
                        Review
                        <ArrowRight className="h-3 w-3"/>
                      </span>
                    </div>
                  </Link>
                );
              })}

              {filteredNotAttempted.map((stu) => (
                <div
                  key={`m_not_${stu.id}`}
                  className="flex items-center justify-between gap-3 rounded-xl border border-dashed border-slate-200 p-3.5 text-xs dark:border-slate-800">
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-slate-700 dark:text-slate-300">
                      {stu.name}
                    </p>
                    <p className="text-xs text-slate-400">
                      {stu.studentCode} · {stu.className}
                    </p>
                  </div>
                  <Badge variant="secondary" className="shrink-0">
                    Not Attempted
                  </Badge>
                </div>
              ))}
            </div>

            {/* Desktop Bounded Table (md+) */}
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
                      className="hover:bg-slate-50/80 dark:hover:bg-slate-800/30 transition-colors">
                      <td className="py-3 pr-4">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Link
                            href={`/teacher/exams/${exam.id}/attempts/${att.id}`}
                            className="font-semibold text-primary hover:underline inline-flex items-center gap-1">
                            {att.studentName || "Student"}
                            <ArrowRight className="h-3 w-3"/>
                          </Link>
                          {((att.attemptNumber ?? 1) > 1 ||
                            enrichedAttempts.filter((x) => x.studentId === att.studentId).length > 1) && (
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
                                  ? "success" : "destructive" : "warning"}
                          >
                            {isFinal
                              ? att.finalPassed
                                ? "Final · Pass" : "Final · Fail" : getGradingStatusLabel(att.gradingStatus)}
                          </Badge>
                        </div>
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

      {/* 2.5. EXAM-LEVEL ANALYTICS (PROVISIONAL MCQ vs FINALIZED) */}
      <section className="space-y-3">
        <div>
          <h2 className="portal-display text-lg font-bold text-slate-900 dark:text-white">
            Exam Analytics &amp; Question Accuracy
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Provisional MCQ distributions are separated from finalized results so ungraded written responses never distort final metrics.
          </p>
        </div>
        <ExamAnalyticsPanel
          exam={exam}
          attempts={enrichedAttempts}
          totalAssignedCount={assignedStudentList.length}
          serverQuestionAnalytics={questionAnalytics}
        />
      </section>

      {/* 3. QUESTIONS SECTION */}
      <section className="rounded-2xl border border-slate-200/80 bg-white p-4 sm:p-6 space-y-4 dark:border-slate-800 dark:bg-slate-900">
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

        {(() => {
          const examPhases = partitionQuestionsTwoPhase(exam.questions);
          const renderQuestionCard = (q: PortalExam["questions"][number], displayNumber: number) => (
            <div
              key={q.id}
              className="rounded-xl border border-slate-200/80 p-4 space-y-2.5 dark:border-slate-800">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-bold text-slate-500 tabular-nums">
                    Question {displayNumber}
                  </span>
                  <Badge variant={q.type === "written" ? "warning" : "default"}>
                    {q.type === "written" ? "Written Response" : "MCQ"}
                  </Badge>
                  {q.topic && <Badge variant="secondary">{q.topic}</Badge>}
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
                            ? "border-emerald-300 bg-emerald-50 text-emerald-900 font-semibold dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200" : "border-slate-200 text-slate-700 dark:border-slate-800 dark:text-slate-300"}`}
                      >
                        <span>
                          <span className="font-bold mr-1.5">
                            {String.fromCharCode(65 + optIdx)}.
                          </span>
                          {opt.text}
                        </span>
                        {isCorrect && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0"/>}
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
          );

          return (
            <div className="space-y-6">
              {examPhases.hasMcqs && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2 border-b border-primary/25 pb-2">
                    <span className="inline-flex items-center rounded-lg border border-primary/25 bg-primary/10 px-2.5 py-1 text-xs font-semibold text-primary">
                      {examPhases.isMixed
                        ? "Phase 1 of 2 • Multiple Choice Questions (MCQs)" : "Phase 1 • Multiple Choice Questions (MCQs)"}
                    </span>
                    <span className="text-xs text-slate-500 tabular-nums">
                      {examPhases.mcqs.length} question{examPhases.mcqs.length === 1 ? "" : "s"}
                    </span>
                  </div>
                  {examPhases.mcqs.map((q, idx) => renderQuestionCard(q, idx + 1))}
                </div>
              )}
              {examPhases.hasWritten && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2 border-b border-amber-100 pb-2 dark:border-amber-900/50">
                    <span className="inline-flex items-center rounded-lg border border-amber-200/80 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/50 dark:text-amber-200">
                      {examPhases.isMixed
                        ? "Phase 2 of 2 • Written Response Questions" : "Phase 2 • Written Response Questions"}
                    </span>
                    <span className="text-xs text-slate-500 tabular-nums">
                      {examPhases.written.length} question{examPhases.written.length === 1 ? "" : "s"}
                    </span>
                  </div>
                  {examPhases.written.map((q, idx) =>
                    renderQuestionCard(q, examPhases.mcqs.length + idx + 1)
                  )}
                </div>
              )}
            </div>
          );
        })()}
      </section>

      {toastError && (
        <div
          aria-live="assertive" className="pointer-events-none fixed bottom-[calc(5.25rem+env(safe-area-inset-bottom,0px))] left-3 right-3 z-[75] mx-auto flex max-w-md justify-center lg:bottom-6 lg:left-auto lg:right-6">
          <div
            role="alert" className="pointer-events-auto w-full rounded-2xl border border-rose-300/80 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-900 shadow-xl dark:border-rose-500/35 dark:bg-[#1A0D10] dark:text-rose-200"
          >
            {toastError}
          </div>
        </div>
      )}

      <DeleteExamDialog
        exam={deleteOpen ? exam : null}
        attemptCount={enrichedAttempts.length}
        deleting={deleting}
        error={deleteError}
        onClose={() => {
          if (!deleting) {
            setDeleteOpen(false);
            setDeleteError(null);
          }
        }}
        onConfirm={() => void handleConfirmDelete()}
      />
    </TeacherShell>
  );
}
