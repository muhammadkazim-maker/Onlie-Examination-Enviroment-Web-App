"use client";

import * as React from "react";
import { BarChart3, CheckCircle2, PieChart, TrendingUp } from "lucide-react";

export interface TrendPoint {
  id: string;
  label: string;
  dateLabel: string;
  subject: string;
  percentage: number;
  passingPercent?: number;
}

export interface SubjectAverage {
  subject: string;
  averagePercent: number;
  finalizedCount: number;
}

export interface ScoreBreakdown {
  mcqCorrect: number;
  mcqIncorrect: number;
  unanswered: number;
  writtenAwarded: number;
  writtenMax: number;
}

export interface ParticipationCounts {
  finalized: number;
  awaitingGrading: number;
  notAttempted: number;
}

function ChartEmptyState({
  icon: Icon,
  title,
  description,
}: {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  description: string;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-4 py-10 text-center dark:border-white/[0.12] dark:bg-[#0E0E14]">
      <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-white text-slate-400 shadow-xs ring-1 ring-slate-200/80 dark:bg-[#12121A] dark:text-zinc-400 dark:ring-white/[0.12]">
        <Icon className="h-5 w-5" />
      </div>
      <p className="text-sm font-semibold text-slate-800 dark:text-zinc-100">{title}</p>
      <p className="mt-1 max-w-xs text-xs text-slate-500 dark:text-zinc-400">{description}</p>
    </div>
  );
});

/**
 * 1. Exam Performance Trend (Line Chart of finalized percentages only)
 */
export const PerformanceTrendChart = React.memo(function PerformanceTrendChart({ data }: { data: TrendPoint[] }) {
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = React.useState(560);
  const [activeId, setActiveId] = React.useState<string | null>(null);

  React.useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect.width;
      if (next && Number.isFinite(next)) {
        setContainerWidth(Math.max(250, Math.min(720, Math.round(next))));
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  if (data.length === 0) {
    return (
      <ChartEmptyState
        icon={TrendingUp}
        title="No finalized trend data yet"
        description="Only finalized examination scores are plotted here. Provisional MCQ-only scores are excluded until grading completes."
      />
    );
  }

  const isCompact = containerWidth < 420;
  const width = containerWidth;
  const height = isCompact ? 200 : 220;
  const padLeft = isCompact ? 34 : 40;
  const padRight = isCompact ? 16 : 24;
  const padTop = 22;
  const padBottom = 38;
  const innerW = Math.max(120, width - padLeft - padRight);
  const innerH = height - padTop - padBottom;

  const points = data.map((d, i) => {
    const x =
      data.length === 1
        ? padLeft + innerW / 2
        : padLeft + (i / (data.length - 1)) * innerW;
    const clamped = Math.max(0, Math.min(100, d.percentage));
    const y = padTop + (1 - clamped / 100) * innerH;
    return { ...d, x, y, index: i };
  });

  const linePath = points
    .map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(" ");

  const areaPath =
    points.length >= 2
      ? `${linePath} L ${points[points.length - 1].x.toFixed(1)} ${(padTop + innerH).toFixed(1)} L ${points[0].x.toFixed(1)} ${(padTop + innerH).toFixed(1)} Z`
      : "";

  const ticks = isCompact ? [0, 50, 100] : [0, 25, 50, 75, 100];
  const labelStride =
    points.length <= 3
      ? 1
      : isCompact
        ? Math.ceil(points.length / 3)
        : Math.ceil(points.length / 6);

  const activePoint = points.find((p) => p.id === activeId) ?? null;

  return (
    <div className="space-y-2.5" ref={containerRef}>
      <div className="relative w-full">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="h-auto w-full block"
          role="img"
          aria-label="Exam Performance Trend showing finalized exam percentages chronologically"
        >
          <defs>
            <linearGradient id="seTrendFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#4f46e5" stopOpacity="0.22" />
              <stop offset="100%" stopColor="#4f46e5" stopOpacity="0.01" />
            </linearGradient>
          </defs>

          {ticks.map((tick) => {
            const y = padTop + (1 - tick / 100) * innerH;
            return (
              <g key={tick}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={width - padRight}
                  y2={y}
                  className="stroke-slate-200 dark:stroke-white/10"
                  strokeDasharray={tick === 0 ? undefined : "4 4"}
                  strokeWidth="1"
                />
                <text
                  x={padLeft - 6}
                  y={y + 4}
                  textAnchor="end"
                  className="fill-slate-400 text-[10px] tabular-nums dark:fill-zinc-400"
                >
                  {tick}%
                </text>
              </g>
            );
          })}

          {areaPath ? <path d={areaPath} fill="url(#seTrendFill)" /> : null}
          {points.length >= 2 ? (
            <path
              d={linePath}
              fill="none"
              stroke="#4f46e5"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ) : null}

          {points.map((p) => {
            const isActive = activeId === p.id;
            const passed = p.passingPercent === undefined || p.percentage >= p.passingPercent;
            const showXLabel =
              p.index === 0 ||
              p.index === points.length - 1 ||
              p.index % labelStride === 0;
            const showValueLabel = !isCompact || isActive || points.length <= 5;
            return (
              <g
                key={p.id}
                className="cursor-pointer focus:outline-none"
                onMouseEnter={() => setActiveId(p.id)}
                onMouseLeave={() => setActiveId((cur) => (cur === p.id ? null : cur))}
                onFocus={() => setActiveId(p.id)}
                onBlur={() => setActiveId((cur) => (cur === p.id ? null : cur))}
                onClick={() => setActiveId((cur) => (cur === p.id ? null : p.id))}
                tabIndex={0}
                role="button"
                aria-label={`${p.label}: ${p.percentage.toFixed(1)}% on ${p.dateLabel}`}
              >
                <title>{`${p.label} (${p.subject}) — ${p.percentage.toFixed(1)}% finalized on ${p.dateLabel}`}</title>
                {/* Generous invisible touch hit area */}
                <circle cx={p.x} cy={p.y} r={18} fill="transparent" />
                <circle
                  cx={p.x}
                  cy={p.y}
                  r={isActive ? 7.5 : 5}
                  className="transition-all duration-150 motion-reduce:transition-none"
                  fill={passed ? "#4f46e5" : "#f43f5e"}
                  stroke="#ffffff"
                  strokeWidth="2"
                />
                {showXLabel && (
                  <text
                    x={p.x}
                    y={padTop + innerH + 18}
                    textAnchor={
                      p.index === 0 && points.length > 1
                        ? "start"
                        : p.index === points.length - 1 && points.length > 1
                          ? "end"
                          : "middle"
                    }
                    className="fill-slate-500 text-[10px] dark:fill-zinc-400"
                  >
                    {p.dateLabel}
                  </text>
                )}
                {showValueLabel && (
                  <text
                    x={p.x}
                    y={Math.max(12, p.y - 11)}
                    textAnchor="middle"
                    className="fill-slate-700 text-[10px] font-semibold tabular-nums dark:fill-zinc-200"
                  >
                    {Math.round(p.percentage)}%
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>

      <div className="flex min-h-[24px] flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
        {activePoint ? (
          <span className="font-medium text-slate-800 dark:text-slate-200 break-words">
            {activePoint.label} · {activePoint.subject} ·{" "}
            <span className="tabular-nums font-semibold text-indigo-600 dark:text-indigo-400">
              {activePoint.percentage.toFixed(1)}%
            </span>{" "}
            ({activePoint.dateLabel})
          </span>
        ) : (
          <span>Tap or hover any point for details. Finalized attempts only.</span>
        )}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <span className="h-2.5 w-2.5 rounded-full bg-indigo-600" />
            Pass / Finalized
          </span>
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <span className="h-2.5 w-2.5 rounded-full bg-rose-500" />
            Below Pass Mark
          </span>
        </div>
      </div>
    </div>
  );
});

/**
 * 2. Subject-Wise Performance (Horizontal Bar Chart of finalized averages)
 */
export const SubjectPerformanceChart = React.memo(function SubjectPerformanceChart({ data }: { data: SubjectAverage[] }) {
  if (data.length === 0) {
    return (
      <ChartEmptyState
        icon={BarChart3}
        title="No subject averages yet"
        description="Finalize at least one assessment in a subject to compare finalized averages."
      />
    );
  }

  const barColors = [
    "bg-indigo-600",
    "bg-teal-600",
    "bg-violet-600",
    "bg-blue-600",
    "bg-emerald-600",
    "bg-amber-500",
  ];

  return (
    <div className="space-y-4">
      {data.map((item, idx) => {
        const pct = Math.max(0, Math.min(100, item.averagePercent));
        const color = barColors[idx % barColors.length];
        return (
          <div key={item.subject} className="space-y-1.5">
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="truncate font-medium text-slate-800 dark:text-slate-200">
                {item.subject}
              </span>
              <span className="shrink-0 text-xs text-slate-500 tabular-nums dark:text-slate-400">
                <strong className="text-sm font-semibold text-slate-900 dark:text-white">
                  {pct.toFixed(1)}%
                </strong>{" "}
                · {item.finalizedCount} finalized
              </span>
            </div>
            <div
              className="h-3 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-[#12121A]"
              role="progressbar"
              aria-valuenow={Math.round(pct)}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label={`${item.subject} average ${pct.toFixed(1)} percent`}
            >
              <div
                className={`h-full rounded-full transition-all duration-500 ease-out motion-reduce:transition-none ${color}`}
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
});

/**
 * 3. Score Distribution (Accuracy & Written Marks Breakdown)
 */
export const ScoreDistributionChart = React.memo(function ScoreDistributionChart({ breakdown }: { breakdown: ScoreBreakdown }) {
  const mcqTotal = breakdown.mcqCorrect + breakdown.mcqIncorrect + breakdown.unanswered;
  const hasAny = mcqTotal > 0 || breakdown.writtenMax > 0;

  if (!hasAny) {
    return (
      <ChartEmptyState
        icon={CheckCircle2}
        title="No question breakdown available"
        description="Question-level accuracy appears once the student submits an exam."
      />
    );
  }

  const rows = [
    {
      label: "Correct MCQs",
      value: breakdown.mcqCorrect,
      total: Math.max(1, mcqTotal),
      display: mcqTotal > 0 ? `${breakdown.mcqCorrect} / ${mcqTotal}` : "0",
      barClass: "bg-emerald-600",
      dotClass: "bg-emerald-600",
    },
    {
      label: "Incorrect MCQs",
      value: breakdown.mcqIncorrect,
      total: Math.max(1, mcqTotal),
      display: mcqTotal > 0 ? `${breakdown.mcqIncorrect} / ${mcqTotal}` : "0",
      barClass: "bg-rose-500",
      dotClass: "bg-rose-500",
    },
    {
      label: "Unanswered MCQs",
      value: breakdown.unanswered,
      total: Math.max(1, mcqTotal),
      display: mcqTotal > 0 ? `${breakdown.unanswered} / ${mcqTotal}` : "0",
      barClass: "bg-slate-400 dark:bg-slate-500",
      dotClass: "bg-slate-400 dark:bg-slate-500",
    },
  ];

  const writtenPct =
    breakdown.writtenMax > 0
      ? Math.max(0, Math.min(100, (breakdown.writtenAwarded / breakdown.writtenMax) * 100))
      : 0;

  return (
    <div className="space-y-4">
      {mcqTotal > 0 ? (
        <div className="flex h-4 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-[#12121A]">
          {breakdown.mcqCorrect > 0 ? (
            <div
              className="h-full bg-emerald-600 transition-all duration-500 motion-reduce:transition-none"
              style={{ width: `${(breakdown.mcqCorrect / mcqTotal) * 100}%` }}
              title={`Correct MCQs: ${breakdown.mcqCorrect}`}
            />
          ) : null}
          {breakdown.mcqIncorrect > 0 ? (
            <div
              className="h-full bg-rose-500 transition-all duration-500 motion-reduce:transition-none"
              style={{ width: `${(breakdown.mcqIncorrect / mcqTotal) * 100}%` }}
              title={`Incorrect MCQs: ${breakdown.mcqIncorrect}`}
            />
          ) : null}
          {breakdown.unanswered > 0 ? (
            <div
              className="h-full bg-slate-400 transition-all duration-500 motion-reduce:transition-none dark:bg-slate-500"
              style={{ width: `${(breakdown.unanswered / mcqTotal) * 100}%` }}
              title={`Unanswered MCQs: ${breakdown.unanswered}`}
            />
          ) : null}
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {rows.map((r) => (
          <div
            key={r.label}
            className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3 dark:border-white/[0.10] dark:bg-[#12121A]"
          >
            <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-zinc-400">
              <span className={`h-2 w-2 rounded-full ${r.dotClass}`} />
              {r.label}
            </div>
            <p className="mt-1 text-lg font-bold text-slate-900 tabular-nums dark:text-zinc-50">
              {r.display}
            </p>
          </div>
        ))}
      </div>

      {breakdown.writtenMax > 0 ? (
        <div className="rounded-xl border border-slate-200/80 bg-indigo-50/40 p-3.5 dark:border-indigo-500/20 dark:bg-indigo-950/20">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-sm">
            <span className="font-medium text-slate-800 dark:text-slate-200">
              Written Marks Awarded (Graded)
            </span>
            <span className="font-bold text-indigo-700 tabular-nums dark:text-indigo-300 shrink-0">
              {breakdown.writtenAwarded.toFixed(1)} / {breakdown.writtenMax.toFixed(1)} (
              {writtenPct.toFixed(0)}%)
            </span>
          </div>
          <div className="mt-2 h-2.5 w-full overflow-hidden rounded-full bg-indigo-100 dark:bg-indigo-950/60">
            <div
              className="h-full rounded-full bg-indigo-600 transition-all duration-500 motion-reduce:transition-none"
              style={{ width: `${writtenPct}%` }}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
});

/**
 * 4. Exam Participation (SVG Donut Chart)
 */
export const ExamParticipationChart = React.memo(function ExamParticipationChart({ counts }: { counts: ParticipationCounts }) {
  const total = counts.finalized + counts.awaitingGrading + counts.notAttempted;

  if (total === 0) {
    return (
      <ChartEmptyState
        icon={PieChart}
        title="No assigned exams yet"
        description="Assign this student or their class to an exam to track participation here."
      />
    );
  }

  const size = 160;
  const stroke = 18;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;

  const segments = [
    { key: "finalized", label: "Finalized", value: counts.finalized, color: "#059669" },
    { key: "awaiting", label: "Awaiting Grading", value: counts.awaitingGrading, color: "#d97706" },
    { key: "pending", label: "Not Attempted", value: counts.notAttempted, color: "#cbd5e1" },
  ];

  let offset = 0;

  return (
    <div className="flex flex-col items-center gap-5 sm:flex-row sm:items-center sm:justify-between">
      <div className="relative aspect-square w-full max-w-[160px] shrink-0">
        <svg
          viewBox={`0 0 ${size} ${size}`}
          className="h-full w-full -rotate-90"
          role="img"
          aria-label={`Exam participation: ${counts.finalized} finalized, ${counts.awaitingGrading} awaiting grading, ${counts.notAttempted} not attempted`}
        >
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            className="stroke-slate-100 dark:stroke-white/10"
            strokeWidth={stroke}
          />
          {segments.map((seg) => {
            if (seg.value <= 0) return null;
            const dash = (seg.value / total) * circumference;
            const currentOffset = offset;
            offset += dash;
            return (
              <circle
                key={seg.key}
                cx={size / 2}
                cy={size / 2}
                r={radius}
                fill="none"
                stroke={seg.color}
                strokeWidth={stroke}
                strokeDasharray={`${dash} ${circumference}`}
                strokeDashoffset={-currentOffset}
                className="transition-all duration-500 motion-reduce:transition-none"
              >
                <title>{`${seg.label}: ${seg.value} (${Math.round((seg.value / total) * 100)}%)`}</title>
              </circle>
            );
          })}
        </svg>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="text-2xl font-bold text-slate-900 tabular-nums dark:text-white">
            {total}
          </span>
          <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            Assigned
          </span>
        </div>
      </div>

      <div className="w-full space-y-2.5">
        {segments.map((seg) => {
          const pct = total > 0 ? Math.round((seg.value / total) * 100) : 0;
          return (
            <div
              key={seg.key}
              className="flex items-center justify-between gap-3 rounded-lg border border-slate-200/70 bg-slate-50/70 px-3 py-2 text-sm dark:border-white/[0.10] dark:bg-[#12121A]"
            >
              <span className="flex items-center gap-2 text-slate-700 dark:text-zinc-300">
                <span
                  className="h-2.5 w-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: seg.color }}
                />
                {seg.label}
              </span>
              <span className="font-semibold text-slate-900 tabular-nums dark:text-zinc-50">
                {seg.value}{" "}
                <span className="text-xs font-normal text-slate-500 dark:text-zinc-400">
                  ({pct}%)
                </span>
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
