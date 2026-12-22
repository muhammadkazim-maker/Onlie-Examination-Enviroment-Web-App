"use client";

import * as React from "react";
import Link from "next/link";
import {
  ArrowLeft,
  ArrowRight,
  Award,
  BookOpen,
  CheckCircle2,
  Clock,
  FileText,
  Percent,
  Search,
  Target,
  TrendingUp,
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
import { StudentShell } from "@/components/student/student-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  computeStudentAnalytics,
  getStudentHistoryStatus,
  isAttemptFinalized,
  toEpochMs,
  type DateRangeKey,
  type StudentHistoryStatus,
} from "@/lib/academic-analytics";
import { useStudentPortalData } from "@/lib/student-portal-data";
import { formatDateTime } from "@/lib/utils";

const STATUS_BADGE_VARIANT: Record<
  StudentHistoryStatus,
  "default" | "secondary" | "success" | "warning" | "destructive"
> = {
  assigned: "secondary",
  not_attempted: "secondary",
  in_progress: "default",
  submitted: "secondary",
  mcq_available: "default",
  awaiting_grading: "warning",
  finalized: "success",
};

export default function StudentGrandRecordsPage() {
  const { profile, isConfigured } = useAuth();
  const dataset = useStudentPortalData(profile?.uid, isConfigured, profile?.classId);

  const [subjectFilter, setSubjectFilter] = React.useState("all");
  const [dateRange, setDateRange] = React.useState<DateRangeKey>("all");
  const [historySearch, setHistorySearch] = React.useState("");
  const [historyStatus, setHistoryStatus] = React.useState<"all" | StudentHistoryStatus>("all");
  const [historySort, setHistorySort] = React.useState<"date_desc" | "date_asc" | "score_desc">("date_desc");

  const subjects = React.useMemo(() => {
    const set = new Set<string>();
    dataset.exams.forEach((e) => {
      if (e.subject) set.add(e.subject);
    });
    return Array.from(set).sort();
  }, [dataset.exams]);

  const { exams: studentExams } = dataset;
  const examMap = React.useMemo(() => {
    const map = new Map<string, (typeof studentExams)[number]>();
    studentExams.forEach((e) => map.set(e.id, e));
    return map;
  }, [studentExams]);

  const analytics = React.useMemo(
    () =>
      computeStudentAnalytics({
        assignedExams: dataset.exams,
        attempts: dataset.attempts,
        filters: { subject: subjectFilter, dateRange },
      }),
    [dataset.exams, dataset.attempts, subjectFilter, dateRange]
  );

  // Build unified history entries (all attempts + assigned-not-attempted exams)
  const historyRows = React.useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    const attemptedExamIds = new Set(dataset.attempts.map((a) => a.examId));

    const attemptCountByExam = new Map<string, number>();
    for (const att of dataset.attempts) {
      attemptCountByExam.set(att.examId, (attemptCountByExam.get(att.examId) ?? 0) + 1);
    }

    const attemptRows = dataset.attempts.map((att) => {
      const exam = examMap.get(att.examId) ?? null;
      const meta = getStudentHistoryStatus(att, exam);
      const ts =
        toEpochMs(att.submittedAt) ??
        toEpochMs(att.finalizedAt) ??
        toEpochMs(att.startedAt) ??
        0;
      const attemptNum = att.attemptNumber ?? 1;
      const showAttemptBadge =
        attemptNum > 1 || (attemptCountByExam.get(att.examId) ?? 0) > 1;
      return {
        key: `att_${att.id}`,
        attemptId: att.id,
        examId: att.examId,
        attemptNumber: attemptNum,
        showAttemptBadge,
        title: exam?.title || att.examTitle || "Examination",
        subject: exam?.subject || "General",
        timestamp: ts,
        dateLabel: ts > 0 ? formatDateTime(ts) : "—",
        status: meta.status,
        statusLabel: meta.label,
        statusDesc: meta.description,
        mcqScore: att.mcqMaxMarks > 0 ? att.mcqScore : null,
        mcqMax: att.mcqMaxMarks > 0 ? att.mcqMaxMarks : null,
        mcqPct: att.mcqMaxMarks > 0 ? Math.round(att.mcqPercentage) : null,
        hasWritten: (exam?.writtenCount ?? 0) > 0 || att.writtenMaxMarks > 0,
        finalized: isAttemptFinalized(att),
        finalScore: isAttemptFinalized(att) ? att.finalScore : null,
        finalMax:
          isAttemptFinalized(att)
            ? (att.mcqMaxMarks || 0) + (att.writtenMaxMarks || 0) || exam?.totalMarks || null
            : null,
        finalPct: isAttemptFinalized(att) ? att.finalPercentage : null,
        finalPassed: isAttemptFinalized(att) ? att.finalPassed : null,
      };
    });

    const unassignedAttemptRows = dataset.exams
      .filter((e) => !attemptedExamIds.has(e.id))
      .map((exam) => {
        const ts = toEpochMs(exam.scheduledAt) ?? toEpochMs(exam.publishedAt) ?? toEpochMs(exam.createdAt) ?? 0;
        return {
          key: `un_${exam.id}`,
          attemptId: null as string | null,
          examId: exam.id,
          attemptNumber: 0,
          showAttemptBadge: false,
          title: exam.title,
          subject: exam.subject || "General",
          timestamp: ts,
          dateLabel: ts > 0 ? formatDateTime(ts) : "—",
          status: "not_attempted" as StudentHistoryStatus,
          statusLabel: "Not Attempted",
          statusDesc: "Assigned examination not started yet.",
          mcqScore: null as number | null,
          mcqMax: null as number | null,
          mcqPct: null as number | null,
          hasWritten: exam.writtenCount > 0,
          finalized: false,
          finalScore: null as number | null,
          finalMax: null as number | null,
          finalPct: null as number | null,
          finalPassed: null as boolean | null,
        };
      });

    return [...attemptRows, ...unassignedAttemptRows]
      .filter((row) => {
        if (subjectFilter !== "all" && row.subject !== subjectFilter) return false;
        if (historyStatus !== "all" && row.status !== historyStatus) return false;
        if (q && !`${row.title} ${row.subject}`.toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => {
        if (historySort === "score_desc") {
          const sa = typeof a.finalPct === "number" ? a.finalPct : -1;
          const sb = typeof b.finalPct === "number" ? b.finalPct : -1;
          if (sb !== sa) return sb - sa;
        }
        return historySort === "date_asc"
          ? a.timestamp - b.timestamp
          : b.timestamp - a.timestamp;
      });
  }, [dataset.attempts, dataset.exams, examMap, subjectFilter, historyStatus, historySearch, historySort]);

  const ringTone =
    analytics.overallRing.percentage === null
      ? "indigo"
      : analytics.overallRing.percentage >= 75
        ? "emerald"
        : analytics.overallRing.percentage >= 50
          ? "indigo"
          : "amber";

  return (
    <StudentShell
      title="Grand Previous Record"
      subtitle="Your academic journey, performance trends, examination history, and achievements."
      breadcrumbs={[
        { label: "Dashboard", href: "/student" },
        { label: "Grand Previous Record" },
      ]}
      actions={
        <Button asChild variant="outline" size="sm" className="min-h-[40px]">
          <Link href="/student">
            <ArrowLeft className="h-4 w-4" />
            Back to Dashboard
          </Link>
        </Button>
      }
      notifications={dataset.notifications}
    >
      {/* Top Filter Bar */}
      <section className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-slate-900 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h2 className="portal-display text-lg font-bold text-slate-900 dark:text-white">
            Academic Analytics Overview
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            All metrics use verified records only. Pending written exams are excluded from finalized averages.
          </p>
        </div>

        <div className="flex w-full min-w-0 flex-wrap items-center gap-2 sm:w-auto sm:shrink-0">
          <select
            value={subjectFilter}
            onChange={(e) => setSubjectFilter(e.target.value)}
            aria-label="Filter analytics by subject"
            className="min-h-[44px] min-w-0 max-w-full flex-1 rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 sm:flex-none"
          >
            <option value="all">All Subjects</option>
            {subjects.map((subj) => (
              <option key={subj} value={subj}>
                {subj}
              </option>
            ))}
          </select>

          <select
            value={dateRange}
            onChange={(e) => setDateRange(e.target.value as DateRangeKey)}
            aria-label="Filter analytics by date range"
            className="min-h-[44px] min-w-0 max-w-full flex-1 rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 sm:flex-none"
          >
            <option value="all">All Time</option>
            <option value="7d">Last 7 Days</option>
            <option value="30d">Last 30 Days</option>
            <option value="90d">Last 90 Days</option>
            <option value="365d">Past Year</option>
          </select>
        </div>
      </section>

      {dataset.loading ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <div
              key={i}
              className="h-24 animate-pulse rounded-2xl bg-slate-200/70 dark:bg-slate-800/60"
            />
          ))}
        </div>
      ) : (
        <>
          {/* 8 Verified Academic Summary Cards */}
          <section className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4 tabular-nums">
            <SummaryStatCard
              icon={BookOpen}
              tone="indigo"
              label="Assigned Exams"
              value={String(analytics.totalAssigned)}
              hint="Eligible & published"
            />
            <SummaryStatCard
              icon={FileText}
              tone="blue"
              label="Exams Attempted"
              value={String(analytics.totalAttempted)}
              hint="Unique exams started"
            />
            <SummaryStatCard
              icon={CheckCircle2}
              tone="emerald"
              label="Finalized Results"
              value={String(analytics.finalizedCount)}
              hint="Grading fully released"
            />
            <SummaryStatCard
              icon={Clock}
              tone="amber"
              label="Awaiting Review"
              value={String(analytics.awaitingReviewCount)}
              hint="Excluded from avg"
            />
            <SummaryStatCard
              icon={Percent}
              tone="teal"
              label="Average Finalized"
              value={
                analytics.averageFinalizedPercent !== null
                  ? `${analytics.averageFinalizedPercent}%`
                  : "—"
              }
              hint={
                analytics.finalizedCount > 0
                  ? `From ${analytics.finalizedCount} finalized`
                  : "No finalized results"
              }
            />
            <SummaryStatCard
              icon={Award}
              tone="violet"
              label="Highest Finalized"
              value={
                analytics.highestFinalizedPercent !== null
                  ? `${analytics.highestFinalizedPercent}%`
                  : "—"
              }
              hint="Best released score"
            />
            <SummaryStatCard
              icon={Target}
              tone="indigo"
              label="Finalized Marks"
              value={
                analytics.totalFinalizedMarks
                  ? `${analytics.totalFinalizedMarks.obtained}/${analytics.totalFinalizedMarks.max}`
                  : "—"
              }
              hint="Released marks sum"
            />
            <SummaryStatCard
              icon={TrendingUp}
              tone="emerald"
              label="Participation Rate"
              value={
                analytics.participationRatePercent !== null
                  ? `${analytics.participationRatePercent}%`
                  : "—"
              }
              hint={
                analytics.totalAssigned > 0
                  ? `${Math.min(analytics.totalAttempted, analytics.totalAssigned)}/${analytics.totalAssigned} assigned`
                  : "No exams assigned"
              }
            />
          </section>

          {/* Chart Row 1: CHART 1 (Overall Ring) + CHART 2 (Performance Trend) */}
          <section className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <Card className="lg:col-span-4 min-w-0">
              <CardHeader className="pb-2">
                <CardTitle className="text-base">Overall Performance Ring</CardTitle>
                <CardDescription className="text-xs">
                  Mean finalized percentage across eligible released exams
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col items-center justify-center pt-2 pb-6">
                <ScoreRingChart
                  percentage={analytics.overallRing.percentage}
                  label={
                    analytics.overallRing.percentage !== null
                      ? "Finalized Average"
                      : "Score Unavailable"
                  }
                  sublabel={
                    analytics.overallRing.percentage !== null
                      ? `${analytics.overallRing.finalizedCount} finalized`
                      : "Awaiting release"
                  }
                  tone={ringTone}
                  size={184}
                  strokeWidth={15}
                />
                <div className="mt-4 w-full space-y-1.5 rounded-xl bg-slate-50 p-3 text-center text-xs text-slate-600 dark:bg-slate-800/60 dark:text-slate-300 tabular-nums">
                  {analytics.overallRing.percentage !== null ? (
                    <>
                      <p className="font-semibold text-slate-900 dark:text-white">
                        {analytics.overallRing.obtained} / {analytics.overallRing.max} finalized marks
                      </p>
                      <p>
                        Calculated from {analytics.overallRing.finalizedCount} fully graded{" "}
                        {analytics.overallRing.finalizedCount === 1 ? "exam" : "exams"}.
                      </p>
                    </>
                  ) : (
                    <p>
                      Complete and receive finalized grades to unlock your overall performance ring.
                    </p>
                  )}
                </div>
              </CardContent>
            </Card>

            <Card className="lg:col-span-8 min-w-0">
              <CardHeader className="pb-2">
                <CardTitle className="text-base">Exam-by-Exam Performance Trend</CardTitle>
                <CardDescription className="text-xs">
                  Chronological finalized percentages (0%–100%). Missing scores are never invented.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <AcademicTrendLineChart data={analytics.trendPoints} />
              </CardContent>
            </Card>
          </section>

          {/* Animated Subject-Wise Score Rings */}
          <section>
            <Card className="min-w-0">
              <CardHeader className="pb-2">
                <CardTitle className="text-base">Subject-Wise Score Rings</CardTitle>
                <CardDescription className="text-xs">
                  Animated average finalized percentage for each subject
                </CardDescription>
              </CardHeader>
              <CardContent>
                <SubjectWiseScoreRings data={analytics.subjectBars} />
              </CardContent>
            </Card>
          </section>

          {/* Chart Row 2: CHART 3 (Subject-Wise) + CHART 4 (Score Distribution) */}
          <section className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <Card className="min-w-0">
              <CardHeader className="pb-2">
                <CardTitle className="text-base">Subject-Wise Performance</CardTitle>
                <CardDescription className="text-xs">
                  Normalized average finalized percentage grouped by subject
                </CardDescription>
              </CardHeader>
              <CardContent>
                <SubjectWiseBarChart data={analytics.subjectBars} />
              </CardContent>
            </Card>

            <Card className="min-w-0">
              <CardHeader className="pb-2">
                <CardTitle className="text-base">Examination Score Distribution</CardTitle>
                <CardDescription className="text-xs">
                  Count of finalized examination percentages across score bands
                </CardDescription>
              </CardHeader>
              <CardContent>
                <ScoreDistributionHistogram
                  buckets={analytics.distributionBuckets}
                  hasEnoughData={analytics.hasEnoughDistributionData}
                />
              </CardContent>
            </Card>
          </section>

          {/* Chart Row 3: CHART 5 (MCQ Analysis) + CHART 6 (Participation) */}
          <section className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <Card className="min-w-0">
              <CardHeader className="pb-2">
                <CardTitle className="text-base">Correct &amp; Incorrect MCQ Analysis</CardTitle>
                <CardDescription className="text-xs">
                  Aggregated MCQ items across {analytics.mcqAnalysis.eligibleExamCount} attempted{" "}
                  {analytics.mcqAnalysis.eligibleExamCount === 1 ? "exam" : "exams"} (written excluded)
                </CardDescription>
              </CardHeader>
              <CardContent>
                <McqAccuracyDonutChart data={analytics.mcqAnalysis} />
              </CardContent>
            </Card>

            <Card className="min-w-0">
              <CardHeader className="pb-2">
                <CardTitle className="text-base">Examination Participation</CardTitle>
                <CardDescription className="text-xs">
                  Breakdown of assigned, active, awaiting-review, and finalized examinations
                </CardDescription>
              </CardHeader>
              <CardContent>
                <ParticipationBreakdownChart data={analytics.participation} />
              </CardContent>
            </Card>
          </section>

          {/* Chart Row 4: CHART 7 (Topic/Chapter) + CHART 8 (MCQ vs Written) */}
          <section className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <Card className="min-w-0">
              <CardHeader className="pb-2">
                <CardTitle className="text-base">Performance by Topic or Chapter</CardTitle>
                <CardDescription className="text-xs">
                  Derived strictly from explicit question topic/chapter metadata when available
                </CardDescription>
              </CardHeader>
              <CardContent>
                <TopicPerformanceBarChart
                  available={analytics.topicPerformance.available}
                  items={analytics.topicPerformance.items}
                />
              </CardContent>
            </Card>

            <Card className="min-w-0">
              <CardHeader className="pb-2">
                <CardTitle className="text-base">MCQ vs. Written-Response Performance</CardTitle>
                <CardDescription className="text-xs">
                  Normalized section percentage comparison on finalized mixed examinations
                </CardDescription>
              </CardHeader>
              <CardContent>
                <McqVsWrittenComparisonChart data={analytics.mcqVsWritten} />
              </CardContent>
            </Card>
          </section>
        </>
      )}

      {/* Complete Examination History */}
      <section className="space-y-4 pt-2">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 className="portal-display text-xl font-bold text-slate-900 dark:text-white">
              My Examination History
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Open any submitted or finalized attempt to view its full individual academic report.
            </p>
          </div>
          <span className="text-xs font-medium text-slate-500 dark:text-slate-400 tabular-nums">
            {historyRows.length} {historyRows.length === 1 ? "record" : "records"}
          </span>
        </div>

        <div className="flex flex-col gap-2.5 rounded-2xl border border-slate-200 bg-white p-3.5 shadow-xs dark:border-slate-800 dark:bg-slate-900 sm:flex-row sm:items-center">
          <div className="relative flex-1 min-w-0">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <Input
              value={historySearch}
              onChange={(e) => setHistorySearch(e.target.value)}
              placeholder="Search examination history..."
              className="pl-9 min-h-[44px]"
              aria-label="Search examination history"
            />
          </div>

          <div className="flex w-full min-w-0 flex-wrap items-center gap-2 sm:w-auto sm:shrink-0">
            <select
              value={historyStatus}
              onChange={(e) =>
                setHistoryStatus(e.target.value as "all" | StudentHistoryStatus)
              }
              aria-label="Filter history by status"
              className="min-h-[44px] min-w-0 max-w-full flex-1 rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 sm:flex-none"
            >
              <option value="all">All Statuses</option>
              <option value="finalized">Final Result Released</option>
              <option value="awaiting_grading">Awaiting Teacher Grading</option>
              <option value="mcq_available">MCQ Result Available</option>
              <option value="submitted">Submitted</option>
              <option value="in_progress">In Progress</option>
              <option value="not_attempted">Not Attempted</option>
            </select>

            <select
              value={historySort}
              onChange={(e) =>
                setHistorySort(e.target.value as "date_desc" | "date_asc" | "score_desc")
              }
              aria-label="Sort examination history"
              className="min-h-[44px] min-w-0 max-w-full flex-1 rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 sm:flex-none"
            >
              <option value="date_desc">Newest First</option>
              <option value="date_asc">Oldest First</option>
              <option value="score_desc">Highest Final %</option>
            </select>
          </div>
        </div>

        {historyRows.length === 0 ? (
          <Card>
            <CardContent className="py-12 text-center space-y-2">
              <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                No examination history records found
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Previous exam attempts and released reports will appear here automatically.
              </p>
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-3">
            {historyRows.map((row) => (
              <Card
                key={row.key}
                className="transition-colors hover:border-indigo-300 dark:hover:border-indigo-700"
              >
                <CardContent className="flex flex-col gap-4 p-4 sm:p-5 lg:flex-row lg:items-center lg:justify-between">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-indigo-600 dark:text-indigo-400">
                        {row.subject}
                      </span>
                      {row.showAttemptBadge && (
                        <Badge variant="secondary">Attempt #{row.attemptNumber}</Badge>
                      )}
                      <Badge variant={STATUS_BADGE_VARIANT[row.status]}>
                        {row.statusLabel}
                      </Badge>
                      {row.finalized && typeof row.finalPassed === "boolean" && (
                        <Badge variant={row.finalPassed ? "success" : "destructive"}>
                          {row.finalPassed ? "Passed" : "Not Passed"}
                        </Badge>
                      )}
                    </div>
                    <h3 className="portal-display text-base font-bold text-slate-900 dark:text-white break-words">
                      {row.title}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                      {row.dateLabel} · {row.statusDesc}
                    </p>
                  </div>

                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center lg:shrink-0">
                    <div className="grid grid-cols-2 gap-3 text-xs tabular-nums sm:flex sm:items-center sm:gap-5">
                      {row.mcqMax !== null && (
                        <div>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            MCQ Score
                          </p>
                          <p className="font-bold text-slate-900 dark:text-white">
                            {row.mcqScore}/{row.mcqMax} ({row.mcqPct}%)
                          </p>
                        </div>
                      )}
                      {row.hasWritten && !row.finalized && row.attemptId && (
                        <div>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            Written
                          </p>
                          <p className="font-semibold text-amber-700 dark:text-amber-400">
                            Pending Review
                          </p>
                        </div>
                      )}
                      {row.finalized && row.finalPct !== null && (
                        <div>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            Final Result
                          </p>
                          <p className="font-bold text-emerald-700 dark:text-emerald-400">
                            {Math.round(row.finalPct)}%
                            {row.finalScore !== null && row.finalMax !== null
                              ? ` (${row.finalScore}/${row.finalMax})`
                              : ""}
                          </p>
                        </div>
                      )}
                    </div>

                    {row.attemptId ? (
                      <Button
                        asChild
                        variant={row.finalized ? "default" : "outline"}
                        className="min-h-[44px] w-full sm:w-auto shrink-0"
                      >
                        <Link
                          href={
                            row.status === "in_progress"
                              ? `/student/exam/${row.examId}`
                              : `/student/records/attempts/${row.attemptId}`
                          }
                        >
                          {row.status === "in_progress"
                            ? "Continue Exam"
                            : "View Full Report"}
                          <ArrowRight className="h-4 w-4" />
                        </Link>
                      </Button>
                    ) : (
                      <Button asChild variant="outline" className="min-h-[44px] w-full sm:w-auto shrink-0">
                        <Link href={`/student/exams/${row.examId}`}>
                          View Details
                          <ArrowRight className="h-4 w-4" />
                        </Link>
                      </Button>
                    )}
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </section>
    </StudentShell>
  );
}

function SummaryStatCard({
  icon: Icon,
  tone,
  label,
  value,
  hint,
}: {
  icon: React.ComponentType<{ className?: string }>;
  tone: "indigo" | "blue" | "teal" | "emerald" | "violet" | "amber";
  label: string;
  value: string;
  hint: string;
}) {
  const toneClass =
    tone === "emerald"
      ? "bg-emerald-50 text-emerald-600 dark:bg-emerald-950/40 dark:text-emerald-400"
      : tone === "teal"
        ? "bg-teal-50 text-teal-600 dark:bg-teal-950/40 dark:text-teal-400"
        : tone === "blue"
          ? "bg-blue-50 text-blue-600 dark:bg-blue-950/40 dark:text-blue-400"
          : tone === "violet"
            ? "bg-violet-50 text-violet-600 dark:bg-violet-950/40 dark:text-violet-400"
            : tone === "amber"
              ? "bg-amber-50 text-amber-600 dark:bg-amber-950/40 dark:text-amber-400"
              : "bg-indigo-50 text-indigo-600 dark:bg-indigo-950/40 dark:text-indigo-400";

  return (
    <Card className="min-w-0">
      <CardContent className="flex items-start justify-between gap-2 p-4">
        <div className="min-w-0">
          <p className="truncate text-[11px] font-medium text-slate-500 dark:text-slate-400">
            {label}
          </p>
          <p className="portal-display mt-1 text-xl font-bold tracking-tight text-slate-900 dark:text-white sm:text-2xl truncate">
            {value}
          </p>
          <p className="mt-0.5 truncate text-[11px] text-slate-500 dark:text-slate-400">
            {hint}
          </p>
        </div>
        <div
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${toneClass}`}
        >
          <Icon className="h-4 w-4" />
        </div>
      </CardContent>
    </Card>
  );
}
