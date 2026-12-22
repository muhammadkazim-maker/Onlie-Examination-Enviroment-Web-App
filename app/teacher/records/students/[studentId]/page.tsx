"use client";

import * as React from "react";
import Image from "next/image";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  Award,
  Calendar,
  CheckCircle2,
  Clock,
  Loader2,
  Mail,
  Phone,
  ShieldAlert,
  TrendingDown,
  TrendingUp,
  UserCheck,
} from "lucide-react";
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
import { TeacherShell } from "@/components/teacher/teacher-shell";
import { Button } from "@/components/ui/button";
import { computeStudentAnalytics } from "@/lib/academic-analytics";
import { getGradingStatusLabel } from "@/lib/exam-grading";
import { isExamOwnedByTeacher } from "@/lib/exam-scheduling";
import { useTeacherGrandRecords } from "@/lib/teacher-grand-records";
import { toEpochTimestamp } from "@/lib/teacher-portal-repo";
import { isAttemptTerminated } from "@/types/exam";
import type { PortalExam } from "@/types/teacher-portal";

export default function StudentRecordPage() {
  const params = useParams<{ studentId: string }>();
  const studentId = params?.studentId ?? "";
  const { profile } = useAuth();
  const {
    students,
    exams,
    attempts,
    loading,
    error,
  } = useTeacherGrandRecords();

  const [filterSubject, setFilterSubject] = React.useState("all");
  const [filterStatus, setFilterStatus] = React.useState("all");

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
        e.assignedStudentIds.includes(student.id) ||
        e.assignedClassIds.includes(student.classId)
    );
  }, [exams, student, studentAttempts]);

  const finalizedAttempts = React.useMemo(
    () =>
      studentAttempts.filter(
        (a) => a.gradingStatus === "finalized" && typeof a.finalPercentage === "number"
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

  const sharedAnalytics = React.useMemo(
    () =>
      computeStudentAnalytics({
        assignedExams,
        attempts: studentAttempts,
        filters: {
          subject: filterSubject,
        },
      }),
    [assignedExams, studentAttempts, filterSubject]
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

  if (loading) {
    return (
      <TeacherShell
        title="Student Academic Report"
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

  if (!student) {
    return (
      <TeacherShell
        title="Student Not Found"
        breadcrumbs={[
          { label: "Dashboard", href: "/teacher" },
          { label: "Grand Records", href: "/teacher/records" },
          { label: "Student Not Found" },
        ]}
      >
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center dark:border-slate-800 dark:bg-slate-900">
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {error ||
              "This student profile was not found or falls outside your authorized class roster."}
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

  const canReviewAttempt = (exam: PortalExam | undefined) => {
    if (profile?.role === "admin") return true;
    if (!exam) return false;
    return isExamOwnedByTeacher(exam, profile?.uid);
  };

  return (
    <TeacherShell
      title={student.name}
      subtitle={`${student.studentCode} · ${student.className}`}
      breadcrumbs={[
        { label: "Dashboard", href: "/teacher" },
        { label: "Grand Records", href: "/teacher/records" },
        ...(student.classId
          ? [
              {
                label: student.className,
                href: `/teacher/records/classes/${student.classId}`,
              },
            ]
          : []),
        { label: student.name },
      ]}
      actions={
        <Button
          asChild
          variant="outline"
          className="min-h-[44px] lg:h-9 lg:min-h-0 lg:px-3 lg:text-xs gap-1.5"
        >
          <Link
            href={
              student.classId
                ? `/teacher/records/classes/${student.classId}`
                : "/teacher/records"
            }
          >
            <ArrowLeft className="h-4 w-4" />
            {student.classId ? `Back to ${student.className}` : "Back to Grand Records"}
          </Link>
        </Button>
      }
    >
      <div className="space-y-6">
        {/* Student Profile Header */}
        <div className="flex flex-col gap-5 rounded-2xl border border-slate-200 bg-white p-4 sm:p-6 shadow-xs lg:flex-row lg:items-center lg:justify-between dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-start gap-3.5 sm:gap-4 min-w-0">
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
              <div className="flex h-12 w-12 sm:h-14 sm:w-14 shrink-0 items-center justify-center rounded-2xl bg-indigo-600 text-base sm:text-lg font-bold text-white">
                {student.name
                  .split(" ")
                  .map((n) => n[0])
                  .join("")
                  .slice(0, 2)
                  .toUpperCase()}
              </div>
            )}
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white break-words">
                  {student.name}
                </h2>
                <span className="rounded-md bg-indigo-50 px-2 py-0.5 font-mono text-[11px] font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                  {student.studentCode}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                <span>Class: {student.className}</span>
                <span className="inline-flex items-center gap-1 min-w-0 break-all">
                  <Mail className="h-3.5 w-3.5 shrink-0" />
                  {student.email}
                </span>
                {student.dob && (
                  <span className="inline-flex items-center gap-1">
                    <Calendar className="h-3.5 w-3.5 shrink-0" />
                    DOB: {student.dob}
                  </span>
                )}
              </div>
              {(student.phone || student.fatherName || student.fatherPhone) && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                  {student.phone && (
                    <span className="inline-flex items-center gap-1">
                      <Phone className="h-3.5 w-3.5 shrink-0" />
                      {student.phone}
                      {student.phoneVerified ? (
                        <UserCheck className="h-3 w-3 text-emerald-600" />
                      ) : (
                        <ShieldAlert className="h-3 w-3 text-amber-500" />
                      )}
                    </span>
                  )}
                  {student.fatherName && (
                    <span>Guardian: {student.fatherName}</span>
                  )}
                  {student.fatherPhone && (
                    <span className="inline-flex items-center gap-1">
                      Guardian Phone: {student.fatherPhone}
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 shrink-0">
            <div className="rounded-xl border border-slate-100 bg-slate-50/70 px-3.5 py-2.5 text-center dark:border-slate-800 dark:bg-slate-950/40">
              <p className="text-[11px] text-slate-500 dark:text-slate-400">Assigned</p>
              <p className="text-lg font-bold text-slate-900 tabular-nums dark:text-white">
                {assignedExams.length}
              </p>
            </div>
            <div className="rounded-xl border border-slate-100 bg-slate-50/70 px-3.5 py-2.5 text-center dark:border-slate-800 dark:bg-slate-950/40">
              <p className="text-[11px] text-slate-500 dark:text-slate-400">Attempted</p>
              <p className="text-lg font-bold text-slate-900 tabular-nums dark:text-white">
                {studentAttempts.length}
              </p>
            </div>
            <div className="rounded-xl border border-emerald-100 bg-emerald-50/60 px-3.5 py-2.5 text-center dark:border-emerald-900/40 dark:bg-emerald-950/20">
              <p className="text-[11px] text-emerald-700 dark:text-emerald-300">Finalized</p>
              <p className="text-lg font-bold text-emerald-700 tabular-nums dark:text-emerald-300">
                {finalizedAttempts.length}
              </p>
            </div>
            <div className="rounded-xl border border-amber-100 bg-amber-50/60 px-3.5 py-2.5 text-center dark:border-amber-900/40 dark:bg-amber-950/20">
              <p className="text-[11px] text-amber-700 dark:text-amber-300">Awaiting</p>
              <p className="text-lg font-bold text-amber-700 tabular-nums dark:text-amber-300">
                {awaitingAttempts.length}
              </p>
            </div>
          </div>
        </div>

        {/* Summary KPI Cards */}
        <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              Finalized Exams
            </div>
            <p className="mt-2 text-3xl font-bold text-slate-900 tabular-nums dark:text-white">
              {finalizedAttempts.length}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
              <Award className="h-4 w-4 text-indigo-600" />
              Average Final Score
            </div>
            <p className="mt-2 text-3xl font-bold text-indigo-600 tabular-nums dark:text-indigo-400">
              {finalAvg !== null ? `${finalAvg.toFixed(1)}%` : "—"}
            </p>
            <p className="mt-1 text-[11px] text-slate-400">Cross-subject finalized avg</p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
              <TrendingUp className="h-4 w-4 text-teal-600" />
              Highest Final Score
            </div>
            <p className="mt-2 text-3xl font-bold text-slate-900 tabular-nums dark:text-white">
              {highestFinal !== null ? `${highestFinal.toFixed(1)}%` : "—"}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
              <TrendingDown className="h-4 w-4 text-rose-500" />
              Lowest Final Score
            </div>
            <p className="mt-2 text-3xl font-bold text-slate-900 tabular-nums dark:text-white">
              {lowestFinal !== null ? `${lowestFinal.toFixed(1)}%` : "—"}
            </p>
          </div>
        </div>

        {/* Animated Subject-Wise Score Rings */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
          <h3 className="text-base font-semibold text-slate-900 dark:text-white">
            Subject-Wise Score Rings
          </h3>
          <p className="mb-4 text-xs text-slate-500 dark:text-slate-400">
            Animated average finalized percentage across all subjects evaluated for this student
          </p>
          <SubjectWiseScoreRings data={sharedAnalytics.subjectBars} />
        </div>

        {/* Complete Academic Analytics Suite */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900 lg:col-span-4 flex flex-col items-center justify-center">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white self-start">
              Overall Finalized Average
            </h3>
            <p className="mb-3 text-xs text-slate-500 dark:text-slate-400 self-start">
              Excludes unfinalized written exams
            </p>
            <ScoreRingChart
              percentage={sharedAnalytics.overallRing.percentage}
              label={
                sharedAnalytics.overallRing.percentage !== null
                  ? "Finalized Average"
                  : "Score Unavailable"
              }
              tone={
                sharedAnalytics.overallRing.percentage === null
                  ? "indigo"
                  : sharedAnalytics.overallRing.percentage >= 75
                    ? "emerald"
                    : sharedAnalytics.overallRing.percentage >= 50
                      ? "indigo"
                      : "amber"
              }
              size={172}
              strokeWidth={14}
            />
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900 lg:col-span-8 min-w-0">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Exam Performance Trend
            </h3>
            <p className="mb-4 text-xs text-slate-500 dark:text-slate-400">
              Finalized percentage scores plotted chronologically
            </p>
            <AcademicTrendLineChart data={sharedAnalytics.trendPoints} />
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900 lg:col-span-6 min-w-0">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Subject-Wise Performance
            </h3>
            <p className="mb-4 text-xs text-slate-500 dark:text-slate-400">
              Normalized average finalized percentage grouped by subject
            </p>
            <SubjectWiseBarChart data={sharedAnalytics.subjectBars} />
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900 lg:col-span-6 min-w-0">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Score Distribution
            </h3>
            <p className="mb-4 text-xs text-slate-500 dark:text-slate-400">
              Finalized examination percentages across score bands
            </p>
            <ScoreDistributionHistogram
              buckets={sharedAnalytics.distributionBuckets}
              hasEnoughData={sharedAnalytics.hasEnoughDistributionData}
            />
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900 lg:col-span-6 min-w-0">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              MCQ Accuracy Breakdown
            </h3>
            <p className="mb-4 text-xs text-slate-500 dark:text-slate-400">
              Correct, incorrect, and unanswered MCQ items across attempts
            </p>
            <McqAccuracyDonutChart data={sharedAnalytics.mcqAnalysis} />
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900 lg:col-span-6 min-w-0">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Exam Participation
            </h3>
            <p className="mb-4 text-xs text-slate-500 dark:text-slate-400">
              Assigned exams by grading and completion status
            </p>
            <ParticipationBreakdownChart data={sharedAnalytics.participation} />
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900 lg:col-span-6 min-w-0">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Performance by Topic or Chapter
            </h3>
            <p className="mb-4 text-xs text-slate-500 dark:text-slate-400">
              Derived strictly from explicit question topic/chapter metadata
            </p>
            <TopicPerformanceBarChart
              available={sharedAnalytics.topicPerformance.available}
              items={sharedAnalytics.topicPerformance.items}
            />
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900 lg:col-span-6 min-w-0">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              MCQ vs. Written-Response Performance
            </h3>
            <p className="mb-4 text-xs text-slate-500 dark:text-slate-400">
              Normalized section percentage comparison on finalized mixed examinations
            </p>
            <McqVsWrittenComparisonChart data={sharedAnalytics.mcqVsWritten} />
          </div>
        </div>

        {/* Filterable Exam History */}
        <div className="rounded-2xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-col gap-3 border-b border-slate-100 p-4 sm:flex-row sm:items-center sm:justify-between dark:border-slate-800">
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                Complete Cross-Subject Examination History
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Includes scores across all subjects. Full response review opens for your own assigned exams.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
              <select
                value={filterSubject}
                onChange={(e) => setFilterSubject(e.target.value)}
                aria-label="Filter exam history by subject"
                className="h-11 sm:h-9 w-full sm:w-auto rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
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
                className="h-11 sm:h-9 w-full sm:w-auto rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
              >
                <option value="all">All Statuses</option>
                <option value="finalized">Finalized</option>
                <option value="pending">Pending Grading</option>
              </select>
            </div>
          </div>

          {filteredHistory.length === 0 ? (
            <div className="px-6 py-12 text-center text-sm text-slate-500 dark:text-slate-400">
              No exam attempts match the selected filters.
            </div>
          ) : (
            <>
              {/* Mobile Cards (< md) */}
              <div className="divide-y divide-slate-100 md:hidden dark:divide-slate-800">
                {filteredHistory.map((att) => {
                  const exam = examMap.get(att.examId);
                  const isFinal = att.gradingStatus === "finalized";
                  const ts = toEpochTimestamp(att.submittedAt ?? att.startedAt);
                  const reviewable = canReviewAttempt(exam);
                  const body = (
                    <div className="p-4 space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <p className="text-sm font-semibold text-slate-900 dark:text-white break-words">
                              {exam?.title || att.examTitle}
                            </p>
                            {((att.attemptNumber ?? 1) > 1 ||
                              (attemptCountByExam.get(att.examId) ?? 0) > 1) && (
                              <span className="inline-flex shrink-0 rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                                Attempt #{att.attemptNumber ?? 1}
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                            {exam?.subject || "General"} · {new Date(ts).toLocaleDateString()}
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
                                {att.finalPercentage.toFixed(0)}%
                              </strong>
                            ) : (
                              <strong className="text-amber-600 dark:text-amber-400">
                                Pending
                              </strong>
                            )}
                          </span>
                        </div>
                        {reviewable ? (
                          <span className="inline-flex items-center gap-1 font-semibold text-indigo-600 dark:text-indigo-400">
                            Open
                            <ArrowRight className="h-3.5 w-3.5" />
                          </span>
                        ) : (
                          <span className="text-[11px] text-slate-400">
                            Cross-subject record
                          </span>
                        )}
                      </div>
                    </div>
                  );

                  return reviewable ? (
                    <Link
                      key={att.id}
                      href={`/teacher/exams/${att.examId}/attempts/${att.id}`}
                      className="block transition-colors active:bg-slate-50 hover:bg-slate-50 dark:hover:bg-slate-800/40"
                    >
                      {body}
                    </Link>
                  ) : (
                    <div key={att.id}>{body}</div>
                  );
                })}
              </div>

              {/* Desktop Table (md+) */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-100 bg-slate-50/70 text-xs font-semibold text-slate-500 dark:border-slate-800 dark:bg-slate-950/40 dark:text-slate-400">
                    <tr>
                      <th className="px-5 py-3">Exam</th>
                      <th className="px-5 py-3">Subject</th>
                      <th className="px-5 py-3">Date</th>
                      <th className="px-5 py-3">MCQ Score</th>
                      <th className="px-5 py-3">Final Score</th>
                      <th className="px-5 py-3">Status</th>
                      <th className="px-5 py-3 text-right">Review</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {filteredHistory.map((att) => {
                      const exam = examMap.get(att.examId);
                      const isFinal = att.gradingStatus === "finalized";
                      const ts = toEpochTimestamp(att.submittedAt ?? att.startedAt);
                      const reviewable = canReviewAttempt(exam);
                      return (
                        <tr
                          key={att.id}
                          className="transition-colors hover:bg-slate-50/80 dark:hover:bg-slate-800/40"
                        >
                          <td className="px-5 py-3.5 font-semibold text-slate-900 dark:text-white">
                            <div className="flex flex-wrap items-center gap-2">
                              <span>{exam?.title || att.examTitle}</span>
                              {((att.attemptNumber ?? 1) > 1 ||
                                (attemptCountByExam.get(att.examId) ?? 0) > 1) && (
                                <span className="inline-flex shrink-0 rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                                  Attempt #{att.attemptNumber ?? 1}
                                </span>
                              )}
                            </div>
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
                          <td className="px-5 py-3.5 text-right">
                            {reviewable ? (
                              <Link
                                href={`/teacher/exams/${att.examId}/attempts/${att.id}`}
                                className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-700 dark:text-indigo-400"
                              >
                                Open
                                <ArrowRight className="h-3.5 w-3.5" />
                              </Link>
                            ) : (
                              <span className="text-xs text-slate-400">
                                Summary only
                              </span>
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
    </TeacherShell>
  );
}
