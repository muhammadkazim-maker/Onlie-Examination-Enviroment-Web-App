"use client";

import * as React from "react";
import Link from "next/link";
import {
  ArrowRight,
  BookOpenCheck,
  Clock,
  FilePlus2,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";
import { useAuth } from "@/components/providers/auth-provider";
import { TeacherShell } from "@/components/teacher/teacher-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatDurationReadable } from "@/lib/exam-grading";
import {
  deletePortalExam,
  readLocalDevStore,
  subscribeAllPortalExams,
  subscribeLocalDevStore,
  toEpochTimestamp,
} from "@/lib/teacher-portal-repo";
import { formatDateTime } from "@/lib/utils";
import type { ExtendedExamStatus, PortalExam, SchoolClass } from "@/types/teacher-portal";

const STATUS_FILTERS: Array<{ value: "all" | ExtendedExamStatus; label: string }> = [
  { value: "all", label: "All Exams" },
  { value: "draft", label: "Draft" },
  { value: "published", label: "Published" },
  { value: "scheduled", label: "Scheduled" },
  { value: "in_progress", label: "In Progress" },
  { value: "completed", label: "Completed" },
  { value: "archived", label: "Archived" },
];

function getStatusBadgeVariant(
  status: ExtendedExamStatus
): "success" | "warning" | "secondary" | "default" | "destructive" {
  switch (status) {
    case "published":
    case "completed":
      return "success";
    case "in_progress":
    case "scheduled":
      return "default";
    case "draft":
      return "warning";
    case "archived":
      return "secondary";
  }
}

function getStatusLabel(status: ExtendedExamStatus): string {
  switch (status) {
    case "draft":
      return "Draft";
    case "published":
      return "Published";
    case "scheduled":
      return "Scheduled";
    case "in_progress":
      return "In Progress";
    case "completed":
      return "Completed";
    case "archived":
      return "Archived";
  }
}

export default function PublishedExamsListPage() {
  const { profile, isConfigured } = useAuth();
  const [exams, setExams] = React.useState<PortalExam[]>([]);
  const [classes, setClasses] = React.useState<SchoolClass[]>([]);
  const [demoAttemptStats, setDemoAttemptStats] = React.useState<
    Record<string, { attempted: number; finalized: number; pending: number }>
  >({});
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [retryKey, setRetryKey] = React.useState(0);

  const [search, setSearch] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState<"all" | ExtendedExamStatus>("all");
  const [subjectFilter, setSubjectFilter] = React.useState("all");
  const [classFilter, setClassFilter] = React.useState("all");
  const [sortBy, setSortBy] = React.useState<"newest" | "title" | "attempted" | "pending">("newest");

  React.useEffect(() => {
    const syncLocal = () => {
      const store = readLocalDevStore();
      setClasses(store.classes);
      const statsMap: Record<string, { attempted: number; finalized: number; pending: number }> = {};
      for (const att of store.demoAttempts) {
        const cur = statsMap[att.examId] ?? { attempted: 0, finalized: 0, pending: 0 };
        cur.attempted += 1;
        if (att.gradingStatus === "finalized") cur.finalized += 1;
        else cur.pending += 1;
        statsMap[att.examId] = cur;
      }
      setDemoAttemptStats(statsMap);
    };
    syncLocal();

    const unsubLocal = subscribeLocalDevStore(syncLocal);
    const unsubExams = subscribeAllPortalExams(
      profile?.uid ?? null,
      isConfigured,
      (list) => {
        setExams(list);
        setLoading(false);
      },
      (err) => {
        setError(err.message);
        setLoading(false);
      }
    );

    return () => {
      unsubLocal();
      unsubExams();
    };
  }, [profile?.uid, isConfigured, retryKey]);

  const subjects = React.useMemo(() => {
    const set = new Set<string>();
    for (const e of exams) {
      if (e.subject?.trim()) set.add(e.subject.trim());
    }
    return Array.from(set).sort();
  }, [exams]);

  const classMap = React.useMemo(() => {
    const m = new Map<string, SchoolClass>();
    for (const c of classes) m.set(c.id, c);
    return m;
  }, [classes]);

  const filtered = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = exams.filter((e) => {
      if (statusFilter !== "all" && e.status !== statusFilter) return false;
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
        const sa = demoAttemptStats[a.id]?.attempted ?? 0;
        const sb = demoAttemptStats[b.id]?.attempted ?? 0;
        return sb - sa;
      }
      if (sortBy === "pending") {
        const pa = demoAttemptStats[a.id]?.pending ?? 0;
        const pb = demoAttemptStats[b.id]?.pending ?? 0;
        return pb - pa;
      }
      return toEpochTimestamp(b.createdAt) - toEpochTimestamp(a.createdAt);
    });
    return list;
  }, [exams, search, statusFilter, subjectFilter, classFilter, sortBy, demoAttemptStats]);

  const handleDelete = async (e: React.MouseEvent, exam: PortalExam) => {
    e.preventDefault();
    e.stopPropagation();
    if (!window.confirm(`Delete "${exam.title}" permanently?`)) return;
    try {
      await deletePortalExam(exam);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete exam.");
    }
  };

  return (
    <TeacherShell
      title="Published Exams"
      subtitle="Review examinations, inspect questions, track participation, and manage grading"
      breadcrumbs={[
        { label: "Dashboard", href: "/teacher" },
        { label: "Published Exams" },
      ]}
      actions={
        <Button asChild size="sm" className="bg-indigo-600 hover:bg-indigo-700 text-white whitespace-nowrap">
          <Link href="/teacher/exams/new">
            <Plus className="h-4 w-4" />
            <span>Publish New Exam</span>
          </Link>
        </Button>
      }
    >
      {/* Controls Toolbar */}
      <div className="space-y-4 rounded-2xl border border-slate-200/80 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div className="relative flex-1 max-w-md">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search title, subject, or syllabus..."
              aria-label="Search exams"
              className="h-10 w-full rounded-xl border border-slate-200 bg-slate-50 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={subjectFilter}
              onChange={(e) => setSubjectFilter(e.target.value)}
              aria-label="Filter by subject"
              className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
            >
              <option value="all">All Subjects</option>
              {subjects.map((sub) => (
                <option key={sub} value={sub}>
                  {sub}
                </option>
              ))}
            </select>

            <select
              value={classFilter}
              onChange={(e) => setClassFilter(e.target.value)}
              aria-label="Filter by class"
              className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
            >
              <option value="all">All Classes</option>
              {classes.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>

            <select
              value={sortBy}
              onChange={(e) =>
                setSortBy(e.target.value as "newest" | "title" | "attempted" | "pending")
              }
              aria-label="Sort exams"
              className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
            >
              <option value="newest">Sort: Newest</option>
              <option value="title">Sort: Title A–Z</option>
              <option value="attempted">Sort: Most Attempted</option>
              <option value="pending">Sort: Pending Grading</option>
            </select>

            <span className="px-2 text-xs font-semibold text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
              {filtered.length} exam{filtered.length === 1 ? "" : "s"}
            </span>
          </div>
        </div>

        {/* Status Filter Tabs */}
        <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
          {STATUS_FILTERS.map((f) => {
            const active = statusFilter === f.value;
            return (
              <button
                key={f.value}
                type="button"
                onClick={() => setStatusFilter(f.value)}
                className={`whitespace-nowrap shrink-0 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                  active
                    ? "bg-indigo-600 text-white"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
                }`}
              >
                {f.label}
              </button>
            );
          })}
        </div>
      </div>

      {error && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-200">
          <span>{error}</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setRetryKey((k) => k + 1)}
          >
            <RefreshCw className="h-3.5 w-3.5" />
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
              className="h-64 rounded-2xl border border-slate-200/80 bg-white p-5 animate-pulse dark:border-slate-800 dark:bg-slate-900"
            />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-16 text-center dark:border-slate-700 dark:bg-slate-900">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-400">
            <BookOpenCheck className="h-7 w-7" />
          </div>
          <h2 className="portal-display mt-4 text-lg font-bold text-slate-900 dark:text-white">
            {exams.length === 0 ? "No examinations yet" : "No exams match your filters"}
          </h2>
          <p className="mt-1.5 max-w-md text-sm text-slate-500 dark:text-slate-400">
            {exams.length === 0
              ? "Upload an exam PDF or create questions manually using the 4-step exam publisher."
              : "Try clearing your search term or switching the status, subject, or class filters."}
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
            {exams.length > 0 && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setSearch("");
                  setStatusFilter("all");
                  setSubjectFilter("all");
                  setClassFilter("all");
                }}
              >
                Clear Filters
              </Button>
            )}
            <Button asChild className="bg-indigo-600 hover:bg-indigo-700 text-white">
              <Link href="/teacher/exams/new">
                <FilePlus2 className="h-4 w-4" />
                Publish Your First Exam
              </Link>
            </Button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
          {filtered.map((exam) => {
            const assignedClasses = exam.assignedClassIds
              .map((cid) => classMap.get(cid)?.name)
              .filter(Boolean) as string[];
            const assignedCount =
              exam.assignedStudentIds.length > 0
                ? exam.assignedStudentIds.length
                : exam.assignedClassIds.reduce(
                    (acc, cid) => acc + (classMap.get(cid)?.studentIds.length ?? 0),
                    0
                  );
            const stats = demoAttemptStats[exam.id] ?? {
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
              <Link
                key={exam.id}
                href={`/teacher/exams/${exam.id}`}
                className="group flex flex-col justify-between rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs transition-[transform,box-shadow,border-color] duration-200 ease-out hover:-translate-y-0.5 hover:border-indigo-300 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-indigo-700"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant={getStatusBadgeVariant(exam.status)}>
                        {getStatusLabel(exam.status)}
                      </Badge>
                      {exam.isDemo && (
                        <Badge variant="warning">Local Demo</Badge>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={(e) => void handleDelete(e, exam)}
                      title="Delete exam"
                      aria-label={`Delete ${exam.title}`}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40 transition-colors cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <div>
                    <h3 className="portal-display line-clamp-2 text-base font-bold text-slate-900 group-hover:text-indigo-700 dark:text-white dark:group-hover:text-indigo-300 transition-colors">
                      {exam.title}
                    </h3>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      {exam.subject}
                      {assignedClasses.length > 0 && (
                        <>
                          <span aria-hidden="true"> · </span>
                          {assignedClasses.join(", ")}
                        </>
                      )}
                    </p>
                  </div>

                  {exam.syllabus && (
                    <p className="line-clamp-2 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                      {exam.syllabus}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-xs text-slate-600 dark:text-slate-300 tabular-nums">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-3.5 w-3.5 text-slate-400" />
                      {formatDurationReadable(exam.durationMinutes)}
                    </span>
                    <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                    <span>Pass: {exam.passingScorePercent}%</span>
                    <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                    <span>
                      {exam.questions.length} Q ({exam.totalMarks} marks)
                    </span>
                  </div>

                  {/* Participation & Grading Bars */}
                  <div className="space-y-2.5 border-t border-slate-100 pt-3 dark:border-slate-800/80 text-[11px] tabular-nums">
                    <div>
                      <div className="flex items-center justify-between text-slate-600 dark:text-slate-400">
                        <span>Assigned / Attempted</span>
                        <span className="font-semibold text-slate-900 dark:text-white">
                          {stats.attempted} / {assignedCount || "—"}
                        </span>
                      </div>
                      <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                        <div
                          className="h-full rounded-full bg-indigo-500 transition-all"
                          style={{ width: `${participationPct}%` }}
                        />
                      </div>
                    </div>
                    <div>
                      <div className="flex items-center justify-between text-slate-600 dark:text-slate-400">
                        <span>Fully Checked</span>
                        <span className="font-semibold text-slate-900 dark:text-white">
                          {stats.finalized} / {stats.attempted || 0}
                        </span>
                      </div>
                      <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                        <div
                          className="h-full rounded-full bg-teal-500 transition-all"
                          style={{ width: `${gradingPct}%` }}
                        />
                      </div>
                    </div>
                  </div>
                </div>

                <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3 text-xs dark:border-slate-800">
                  <span className="text-slate-400 tabular-nums">
                    {formatDateTime(exam.publishedAt || exam.createdAt)}
                  </span>
                  <span className="inline-flex items-center gap-1 font-semibold text-indigo-600 dark:text-indigo-400 group-hover:translate-x-0.5 transition-transform">
                    View Details
                    <ArrowRight className="h-3.5 w-3.5" />
                  </span>
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </TeacherShell>
  );
}
