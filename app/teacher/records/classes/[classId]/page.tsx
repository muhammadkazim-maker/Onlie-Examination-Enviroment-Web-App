"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpDown,
  Download,
  Loader2,
  Printer,
  Search,
  Users,
} from "lucide-react";
import { CohortAnalyticsPanel } from "@/components/teacher/teacher-analytics-panels";
import { TeacherShell } from "@/components/teacher/teacher-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  selectLatestFinalizedAttemptsPerStudentExam,
  summarizeStudentForRoster,
} from "@/lib/academic-analytics";
import { downloadCsvFile, slugifyReportFilename } from "@/lib/report-export";
import { useTeacherGrandRecords } from "@/lib/teacher-grand-records";
import type { PortalExam } from "@/types/teacher-portal";

type SortKey = "name" | "code" | "attempts" | "average";

export default function ClassRecordPage() {
  const params = useParams<{ classId: string }>();
  const classId = params?.classId ?? "";
  const {
    classes,
    students: allStudents,
    exams,
    attempts,
    loading,
    error,
  } = useTeacherGrandRecords();

  const [searchQuery, setSearchQuery] = React.useState("");
  const [sortBy, setSortBy] = React.useState<SortKey>("name");
  const [sortAsc, setSortAsc] = React.useState(true);

  const schoolClass = React.useMemo(
    () => classes.find((c) => c.id === classId) ?? null,
    [classes, classId]
  );

  const students = React.useMemo(() => {
    if (!schoolClass) return [];
    const memberSet = new Set(schoolClass.studentIds);
    return allStudents.filter(
      (s) => s.classId === classId || memberSet.has(s.id)
    );
  }, [allStudents, schoolClass, classId]);

  const examMap = React.useMemo(() => {
    const map = new Map<string, PortalExam>();
    exams.forEach((e) => map.set(e.id, e));
    return map;
  }, [exams]);

  const classStudentIds = React.useMemo(
    () => new Set(students.map((s) => s.id)),
    [students]
  );

  const classExams = React.useMemo(
    () =>
      exams.filter(
        (e) =>
          e.assignedClassIds.includes(classId) ||
          e.assignedStudentIds.some((sid) => classStudentIds.has(sid))
      ),
    [exams, classId, classStudentIds]
  );

  const classAttempts = React.useMemo(
    () =>
      attempts.filter(
        (a) => a.classId === classId || classStudentIds.has(a.studentId)
      ),
    [attempts, classId, classStudentIds]
  );

  const studentRows = React.useMemo(() => {
    const rows = students.map((stu) => {
      const summary = summarizeStudentForRoster(stu.id, classAttempts, examMap);
      return {
        student: stu,
        attemptCount: summary.attemptCount,
        finalizedCount: summary.finalizedExamCount,
        awaitingCount: summary.awaitingCount,
        averageFinalPercent: summary.averageFinalPercent,
      };
    });

    const filtered = rows.filter((r) => {
      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase();
      return (
        r.student.name.toLowerCase().includes(q) ||
        r.student.studentCode.toLowerCase().includes(q) ||
        r.student.email.toLowerCase().includes(q)
      );
    });

    filtered.sort((a, b) => {
      let cmp = 0;
      switch (sortBy) {
        case "code":
          cmp = a.student.studentCode.localeCompare(b.student.studentCode);
          break;
        case "attempts":
          cmp = a.attemptCount - b.attemptCount;
          break;
        case "average":
          cmp = (a.averageFinalPercent ?? -1) - (b.averageFinalPercent ?? -1);
          break;
        case "name":
        default:
          cmp = a.student.name.localeCompare(b.student.name);
          break;
      }
      return sortAsc ? cmp : -cmp;
    });

    return filtered;
  }, [students, classAttempts, examMap, searchQuery, sortBy, sortAsc]);

  const classLatestFinalized = React.useMemo(
    () => selectLatestFinalizedAttemptsPerStudentExam(classAttempts, examMap),
    [classAttempts, examMap]
  );

  const classAvgFinal = React.useMemo(() => {
    if (classLatestFinalized.length === 0) return null;
    const sum = classLatestFinalized.reduce(
      (acc, a) => acc + (a.finalPercentage ?? 0),
      0
    );
    return Math.round((sum / classLatestFinalized.length) * 10) / 10;
  }, [classLatestFinalized]);

  const handleExportCsv = React.useCallback(() => {
    if (!schoolClass) return;
    const slug = slugifyReportFilename(`${schoolClass.name}-grand-report`);
    downloadCsvFile(
      `${slug}.csv`,
      [
        "Student Name",
        "Roll / Student ID",
        "Email",
        "Class",
        "Total Attempts",
        "Finalized Exams (Latest Attempt)",
        "Awaiting Grading",
        "Finalized Average (%)",
      ],
      studentRows.map((row) => [
        row.student.name,
        row.student.studentCode,
        row.student.email,
        schoolClass.name,
        row.attemptCount,
        row.finalizedCount,
        row.awaitingCount,
        row.averageFinalPercent !== null ? `${row.averageFinalPercent.toFixed(1)}%` : "N/A",
      ])
    );
  }, [schoolClass, studentRows]);

  const toggleSort = (key: SortKey) => {
    if (sortBy === key) {
      setSortAsc((v) => !v);
    } else {
      setSortBy(key);
      setSortAsc(key === "name" || key === "code");
    }
  };

  if (loading) {
    return (
      <TeacherShell
        title="Class Record"
        breadcrumbs={[
          { label: "Dashboard", href: "/teacher" },
          { label: "Grand Records", href: "/teacher/records" },
          { label: "Loading..." },
        ]}
      >
        <div className="flex items-center justify-center py-24">
          <Loader2 className="h-8 w-8 animate-spin text-indigo-600" />
        </div>
      </TeacherShell>
    );
  }

  if (!schoolClass) {
    return (
      <TeacherShell
        title="Class Not Found"
        breadcrumbs={[
          { label: "Dashboard", href: "/teacher" },
          { label: "Grand Records", href: "/teacher/records" },
          { label: "Not Found" },
        ]}
      >
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center dark:border-white/[0.10] dark:bg-[#0A0A0E]">
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {error ||
              "This class record was not found or is outside your authorized faculty class assignments."}
          </p>
          <Button asChild variant="outline" className="mt-4 gap-1.5">
            <Link href="/teacher/records">
              <ArrowLeft className="h-4 w-4" />
              Back to Grand Records
            </Link>
          </Button>
        </div>
      </TeacherShell>
    );
  }

  return (
    <TeacherShell
      title={schoolClass.name}
      subtitle={`${schoolClass.section || "General Curriculum"} · Academic Year ${schoolClass.academicYear || "2026–2027"}`}
      breadcrumbs={[
        { label: "Dashboard", href: "/teacher" },
        { label: "Grand Records", href: "/teacher/records" },
        { label: schoolClass.name },
      ]}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={handleExportCsv}
            className="min-h-[44px] lg:h-9 lg:min-h-0 lg:px-3 lg:text-xs gap-1.5"
          >
            <Download className="h-4 w-4" />
            Export CSV
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => window.print()}
            className="min-h-[44px] lg:h-9 lg:min-h-0 lg:px-3 lg:text-xs gap-1.5"
          >
            <Printer className="h-4 w-4" />
            Print Report
          </Button>
          <Button
            asChild
            variant="outline"
            className="min-h-[44px] lg:h-9 lg:min-h-0 lg:px-3 lg:text-xs gap-1.5"
          >
            <Link href="/teacher/records">
              <ArrowLeft className="h-4 w-4" />
              All Classes
            </Link>
          </Button>
        </div>
      }
    >
      <div className="report-printable space-y-6">
        {/* Print-only report masthead */}
        <div className="hidden print:block border-b border-slate-300 pb-3">
          <h2 className="text-xl font-bold text-slate-900">
            Class Grand Report — {schoolClass.name}
          </h2>
          <p className="text-xs text-slate-600">
            {schoolClass.section || "General Curriculum"} ·{" "}
            {schoolClass.academicYear || "Active Term"} · Generated{" "}
            {new Date().toLocaleDateString()}
          </p>
        </div>

        {/* Overview KPIs */}
        <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-xs dark:border-white/[0.10] dark:bg-[#0A0A0E]">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Enrolled Students
            </p>
            <p className="mt-1.5 text-3xl font-bold text-slate-900 tabular-nums dark:text-white">
              {students.length}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-xs dark:border-white/[0.10] dark:bg-[#0A0A0E]">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Assigned Exams
            </p>
            <p className="mt-1.5 text-3xl font-bold text-slate-900 tabular-nums dark:text-white">
              {classExams.length}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-xs dark:border-white/[0.10] dark:bg-[#0A0A0E]">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Finalized Submissions
            </p>
            <p className="mt-1.5 text-3xl font-bold text-emerald-600 tabular-nums dark:text-emerald-400">
              {classLatestFinalized.length}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-xs dark:border-white/[0.10] dark:bg-[#0A0A0E]">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Class Final Average
            </p>
            <p className="mt-1.5 text-3xl font-bold text-indigo-600 tabular-nums dark:text-indigo-400">
              {classAvgFinal !== null ? `${classAvgFinal.toFixed(1)}%` : "—"}
            </p>
            <p className="mt-1 text-[11px] text-slate-400">Latest finalized per exam</p>
          </div>
        </div>

        <CohortAnalyticsPanel
          title="Class Performance Analytics"
          subtitle={`Cross-subject metrics and score distributions for ${schoolClass.name}.`}
          studentsCount={students.length}
          exams={classExams}
          attempts={classAttempts}
        />

        {/* Search & Roster Table */}
        <div className="rounded-2xl border border-slate-200 bg-white shadow-xs dark:border-white/[0.10] dark:bg-[#0A0A0E]">
          <div className="print-hide flex flex-col gap-3 border-b border-slate-100 p-4 sm:flex-row sm:items-center sm:justify-between dark:border-white/[0.08]">
            <div className="relative flex-1 md:max-w-md">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search students by name, ID, or email..."
                className="h-11 sm:h-10 pl-9"
              />
            </div>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 md:hidden flex-1">
                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as SortKey)}
                  aria-label="Sort students"
                  className="h-11 flex-1 rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 dark:border-white/[0.12] dark:bg-[#101018] dark:text-slate-200"
                >
                  <option value="name">Sort: Name</option>
                  <option value="code">Sort: Student ID</option>
                  <option value="attempts">Sort: Attempts</option>
                  <option value="average">Sort: Final Avg</option>
                </select>
                <button
                  type="button"
                  onClick={() => setSortAsc((v) => !v)}
                  aria-label={sortAsc ? "Sort descending" : "Sort ascending"}
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 dark:border-white/[0.12] dark:bg-[#101018] dark:text-slate-300 cursor-pointer"
                >
                  <ArrowUpDown className="h-4 w-4" />
                </button>
              </div>
              <p className="shrink-0 text-xs text-slate-500 tabular-nums dark:text-slate-400">
                {studentRows.length} / {students.length}
              </p>
            </div>
          </div>

          {students.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
              <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-slate-100 text-slate-500 dark:bg-[#12121A]">
                <Users className="h-5 w-5" />
              </div>
              <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                No students assigned to this class yet
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Students appear automatically when they register or are enrolled in this class.
              </p>
            </div>
          ) : (
            <>
              {/* Desktop Table */}
              <div className="hidden overflow-x-auto py-2 md:block print:block">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-100 bg-slate-50/70 text-xs font-semibold text-slate-500 dark:border-white/[0.08] dark:bg-[#101018] dark:text-slate-400">
                    <tr>
                      <th className="px-5 py-3">
                        <button
                          type="button"
                          onClick={() => toggleSort("name")}
                          className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                        >
                          Student
                          <ArrowUpDown className="h-3.5 w-3.5" />
                        </button>
                      </th>
                      <th className="px-5 py-3">
                        <button
                          type="button"
                          onClick={() => toggleSort("code")}
                          className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                        >
                          Student ID
                          <ArrowUpDown className="h-3.5 w-3.5" />
                        </button>
                      </th>
                      <th className="px-5 py-3">
                        <button
                          type="button"
                          onClick={() => toggleSort("attempts")}
                          className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                        >
                          Attempts
                          <ArrowUpDown className="h-3.5 w-3.5" />
                        </button>
                      </th>
                      <th className="px-5 py-3">Status</th>
                      <th className="px-5 py-3">
                        <button
                          type="button"
                          onClick={() => toggleSort("average")}
                          className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                        >
                          Final Average
                          <ArrowUpDown className="h-3.5 w-3.5" />
                        </button>
                      </th>
                      <th className="print-hide px-5 py-3 text-right">Record</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                    {studentRows.map((row) => (
                      <tr
                        key={row.student.id}
                        className="transition-colors hover:bg-slate-50/80 dark:hover:bg-white/[0.02]"
                      >
                        <td className="px-5 py-3.5">
                          <Link
                            href={`/teacher/records/students/${row.student.id}`}
                            className="font-semibold text-slate-900 hover:text-indigo-600 dark:text-white dark:hover:text-indigo-400"
                          >
                            {row.student.name}
                          </Link>
                          <p className="text-xs text-slate-500 dark:text-slate-400">
                            {row.student.email}
                          </p>
                        </td>
                        <td className="px-5 py-3.5 font-mono text-xs text-slate-600 tabular-nums dark:text-slate-300">
                          {row.student.studentCode}
                        </td>
                        <td className="px-5 py-3.5 text-slate-700 tabular-nums dark:text-slate-300">
                          {row.attemptCount}
                          <span className="ml-1 text-xs text-slate-400">
                            ({row.finalizedCount} finalized)
                          </span>
                        </td>
                        <td className="px-5 py-3.5">
                          {row.awaitingCount > 0 ? (
                            <span className="inline-flex items-center rounded-md bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700 dark:bg-amber-950/60 dark:text-amber-300">
                              {row.awaitingCount} awaiting review
                            </span>
                          ) : row.finalizedCount > 0 ? (
                            <span className="inline-flex items-center rounded-md bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                              Up to date
                            </span>
                          ) : (
                            <span className="text-xs text-slate-400">
                              No submissions
                            </span>
                          )}
                        </td>
                        <td className="px-5 py-3.5 font-semibold text-slate-900 tabular-nums dark:text-white">
                          {row.averageFinalPercent !== null
                            ? `${row.averageFinalPercent.toFixed(1)}%`
                            : "—"}
                        </td>
                        <td className="print-hide px-5 py-3.5 text-right">
                          <Link
                            href={`/teacher/records/students/${row.student.id}`}
                            className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-700 dark:text-indigo-400"
                          >
                            View Report
                            <ArrowRight className="h-3.5 w-3.5" />
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Mobile Cards (< md) */}
              <div className="divide-y divide-slate-100 md:hidden print:hidden dark:divide-white/[0.06]">
                {studentRows.map((row) => (
                  <Link
                    key={row.student.id}
                    href={`/teacher/records/students/${row.student.id}`}
                    className="flex min-h-[72px] items-center justify-between gap-3 p-4 transition-colors active:bg-slate-50 hover:bg-slate-50 dark:hover:bg-white/[0.02]"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <p className="truncate text-sm font-semibold text-slate-900 dark:text-white">
                        {row.student.name}
                      </p>
                      <p className="truncate text-xs text-slate-500 tabular-nums dark:text-slate-400">
                        {row.student.studentCode} · {row.attemptCount} attempt
                        {row.attemptCount === 1 ? "" : "s"}
                      </p>
                      <p className="text-[11px] font-medium">
                        {row.awaitingCount > 0 ? (
                          <span className="text-amber-700 dark:text-amber-400">
                            {row.awaitingCount} awaiting review
                          </span>
                        ) : row.finalizedCount > 0 ? (
                          <span className="text-emerald-700 dark:text-emerald-400">
                            {row.finalizedCount} finalized
                          </span>
                        ) : (
                          <span className="text-slate-400">
                            No submissions yet
                          </span>
                        )}
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="text-base font-bold text-slate-900 tabular-nums dark:text-white">
                        {row.averageFinalPercent !== null
                          ? `${row.averageFinalPercent.toFixed(1)}%`
                          : "—"}
                      </p>
                      <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-indigo-600 dark:text-indigo-400">
                        Open
                        <ArrowRight className="h-3 w-3" />
                      </span>
                    </div>
                  </Link>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </TeacherShell>
  );
}
