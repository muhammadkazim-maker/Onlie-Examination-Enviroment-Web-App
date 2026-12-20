"use client";

import * as React from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  BarChart3,
  CheckCircle2,
  GitCompare,
  Layers,
  PieChart as PieChartIcon,
  TrendingUp,
} from "lucide-react";
import type {
  DistributionBucket,
  McqAnalysisSummary,
  McqVsWrittenSummary,
  ParticipationSummary,
  StudentTrendPoint,
  SubjectPerformanceDatum,
  TopicPerformanceDatum,
} from "@/lib/academic-analytics";

export { ScoreRingChart } from "@/components/teacher/score-ring";

export function ChartEmptyPanel({
  icon: Icon,
  title,
  description,
}: {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  description: string;
}) {
  return (
    <div className="flex min-h-[210px] flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/70 px-5 py-8 text-center dark:border-slate-800 dark:bg-slate-900/40">
      <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-white text-slate-400 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-800 dark:text-slate-500 dark:ring-slate-700">
        <Icon className="h-5 w-5" />
      </div>
      <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">
        {title}
      </p>
      <p className="mt-1 max-w-xs text-xs leading-relaxed text-slate-500 dark:text-slate-400">
        {description}
      </p>
    </div>
  );
}

const TOOLTIP_CONTENT_STYLE: React.CSSProperties = {
  borderRadius: "12px",
  border: "1px solid rgba(148, 163, 184, 0.35)",
  backgroundColor: "rgba(15, 23, 42, 0.96)",
  color: "#f8fafc",
  fontSize: "12px",
  boxShadow: "0 12px 28px rgba(2, 6, 23, 0.25)",
  padding: "8px 12px",
};

/**
 * Compact real-data sparkline preview for the Grand Previous Record card on /student.
 * Renders nothing fabricated when < 2 finalized data points exist.
 */
export function MiniTrendSparkline({ values }: { values: number[] }) {
  if (values.length < 2) return null;
  const chartData = values.map((v, idx) => ({ idx: idx + 1, pct: v }));
  return (
    <div className="h-12 w-full min-w-0" aria-hidden="true">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={chartData} margin={{ top: 4, right: 6, left: 6, bottom: 4 }}>
          <Line
            type="monotone"
            dataKey="pct"
            stroke="url(#sparkGradient)"
            strokeWidth={2.5}
            dot={{ r: 2.5, fill: "#0d9488", strokeWidth: 0 }}
            isAnimationActive={false}
          />
          <defs>
            <linearGradient id="sparkGradient" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#2563eb" />
              <stop offset="50%" stopColor="#7c3aed" />
              <stop offset="100%" stopColor="#0d9488" />
            </linearGradient>
          </defs>
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

/**
 * CHART 2 — Exam-by-Exam Performance Trend (Recharts LineChart, finalized only)
 */
export function AcademicTrendLineChart({
  data,
  emptyTitle = "No finalized trend data yet",
  emptyDescription = "Only finalized examination scores appear here. Pending written-response exams are excluded until grading is complete.",
}: {
  data: StudentTrendPoint[];
  emptyTitle?: string;
  emptyDescription?: string;
}) {
  if (data.length === 0) {
    return (
      <ChartEmptyPanel
        icon={TrendingUp}
        title={emptyTitle}
        description={emptyDescription}
      />
    );
  }

  return (
    <div className="w-full min-w-0 h-[250px] sm:h-[270px]">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart
          data={data}
          margin={{ top: 14, right: 16, left: -12, bottom: 8 }}
        >
          <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.22)" vertical={false} />
          <XAxis
            dataKey="dateLabel"
            tick={{ fontSize: 11, fill: "#64748b" }}
            tickLine={false}
            axisLine={{ stroke: "rgba(148,163,184,0.3)" }}
            minTickGap={16}
          />
          <YAxis
            domain={[0, 100]}
            ticks={[0, 25, 50, 75, 100]}
            tick={{ fontSize: 11, fill: "#64748b" }}
            tickFormatter={(v) => `${v}%`}
            tickLine={false}
            axisLine={false}
          />
          <Tooltip
            contentStyle={TOOLTIP_CONTENT_STYLE}
            itemStyle={{ color: "#e2e8f0" }}
            labelStyle={{ color: "#94a3b8", marginBottom: 4, fontWeight: 600 }}
            formatter={(value, _name, item) => {
              const pt = item?.payload as StudentTrendPoint | undefined;
              const numVal = Number(value ?? 0);
              if (pt && pt.scoreMax !== 100) {
                return [`${numVal.toFixed(1)}% (${pt.scoreObtained}/${pt.scoreMax})`, pt.title];
              }
              return [`${numVal.toFixed(1)}%`, pt?.title ?? "Score"];
            }}
            labelFormatter={(_label, payload) => {
              const pt = payload?.[0]?.payload as StudentTrendPoint | undefined;
              return pt ? `${pt.dateLabel} · ${pt.subject}` : "";
            }}
          />
          <Line
            type="monotone"
            dataKey="percentage"
            name="Finalized %"
            stroke="#4f46e5"
            strokeWidth={2.75}
            dot={{ r: 4.5, fill: "#ffffff", stroke: "#4f46e5", strokeWidth: 2.5 }}
            activeDot={{ r: 6.5, fill: "#4f46e5", stroke: "#ffffff", strokeWidth: 2 }}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

/**
 * CHART 3 — Subject-Wise Performance (Recharts BarChart, normalized %)
 */
export function SubjectWiseBarChart({
  data,
}: {
  data: SubjectPerformanceDatum[];
}) {
  if (data.length === 0) {
    return (
      <ChartEmptyPanel
        icon={BarChart3}
        title="No subject results finalized yet"
        description="Normalized subject averages appear here once examinations with finalized results are recorded."
      />
    );
  }

  const barColors = ["#4f46e5", "#0d9488", "#2563eb", "#7c3aed", "#059669", "#d97706"];

  return (
    <div className="w-full min-w-0 h-[250px] sm:h-[270px]">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart
          data={data}
          margin={{ top: 14, right: 16, left: -12, bottom: 8 }}
        >
          <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.22)" vertical={false} />
          <XAxis
            dataKey="subject"
            tick={{ fontSize: 11, fill: "#64748b" }}
            tickLine={false}
            axisLine={{ stroke: "rgba(148,163,184,0.3)" }}
            interval={0}
            tickFormatter={(v: string) => (v.length > 11 ? `${v.slice(0, 10)}…` : v)}
          />
          <YAxis
            domain={[0, 100]}
            ticks={[0, 25, 50, 75, 100]}
            tick={{ fontSize: 11, fill: "#64748b" }}
            tickFormatter={(v) => `${v}%`}
            tickLine={false}
            axisLine={false}
          />
          <Tooltip
            contentStyle={TOOLTIP_CONTENT_STYLE}
            itemStyle={{ color: "#e2e8f0" }}
            labelStyle={{ color: "#94a3b8", marginBottom: 4, fontWeight: 600 }}
            formatter={(value, _name, item) => {
              const d = item?.payload as SubjectPerformanceDatum | undefined;
              const suffix = d ? ` · ${d.finalizedCount} finalized${d.pendingCount > 0 ? `, ${d.pendingCount} pending` : ""}` : "";
              return [`${Number(value ?? 0).toFixed(1)}%${suffix}`, "Avg Finalized"];
            }}
          />
          <Bar dataKey="averagePercent" name="Average Finalized %" radius={[8, 8, 0, 0]} maxBarSize={48}>
            {data.map((entry, index) => (
              <Cell
                key={entry.subject}
                fill={barColors[index % barColors.length]}
              />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/**
 * CHART 4 — Examination Score Distribution (Recharts Histogram)
 */
export function ScoreDistributionHistogram({
  buckets,
  hasEnoughData,
  emptyTitle = "Need more finalized exams",
  emptyDescription = "Score distribution becomes meaningful once at least 2 finalized examination results are available.",
  barColor,
}: {
  buckets: DistributionBucket[];
  hasEnoughData: boolean;
  emptyTitle?: string;
  emptyDescription?: string;
  barColor?: string;
}) {
  const totalCount = buckets.reduce((s, b) => s + b.count, 0);
  if (!hasEnoughData || totalCount === 0) {
    return (
      <ChartEmptyPanel
        icon={BarChart3}
        title={emptyTitle}
        description={emptyDescription}
      />
    );
  }

  return (
    <div className="w-full min-w-0 h-[240px] sm:h-[260px]">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart
          data={buckets}
          margin={{ top: 14, right: 12, left: -18, bottom: 8 }}
        >
          <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.22)" vertical={false} />
          <XAxis
            dataKey="range"
            tick={{ fontSize: 11, fill: "#64748b" }}
            tickLine={false}
            axisLine={{ stroke: "rgba(148,163,184,0.3)" }}
          />
          <YAxis
            allowDecimals={false}
            tick={{ fontSize: 11, fill: "#64748b" }}
            tickLine={false}
            axisLine={false}
          />
          <Tooltip
            contentStyle={TOOLTIP_CONTENT_STYLE}
            itemStyle={{ color: "#e2e8f0" }}
            labelStyle={{ color: "#94a3b8", marginBottom: 4, fontWeight: 600 }}
            formatter={(value) => [`${value} exam${Number(value) === 1 ? "" : "s"}`, "Count"]}
          />
          <Bar dataKey="count" radius={[7, 7, 0, 0]} maxBarSize={42}>
            {buckets.map((bucket) => (
              <Cell key={bucket.range} fill={barColor ?? bucket.color} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/**
 * CHART 5 — Correct / Incorrect / Unanswered MCQ Analysis (Recharts Donut Pie)
 */
export function McqAccuracyDonutChart({ data }: { data: McqAnalysisSummary }) {
  if (data.totalQuestions === 0) {
    return (
      <ChartEmptyPanel
        icon={CheckCircle2}
        title="No MCQ item data yet"
        description="Correct, incorrect, and unanswered counts will appear here after you attempt an exam containing MCQs."
      />
    );
  }

  const pieData = [
    { name: "Correct", value: data.correct, color: "#059669" },
    { name: "Incorrect", value: data.incorrect, color: "#e11d48" },
    { name: "Unanswered", value: data.unanswered, color: "#94a3b8" },
  ].filter((d) => d.value > 0);

  const accuracyPct =
    data.totalQuestions > 0
      ? Math.round((data.correct / data.totalQuestions) * 100)
      : 0;

  return (
    <div className="space-y-3">
      <div className="relative h-[200px] w-full min-w-0">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie
              data={pieData}
              dataKey="value"
              nameKey="name"
              cx="50%"
              cy="50%"
              innerRadius="58%"
              outerRadius="82%"
              paddingAngle={2}
              strokeWidth={0}
            >
              {pieData.map((entry) => (
                <Cell key={entry.name} fill={entry.color} />
              ))}
            </Pie>
            <Tooltip
              contentStyle={TOOLTIP_CONTENT_STYLE}
              itemStyle={{ color: "#e2e8f0" }}
              formatter={(value, name) => [
                `${value} (${Math.round((Number(value ?? 0) / data.totalQuestions) * 100)}%)`,
                String(name),
              ]}
            />
          </PieChart>
        </ResponsiveContainer>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="portal-display text-2xl font-bold text-slate-900 dark:text-white tabular-nums">
            {accuracyPct}%
          </span>
          <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            MCQ Accuracy
          </span>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2 text-center">
        <div className="rounded-lg bg-emerald-50 px-2 py-2 dark:bg-emerald-950/30">
          <p className="text-sm font-bold text-emerald-700 dark:text-emerald-300 tabular-nums">
            {data.correct}
          </p>
          <p className="text-[11px] text-emerald-700/80 dark:text-emerald-400">Correct</p>
        </div>
        <div className="rounded-lg bg-rose-50 px-2 py-2 dark:bg-rose-950/30">
          <p className="text-sm font-bold text-rose-700 dark:text-rose-300 tabular-nums">
            {data.incorrect}
          </p>
          <p className="text-[11px] text-rose-700/80 dark:text-rose-400">Incorrect</p>
        </div>
        <div className="rounded-lg bg-slate-100 px-2 py-2 dark:bg-slate-800/80">
          <p className="text-sm font-bold text-slate-700 dark:text-slate-200 tabular-nums">
            {data.unanswered}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">Unanswered</p>
        </div>
      </div>
    </div>
  );
}

/**
 * CHART 6 — Examination Participation Breakdown (Recharts Donut + Status Legend)
 */
export function ParticipationBreakdownChart({
  data,
}: {
  data: ParticipationSummary;
}) {
  const total =
    data.finalized +
    data.awaitingGrading +
    data.inProgress +
    data.assignedNotAttempted;

  if (total === 0) {
    return (
      <ChartEmptyPanel
        icon={PieChartIcon}
        title="No examinations assigned yet"
        description="Participation states will populate automatically as examinations are assigned and submitted."
      />
    );
  }

  const slices = [
    { name: "Finalized", value: data.finalized, color: "#059669" },
    { name: "Awaiting Grading", value: data.awaitingGrading, color: "#d97706" },
    { name: "In Progress", value: data.inProgress, color: "#2563eb" },
    { name: "Not Attempted", value: data.assignedNotAttempted, color: "#94a3b8" },
  ];
  const visibleSlices = slices.filter((s) => s.value > 0);

  return (
    <div className="space-y-3">
      <div className="relative h-[200px] w-full min-w-0">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie
              data={visibleSlices}
              dataKey="value"
              nameKey="name"
              cx="50%"
              cy="50%"
              innerRadius="58%"
              outerRadius="82%"
              paddingAngle={2}
              strokeWidth={0}
            >
              {visibleSlices.map((entry) => (
                <Cell key={entry.name} fill={entry.color} />
              ))}
            </Pie>
            <Tooltip
              contentStyle={TOOLTIP_CONTENT_STYLE}
              itemStyle={{ color: "#e2e8f0" }}
              formatter={(value, name) => [`${value}`, String(name)]}
            />
          </PieChart>
        </ResponsiveContainer>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="portal-display text-2xl font-bold text-slate-900 dark:text-white tabular-nums">
            {total}
          </span>
          <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            Total States
          </span>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 text-xs">
        {slices.map((item) => (
          <div
            key={item.name}
            className="flex items-center justify-between rounded-lg bg-slate-50 px-2.5 py-1.5 dark:bg-slate-800/60"
          >
            <span className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300 truncate">
              <span
                className="h-2.5 w-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: item.color }}
              />
              <span className="truncate">{item.name}</span>
            </span>
            <span className="ml-1 font-bold text-slate-900 dark:text-white tabular-nums">
              {item.value}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * CHART 7 — Performance by Topic or Chapter (strictly real tags only)
 */
export function TopicPerformanceBarChart({
  available,
  items,
}: {
  available: boolean;
  items: TopicPerformanceDatum[];
}) {
  if (!available || items.length === 0) {
    return (
      <ChartEmptyPanel
        icon={Layers}
        title="Topic-level analytics unavailable"
        description="Topic-level analytics become available automatically when examinations include explicit chapter or topic tags on questions."
      />
    );
  }

  return (
    <div className="w-full min-w-0 h-[250px]">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart
          data={items.slice(0, 8)}
          layout="vertical"
          margin={{ top: 8, right: 20, left: 8, bottom: 8 }}
        >
          <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.22)" horizontal={false} />
          <XAxis
            type="number"
            domain={[0, 100]}
            tickFormatter={(v) => `${v}%`}
            tick={{ fontSize: 11, fill: "#64748b" }}
            tickLine={false}
          />
          <YAxis
            type="category"
            dataKey="topic"
            width={110}
            tick={{ fontSize: 11, fill: "#64748b" }}
            tickLine={false}
            axisLine={false}
            tickFormatter={(v: string) => (v.length > 15 ? `${v.slice(0, 14)}…` : v)}
          />
          <Tooltip
            contentStyle={TOOLTIP_CONTENT_STYLE}
            itemStyle={{ color: "#e2e8f0" }}
            formatter={(value, _name, item) => {
              const d = item?.payload as TopicPerformanceDatum | undefined;
              return [
                `${Number(value ?? 0).toFixed(1)}%${d ? ` (${d.obtained}/${d.maxPossible} marks)` : ""}`,
                "Accuracy",
              ];
            }}
          />
          <Bar dataKey="percentage" fill="#0d9488" radius={[0, 8, 8, 0]} barSize={22} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/**
 * CHART 8 — MCQ vs. Written-Response Normalized % Comparison (finalized mixed exams only)
 */
export function McqVsWrittenComparisonChart({
  data,
}: {
  data: McqVsWrittenSummary;
}) {
  if (!data.available || data.mcqPercent === null || data.writtenPercent === null) {
    return (
      <ChartEmptyPanel
        icon={GitCompare}
        title="Insufficient finalized mixed exams"
        description="This normalized comparison unlocks once at least one mixed exam (MCQs + written responses) is fully graded and finalized."
      />
    );
  }

  const chartData = [
    {
      section: "MCQ Section",
      percentage: data.mcqPercent,
      marks: `${data.mcqObtained} / ${data.mcqMax}`,
      color: "#4f46e5",
    },
    {
      section: "Written Section",
      percentage: data.writtenPercent,
      marks: `${data.writtenObtained} / ${data.writtenMax}`,
      color: "#0d9488",
    },
  ];

  return (
    <div className="space-y-3">
      <div className="w-full min-w-0 h-[210px]">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart
            data={chartData}
            margin={{ top: 14, right: 20, left: -12, bottom: 8 }}
          >
            <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.22)" vertical={false} />
            <XAxis
              dataKey="section"
              tick={{ fontSize: 12, fill: "#64748b" }}
              tickLine={false}
              axisLine={{ stroke: "rgba(148,163,184,0.3)" }}
            />
            <YAxis
              domain={[0, 100]}
              ticks={[0, 25, 50, 75, 100]}
              tickFormatter={(v) => `${v}%`}
              tick={{ fontSize: 11, fill: "#64748b" }}
              tickLine={false}
              axisLine={false}
            />
            <Tooltip
              contentStyle={TOOLTIP_CONTENT_STYLE}
              itemStyle={{ color: "#e2e8f0" }}
              formatter={(value, _name, item) => {
                const d = item?.payload as { marks?: string } | undefined;
                return [
                  `${Number(value ?? 0).toFixed(1)}%${d?.marks ? ` (${d.marks} marks)` : ""}`,
                  "Normalized Score",
                ];
              }}
            />
            <Legend wrapperStyle={{ fontSize: "11px" }} />
            <Bar
              dataKey="percentage"
              name="Normalized % of Section Marks"
              radius={[10, 10, 0, 0]}
              maxBarSize={72}
            >
              {chartData.map((entry) => (
                <Cell key={entry.section} fill={entry.color} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
      <p className="text-center text-xs text-slate-500 dark:text-slate-400">
        Calculated strictly across {data.examCount} finalized mixed{" "}
        {data.examCount === 1 ? "exam" : "exams"} (percentage of each section&apos;s maximum marks).
      </p>
    </div>
  );
}
