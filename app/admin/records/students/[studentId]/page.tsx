"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ArrowLeft,
  Award,
  CheckCircle2,
  Clock,
  Mail,
  Phone,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import { AdminShell } from "@/components/admin/admin-shell";
import {
  AcademicTrendLineChart,
  McqAccuracyDonutChart,
  McqVsWrittenComparisonChart,
  ParticipationBreakdownChart,
  ScoreDistributionHistogram,
  ScoreRingChart,
  SubjectWiseBarChart,
  SubjectWiseScoreRings,
  TopicPerformanceBarChart,
} from "@/components/analytics/academic-charts";
import { useAuth } from "@/components/providers/auth-provider";
import { Button } from "@/components/ui/button";
import { computeStudentAnalytics } from "@/lib/academic-analytics";
import { getGradingStatusLabel } from "@/lib/exam-grading";
import { toEpochTimestamp } from "@/lib/teacher-portal-repo";
import { formatCalendarDate } from "@/lib/validation";
import { isAttemptTerminated } from "@/types/exam";
import type {
  PortalAttempt,
  PortalExam,
  StudentRecord,
} from "@/types/teacher-portal";

export default function AdminStudentRecordPage() {
  const params = useParams<{ studentId: string }>();
  const studentId = params?.studentId ?? "";
  const { getIdToken } = useAuth();

  const [student, setStudent] = React.useState<StudentRecord | null>(null);
  const [exams, setExams] = React.useState<PortalExam[]>([]);
  const [attempts, setAttempts] = React.useState<PortalAttempt[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const [filterSubject, setFilterSubject] = React.useState("all");
  const [filterStatus, setFilterStatus] = React.useState("all");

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
          students?: StudentRecord[];
          exams?: PortalExam[];
          attempts?: PortalAttempt[];
          error?: string;
        };
        if (!res.ok) {
          throw new Error(body.error || "Failed to load student report.");
        }
        if (active) {
          setStudent((body.students ?? []).find((s) => s.id === studentId) ?? null);
          setExams(body.exams ?? []);
          setAttempts(body.attempts ?? []);
        }
      } catch (err) {
        if (active) {
          setError(
            err instanceof Error ? err.message : "Failed to load student report."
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
  }, [studentId, getIdToken]);

  const examMap = React.useMemo(() => {
    const map = new Map<string, PortalExam>();
    exams.forEach((e) => map.set(e.id, e));
    return map;
  }, [exams]);

  const studentAttempts = React.useMemo(
    () =>
      attempts
        .filter((a) => a.studentId === studentId)
        .sort(
          (a, b) =>
            toEpochTimestamp(b.submittedAt ?? b.startedAt) -
            toEpochTimestamp(a.submittedAt ?? a.startedAt)
        ),
    [attempts, studentId]
  );

  const assignedExams = React.useMemo(() => {
    if (!student) return [];
    return exams.filter(
      (e) =>
        e.assignedStudentIds?.includes(student.id) ||
        e.assignedClassIds?.includes(student.classId)
    );
  }, [exams, student]);

  const finalizedAttempts = React.useMemo(
    () =>
      studentAttempts.filter(
        (a) =>
          a.gradingStatus === "finalized" &&
          typeof a.finalPercentage === "number"
      ),
    [studentAttempts]
  );

  const awaitingAttempts = React.useMemo(
    () =>
      studentAttempts.filter(
        (a) =>
          a.gradingStatus !== "finalized" &&
          (a.status === "submitted" || isAttemptTerminated(a.status))
      ),
    [studentAttempts]
  );

  const analytics = React.useMemo(
    () =>
      computeStudentAnalytics({
        assignedExams,
        attempts: studentAttempts,
      }),
    [assignedExams, studentAttempts]
  );

  const finalAvg =
    finalizedAttempts.length > 0
      ? finalizedAttempts.reduce((s, a) => s + (a.finalPercentage ?? 0), 0) /
        finalizedAttempts.length
      : null;

  const highestFinal =
    finalizedAttempts.length > 0
      ? Math.max(...finalizedAttempts.map((a) => a.finalPercentage ?? 0))
      : null;

  const lowestFinal =
    finalizedAttempts.length > 0
      ? Math.min(...finalizedAttempts.map((a) => a.finalPercentage ?? 0))
      : null;

  const subjects = React.useMemo(() => {
    const set = new Set<string>();
    studentAttempts.forEach((a) => {
      const sub = examMap.get(a.examId)?.subject;
      if (sub) set.add(sub);
    });
    return Array.from(set).sort();
  }, [studentAttempts, examMap]);

  const filteredHistory = React.useMemo(() => {
    return studentAttempts.filter((a) => {
      const sub = examMap.get(a.examId)?.subject || "General";
      if (filterSubject !== "all" && sub !== filterSubject) return false;
      if (filterStatus === "finalized" && a.gradingStatus !== "finalized") return false;
      if (filterStatus === "pending" && a.gradingStatus === "finalized") return false;
      return true;
    });
  }, [studentAttempts, examMap, filterSubject, filterStatus]);

  if (loading) {
    return (
      <AdminShell
        title="Loading Student Report..."
        breadcrumbs={[
          { label: "Overview", href: "/admin" },
          { label: "Grand Records", href: "/admin/records" },
          { label: "Student" },
        ]}
      >
        <div className="h-64 animate-pulse rounded-2xl bg-slate-200/70 dark:bg-slate-800/60" />
      </AdminShell>
    );
  }

  if (error || !student) {
    return (
      <AdminShell
        title="Student Report Unavailable"
        breadcrumbs={[
          { label: "Overview", href: "/admin" },
          { label: "Grand Records", href: "/admin/records" },
          { label: "Not Found" },
        ]}
      >
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center dark:border-white/[0.10] dark:bg-[#0A0A0E]">
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {error || "This student profile could not be found."}
          </p>
          <Button asChild variant="outline" className="mt-4">
            <Link href="/admin/records">Back to Grand Records</Link>
          </Button>
        </div>
      </AdminShell>
    );
  }

  return (
    <AdminShell
      title={student.name}
      subtitle={`${student.studentCode} · ${student.className}`}
      breadcrumbs={[
        { label: "Overview", href: "/admin" },
        { label: "Grand Records", href: "/admin/records" },
        ...(student.classId
          ? [
              {
                label: student.className,
                href: `/admin/records/classes/${student.classId}`,
              },
            ]
          : []),
        { label: student.name },
      ]}
      actions={
        <div className="flex items-center gap-2">
          <Button asChild variant="outline" size="sm">
            <Link
              href={
                student.classId
                  ? `/admin/records/classes/${student.classId}`
                  : "/admin/records"
              }
            >
              <ArrowLeft className="h-4 w-4" />
              Back
            </Link>
          </Button>
        </div>
      }
    >
      <div className="space-y-6">
        {/* Profile Header */}
        <div className="flex flex-col gap-5 rounded-2xl border border-slate-200 bg-white p-5 lg:flex-row lg:items-center lg:justify-between dark:border-white/[0.10] dark:bg-[#0A0A0E]">
          <div className="flex items-center gap-4 min-w-0">
            <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-indigo-600 text-lg font-bold text-white">
              {student.name
                .split(" ")
                .map((n) => n[0])
                .join("")
                .slice(0, 2)
                .toUpperCase()}
            </div>
            <div className="min-w-0 space-y-1">
              <h2 className="text-xl font-bold text-slate-900 dark:text-white">
                {student.name}
              </h2>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                <span className="font-mono">{student.studentCode}</span>
                <span>{student.className}</span>
                <span className="inline-flex items-center gap-1">
                  <Mail className="h-3.5 w-3.5" />
                  {student.email}
                </span>
                {student.phone && (
                  <span className="inline-flex items-center gap-1">
                    <Phone className="h-3.5 w-3.5" />
                    {student.phone} (
                    {student.phoneVerified ? "Verified" : "Unverified"})
                  </span>
                )}
                {student.fatherName && (
                  <span>
                    Guardian: {student.fatherName}
                    {student.fatherPhone ? ` (${student.fatherPhone})` : ""}
                  </span>
                )}
                {student.dob && <span>DOB: {formatCalendarDate(student.dob)}</span>}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 shrink-0">
            <div className="rounded-xl border border-slate-100 bg-slate-50/70 px-3.5 py-2 text-center dark:border-white/[0.08] dark:bg-[#101018]">
              <p className="text-[11px] text-slate-500">Assigned</p>
              <p className="text-lg font-bold text-slate-900 tabular-nums dark:text-white">
                {assignedExams.length}
              </p>
            </div>
            <div className="rounded-xl border border-slate-100 bg-slate-50/70 px-3.5 py-2 text-center dark:border-white/[0.08] dark:bg-[#101018]">
              <p className="text-[11px] text-slate-500">Attempted</p>
              <p className="text-lg font-bold text-slate-900 tabular-nums dark:text-white">
                {studentAttempts.length}
              </p>
            </div>
            <div className="rounded-xl border border-emerald-100 bg-emerald-50/60 px-3.5 py-2 text-center dark:border-emerald-900/40 dark:bg-emerald-950/20">
              <p className="text-[11px] text-emerald-700 dark:text-emerald-300">
                Finalized
              </p>
              <p className="text-lg font-bold text-emerald-700 tabular-nums dark:text-emerald-300">
                {finalizedAttempts.length}
              </p>
            </div>
            <div className="rounded-xl border border-amber-100 bg-amber-50/60 px-3.5 py-2 text-center dark:border-amber-900/40 dark:bg-amber-950/20">
              <p className="text-[11px] text-amber-700 dark:text-amber-300">
                Awaiting
              </p>
              <p className="text-lg font-bold text-amber-700 tabular-nums dark:text-amber-300">
                {awaitingAttempts.length}
              </p>
            </div>
          </div>
        </div>

        {/* Summary KPIs */}
        <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/[0.10] dark:bg-[#0A0A0E]">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              Finalized Exams
            </div>
            <p className="mt-2 text-3xl font-bold text-slate-900 tabular-nums dark:text-white">
              {finalizedAttempts.length}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/[0.10] dark:bg-[#0A0A0E]">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
              <Award className="h-4 w-4 text-indigo-600" />
              Average Final Score
            </div>
            <p className="mt-2 text-3xl font-bold text-indigo-600 tabular-nums dark:text-indigo-400">
              {finalAvg !== null ? `${finalAvg.toFixed(1)}%` : "—"}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/[0.10] dark:bg-[#0A0A0E]">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
              <TrendingUp className="h-4 w-4 text-teal-600" />
              Highest Final Score
            </div>
            <p className="mt-2 text-3xl font-bold text-slate-900 tabular-nums dark:text-white">
              {highestFinal !== null ? `${highestFinal.toFixed(1)}%` : "—"}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/[0.10] dark:bg-[#0A0A0E]">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
              <TrendingDown className="h-4 w-4 text-rose-500" />
              Lowest Final Score
            </div>
            <p className="mt-2 text-3xl font-bold text-slate-900 tabular-nums dark:text-white">
              {lowestFinal !== null ? `${lowestFinal.toFixed(1)}%` : "—"}
            </p>
          </div>
        </div>

        {/* Clockwise Subject Score Rings */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/[0.10] dark:bg-[#0A0A0E]">
          <h3 className="text-base font-semibold text-slate-900 dark:text-white">
            Subject-Wise Finalized Mastery Rings
          </h3>
          <p className="mb-4 text-xs text-slate-500 dark:text-slate-400">
            Animated clockwise score rings aggregated per subject from finalized examinations only.
          </p>
          <SubjectWiseScoreRings data={analytics.subjectBars} />
        </div>

        {/* 8-Chart Complete Grand Analytics Suite */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/[0.10] dark:bg-[#0A0A0E] lg:col-span-4 flex flex-col items-center justify-center">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white self-start">
              Overall Finalized Average
            </h3>
            <p className="mb-3 text-xs text-slate-500 dark:text-slate-400 self-start">
              Excludes unfinalized written exams
            </p>
            <ScoreRingChart
              percentage={analytics.overallRing.percentage}
              label={
                analytics.overallRing.percentage !== null
                  ? "Finalized Average"
                  : "Score Unavailable"
              }
              tone={
                analytics.overallRing.percentage === null
                  ? "indigo"
                  : analytics.overallRing.percentage >= 75
                    ? "emerald"
                    : analytics.overallRing.percentage >= 50
                      ? "indigo"
                      : "amber"
              }
              size={172}
              strokeWidth={14}
            />
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/[0.10] dark:bg-[#0A0A0E] lg:col-span-8 min-w-0">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Exam Performance Trend
            </h3>
            <p className="mb-4 text-xs text-slate-500 dark:text-slate-400">
              Finalized percentage scores plotted chronologically
            </p>
            <AcademicTrendLineChart data={analytics.trendPoints} />
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/[0.10] dark:bg-[#0A0A0E] lg:col-span-6 min-w-0">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Subject-Wise Performance
            </h3>
            <p className="mb-4 text-xs text-slate-500 dark:text-slate-400">
              Normalized average finalized percentage grouped by subject
            </p>
            <SubjectWiseBarChart data={analytics.subjectBars} />
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/[0.10] dark:bg-[#0A0A0E] lg:col-span-6 min-w-0">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Score Distribution
            </h3>
            <p className="mb-4 text-xs text-slate-500 dark:text-slate-400">
              Finalized examination percentages across score bands
            </p>
            <ScoreDistributionHistogram
              buckets={analytics.distributionBuckets}
              hasEnoughData={analytics.hasEnoughDistributionData}
            />
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/[0.10] dark:bg-[#0A0A0E] lg:col-span-6 min-w-0">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              MCQ Accuracy Breakdown
            </h3>
            <p className="mb-4 text-xs text-slate-500 dark:text-slate-400">
              Correct, incorrect, and unanswered MCQ items across attempts
            </p>
            <McqAccuracyDonutChart data={analytics.mcqAnalysis} />
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/[0.10] dark:bg-[#0A0A0E] lg:col-span-6 min-w-0">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Exam Participation
            </h3>
            <p className="mb-4 text-xs text-slate-500 dark:text-slate-400">
              Assigned exams by grading and completion status
            </p>
            <ParticipationBreakdownChart data={analytics.participation} />
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/[0.10] dark:bg-[#0A0A0E] lg:col-span-6 min-w-0">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Topic &amp; Chapter Performance
            </h3>
            <p className="mb-4 text-xs text-slate-500 dark:text-slate-400">
              Aggregated strictly across questions with explicit topic tags
            </p>
            <TopicPerformanceBarChart
              available={analytics.topicPerformance.available}
              items={analytics.topicPerformance.items}
            />
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/[0.10] dark:bg-[#0A0A0E] lg:col-span-6 min-w-0">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              MCQ vs Written Section Comparison
            </h3>
            <p className="mb-4 text-xs text-slate-500 dark:text-slate-400">
              Normalized percentage performance across finalized mixed exams
            </p>
            <McqVsWrittenComparisonChart data={analytics.mcqVsWritten} />
          </div>
        </div>

        {/* Examination History */}
        <div className="rounded-2xl border border-slate-200 bg-white dark:border-white/[0.10] dark:bg-[#0A0A0E]">
          <div className="flex flex-col gap-3 border-b border-slate-100 p-4 sm:flex-row sm:items-center sm:justify-between dark:border-white/[0.08]">
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                Examination History
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Complete chronological record of all submitted and graded attempts.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={filterSubject}
                onChange={(e) => setFilterSubject(e.target.value)}
                className="h-9 rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 dark:border-white/[0.12] dark:bg-[#101018] dark:text-slate-200"
              >
                <option value="all">All Subjects</option>
                {subjects.map((sub) => (
                  <option key={sub} value={sub}>
                    {sub}
                  </option>
                ))}
              </select>
              <select
                value={filterStatus}
                onChange={(e) => setFilterStatus(e.target.value)}
                className="h-9 rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 dark:border-white/[0.12] dark:bg-[#101018] dark:text-slate-200"
              >
                <option value="all">All Statuses</option>
                <option value="finalized">Finalized</option>
                <option value="pending">Pending Grading</option>
              </select>
            </div>
          </div>

          {filteredHistory.length === 0 ? (
            <div className="px-6 py-12 text-center text-sm text-slate-500 dark:text-slate-400">
              No examination attempts recorded yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-100 bg-slate-50/70 text-xs font-semibold text-slate-500 dark:border-white/[0.08] dark:bg-[#101018] dark:text-slate-400">
                  <tr>
                    <th className="px-5 py-3">Exam</th>
                    <th className="px-5 py-3">Subject</th>
                    <th className="px-5 py-3">Date</th>
                    <th className="px-5 py-3">MCQ Score</th>
                    <th className="px-5 py-3">Final Score</th>
                    <th className="px-5 py-3">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                  {filteredHistory.map((att) => {
                    const exam = examMap.get(att.examId);
                    const isFinal = att.gradingStatus === "finalized";
                    const ts = toEpochTimestamp(att.submittedAt ?? att.startedAt);
                    return (
                      <tr key={att.id}>
                        <td className="px-5 py-3.5 font-semibold text-slate-900 dark:text-white">
                          {exam?.title || att.examTitle}
                        </td>
                        <td className="px-5 py-3.5 text-slate-600 dark:text-slate-300">
                          {exam?.subject || "General"}
                        </td>
                        <td className="px-5 py-3.5 text-xs text-slate-500 tabular-nums dark:text-slate-400">
                          {new Date(ts).toLocaleDateString()}
                        </td>
                        <td className="px-5 py-3.5 text-xs font-medium text-slate-700 tabular-nums dark:text-slate-300">
                          {att.mcqMaxMarks > 0
                            ? `${att.mcqScore}/${att.mcqMaxMarks} (${att.mcqPercentage.toFixed(0)}%)`
                            : "—"}
                        </td>
                        <td className="px-5 py-3.5 font-semibold tabular-nums">
                          {isFinal && att.finalPercentage !== null ? (
                            <span
                              className={
                                att.finalPassed
                                  ? "text-emerald-600 dark:text-emerald-400"
                                  : "text-rose-600 dark:text-rose-400"
                              }
                            >
                              {att.finalScore}/{exam?.totalMarks ?? "—"} (
                              {att.finalPercentage.toFixed(0)}%)
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-600 dark:text-amber-400">
                              <Clock className="h-3.5 w-3.5" />
                              Pending
                            </span>
                          )}
                        </td>
                        <td className="px-5 py-3.5">
                          <span
                            className={`inline-flex rounded-md px-2 py-0.5 text-xs font-medium ${
                              isFinal
                                ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                                : "bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300"
                            }`}
                          >
                            {getGradingStatusLabel(att.gradingStatus)}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </AdminShell>
  );
}
