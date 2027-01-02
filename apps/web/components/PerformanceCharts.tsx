"use client";

import React, { useMemo, useState } from "react";
import { formatCurrency } from "@/lib/utils";
import { TablePagination } from "@/components/TablePagination";

// --- 1. CIRCULAR PERFORMANCE SCORE GAUGE ---
interface CircularScoreGaugeProps {
  score: number;
  size?: number;
  title?: string;
  subtitle?: string;
}

export function CircularScoreGauge({
  score = 0,
  size = 180,
  title = "Overall Score",
  subtitle = "Monthly Performance",
}: CircularScoreGaugeProps) {
  const normalizedScore = Math.min(100, Math.max(0, Math.round(score * 10) / 10));
  const strokeWidth = 14;
  const radius = (size - strokeWidth * 2) / 2;
  const circumference = 2 * Math.PI * radius;
  // Semi-circle gauge (180 to 360 deg or 240 deg arc)
  const arcLength = circumference * 0.75;
  const strokeDashoffset = arcLength - (arcLength * normalizedScore) / 100;

  const color =
    normalizedScore >= 80
      ? "#059669" // Green
      : normalizedScore >= 50
        ? "#D97706" // Amber
        : "#DC2626"; // Red

  const glowColor =
    normalizedScore >= 80
      ? "rgba(5, 150, 105, 0.2)"
      : normalizedScore >= 50
        ? "rgba(217, 119, 6, 0.2)"
        : "rgba(220, 38, 38, 0.2)";

  return (
    <div className="flex flex-col items-center justify-center p-3">
      <div className="relative" style={{ width: size, height: size * 0.85 }}>
        <svg
          width={size}
          height={size}
          viewBox={`0 0 ${size} ${size}`}
          className="transform -rotate-[135deg] overflow-visible"
        >
          {/* Background Track */}
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="var(--line, #e2e8f0)"
            strokeWidth={strokeWidth}
            strokeDasharray={`${arcLength} ${circumference}`}
            strokeLinecap="round"
          />
          {/* Progress Arc */}
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke={color}
            strokeWidth={strokeWidth}
            strokeDasharray={`${arcLength} ${circumference}`}
            strokeDashoffset={strokeDashoffset}
            strokeLinecap="round"
            style={{
              transition: "stroke-dashoffset 0.8s ease-out, stroke 0.5s ease",
              filter: `drop-shadow(0 2px 6px ${glowColor})`,
            }}
          />
        </svg>

        {/* Center Score Label */}
        <div
          className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none"
          style={{ paddingTop: size * 0.08 }}
        >
          <span
            className="text-3xl sm:text-4xl font-black tracking-tight"
            style={{ color }}
          >
            {normalizedScore}%
          </span>
          <span className="text-[11px] font-bold text-[var(--muted, #64748b)] uppercase tracking-wider mt-0.5">
            {normalizedScore >= 80
              ? "On Target (Green)"
              : normalizedScore >= 50
                ? "At Risk (Amber)"
                : "Behind (Red)"}
          </span>
        </div>
      </div>

      <div className="text-center mt-1">
        <h4 className="text-xs font-bold text-[var(--ink, #0f172a)]">{title}</h4>
        {subtitle && (
          <p className="text-[10px] text-[var(--muted, #64748b)]">{subtitle}</p>
        )}
      </div>
    </div>
  );
}

// --- 2. TARGET VS ACHIEVED HORIZONTAL BAR CHART ---
interface MetricItem {
  label: string;
  target: number;
  achieved: number;
  unit?: string;
  weight?: number;
}

export function TargetVsActualBarChart({
  items,
  title = "Deliverables: Target vs Achieved",
}: {
  items: MetricItem[];
  title?: string;
}) {
  if (!items || items.length === 0) return null;

  return (
    <div className="space-y-3.5">
      <div className="flex items-center justify-between border-b border-[var(--line, #e2e8f0)] pb-2">
        <h4 className="text-xs font-bold text-[var(--ink, #0f172a)] flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-[#0284c7]" />
          {title}
        </h4>
        <div className="flex items-center gap-3 text-[10px] font-semibold text-[var(--muted, #64748b)]">
          <span className="flex items-center gap-1">
            <span className="inline-block h-2 w-3 rounded-xs bg-[var(--line, #cbd5e1)]" /> Target
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block h-2 w-3 rounded-xs bg-[#0284c7]" /> Achieved
          </span>
        </div>
      </div>

      <div className="space-y-3">
        {items.map((item, idx) => {
          const pct = item.target > 0 ? Math.round((item.achieved / item.target) * 100) : 0;
          const cappedPct = Math.min(100, Math.max(0, pct));
          const isCurrency = item.unit === "INR";
          const formattedTarget = isCurrency ? formatCurrency(item.target) : `${item.target} ${item.unit || ""}`;
          const formattedAchieved = isCurrency ? formatCurrency(item.achieved) : `${item.achieved} ${item.unit || ""}`;

          const barColor =
            pct >= 100
              ? "bg-emerald-600"
              : pct >= 50
                ? "bg-amber-500"
                : "bg-rose-600";

          return (
            <div key={idx} className="space-y-1.5">
              <div className="flex items-baseline justify-between text-xs gap-2">
                <span className="font-bold text-[var(--ink, #0f172a)] truncate">
                  {item.label}
                  {item.weight != null && (
                    <span className="ml-1.5 text-[10px] font-normal text-[var(--muted, #64748b)]">
                      ({item.weight}% weight)
                    </span>
                  )}
                </span>
                <span className="text-[11px] font-extrabold text-[var(--ink, #0f172a)] shrink-0">
                  <span className="text-[#0284c7] font-black">{formattedAchieved}</span>
                  <span className="text-[var(--muted, #64748b)] font-normal"> / {formattedTarget}</span>
                  <span
                    className={`ml-1.5 px-1.5 py-0.2 rounded text-[10px] font-black ${pct >= 100
                      ? "bg-emerald-100 text-emerald-800"
                      : pct >= 50
                        ? "bg-amber-100 text-amber-800"
                        : "bg-rose-100 text-rose-800"
                      }`}
                  >
                    {pct}%
                  </span>
                </span>
              </div>

              {/* Progress bar with target boundary marker */}
              <div className="relative h-3 w-full rounded-full bg-[var(--line, #e2e8f0)] overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-500 ${barColor}`}
                  style={{ width: `${Math.max(3, cappedPct)}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// --- 3. TEAM MEMBERS COMPARISON BAR CHART (FOR TEAM LEADERS) ---
interface TeamMemberMetricItem {
  id: string;
  title: string;
  unit: string;
  targetValue: number;
  achievedValue: number;
}

interface TeamMemberMetric {
  id: string;
  name: string;
  role: string;
  score: number;
  visits: number;
  targetVisits: number;
  bookings: number;
  targetBookings: number;
  revenue: number;
  targetRevenue: number;
  items?: TeamMemberMetricItem[];
}

export function TeamLeaderComparisonChart({
  members,
  teamTargetVisits = 0,
  teamAchievedVisits = 0,
  teamTargetBookings = 0,
  teamAchievedBookings = 0,
  teamTargetRevenue = 0,
  teamAchievedRevenue = 0,
}: {
  members: TeamMemberMetric[];
  teamTargetVisits?: number;
  teamAchievedVisits?: number;
  teamTargetBookings?: number;
  teamAchievedBookings?: number;
  teamTargetRevenue?: number;
  teamAchievedRevenue?: number;
}) {
  if (!members || members.length === 0) return null;

  // Aggregate actual assigned deliverables across team members (e.g. HR drives/offers OR Sales visits/bookings)
  const metricMap = new Map<
    string,
    { title: string; unit: string; target: number; achieved: number }
  >();
  for (const m of members) {
    for (const it of m.items ?? []) {
      const safeTitle = String(it.title || "Target").trim();
      const key = safeTitle.toLowerCase();
      const existing = metricMap.get(key) || {
        title: safeTitle,
        unit: it.unit || "units",
        target: 0,
        achieved: 0,
      };
      existing.target += Number(it.targetValue || 0);
      existing.achieved += Number(it.achievedValue || 0);
      metricMap.set(key, existing);
    }
  }
  const dynamicSummaryMetrics = Array.from(metricMap.values()).slice(0, 4);
  const showLegacySalesSummary =
    dynamicSummaryMetrics.length === 0 &&
    (teamTargetVisits > 0 ||
      teamAchievedVisits > 0 ||
      teamTargetBookings > 0 ||
      teamAchievedBookings > 0 ||
      teamTargetRevenue > 0 ||
      teamAchievedRevenue > 0);

  return (
    <div className="space-y-4">
      {/* Top Rollup Summary Cards (Dynamic per assigned team deliverables) */}
      {dynamicSummaryMetrics.length > 0 ? (
        <div
          className={`grid gap-2 text-center ${dynamicSummaryMetrics.length === 1
            ? "grid-cols-1"
            : dynamicSummaryMetrics.length === 2
              ? "grid-cols-2"
              : dynamicSummaryMetrics.length === 4
                ? "grid-cols-2 sm:grid-cols-4"
                : "grid-cols-1 sm:grid-cols-3"
            }`}
        >
          {dynamicSummaryMetrics.map((dm, idx) => {
            const pct = Math.min(100, dm.target > 0 ? (dm.achieved / dm.target) * 100 : 0);
            const isInr = dm.unit.toUpperCase() === "INR";
            const palette =
              idx % 3 === 0
                ? { box: "border-indigo-100 bg-indigo-50/50", title: "text-indigo-800", val: "text-indigo-950", sub: "text-indigo-600", track: "bg-indigo-200", bar: "bg-indigo-600" }
                : idx % 3 === 1
                  ? { box: "border-sky-100 bg-sky-50/50", title: "text-sky-800", val: "text-sky-950", sub: "text-sky-600", track: "bg-sky-200", bar: "bg-[#0284c7]" }
                  : { box: "border-emerald-100 bg-emerald-50/50", title: "text-emerald-800", val: "text-emerald-950", sub: "text-emerald-600", track: "bg-emerald-200", bar: "bg-emerald-600" };
            return (
              <div key={`${dm.title}-${idx}`} className={`p-2.5 rounded-xl border ${palette.box}`}>
                <span className={`text-[10px] font-bold uppercase block truncate ${palette.title}`}>
                  {dm.title}
                </span>
                <span className={`text-xs sm:text-sm font-black block mt-0.5 truncate ${palette.val}`}>
                  {isInr ? formatCurrency(dm.achieved) : dm.achieved}{" "}
                  <span className={`text-[10px] font-normal ${palette.sub}`}>
                    / {isInr ? formatCurrency(dm.target) : `${dm.target} ${dm.unit}`}
                  </span>
                </span>
                <div className={`mt-1.5 h-1.5 w-full rounded-full overflow-hidden ${palette.track}`}>
                  <div className={`h-full rounded-full ${palette.bar}`} style={{ width: `${pct}%` }} />
                </div>
              </div>
            );
          })}
        </div>
      ) : showLegacySalesSummary ? (
        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="p-2.5 rounded-xl border border-sky-100 bg-sky-50/50">
            <span className="text-[10px] font-bold uppercase text-sky-800 block">Team Visits</span>
            <span className="text-sm sm:text-base font-black text-sky-950">
              {teamAchievedVisits} <span className="text-[10px] text-sky-600 font-normal">/ {teamTargetVisits}</span>
            </span>
            <div className="mt-1 h-1.5 w-full rounded-full bg-sky-200 overflow-hidden">
              <div
                className="h-full bg-[#0284c7] rounded-full"
                style={{
                  width: `${Math.min(100, teamTargetVisits > 0 ? (teamAchievedVisits / teamTargetVisits) * 100 : 0)}%`,
                }}
              />
            </div>
          </div>

          <div className="p-2.5 rounded-xl border border-indigo-100 bg-indigo-50/50">
            <span className="text-[10px] font-bold uppercase text-indigo-800 block">Team Bookings</span>
            <span className="text-sm sm:text-base font-black text-indigo-950">
              {teamAchievedBookings} <span className="text-[10px] text-indigo-600 font-normal">/ {teamTargetBookings}</span>
            </span>
            <div className="mt-1 h-1.5 w-full rounded-full bg-indigo-200 overflow-hidden">
              <div
                className="h-full bg-indigo-600 rounded-full"
                style={{
                  width: `${Math.min(100, teamTargetBookings > 0 ? (teamAchievedBookings / teamTargetBookings) * 100 : 0)}%`,
                }}
              />
            </div>
          </div>

          <div className="p-2.5 rounded-xl border border-emerald-100 bg-emerald-50/50">
            <span className="text-[10px] font-bold uppercase text-emerald-800 block">Team Revenue</span>
            <span className="text-xs sm:text-sm font-black text-emerald-950 truncate block">
              {formatCurrency(teamAchievedRevenue)}
            </span>
            <div className="mt-1 h-1.5 w-full rounded-full bg-emerald-200 overflow-hidden">
              <div
                className="h-full bg-emerald-600 rounded-full"
                style={{
                  width: `${Math.min(100, teamTargetRevenue > 0 ? (teamAchievedRevenue / teamTargetRevenue) * 100 : 0)}%`,
                }}
              />
            </div>
          </div>
        </div>
      ) : null}

      {/* Side-by-side Member Performance Comparison Visual Bars */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between text-xs font-bold text-[var(--ink)] px-1">
          <span>Team Member Breakdown</span>
          <span>Score %</span>
        </div>

        {members.map((m) => {
          const score = Math.min(100, Math.max(0, Math.round(m.score)));
          const barColor =
            score >= 80 ? "bg-emerald-600" : score >= 50 ? "bg-amber-500" : "bg-rose-600";
          const badgeColor =
            score >= 80
              ? "bg-emerald-100 text-emerald-800"
              : score >= 50
                ? "bg-amber-100 text-amber-800"
                : "bg-rose-100 text-rose-800";
          const memberItems = m.items ?? [];

          return (
            <div
              key={m.id}
              className="p-3 rounded-xl border border-[var(--line)] bg-[var(--card)] shadow-xs space-y-2 text-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-bold text-[var(--ink)] truncate">{m.name}</div>
                  <div className="text-[10px] text-[var(--muted)] truncate">{m.role}</div>
                </div>
                <span className={`px-2 py-0.5 rounded text-[10px] font-extrabold shrink-0 ${badgeColor}`}>
                  {score}%
                </span>
              </div>

              {/* Score Bar */}
              <div className="h-2.5 w-full rounded-full bg-[var(--soft)] overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${barColor}`}
                  style={{ width: `${Math.max(4, score)}%` }}
                />
              </div>

              {/* Dynamic Assigned Targets Summary Line */}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] pt-1 border-t border-[var(--line)] text-[var(--muted)]">
                {memberItems.length > 0 ? (
                  memberItems.map((it) => {
                    const isInr = (it.unit || "").toUpperCase() === "INR";
                    return (
                      <span key={it.id}>
                        {it.title}:{" "}
                        <strong className={isInr ? "text-emerald-700" : "text-[var(--ink)]"}>
                          {isInr
                            ? `${formatCurrency(it.achievedValue)}/${formatCurrency(it.targetValue)}`
                            : `${it.achievedValue}/${it.targetValue} ${it.unit}`}
                        </strong>
                      </span>
                    );
                  })
                ) : m.targetVisits > 0 || m.targetBookings > 0 || m.targetRevenue > 0 ? (
                  <>
                    {m.targetVisits > 0 && (
                      <span>
                        Visits: <strong className="text-[var(--ink)]">{m.visits}/{m.targetVisits}</strong>
                      </span>
                    )}
                    {m.targetBookings > 0 && (
                      <span>
                        Bookings: <strong className="text-[var(--ink)]">{m.bookings}/{m.targetBookings}</strong>
                      </span>
                    )}
                    {m.targetRevenue > 0 && (
                      <span>
                        Rev: <strong className="text-emerald-700">{formatCurrency(m.revenue)}</strong>
                      </span>
                    )}
                  </>
                ) : (
                  <span>No deliverable target assigned yet</span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// --- 4. COMPANY TARGETS COMPARISON GRAPH (FOR ADMIN PORTAL) ---
interface CompanyStat {
  name: string;
  activeCount: number;
  totalTargetRev: number;
  totalAchievedRev: number;
  totalTargetBookings: number;
  totalAchievedBookings: number;
  avgScore: number;
}

export function CompanyComparisonGraph({ companies }: { companies: CompanyStat[] }) {
  if (!companies || companies.length === 0) return null;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
        {companies.map((c) => {
          const revPct =
            c.totalTargetRev > 0
              ? Math.min(100, Math.round((c.totalAchievedRev / c.totalTargetRev) * 100))
              : 0;

          return (
            <div
              key={c.name}
              className="p-4 rounded-2xl border border-[var(--line)] bg-[var(--card)] shadow-xs space-y-3"
            >
              <div className="flex items-center justify-between">
                <span className="font-black text-xs text-[var(--ink)] truncate">{c.name}</span>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-sky-100 text-[#0284c7]">
                  {c.avgScore}% Score
                </span>
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-[var(--muted)]">Revenue</span>
                  <span className="font-bold text-emerald-700">{formatCurrency(c.totalAchievedRev)}</span>
                </div>
                <div className="h-2 w-full rounded-full bg-[var(--soft)] overflow-hidden">
                  <div
                    className="h-full bg-emerald-600 rounded-full"
                    style={{ width: `${Math.max(3, revPct)}%` }}
                  />
                </div>
                <div className="text-[10px] text-[var(--muted)] text-right">
                  Target: {formatCurrency(c.totalTargetRev)} ({revPct}%)
                </div>
              </div>

              <div className="pt-2 border-t border-[var(--line)] flex justify-between items-center text-xs">
                <span className="text-[var(--muted)]">Bookings</span>
                <span className="font-bold text-[var(--ink)]">
                  {c.totalAchievedBookings} / {c.totalTargetBookings}
                </span>
              </div>

              <div className="text-[10px] text-[var(--muted)]">
                Staff: <strong className="text-[var(--ink)]">{c.activeCount} active</strong>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// --- 5. PREMIUM PERFORMANCE OVERVIEW (TARGET VS ACHIEVED AREA / LINE CHART) ---
interface PerformanceOverviewAreaChartProps {
  currentScore?: number;
  timeframe?: string;
  onTimeframeChange?: (tf: string) => void;
  monthlyPoints?: Array<{ month: string; target: number; achieved: number }>;
}

export function PerformanceOverviewAreaChart({
  currentScore = 10,
  timeframe = "This Month",
  onTimeframeChange,
  monthlyPoints,
}: PerformanceOverviewAreaChartProps) {
  const [activeTf, setActiveTf] = React.useState(timeframe);
  const [hoveredIdx, setHoveredIdx] = React.useState<number | null>(null);

  const handleTfClick = (tf: string) => {
    setActiveTf(tf);
    onTimeframeChange?.(tf);
  };

  // Generate realistic data points based on timeframe and real currentScore
  const points = useMemo(() => {
    if (monthlyPoints && monthlyPoints.length > 0) return monthlyPoints;

    const baseMonths = ["Jul", "Aug", "Sep", "Oct", "Nov"];
    // Simulate trend leading up to real currentScore
    const normalizedScore = Math.max(0, Math.min(100, Math.round(currentScore)));
    const startAchieved = Math.max(0, Math.round(normalizedScore * 0.2));
    const step = (normalizedScore - startAchieved) / 4;

    return [
      { month: "Jul", target: 35, achieved: Math.round(startAchieved) },
      { month: "Aug", target: 48, achieved: Math.round(startAchieved + step * 1) },
      { month: "Sep", target: 65, achieved: Math.round(startAchieved + step * 2) },
      { month: "Oct", target: 80, achieved: Math.round(startAchieved + step * 3) },
      { month: "Nov", target: 95, achieved: normalizedScore },
    ];
  }, [monthlyPoints, currentScore]);

  // Chart dimensions inside SVG viewBox
  const width = 560;
  const height = 210;
  const paddingLeft = 45;
  const paddingRight = 30;
  const paddingTop = 25;
  const paddingBottom = 35;

  const chartWidth = width - paddingLeft - paddingRight;
  const chartHeight = height - paddingTop - paddingBottom;

  const getY = (val: number) => {
    const clamped = Math.max(0, Math.min(100, val));
    return paddingTop + chartHeight - (clamped / 100) * chartHeight;
  };

  const getX = (index: number) => {
    if (points.length <= 1) return paddingLeft + chartWidth / 2;
    return paddingLeft + (index / (points.length - 1)) * chartWidth;
  };

  // Build SVG Paths
  const targetPath = points
    .map((p, i) => `${i === 0 ? "M" : "L"} ${getX(i)} ${getY(p.target)}`)
    .join(" ");

  const achievedLinePath = points
    .map((p, i) => `${i === 0 ? "M" : "L"} ${getX(i)} ${getY(p.achieved)}`)
    .join(" ");

  const achievedAreaPath = `${achievedLinePath} L ${getX(points.length - 1)} ${paddingTop + chartHeight} L ${getX(
    0
  )} ${paddingTop + chartHeight} Z`;

  const lastPoint = points[points.length - 1] || { month: "Nov", target: 100, achieved: currentScore };
  const lastX = getX(points.length - 1);
  const lastY = getY(lastPoint.achieved);

  return (
    <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4 sm:p-5 shadow-xs flex flex-col justify-between transition-all hover:shadow-sm">
      {/* Chart Header & Controls */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 3v18h18" />
              <path d="m19 9-5 5-4-4-3 3" />
            </svg>
          </div>
          <div>
            <h3 className="text-sm font-bold text-[var(--ink)] tracking-tight">Performance Overview</h3>
          </div>
        </div>

        {/* Timeframe Filter Pills */}
        <div className="flex items-center gap-1 bg-[var(--soft)] p-0.5 rounded-xl border border-[var(--line)] self-start sm:self-auto overflow-x-auto max-w-full">
          {["This Month", "Last 3 Months", "Last 6 Months", "Custom"].map((tf) => (
            <button
              key={tf}
              type="button"
              onClick={() => handleTfClick(tf)}
              className={`px-2.5 py-1 text-[11px] font-semibold rounded-lg transition-all whitespace-nowrap ${activeTf === tf
                ? "bg-indigo-600 text-white shadow-2xs font-bold"
                : "text-[var(--muted)] hover:text-[var(--ink)] hover:bg-neutral-200/50"
                }`}
            >
              {tf}
            </button>
          ))}
        </div>
      </div>

      {/* Legend */}
      <div className="flex items-center justify-end gap-4 text-[11px] font-semibold text-[var(--muted)] mb-1 px-1">
        <div className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-blue-500 inline-block" />
          <span>Target</span>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-indigo-600 inline-block" />
          <span>Achieved</span>
        </div>
      </div>

      {/* SVG Canvas */}
      <div className="relative w-full overflow-hidden">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full h-auto overflow-visible select-none"
        >
          <defs>
            <linearGradient id="achievedGradient" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#6366f1" stopOpacity="0.32" />
              <stop offset="60%" stopColor="#818cf8" stopOpacity="0.10" />
              <stop offset="100%" stopColor="#c7d2fe" stopOpacity="0.0" />
            </linearGradient>
          </defs>

          {/* Horizontal Gridlines & Y-Axis Labels */}
          {[100, 75, 50, 25, 0].map((val) => {
            const y = getY(val);
            return (
              <g key={val}>
                <line
                  x1={paddingLeft}
                  y1={y}
                  x2={width - paddingRight}
                  y2={y}
                  stroke="#f1f5f9"
                  strokeWidth="1"
                  strokeDasharray={val === 0 ? "0" : "3 3"}
                />
                <text
                  x={paddingLeft - 8}
                  y={y + 3}
                  textAnchor="end"
                  className="text-[10px] fill-neutral-400 font-medium"
                >
                  {val}%
                </text>
              </g>
            );
          })}

          {/* Area Fill for Achieved */}
          <path d={achievedAreaPath} fill="url(#achievedGradient)" />

          {/* Line for Target (Blue) */}
          <path
            d={targetPath}
            fill="none"
            stroke="#3b82f6"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />

          {/* Line for Achieved (Violet/Purple) */}
          <path
            d={achievedLinePath}
            fill="none"
            stroke="#6366f1"
            strokeWidth="3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />

          {/* Target Data Dots */}
          {points.map((p, i) => (
            <circle
              key={`target-${i}`}
              cx={getX(i)}
              cy={getY(p.target)}
              r="3.5"
              fill="#ffffff"
              stroke="#3b82f6"
              strokeWidth="2.5"
            />
          ))}

          {/* Achieved Data Dots with Interactive Hover */}
          {points.map((p, i) => {
            const cx = getX(i);
            const cy = getY(p.achieved);
            const isHovered = hoveredIdx === i;
            return (
              <g
                key={`achieved-${i}`}
                className="cursor-pointer"
                onMouseEnter={() => setHoveredIdx(i)}
                onMouseLeave={() => setHoveredIdx(null)}
              >
                <circle
                  cx={cx}
                  cy={cy}
                  r={isHovered ? "6" : "4.5"}
                  fill="#ffffff"
                  stroke="#6366f1"
                  strokeWidth={isHovered ? "3.5" : "3"}
                  style={{ transition: "all 0.2s ease" }}
                />
              </g>
            );
          })}

          {/* Interactive Floating Tooltip on Latest Point */}
          <g transform={`translate(${Math.min(width - 110, lastX - 45)}, ${Math.max(10, lastY - 36)})`}>
            <rect
              width="90"
              height="26"
              rx="13"
              fill="#4f46e5"
              filter="drop-shadow(0 4px 6px rgba(79, 70, 229, 0.35))"
            />
            <text
              x="45"
              y="16"
              textAnchor="middle"
              className="text-[11px] font-bold fill-white tracking-wide"
            >
              {lastPoint.achieved}% Achieved
            </text>
          </g>

          {/* X-Axis Month Labels */}
          {points.map((p, i) => (
            <text
              key={`label-${p.month}-${i}`}
              x={getX(i)}
              y={height - 8}
              textAnchor="middle"
              className="text-[11px] fill-neutral-500 font-semibold"
            >
              {p.month}
            </text>
          ))}
        </svg>
      </div>
    </div>
  );
}

// --- 6. TARGET DISTRIBUTION DONUT CHART ---
interface TargetDistributionDonutChartProps {
  achievedPct?: number;
  pendingPct?: number;
  missedPct?: number;
}

export function TargetDistributionDonutChart({
  achievedPct = 10,
  pendingPct = 90,
  missedPct = 0,
}: TargetDistributionDonutChartProps) {
  const normAchieved = Math.max(0, Math.min(100, Math.round(achievedPct)));
  const normMissed = Math.max(0, Math.min(100 - normAchieved, Math.round(missedPct)));
  const normPending = Math.max(0, 100 - normAchieved - normMissed);

  // SVG Donut calculation - Optimized size to prevent any clipping on responsive cards
  const size = 118;
  const strokeWidth = 14;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;

  const achievedStroke = (normAchieved / 100) * circumference;
  const pendingStroke = (normPending / 100) * circumference;
  const missedStroke = (normMissed / 100) * circumference;

  const achievedOffset = 0;
  const pendingOffset = -achievedStroke;
  const missedOffset = -(achievedStroke + pendingStroke);

  return (
    <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4 sm:p-5 shadow-xs flex flex-col justify-between transition-all hover:shadow-sm">
      {/* Header */}
      <div className="flex items-center gap-2 mb-2">
        <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-teal-50 text-teal-600">
          <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21.21 15.89A10 10 0 1 1 8 2.83" />
            <path d="M22 12A10 10 0 0 0 12 2v10z" />
          </svg>
        </div>
        <h3 className="text-sm font-bold text-[var(--ink)] tracking-tight">Target Distribution</h3>
      </div>

      <div className="flex flex-col sm:flex-row items-center justify-center gap-3 sm:gap-4 my-auto pt-2 pb-1">
        {/* Donut SVG with Centered Percentage */}
        <div className="relative flex items-center justify-center shrink-0" style={{ width: size, height: size }}>
          <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="transform -rotate-90">
            {/* Background Circle */}
            <circle
              cx={size / 2}
              cy={size / 2}
              r={radius}
              fill="transparent"
              stroke="#f1f5f9"
              strokeWidth={strokeWidth}
            />

            {/* Pending Arc (Sky Blue) */}
            {normPending > 0 && (
              <circle
                cx={size / 2}
                cy={size / 2}
                r={radius}
                fill="transparent"
                stroke="#38bdf8"
                strokeWidth={strokeWidth}
                strokeDasharray={`${pendingStroke} ${circumference}`}
                strokeDashoffset={pendingOffset}
                style={{ transition: "stroke-dasharray 0.8s ease" }}
              />
            )}

            {/* Missed Arc (Rose) */}
            {normMissed > 0 && (
              <circle
                cx={size / 2}
                cy={size / 2}
                r={radius}
                fill="transparent"
                stroke="#fb7185"
                strokeWidth={strokeWidth}
                strokeDasharray={`${missedStroke} ${circumference}`}
                strokeDashoffset={missedOffset}
                style={{ transition: "stroke-dasharray 0.8s ease" }}
              />
            )}

            {/* Achieved Arc (Emerald Green) */}
            {normAchieved > 0 && (
              <circle
                cx={size / 2}
                cy={size / 2}
                r={radius}
                fill="transparent"
                stroke="#10b981"
                strokeWidth={strokeWidth}
                strokeDasharray={`${achievedStroke} ${circumference}`}
                strokeDashoffset={achievedOffset}
                strokeLinecap="round"
                style={{ transition: "stroke-dasharray 0.8s ease" }}
              />
            )}
          </svg>

          {/* Center Label */}
          <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none">
            <span className="text-xl font-black text-[var(--ink)] tracking-tight leading-none">
              {normAchieved}%
            </span>
            <span className="text-[9px] font-bold text-[var(--muted)] uppercase tracking-wider mt-1">
              Achieved
            </span>
          </div>
        </div>

        {/* Legend with guaranteed no text clipping */}
        <div className="flex flex-col justify-center gap-2.5 min-w-[115px] flex-1">
          <div className="flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 min-w-0">
              <span className="h-2.5 w-2.5 rounded-full bg-emerald-500 shrink-0" />
              <span className="font-semibold text-[var(--ink)] whitespace-nowrap">Achieved</span>
            </div>
            <span className="font-bold text-[var(--ink)] shrink-0">{normAchieved}%</span>
          </div>

          <div className="flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 min-w-0">
              <span className="h-2.5 w-2.5 rounded-full bg-sky-400 shrink-0" />
              <span className="font-semibold text-[var(--ink)] whitespace-nowrap">Pending</span>
            </div>
            <span className="font-bold text-[var(--ink)] shrink-0">{normPending}%</span>
          </div>

          <div className="flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 min-w-0">
              <span className="h-2.5 w-2.5 rounded-full bg-rose-400 shrink-0" />
              <span className="font-semibold text-[var(--ink)] whitespace-nowrap">Missed</span>
            </div>
            <span className="font-bold text-[var(--ink)] shrink-0">{normMissed}%</span>
          </div>
        </div>
      </div>
    </div>
  );
}

// --- 7. COMPANY-WISE PERFORMANCE HORIZONTAL PROGRESS COMPONENT ---
interface CompanyBreakdownItem {
  companyName: string;
  avgScore: number;
  targetsCount?: number;
}

export function CompanyWisePerformanceCard({
  breakdown = [],
}: {
  breakdown?: CompanyBreakdownItem[];
}) {
  const companyColors: Record<string, { dot: string; bar: string }> = {
    "Realty Smartz": { dot: "bg-rose-500", bar: "bg-rose-500" },
    "Smartz Spaces": { dot: "bg-emerald-500", bar: "bg-emerald-500" },
    "EngageXpert": { dot: "bg-amber-500", bar: "bg-amber-500" },
    "BuySquad": { dot: "bg-teal-500", bar: "bg-teal-500" },
  };

  const defaultList = [
    { companyName: "Realty Smartz", avgScore: 10 },
    { companyName: "Smartz Spaces", avgScore: 0 },
    { companyName: "EngageXpert", avgScore: 0 },
    { companyName: "BuySquad", avgScore: 0 },
  ];

  const displayList = defaultList.map((def) => {
    const found = breakdown.find((b) => b.companyName === def.companyName);
    return {
      companyName: def.companyName,
      avgScore: found ? Math.round(found.avgScore * 10) / 10 : def.avgScore,
      targetsCount: found?.targetsCount ?? 0,
    };
  });

  return (
    <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4 sm:p-5 shadow-xs flex flex-col justify-between transition-all hover:shadow-sm">
      {/* Header */}
      <div className="flex items-center gap-2 mb-3">
        <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-blue-50 text-blue-600">
          <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <rect width="16" height="20" x="4" y="2" rx="2" ry="2" />
            <path d="M9 22v-4h6v4" />
            <path d="M8 6h.01" />
            <path d="M16 6h.01" />
            <path d="M12 6h.01" />
            <path d="M12 10h.01" />
            <path d="M12 14h.01" />
            <path d="M16 10h.01" />
            <path d="M16 14h.01" />
            <path d="M8 10h.01" />
            <path d="M8 14h.01" />
          </svg>
        </div>
        <h3 className="text-sm font-bold text-[var(--ink)] tracking-tight">Company-wise Performance</h3>
      </div>

      {/* Progress Bars */}
      <div className="space-y-3.5 my-auto pt-1 pb-1">
        {displayList.map((item) => {
          const colors = companyColors[item.companyName] || { dot: "bg-indigo-500", bar: "bg-indigo-500" };
          const score = Math.max(0, Math.min(100, item.avgScore));

          return (
            <div key={item.companyName} className="space-y-1">
              <div className="flex items-center justify-between text-xs">
                <div className="flex items-center gap-2">
                  <span className={`h-2.5 w-2.5 rounded-full ${colors.dot} shrink-0`} />
                  <span className="font-bold text-[var(--ink)]">{item.companyName}</span>
                </div>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--soft)] text-[var(--ink)]">
                  {score}%
                </span>
              </div>

              {/* Progress bar */}
              <div className="h-2 w-full rounded-full bg-[var(--soft)] overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-600 ${colors.bar}`}
                  style={{ width: `${Math.max(score > 0 ? 5 : 0, score)}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// --- 8. EMPLOYEE PERFORMANCE LEADERBOARD COMPONENT ---
interface EmployeeLeaderboardProps {
  targets: any[];
  selectedEmployeeId?: string;
  onSelectEmployee?: (employeeId: string) => void;
  onEditTarget?: (target: any) => void;
  onDeleteTarget?: (target: any) => void;
}

export function EmployeeLeaderboardTable({
  targets = [],
  selectedEmployeeId,
  onSelectEmployee,
  onEditTarget,
  onDeleteTarget,
}: EmployeeLeaderboardProps) {
  const [search, setSearch] = React.useState("");
  const [sortKey, setSortKey] = React.useState<"score" | "name">("score");
  const [sortAsc, setSortAsc] = React.useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  // Reset page to 1 when filters change
  React.useEffect(() => {
    setPage(1);
  }, [search, sortKey, sortAsc]);

  const filtered = useMemo(() => {
    let list = [...targets];
    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter((t) => {
        const name = `${t.employee.firstName} ${t.employee.lastName}`.toLowerCase();
        const code = (t.employee.employeeCode || "").toLowerCase();
        const comp = (t.companyName || "").toLowerCase();
        const dept = (t.employee.department?.name || "").toLowerCase();
        const desig = (t.employee.designation?.title || "").toLowerCase();
        return (
          name.includes(q) ||
          code.includes(q) ||
          comp.includes(q) ||
          dept.includes(q) ||
          desig.includes(q)
        );
      });
    }

    list.sort((a, b) => {
      if (sortKey === "score") {
        const sA = a.scorecard?.totalScore ?? 0;
        const sB = b.scorecard?.totalScore ?? 0;
        return sortAsc ? sA - sB : sB - sA;
      } else {
        const nA = `${a.employee.firstName} ${a.employee.lastName}`.toLowerCase();
        const nB = `${b.employee.firstName} ${b.employee.lastName}`.toLowerCase();
        return sortAsc ? nA.localeCompare(nB) : nB.localeCompare(nA);
      }
    });

    return list;
  }, [targets, search, sortKey, sortAsc]);

  const paginated = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filtered.slice(start, start + pageSize);
  }, [filtered, page, pageSize]);

  return (
    <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4 sm:p-5 shadow-xs space-y-3.5 transition-all">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-50 text-amber-600 text-base shadow-2xs">
            🏆
          </div>
          <div>
            <h3 className="text-sm font-black text-[var(--ink)] tracking-tight">
              Employee Performance Ranking
            </h3>
            <p className="text-[11px] text-[var(--muted)] font-medium">
              Top performers across companies
            </p>
          </div>
        </div>

        {/* Search Input for Ranking */}
        <div className="relative flex items-center">
          <svg
            className="absolute left-3 h-3.5 w-3.5 text-[var(--muted)] pointer-events-none"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="11" cy="11" r="8" />
            <path d="m21 21-4.3-4.3" />
          </svg>
          <input
            type="text"
            placeholder="Search employee..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="h-8.5 rounded-xl border border-[var(--line)] bg-[var(--soft)] pl-8 pr-3 text-xs font-medium text-[var(--ink)] placeholder-neutral-400 outline-none focus:border-indigo-500 focus:bg-[var(--card)] w-52 transition-all shadow-2xs"
          />
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="py-8 text-center text-xs text-[var(--muted)]">
          No employee targets matching the search criteria.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--line)] text-[10px] font-bold uppercase tracking-wider text-[var(--muted)]">
                <th className="pb-3 pl-1 font-bold">#</th>
                <th
                  className="pb-3 font-bold cursor-pointer hover:text-[var(--ink)]"
                  onClick={() => {
                    setSortKey("name");
                    setSortAsc(!sortAsc);
                  }}
                >
                  NAME {sortKey === "name" && (sortAsc ? "↑" : "↓")}
                </th>
                <th className="pb-3 font-bold">EMPLOYEE USER</th>
                <th className="pb-3 font-bold">COMPANY</th>
                <th className="pb-3 font-bold">PERIOD</th>
                <th
                  className="pb-3 font-bold cursor-pointer hover:text-[var(--ink)] text-center"
                  onClick={() => {
                    setSortKey("score");
                    setSortAsc(!sortAsc);
                  }}
                >
                  PERFORMANCE % {sortKey === "score" && (sortAsc ? "↑" : "↓")}
                </th>
                <th className="pb-3 font-bold text-center">STATUS</th>
                <th className="pb-3 pr-1 font-bold text-right">ACTION</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--line)] font-medium">
              {
                paginated.map((t, idx) => {
                  const score = Math.round((t.scorecard?.totalScore ?? 0) * 10) / 10;
                  const monthNames = [
                    "January", "February", "March", "April", "May", "June",
                    "July", "August", "September", "October", "November", "December",
                  ];
                  const periodLabel =
                    t.month && t.month >= 1 && t.month <= 12
                      ? monthNames[t.month - 1]
                      : t.periodType || "Monthly";
                  const isSelected = selectedEmployeeId === t.employeeId;
                  const globalRank = (page - 1) * pageSize + idx;

                  let statusBadge = {
                    label: "Achieved",
                    bg: "bg-emerald-50 text-emerald-700 border-emerald-200",
                    icon: "✔",
                  };
                    if (score <= 50) {
                      statusBadge = {
                        label: "Low",
                        bg: "bg-rose-50 text-rose-700 border-rose-200",
                        icon: "⚠",
                      };
                    } else if (score < 100) {
                      statusBadge = {
                        label: "On Track",
                        bg: "bg-amber-50 text-amber-700 border-amber-200",
                        icon: "⏳",
                      };
                    }

                    return (
                      <tr
                        key={t.id}
                        className={`hover:bg-[var(--soft)] transition-colors ${isSelected ? "bg-indigo-50/50" : ""
                          }`}
                      >
                        {/* Rank */}
                        <td className="py-3 pl-1 font-bold text-[var(--muted)]">
                          {globalRank === 0 ? "🥇" : globalRank === 1 ? "🥈" : globalRank === 2 ? "🥉" : `#${globalRank + 1}`}
                        </td>

                        {/* Name + Code */}
                        <td className="py-3 font-bold text-[var(--ink)]">
                          <div className="flex items-center gap-2.5">
                            <div className="flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-tr from-indigo-500 to-indigo-700 text-white font-extrabold text-[11px] shrink-0 shadow-2xs">
                              {t.employee.firstName.charAt(0)}
                              {t.employee.lastName.charAt(0)}
                            </div>
                            <div>
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="text-xs font-bold text-[var(--ink)] truncate max-w-[150px] sm:max-w-[200px]">
                                  {t.employee.firstName} {t.employee.lastName}
                                </span>
                                {t.employee.status && ["RESIGNED", "TERMINATED", "EXIT"].includes(t.employee.status) && (
                                  <span className="px-1.5 py-0.2 rounded text-[9px] font-extrabold uppercase bg-rose-50 text-rose-700 border border-rose-200">
                                    {t.employee.status}
                                  </span>
                                )}
                              </div>
                              <div className="text-[10px] text-[var(--muted)] font-medium">
                                {t.employee.employeeCode || "EMP-1001"}
                              </div>
                            </div>
                          </div>
                        </td>

                        {/* Employee User / Role */}
                        <td className="py-3 text-[var(--muted)] font-medium">
                          <span className="text-[11px] text-[var(--ink)]">
                            {t.employee.designation?.title || "Sales Executive"}
                          </span>
                        </td>

                        {/* Company */}
                        <td className="py-3">
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200/70 shadow-2xs">
                            <svg
                              className="h-3 w-3 text-indigo-600"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2"
                            >
                              <rect width="16" height="20" x="4" y="2" rx="2" ry="2" />
                              <path d="M9 22v-4h6v4" />
                              <path d="M8 6h.01" />
                              <path d="M16 6h.01" />
                              <path d="M8 10h.01" />
                              <path d="M16 10h.01" />
                              <path d="M8 14h.01" />
                              <path d="M16 14h.01" />
                            </svg>
                            {t.companyName || "Realty Smartz"}
                          </span>
                        </td>

                        {/* Period */}
                        <td className="py-3 text-[var(--muted)] font-medium text-xs">
                          {periodLabel}
                        </td>

                        {/* Performance % */}
                        <td className="py-3 text-center">
                          <span
                            className={`inline-block px-2.5 py-0.5 rounded-full text-[11px] font-black border ${score >= 100
                              ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                              : score >= 50
                                ? "bg-indigo-50 text-indigo-700 border-indigo-200"
                                : "bg-rose-50 text-rose-700 border-rose-200"
                              }`}
                          >
                            {score}%
                          </span>
                        </td>

                        {/* Status */}
                        <td className="py-3 text-center">
                          <span
                            className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${statusBadge.bg}`}
                          >
                            <span>{statusBadge.icon}</span>
                            {statusBadge.label}
                          </span>
                        </td>

                        {/* Action: View / Edit / Delete Buttons */}
                        <td className="py-3 pr-1 text-right">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => onSelectEmployee?.(t.employeeId)}
                              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-xl text-xs font-bold transition-all shadow-2xs ${isSelected
                                ? "bg-indigo-700 text-white shadow-indigo-500/20"
                                : "bg-indigo-600 text-white hover:bg-indigo-700 shadow-indigo-500/10 hover:scale-[1.02]"
                                }`}
                              title="View employee scorecard & submitted work"
                            >
                              <svg
                                className="h-3.5 w-3.5 text-white"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2.5"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                              >
                                <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
                                <circle cx="12" cy="12" r="3" />
                              </svg>
                              View
                            </button>
                            {onEditTarget && (
                              <button
                                type="button"
                                onClick={() => onEditTarget(t)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl text-xs font-bold border border-[var(--line)] bg-[var(--card)] text-[var(--ink)] hover:bg-[var(--soft)] transition-all"
                                title="Edit target"
                              >
                                Edit
                              </button>
                            )}
                            {onDeleteTarget && (
                              <button
                                type="button"
                                onClick={() => onDeleteTarget(t)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl text-xs font-bold border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 transition-all"
                                title="Delete target"
                              >
                                Delete
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
              }
            </tbody>
          </table>
        </div>
      )}

      {/* Pagination Footer */}
      {filtered.length > 0 && (
        <TablePagination
          page={page}
          pageSize={pageSize}
          totalCount={filtered.length}
          pageSizeOptions={[10, 25, 50, 100]}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
          itemLabel="employees"
        />
      )}
    </div>
  );
}
