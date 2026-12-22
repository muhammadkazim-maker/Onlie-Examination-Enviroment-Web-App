"use client";

import * as React from "react";
import Link from "next/link";
import {
  ArrowRight,
  BookOpen,
  Calendar,
  Clock,
  FileText,
  RotateCcw,
  Search,
  SlidersHorizontal,
} from "lucide-react";
import { useAuth } from "@/components/providers/auth-provider";
import { StudentShell } from "@/components/student/student-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  getExamAvailabilityView,
  toEpochMs,
  type ExamAvailabilityState,
} from "@/lib/academic-analytics";
import {
  formatPktDateTime,
  formatRemainingCountdown,
  resolveExamOwnerTeacherName,
} from "@/lib/exam-availability";
import { useStudentPortalData } from "@/lib/student-portal-data";

const STATUS_BADGE_MAP: Record<
  ExamAvailabilityState,
  { variant: "default" | "secondary" | "success" | "warning" | "destructive" }
> = {
  upcoming: { variant: "warning" },
  available: { variant: "default" },
  in_progress: { variant: "default" },
  submitted: { variant: "secondary" },
  result_pending: { variant: "warning" },
  completed: { variant: "success" },
};

const STATUS_FILTERS: { value: "all" | ExamAvailabilityState; label: string }[] = [
  { value: "all", label: "All" },
  { value: "available", label: "Available" },
  { value: "upcoming", label: "Upcoming" },
  { value: "in_progress", label: "In Progress" },
  { value: "submitted", label: "Submitted" },
  { value: "result_pending", label: "Result Pending" },
  { value: "completed", label: "Completed" },
];

export default function StudentAvailableExamsPage() {
  const { profile, isConfigured } = useAuth();
  const dataset = useStudentPortalData(profile?.uid, isConfigured, profile?.classId);

  const [searchQuery, setSearchQuery] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState<"all" | ExamAvailabilityState>("all");
  const [subjectFilter, setSubjectFilter] = React.useState("all");
  const [sortBy, setSortBy] = React.useState<"date_desc" | "date_asc" | "title" | "duration">("date_desc");

  const subjects = React.useMemo(() => {
    const s = new Set<string>();
    dataset.exams.forEach((e) => {
      if (e.subject) s.add(e.subject);
    });
    return Array.from(s).sort();
  }, [dataset.exams]);

  const enriched = React.useMemo(() => {
    return dataset.exams.map((exam) => ({
      exam,
      view: getExamAvailabilityView(exam, dataset.attempts, dataset.nowMs),
    }));
  }, [dataset.exams, dataset.attempts, dataset.nowMs]);

  const filtered = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return enriched
      .filter(({ exam, view }) => {
        if (statusFilter !== "all" && view.state !== statusFilter) return false;
        if (subjectFilter !== "all" && (exam.subject || "General") !== subjectFilter) {
          return false;
        }
        if (q) {
          const hay = `${exam.title} ${exam.subject} ${exam.syllabus}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (sortBy === "title") {
          return a.exam.title.localeCompare(b.exam.title);
        }
        if (sortBy === "duration") {
          return a.exam.durationMinutes - b.exam.durationMinutes;
        }
        const ta =
          a.view.scheduledStartMs ??
          toEpochMs(a.exam.publishedAt) ??
          toEpochMs(a.exam.createdAt) ??
          0;
        const tb =
          b.view.scheduledStartMs ??
          toEpochMs(b.exam.publishedAt) ??
          toEpochMs(b.exam.createdAt) ??
          0;
        return sortBy === "date_asc" ? ta - tb : tb - ta;
      });
  }, [enriched, searchQuery, statusFilter, subjectFilter, sortBy]);

  return (
    <StudentShell
      title="New Exam Available"
      subtitle="Browse examinations assigned to you, review instructions, and continue active attempts."
      breadcrumbs={[
        { label: "Dashboard", href: "/student" },
        { label: "New Exam Available" },
      ]}
      notifications={dataset.notifications}
    >
      {/* Responsive Search & Filter Controls */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-slate-900 space-y-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="relative flex-1 min-w-0">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search exams by title, subject, or syllabus..."
              className="pl-9 min-h-[44px]"
              aria-label="Search available exams"
            />
          </div>

          <div className="flex w-full min-w-0 flex-wrap items-center gap-2 sm:w-auto sm:shrink-0">
            <div className="flex min-w-0 flex-1 items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 sm:flex-none">
              <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
              <select
                value={subjectFilter}
                onChange={(e) => setSubjectFilter(e.target.value)}
                aria-label="Filter by subject"
                className="min-h-[44px] w-full min-w-0 max-w-full rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 sm:w-auto"
              >
                <option value="all">All Subjects</option>
                {subjects.map((subj) => (
                  <option key={subj} value={subj}>
                    {subj}
                  </option>
                ))}
              </select>
            </div>

            <select
              value={sortBy}
              onChange={(e) =>
                setSortBy(e.target.value as "date_desc" | "date_asc" | "title" | "duration")
              }
              aria-label="Sort examinations"
              className="min-h-[44px] min-w-0 max-w-full flex-1 rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 sm:flex-none"
            >
              <option value="date_desc">Newest First</option>
              <option value="date_asc">Earliest First</option>
              <option value="title">Title (A–Z)</option>
              <option value="duration">Duration</option>
            </select>
          </div>
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto portal-no-scrollbar pb-0.5">
          {STATUS_FILTERS.map((f) => {
            const active = statusFilter === f.value;
            return (
              <button
                key={f.value}
                type="button"
                onClick={() => setStatusFilter(f.value)}
                className={`min-h-[44px] sm:min-h-[34px] shrink-0 rounded-lg px-3.5 sm:px-3 py-1.5 text-xs font-medium transition-[transform,colors] duration-150 active:scale-[0.97] whitespace-nowrap cursor-pointer touch-manipulation ${
                  active
                    ? "bg-indigo-600 text-white shadow-xs"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
                }`}
              >
                {f.label}
              </button>
            );
          })}
          <span className="ml-auto shrink-0 pl-2 text-xs text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
            {filtered.length} {filtered.length === 1 ? "exam" : "exams"}
          </span>
        </div>
      </section>

      {dataset.loading ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {[1, 2, 3].map((k) => (
            <div
              key={k}
              className="h-64 animate-pulse rounded-2xl bg-slate-200/70 dark:bg-slate-800/60"
            />
          ))}
        </div>
      ) : dataset.exams.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center px-6 py-16 text-center">
            <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950/50 dark:text-indigo-400">
              <BookOpen className="h-7 w-7" />
            </div>
            <h2 className="portal-display text-lg font-bold text-slate-900 dark:text-white">
              No new examinations are available right now.
            </h2>
            <p className="mt-1.5 max-w-md text-sm text-slate-500 dark:text-slate-400">
              New examinations will appear here once assigned or scheduled by your teacher.
            </p>
            <Button asChild variant="outline" className="mt-5 min-h-[44px]">
              <Link href="/student">Back to Dashboard</Link>
            </Button>
          </CardContent>
        </Card>
      ) : filtered.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center px-6 py-14 text-center">
            <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
              No examinations match your current filters
            </p>
            <Button
              type="button"
              variant="outline"
              className="mt-4 min-h-[44px]"
              onClick={() => {
                setSearchQuery("");
                setStatusFilter("all");
                setSubjectFilter("all");
              }}
            >
              Clear Filters
            </Button>
          </CardContent>
        </Card>
      ) : (
        <section className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
          {filtered.map(({ exam, view }) => {
            const badgeCfg = STATUS_BADGE_MAP[view.state];
            const teacherName = resolveExamOwnerTeacherName(exam);
            const dateLabel =
              view.scheduledStartMs !== null
                ? formatPktDateTime(view.scheduledStartMs)
                : exam.publishedAt
                  ? formatPktDateTime(exam.publishedAt)
                  : null;

            return (
              <Card
                key={exam.id}
                className="flex h-full min-w-0 flex-col justify-between transition-[border-color,box-shadow] duration-200 hover:border-indigo-300 hover:shadow-md dark:hover:border-indigo-700"
              >
                <div className="space-y-3 p-5">
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 truncate">
                      {exam.subject || "General"}
                      {teacherName ? ` · ${teacherName}` : ""}
                    </span>
                    <Badge
                      variant={view.label === "Expired" ? "secondary" : badgeCfg.variant}
                      className="shrink-0"
                    >
                      {view.label}
                    </Badge>
                  </div>

                  <div className="space-y-1.5 min-w-0">
                    <h3 className="portal-display text-base font-bold leading-snug text-slate-900 dark:text-white break-words">
                      {exam.title}
                    </h3>
                    {exam.syllabus && (
                      <p className="line-clamp-2 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                        {exam.syllabus}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 pt-1 text-xs text-slate-600 dark:text-slate-300 tabular-nums">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-3.5 w-3.5 text-slate-400" />
                      {exam.durationMinutes} min
                    </span>
                    <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">
                      ·
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <FileText className="h-3.5 w-3.5 text-slate-400" />
                      {exam.questions.length} Qs
                    </span>
                    <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">
                      ·
                    </span>
                    <span>{exam.totalMarks} marks</span>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                    {dateLabel && (
                      <span className="inline-flex items-center gap-1">
                        <Calendar className="h-3 w-3" />
                        {view.state === "upcoming" ? `Starts ${dateLabel}` : dateLabel}
                      </span>
                    )}
                    {view.scheduledEndMs !== null && (
                      <>
                        {dateLabel && <span aria-hidden="true">·</span>}
                        <span
                          className={
                            view.label === "Expired"
                              ? "text-rose-600 dark:text-rose-400 font-medium"
                              : "text-amber-700 dark:text-amber-300 font-medium"
                          }
                        >
                          {view.label === "Expired"
                            ? `Expired ${formatPktDateTime(view.scheduledEndMs)}`
                            : `Closes ${formatPktDateTime(view.scheduledEndMs)} (${formatRemainingCountdown(view.scheduledEndMs - dataset.nowMs)})`}
                        </span>
                      </>
                    )}
                    {exam.writtenCount > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>
                          {exam.mcqCount} MCQ + {exam.writtenCount} Written
                        </span>
                      </>
                    )}
                  </div>

                  <div className="pt-0.5">
                    <span
                      className={`inline-flex items-center rounded-md px-2 py-1 text-[11px] font-semibold ${
                        view.eligibility.attemptsExhausted
                          ? "bg-rose-50 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300"
                          : view.canRetake
                            ? "bg-indigo-50 text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300"
                            : "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300"
                      }`}
                    >
                      {view.eligibility.attemptBadgeText}
                    </span>
                  </div>
                </div>

                <div className="flex flex-col gap-2 border-t border-slate-100 p-4 dark:border-slate-800">
                  <Button
                    asChild
                    className="min-h-[44px] w-full"
                    variant={
                      view.state === "available" || view.state === "in_progress"
                        ? "default"
                        : "outline"
                    }
                  >
                    <Link href={view.primaryActionHref}>
                      {view.canRetake && <RotateCcw className="h-4 w-4" />}
                      {view.primaryActionLabel}
                      {!view.canRetake && <ArrowRight className="h-4 w-4" />}
                    </Link>
                  </Button>

                  {view.canRetake && view.eligibility.latestCompletedAttempt && (
                    <Button
                      asChild
                      variant="outline"
                      size="sm"
                      className="min-h-[44px] w-full text-xs text-slate-700 dark:text-slate-200"
                    >
                      <Link
                        href={`/student/records/attempts/${view.eligibility.latestCompletedAttempt.id}`}
                      >
                        View Last Report
                        <ArrowRight className="h-3.5 w-3.5" />
                      </Link>
                    </Button>
                  )}
                </div>
              </Card>
            );
          })}
        </section>
      )}
    </StudentShell>
  );
}
