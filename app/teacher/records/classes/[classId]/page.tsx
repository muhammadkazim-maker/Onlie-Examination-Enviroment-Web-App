"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpDown,
  Database,
  Plus,
  Search,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { useAuth } from "@/components/providers/auth-provider";
import { CohortAnalyticsPanel } from "@/components/teacher/teacher-analytics-panels";
import { TeacherShell } from "@/components/teacher/teacher-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  addStudentToClass,
  readLocalDevStore,
  subscribeAllPortalExams,
  subscribeLocalDevStore,
  subscribePortalAttemptsForExams,
} from "@/lib/teacher-portal-repo";
import { isAttemptTerminated } from "@/types/exam";
import type {
  PortalAttempt,
  PortalExam,
  SchoolClass,
  StudentRecord,
} from "@/types/teacher-portal";

type SortKey = "name" | "code" | "attempts" | "average";

export default function ClassRecordPage() {
  const params = useParams<{ classId: string }>();
  const classId = params?.classId ?? "";
  const { profile, isConfigured } = useAuth();

  const [schoolClass, setSchoolClass] = React.useState<SchoolClass | null>(null);
  const [students, setStudents] = React.useState<StudentRecord[]>([]);
  const [exams, setExams] = React.useState<PortalExam[]>([]);
  const [attempts, setAttempts] = React.useState<PortalAttempt[]>([]);

  const [searchQuery, setSearchQuery] = React.useState("");
  const [sortBy, setSortBy] = React.useState<SortKey>("name");
  const [sortAsc, setSortAsc] = React.useState(true);

  const [showAddStudent, setShowAddStudent] = React.useState(false);
  const [stuName, setStuName] = React.useState("");
  const [stuCode, setStuCode] = React.useState("");
  const [stuEmail, setStuEmail] = React.useState("");
  const [stuError, setStuError] = React.useState<string | null>(null);

  React.useEffect(() => {
    const sync = () => {
      const store = readLocalDevStore();
      setSchoolClass(store.classes.find((c) => c.id === classId) ?? null);
      setStudents(store.students.filter((s) => s.classId === classId));
    };
    sync();
    return subscribeLocalDevStore(sync);
  }, [classId]);

  React.useEffect(() => {
    return subscribeAllPortalExams(
      profile?.uid ?? null,
      isConfigured,
      (list) => setExams(list)
    );
  }, [profile?.uid, isConfigured]);

  React.useEffect(() => {
    return subscribePortalAttemptsForExams(exams, isConfigured, (list) => {
      setAttempts(list);
    });
  }, [exams, isConfigured]);

  const studentRows = React.useMemo(() => {
    const rows = students.map((stu) => {
      const stuAttempts = attempts.filter((a) => a.studentId === stu.id);
      const finalized = stuAttempts.filter(
        (a) => a.gradingStatus === "finalized" && typeof a.finalPercentage === "number"
      );
      const awaiting = stuAttempts.filter(
        (a) =>
          a.gradingStatus !== "finalized" &&
          (a.status === "submitted" || isAttemptTerminated(a.status))
      );
      const avgFinal =
        finalized.length > 0
          ? finalized.reduce((s, a) => s + (a.finalPercentage ?? 0), 0) / finalized.length
          : null;

      return {
        student: stu,
        attemptCount: stuAttempts.length,
        finalizedCount: finalized.length,
        awaitingCount: awaiting.length,
        averageFinalPercent: avgFinal,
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
  }, [students, attempts, searchQuery, sortBy, sortAsc]);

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

  const classFinalized = React.useMemo(
    () =>
      attempts.filter(
        (a) =>
          (a.classId === classId || classStudentIds.has(a.studentId)) &&
          a.gradingStatus === "finalized" &&
          typeof a.finalPercentage === "number"
      ),
    [attempts, classId, classStudentIds]
  );

  const classAvgFinal =
    classFinalized.length > 0
      ? classFinalized.reduce((s, a) => s + (a.finalPercentage ?? 0), 0) /
        classFinalized.length
      : null;

  const toggleSort = (key: SortKey) => {
    if (sortBy === key) {
      setSortAsc((v) => !v);
    } else {
      setSortBy(key);
      setSortAsc(key === "name" || key === "code");
    }
  };

  const handleAddStudent = (e: React.FormEvent) => {
    e.preventDefault();
    if (!stuName.trim() || !stuCode.trim() || !stuEmail.trim()) {
      setStuError("Please fill in student name, student ID, and email.");
      return;
    }
    setStuError(null);
    addStudentToClass({
      name: stuName,
      studentCode: stuCode,
      email: stuEmail,
      classId,
    });
    setStuName("");
    setStuCode("");
    setStuEmail("");
    setShowAddStudent(false);
  };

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
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center dark:border-slate-800 dark:bg-slate-900">
          <p className="text-sm text-slate-600 dark:text-slate-400">
            This class record could not be found in your current Local Dev Mode roster.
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
            asChild
            variant="outline"
            className="min-h-[44px] lg:h-9 lg:min-h-0 lg:px-3 lg:text-xs gap-1.5"
          >
            <Link href="/teacher/records">
              <ArrowLeft className="h-4 w-4" />
              All Classes
            </Link>
          </Button>
          <Button
            onClick={() => setShowAddStudent((v) => !v)}
            className="min-h-[44px] lg:h-9 lg:min-h-0 lg:px-3.5 lg:text-xs gap-1.5 bg-indigo-600 text-white hover:bg-indigo-700"
          >
            {showAddStudent ? <X className="h-4 w-4" /> : <UserPlus className="h-4 w-4" />}
            {showAddStudent ? "Close" : "Add Student"}
          </Button>
        </div>
      }
    >
      <div className="space-y-6">
        {schoolClass.isDemo ? (
          <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50/90 px-4 py-3 text-sm text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
            <Database className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <span>
              <strong>Local Dev Mode Demo Class:</strong> Sample roster and linked exam
              records stored in browser localStorage.
            </span>
          </div>
        ) : null}

        {/* Inline Add Student Form */}
        {showAddStudent ? (
          <form
            onSubmit={handleAddStudent}
            className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900"
          >
            <h2 className="mb-3 text-base font-semibold text-slate-900 dark:text-white">
              Add Student to {schoolClass.name}
            </h2>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  Full Name *
                </label>
                <Input
                  value={stuName}
                  onChange={(e) => setStuName(e.target.value)}
                  placeholder="e.g. Nadia Hassan"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  Student ID *
                </label>
                <Input
                  value={stuCode}
                  onChange={(e) => setStuCode(e.target.value)}
                  placeholder="e.g. SE-1042"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  Email Address *
                </label>
                <Input
                  type="email"
                  value={stuEmail}
                  onChange={(e) => setStuEmail(e.target.value)}
                  placeholder="student@school.edu"
                />
              </div>
            </div>
            {stuError ? (
              <p className="mt-3 text-xs font-medium text-rose-600 dark:text-rose-400">
                {stuError}
              </p>
            ) : null}
            <div className="mt-4 flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setShowAddStudent(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                className="bg-indigo-600 text-white hover:bg-indigo-700"
              >
                <Plus className="mr-1 h-4 w-4" />
                Save Student
              </Button>
            </div>
          </form>
        ) : null}

        {/* Overview KPIs */}
        <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Enrolled Students
            </p>
            <p className="mt-1.5 text-3xl font-bold text-slate-900 tabular-nums dark:text-white">
              {students.length}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Assigned Exams
            </p>
            <p className="mt-1.5 text-3xl font-bold text-slate-900 tabular-nums dark:text-white">
              {classExams.length}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Finalized Submissions
            </p>
            <p className="mt-1.5 text-3xl font-bold text-emerald-600 tabular-nums dark:text-emerald-400">
              {classFinalized.length}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Class Final Average
            </p>
            <p className="mt-1.5 text-3xl font-bold text-indigo-600 tabular-nums dark:text-indigo-400">
              {classAvgFinal !== null ? `${classAvgFinal.toFixed(1)}%` : "—"}
            </p>
            <p className="mt-1 text-[11px] text-slate-400">Finalized scores only</p>
          </div>
        </div>

        <CohortAnalyticsPanel
          title="Class Performance Analytics"
          subtitle={`Shared metrics and score distributions for ${schoolClass.name}.`}
          studentsCount={students.length}
          exams={classExams}
          attempts={attempts.filter(
            (a) => a.classId === classId || classStudentIds.has(a.studentId)
          )}
        />

        {/* Search & Roster Table */}
        <div className="rounded-2xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-col gap-3 border-b border-slate-100 p-4 sm:flex-row sm:items-center sm:justify-between dark:border-slate-800">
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
                  className="h-11 flex-1 rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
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
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300 cursor-pointer"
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
              <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-slate-100 text-slate-500 dark:bg-slate-800">
                <Users className="h-5 w-5" />
              </div>
              <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                No students in this class yet
              </p>
              <Button
                size="sm"
                className="mt-4 gap-1.5 bg-indigo-600 text-white hover:bg-indigo-700"
                onClick={() => setShowAddStudent(true)}
              >
                <UserPlus className="h-4 w-4" />
                Add First Student
              </Button>
            </div>
          ) : (
            <>
              {/* Desktop Table */}
              <div className="hidden overflow-x-auto md:block">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-100 bg-slate-50/70 text-xs font-semibold text-slate-500 dark:border-slate-800 dark:bg-slate-950/40 dark:text-slate-400">
                    <tr>
                      <th className="px-5 py-3">
                        <button
                          type="button"
                          onClick={() => toggleSort("name")}
                          className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white"
                        >
                          Student
                          <ArrowUpDown className="h-3.5 w-3.5" />
                        </button>
                      </th>
                      <th className="px-5 py-3">
                        <button
                          type="button"
                          onClick={() => toggleSort("code")}
                          className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white"
                        >
                          Student ID
                          <ArrowUpDown className="h-3.5 w-3.5" />
                        </button>
                      </th>
                      <th className="px-5 py-3">
                        <button
                          type="button"
                          onClick={() => toggleSort("attempts")}
                          className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white"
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
                          className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white"
                        >
                          Final Average
                          <ArrowUpDown className="h-3.5 w-3.5" />
                        </button>
                      </th>
                      <th className="px-5 py-3 text-right">Record</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {studentRows.map((row) => (
                      <tr
                        key={row.student.id}
                        className="transition-colors hover:bg-slate-50/80 dark:hover:bg-slate-800/40"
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
                            <span className="text-xs text-slate-400">No submissions</span>
                          )}
                        </td>
                        <td className="px-5 py-3.5 font-semibold text-slate-900 tabular-nums dark:text-white">
                          {row.averageFinalPercent !== null
                            ? `${row.averageFinalPercent.toFixed(1)}%`
                            : "—"}
                        </td>
                        <td className="px-5 py-3.5 text-right">
                          <Link
                            href={`/teacher/records/students/${row.student.id}`}
                            className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-700 dark:text-indigo-400"
                          >
                            View Profile
                            <ArrowRight className="h-3.5 w-3.5" />
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Mobile Cards */}
              <div className="divide-y divide-slate-100 md:hidden dark:divide-slate-800">
                {studentRows.map((row) => (
                  <Link
                    key={row.student.id}
                    href={`/teacher/records/students/${row.student.id}`}
                    className="flex min-h-[72px] items-center justify-between gap-3 p-4 transition-colors active:bg-slate-50 hover:bg-slate-50 dark:hover:bg-slate-800/40"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <p className="truncate text-sm font-semibold text-slate-900 dark:text-white">
                        {row.student.name}
                      </p>
                      <p className="truncate text-xs text-slate-500 tabular-nums dark:text-slate-400">
                        {row.student.studentCode} · {row.attemptCount} attempt{row.attemptCount === 1 ? "" : "s"}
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
                          <span className="text-slate-400">No submissions yet</span>
                        )}
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="text-base font-bold text-slate-900 tabular-nums dark:text-white">
                        {row.averageFinalPercent !== null
                          ? `${row.averageFinalPercent.toFixed(0)}%`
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
