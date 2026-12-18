"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import { CheckInOutCard } from "@/components/CheckInOutCard";

function getInitials(firstOrFull?: string | null, last?: string | null): string {
  if (!firstOrFull && !last) return "U";
  if (firstOrFull && last) {
    return `${firstOrFull.charAt(0)}${last.charAt(0)}`.toUpperCase();
  }
  const parts = (firstOrFull || "").trim().split(/\s+/);
  if (parts.length >= 2) {
    return `${parts[0].charAt(0)}${parts[parts.length - 1].charAt(0)}`.toUpperCase();
  }
  return (parts[0] || "U").slice(0, 2).toUpperCase();
}

function getDaysUntil(dateStr?: string | null): string {
  if (!dateStr || typeof dateStr !== "string") return "";
  const [y, m, d] = dateStr.split("-").map(Number);
  if (!y || !m || !d) return "";
  const target = new Date(y, m - 1, d);
  if (isNaN(target.getTime())) return "";
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  target.setHours(0, 0, 0, 0);
  const diffDays = Math.round((target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Tomorrow";
  if (diffDays > 1 && diffDays <= 30) return `In ${diffDays} days`;
  if (diffDays > 30) {
    const months = Math.floor(diffDays / 30);
    return `In ~${months} mo`;
  }
  if (diffDays < 0 && diffDays >= -35) {
    return `${Math.abs(diffDays)}d ago`;
  }
  return "Past";
}

function formatHolidayDate(dateStr?: string | null) {
  if (!dateStr || typeof dateStr !== "string") return { month: "—", day: "--" };
  const [y, m, d] = dateStr.split("-").map(Number);
  if (!y || !m || !d) return { month: "—", day: "--" };
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (isNaN(dt.getTime())) return { month: "—", day: "--" };
  const month = dt.toLocaleString("en-US", { month: "short", timeZone: "UTC" }).toUpperCase();
  const day = String(d).padStart(2, "0");
  return { month, day };
}

export default function EmployeeDashboardPage() {
  const { data: session } = useSession();
  const employeeId = session?.user?.id;

  const { data: rawUpcomingHolidays, isLoading: holidaysLoading } =
    trpc.holiday.upcoming.useQuery({ limit: 8 }, { staleTime: 30_000, refetchOnWindowFocus: true });

  const { data: myTargets } = trpc.target.myTargets.useQuery(undefined, {
    staleTime: 15_000,
    refetchOnWindowFocus: true,
  });

  const { data: leaveSummary } = trpc.leave.mySummary.useQuery(undefined, {
    staleTime: 30_000,
    refetchOnWindowFocus: true,
  });

  const { data: notifications } = trpc.employee.notifications.useQuery(undefined, {
    staleTime: 20_000,
    refetchOnWindowFocus: true,
  });

  const pendingTargetApprovals = notifications?.pendingVerificationsCount ?? 0;

  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth() + 1;

  // Active target strictly for current period cycle or active date window
  const activeTarget = useMemo(() => {
    const nowMs = Date.now();
    return (myTargets ?? []).find((t: any) => {
      if (t.status === "COMPLETED" || t.status === "CANCELLED") return false;
      const startMs = t.startDate ? new Date(t.startDate).getTime() : 0;
      const endMs = t.endDate ? new Date(t.endDate).getTime() + 86399999 : Infinity;
      if (startMs && nowMs >= startMs && nowMs <= endMs) return true;
      if (t.year !== currentYear) return false;
      if (t.month && t.month !== currentMonth) return false;
      return true;
    }) || null;
  }, [myTargets, currentYear, currentMonth]);

  const upcomingHolidays = useMemo(() => {
    if (!rawUpcomingHolidays) return [];
    const todayIST = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
    return (rawUpcomingHolidays as Array<{ id: string; name: string; date: string; dayName?: string; type?: string; description?: string | null }>).filter(
      (h) => h.date >= todayIST
    );
  }, [rawUpcomingHolidays]);

  const { data: birthdays, isLoading: birthdaysLoading } =
    trpc.employee.getUpcomingBirthdays.useQuery(undefined, {
      staleTime: 5 * 60_000,
      refetchOnWindowFocus: true,
    });

  const displayBirthdays = birthdays ?? [];

  const { data: popupBanner } = trpc.companySettings.getPopupBanner.useQuery(undefined, {
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });

  const [showDecPopup, setShowDecPopup] = useState(false);
  const popupSessionKey = popupBanner
    ? `dashboard_popup_dismissed_${popupBanner.updatedAt || "default"}`
    : "dashboard_popup_dismissed";

  useEffect(() => {
    if (!popupBanner || !popupBanner.isActive || !popupBanner.imageUrl) {
      setShowDecPopup(false);
      return;
    }
    const todayIST = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
    const afterStart = !popupBanner.startDate || todayIST >= popupBanner.startDate;
    const beforeEnd = !popupBanner.endDate || todayIST <= popupBanner.endDate;
    if (afterStart && beforeEnd) {
      try {
        if (!sessionStorage.getItem(popupSessionKey)) {
          setShowDecPopup(true);
        }
      } catch {
        setShowDecPopup(true);
      }
    } else {
      setShowDecPopup(false);
    }
  }, [popupBanner, popupSessionKey]);

  const closeDecPopup = () => {
    setShowDecPopup(false);
    try {
      sessionStorage.setItem(popupSessionKey, "1");
    } catch { }
  };

  return (
    <div className="w-full text-[var(--ink)]">
      {/* Dynamic Admin-Managed Announcement Popup Modal */}
      {showDecPopup && popupBanner?.imageUrl && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
          onClick={closeDecPopup}
        >
          <div
            className="relative w-full max-w-sm rounded-2xl overflow-hidden shadow-2xl border border-amber-400/40 bg-black"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={closeDecPopup}
              aria-label="Close popup"
              className="absolute top-2.5 right-2.5 z-10 flex h-8 w-8 items-center justify-center rounded-full bg-black/70 text-white border border-white/30 hover:bg-black/90 text-sm font-bold shadow-md transition-transform active:scale-95"
            >
              ✕
            </button>
            <img
              src={popupBanner.imageUrl}
              alt={popupBanner.title || "Announcement Banner"}
              className="w-full h-auto max-h-[82vh] object-contain block"
            />
          </div>
        </div>
      )}

      {/* 1. Clock Card (White) */}
      <CheckInOutCard />

      {/* 1.5 Live Performance & Achievement Graph (Upper / Above Leave Section with RAG: <=50 Red, >50-99 Amber, >=100 Green) */}
      {activeTarget && (() => {
        const score = Math.round((activeTarget.totalScore ?? 0) * 10) / 10;
        const clamped = Math.min(100, Math.max(score > 0 ? 4 : 0, score));
        const r = 28;
        const circ = 2 * Math.PI * r;
        const rag =
          score >= 100
            ? {
              label: "Achieved",
              badge: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30",
              dot: "bg-emerald-500",
              stroke: "#10b981",
              text: "text-emerald-600 dark:text-emerald-400",
              ringBg: "rgba(16,185,129,0.12)",
            }
            : score > 50
      ? {
        label: "On Track",
      badge: "bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30",
      dot: "bg-amber-500",
      stroke: "#f59e0b",
      text: "text-amber-600 dark:text-amber-400",
      ringBg: "rgba(245,158,11,0.12)",
              }
      : {
        label: "Below Target",
      badge: "bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-500/30",
      dot: "bg-rose-500",
      stroke: "#f43f5e",
      text: "text-rose-600 dark:text-rose-400",
      ringBg: "rgba(244,63,94,0.12)",
              };

      return (
      <Link
        href="/employee-portal/performance"
        className="mt-[16px] mb-[6px] flex items-center justify-between gap-3 rounded-[14px] border border-[var(--line)] bg-[var(--card)] p-3.5 shadow-2xs hover:border-[var(--accent)]/40 transition-all group"
      >
          {/* Left: Circular RAG Ring Graph */}
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="relative h-16 w-16 shrink-0 flex items-center justify-center">
              <svg viewBox="0 0 72 72" className="h-full w-full -rotate-90">
                <circle
                  cx="36"
                  cy="36"
                  r={r}
                  fill="none"
                  stroke={rag.ringBg}
                  strokeWidth="7"
                />
                {clamped > 0 && (
                  <circle
                    cx="36"
                    cy="36"
                    r={r}
                    fill="none"
                    stroke={rag.stroke}
                    strokeWidth="7"
                    strokeDasharray={`${(clamped / 100) * circ} ${circ}`}
                    strokeLinecap="round"
                  />
                )}
              </svg>
                <span className={`absolute text-xs font-black tracking-tight ${rag.text}`}>
                  {score}%
                </span>
            </div>

                <div className="min-w-0 space-y-1.5">
                  <div className="flex items-center gap-2">
                    <h3 className="text-[14px] font-bold text-[var(--ink)] leading-tight">
                      Performance
                    </h3>
                  </div>
                  <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-extrabold border whitespace-nowrap ${rag.badge}`}>
                    <span className={`h-1.5 w-1.5 rounded-full ${rag.dot}`} />
                    {rag.label}
                  </span>
                </div>
            </div>

              {/* Right: Clean Action Pill */}
              <span className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[var(--active)] text-[var(--accent)] text-[11px] font-bold shrink-0 whitespace-nowrap group-hover:brightness-95 transition-all">
                Log Work &rarr;
              </span>
            </Link>
            );
      })()}

            {/* 1.75 Pending Team Target Approvals Banner (for Managers / Team Leaders) */}
            {pendingTargetApprovals > 0 && (
              <Link
                href="/employee-portal/performance"
                className="mt-3 mb-1 flex items-center justify-between gap-3 rounded-[14px] border-2 border-amber-300 dark:border-amber-600/50 bg-amber-50/90 dark:bg-amber-950/30 p-3.5 shadow-2xs hover:brightness-95 transition-all"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500 text-white font-black text-sm shadow-2xs">
                    {pendingTargetApprovals}
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-[13px] font-extrabold text-amber-950 dark:text-amber-100 leading-tight truncate">
                      Team Target Approvals Pending
                    </h3>
                    <p className="text-[11px] font-medium text-amber-800 dark:text-amber-200/90 mt-0.5 truncate">
                      {pendingTargetApprovals} deliverable{pendingTargetApprovals === 1 ? "" : "s"} submitted by your team awaiting verification
                    </p>
                  </div>
                </div>
                <span className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-600 text-white text-[11px] font-bold shrink-0 whitespace-nowrap">
                  Review &rarr;
                </span>
              </Link>
            )}

            {/* 2. Quick Actions (4-Column Grid) */}
            <div className="grid grid-cols-4 gap-2 my-[18px] mb-[22px]">
              {/* Apply Leave */}
              <Link
                href="/employee-portal/leave"
                className="flex flex-col items-center gap-1.5 border-0 bg-transparent cursor-pointer text-[11px] font-semibold text-center leading-[1.2] text-[var(--ink)] select-none group"
              >
                <i className="w-12 h-12 grid place-items-center bg-[var(--active)] rounded-[4px] text-[var(--accent)] group-hover:brightness-95 transition-all">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="w-[22px] h-[22px]">
                    <rect width="18" height="18" x="3" y="4" rx="2" />
                    <path d="M16 2v4M8 2v4M3 10h18M12 14v4M10 16h4" />
                  </svg>
                </i>
                Apply Leave
              </Link>

              {/* Leave Balance */}
              <Link
                href="/employee-portal/leave"
                className="flex flex-col items-center gap-1.5 border-0 bg-transparent cursor-pointer text-[11px] font-semibold text-center leading-[1.2] text-[var(--ink)] select-none group"
              >
                <i className="w-12 h-12 grid place-items-center bg-[var(--active)] rounded-[4px] text-[var(--accent)] group-hover:brightness-95 transition-all">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="w-[22px] h-[22px]">
                    <rect width="8" height="4" x="8" y="2" rx="1" />
                    <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2M9 14l2 2 4-4" />
                  </svg>
                </i>
                Leave Balance
              </Link>

              {/* ID Card */}
              <Link
                href="/employee-portal/id-card"
                className="flex flex-col items-center gap-1.5 border-0 bg-transparent cursor-pointer text-[11px] font-semibold text-center leading-[1.2] text-[var(--ink)] select-none group"
              >
                <i className="w-12 h-12 grid place-items-center bg-[var(--active)] rounded-[4px] text-[var(--accent)] group-hover:brightness-95 transition-all">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="w-[22px] h-[22px]">
                    <rect width="20" height="14" x="2" y="5" rx="2" />
                    <circle cx="8" cy="11" r="2" />
                    <path d="M5 16c.5-1.5 1.7-2 3-2s2.5.5 3 2M14 9h4M14 13h4" />
                  </svg>
                </i>
                ID Card
              </Link>

              {/* Performance */}
              <Link
                href="/employee-portal/performance"
                className="flex flex-col items-center gap-1.5 border-0 bg-transparent cursor-pointer text-[11px] font-semibold text-center leading-[1.2] text-[var(--ink)] select-none group"
              >
                <i className="w-12 h-12 grid place-items-center bg-[var(--active)] rounded-[4px] text-[var(--accent)] group-hover:brightness-95 transition-all">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="w-[22px] h-[22px]">
                    <circle cx="12" cy="12" r="10" />
                    <circle cx="12" cy="12" r="6" />
                    <circle cx="12" cy="12" r="2" />
                  </svg>
                </i>
                Performance
              </Link>
            </div>

            {/* 2.5 Leave & Unpaid Leave (LOP) Summary */}
            {leaveSummary && (
              <Link
                href="/employee-portal/leave"
                className="mb-[20px] grid grid-cols-2 divide-x divide-[var(--line)] rounded-[14px] border border-[var(--line)] bg-[var(--card)] p-3 shadow-2xs hover:border-[var(--accent)]/40 transition-all"
              >
                <div className="pr-3">
                  <p className="text-[11px] font-semibold text-[var(--muted)]">Paid Leave Balance</p>
                  <p className="text-[20px] font-extrabold text-[var(--ink)] leading-tight mt-0.5">
                    {leaveSummary.isUnderProbation ? 0 : leaveSummary.remaining}
                    <span className="text-[11px] font-medium text-[var(--muted)] ml-1">days</span>
                  </p>
                  <p className="text-[10px] text-[var(--muted)] mt-0.5">
                    {leaveSummary.isUnderProbation
                      ? "Probation (Locked)"
                      : `Used: ${leaveSummary.used}d • Year: ${leaveSummary.annualEntitlement}d`}
                  </p>
                </div>
                <div className="pl-3">
                  <p className="text-[11px] font-semibold text-[var(--muted)]">Unpaid Leave (LOP)</p>
                  <p
                    className={cn(
                      "text-[20px] font-extrabold leading-tight mt-0.5",
                      leaveSummary.unpaidUsed > 0
                        ? "text-rose-600 dark:text-rose-400"
                        : "text-[var(--ink)]"
                    )}
                  >
                    {leaveSummary.unpaidUsed}
                    <span className="text-[11px] font-medium text-[var(--muted)] ml-1">days</span>
                  </p>
                  <p className="text-[10px] text-[var(--muted)] mt-0.5">
                    This Month: {leaveSummary.unpaidThisMonth}d • Year: {leaveSummary.unpaidUsed}d
                  </p>
                </div>
              </Link>
            )}

            {/* 3. Birthdays Section: Stationary horizontally scrollable compact cards */}
            <div className="flex justify-between items-baseline mb-2.5">
              <h2 className="text-[15px] font-bold text-[var(--ink)] m-0">Wish them</h2>
              <span className="text-[11px] text-[var(--muted)]">Next 30 Days</span>
            </div>
            <div className="-mx-4 px-4 overflow-x-auto scrollbar-none mb-[20px]">
              {birthdaysLoading ? (
                <div className="flex gap-2.5 pb-1">
                  {[0, 1, 2, 3].map((n) => (
                    <div
                      key={n}
                      className="w-[86px] flex-none text-center p-[10px_6px_8px] border border-[var(--line)] rounded-[4px] bg-[var(--bg)] animate-pulse"
                    >
                      <div className="w-[44px] h-[44px] mx-auto rounded-full bg-[var(--active)]" />
                      <div className="mt-2 h-2.5 w-14 mx-auto rounded bg-[var(--active)]" />
                      <div className="mt-1 h-2 w-10 mx-auto rounded bg-[var(--active)]" />
                    </div>
                  ))}
                </div>
              ) : displayBirthdays.length > 0 ? (
                <div className="flex gap-2.5 pb-1">
                  {displayBirthdays.map((b, idx) => (
                    <div
                      key={b.id || idx}
                      className={cn(
                        "w-[86px] flex-none text-center p-[10px_6px_8px] border border-[var(--line)] rounded-[4px] bg-[var(--bg)] select-none",
                        b.isToday && "ring-1 ring-[var(--accent)] border-[var(--accent)]"
                      )}
                    >
                      <div
                        className={cn(
                          "w-[44px] h-[44px] mx-auto rounded-full bg-[var(--active)] grid place-items-center overflow-hidden text-[var(--accent)] text-sm font-bold",
                          b.isToday && "outline outline-2 outline-[var(--accent)] outline-offset-[2px]"
                        )}
                      >
                        {b.profilePhotoUrl ? (
                          <img src={b.profilePhotoUrl} alt={b.name} className="w-full h-full object-cover block" />
                        ) : (
                          <span>{getInitials(b.firstName, b.lastName)}</span>
                        )}
                      </div>
                      <b className="block mt-1.5 text-[11px] font-semibold text-[var(--ink)] whitespace-nowrap overflow-hidden text-ellipsis">
                        {b.name}
                      </b>
                      <small className={cn("block mt-0.5 text-[10px]", b.isToday ? "text-[var(--accent)] font-bold" : "text-[var(--muted)]")}>
                        {b.isToday ? "Today" : b.birthdayDate}
                      </small>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="rounded-[4px] border border-[var(--line)] bg-[var(--bg)] p-3.5 text-[12px] text-[var(--muted)]">
                  No upcoming birthdays in the next 30 days.
                </div>
              )}
            </div>

            {/* 4. Upcoming Holidays */}
            <div className="flex justify-between items-baseline mb-3">
              <h2 className="text-[16px] font-bold text-[var(--ink)] m-0">Upcoming Holidays</h2>
              <span className="text-[12px] text-[var(--muted)]">{upcomingHolidays?.length ?? 0} Listed</span>
            </div>
            <div className="rounded-[4px] border border-[var(--line)] bg-[var(--bg)]">
              {upcomingHolidays && upcomingHolidays.length > 0 ? (
                <div className="divide-y divide-[var(--line)]">
                  {upcomingHolidays.map((h) => {
                    const { month, day } = formatHolidayDate(h.date);
                    const daysUntil = getDaysUntil(h.date);
                    return (
                      <div key={h.id} className="flex items-center justify-between p-3.5">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 rounded-[4px] bg-[var(--active)] flex flex-col items-center justify-center shrink-0">
                            <span className="text-[9px] font-bold text-[var(--accent)] uppercase">{month}</span>
                            <span className="text-[13px] font-extrabold text-[var(--ink)] leading-tight">{day}</span>
                          </div>
                          <div>
                            <p className="text-[13px] font-semibold text-[var(--ink)]">{h.name}</p>
                            <p className="text-[12px] text-[var(--muted)]">{h.dayName}</p>
                          </div>
                        </div>
                        <span className="text-[12px] font-semibold text-[var(--muted)]">{daysUntil}</span>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="p-4 text-[13px] text-[var(--muted)]">
                  No upcoming holidays scheduled at this time.
                </div>
              )}
            </div>
          </div>
          );
}
