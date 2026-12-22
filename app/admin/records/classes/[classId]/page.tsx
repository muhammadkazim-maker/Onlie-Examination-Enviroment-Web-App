"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, ArrowRight, ArrowUpDown, Search, Users } from "lucide-react";
import { AdminShell } from "@/components/admin/admin-shell";
import { useAuth } from "@/components/providers/auth-provider";
import { CohortAnalyticsPanel } from "@/components/teacher/teacher-analytics-panels";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { isAttemptTerminated } from "@/types/exam";
import type {
  PortalAttempt,
  PortalExam,
  SchoolClass,
  StudentRecord,
} from "@/types/teacher-portal";

type SortKey = "name" | "code" | "attempts" | "average";

export default function AdminClassRecordPage() {
  const params = useParams<{ classId: string }>();
  const classId = params?.classId ?? "";
  const { getIdToken } = useAuth();

  const [schoolClass, setSchoolClass] = React.useState<SchoolClass | null>(null);
  const [students, setStudents] = React.useState<StudentRecord[]>([]);
  const [exams, setExams] = React.useState<PortalExam[]>([]);
  const [attempts, setAttempts] = React.useState<PortalAttempt[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const [searchQuery, setSearchQuery] = React.useState("");
  const [sortBy, setSortBy] = React.useState<SortKey>("name");
  const [sortAsc, setSortAsc] = React.useState(true);

  React.useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const token = await getIdToken();
        if (!token) return;
        const res = await fetch("/api/teacher/grand-records", {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        });
        const body = (await res.json().catch(() => ({}))) as {
          classes?: SchoolClass[];
          students?: StudentRecord[];
          exams?: PortalExam[];
          attempts?: PortalAttempt[];
          error?: string;
        };
        if (!res.ok) {
          throw new Error(body.error || "Failed to load class record.");
        }
        if (active) {
          const cls = (body.classes ?? []).find((c) => c.id === classId) ?? null;
          setSchoolClass(cls);
          setStudents(
            (body.students ?? []).filter(
              (s) => s.classId === classId || cls?.studentIds.includes(s.id)
            )
          );
          setExams(body.exams ?? []);
          setAttempts(body.attempts ?? []);
        }
      } catch (err) {
        if (active) {
          setError(
            err instanceof Error ? err.message : "Failed to load class record."
          );
        }
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [classId, getIdToken]);

  const classStudentIds = React.useMemo(
    () => new Set(students.map((s) => s.id)),
    [students]
  );

  const classExams = React.useMemo(
    () =>
      exams.filter(
        (e) =>
          e.assignedClassIds?.includes(classId) ||
          e.assignedStudentIds?.some((sid) => classStudentIds.has(sid))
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
      const stuAttempts = classAttempts.filter((a) => a.studentId === stu.id);
      const finalized = stuAttempts.filter(
        (a) =>
          a.gradingStatus === "finalized" &&
          typeof a.finalPercentage === "number"
      );
      const awaiting = stuAttempts.filter(
        (a) =>
          a.gradingStatus !== "finalized" &&
          (a.status === "submitted" || isAttemptTerminated(a.status))
      );
      const avgFinal =
        finalized.length > 0
          ? finalized.reduce((s, a) => s + (a.finalPercentage ?? 0), 0) /
            finalized.length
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
        default:
          cmp = a.student.name.localeCompare(b.student.name);
      }
      return sortAsc ? cmp : -cmp;
    });

    return filtered;
  }, [students, classAttempts, searchQuery, sortBy, sortAsc]);

  const toggleSort = (key: SortKey) => {
    if (sortBy === key) setSortAsc((v) => !v);
    else {
      setSortBy(key);
      setSortAsc(key === "name" || key === "code");
    }
  };

  if (loading) {
    return (
      <AdminShell
        title="Loading Class Record..."
        breadcrumbs={[
          { label: "Overview", href: "/admin" },
          { label: "Grand Records", href: "/admin/records" },
          { label: "Class" },
        ]}
      >
        <div className="h-64 animate-pulse rounded-2xl bg-slate-200/70 dark:bg-slate-800/60" />
      </AdminShell>
    );
  }

  if (error || !schoolClass) {
    return (
      <AdminShell
        title="Class Not Found"
        breadcrumbs={[
          { label: "Overview", href: "/admin" },
          { label: "Grand Records", href: "/admin/records" },
          { label: "Not Found" },
        ]}
      >
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center dark:border-white/[0.10] dark:bg-[#0A0A0E]">
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {error || "This class could not be found."}
          </p>
          <Button asChild variant="outline" className="mt-4">
            <Link href="/admin/records">
              <ArrowLeft className="h-4 w-4" />
              Back to Grand Records
            </Link>
          </Button>
        </div>
      </AdminShell>
    );
  }

  return (
    <AdminShell
      title={schoolClass.name}
      subtitle={`${schoolClass.section || "General Curriculum"} · ${schoolClass.academicYear || "Active Term"}`}
      breadcrumbs={[
        { label: "Overview", href: "/admin" },
        { label: "Grand Records", href: "/admin/records" },
        { label: schoolClass.name },
      ]}
      actions={
        <Button asChild variant="outline" size="sm">
          <Link href="/admin/records">
            <ArrowLeft className="h-4 w-4" />
            All Classes
          </Link>
        </Button>
      }
    >
      <CohortAnalyticsPanel
        title="Class Cohort Analytics"
        subtitle={`Performance analytics across all subjects for ${schoolClass.name}.`}
        studentsCount={students.length}
        exams={classExams}
        attempts={classAttempts}
      />

      <div className="rounded-2xl border border-slate-200 bg-white dark:border-white/[0.10] dark:bg-[#0A0A0E]">
        <div className="flex flex-col gap-3 border-b border-slate-100 p-4 sm:flex-row sm:items-center sm:justify-between dark:border-white/[0.08]">
          <div className="relative flex-1 max-w-md">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search enrolled students by name, code, or email..."
              className="pl-9"
            />
          </div>
          <p className="text-xs text-slate-500 tabular-nums dark:text-slate-400">
            {studentRows.length} / {students.length} students
          </p>
        </div>

        {students.length === 0 ? (
          <div className="px-6 py-14 text-center space-y-2">
            <Users className="mx-auto h-7 w-7 text-slate-400" />
            <p className="text-sm font-semibold text-slate-800 dark:text-white">
              No students enrolled in this class yet
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-100 bg-slate-50/70 text-xs font-semibold text-slate-500 dark:border-white/[0.08] dark:bg-[#101018] dark:text-slate-400">
                <tr>
                  <th className="px-5 py-3">
                    <button
                      type="button"
                      onClick={() => toggleSort("name")}
                      className="inline-flex items-center gap-1"
                    >
                      Student <ArrowUpDown className="h-3.5 w-3.5" />
                    </button>
                  </th>
                  <th className="px-5 py-3">
                    <button
                      type="button"
                      onClick={() => toggleSort("code")}
                      className="inline-flex items-center gap-1"
                    >
                      Student ID <ArrowUpDown className="h-3.5 w-3.5" />
                    </button>
                  </th>
                  <th className="px-5 py-3">
                    <button
                      type="button"
                      onClick={() => toggleSort("attempts")}
                      className="inline-flex items-center gap-1"
                    >
                      Attempts <ArrowUpDown className="h-3.5 w-3.5" />
                    </button>
                  </th>
                  <th className="px-5 py-3">
                    <button
                      type="button"
                      onClick={() => toggleSort("average")}
                      className="inline-flex items-center gap-1"
                    >
                      Final Average <ArrowUpDown className="h-3.5 w-3.5" />
                    </button>
                  </th>
                  <th className="px-5 py-3 text-right">Grand Report</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                {studentRows.map((row) => (
                  <tr
                    key={row.student.id}
                    className="hover:bg-slate-50/70 dark:hover:bg-white/[0.02]"
                  >
                    <td className="px-5 py-3.5">
                      <Link
                        href={`/admin/records/students/${row.student.id}`}
                        className="font-semibold text-slate-900 hover:text-indigo-600 dark:text-white dark:hover:text-indigo-400"
                      >
                        {row.student.name}
                      </Link>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {row.student.email}
                      </p>
                    </td>
                    <td className="px-5 py-3.5 font-mono text-xs text-slate-600 dark:text-slate-300">
                      {row.student.studentCode}
                    </td>
                    <td className="px-5 py-3.5 text-slate-700 tabular-nums dark:text-slate-300">
                      {row.attemptCount} ({row.finalizedCount} finalized)
                    </td>
                    <td className="px-5 py-3.5 font-semibold text-slate-900 tabular-nums dark:text-white">
                      {row.averageFinalPercent !== null
                        ? `${row.averageFinalPercent.toFixed(1)}%`
                        : "—"}
                    </td>
                    <td className="px-5 py-3.5 text-right">
                      <Link
                        href={`/admin/records/students/${row.student.id}`}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-700 dark:text-indigo-400"
                      >
                        Open Report
                        <ArrowRight className="h-3.5 w-3.5" />
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </AdminShell>
  );
}
