"use client";

import * as React from "react";
import Image from "next/image";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  Award,
  CheckCircle2,
  Clock,
  Download,
  Mail,
  Phone,
  Printer,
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
import { Button } from "@/components/ui/button";
import {
  computeStudentAnalytics,
  selectLatestFinalizedAttemptsPerStudentExam,
  type DateRangeKey,
} from "@/lib/academic-analytics";
import { getGradingStatusLabel } from "@/lib/exam-grading";
import { downloadCsvFile, slugifyReportFilename } from "@/lib/report-export";
import { useTeacherGrandRecords } from "@/lib/teacher-grand-records";
import { toEpochTimestamp } from "@/lib/teacher-portal-repo";
import { formatCalendarDate } from "@/lib/validation";
import type { PortalExam } from "@/types/teacher-portal";

export default function AdminStudentRecordPage() {
  const params = useParams<{ studentId: string }>();
  const studentId = params?.studentId ?? "";
  const { students, exams, attempts, loading, error } = useTeacherGrandRecords();

  const [filterSubject, setFilterSubject] = React.useState("all");
  const [filterStatus, setFilterStatus] = React.useState("all");
  const [dateRange, setDateRange] = React.useState<DateRangeKey>("all");

  const student = React.useMemo(
    () => students.find((s) => s.id === studentId) ?? null,
    [students, studentId]
  );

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
    const attemptExamIds = new Set(studentAttempts.map((a) => a.examId));
    return exams.filter(
      (e) =>
        attemptExamIds.has(e.id) ||
        e.assignedStudentIds?.includes(student.id) ||
        e.assignedClassIds?.includes(student.classId)
    );
  }, [exams, student, studentAttempts]);

  const allSubjectAnalytics = React.useMemo(
    () =>
      computeStudentAnalytics({
        assignedExams,
        attempts: studentAttempts,
        filters: { dateRange },
      }),
    [assignedExams, studentAttempts, dateRange]
  );

  const analytics = React.useMemo(
    () =>
      computeStudentAnalytics({
        assignedExams,
        attempts: studentAttempts,
        filters: {
          subject: filterSubject,
          dateRange,
        },
      }),
    [assignedExams, studentAttempts, filterSubject, dateRange]
  );

  const latestFinalizedIdSet = React.useMemo(() => {
    const latest = selectLatestFinalizedAttemptsPerStudentExam(
      studentAttempts,
      examMap
    );
    return new Set(latest.map((a) => a.id));
  }, [studentAttempts, examMap]);

  const subjects = React.useMemo(() => {
    const set = new Set<string>();
    assignedExams.forEach((e) => {
      if (e.subject) set.add(e.subject);
    });
    studentAttempts.forEach((a) => {
      const sub = examMap.get(a.examId)?.subject;
      if (sub) set.add(sub);
    });
    return Array.from(set).sort();
  }, [assignedExams, studentAttempts, examMap]);

  const attemptCountByExam = React.useMemo(() => {
    const map = new Map<string, number>();
    studentAttempts.forEach((a) => {
      map.set(a.examId, (map.get(a.examId) ?? 0) + 1);
    });
    return map;
  }, [studentAttempts]);

  const filteredHistory = React.useMemo(() => {
    return studentAttempts.filter((a) => {
      const sub = examMap.get(a.examId)?.subject || "General";
      if (filterSubject !== "all" && sub !== filterSubject) return false;
      if (filterStatus === "finalized" && a.gradingStatus !== "finalized") return false;
      if (filterStatus === "pending" && a.gradingStatus === "finalized") return false;
      return true;
    });
  }, [studentAttempts, examMap, filterSubject, filterStatus]);

  const handleExportCsv = React.useCallback(() => {
    if (!student) return;
    const slug = slugifyReportFilename(`${student.name}-${student.studentCode}-grand-report`);
    downloadCsvFile(
      `${slug}.csv`,
      [
        "Student Name",
        "Roll / Student ID",
        "Class",
        "Exam Title",
        "Subject",
        "Subject Teacher",
        "Attempt #",
        "Attempt Date",
        "MCQ Score",
        "Final Score",
        "Final Percentage",
        "Status",
        "Counts Toward Official Average",
      ],
      filteredHistory.map((att) => {
        const exam = examMap.get(att.examId);
        const isFinal = att.gradingStatus === "finalized";
        const ts = toEpochTimestamp(att.submittedAt ?? att.startedAt);
        return [
          student.name,
          student.studentCode,
          student.className,
          exam?.title || att.examTitle,
          exam?.subject || "General",
          exam?.ownerTeacherName || exam?.createdByName || "Faculty",
          att.attemptNumber ?? 1,
          ts > 0 ? new Date(ts).toISOString().slice(0, 10) : "—",
          att.mcqMaxMarks > 0
            ? `${att.mcqScore}/${att.mcqMaxMarks} (${att.mcqPercentage.toFixed(1)}%)`
            : "N/A",
          isFinal && att.finalScore !== null
            ? `${att.finalScore}/${exam?.totalMarks ?? "—"}`
            : "Pending",
          isFinal && att.finalPercentage !== null
            ? `${att.finalPercentage.toFixed(1)}%`
            : "Pending",
          getGradingStatusLabel(att.gradingStatus),
          latestFinalizedIdSet.has(att.id) ? "Yes (Latest Finalized)" : "No",
        ];
      })
    );
  }, [student, filteredHistory, examMap, latestFinalizedIdSet]);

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
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleExportCsv}
            className="min-h-[44px] lg:min-h-0 lg:h-9 gap-1.5"
          >
            <Download className="h-4 w-4" />
            Export CSV
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => window.print()}
            className="min-h-[44px] lg:min-h-0 lg:h-9 gap-1.5"
          >
            <Printer className="h-4 w-4" />
            Print Report
          </Button>
          <Button asChild variant="outline" size="sm" className="min-h-[44px] lg:min-h-0 lg:h-9">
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
      <div className="report-printable space-y-6">
        {/* Print-only report masthead */}
        <div className="hidden print:block border-b border-slate-300 pb-3">
          <h2 className="text-xl font-bold text-slate-900">
            Institutional Student Grand Report — {student.name}
          </h2>
          <p className="text-xs text-slate-600">
            ID: {student.studentCode} · Class: {student.className} · Generated{" "}
            {new Date().toLocaleDateString()}
          </p>
        </div>

        {/* Profile Header */}
        <div className="report-page-break flex flex-col gap-5 rounded-2xl border border-slate-200 bg-white p-4 sm:p-6 lg:flex-row lg:items-center lg:justify-between dark:border-white/[0.10] dark:bg-[#0A0A0E]">
          <div className="flex items-start gap-4 min-w-0">
            {student.photoUrl ? (
              <Image
                src={student.photoUrl}
                alt={student.name}
                width={56}
                height={56}
                unoptimized
                className="h-14 w-14 shrink-0 rounded-2xl object-cover ring-2 ring-indigo-500/20"
              />
            ) : (
              <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-indigo-600 text-lg font-bold text-white">
                {student.name
                  .split(" ")
                  .map((n) => n[0])
                  .join("")
                  .slice(0, 2)
                  .toUpperCase()}
              </div>
            )}
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-xl font-bold text-slate-900 dark:text-white break-words">
                  {student.name}
                </h2>
                <span className="rounded-md bg-indigo-50 px-2 py-0.5 font-mono text-[11px] font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                  {student.studentCode}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                <span>{student.className}</span>
                <span className="inline-flex items-center gap-1 break-all">
                  <Mail className="h-3.5 w-3.5 shrink-0" />
                  {student.email}
                </span>
                {student.phone && (
                  <span className="inline-flex items-center gap-1">
                    <Phone className="h-3.5 w-3.5 shrink-0" />
                    {student.phone} ({student.phoneVerified ? "Verified" : "Unverified"})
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
              <p className="text-[11px] text-slate-500 dark:text-slate-400">Assigned</p>
              <p className="text-lg font-bold text-slate-900 tabular-nums dark:text-white">
                {allSubjectAnalytics.totalAssigned}
              </p>
            </div>
            <div className="rounded-xl border border-slate-100 bg-slate-50/70 px-3.5 py-2 text-center dark:border-white/[0.08] dark:bg-[#101018]">
              <p className="text-[11px] text-slate-500 dark:text-slate-400">Attempted</p>
              <p className="text-lg font-bold text-slate-900 tabular-nums dark:text-white">
                {allSubjectAnalytics.totalAttempted}
              </p>
            </div>
            <div className="rounded-xl border border-emerald-100 bg-emerald-50/60 px-3.5 py-2 text-center dark:border-emerald-900/40 dark:bg-emerald-950/20">
              <p className="text-[11px] text-emerald-700 dark:text-emerald-300">Finalized</p>
              <p className="text-lg font-bold text-emerald-700 tabular-nums dark:text-emerald-300">
                {allSubjectAnalytics.finalizedCount}
              </p>
            </div>
            <div className="rounded-xl border border-amber-100 bg-amber-50/60 px-3.5 py-2 text-center dark:border-amber-900/40 dark:bg-amber-950/20">
              <p className="text-[11px] text-amber-700 dark:text-amber-300">Awaiting</p>
              <p className="text-lg font-bold text-amber-700 tabular-nums dark:text-amber-300">
                {allSubjectAnalytics.awaitingReviewCount}
              </p>
            </div>
          </div>
        </div>

        {/* Summary KPIs (latest finalized attempt per exam) */}
        <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 dark:border-white/[0.10] dark:bg-[#0A0A0E]">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              Finalized Exams
            </div>
            <p className="mt-2 text-3xl font-bold text-slate-900 tabular-nums dark:text-white">
              {analytics.finalizedCount}
            </p>
            <p className="mt-1 text-[11px] text-slate-400">Latest attempt per exam</p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 dark:border-white/[0.10] dark:bg-[#0A0A0E]">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
              <Award className="h-4 w-4 text-indigo-600" />
              Average Final Score
            </div>
            <p className="mt-2 text-3xl font-bold text-indigo-600 tabular-nums dark:text-indigo-400">
              {analytics.averageFinalizedPercent !== null
                ? `${analytics.averageFinalizedPercent.toFixed(1)}%`
                : "—"}
            </p>
            <p className="mt-1 text-[11px] text-slate-400">
              {filterSubject === "all" ? "Cross-subject finalized avg" : `${filterSubject} finalized avg`}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 dark:border-white/[0.10] dark:bg-[#0A0A0E]">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
              <TrendingUp className="h-4 w-4 text-teal-600" />
              Highest Final Score
            </div>
            <p className="mt-2 text-3xl font-bold text-slate-900 tabular-nums dark:text-white">
              {analytics.highestFinalizedPercent !== null
                ? `${analytics.highestFinalizedPercent.toFixed(1)}%`
                : "—"}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 dark:border-white/[0.10] dark:bg-[#0A0A0E]">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
              <TrendingDown className="h-4 w-4 text-rose-500" />
              Lowest Final Score
            </div>
            <p className="mt-2 text-3xl font-bold text-slate-900 tabular-nums dark:text-white">
              {analytics.lowestFinalizedPercent !== null
                ? `${analytics.lowestFinalizedPercent.toFixed(1)}%`
                : "—"}
            </p>
          </div>
        </div>

        {/* Dynamic Clockwise Subject Score Rings */}
        <div className="report-page-break rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/[0.10] dark:bg-[#0A0A0E]">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Subject-Wise Finalized Mastery Rings
            </h3>
            {filterSubject !== "all" && (
              <button
                type="button"
                onClick={() => setFilterSubject("all")}
                className="print-hide text-xs font-semibold text-indigo-600 hover:underline dark:text-indigo-400 cursor-pointer"
              >
                Clear Subject Filter ({filterSubject})
              </button>
            )}
          </div>
          <p className="mb-4 text-xs text-slate-500 dark:text-slate-400">
            Animated clockwise score rings aggregated dynamically per subject from latest finalized attempts only.
          </p>
          <SubjectWiseScoreRings
            rings={allSubjectAnalytics.subjectRings}
            selectedSubject={filterSubject}
            onSelectSubject={setFilterSubject}
          />
        </div>

        {/* 8-Chart Complete Grand Analytics Suite */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <div className="report-page-break rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/[0.10] dark:bg-[#0A0A0E] lg:col-span-4 flex flex-col items-center justify-center">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white self-start">
              Overall Finalized Average
            </h3>
            <p className="mb-3 text-xs text-slate-500 dark:text-slate-400 self-start">
              Excludes unfinalized written exams · Latest attempt per exam
            </p>
            <ScoreRingChart
              percentage={analytics.overallRing.percentage}
              label={
                analytics.overallRing.percentage !== null
                  ? "Finalized Average"
                  : "No Finalized Results"
              }
              sublabel={
                analytics.totalFinalizedMarks
                  ? `${analytics.totalFinalizedMarks.obtained} / ${analytics.totalFinalizedMarks.max} marks`
                  : undefined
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
            {analytics.overallRing.formulaText && (
              <p className="mt-3 text-center text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                {analytics.overallRing.formulaText}
              </p>
            )}
          </div>

          <div className="report-page-break rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/[0.10] dark:bg-[#0A0A0E] lg:col-span-8 min-w-0">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Exam Performance Trend
            </h3>
            <p className="mb-4 text-xs text-slate-500 dark:text-slate-400">
              Finalized percentage scores plotted chronologically
            </p>
            <AcademicTrendLineChart data={analytics.trendPoints} />
          </div>

          <div className="report-page-break rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/[0.10] dark:bg-[#0A0A0E] lg:col-span-6 min-w-0">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Subject-Wise Performance
            </h3>
            <p className="mb-4 text-xs text-slate-500 dark:text-slate-400">
              Normalized average finalized percentage grouped by subject
            </p>
            <SubjectWiseBarChart data={analytics.subjectBars} />
          </div>

          <div className="report-page-break rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/[0.10] dark:bg-[#0A0A0E] lg:col-span-6 min-w-0">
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

          <div className="report-page-break rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/[0.10] dark:bg-[#0A0A0E] lg:col-span-6 min-w-0">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              MCQ Accuracy Breakdown
            </h3>
            <p className="mb-4 text-xs text-slate-500 dark:text-slate-400">
              Correct, incorrect, and unanswered MCQ items across attempts
            </p>
            <McqAccuracyDonutChart data={analytics.mcqAnalysis} />
          </div>

          <div className="report-page-break rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/[0.10] dark:bg-[#0A0A0E] lg:col-span-6 min-w-0">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Exam Participation
            </h3>
            <p className="mb-4 text-xs text-slate-500 dark:text-slate-400">
              Assigned exams by grading and completion status
            </p>
            <ParticipationBreakdownChart data={analytics.participation} />
          </div>

          <div className="report-page-break rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/[0.10] dark:bg-[#0A0A0E] lg:col-span-6 min-w-0">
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

          <div className="report-page-break rounded-2xl border border-slate-200 bg-white p-5 dark:border-white/[0.10] dark:bg-[#0A0A0E] lg:col-span-6 min-w-0">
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
                Complete chronological record of all submitted and graded attempts with full report access.
              </p>
            </div>
            <div className="print-hide grid grid-cols-1 gap-2 sm:flex sm:flex-wrap sm:items-center">
              <select
                value={filterSubject}
                onChange={(e) => setFilterSubject(e.target.value)}
                aria-label="Filter exam history by subject"
                className="h-11 sm:h-9 w-full sm:w-auto rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 dark:border-white/[0.12] dark:bg-[#101018] dark:text-slate-200"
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
                aria-label="Filter exam history by grading status"
                className="h-11 sm:h-9 w-full sm:w-auto rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 dark:border-white/[0.12] dark:bg-[#101018] dark:text-slate-200"
              >
                <option value="all">All Statuses</option>
                <option value="finalized">Finalized</option>
                <option value="pending">Pending Grading</option>
              </select>
              <select
                value={dateRange}
                onChange={(e) => setDateRange(e.target.value as DateRangeKey)}
                aria-label="Filter analytics by date range"
                className="h-11 sm:h-9 w-full sm:w-auto rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 dark:border-white/[0.12] dark:bg-[#101018] dark:text-slate-200"
              >
                <option value="all">All Dates</option>
                <option value="7d">Last 7 Days</option>
                <option value="30d">Last 30 Days</option>
                <option value="90d">Last 90 Days</option>
                <option value="365d">Last 12 Months</option>
              </select>
            </div>
          </div>

          {filteredHistory.length === 0 ? (
            <div className="px-6 py-12 text-center text-sm text-slate-500 dark:text-slate-400">
              No examination attempts match the selected filters.
            </div>
          ) : (
            <>
              {/* Mobile Cards (< md) */}
              <div className="divide-y divide-slate-100 md:hidden print:hidden dark:divide-white/[0.06]">
                {filteredHistory.map((att) => {
                  const exam = examMap.get(att.examId);
                  const isFinal = att.gradingStatus === "finalized";
                  const isLatestFinal = latestFinalizedIdSet.has(att.id);
                  const hasMulti = (attemptCountByExam.get(att.examId) ?? 0) > 1;
                  const ts = toEpochTimestamp(att.submittedAt ?? att.startedAt);
                  const canOpenReport = att.status !== "in_progress";
                  const cardBody = (
                    <div className="p-4 space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <p className="text-sm font-semibold text-slate-900 dark:text-white break-words">
                              {exam?.title || att.examTitle}
                            </p>
                            {((att.attemptNumber ?? 1) > 1 || hasMulti) && (
                              <span className="inline-flex shrink-0 rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700 dark:bg-[#161622] dark:text-slate-300">
                                Attempt #{att.attemptNumber ?? 1}
                                {hasMulti && isLatestFinal ? " · Latest" : ""}
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                            {exam?.subject || "General"}
                            {exam?.ownerTeacherName ? ` · ${exam.ownerTeacherName}` : ""} ·{" "}
                            {new Date(ts).toLocaleDateString()}
                          </p>
                        </div>
                        <span
                          className={`shrink-0 inline-flex rounded-md px-2 py-0.5 text-[11px] font-medium ${
                            isFinal
                              ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                              : "bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300"
                          }`}
                        >
                          {isFinal ? "Finalized" : "Pending"}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                          <span className="text-slate-500 dark:text-slate-400">
                            MCQ:{" "}
                            <strong className="text-slate-800 dark:text-slate-200">
                              {att.mcqMaxMarks > 0
                                ? `${att.mcqScore}/${att.mcqMaxMarks} (${att.mcqPercentage.toFixed(0)}%)`
                                : "—"}
                            </strong>
                          </span>
                          <span className="text-slate-500 dark:text-slate-400">
                            Final:{" "}
                            {isFinal && att.finalPercentage !== null ? (
                              <strong
                                className={
                                  att.finalPassed
                                    ? "text-emerald-600 dark:text-emerald-400"
                                    : "text-rose-600 dark:text-rose-400"
                                }
                              >
                                {att.finalPercentage.toFixed(1)}%
                              </strong>
                            ) : (
                              <strong className="text-amber-600 dark:text-amber-400">
                                Pending
                              </strong>
                            )}
                          </span>
                        </div>
                        {canOpenReport ? (
                          <span className="inline-flex items-center gap-1 font-semibold text-indigo-600 dark:text-indigo-400">
                            View Full Report
                            <ArrowRight className="h-3.5 w-3.5" />
                          </span>
                        ) : (
                          <span className="text-[11px] text-slate-400">In Progress</span>
                        )}
                      </div>
                    </div>
                  );

                  return canOpenReport ? (
                    <Link
                      key={att.id}
                      href={`/admin/records/attempts/${att.id}`}
                      className="block transition-colors active:bg-slate-50 hover:bg-slate-50 dark:hover:bg-white/[0.02]"
                    >
                      {cardBody}
                    </Link>
                  ) : (
                    <div key={att.id}>{cardBody}</div>
                  );
                })}
              </div>

              {/* Desktop Table */}
              <div className="hidden md:block print:block overflow-x-auto py-2">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-100 bg-slate-50/70 text-xs font-semibold text-slate-500 dark:border-white/[0.08] dark:bg-[#101018] dark:text-slate-400">
                    <tr>
                      <th className="px-5 py-3">Exam</th>
                      <th className="px-5 py-3">Subject</th>
                      <th className="px-5 py-3">Date</th>
                      <th className="px-5 py-3">MCQ Score</th>
                      <th className="px-5 py-3">Final Score</th>
                      <th className="px-5 py-3">Status</th>
                      <th className="print-hide px-5 py-3 text-right">Full Report</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                    {filteredHistory.map((att) => {
                      const exam = examMap.get(att.examId);
                      const isFinal = att.gradingStatus === "finalized";
                      const isLatestFinal = latestFinalizedIdSet.has(att.id);
                      const hasMulti = (attemptCountByExam.get(att.examId) ?? 0) > 1;
                      const ts = toEpochTimestamp(att.submittedAt ?? att.startedAt);
                      const canOpenReport = att.status !== "in_progress";
                      return (
                        <tr
                          key={att.id}
                          className="transition-colors hover:bg-slate-50/70 dark:hover:bg-white/[0.02]"
                        >
                          <td className="px-5 py-3.5 font-semibold text-slate-900 dark:text-white">
                            <div className="flex flex-wrap items-center gap-2">
                              <span>{exam?.title || att.examTitle}</span>
                              {((att.attemptNumber ?? 1) > 1 || hasMulti) && (
                                <span className="inline-flex shrink-0 rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700 dark:bg-[#161622] dark:text-slate-300">
                                  Attempt #{att.attemptNumber ?? 1}
                                  {hasMulti && isLatestFinal ? " · Latest" : ""}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-5 py-3.5 text-slate-600 dark:text-slate-300">
                            <span>{exam?.subject || "General"}</span>
                            {exam?.ownerTeacherName && (
                              <span className="block text-[11px] text-slate-400">
                                {exam.ownerTeacherName}
                              </span>
                            )}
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
                                {att.finalPercentage.toFixed(1)}%)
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
                          <td className="print-hide px-5 py-3.5 text-right">
                            {canOpenReport ? (
                              <Link
                                href={`/admin/records/attempts/${att.id}`}
                                className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-700 dark:text-indigo-400"
                              >
                                View Full Report
                                <ArrowRight className="h-3.5 w-3.5" />
                              </Link>
                            ) : (
                              <span className="text-xs text-slate-400">In Progress</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </div>
    </AdminShell>
  );
}
