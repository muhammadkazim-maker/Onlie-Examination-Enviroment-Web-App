"use client";

import { resilientFetch } from "@/lib/utils/resilient-fetch";
import { isAttemptAwaitingGrading } from "@/lib/utils/exam-grading";

import * as React from "react";
import Link from "next/link";
import {
  ArrowRight,
  BookOpenCheck,
  CalendarClock,
  ChevronDown,
  Clock,
  FilePlus2,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { useAuth } from "@/components/providers/auth-provider";
import { DeleteExamDialog } from "@/components/teacher/delete-exam-dialog";
import { TeacherShell } from "@/components/teacher/teacher-shell";
import { AnimatedSelect } from "@/components/ui/animated-select";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatDurationReadable } from "@/lib/exam-grading";
import {
  evaluateExamScheduleWindow,
  formatPktDateTime,
  getExamAvailabilityBadge,
} from "@/lib/exam-availability";
import {
  fetchStaffClassesCached,
  fetchSwrDeduped,
  getSwrEntry,
  invalidateSwrPrefix,
  setSwrEntry,
} from "@/lib/client-swr-cache";
import {
  deletePortalExam,
  fetchPortalExamAttemptCount,
  subscribeAllPortalExams,
  toEpochTimestamp,
} from "@/lib/teacher-portal-repo";
import { cn } from "@/lib/utils";
import {
  getSchoolClassGroupLabel,
  sortSchoolClasses,
} from "@/lib/utils/class-order";
import type { ExamAttempt, ExamDoc } from "@/types/exam";
import type { ExtendedExamStatus, PortalExam, SchoolClass } from "@/types/teacher-portal";

const STATUS_FILTERS: Array<{ value: "all"| ExtendedExamStatus; label: string }> = [
  { value: "all", label: "All Exams"},
  { value: "draft", label: "Draft"},
  { value: "published", label: "Available"},
  { value: "scheduled", label: "Scheduled"},
  { value: "completed", label: "Expired"},
  { value: "archived", label: "Archived"},
];

export default function PublishedExamsListPage() {
  const { profile, isConfigured, getIdToken } = useAuth();
  const uidScope = profile?.uid ?? "";
  const initialExams = uidScope
    ? getSwrEntry<PortalExam[]>(uidScope, "teacher-exams-list")
    : undefined;
  const initialClasses = uidScope
    ? getSwrEntry<SchoolClass[]>(uidScope, "staff-classes")
    : undefined;

  const [exams, setExams] = React.useState<PortalExam[]>(() => initialExams ?? []);
  const [classes, setClasses] = React.useState<SchoolClass[]>(() => initialClasses ?? []);
  const [attemptStats, setAttemptStats] = React.useState<
    Record<string, { attempted: number; finalized: number; pending: number }>
  >({});
  const [loading, setLoading] = React.useState(() => !initialExams);
  const [error, setError] = React.useState<string | null>(null);
  const [retryKey, setRetryKey] = React.useState(0);

  const [search, setSearch] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState<"all"| ExtendedExamStatus>("all");
  const [subjectFilter, setSubjectFilter] = React.useState("all");
  const [classFilter, setClassFilter] = React.useState("all");
  const [sortBy, setSortBy] = React.useState<"newest"| "title"| "attempted"| "pending">("newest");
  const [mobileFiltersOpen, setMobileFiltersOpen] = React.useState(false);

  const [pendingDelete, setPendingDelete] = React.useState<PortalExam | null>(null);
  const [pendingDeleteAttemptCount, setPendingDeleteAttemptCount] = React.useState(0);
  const [loadingDeleteCount, setLoadingDeleteCount] = React.useState(false);
  const [deleteDialogError, setDeleteDialogError] = React.useState<string | null>(null);
  const [deleting, setDeleting] = React.useState(false);
  const [toast, setToast] = React.useState<{
    type: "success"| "error";
    message: string;
  } | null>(null);

  React.useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      try {
        const deletedTitle = window.sessionStorage.getItem(
        "sentinelexam_deleted_exam_toast");
        if (deletedTitle) {
          window.sessionStorage.removeItem("sentinelexam_deleted_exam_toast");
          setToast({
            type: "success",
            message: `Deleted"${deletedTitle}" and synced all exam lists.`,
          });
        }
      } catch {
        // Ignore storage restrictions
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, []);

  React.useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 4500);
    return () => window.clearTimeout(t);
  }, [toast]);

  React.useEffect(() => {
    let active = true;
    const cachedExams = uidScope
      ? getSwrEntry<PortalExam[]>(uidScope, "teacher-exams-list")
      : undefined;
    if (cachedExams) {
      queueMicrotask(() => {
        if (!active) return;
        setExams(cachedExams);
        setLoading(false);
      });
    }

    const loadContext = async () => {
      try {
        const token = await getIdToken();
        if (!token || !uidScope) return;
        const [grandSnap, staffClasses] = await Promise.all([
          fetchSwrDeduped<{ classes?: SchoolClass[]; rawAttempts?: ExamAttempt[] }>(
            uidScope,
          "grand-records",
            async () => {
              const res = await resilientFetch("/api/teacher/grand-records", {
                headers: { Authorization: `Bearer ${token}` },
                cache: "no-store",
              });
              const json = (await res.json().catch(() => ({}))) as {
                classes?: SchoolClass[];
                students?: unknown[];
                exams?: ExamDoc[];
                attempts?: ExamAttempt[];
              };
              if (!res.ok) {
                throw new Error("Failed to load exam attempt stats.");
              }
              return {
                classes: Array.isArray(json.classes) ? json.classes : [],
                students: Array.isArray(json.students) ? json.students : [],
                rawExams: Array.isArray(json.exams) ? json.exams : [],
                rawAttempts: Array.isArray(json.attempts) ? json.attempts : [],
              };
            },
            { force: retryKey > 0, ttlMs: 12_000 }
          ),
          fetchStaffClassesCached<SchoolClass>(uidScope, token, {
            force: retryKey > 0,
            ttlMs: 20_000,
          }),
        ]);

        if (!active) return;

        if (Array.isArray(staffClasses) && staffClasses.length > 0) {
          setClasses(staffClasses);
        } else if (Array.isArray(grandSnap?.classes)) {
          setClasses(grandSnap.classes);
        }

        const examMap = new Map<string, ExamDoc>();
        for (const ex of (grandSnap as { rawExams?: ExamDoc[] })?.rawExams ?? []) {
          examMap.set(ex.id, ex);
        }
        const statsMap: Record<
          string,
          { attempted: number; finalized: number; pending: number }
        > = {};
        for (const att of grandSnap?.rawAttempts ?? []) {
          const cur = statsMap[att.examId] ?? {
            attempted: 0,
            finalized: 0,
            pending: 0,
          };
          cur.attempted += 1;
          if (!isAttemptAwaitingGrading(att, examMap.get(att.examId))) {
            cur.finalized += 1;
          } else {
            cur.pending += 1;
          }
          statsMap[att.examId] = cur;
        }
        setAttemptStats(statsMap);
      } catch {
        // Non-blocking metrics load
      }
    };

    void loadContext();

    const unsubExams = subscribeAllPortalExams(
      profile?.uid ?? null,
      isConfigured,
      (list) => {
        if (uidScope) {
          setSwrEntry(uidScope, "teacher-exams-list", list);
        }
        setExams(list);
        setLoading(false);
      },
      (err) => {
        setError(err.message);
        setLoading(false);
      },
      { force: retryKey > 0 }
    );

    return () => {
      active = false;
      unsubExams();
    };
  }, [profile?.uid, uidScope, isConfigured, getIdToken, retryKey]);

  const subjects = React.useMemo(() => {
    const set = new Set<string>();
    for (const e of exams) {
      if (e.subject?.trim()) set.add(e.subject.trim());
    }
    return Array.from(set).sort();
  }, [exams]);

  const sortedClasses = React.useMemo(
    () => sortSchoolClasses(classes),
    [classes]
  );

  const classMap = React.useMemo(() => {
    const m = new Map<string, SchoolClass>();
    for (const c of sortedClasses) m.set(c.id, c);
    return m;
  }, [sortedClasses]);

  const activeFilterCount =
    (subjectFilter !== "all" ? 1 : 0) +
    (classFilter !== "all" ? 1 : 0) +
    (sortBy !== "newest" ? 1 : 0);

  const filtered = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = exams.filter((e) => {
      if (statusFilter !== "all") {
        const win = evaluateExamScheduleWindow(e).windowState;
        if (statusFilter === "published" && win !== "available") return false;
        if (statusFilter === "scheduled" && win !== "scheduled") return false;
        if (statusFilter === "completed" && win !== "expired") return false;
        if (statusFilter === "draft" && win !== "draft") return false;
        if (statusFilter === "archived" && win !== "archived") return false;
      }
      if (subjectFilter !== "all" && e.subject !== subjectFilter) return false;
      if (classFilter !== "all" && !e.assignedClassIds.includes(classFilter)) return false;
      if (q) {
        const hay = `${e.title} ${e.subject} ${e.syllabus} ${e.description ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      if (sortBy === "title") return a.title.localeCompare(b.title);
      if (sortBy === "attempted") {
        const sa = attemptStats[a.id]?.attempted ?? 0;
        const sb = attemptStats[b.id]?.attempted ?? 0;
        return sb - sa;
      }
      if (sortBy === "pending") {
        const pa = attemptStats[a.id]?.pending ?? 0;
        const pb = attemptStats[b.id]?.pending ?? 0;
        return pb - pa;
      }
      return toEpochTimestamp(b.createdAt) - toEpochTimestamp(a.createdAt);
    });
    return list;
  }, [exams, search, statusFilter, subjectFilter, classFilter, sortBy, attemptStats]);

  const openDeleteDialog = async (exam: PortalExam) => {
    setPendingDelete(exam);
    setDeleteDialogError(null);
    const localFallback = attemptStats[exam.id]?.attempted ?? 0;
    setPendingDeleteAttemptCount(localFallback);
    if (isConfigured) {
      setLoadingDeleteCount(true);
      try {
        const exactCount = await fetchPortalExamAttemptCount(exam);
        setPendingDeleteAttemptCount(exactCount);
      } catch {
        setPendingDeleteAttemptCount(localFallback);
      } finally {
        setLoadingDeleteCount(false);
      }
    } else {
      setLoadingDeleteCount(false);
    }
  };

  const confirmDelete = async () => {
    if (!pendingDelete || deleting) return;
    const target = pendingDelete;
    setDeleting(true);
    setDeleteDialogError(null);
    try {
      await deletePortalExam(target);
      invalidateSwrPrefix("grand-records");
      invalidateSwrPrefix("teacher-exams-list");
      setPendingDelete(null);
      setToast({
        type: "success",
        message: `Deleted"${target.title}" and synced all exam lists.`,
      });
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "Failed to delete exam. Please check your connection and try again.";
      setDeleteDialogError(msg);
      setToast({ type: "error", message: msg });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <TeacherShell
      title="Published Exams" subtitle="Only examinations authored by or assigned to you appear in this list" breadcrumbs={[
        { label: "Dashboard", href: "/teacher"},
        { label: "Published Exams"},
      ]}
      actions={
        <div className="flex w-full items-center gap-2 sm:w-auto">
          <Button
            type="button"
            variant="outline"
            disabled={loading || !profile?.uid}
            onClick={() => {
              setError(null);
              setLoading(true);
              setRetryKey((k) => k + 1);
            }}
            className="min-h-[44px] lg:h-9 lg:min-h-0 lg:px-3 lg:text-xs whitespace-nowrap"
          >
            <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} />
            <span className="hidden sm:inline">Refresh</span>
          </Button>
          <Button
            asChild
            className="min-h-[44px] flex-1 sm:flex-none sm:w-auto lg:h-9 lg:min-h-0 lg:px-3.5 lg:text-xs bg-primary hover:bg-primary-hover text-white whitespace-nowrap">
            <Link href="/teacher/exams/new">
              <Plus className="h-4 w-4"/>
              <span>Publish New Exam</span>
            </Link>
          </Button>
        </div>
      }
    >
      {/* Controls Toolbar */}
      <div className="space-y-3.5 sm:space-y-4 rounded-2xl border border-slate-200/80 bg-white p-3.5 sm:p-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-col gap-2.5 md:flex-row md:items-center md:justify-between">
          <div className="flex items-center gap-2 flex-1 min-w-0">
            <div className="relative flex-1 min-w-0 md:max-w-md">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"/>
              <input
                type="search" value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search title, subject, or syllabus..." aria-label="Search exams" className="h-11 md:h-10 w-full rounded-xl border border-slate-200 bg-slate-50 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-primary focus:bg-white focus:outline-none focus:ring-2 focus:ring-ring/25 dark:border-slate-700 dark:bg-slate-950 dark:text-white"/>
            </div>

            {/* Mobile Filter Disclosure Button */}
            <button
              type="button" onClick={() => setMobileFiltersOpen((v) => !v)}
              aria-expanded={mobileFiltersOpen}
              className="flex h-11 shrink-0 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 md:hidden cursor-pointer">
              <SlidersHorizontal className="h-4 w-4"/>
              <span>Filters</span>
              {activeFilterCount > 0 && (
                <span className="flex h-5 min-w-[20px] items-center justify-center rounded-md bg-primary px-1 text-xs font-bold text-white tabular-nums">
                  {activeFilterCount}
                </span>
              )}
              <ChevronDown
                className={cn(
                "h-3.5 w-3.5 text-slate-400 transition-transform",
                  mobileFiltersOpen && "rotate-180")}
              />
            </button>
          </div>

          {/* Filter & Sort Controls */}
          <div
            className={cn(
            "grid-cols-1 gap-2 sm:grid-cols-3 md:flex md:flex-wrap md:items-center",
              mobileFiltersOpen ? "grid" : "hidden md:flex")}
          >
            <AnimatedSelect
              value={subjectFilter}
              onChange={setSubjectFilter}
              ariaLabel="Filter by subject"
              size="sm"
              className="w-full md:w-40"
              fullWidth
              options={[
                { value: "all", label: "All Subjects" },
                ...subjects.map((sub) => ({ value: sub, label: sub })),
              ]}
            />

            <AnimatedSelect
              value={classFilter}
              onChange={setClassFilter}
              ariaLabel="Filter by class"
              size="sm"
              className="w-full md:w-48"
              fullWidth
              options={[
                {
                  value: "all",
                  label: "All Classes",
                  count: sortedClasses.length,
                },
                ...sortedClasses.map((c) => ({
                  value: c.id,
                  label: c.name,
                  group: getSchoolClassGroupLabel(c.name),
                })),
              ]}
            />

            <AnimatedSelect
              value={sortBy}
              onChange={(val) =>
                setSortBy(val as "newest" | "title" | "attempted" | "pending")
              }
              ariaLabel="Sort exams"
              size="sm"
              align="right"
              className="w-full md:w-44"
              fullWidth
              options={[
                { value: "newest", label: "Sort: Newest" },
                { value: "title", label: "Sort: Title A–Z" },
                { value: "attempted", label: "Sort: Most Attempted" },
                { value: "pending", label: "Sort: Pending Grading" },
              ]}
            />

            <span className="hidden md:inline-block px-2 text-xs font-semibold text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
              {filtered.length} exam{filtered.length === 1 ? "" : "s"}
            </span>
          </div>
        </div>

        {/* Status Filter Tabs */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex flex-1 min-w-0 items-center gap-1.5 overflow-x-auto portal-no-scrollbar py-2">
            {STATUS_FILTERS.map((f) => {
              const active = statusFilter === f.value;
              return (
                <button
                  key={f.value}
                  type="button" onClick={() => setStatusFilter(f.value)}
                  className={cn(
                  "min-h-[44px] sm:min-h-[34px] whitespace-nowrap shrink-0 rounded-xl px-3.5 py-2 text-xs font-medium transition-colors cursor-pointer touch-manipulation",
                    active
                      ? "bg-primary text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700")}
                >
                  {f.label}
                </button>
              );
            })}
          </div>
          <span className="md:hidden shrink-0 text-xs font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
            {filtered.length}
          </span>
        </div>
      </div>

      {error && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-200">
          <span className="break-words min-w-0 flex-1">{error}</span>
          <Button
            type="button" variant="outline" onClick={() => setRetryKey((k) => k + 1)}
            className="min-h-[44px] sm:h-9 sm:min-h-0">
            <RefreshCw className="h-3.5 w-3.5"/>
            Retry
          </Button>
        </div>
      )}

      {/* Exam Cards Grid */}
      {loading ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {[1, 2, 3].map((n) => (
            <div
              key={n}
              className="h-64 rounded-2xl border border-slate-200/80 bg-white p-5 animate-pulse dark:border-slate-800 dark:bg-slate-900"/>
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-300 bg-white px-5 py-14 sm:px-6 sm:py-16 text-center dark:border-slate-700 dark:bg-slate-900">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/10 text-primary">
            <BookOpenCheck className="h-7 w-7"/>
          </div>
          <h2 className="portal-display mt-4 text-lg font-bold text-slate-900 dark:text-white">
            {exams.length === 0 ? "No examinations yet" : "No exams match your filters"}
          </h2>
          <p className="mt-1.5 max-w-md text-sm text-slate-500 dark:text-slate-400">
            {exams.length === 0
              ? "Upload an exam PDF or create questions manually using the 4-step exam publisher." : "Try clearing your search term or switching the status, subject, or class filters."}
          </p>
          <div className="mt-6 flex w-full flex-col sm:w-auto sm:flex-row items-center justify-center gap-2.5">
            {exams.length > 0 && (
              <Button
                type="button" variant="outline" className="min-h-[44px] w-full sm:w-auto" onClick={() => {
                  setSearch("");
                  setStatusFilter("all");
                  setSubjectFilter("all");
                  setClassFilter("all");
                  setSortBy("newest");
                }}
              >
                Clear Filters
              </Button>
            )}
            <Button
              asChild
              className="min-h-[44px] w-full sm:w-auto bg-primary hover:bg-primary-hover text-white">
              <Link href="/teacher/exams/new">
                <FilePlus2 className="h-4 w-4"/>
                Publish Your First Exam
              </Link>
            </Button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:gap-5 md:grid-cols-2 xl:grid-cols-3">
          {filtered.map((exam) => {
            const scheduleBadge = getExamAvailabilityBadge(exam);
            const assignedClasses = sortSchoolClasses(
              exam.assignedClassIds
                .map((cid) => classMap.get(cid))
                .filter(Boolean) as SchoolClass[]
            ).map((c) => c.name);
            const assignedCount =
              exam.assignedStudentIds.length > 0
                ? exam.assignedStudentIds.length
                : exam.assignedClassIds.reduce(
                    (acc, cid) => acc + (classMap.get(cid)?.studentIds.length ?? 0),
                    0
                  );
            const stats = attemptStats[exam.id] ?? {
              attempted: 0,
              finalized: 0,
              pending: 0,
            };
            const participationPct =
              assignedCount > 0
                ? Math.min(100, Math.round((stats.attempted / assignedCount) * 100))
                : 0;
            const gradingPct =
              stats.attempted > 0
                ? Math.min(100, Math.round((stats.finalized / stats.attempted) * 100))
                : 0;

            return (
              <article
                key={exam.id}
                className="group relative flex flex-col justify-between rounded-2xl border border-slate-200/80 bg-white p-4 sm:p-5 shadow-xs transition-[transform,box-shadow,border-color] duration-200 ease-out [@media(hover:hover)]:hover:-translate-y-0.5 hover:border-primary/45 hover:shadow-md dark:border-slate-800 dark:bg-slate-900">
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                      <Badge variant={scheduleBadge.variant}>{scheduleBadge.label}</Badge>
                      {exam.publishedOnBehalfOfTeacher && (
                        <Badge variant="default">
                          <ShieldCheck className="mr-1 h-3 w-3"/>
                          Published by Admin
                        </Badge>
                      )}
                    </div>
                    <button
                      type="button" onClick={(e) => {
                        e.stopPropagation();
                        e.preventDefault();
                        void openDeleteDialog(exam);
                      }}
                      title="Delete exam" aria-label={`Delete ${exam.title}`}
                      className="relative z-10 -mr-2 -mt-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-slate-400 hover:bg-rose-50 hover:text-rose-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 dark:hover:bg-rose-950/40 transition-colors cursor-pointer sm:h-9 sm:w-9 sm:-mr-1 sm:-mt-1 touch-manipulation">
                      <Trash2 className="h-4 w-4 sm:h-3.5 sm:w-3.5"/>
                    </button>
                  </div>

                  <div>
                    <h3 className="portal-display line-clamp-2 text-base font-bold text-slate-900 group-hover:text-primary dark:text-white transition-colors break-words">
                      <Link
                        href={`/teacher/exams/${exam.id}`}
                        className="focus-visible:outline-none after:absolute after:inset-0 after:z-0 after:rounded-2xl focus-visible:after:ring-2 focus-visible:after:ring-ring">
                        {exam.title}
                      </Link>
                    </h3>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 break-words">
                      {exam.subject}
                      {assignedClasses.length > 0 && (
                        <>
                          <span aria-hidden="true"> · </span>
                          {assignedClasses.join(", ")}
                        </>
                      )}
                    </p>
                  </div>

                  {(exam.scheduledAt || exam.scheduledEndAt) && (
                    <div className="rounded-xl bg-slate-50 px-2.5 py-2 text-xs text-slate-600 dark:bg-slate-950 dark:text-slate-300 space-y-0.5 tabular-nums">
                      {exam.scheduledAt && (
                        <p className="flex items-center gap-1.5">
                          <CalendarClock className="h-3 w-3 text-primary shrink-0"/>
                          <span>Opens: {formatPktDateTime(exam.scheduledAt)}</span>
                        </p>
                      )}
                      {exam.scheduledEndAt && (
                        <p className="flex items-center gap-1.5">
                          <Clock className="h-3 w-3 text-amber-500 shrink-0"/>
                          <span>Expires: {formatPktDateTime(exam.scheduledEndAt)}</span>
                        </p>
                      )}
                    </div>
                  )}

                  {exam.syllabus && (
                    <p className="line-clamp-2 text-xs text-slate-600 dark:text-slate-400 leading-relaxed break-words">
                      {exam.syllabus}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 pt-1 text-xs text-slate-600 dark:text-slate-300 tabular-nums">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-3.5 w-3.5 text-slate-400 shrink-0"/>
                      {formatDurationReadable(exam.durationMinutes)}
                    </span>
                    <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                    <span>Pass: {exam.passingScorePercent}%</span>
                    <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                    <span>
                      {(() => {
                        const qCount =
                          typeof (exam as { questionCount?: number | null }).questionCount === "number"
                            ? (exam as { questionCount?: number | null }).questionCount
                            : exam.questions.length > 0
                              ? exam.questions.length
                              : null;
                        return qCount !== null
                          ? `${qCount} Q (${exam.totalMarks} marks)`
                          : `${exam.totalMarks} marks`;
                      })()}
                    </span>
                  </div>

                  {/* Participation & Grading Bars */}
                  <div className="space-y-2.5 border-t border-slate-100 pt-3 dark:border-slate-800/80 text-xs tabular-nums">
                    <div>
                      <div className="flex items-center justify-between gap-2 text-slate-600 dark:text-slate-400">
                        <span>Assigned / Attempted</span>
                        <span className="font-semibold text-slate-900 dark:text-white shrink-0">
                          {stats.attempted} / {assignedCount || " — "}
                        </span>
                      </div>
                      <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                        <div
                          className="h-full rounded-full bg-primary transition-[width,transform,opacity,background-color,border-color]" style={{ width: `${participationPct}%` }}
                        />
                      </div>
                    </div>
                    <div>
                      <div className="flex items-center justify-between gap-2 text-slate-600 dark:text-slate-400">
                        <span>Fully Checked</span>
                        <span className="font-semibold text-slate-900 dark:text-white shrink-0">
                          {stats.finalized} / {stats.attempted || 0}
                        </span>
                      </div>
                      <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-blue-600 to-sky-500 transition-[width,transform,opacity,background-color,border-color]" style={{ width: `${gradingPct}%` }}
                        />
                      </div>
                    </div>
                  </div>
                </div>

                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 text-xs dark:border-slate-800">
                  <span className="text-slate-400 tabular-nums">
                    {formatPktDateTime(exam.publishedAt || exam.createdAt)}
                  </span>
                  <span
                    aria-hidden="true" className="inline-flex items-center gap-1 font-semibold text-primary group-hover:translate-x-0.5 transition-transform whitespace-nowrap">
                    View Details
                    <ArrowRight className="h-3.5 w-3.5"/>
                  </span>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {toast && (
        <div
          aria-live={toast.type === "error" ? "assertive" : "polite"}
          className="pointer-events-none fixed bottom-[calc(5.25rem+env(safe-area-inset-bottom,0px))] left-3 right-3 z-[75] mx-auto flex max-w-md justify-center lg:bottom-6 lg:left-auto lg:right-6">
          <div
            role={toast.type === "error" ? "alert" : "status"}
            className={cn(
            "pointer-events-auto w-full rounded-2xl border px-4 py-3 text-sm font-medium shadow-xl",
              toast.type === "success" ? "border-emerald-300/80 bg-emerald-50 text-emerald-900 dark:border-emerald-500/35 dark:bg-[#0D1A15] dark:text-emerald-200" : "border-rose-300/80 bg-rose-50 text-rose-900 dark:border-rose-500/35 dark:bg-[#1A0D10] dark:text-rose-200")}
          >
            {toast.message}
          </div>
        </div>
      )}

      {/* Accessible Portal Delete Confirmation Dialog */}
      <DeleteExamDialog
        exam={pendingDelete}
        attemptCount={pendingDeleteAttemptCount}
        loadingAttemptCount={loadingDeleteCount}
        deleting={deleting}
        error={deleteDialogError}
        onClose={() => {
          if (!deleting) {
            setPendingDelete(null);
            setDeleteDialogError(null);
          }
        }}
        onConfirm={() => void confirmDelete()}
      />
    </TeacherShell>
  );
}
