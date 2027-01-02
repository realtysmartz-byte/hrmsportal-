"use client";

import { userFacingErrorMessage } from "@/lib/user-facing-error";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useSession } from "next-auth/react";
import {
  Clock,
  Calendar,
  MapPin,
  CheckCircle2,
  AlertTriangle,
  LogIn,
  LogOut,
  RotateCw,
  ExternalLink,
  ChevronRight,
  ChevronLeft,
  Filter,
  Navigation,
  ShieldCheck,
  Building,
  User,
  Receipt,
  SlidersHorizontal,
  Sparkles,
  FileEdit,
  XCircle,
} from "lucide-react";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import {
  acquirePunchFix,
  clearStoredPunchFix,
  getServerAdjustedFixTimestamp,
  geolocationErrorMessage,
  setServerTimeReference,
  startPunchLocationPrewarm,
  stopPunchLocationPrewarm,
} from "@/lib/geolocation";
import { subscribeToLocationReminders } from "@/lib/push";
import {
  getNativeMockLocationFlag,
  startNativeDutyTracking,
  stopNativeDutyTracking,
} from "@/lib/native-duty-tracking";
import { notifyClockIn, notifyClockOut } from "@/lib/client-notifications";
import { toast } from "@/lib/toast";
import { TRPCClientError } from "@trpc/client";
import {
  formatDateIST,
  formatTimeIST,
  getISTDateString,
  getISTDateParts,
  canManageEmployees,
  MONTHLY_REGULARISATION_LIMIT,
} from "@realty-smartz/shared";
import type { Role } from "@realty-smartz/shared";
import { KekaMapViewModal } from "@/components/KekaMapViewModal";
import { AttendanceRegulariseModal } from "@/components/AttendanceRegulariseModal";
import { EmployeeRegularisationModal } from "@/components/EmployeeRegularisationModal";
import { PunchList } from "@/components/PunchList";
import { Button } from "@/components/ui/button";

function formatHoursMinutes(hDecimal: number) {
  if (isNaN(hDecimal) || hDecimal <= 0) return "0h 00m";
  const totalMinutes = Math.round(hDecimal * 60);
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return `${h}h ${String(m).padStart(2, "0")}m`;
}

interface KekaAttendancePanelProps {
  targetEmployeeId?: string; // If admin viewing an employee, otherwise current logged in user
  employeeName?: string;
  designation?: string;
  department?: string;
  employeeCode?: string;
  workLocationName?: string | null;
  workLocationLat?: number | null;
  workLocationLng?: number | null;
  hideHeaderBanner?: boolean;
}

export function KekaAttendancePanel({
  targetEmployeeId,
  employeeName: propName,
  designation: propDesignation,
  department: propDepartment,
  employeeCode: propCode,
  workLocationName: propSiteName,
  hideHeaderBanner = false,
}: KekaAttendancePanelProps) {
  const { data: session } = useSession();
  const utils = trpc.useUtils();

  const now = new Date();
  const istParts = useMemo(() => getISTDateParts(now), [now]);
  const todayISTStr = useMemo(() => getISTDateString(now), [now]);
  const currentMonthNum = istParts.month;
  const currentYearNum = istParts.year;

  // Monthly switcher state (Defaults to current calendar month)
  const [selectedMonth, setSelectedMonth] = useState(currentMonthNum);
  const [selectedYear, setSelectedYear] = useState(currentYearNum);

  const isCurrentMonth = selectedYear === currentYearNum && selectedMonth === currentMonthNum;

  const handlePrevMonth = () => {
    if (selectedMonth === 1) {
      setSelectedMonth(12);
      setSelectedYear((y) => y - 1);
    } else {
      setSelectedMonth((m) => m - 1);
    }
  };

  const handleNextMonth = () => {
    if (isCurrentMonth) return;
    if (selectedMonth === 12) {
      setSelectedMonth(1);
      setSelectedYear((y) => y + 1);
    } else {
      setSelectedMonth((m) => m + 1);
    }
  };

  const monthLabel = useMemo(() => {
    const d = new Date(Date.UTC(selectedYear, selectedMonth - 1, 1));
    return d.toLocaleDateString("en-US", {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    });
  }, [selectedYear, selectedMonth]);

  // Calendar month options for quick pill filter in table
  const availablePeriods = useMemo(() => {
    const list: { key: string; label: string; year: number; month: number }[] = [];
    for (let i = 0; i < 6; i++) {
      const d = new Date(Date.UTC(currentYearNum, currentMonthNum - 1 - i, 1));
      const mNum = d.getUTCMonth() + 1;
      const yNum = d.getUTCFullYear();
      const mLabel = d.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" }).toUpperCase();
      list.push({ key: `${mLabel}_${yNum}`, label: mLabel, year: yNum, month: mNum });
    }
    return list;
  }, [currentYearNum, currentMonthNum]);

  // Active tab in Logs & Records
  const [activeTab, setActiveTab] = useState<"log" | "regularisations" | "shifts">("log");
  const [logStatusFilter, setLogStatusFilter] = useState<
    "ALL" | "ABSENT" | "ON_LEAVE" | "LATE_HALF"
  >("ALL");

  // State for Keka Map View Modal & Regularise Modal
  const [mapModalDate, setMapModalDate] = useState<string | null>(null);
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);

  const [empRegModalOpen, setEmpRegModalOpen] = useState(false);
  const [empRegPrefill, setEmpRegPrefill] = useState<{
    date?: string;
    status?: "PRESENT" | "HALF_DAY";
    checkIn?: string;
    checkOut?: string;
  } | null>(null);

  const [regulariseTarget, setRegulariseTarget] = useState<{
    employeeId: string;
    employeeName: string;
    employeeCode?: string;
    date: string;
    currentStatus?: string | null;
    currentCheckIn?: Date | string | null;
    currentCheckOut?: Date | string | null;
    currentHours?: number | null;
    existingNotes?: string | null;
  } | null>(null);

  const role = (session?.user?.role ?? "EMPLOYEE") as Role;
  const canManage = canManageEmployees(role);

  const isTargetMode = Boolean(
    targetEmployeeId && targetEmployeeId !== session?.user?.id
  );

  // Employee self-regularisation quota & requests for selected month
  const { data: myRegData } = trpc.attendance.myRegularisations.useQuery(
    { year: selectedYear, month: selectedMonth },
    { enabled: !isTargetMode, staleTime: 30_000 }
  );

  const cancelRegMutation = trpc.attendance.cancelRegularisation.useMutation({
    onSuccess: (res) => {
      toast("success", res.message || "Regularisation request cancelled");
      void utils.attendance.myRegularisations.invalidate();
      void utils.attendance.pendingRegularisationCount.invalidate();
    },
    onError: (err) => {
      toast("error", userFacingErrorMessage(err));
    },
  });

  const regQuota = myRegData?.quota ?? {
    limit: MONTHLY_REGULARISATION_LIMIT,
    used: 0,
    remaining: MONTHLY_REGULARISATION_LIMIT,
    pendingCount: 0,
    approvedCount: 0,
  };

  const regByDateMap = useMemo(() => {
    const map = new Map<string, NonNullable<typeof myRegData>["requests"][number]>();
    for (const r of myRegData?.requests ?? []) {
      if (r.status === "PENDING" || r.status === "APPROVED" || !map.has(r.attendanceDate)) {
        map.set(r.attendanceDate, r);
      }
    }
    return map;
  }, [myRegData?.requests]);

  useEffect(() => {
    if (isTargetMode || typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("regularise") === "1") {
      setEmpRegPrefill({ date: todayISTStr, status: "PRESENT" });
      setEmpRegModalOpen(true);
    }
  }, [isTargetMode, todayISTStr]);

  // Queries
  const { data: currentUserWorkLoc } = trpc.attendance.myWorkLocation.useQuery(undefined, {
    enabled: !isTargetMode,
    staleTime: 10 * 60_000,
    refetchOnWindowFocus: false,
  });

  useEffect(() => {
    if (currentUserWorkLoc?.serverTime) {
      setServerTimeReference(currentUserWorkLoc.serverTime);
    }
  }, [currentUserWorkLoc?.serverTime]);

  // Fetch calendar month data
  const { data: targetMonthData, isLoading: isTargetMonthLoading } =
    trpc.attendance.forEmployeeMonth.useQuery(
      {
        employeeId: targetEmployeeId ?? "",
        year: selectedYear,
        month: selectedMonth,
      },
      { enabled: isTargetMode, staleTime: 60_000 }
    );

  const { data: selfMonthData, isLoading: isSelfMonthLoading } =
    trpc.attendance.myMonth.useQuery(
      {
        year: selectedYear,
        month: selectedMonth,
      },
      { enabled: !isTargetMode, staleTime: 60_000 }
    );

  const monthData = isTargetMode ? targetMonthData : selfMonthData;
  const isMonthLoading = isTargetMode ? isTargetMonthLoading : isSelfMonthLoading;

  const { data: selfTodayAttendance } = trpc.attendance.today.useQuery(undefined, {
    enabled: !isTargetMode,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    refetchInterval: (data) => {
      const recentlyCreated =
        data?.createdAt != null &&
        Date.now() - new Date(data.createdAt).getTime() <= 30_000;
      const resolvingAddress =
        recentlyCreated &&
        ((data.checkInLat != null && !data.checkInAddress) ||
          (data.checkOutLat != null && !data.checkOutAddress));
      if (resolvingAddress) return 1_500;
      const onDuty = Boolean(data?.checkInTime && !data?.checkOutTime);
      return onDuty && getISTDateParts(new Date()).hour >= 19 ? 60_000 : false;
    },
  });

  const targetTodayAttendance = useMemo(() => {
    if (!isTargetMode || !targetMonthData?.logs) return null;
    return (
      targetMonthData.logs.find((l) => {
        const dStr =
          l.date instanceof Date
            ? l.date.toISOString().slice(0, 10)
            : String(l.date).slice(0, 10);
        return dStr === todayISTStr;
      }) ?? null
    );
  }, [isTargetMode, targetMonthData?.logs, todayISTStr]);

  const todayAttendance = isTargetMode ? targetTodayAttendance : selfTodayAttendance;

  const { data: selfProfile } = trpc.employee.myIdCard.useQuery(undefined, {
    enabled: !isTargetMode && !propName,
    staleTime: 10 * 60_000,
  });

  const displayName =
    propName ??
    (selfProfile ? `${selfProfile.firstName} ${selfProfile.lastName}` : session?.user?.name ?? "");

  // Check in/out state
  const [busy, setBusy] = useState(false);
  const [punchPhase, setPunchPhase] = useState<"idle" | "locating" | "saving">("idle");
  const [punchError, setPunchError] = useState("");
  const punchLockRef = useRef(false);

  useEffect(() => {
    if (isTargetMode) return;
    startPunchLocationPrewarm();
    return () => stopPunchLocationPrewarm();
  }, [isTargetMode]);

  const checkInMutation = trpc.attendance.checkIn.useMutation({
    onSuccess: () => {
      void utils.attendance.today.invalidate();
      void utils.attendance.myMonth.invalidate();
      void utils.attendance.myRecentWeek.invalidate();
      if (targetEmployeeId) {
        void utils.attendance.forEmployeeMonth.invalidate({ employeeId: targetEmployeeId });
      }
      setPunchError("");
    },
    onError: (err) => {
      setPunchError(userFacingErrorMessage(err));
    },
  });

  const savePush = trpc.attendance.savePushSubscription.useMutation();

  const checkOutMutation = trpc.attendance.checkOut.useMutation({
    onSuccess: () => {
      void utils.attendance.today.invalidate();
      void utils.attendance.myMonth.invalidate();
      void utils.attendance.myRecentWeek.invalidate();
      if (targetEmployeeId) {
        void utils.attendance.forEmployeeMonth.invalidate({ employeeId: targetEmployeeId });
      }
      setPunchError("");
    },
    onError: (err) => {
      setPunchError(userFacingErrorMessage(err));
    },
  });

  const isOnDuty = Boolean(
    todayAttendance?.checkInTime && !todayAttendance?.checkOutTime
  );
  const hasCompletedSession = Boolean(
    todayAttendance?.checkInTime && todayAttendance?.checkOutTime
  );

  const displaySiteName = isTargetMode
    ? propSiteName || "Realty Smartz Pvt Ltd"
    : currentUserWorkLoc?.sites && currentUserWorkLoc.sites.length > 1
      ? `Office or ${currentUserWorkLoc.assigned?.name ?? "assigned site"}`
      : currentUserWorkLoc?.name ?? "Realty Smartz Pvt Ltd";

  async function handlePunch(mode: "in" | "out") {
    if (punchLockRef.current || busy) return;
    punchLockRef.current = true;
    if (mode === "in") void subscribeToLocationReminders(savePush.mutateAsync).catch(() => { });
    setPunchError("");
    setBusy(true);
    setPunchPhase("locating");

    try {
      let fix = await acquirePunchFix();
      if (Date.now() - fix.timestamp > 120_000) {
        clearStoredPunchFix();
        fix = await acquirePunchFix({ forceFresh: true });
      }
      const lat = fix.lat;
      const lng = fix.lng;
      const isMockLocation = await getNativeMockLocationFlag(fix);

      if (isMockLocation) {
        setPunchError("Fake GPS / Mock Location detected! Please disable fake GPS or mock location apps in your device settings to clock in/out.");
        setPunchPhase("idle");
        setBusy(false);
        return;
      }

      setPunchPhase("saving");
      const payload = {
        lat,
        lng,
        address: `${lat.toFixed(5)}, ${lng.toFixed(5)}`,
        accuracyM: fix.accuracy,
        fixTimestamp: getServerAdjustedFixTimestamp(fix.timestamp),
        isMockLocation,
      };

      if (mode === "in") {
        await checkInMutation.mutateAsync(payload);
        const timeStr = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        void startNativeDutyTracking({
          employeeId: session?.user?.id,
          employeeEmail: session?.user?.email ?? undefined,
        });
        void notifyClockIn({
          employeeName: session?.user?.name || undefined,
          timeStr,
          locationName: "Realty Smartz Pvt Ltd",
        });
      } else {
        await checkOutMutation.mutateAsync(payload);
        const timeStr = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        void stopNativeDutyTracking();
        void notifyClockOut({
          employeeName: session?.user?.name || undefined,
          timeStr,
        });
      }
    } catch (err: unknown) {
      clearStoredPunchFix();
      const message = geolocationErrorMessage(err);
      setPunchError(message);
      if (!(err instanceof TRPCClientError)) toast("error", message);
    } finally {
      punchLockRef.current = false;
      setBusy(false);
      setPunchPhase("idle");
    }
  }

  // Attendance Records for table (Sorted by date desc)
  const logs = useMemo(() => {
    const list = monthData?.logs ?? [];
    return [...list].sort(
      (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
    );
  }, [monthData?.logs]);

  // Calendar Month Stats calculation
  const stats = useMemo(() => {
    const totalDays = logs.length;
    const presentCount = logs.filter((l) => l.status === "PRESENT").length;
    const lateCount = logs.filter((l) => l.status === "LATE").length;
    const halfDayCount = logs.filter((l) => l.status === "HALF_DAY").length;
    const onLeaveCount = logs.filter((l) => l.status === "ON_LEAVE").length;
    const absentCount = logs.filter((l) => l.status === "ABSENT").length;
    const paidLeaveDays = monthData?.summary?.paidLeaveDays ?? onLeaveCount;
    const unpaidLeaveDays = monthData?.summary?.unpaidLeaveDays ?? 0;
    const leaveDaysTotal = monthData?.summary?.leaveDaysTotal ?? onLeaveCount;
    const workedDays = logs.filter(
      (l) => ["PRESENT", "LATE", "HALF_DAY"].includes(l.status) && (l.totalHours || 0) > 0
    ).length;
    const totalHours = Math.round(
      logs.reduce((acc, l) => acc + (l.totalHours || 0), 0) * 10
    ) / 10;
    const avgDailyHours = workedDays > 0 ? (totalHours / workedDays).toFixed(1) : "0.0";

    // Punctuality & Compensation Deduction calculation:
    // • 3 lates (>10:30 AM) = 0.5 day cut
    // • Half Day (>11:00 AM) = 0.5 day cut
    // • Absence = 1.0 day cut
    // • Unpaid Leave (LOP) = unpaidLeaveDays
    const lateCutDays = Math.floor(lateCount / 3) * 0.5;
    const halfDayCutDays = halfDayCount * 0.5;
    const absentCutDays = absentCount * 1.0;
    const unpaidLeaveCutDays = unpaidLeaveDays;
    const totalDeductionDays = lateCutDays + halfDayCutDays + absentCutDays + unpaidLeaveCutDays;
    const latesToNextCut = 3 - (lateCount % 3);

    return {
      totalDays,
      presentCount,
      lateCount,
      halfDayCount,
      onLeaveCount,
      paidLeaveDays,
      unpaidLeaveDays,
      leaveDaysTotal,
      absentCount,
      totalHours,
      avgDailyHours,
      lateCutDays,
      halfDayCutDays,
      absentCutDays,
      unpaidLeaveCutDays,
      totalDeductionDays,
      latesToNextCut,
    };
  }, [logs, monthData?.summary]);

  const displayedLogs = useMemo(() => {
    if (logStatusFilter === "ABSENT") {
      return logs.filter((l) => l.status === "ABSENT");
    }
    if (logStatusFilter === "ON_LEAVE") {
      return logs.filter((l) => l.status === "ON_LEAVE" || Boolean(l.leaveTypeName));
    }
    if (logStatusFilter === "LATE_HALF") {
      return logs.filter((l) => l.status === "LATE" || l.status === "HALF_DAY");
    }
    return logs;
  }, [logs, logStatusFilter]);

  // Initials for avatar
  const initials = useMemo(() => {
    const parts = displayName.trim().split(" ");
    if (parts.length >= 2) {
      return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    }
    return displayName.slice(0, 2).toUpperCase() || "HA";
  }, [displayName]);

  return (
      <div className="w-full max-w-full overflow-x-hidden space-y-6 text-[var(--ink)]">
        {/* 1. Profile & Workplace Cards */}
        {!hideHeaderBanner && (
          <div className="space-y-3">
            {/* User Info Bar */}
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-[4px] bg-[#2B2FD1] text-white flex items-center justify-center font-bold text-sm shrink-0 select-none">
                {initials}
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[15px] font-bold text-[var(--ink)]">{displayName}</span>
                <span className="inline-flex items-center rounded-full bg-[#E8F8F0] px-2.5 py-0.5 text-[10px] font-semibold text-[#1FA36A] border border-[#1FA36A]/20">
                  Full time
                </span>
              </div>
            </div>

            {/* Workplace Card */}
            <div className="border border-[var(--line)] rounded-[4px] p-3.5 bg-[var(--card)] flex items-center gap-3">
              <MapPin className="w-5 h-5 text-[#2B2FD1] shrink-0" />
              <div>
                <span className="text-[11px] text-[var(--muted)] block">Workplace</span>
                <span className="text-[13px] font-semibold text-[var(--ink)] block">{displaySiteName}</span>
              </div>
            </div>
          </div>
        )}

        {/* 2. Attendance Section with Month Switcher */}
        <div className={cn("space-y-3 transition-opacity duration-150", isMonthLoading && "opacity-60")}>
          <div className="flex items-center justify-between">
            <h2 className="text-[16px] font-bold text-[var(--ink)]">Attendance</h2>

            {/* Month Switcher: [ ‹  November 2026  › ] */}
            <div className="flex items-center h-9 border border-[var(--line)] rounded-[4px] bg-[var(--card)] overflow-hidden select-none">
              <button
                type="button"
                onClick={handlePrevMonth}
                className="w-9 h-9 flex items-center justify-center text-[var(--ink)] hover:bg-[var(--soft)] transition-colors cursor-pointer"
                aria-label="Previous month"
              >
                <ChevronLeft className="w-4 h-4 stroke-[1.8]" />
              </button>
              <span className="min-w-[116px] text-center text-[13px] font-semibold text-[var(--ink)] px-1">
                {monthLabel}
              </span>
              <button
                type="button"
                onClick={handleNextMonth}
                disabled={isCurrentMonth}
                className={cn(
                  "w-9 h-9 flex items-center justify-center text-[var(--ink)] transition-colors",
                  isCurrentMonth ? "opacity-30 cursor-not-allowed" : "hover:bg-[var(--soft)] cursor-pointer"
                )}
                aria-label="Next month"
              >
                <ChevronRight className="w-4 h-4 stroke-[1.8]" />
              </button>
            </div>
          </div>

          {/* 6 Stat Tiles (includes Absent & Leave) */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {/* Present */}
            <div className="border border-[var(--line)] border-l-[3px] border-l-[#1FA36A] rounded-[4px] p-3.5 bg-[var(--card)]">
              <span className="text-[11px] text-[var(--muted)] block">Present</span>
              <span className="text-[24px] font-bold text-[var(--ink)] block leading-tight my-1">
                {stats.presentCount}
              </span>
              <span className="text-[11px] text-[var(--muted)] block">On duty</span>
            </div>

            {/* Late mark */}
            <div className="border border-[var(--line)] border-l-[3px] border-l-[#D98A00] rounded-[4px] p-3.5 bg-[var(--card)]">
              <span className="text-[11px] text-[var(--muted)] block">Late mark</span>
              <span className="text-[24px] font-bold text-[var(--ink)] block leading-tight my-1">
                {stats.lateCount}
              </span>
              <span className="text-[11px] text-[var(--muted)] block">After 10:30 AM</span>
            </div>

            {/* Half day */}
            <div className="border border-[var(--line)] border-l-[3px] border-l-[#EA580C] rounded-[4px] p-3.5 bg-[var(--card)]">
              <span className="text-[11px] text-[var(--muted)] block">Half day</span>
              <span className="text-[24px] font-bold text-[var(--ink)] block leading-tight my-1">
                {stats.halfDayCount}
              </span>
              <span className="text-[11px] text-[var(--muted)] block">After 11:00 AM</span>
            </div>

            {/* Absent */}
            <button
              type="button"
              onClick={() => {
                setActiveTab("log");
                setLogStatusFilter((prev) => (prev === "ABSENT" ? "ALL" : "ABSENT"));
              }}
              className={cn(
                "text-left border border-[var(--line)] border-l-[3px] border-l-[#D6283A] rounded-[4px] p-3.5 bg-[var(--card)] transition-colors cursor-pointer hover:bg-[var(--soft)]/40",
                logStatusFilter === "ABSENT" && "ring-1 ring-[#D6283A]/40"
              )}
            >
              <span className="text-[11px] text-[var(--muted)] block">Absent</span>
              <span className="text-[24px] font-bold text-[#D6283A] block leading-tight my-1">
                {stats.absentCount}
              </span>
              <span className="text-[11px] text-[var(--muted)] block">No punch · 1d cut</span>
            </button>

            {/* Leave */}
            <button
              type="button"
              onClick={() => {
                setActiveTab("log");
                setLogStatusFilter((prev) => (prev === "ON_LEAVE" ? "ALL" : "ON_LEAVE"));
              }}
              className={cn(
                "text-left border border-[var(--line)] border-l-[3px] border-l-[#0284C7] rounded-[4px] p-3.5 bg-[var(--card)] transition-colors cursor-pointer hover:bg-[var(--soft)]/40",
                logStatusFilter === "ON_LEAVE" && "ring-1 ring-[#0284C7]/40"
              )}
            >
              <span className="text-[11px] text-[var(--muted)] block">Leave</span>
              <span className="text-[24px] font-bold text-[#0284C7] block leading-tight my-1">
                {stats.leaveDaysTotal}
              </span>
              <span className="text-[11px] text-[var(--muted)] block truncate">
                {stats.leaveDaysTotal > 0
                  ? `${stats.paidLeaveDays} Paid · ${stats.unpaidLeaveDays} Unpaid`
                  : "Approved leave"}
              </span>
            </button>

            {/* Compensation */}
            <div className="border border-[var(--line)] border-l-[3px] border-l-[#2B2FD1] rounded-[4px] p-3.5 bg-[var(--card)]">
              <span className="text-[11px] text-[var(--muted)] block">Compensation</span>
              <span className="text-[24px] font-bold text-[#2B2FD1] block leading-tight my-1">
                {stats.totalDeductionDays > 0 ? `-${stats.totalDeductionDays}d` : "0d"}
              </span>
              <span className="text-[11px] text-[var(--muted)] block">Days adjusted</span>
            </div>
          </div>
        </div>

        {/* 3. Compensation Breakdown Section */}
        <div className={cn("space-y-3 transition-opacity duration-150", isMonthLoading && "opacity-60")}>
          <div className="flex items-center justify-between">
            <h2 className="text-[16px] font-bold text-[var(--ink)]">Compensation breakdown</h2>
            <span className="text-[12px] text-[var(--muted)]">{monthLabel}</span>
          </div>

          <div className="border border-[var(--line)] rounded-[4px] bg-[var(--card)] divide-y divide-[var(--line)]">
            {/* Summary Row */}
            <div className="flex items-center justify-between p-3.5">
              <span className="text-[13px] font-semibold text-[var(--ink)]">Summary</span>
              <span className="text-[12px] font-semibold text-[#2B2FD1] bg-[#ECECFB] px-2 py-0.5 rounded-[2px]">
                -{stats.totalDeductionDays} days
              </span>
            </div>

            {/* Late rule */}
            <div className="p-3.5 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[13px] font-semibold text-[var(--ink)]">Late rule</span>
                <span className="text-[13px] font-semibold text-[#2B2FD1]">-{stats.lateCutDays} days</span>
              </div>
              <p className="text-[12px] text-[var(--muted)] leading-relaxed">
                3 lates = 0.5 day. You have {stats.lateCount} late{stats.lateCount === 1 ? "" : "s"}, {stats.latesToNextCut} more to the next adjustment.
              </p>
              {/* 3-segment progress indicator */}
              <div className="flex gap-1.5 h-1.5 w-full mt-2">
                {[1, 2, 3].map((seg) => {
                  const countInCycle = stats.lateCount % 3;
                  const isFilled = countInCycle >= seg;
                  return (
                    <div
                      key={seg}
                      className={cn(
                        "flex-1 h-full rounded-[1px] transition-colors",
                        isFilled ? "bg-[#D98A00]" : "bg-[#E6E7EA]"
                      )}
                    />
                  );
                })}
              </div>
            </div>

            {/* Half day */}
            <div className="p-3.5 space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-[13px] font-semibold text-[var(--ink)]">Half day</span>
                <span className="text-[13px] font-semibold text-[#2B2FD1]">-{stats.halfDayCutDays} days</span>
              </div>
              <p className="text-[12px] text-[var(--muted)] leading-relaxed">
                Check-in after 11:00 AM = 0.5 day. You have {stats.halfDayCount} half day{stats.halfDayCount === 1 ? "" : "s"}.
              </p>
            </div>

            {/* Absent */}
            <div className="p-3.5 space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-[13px] font-semibold text-[var(--ink)]">Absent</span>
                <span className="text-[13px] font-semibold text-[#D6283A]">
                  {stats.absentCutDays > 0 ? `-${stats.absentCutDays} days` : "0 days"}
                </span>
              </div>
              <p className="text-[12px] text-[var(--muted)] leading-relaxed">
                Unexcused absent day (no check-in &amp; no approved leave) = 1.0 day. You have {stats.absentCount} absent day{stats.absentCount === 1 ? "" : "s"}.
              </p>
            </div>

            {/* Approved Leave */}
            <div className="p-3.5 space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-[13px] font-semibold text-[var(--ink)]">Approved leave</span>
                <span
                  className={cn(
                    "text-[13px] font-semibold",
                    stats.unpaidLeaveCutDays > 0 ? "text-[#D6283A]" : "text-[#1FA36A]"
                  )}
                >
                  {stats.unpaidLeaveCutDays > 0 ? `-${stats.unpaidLeaveCutDays} days (LOP)` : "0 days cut"}
                </span>
              </div>
              <p className="text-[12px] text-[var(--muted)] leading-relaxed">
                {stats.leaveDaysTotal > 0
                  ? `Paid leave: ${stats.paidLeaveDays} day${stats.paidLeaveDays === 1 ? "" : "s"} · Unpaid leave (LOP): ${stats.unpaidLeaveDays} day${stats.unpaidLeaveDays === 1 ? "" : "s"}.`
                  : `No approved leaves taken in ${monthLabel}.`}
              </p>
            </div>

            {/* Total */}
            <div className="flex items-center justify-between p-3.5">
              <span className="text-[13px] font-bold text-[var(--ink)]">Total</span>
              <span className="text-[13px] font-bold text-[#2B2FD1]">-{stats.totalDeductionDays} days</span>
            </div>
          </div>
        </div>

        {/* 4. Timings Section */}
        <div className={cn("space-y-3 transition-opacity duration-150", isMonthLoading && "opacity-60")}>
          <div className="flex items-center justify-between">
            <h2 className="text-[16px] font-bold text-[var(--ink)]">Timings</h2>
            <span className="text-[12px] text-[var(--muted)]">Shift 10:00 - 19:00</span>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="border border-[var(--line)] rounded-[4px] p-3.5 bg-[var(--card)]">
              <span className="text-[11px] text-[var(--muted)] block">Total gross hours</span>
              <span className="text-[18px] font-bold text-[var(--ink)] block mt-1">
                {formatHoursMinutes(stats.totalHours)}
              </span>
            </div>

            <div className="border border-[var(--line)] rounded-[4px] p-3.5 bg-[var(--card)]">
              <span className="text-[11px] text-[var(--muted)] block">Avg daily hours</span>
              <span className="text-[18px] font-bold text-[var(--ink)] block mt-1">
                {formatHoursMinutes(Number(stats.avgDailyHours))}
              </span>
            </div>
          </div>
        </div>

        {/* 4b. Attendance Regularisation Banner (Self-service: 3/month, clean mobile view) */}
        {!isTargetMode && (
                  <div className="rounded-[4px] border border-[var(--line)] bg-[var(--card)] p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="space-y-1.5 min-w-0 flex-1">
                      <div className="flex items-center justify-between sm:justify-start flex-wrap gap-2">
                        <h2 className="text-[14px] sm:text-[15px] font-bold text-[var(--ink)] flex items-center gap-1.5">
                          <FileEdit className="w-4 h-4 text-[#2B2FD1] shrink-0" />
                          <span>Attendance Regularisation</span>
                        </h2>
                        <span
                          className={cn(
                            "text-[11px] font-bold px-2 py-0.5 rounded-[2px] border whitespace-nowrap",
                            regQuota.remaining > 0
                              ? "bg-[#ECECFB] text-[#2B2FD1] border-[#2B2FD1]/20"
                              : "bg-rose-50 text-rose-700 border-rose-200"
                          )}
                        >
                          {monthLabel} · {regQuota.remaining} of {regQuota.limit} left
                        </span>
                      </div>
                      <p className="text-[12px] text-[var(--muted)]">
                        Max {regQuota.limit} regularisations per month with mandatory remarks.
                      </p>
                        <div className="flex items-center gap-1.5 pt-0.5">
                          {Array.from({ length: regQuota.limit }).map((_, i) => (
                            <span
                              key={i}
                              className={cn(
                                "h-1.5 flex-1 max-w-[40px] rounded-[1px] transition-colors",
                                i < regQuota.used
                                  ? regQuota.remaining === 0
                                    ? "bg-[#D6283A]"
                                    : "bg-[#2B2FD1]"
                                  : "bg-[#E6E7EA]"
                              )}
                            />
                          ))}
                            <span className="text-[11px] font-medium text-[var(--muted)] ml-1 whitespace-nowrap">
                              {regQuota.used}/{regQuota.limit} used
                            </span>
                        </div>
                      </div>

                        <div className="w-full sm:w-auto shrink-0">
                          <Button
                            type="button"
                            onClick={() => {
                              setEmpRegPrefill({ date: todayISTStr, status: "PRESENT" });
                              setEmpRegModalOpen(true);
                            }}
                            disabled={regQuota.remaining <= 0}
                            className={cn(
                              "w-full sm:w-auto h-9 px-4 text-xs font-bold rounded-[4px] gap-1.5 justify-center",
                              regQuota.remaining > 0
                                ? "bg-[#2B2FD1] hover:bg-[#2326b5] text-white"
                                : "bg-neutral-200 text-neutral-500 cursor-not-allowed"
                            )}
                          >
                            <FileEdit className="w-3.5 h-3.5 shrink-0" />
                            <span>{regQuota.remaining > 0 ? "Apply Regularisation" : "Monthly Limit Reached (3/3)"}</span>
                          </Button>
                        </div>
                      </div>
      )}

                      {/* 5. Logs & Records Table */}
                      <div className="rounded-[4px] border border-[var(--line)] bg-[var(--card)] overflow-hidden">
                        {/* Table Header & Month Filter Pills */}
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between border-b border-[var(--line)] px-3.5 sm:px-4 py-3 gap-3 bg-[var(--soft)]/50">
                              <div className="flex flex-col sm:flex-row sm:items-center gap-2 min-w-0">
                                <h2 className="text-sm font-bold text-[var(--ink)]">Logs & Records</h2>
                                  <div className={cn(
                                    "grid w-full sm:w-auto sm:inline-flex items-center rounded-[4px] border border-[var(--line)] p-0.5 bg-[var(--field)] text-[11px] sm:text-xs sm:ml-2",
                                    !isTargetMode ? "grid-cols-3" : "grid-cols-2"
                                  )}>
                                    <button
                                      type="button"
                                      onClick={() => setActiveTab("log")}
                                      className={cn(
                                        "px-2 sm:px-3 py-1.5 sm:py-1 rounded-[2px] font-semibold transition-colors cursor-pointer text-center truncate",
                                        activeTab === "log"
                                          ? "bg-[var(--accent)] text-white"
                                          : "text-[var(--muted)] hover:text-[var(--ink)]"
                                      )}
                                    >
                                      Attendance Log
                                    </button>
                                    {!isTargetMode && (
                                      <button
                                        type="button"
                                        onClick={() => setActiveTab("regularisations")}
                                        className={cn(
                                          "px-2 sm:px-3 py-1.5 sm:py-1 rounded-[2px] font-semibold transition-colors cursor-pointer flex items-center justify-center gap-1 truncate",
                                          activeTab === "regularisations"
                                            ? "bg-[var(--accent)] text-white"
                                            : "text-[var(--muted)] hover:text-[var(--ink)]"
                                        )}
                                      >
                                        <span className="truncate">Regularisations</span>
                                        {(myRegData?.requests?.length ?? 0) > 0 && (
                                          <span
                                            className={cn(
                                              "px-1.5 py-0.2 rounded-full text-[10px] font-bold shrink-0",
                                              activeTab === "regularisations"
                                                ? "bg-white/20 text-white"
                                                : "bg-[#ECECFB] text-[#2B2FD1]"
                                            )}
                                          >
                                            {myRegData?.requests?.length}
                                          </span>
                                        )}
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => setActiveTab("shifts")}
                                      className={cn(
                                        "px-2 sm:px-3 py-1.5 sm:py-1 rounded-[2px] font-semibold transition-colors cursor-pointer text-center truncate",
                                        activeTab === "shifts"
                                          ? "bg-[var(--accent)] text-white"
                                          : "text-[var(--muted)] hover:text-[var(--ink)]"
                                      )}
                                    >
                                      Shifts
                                    </button>
                                  </div>
                                </div>

                                {/* Month Pills for quick table jump */}
                                <div className="flex items-center gap-1.5 overflow-x-auto text-[11px] font-bold">
                                  {availablePeriods.map((p) => {
                                    const isActive = selectedYear === p.year && selectedMonth === p.month;
                                    return (
                                      <button
                                        key={p.key}
                                        type="button"
                                        onClick={() => {
                                          setSelectedMonth(p.month);
                                          setSelectedYear(p.year);
                                        }}
                                        className={cn(
                                          "px-2.5 py-1 rounded-[2px] transition-all font-semibold text-[11px] whitespace-nowrap cursor-pointer",
                                          isActive
                                            ? "bg-[#2B2FD1] text-white shadow-xs"
                                            : "bg-[var(--soft)] text-[var(--muted)] hover:text-[var(--ink)] border border-[var(--line)]"
                                        )}
                                      >
                                        {p.label}
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>

                              {/* Table Content */}
                              {activeTab === "regularisations" && !isTargetMode ? (
                                  <div className="p-3 sm:p-4 space-y-3">
                                    {(myRegData?.requests ?? []).length === 0 ? (
                                        <div className="py-8 text-center space-y-1.5">
                                          <FileEdit className="w-7 h-7 text-[var(--muted)]/40 mx-auto" />
                                          <p className="text-sm font-bold text-[var(--ink)]">
                                            No regularisation requests in {monthLabel}
                                          </p>
                                          <p className="text-xs text-[var(--muted)]">
                                            {regQuota.remaining} of {regQuota.limit} requests available for {monthLabel}
                                          </p>
                                        </div>
                                        ) : (
                                        <div className="space-y-2.5">
                                          {(myRegData?.requests ?? []).map((req) => (
                                            <div
                                              key={req.id}
                                              className="rounded-[4px] border border-[var(--line)] bg-[var(--field)] p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 min-w-0"
                                            >
                                                  <div className="space-y-1.5 min-w-0 flex-1">
                                                    <div className="flex flex-wrap items-center gap-1.5">
                                                      <span className="text-xs font-bold text-[var(--ink)]">
                                                        {formatDateIST(req.attendanceDate)}
                                                      </span>
                                                        <span className="text-[10px] sm:text-[11px] font-semibold text-[#2B2FD1] bg-[#ECECFB] px-2 py-0.5 rounded-[2px]">
                                                          {req.requestedStatus === "HALF_DAY" ? "Half Day" : "Full Day"} ·{" "}
                                                          {req.requestedCheckIn || "10:00"} – {req.requestedCheckOut || "19:00"}
                                                        </span>
                                                        <span
                                                          className={cn(
                                                            "text-[10px] font-bold px-2 py-0.5 rounded-[2px] border uppercase",
                                                            req.status === "APPROVED" && "bg-emerald-50 text-emerald-700 border-emerald-200",
                                                            req.status === "PENDING" && "bg-amber-50 text-amber-800 border-amber-200",
                                                            req.status === "REJECTED" && "bg-rose-50 text-rose-700 border-rose-200",
                                                            req.status === "CANCELLED" && "bg-neutral-100 text-neutral-600 border-neutral-200"
                                                          )}
                                                        >
                                                          {req.status}
                                                        </span>
                                                    </div>
                                                    {req.reasonCategory && (
                                                      <p className="text-[11px] font-semibold text-[var(--ink)]">
                                                        {req.reasonCategory}
                                                      </p>
                                                    )}
                                                    <p className="text-xs text-[var(--muted)] break-words">
                                                      <span className="font-semibold text-[var(--ink)]">Remarks:</span> {req.remarks}
                                                    </p>
                                                    {req.reviewerNote && (
                                                        <p className="text-[11px] text-[var(--ink)] bg-[var(--card)] px-2.5 py-1.5 rounded border border-[var(--line)] break-words">
                                                          <span className="font-semibold">
                                                            {req.reviewedByName ? `${req.reviewedByName}:` : "Reviewer Note:"}
                                                          </span>{" "}
                                                          {req.reviewerNote}
                                                        </p>
                          )}
                                                      </div>

                        {req.status === "PENDING" && (
                                                      <button
                                                        type="button"
                                                        disabled={cancelRegMutation.isPending}
                                                        onClick={() => cancelRegMutation.mutate({ id: req.id })}
                                                        className="inline-flex items-center justify-center gap-1 w-full sm:w-auto shrink-0 px-3 py-1.5 rounded-[4px] border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                                                      >
                                                        <XCircle className="w-3.5 h-3.5" />
                                                        <span>Cancel Request</span>
                                                      </button>
                                                    )}
                                                  </div>
                    ))}
                                                </div>
                )}
                                              </div>
                                              ) : activeTab === "shifts" ? (
                                              <div className="p-5 space-y-2 text-xs text-[var(--muted)]">
                                                <p className="font-bold text-[var(--ink)] text-sm">Standard General Shift</p>
                                                <p>Working Hours: 10:00 AM – 07:00 PM IST (9h gross) · Weekly Off: Tuesday</p>
                                                <p>Late Grace: Up to 10:30 AM · Check-in after 11:00 AM counts as Half Day</p>
                                              </div>
                                              ) : (
                                                <>
                                                  {/* Quick Status Filter Strip */}
                                                  <div className="flex items-center gap-1.5 px-3.5 sm:px-4 py-2.5 border-b border-[var(--line)] bg-[var(--field)] overflow-x-auto text-[11px] font-semibold">
                                                    {(
                                                      [
                                                        { key: "ALL", label: `All (${logs.length})` },
                                                        { key: "ABSENT", label: `Absent (${stats.absentCount})` },
                                                        { key: "ON_LEAVE", label: `Leave (${stats.onLeaveCount})` },
                                                        { key: "LATE_HALF", label: `Late / Half (${stats.lateCount + stats.halfDayCount})` },
                                                      ] as const
                                                    ).map((pill) => (
                                                      <button
                                                        key={pill.key}
                                                        type="button"
                                                        onClick={() => setLogStatusFilter(pill.key)}
                                                        className={cn(
                                                          "px-2.5 py-1 rounded-[2px] whitespace-nowrap transition-colors cursor-pointer",
                                                          logStatusFilter === pill.key
                                                            ? "bg-[#2B2FD1] text-white"
                                                            : "bg-[var(--card)] text-[var(--muted)] hover:text-[var(--ink)] border border-[var(--line)]"
                                                        )}
                                                      >
                                                        {pill.label}
                                                      </button>
                                                    ))}
                                                  </div>

                                                  {/* Mobile Card View */}
                                                  <div className="md:hidden divide-y divide-[var(--line)]">
                                                    {isMonthLoading ? (
                                                      <div className="py-10 text-center text-xs text-[var(--muted)]">
                                                        Loading attendance logs for {monthLabel}...
                                                      </div>
                                                    ) : displayedLogs.length === 0 ? (
                                                      <div className="py-10 text-center text-xs text-[var(--muted)]">
                                                        No attendance records for {monthLabel}.
                                                      </div>
                                                    ) : (
                                                      displayedLogs.map((log) => {
                                                        const dateStr = formatDateIST(log.date);
                                                        const isCheckedIn = Boolean(log.checkInTime);
                                                        const hours = log.totalHours != null ? `${log.totalHours}h` : "—";
                                                        const rawDateStr =
                                                          log.date instanceof Date
                                                            ? log.date.toISOString().slice(0, 10)
                                                            : String(log.date).slice(0, 10);
                                                        const punches =
                                                          "punches" in log && Array.isArray(log.punches) ? log.punches : [];
                                                        const firstIn = punches[0]?.checkInTime ?? log.checkInTime;
                                                        const existingReg = !isTargetMode ? regByDateMap.get(rawDateStr) : undefined;
                                                        const statusLabel =
                                                          log.status === "PRESENT"
                                                            ? "Present"
                                                            : log.status === "LATE"
                                                              ? "Late Mark"
                                                              : log.status === "HALF_DAY"
                                                                ? "Half Day"
                                                                : log.status === "ON_LEAVE"
                                                                  ? log.leaveIsPaid === false
                                                                    ? "Unpaid Leave"
                                                                    : "On Leave"
                                                                  : "Absent";

                                                        return (
                                                          <div key={`mob-${log.id}`} className="p-3.5 space-y-2.5 bg-[var(--card)]">
                                                            <div className="flex items-center justify-between gap-2">
                                                              <div className="min-w-0">
                                                                <span className="text-xs font-bold text-[var(--ink)] block">{dateStr}</span>
                                                                {(log.status === "ON_LEAVE" || log.status === "ABSENT" || log.leaveTypeName) && log.notes && (
                                                                  <span className="text-[10px] text-[var(--muted)] block truncate">
                                                                    {log.notes}
                                                                  </span>
                                                                )}
                                                              </div>
                                                              <span
                                                                className={cn(
                                                                  "px-2 py-0.5 rounded-[2px] text-[10px] font-bold border inline-block shrink-0",
                                                                  log.status === "PRESENT" && "bg-emerald-50 text-emerald-700 border-emerald-200",
                                                                  log.status === "LATE" && "bg-amber-50 text-amber-800 border-amber-200",
                                                                  log.status === "HALF_DAY" && "bg-orange-50 text-orange-800 border-orange-200",
                                                                  log.status === "ON_LEAVE" && "bg-blue-50 text-blue-700 border-blue-200",
                                                                  log.status === "ABSENT" && "bg-rose-50 text-rose-700 border-rose-200"
                                                                )}
                                                              >
                                                                {statusLabel}
                                                              </span>
                                                            </div>

                                                            <div className="grid grid-cols-3 gap-2 text-[11px] bg-[var(--field)] border border-[var(--line)] rounded-[4px] p-2">
                                                              <div>
                                                                <span className="text-[10px] text-[var(--muted)] block">Clock In</span>
                                                                <span className="font-semibold text-[var(--ink)]">
                                                                  {firstIn ? formatTimeIST(firstIn) : "—"}
                                                                </span>
                                                              </div>
                                                              <div>
                                                                <span className="text-[10px] text-[var(--muted)] block">Clock Out</span>
                                                                <span className="font-semibold text-[var(--ink)]">
                                                                  {log.checkOutTime
                                                                    ? formatTimeIST(log.checkOutTime)
                                                                    : isCheckedIn
                                                                      ? "Active"
                                                                      : "—"}
                                                                </span>
                                                              </div>
                                                              <div className="text-right">
                                                                <span className="text-[10px] text-[var(--muted)] block">Hours</span>
                                                                <span className="font-semibold text-[var(--ink)]">{hours}</span>
                                                              </div>
                                                            </div>

                                                            <div className="flex items-center justify-between gap-2 pt-0.5">
                                                              <div>
                                                                {isCheckedIn && (
                                                                  <button
                                                                    type="button"
                                                                    onClick={() => setMapModalDate(rawDateStr)}
                                                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[2px] text-[11px] font-semibold text-[#2B2FD1] bg-[#ECECFB] cursor-pointer"
                                                                  >
                                                                    <MapPin className="h-3 w-3" />
                                                                    <span>Map</span>
                                                                  </button>
                                                                )}
                                                              </div>
                                                              <div>
                                                                {canManage && isTargetMode ? (
                                                                  <button
                                                                    type="button"
                                                                    onClick={() =>
                                                                      setRegulariseTarget({
                                                                        employeeId: targetEmployeeId ?? session?.user?.id ?? "",
                                                                        employeeName: displayName,
                                                                        date: rawDateStr,
                                                                        currentStatus: log.status,
                                                                        currentCheckIn: log.checkInTime,
                                                                        currentCheckOut: log.checkOutTime,
                                                                        currentHours: log.totalHours,
                                                                        existingNotes: log.notes,
                                                                      })
                                                                    }
                                                                    className="px-2.5 py-1 rounded-[2px] border border-[#2B2FD1]/30 bg-[#ECECFB] text-[11px] font-semibold text-[#2B2FD1] cursor-pointer"
                                                                  >
                                                                    Regularise
                                                                  </button>
                                                                ) : !isTargetMode ? (
                                                                  existingReg?.status === "PENDING" ? (
                                                                    <span className="inline-flex items-center px-2 py-0.5 rounded-[2px] text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
                                                                      Req Pending
                                                                    </span>
                                                                  ) : existingReg?.status === "APPROVED" || log.notes?.includes("[Regularised:") ? (
                                                                    <span className="inline-flex items-center px-2 py-0.5 rounded-[2px] text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                                                      Regularised
                                                                    </span>
                                                                  ) : log.status !== "ON_LEAVE" && rawDateStr <= todayISTStr ? (
                                                                    <button
                                                                      type="button"
                                                                      disabled={regQuota.remaining <= 0}
                                                                      onClick={() => {
                                                                        setEmpRegPrefill({
                                                                          date: rawDateStr,
                                                                          status: log.status === "HALF_DAY" ? "HALF_DAY" : "PRESENT",
                                                                          checkIn: "10:00",
                                                                          checkOut: log.status === "HALF_DAY" ? "14:30" : "19:00",
                                                                        });
                                                                        setEmpRegModalOpen(true);
                                                                      }}
                                                                      className="px-2.5 py-1 rounded-[2px] border border-[#2B2FD1]/30 bg-[#ECECFB] text-[11px] font-semibold text-[#2B2FD1] disabled:opacity-40 cursor-pointer"
                                                                    >
                                                                      Regularise
                                                                    </button>
                                                                  ) : null
                                                                ) : null}
                                                              </div>
                                                            </div>
                                                          </div>
                                                        );
                                                      })
                                                    )}
                                                  </div>

                                                  {/* Desktop Table View */}
                                                  <div className="hidden md:block overflow-x-auto w-full">
                                                    <table className="w-full text-left text-xs border-collapse">
                                                      <thead>
                                                        <tr className="border-b border-[var(--line)] bg-[var(--soft)] text-[11px] font-bold text-[var(--muted)]">
                                                          <th className="py-3 px-4 w-[160px]">Date</th>
                                                          <th className="py-3 px-4 min-w-[200px]">Attendance Visual</th>
                                                          <th className="py-3 px-4 w-[100px]">Gross Hours</th>
                                                          <th className="py-3 px-4 w-[100px]">Effective Hours</th>
                                                          <th className="py-3 px-4 w-[110px]">Clock In</th>
                                                          <th className="py-3 px-4 w-[110px]">Clock Out</th>
                                                          <th className="py-3 px-4 w-[90px] text-center">Map View</th>
                                                          <th className="py-3 px-4 w-[100px] text-right">Status</th>
                                                          {(canManage || !isTargetMode) && (
                                                            <th className="py-3 px-4 w-[120px] text-right">Action</th>
                                                          )}
                                                        </tr>
                                                      </thead>
                                                      <tbody className="divide-y divide-[var(--line)]">
                                                        {isMonthLoading ? (
                                                          <tr>
                                                            <td colSpan={canManage || !isTargetMode ? 9 : 8} className="py-12 text-center text-[var(--muted)]">
                                                              Loading attendance logs for {monthLabel}...
                                                            </td>
                                                          </tr>
                                                        ) : displayedLogs.length === 0 ? (
                                                          <tr>
                                                            <td colSpan={canManage || !isTargetMode ? 9 : 8} className="py-12 text-center text-[var(--muted)]">
                                                              No attendance records for {monthLabel}.
                                                            </td>
                                                          </tr>
                                                        ) : (
                                                          displayedLogs.map((log) => {
                                                            const dateStr = formatDateIST(log.date);
                                                            const isCheckedIn = Boolean(log.checkInTime);
                                                            const isCheckedOut = Boolean(log.checkOutTime);
                                                            const hours = log.totalHours != null ? `${log.totalHours}h` : "—";
                                                            const hoursVal = log.totalHours || (isCheckedIn ? 6 : 0);
                                                            const barWidthPercent = Math.min(100, Math.round((hoursVal / 9) * 100));

                                                            const rawDateStr =
                                                              log.date instanceof Date
                                                                ? log.date.toISOString().slice(0, 10)
                                                                : String(log.date).slice(0, 10);
                                                            const punches =
                                                              "punches" in log && Array.isArray(log.punches) ? log.punches : [];
                                                            const firstIn = punches[0]?.checkInTime ?? log.checkInTime;
                                                            const isExpanded = expandedLogId === log.id;

                                                            return (
                                                              <Fragment key={log.id}>
                                                                <tr className="hover:bg-[var(--soft)]/50 transition-colors">
                                                                  {/* Date */}
                                                                  <td className="py-3 px-4 font-semibold text-[var(--ink)] whitespace-nowrap">
                                                                    <div>{dateStr}</div>
                                                                    {(log.status === "ON_LEAVE" || log.status === "ABSENT" || log.leaveTypeName) && log.notes && (
                                                                      <div className="text-[10px] font-normal text-[var(--muted)] max-w-[160px] truncate">
                                                                        {log.notes}
                                                                      </div>
                                                                    )}
                                                                    {punches.length > 1 && (
                                                                      <button
                                                                        type="button"
                                                                        onClick={() => setExpandedLogId(isExpanded ? null : log.id)}
                                                                        className="mt-1 flex items-center gap-0.5 text-[10px] font-bold text-[#2B2FD1] hover:underline"
                                                                      >
                                                                        {punches.length} punches
                                                                        <ChevronRight
                                                                          className={cn("h-3 w-3 transition-transform", isExpanded && "rotate-90")}
                                                                        />
                                                                      </button>
                                                                    )}
                                                                  </td>

                                                                  {/* Visual Timeline Bar */}
                                                                  <td className="py-3 px-4">
                                                                    <div className="w-full max-w-[240px]">
                                                                      <div className="flex items-center justify-between text-[10px] text-[var(--muted)] mb-1">
                                                                        <span>{firstIn ? formatTimeIST(firstIn) : "—"}</span>
                                                                        <span>{log.checkOutTime ? formatTimeIST(log.checkOutTime) : isCheckedIn ? "Active" : "—"}</span>
                                                                      </div>
                                                                      <div className="h-2 w-full rounded-full bg-[var(--soft)] overflow-hidden">
                                                                        {isCheckedIn && (
                                                                          <div
                                                                            className="h-full rounded-full bg-[#1FA36A] transition-all"
                                                                            style={{ width: `${barWidthPercent}%` }}
                                                                          />
                                                                        )}
                                                                      </div>
                                                                    </div>
                                                                  </td>

                                                                  {/* Gross Hours */}
                                                                  <td className="py-3 px-4 font-semibold text-[var(--ink)]">{hours}</td>

                                                                  {/* Effective Hours */}
                                                                  <td className="py-3 px-4 font-semibold text-[var(--muted)]">{hours}</td>

                                                                  {/* Clock In */}
                                                                  <td className="py-3 px-4 text-[var(--ink)]">
                                                                    {firstIn ? (
                                                                      <span className="font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-[2px] border border-emerald-200">
                                                                        {formatTimeIST(firstIn)}
                                                                      </span>
                                                                    ) : (
                                                                      <span className="text-[var(--muted)]">—</span>
                                                                    )}
                                                                  </td>

                                                                  {/* Clock Out */}
                                                                  <td className="py-3 px-4 text-[var(--ink)]">
                                                                    {log.checkOutTime ? (
                                                                      <span className="font-semibold text-rose-700 bg-rose-50 px-2 py-0.5 rounded-[2px] border border-rose-200">
                                                                        {formatTimeIST(log.checkOutTime)}
                                                                      </span>
                                                                    ) : isCheckedIn ? (
                                                                      <span className="font-semibold text-amber-700 bg-amber-50 px-2 py-0.5 rounded-[2px] border border-amber-200">
                                                                        Active
                                                                      </span>
                                                                    ) : (
                                                                      <span className="text-[var(--muted)]">—</span>
                                                                    )}
                                                                  </td>

                                                                  {/* Map View */}
                                                                  <td className="py-3 px-4 text-center">
                                                                    {isCheckedIn ? (
                                                                      <button
                                                                        type="button"
                                                                        onClick={() => setMapModalDate(rawDateStr)}
                                                                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[2px] text-[11px] font-semibold text-[#2B2FD1] bg-[#ECECFB] hover:bg-[#2B2FD1] hover:text-white transition-colors"
                                                                      >
                                                                        <MapPin className="h-3.5 w-3.5" />
                                                                        <span>Map</span>
                                                                      </button>
                                                                    ) : (
                                                                      <span className="text-[var(--muted)]">—</span>
                                                                    )}
                                                                  </td>

                                                                  {/* Status */}
                                                                  <td className="py-3 px-4 text-right">
                                                                    <span
                                                                      className={cn(
                                                                        "px-2 py-0.5 rounded-[2px] text-[10px] font-bold border inline-block",
                                                                        log.status === "PRESENT" && "bg-emerald-50 text-emerald-700 border-emerald-200",
                                                                        log.status === "LATE" && "bg-amber-50 text-amber-800 border-amber-200",
                                                                        log.status === "HALF_DAY" && "bg-orange-50 text-orange-800 border-orange-200",
                                                                        log.status === "ON_LEAVE" && "bg-blue-50 text-blue-700 border-blue-200",
                                                                        log.status === "ABSENT" && "bg-rose-50 text-rose-700 border-rose-200"
                                                                      )}
                                                                    >
                                                                      {log.status === "PRESENT"
                                                                        ? "Present"
                                                                        : log.status === "LATE"
                                                                          ? "Late Mark"
                                                                          : log.status === "HALF_DAY"
                                                                            ? "Half Day"
                                                                            : log.status === "ON_LEAVE"
                                                                              ? log.leaveIsPaid === false
                                                                                ? "Unpaid Leave"
                                                                                : "On Leave"
                                                                              : "Absent"}
                                                                    </span>
                                                                  </td>

                                                                  {/* Action: Admin Regularise or Employee Self-Regularise */}
                                                                  {canManage && isTargetMode ? (
                                                                    <td className="py-3 px-4 text-right">
                                                                      <button
                                                                        type="button"
                                                                        onClick={() =>
                                                                          setRegulariseTarget({
                                                                            employeeId: targetEmployeeId ?? session?.user?.id ?? "",
                                                                            employeeName: displayName,
                                                                            date: rawDateStr,
                                                                            currentStatus: log.status,
                                                                            currentCheckIn: log.checkInTime,
                                                                            currentCheckOut: log.checkOutTime,
                                                                            currentHours: log.totalHours,
                                                                            existingNotes: log.notes,
                                                                          })
                                                                        }
                                                                        className="text-[11px] font-semibold text-[#2B2FD1] hover:underline cursor-pointer"
                                                                      >
                                                                        Regularise
                                                                      </button>
                                                                    </td>
                                                                  ) : !isTargetMode ? (
                                                                    <td className="py-3 px-4 text-right whitespace-nowrap">
                                                                      {(() => {
                                                                        const existingReg = regByDateMap.get(rawDateStr);
                                                                        if (existingReg?.status === "PENDING") {
                                                                          return (
                                                                            <span className="inline-flex items-center px-2 py-0.5 rounded-[2px] text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
                                                                              Req Pending
                                                                            </span>
                                                                          );
                                                                        }
                                                                        if (existingReg?.status === "APPROVED" || log.notes?.includes("[Regularised:")) {
                                                                          return (
                                                                            <span className="inline-flex items-center px-2 py-0.5 rounded-[2px] text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                                                              Regularised
                                                                            </span>
                                                                          );
                                                                        }
                                                                        if (log.status === "ON_LEAVE" || rawDateStr > todayISTStr) {
                                                                          return <span className="text-[var(--muted)]">—</span>;
                                                                        }
                                                                        return (
                                                                          <button
                                                                            type="button"
                                                                            disabled={regQuota.remaining <= 0}
                                                                            onClick={() => {
                                                                              setEmpRegPrefill({
                                                                                date: rawDateStr,
                                                                                status: log.status === "HALF_DAY" ? "HALF_DAY" : "PRESENT",
                                                                                checkIn: "10:00",
                                                                                checkOut: log.status === "HALF_DAY" ? "14:30" : "19:00",
                                                                              });
                                                                              setEmpRegModalOpen(true);
                                                                            }}
                                                                            className="text-[11px] font-semibold text-[#2B2FD1] hover:underline disabled:opacity-40 disabled:no-underline disabled:cursor-not-allowed cursor-pointer"
                                                                          >
                                                                            Regularise
                                                                          </button>
                                                                        );
                                                                      })()}
                                                                    </td>
                                                                  ) : null}
                                                                </tr>

                                                                {/* Expanded Multi-Punch List */}
                                                                {isExpanded && punches.length > 0 && (
                                                                  <tr>
                                                                    <td colSpan={canManage || !isTargetMode ? 9 : 8} className="bg-[var(--soft)]/40 p-4 border-b border-[var(--line)]">
                                                                      <PunchList punches={punches} />
                                                                    </td>
                                                                  </tr>
                                                                )}
                                                              </Fragment>
                                                            );
                                                          })
                                                        )}
                                                      </tbody>
                                                    </table>
                                                  </div>
                                                </>
            )}
                                              </div>

                                              {/* Employee Self-Service Regularisation Modal (Max 3/month, Mandatory Remarks) */}
                                              {!isTargetMode && (
                                                <EmployeeRegularisationModal
                                                  open={empRegModalOpen}
                                                  onClose={() => setEmpRegModalOpen(false)}
                                                  initialDate={empRegPrefill?.date}
                                                  initialStatus={empRegPrefill?.status}
                                                  initialCheckIn={empRegPrefill?.checkIn}
                                                  initialCheckOut={empRegPrefill?.checkOut}
                                                />
                                              )}

                                              {/* Map View Modal */}
                                              {mapModalDate && (
                                                <KekaMapViewModal
                                                  onClose={() => setMapModalDate(null)}
                                                  date={mapModalDate}
                                                  employeeId={targetEmployeeId ?? session?.user?.id ?? ""}
                                                  employeeName={displayName}
                                                />
                                              )}

                                              {/* Regularise Attendance Modal */}
                                              {regulariseTarget && (
                                                <AttendanceRegulariseModal
                                                  open={Boolean(regulariseTarget)}
                                                  onClose={() => setRegulariseTarget(null)}
                                                  employeeId={regulariseTarget.employeeId}
                                                  employeeName={regulariseTarget.employeeName}
                                                  employeeCode={regulariseTarget.employeeCode}
                                                  date={regulariseTarget.date}
                                                  currentStatus={regulariseTarget.currentStatus}
                                                  currentCheckIn={regulariseTarget.currentCheckIn}
                                                  currentCheckOut={regulariseTarget.currentCheckOut}
                                                  currentHours={regulariseTarget.currentHours}
                                                  existingNotes={regulariseTarget.existingNotes}
                                                  onSuccess={() => {
                                                    void utils.attendance.myMonth.invalidate();
                                                    if (targetEmployeeId) {
                                                      void utils.attendance.forEmployeeMonth.invalidate({ employeeId: targetEmployeeId });
                                                    }
                                                  }}
                                                />
                                              )}
                                            </div>
                                          );
}
