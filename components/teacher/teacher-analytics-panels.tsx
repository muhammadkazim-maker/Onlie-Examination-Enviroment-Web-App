"use client";

import * as React from "react";
import {
  CheckCircle2,
  Clock,
  FileCheck2,
  ShieldAlert,
  TrendingUp,
  Users,
} from "lucide-react";
import {
  ScoreDistributionHistogram,
  SubjectWiseBarChart,
  AcademicTrendLineChart,
  ParticipationBreakdownChart,
} from "@/components/analytics/academic-charts";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  computeCohortAnalytics,
  computeExamLevelAnalytics,
  type DateRangeKey,
  type ExamQuestionAccuracyItem,
} from "@/lib/academic-analytics";
import type { PortalAttempt, PortalExam } from "@/types/teacher-portal";

export const CohortAnalyticsPanel = React.memo(function CohortAnalyticsPanel({
  title = "Academic Cohort Analytics",
  subtitle = "Shared verified calculations excluding pending written exams from finalized averages.",
  studentsCount,
  exams,
  attempts,
  dateRange,
  subject,
}: {
  title?: string;
  subtitle?: string;
  studentsCount: number;
  exams: PortalExam[];
  attempts: PortalAttempt[];
  dateRange?: DateRangeKey;
  subject?: string;
}) {
  const analytics = React.useMemo(
    () =>
      computeCohortAnalytics({
        studentsCount,
        exams,
        attempts,
        filters: { dateRange, subject },
      }),
    [studentsCount, exams, attempts, dateRange, subject]
  );

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="portal-display text-lg font-bold text-slate-900 dark:text-white">
            {title}
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">{subtitle}</p>
        </div>
        {analytics.gradingCompletionPercent !== null && (
          <Badge variant={analytics.gradingCompletionPercent === 100 ? "success" : "warning"}>
            Grading {analytics.gradingCompletionPercent}% complete
          </Badge>
        )}
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6 tabular-nums">
        <MetricMini icon={Users} label="Students" value={String(analytics.totalStudents)} tone="indigo"/>
        <MetricMini icon={FileCheck2} label="Exams" value={String(analytics.examsAdministered)} tone="blue"/>
        <MetricMini icon={TrendingUp} label="Attempts" value={String(analytics.totalAttempts)} tone="violet"/>
        <MetricMini icon={CheckCircle2} label="Finalized" value={String(analytics.finalizedCount)} tone="emerald"/>
        <MetricMini icon={Clock} label="Awaiting Grading" value={String(analytics.awaitingGradingCount)} tone="amber"/>
        <MetricMini
          icon={TrendingUp}
          label="Finalized Avg" value={
            analytics.averageFinalizedPercent !== null
              ? `${analytics.averageFinalizedPercent}%`
              : " — "}
          tone="teal"/>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <Card className="lg:col-span-5 min-w-0">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-bold">Participation Breakdown</CardTitle>
            <CardDescription className="text-xs">
              Assigned vs active vs awaiting review vs finalized
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ParticipationBreakdownChart data={analytics.participation} />
          </CardContent>
        </Card>

        <Card className="lg:col-span-7 min-w-0">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-bold">Finalized Performance Trend</CardTitle>
            <CardDescription className="text-xs">
              Average finalized percentage per examination (chronological)
            </CardDescription>
          </CardHeader>
          <CardContent>
            <AcademicTrendLineChart
              data={analytics.trendPoints}
              emptyTitle="No finalized cohort trend yet" emptyDescription="Trends appear once examinations are fully graded and finalized."/>
          </CardContent>
        </Card>
      </div>

      {analytics.subjectBars.length > 0 && (
        <Card className="min-w-0">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-bold">Subject-Wise Finalized Comparison</CardTitle>
            <CardDescription className="text-xs">
              Normalized average finalized percentage grouped by subject
            </CardDescription>
          </CardHeader>
          <CardContent>
            <SubjectWiseBarChart data={analytics.subjectBars} />
          </CardContent>
        </Card>
      )}
    </section>
  );
});

export const ExamAnalyticsPanel = React.memo(function ExamAnalyticsPanel({
  exam,
  attempts,
  totalAssignedCount,
  serverQuestionAnalytics,
}: {
  exam: PortalExam;
  attempts: PortalAttempt[];
  totalAssignedCount: number;
  serverQuestionAnalytics?: ExamQuestionAccuracyItem[] | null;
}) {
  const analytics = React.useMemo(
    () =>
      computeExamLevelAnalytics({
        exam,
        attempts,
        totalAssignedCount,
        serverQuestionAnalytics,
      }),
    [exam, attempts, totalAssignedCount, serverQuestionAnalytics]
  );

  return (
    <section className="space-y-5">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6 tabular-nums">
        <MetricMini icon={Users} label="Participation" value={analytics.participationRatePercent !== null ? `${analytics.participationRatePercent}%` : " — "} tone="indigo"/>
        <MetricMini icon={CheckCircle2} label="Finalized" value={String(analytics.finalizedCount)} tone="emerald"/>
        <MetricMini icon={Clock} label="Awaiting Grading" value={String(analytics.awaitingGradingCount)} tone="amber"/>
        <MetricMini icon={FileCheck2} label="Grading Done" value={analytics.gradingCompletionPercent !== null ? `${analytics.gradingCompletionPercent}%` : " — "} tone="teal"/>
        <MetricMini icon={TrendingUp} label="Provisional MCQ Avg" value={analytics.provisionalMcqAverage !== null ? `${analytics.provisionalMcqAverage}%` : " — "} tone="blue"/>
        <MetricMini icon={TrendingUp} label="Finalized Avg" value={analytics.finalizedAverage !== null ? `${analytics.finalizedAverage}%` : " — "} tone="violet"/>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="min-w-0">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-bold">
              Provisional MCQ Score Distribution
            </CardTitle>
            <CardDescription className="text-xs">
              Objective-section percentages only (before manual written grading)
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ScoreDistributionHistogram
              buckets={analytics.mcqScoreDistribution}
              hasEnoughData={analytics.mcqScoreDistribution.some((b) => b.count > 0)}
              barColor="#2563eb" emptyTitle="No MCQ submissions yet" emptyDescription="Provisional MCQ score distribution populates as students submit attempts."/>
          </CardContent>
        </Card>

        <Card className="min-w-0">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-bold">
              Finalized Result Distribution
            </CardTitle>
            <CardDescription className="text-xs">
              Fully graded and finalized student results only
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ScoreDistributionHistogram
              buckets={analytics.finalScoreDistribution}
              hasEnoughData={analytics.finalizedCount >= 1}
              emptyTitle="No finalized results yet" emptyDescription="Finalized distribution excludes attempts still awaiting written-response grading."/>
          </CardContent>
        </Card>
      </div>

      {/* Question-Level Performance & Option Distribution */}
      <Card className="min-w-0">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-bold">
            Question-Level Performance ({analytics.questionAccuracy.length})
          </CardTitle>
          <CardDescription className="text-xs">
            MCQs report answered count, accuracy %, and option selection distribution across all submitted attempts; written items report answered count and average awarded marks.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {analytics.questionAccuracy.length === 0 ? (
            <p className="px-6 py-8 text-center text-xs text-slate-500">
              No questions found on this examination.
            </p>
          ) : (
            <div className="overflow-x-auto py-2">
              <table className="w-full text-left text-xs">
                <thead className="border-y border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-300">
                  <tr>
                    <th className="px-4 py-2.5">Question &amp; Option Distribution</th>
                    <th className="px-4 py-2.5">Type</th>
                    <th className="px-4 py-2.5 text-right">Answered</th>
                    <th className="px-4 py-2.5 text-right">Right / Wrong</th>
                    <th className="px-4 py-2.5 text-right">Accuracy / Avg</th>
                    <th className="px-4 py-2.5 text-right">Avg Marks</th>
                    <th className="px-4 py-2.5 text-right">Pending</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 tabular-nums dark:divide-slate-800">
                  {analytics.questionAccuracy.map((q) => {
                    const totalSubs =
                      typeof q.totalSubmittedAttempts === "number"
                        ? q.totalSubmittedAttempts
                        : null;
                    const correctCount =
                      typeof q.correctCount === "number"
                        ? q.correctCount
                        : q.type === "mcq"
                          ? q.correctOrGradedCount
                          : null;
                    const wrongCount =
                      typeof q.wrongCount === "number"
                        ? q.wrongCount
                        : q.type === "mcq" && correctCount !== null
                          ? Math.max(0, q.answeredCount - correctCount)
                          : null;

                    return (
                      <tr
                        key={q.questionId}
                        className="align-top hover:bg-slate-50/70 dark:hover:bg-slate-900/40"
                      >
                        <td className="px-4 py-3 max-w-[420px]">
                          <p className="font-semibold text-slate-900 dark:text-white leading-snug">
                            <span className="text-slate-500 dark:text-slate-400 mr-1.5">
                              {q.label}.
                            </span>
                            {q.text}
                          </p>
                          {q.type === "mcq" &&
                            Array.isArray(q.optionDistribution) &&
                            q.optionDistribution.length > 0 && (
                              <div className="mt-2 flex flex-wrap gap-1.5">
                                {q.optionDistribution.map((opt) => (
                                  <div
                                    key={opt.optionId}
                                    title={`${opt.optionLabel}: ${opt.optionText} (${opt.count} selected, ${opt.percentage}%)`}
                                    className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                                      opt.isCorrect
                                        ? "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800/70 dark:bg-emerald-950/40 dark:text-emerald-300"
                                        : "border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-700/70 dark:bg-slate-800/60 dark:text-slate-300"
                                    }`}
                                  >
                                    <span className="font-bold">
                                      {opt.optionLabel}
                                      {opt.isCorrect ? "✓" : ""}
                                    </span>
                                    <span>
                                      {opt.count} ({opt.percentage}%)
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}
                        </td>
                        <td className="px-4 py-3">
                          <Badge variant={q.type === "mcq" ? "default" : "warning"}>
                            {q.type === "mcq" ? "MCQ" : "Written"}
                          </Badge>
                        </td>
                        <td className="px-4 py-3 text-right text-slate-700 dark:text-slate-300 whitespace-nowrap">
                          <span className="font-semibold text-slate-900 dark:text-white">
                            {totalSubs !== null && totalSubs > 0
                              ? `${q.answeredCount}/${totalSubs}`
                              : q.answeredCount}
                          </span>
                          {typeof q.unansweredCount === "number" &&
                            q.unansweredCount > 0 && (
                              <div className="text-[11px] text-slate-400">
                                {q.unansweredCount} skipped
                              </div>
                            )}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          {q.type === "mcq" &&
                          correctCount !== null &&
                          wrongCount !== null ? (
                            <span className="inline-flex items-center gap-1.5">
                              <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                                {correctCount}✓
                              </span>
                              <span className="text-slate-300 dark:text-slate-600">/</span>
                              <span className="font-semibold text-rose-600 dark:text-rose-400">
                                {wrongCount}✗
                              </span>
                            </span>
                          ) : (
                            <span className="text-slate-500">
                              {q.correctOrGradedCount} graded
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          {q.accuracyPercent !== null ? (
                            <div className="inline-flex flex-col items-end gap-1">
                              <span className="font-semibold text-slate-900 dark:text-white">
                                {q.accuracyPercent}%
                              </span>
                              <div className="h-1.5 w-14 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                                <div
                                  className={`h-full rounded-full ${
                                    q.accuracyPercent >= 70
                                      ? "bg-emerald-500"
                                      : q.accuracyPercent >= 40
                                        ? "bg-amber-500"
                                        : "bg-rose-500"
                                  }`}
                                  style={{
                                    width: `${Math.min(100, Math.max(0, q.accuracyPercent))}%`,
                                  }}
                                />
                              </div>
                            </div>
                          ) : (
                            " — "
                          )}
                        </td>
                        <td className="px-4 py-3 text-right text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {q.averageMarks !== null
                            ? `${q.averageMarks}/${q.maxMarks}`
                            : `—/${q.maxMarks}`}
                        </td>
                        <td className="px-4 py-3 text-right text-amber-700 dark:text-amber-400 whitespace-nowrap">
                          {q.pendingCount > 0 ? q.pendingCount : " — "}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Authorized Security Event Summary */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-sm font-bold">
            <ShieldAlert className="h-4 w-4 text-rose-500"/>
            Security Event Summary (Teacher View Only)
          </CardTitle>
          <CardDescription className="text-xs">
            {analytics.totalSecurityEvents} recorded{" "}
            {analytics.totalSecurityEvents === 1 ? "event" : "events"} across submitted and active attempts
          </CardDescription>
        </CardHeader>
        <CardContent>
          {analytics.securityByCategory.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              No security events recorded for this examination.
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3 text-xs tabular-nums">
              {analytics.securityByCategory.map((cat) => (
                <div
                  key={cat.category}
                  className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2 dark:bg-slate-800/60">
                  <span className="truncate text-slate-700 dark:text-slate-200">
                    {cat.category}
                  </span>
                  <span className="ml-2 font-bold text-rose-600 dark:text-rose-400">
                    {cat.count}
                  </span>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </section>
  );
});

function MetricMini({
  icon: Icon,
  label,
  value,
  tone,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  value: string;
  tone: "indigo"| "blue"| "teal"| "emerald"| "violet"| "amber";
}) {
  const cls =
    tone === "emerald" ? "text-emerald-600 bg-emerald-50 dark:bg-emerald-950/40 dark:text-emerald-400" : tone === "teal" ? "text-sky-600 bg-sky-50 dark:bg-sky-950/40 dark:text-sky-400" : tone === "blue" ? "text-blue-600 bg-blue-50 dark:bg-blue-950/40 dark:text-blue-400" : tone === "violet" ? "text-primary bg-primary/10 " : tone === "amber" ? "text-amber-600 bg-amber-50 dark:bg-amber-950/40 dark:text-amber-400" : "text-primary bg-primary/10 ";

  return (
    <Card className="min-w-0">
      <CardContent className="flex items-center justify-between gap-2 p-3.5">
        <div className="min-w-0">
          <p className="truncate text-xs font-medium text-slate-500 dark:text-slate-400">
            {label}
          </p>
          <p className="portal-display mt-0.5 text-lg font-bold text-slate-900 dark:text-white truncate">
            {value}
          </p>
        </div>
        <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${cls}`}>
          <Icon className="h-4 w-4" />
        </span>
      </CardContent>
    </Card>
  );
}
