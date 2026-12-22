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
  Award,
  BarChart3,
  CheckCircle2,
  GitCompare,
  Info,
  Layers,
  PieChart as PieChartIcon,
  TrendingUp,
} from "lucide-react";
import { ScoreRingChart } from "@/components/teacher/score-ring";
import type {
  DistributionBucket,
  McqAnalysisSummary,
  McqVsWrittenSummary,
  ParticipationSummary,
  StudentTrendPoint,
  SubjectPerformanceDatum,
  SubjectRingSummary,
  TopicPerformanceDatum,
} from "@/lib/academic-analytics";

export { ScoreRingChart };

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = React.useState(false);

  React.useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduced(mq.matches);
    sync();
    mq.addEventListener?.("change", sync);
    return () => mq.removeEventListener?.("change", sync);
  }, []);

  return reduced;
}

function useIsDarkMode(): boolean {
  const [isDark, setIsDark] = React.useState(false);

  React.useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    const sync = () => setIsDark(root.classList.contains("dark"));
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);

  return isDark;
}

function getChartTheme(isDark: boolean) {
  return {
    gridStroke: isDark ? "rgba(255, 255, 255, 0.08)" : "rgba(148, 163, 184, 0.22)",
    axisLineStroke: isDark ? "rgba(255, 255, 255, 0.12)" : "rgba(148, 163, 184, 0.3)",
    tickFill: isDark ? "#a1a1b5" : "#64748b",
    dotFill: isDark ? "#0a0a0e" : "#ffffff",
    legendStyle: {
      fontSize: "11px",
      color: isDark ? "#d4d4d8" : "#475569",
    },
    tooltipContentStyle: {
      borderRadius: "12px",
      border: isDark
        ? "1px solid rgba(255, 255, 255, 0.15)"
        : "1px solid rgba(148, 163, 184, 0.35)",
      backgroundColor: isDark ? "#0e0e14" : "rgba(15, 23, 42, 0.96)",
      color: isDark ? "#fafafa" : "#f8fafc",
      fontSize: "12px",
      boxShadow: isDark
        ? "0 16px 36px rgba(0, 0, 0, 0.85)"
        : "0 12px 28px rgba(2, 6, 23, 0.25)",
      padding: "8px 12px",
    } satisfies React.CSSProperties,
    tooltipItemStyle: { color: isDark ? "#fafafa" : "#e2e8f0" },
    tooltipLabelStyle: {
      color: isDark ? "#a1a1b5" : "#94a3b8",
      marginBottom: 4,
      fontWeight: 600,
    },
  };
}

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
    <div className="flex min-h-[210px] flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/70 px-5 py-8 text-center dark:border-white/[0.12] dark:bg-[#0E0E14]">
      <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-white text-slate-400 shadow-xs ring-1 ring-slate-200/80 dark:bg-[#12121A] dark:text-zinc-400 dark:ring-white/[0.12]">
        <Icon className="h-5 w-5" />
      </div>
      <p className="text-sm font-semibold text-slate-800 dark:text-zinc-100">
        {title}
      </p>
      <p className="mt-1 max-w-xs text-xs leading-relaxed text-slate-500 dark:text-zinc-400">
        {description}
      </p>
    </div>
  );
}

/**
 * Compact real-data sparkline preview for the Grand Previous Record card on /student.
 * Renders nothing fabricated when < 2 finalized data points exist.
 */
export const MiniTrendSparkline = React.memo(function MiniTrendSparkline({
  values,
}: {
  values: number[];
}) {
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
});

/**
 * CHART 2 — Exam-by-Exam Performance Trend (Recharts LineChart, finalized only)
 */
export const AcademicTrendLineChart = React.memo(function AcademicTrendLineChart({
  data,
  emptyTitle = "No finalized trend data yet",
  emptyDescription = "Only finalized examination scores appear here. Pending written-response exams are excluded until grading is complete.",
}: {
  data: StudentTrendPoint[];
  emptyTitle?: string;
  emptyDescription?: string;
}) {
  const isDark = useIsDarkMode();
  const reducedMotion = usePrefersReducedMotion();
  const theme = getChartTheme(isDark);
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
          margin={{ top: 14, right: 14, left: -4, bottom: 8 }}
        >
          <CartesianGrid strokeDasharray="3 3" stroke={theme.gridStroke} vertical={false} />
          <XAxis
            dataKey="dateLabel"
            tick={{ fontSize: 11, fill: theme.tickFill }}
            tickLine={false}
            axisLine={{ stroke: theme.axisLineStroke }}
            minTickGap={16}
          />
          <YAxis
            width={44}
            domain={[0, 100]}
            ticks={[0, 25, 50, 75, 100]}
            tick={{ fontSize: 11, fill: theme.tickFill }}
            tickFormatter={(v) => `${v}%`}
            tickLine={false}
            axisLine={false}
          />
          <Tooltip
            contentStyle={theme.tooltipContentStyle}
            itemStyle={theme.tooltipItemStyle}
            labelStyle={theme.tooltipLabelStyle}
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
            stroke="#6366f1"
            strokeWidth={2.75}
            isAnimationActive={!reducedMotion}
            dot={{ r: 4.5, fill: theme.dotFill, stroke: "#6366f1", strokeWidth: 2.5 }}
            activeDot={{ r: 6.5, fill: "#6366f1", stroke: "#ffffff", strokeWidth: 2 }}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
});

/**
 * CHART 3 — Subject-Wise Performance (Recharts BarChart, normalized %)
 */
export const SubjectWiseBarChart = React.memo(function SubjectWiseBarChart({
  data,
}: {
  data: SubjectPerformanceDatum[];
}) {
  const isDark = useIsDarkMode();
  const reducedMotion = usePrefersReducedMotion();
  const theme = getChartTheme(isDark);
  if (data.length === 0) {
    return (
      <ChartEmptyPanel
        icon={BarChart3}
        title="No subject results finalized yet"
        description="Normalized subject averages appear here once examinations with finalized results are recorded."
      />
    );
  }

  const barColors = ["#6366f1", "#14b8a6", "#3b82f6", "#8b5cf6", "#10b981", "#f59e0b"];

  return (
    <div className="w-full min-w-0 h-[250px] sm:h-[270px]">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart
          data={data}
          margin={{ top: 14, right: 14, left: -4, bottom: data.length > 4 ? 18 : 8 }}
        >
          <CartesianGrid strokeDasharray="3 3" stroke={theme.gridStroke} vertical={false} />
          <XAxis
            dataKey="subject"
            tick={{ fontSize: 11, fill: theme.tickFill }}
            tickLine={false}
            axisLine={{ stroke: theme.axisLineStroke }}
            interval={0}
            angle={data.length > 5 ? -20 : 0}
            textAnchor={data.length > 5 ? "end" : "middle"}
            height={data.length > 5 ? 46 : 30}
            tickFormatter={(v: string) => (v.length > 11 ? `${v.slice(0, 10)}…` : v)}
          />
          <YAxis
            width={44}
            domain={[0, 100]}
            ticks={[0, 25, 50, 75, 100]}
            tick={{ fontSize: 11, fill: theme.tickFill }}
            tickFormatter={(v) => `${v}%`}
            tickLine={false}
            axisLine={false}
          />
          <Tooltip
            contentStyle={theme.tooltipContentStyle}
            itemStyle={theme.tooltipItemStyle}
            labelStyle={theme.tooltipLabelStyle}
            formatter={(value, _name, item) => {
              const d = item?.payload as SubjectPerformanceDatum | undefined;
              const suffix = d ? ` · ${d.finalizedCount} finalized${d.pendingCount > 0 ? `, ${d.pendingCount} pending` : ""}` : "";
              return [`${Number(value ?? 0).toFixed(1)}%${suffix}`, "Avg Finalized"];
            }}
          />
          <Bar
            dataKey="averagePercent"
            name="Average Finalized %"
            radius={[8, 8, 0, 0]}
            maxBarSize={48}
            isAnimationActive={!reducedMotion}
          >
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
});

/**
 * CHART 4 — Examination Score Distribution (Recharts Histogram)
 */
export const ScoreDistributionHistogram = React.memo(function ScoreDistributionHistogram({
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
  const theme = getChartTheme(useIsDarkMode());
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
          margin={{ top: 14, right: 12, left: -4, bottom: 8 }}
        >
          <CartesianGrid strokeDasharray="3 3" stroke={theme.gridStroke} vertical={false} />
          <XAxis
            dataKey="range"
            tick={{ fontSize: 11, fill: theme.tickFill }}
            tickLine={false}
            axisLine={{ stroke: theme.axisLineStroke }}
          />
          <YAxis
            width={36}
            allowDecimals={false}
            tick={{ fontSize: 11, fill: theme.tickFill }}
            tickLine={false}
            axisLine={false}
          />
          <Tooltip
            contentStyle={theme.tooltipContentStyle}
            itemStyle={theme.tooltipItemStyle}
            labelStyle={theme.tooltipLabelStyle}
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
});

/**
 * CHART 5 — Correct / Incorrect / Unanswered MCQ Analysis (Recharts Donut Pie)
 */
export const McqAccuracyDonutChart = React.memo(function McqAccuracyDonutChart({
  data,
}: {
  data: McqAnalysisSummary;
}) {
  const theme = getChartTheme(useIsDarkMode());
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
              contentStyle={theme.tooltipContentStyle}
              itemStyle={theme.tooltipItemStyle}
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
        <div className="rounded-lg bg-slate-100 px-2 py-2 dark:border dark:border-white/[0.10] dark:bg-[#12121A]">
          <p className="text-sm font-bold text-slate-700 dark:text-zinc-100 tabular-nums">
            {data.unanswered}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-zinc-400">Unanswered</p>
        </div>
      </div>
    </div>
  );
});

/**
 * CHART 6 — Examination Participation Breakdown (Recharts Donut + Status Legend)
 */
export const ParticipationBreakdownChart = React.memo(function ParticipationBreakdownChart({
  data,
}: {
  data: ParticipationSummary;
}) {
  const theme = getChartTheme(useIsDarkMode());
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
              contentStyle={theme.tooltipContentStyle}
              itemStyle={theme.tooltipItemStyle}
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
            className="flex items-center justify-between rounded-lg bg-slate-50 px-2.5 py-1.5 dark:border dark:border-white/[0.10] dark:bg-[#12121A]"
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
});

/**
 * CHART 7 — Performance by Topic or Chapter (strictly real tags only)
 */
export const TopicPerformanceBarChart = React.memo(function TopicPerformanceBarChart({
  available,
  items,
}: {
  available: boolean;
  items: TopicPerformanceDatum[];
}) {
  const theme = getChartTheme(useIsDarkMode());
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
          margin={{ top: 8, right: 20, left: 4, bottom: 8 }}
        >
          <CartesianGrid strokeDasharray="3 3" stroke={theme.gridStroke} horizontal={false} />
          <XAxis
            type="number"
            domain={[0, 100]}
            tickFormatter={(v) => `${v}%`}
            tick={{ fontSize: 11, fill: theme.tickFill }}
            tickLine={false}
            axisLine={{ stroke: theme.axisLineStroke }}
          />
          <YAxis
            type="category"
            dataKey="topic"
            width={88}
            tick={{ fontSize: 11, fill: theme.tickFill }}
            tickLine={false}
            axisLine={false}
            tickFormatter={(v: string) => (v.length > 12 ? `${v.slice(0, 11)}…` : v)}
          />
          <Tooltip
            contentStyle={theme.tooltipContentStyle}
            itemStyle={theme.tooltipItemStyle}
            labelStyle={theme.tooltipLabelStyle}
            formatter={(value, _name, item) => {
              const d = item?.payload as TopicPerformanceDatum | undefined;
              return [
                `${Number(value ?? 0).toFixed(1)}%${d ? ` (${d.obtained}/${d.maxPossible} marks)` : ""}`,
                "Accuracy",
              ];
            }}
          />
          <Bar dataKey="percentage" fill="#14b8a6" radius={[0, 8, 8, 0]} barSize={22} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
});

/**
 * CHART 8 — MCQ vs. Written-Response Normalized % Comparison (finalized mixed exams only)
 */
export const McqVsWrittenComparisonChart = React.memo(function McqVsWrittenComparisonChart({
  data,
}: {
  data: McqVsWrittenSummary;
}) {
  const theme = getChartTheme(useIsDarkMode());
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
      color: "#6366f1",
    },
    {
      section: "Written Section",
      percentage: data.writtenPercent,
      marks: `${data.writtenObtained} / ${data.writtenMax}`,
      color: "#14b8a6",
    },
  ];

  return (
    <div className="space-y-3">
      <div className="w-full min-w-0 h-[210px]">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart
            data={chartData}
            margin={{ top: 14, right: 20, left: -4, bottom: 8 }}
          >
            <CartesianGrid strokeDasharray="3 3" stroke={theme.gridStroke} vertical={false} />
            <XAxis
              dataKey="section"
              tick={{ fontSize: 12, fill: theme.tickFill }}
              tickLine={false}
              axisLine={{ stroke: theme.axisLineStroke }}
            />
            <YAxis
              width={44}
              domain={[0, 100]}
              ticks={[0, 25, 50, 75, 100]}
              tickFormatter={(v) => `${v}%`}
              tick={{ fontSize: 11, fill: theme.tickFill }}
              tickLine={false}
              axisLine={false}
            />
            <Tooltip
              contentStyle={theme.tooltipContentStyle}
              itemStyle={theme.tooltipItemStyle}
              labelStyle={theme.tooltipLabelStyle}
              formatter={(value, _name, item) => {
                const d = item?.payload as { marks?: string } | undefined;
                return [
                  `${Number(value ?? 0).toFixed(1)}%${d?.marks ? ` (${d.marks} marks)` : ""}`,
                  "Normalized Score",
                ];
              }}
            />
            <Legend wrapperStyle={theme.legendStyle} />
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
});

/**
 * Dynamic Subject-Wise Animated Clockwise Score Rings
 * Supports both finalized averages AND pending-only subjects ("No Finalized Results Yet"),
 * calculation tooltips, and interactive click-to-filter/inspect.
 */
export const SubjectWiseScoreRings = React.memo(function SubjectWiseScoreRings({
  rings,
  data,
  selectedSubject,
  onSelectSubject,
}: {
  rings?: SubjectRingSummary[];
  data?: SubjectPerformanceDatum[];
  selectedSubject?: string;
  onSelectSubject?: (subject: string) => void;
}) {
  const [expandedTooltipSubject, setExpandedTooltipSubject] = React.useState<string | null>(
    null
  );

  const items: SubjectRingSummary[] = React.useMemo(() => {
    if (rings && rings.length > 0) return rings;
    if (!data || data.length === 0) return [];
    return data.map((d) => ({
      subject: d.subject,
      averagePercent: d.averagePercent,
      finalizedCount: d.finalizedCount,
      pendingCount: d.pendingCount,
      inProgressCount: 0,
      assignedCount: d.finalizedCount + d.pendingCount,
      obtainedTotal: 0,
      maxTotal: 0,
      formulaText: `Average of ${d.finalizedCount} finalized exam${d.finalizedCount === 1 ? "" : "s"}`,
      examBreakdown: [],
    }));
  }, [rings, data]);

  if (items.length === 0) {
    return (
      <ChartEmptyPanel
        icon={Award}
        title="No subject results recorded yet"
        description="Dynamic subject mastery rings appear here as soon as assessments across subjects are assigned or submitted."
      />
    );
  }

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 gap-3.5 min-[420px]:grid-cols-2 md:grid-cols-3 xl:grid-cols-4">
        {items.map((item) => {
          const isFinalized = item.averagePercent !== null;
          const isSelected =
            Boolean(selectedSubject) &&
            selectedSubject !== "all" &&
            selectedSubject === item.subject;
          const tooltipOpen = expandedTooltipSubject === item.subject;
          const tone: "emerald" | "indigo" | "amber" =
            item.averagePercent === null
              ? "amber"
              : item.averagePercent >= 75
                ? "emerald"
                : item.averagePercent >= 50
                  ? "indigo"
                  : "amber";

          return (
            <div
              key={item.subject}
              className={`relative flex flex-col items-center justify-between rounded-xl border p-3.5 transition-colors ${
                isSelected
                  ? "border-indigo-500 bg-indigo-50/40 ring-2 ring-indigo-500/20 dark:border-indigo-400 dark:bg-indigo-950/30"
                  : "border-slate-200/80 bg-slate-50/60 hover:border-slate-300 dark:border-white/[0.08] dark:bg-[#101018] dark:hover:border-white/[0.18]"
              }`}
            >
              <div className="flex w-full items-center justify-between gap-2 mb-1">
                <span className="truncate text-xs font-semibold text-slate-900 dark:text-white">
                  {item.subject}
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setExpandedTooltipSubject((cur) =>
                      cur === item.subject ? null : item.subject
                    );
                  }}
                  title={item.formulaText}
                  aria-label={`Calculation formula for ${item.subject}: ${item.formulaText}`}
                  aria-expanded={tooltipOpen}
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 transition-[transform,colors] duration-150 hover:bg-slate-200/70 hover:text-slate-700 active:scale-90 dark:hover:bg-white/[0.08] dark:hover:text-white cursor-pointer touch-manipulation"
                >
                  <Info className="h-3.5 w-3.5" />
                </button>
              </div>

              {onSelectSubject ? (
                <button
                  type="button"
                  onClick={() =>
                    onSelectSubject(isSelected ? "all" : item.subject)
                  }
                  aria-pressed={isSelected}
                  className="flex w-full flex-col items-center justify-center rounded-lg py-1 transition-transform duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.97] cursor-pointer touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                >
                  <ScoreRingChart
                    percentage={item.averagePercent}
                    label={isFinalized ? "Finalized Avg" : "Pending"}
                    sublabel={
                      isFinalized
                        ? `${item.finalizedCount} finalized${item.pendingCount > 0 ? ` · ${item.pendingCount} pending` : ""}`
                        : "No Finalized Results Yet"
                    }
                    tone={tone}
                    size={124}
                    strokeWidth={11}
                  />
                </button>
              ) : (
                <div className="flex w-full flex-col items-center justify-center py-1">
                  <ScoreRingChart
                    percentage={item.averagePercent}
                    label={isFinalized ? "Finalized Avg" : "Pending"}
                    sublabel={
                      isFinalized
                        ? `${item.finalizedCount} finalized${item.pendingCount > 0 ? ` · ${item.pendingCount} pending` : ""}`
                        : "No Finalized Results Yet"
                    }
                    tone={tone}
                    size={124}
                    strokeWidth={11}
                  />
                </div>
              )}

              <div className="mt-1.5 w-full text-center">
                {isFinalized ? (
                  <p className="text-[11px] text-slate-500 tabular-nums dark:text-slate-400 truncate">
                    {item.obtainedTotal > 0 && item.maxTotal > 0
                      ? `${item.obtainedTotal}/${item.maxTotal} marks · ${item.finalizedCount} exam${item.finalizedCount === 1 ? "" : "s"}`
                      : `${item.finalizedCount} finalized exam${item.finalizedCount === 1 ? "" : "s"}`}
                  </p>
                ) : (
                  <p className="text-[11px] font-medium text-amber-700 dark:text-amber-400">
                    No Finalized Results Yet
                    {item.pendingCount > 0 ? ` · ${item.pendingCount} pending` : ""}
                  </p>
                )}
              </div>

              {tooltipOpen && (
                <div className="mt-2.5 w-full rounded-lg border border-slate-200 bg-white p-2.5 text-left text-[11px] text-slate-600 shadow-xs dark:border-white/[0.12] dark:bg-[#0A0A0E] dark:text-slate-300 space-y-1.5">
                  <p className="font-semibold text-slate-900 dark:text-white">
                    Calculation Breakdown
                  </p>
                  <p className="tabular-nums text-[10px] leading-relaxed">
                    {item.formulaText}
                  </p>
                  {item.examBreakdown.length > 0 && (
                    <ul className="space-y-1 border-t border-slate-100 pt-1.5 dark:border-white/[0.08]">
                      {item.examBreakdown.map((ex) => (
                        <li
                          key={ex.attemptId}
                          className="flex items-center justify-between gap-2 text-[10px] tabular-nums"
                        >
                          <span className="truncate">{ex.title}</span>
                          <span className="shrink-0 font-semibold text-slate-900 dark:text-white">
                            {ex.percentage}%
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {onSelectSubject && (
        <p className="text-[11px] text-slate-500 dark:text-slate-400">
          {selectedSubject && selectedSubject !== "all" ? (
            <>
              Showing history for <strong className="text-slate-800 dark:text-white">{selectedSubject}</strong>.{" "}
              <button
                type="button"
                onClick={() => onSelectSubject("all")}
                className="font-semibold text-indigo-600 hover:underline dark:text-indigo-400 cursor-pointer"
              >
                Show all subjects
              </button>
            </>
          ) : (
            "Click any subject ring to filter the examination history table, or tap the info icon to inspect the exact percentage breakdown."
          )}
        </p>
      )}
    </div>
  );
});

