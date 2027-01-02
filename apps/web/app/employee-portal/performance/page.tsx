"use client";

import { useState, useEffect, useMemo, useRef, FormEvent } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import { getISTDateParts } from "@realty-smartz/shared";
import type { Role } from "@realty-smartz/shared";
import { trpc } from "@/lib/trpc";
import { useBodyScrollLock } from "@/lib/useBodyScrollLock";
import { userFacingErrorMessage } from "@/lib/user-facing-error";
import {
  Target,
  Plus,
  TrendingUp,
  Award,
  Building2,
  Calendar,
  CheckCircle2,
  Clock,
  Banknote,
  BarChart2,
  X,
  Check,
  ChevronRight,
  ChevronDown,
  Phone,
  FileText,
  ShieldCheck,
  Percent,
  Briefcase,
  AlertCircle,
  FileCheck2,
  ExternalLink,
  Loader2,
  Users,
  Compass,
  ArrowUpRight,
  Trash2,
  Trophy,
  Sparkles,
  KeyRound,
  Layers,
  ArrowRight,
  CheckCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card } from "@/components/ui/card";
import { formatCurrency, formatDate } from "@/lib/utils";
import {
  PerformanceOverviewAreaChart,
  TargetDistributionDonutChart,
  TeamLeaderComparisonChart,
} from "@/components/PerformanceCharts";

function formatSafeActivityDate(raw: unknown): string {
  if (!raw) return "—";
  const dt = new Date(raw as string | number | Date);
  if (isNaN(dt.getTime())) return "—";
  return dt.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

function getRagMeta(score: number) {
  const norm = Math.round(score * 10) / 10;
  if (norm >= 100) {
    return {
      rag: "GREEN" as const,
      label: "Achieved",
      badgeClass: "bg-emerald-50 text-emerald-700 border-emerald-200",
      barClass: "bg-emerald-500",
      dotClass: "bg-emerald-500",
      textClass: "text-emerald-700",
    };
  } else if (norm > 50) {
    return {
      rag: "AMBER" as const,
      label: "On Track",
      badgeClass: "bg-amber-50 text-amber-700 border-amber-200",
      barClass: "bg-amber-500",
      dotClass: "bg-amber-500",
      textClass: "text-amber-700",
    };
  } else {
    return {
      rag: "RED" as const,
      label: "Low",
      badgeClass: "bg-rose-50 text-rose-700 border-rose-200",
      barClass: "bg-rose-500",
      dotClass: "bg-rose-500",
      textClass: "text-rose-700",
    };
  }
}

const ACHIEVED_QUOTES = [
  "Success is the sum of small efforts, repeated day in and day out. You nailed it!",
  "Champions don't wait for opportunities — they create them. Outstanding achievement!",
  "Hard work beats talent when talent doesn't work hard. Hats off to hitting 100%!",
  "Great things are done by a series of small things brought together. Target achieved!",
];

const PROGRESS_QUOTES = [
  "Every step forward counts. Keep pushing — your target is within reach!",
  "Consistency turns goals into achievements. Great job logging your work today!",
  "Small daily improvements over time lead to stunning results. Keep going!",
  "Momentum is built one deliverable at a time. Keep up the great pace!",
];

const MONTHS_FULL = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const MONTHS_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

function getTargetYearMonth(t: any): { year: number; month: number | null } {
  const y = typeof t?.year === "number" ? t.year : new Date(t?.endDate || t?.startDate || Date.now()).getUTCFullYear();
  const m = typeof t?.month === "number" ? t.month : null;
  return { year: y, month: m };
}

function formatTargetPeriodLabel(t: any): string {
  const { year, month } = getTargetYearMonth(t);
  if (month && month >= 1 && month <= 12) {
    return `${MONTHS_SHORT[month - 1]} ${year}`;
  }
  return `${year}`;
}

export default function EmployeeTargetsPage() {
  const { data: session } = useSession();
  const userName = session?.user?.name || "Abhishek";
  const firstName = userName.split(" ")[0] || "Abhishek";
  const userInitials = (session?.user?.name || "HR")
    .split(" ")
    .map((n: string) => n[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  const utils = trpc.useUtils();
  const istNow = useMemo(() => getISTDateParts(new Date()), []);
  const [selectedYear, setSelectedYear] = useState<number | "ALL">(istNow.year);
  const [selectedMonth, setSelectedMonth] = useState<number | "ALL">(istNow.month);
  const autoPeriodInitializedRef = useRef(false);
  const [showLogModal, setShowLogModal] = useState(false);
  const [showSubmittedSuccess, setShowSubmittedSuccess] = useState(false);
  const [submissionCelebration, setSubmissionCelebration] = useState<{
    itemTitle: string;
    loggedLabel: string;
    progressLabel: string | null;
    projectedPct: number | null;
    isTargetCompleted: boolean;
    quote: string;
  } | null>(null);
  const [selectedTargetId, setSelectedTargetId] = useState<string>("");
  const [selectedPeriod, setSelectedPeriod] = useState<
    "ALL" | "WEEKLY" | "MONTHLY" | "QUARTERLY" | "YEARLY"
  >("ALL");
  const [submissionFilter, setSubmissionFilter] = useState<
    "ALL" | "PENDING" | "APPROVED" | "REJECTED"
  >("ALL");
  const [teamActivityFilter, setTeamActivityFilter] = useState<
    "ALL" | "PENDING" | "APPROVED" | "REJECTED"
  >("ALL");
  const [teamActivitySearch, setTeamActivitySearch] = useState("");
  const [teamMemberFilter, setTeamMemberFilter] = useState("ALL");
  const [processingActivityIds, setProcessingActivityIds] = useState<Set<string>>(() => new Set());
  const [teamMetricFilter, setTeamMetricFilter] = useState("ALL");
  const [pendingQueuePage, setPendingQueuePage] = useState(1);
  const [teamListPage, setTeamListPage] = useState(1);
  const [selectedItemId, setSelectedItemId] = useState<string>("");

  // Activity Submission Form State
  const [activityType, setActivityType] = useState<
    "SITE_VISIT" | "BOOKING" | "CALL_LEAD" | "QUALIFIED_LEAD" | "TASK_COMPLETION" | "JOINING" | "INTERVIEW" | "OTHER"
  >("TASK_COMPLETION");
  const [deliverableTitle, setDeliverableTitle] = useState("");
  const [projectName, setProjectName] = useState("");
  const [clientName, setClientName] = useState("");
  const [clientPhone, setClientPhone] = useState("");
  const [unitNumber, setUnitNumber] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [revenueAmount, setRevenueAmount] = useState("");
  const [activityDate, setActivityDate] = useState(new Date().toISOString().slice(0, 10));
  const [notes, setNotes] = useState("");
  const [proofUrl, setProofUrl] = useState("");
  const [formError, setFormError] = useState("");

  useBodyScrollLock(showLogModal);

  const { data: myTargets, isLoading } = trpc.target.myTargets.useQuery(undefined, {
    staleTime: 5000,
    refetchOnWindowFocus: true,
  });
  const teamQueryInput = useMemo(() => {
    if (selectedYear === "ALL" && selectedMonth === "ALL") {
      return { allPeriods: true };
    }
    return {
      year: selectedYear === "ALL" ? undefined : selectedYear,
      month: selectedMonth === "ALL" ? undefined : selectedMonth,
    };
  }, [selectedYear, selectedMonth]);
  const { data: teamData } = trpc.target.myTeamPerformance.useQuery(teamQueryInput, {
    staleTime: 5000,
    refetchOnWindowFocus: true,
  });
  const { data: permData } = trpc.employee.getMyPermissions.useQuery(undefined, {
    enabled: Boolean(session?.user?.id),
    staleTime: 30_000,
  });
  const hasAllStaffPerformanceAccess = Boolean(
    permData?.isSuperAdmin ||
    permData?.permissions?.includes("*") ||
    permData?.permissions?.includes("performance")
  );

  // Available years dynamically collected from personal targets, team targets, and current/previous year
  const availableYears = useMemo(() => {
    const years = new Set<number>([istNow.year, istNow.year - 1]);
    for (const t of myTargets ?? []) {
      const { year } = getTargetYearMonth(t);
      if (year) years.add(year);
    }
    for (const y of (teamData as any)?.availableYears ?? []) {
      if (typeof y === "number") years.add(y);
    }
    return Array.from(years).sort((a, b) => b - a);
  }, [myTargets, teamData, istNow.year]);

  // Month-wise summaries across the selected year (or all years when ALL)
  const monthWiseTargetsSummary = useMemo(() => {
    const list = (myTargets ?? []).filter((t: any) => {
      const { year } = getTargetYearMonth(t);
      return selectedYear === "ALL" || year === selectedYear;
    });
    const byPeriod = new Map<
      string,
      { key: string; year: number; month: number; label: string; score: number; targetCount: number; firstTargetId: string }
    >();
    for (const t of list) {
      const { year, month } = getTargetYearMonth(t);
      if (!month || month < 1 || month > 12) continue;
      const key = `${year}-${String(month).padStart(2, "0")}`;
      const existing = byPeriod.get(key);
      const score = Math.round((t.totalScore ?? 0) * 10) / 10;
      if (!existing) {
        byPeriod.set(key, {
          key,
          year,
          month,
          label: `${MONTHS_SHORT[month - 1]} ${year}`,
          score,
          targetCount: 1,
          firstTargetId: t.id,
        });
      } else {
        existing.targetCount += 1;
        existing.score = Math.round(((existing.score + score) / 2) * 10) / 10;
      }
    }
    return Array.from(byPeriod.values()).sort((a, b) => a.year - b.year || a.month - b.month);
  }, [myTargets, selectedYear]);

  // Auto-select latest available month if current month has no targets yet (e.g. Jan 1 before rollover)
  useEffect(() => {
    if (autoPeriodInitializedRef.current) return;
    const personalList = myTargets ?? [];
    const teamPeriods = ((teamData as any)?.availablePeriods ?? []) as Array<{ year: number; month: number }>;
    if (personalList.length === 0 && teamPeriods.length === 0) return;

    autoPeriodInitializedRef.current = true;
    const hasPersonalCur = personalList.some((t: any) => {
      const { year, month } = getTargetYearMonth(t);
      return year === istNow.year && month === istNow.month;
    });
    const hasTeamCur = teamPeriods.some((p) => p.year === istNow.year && p.month === istNow.month);

    if (!hasPersonalCur && !hasTeamCur) {
      if (personalList.length > 0) {
        const latest = getTargetYearMonth(personalList[0]);
        setSelectedYear(latest.year);
        setSelectedMonth(latest.month ?? "ALL");
      } else if (teamPeriods.length > 0) {
        setSelectedYear(teamPeriods[0].year);
        setSelectedMonth(teamPeriods[0].month);
      }
    }
  }, [myTargets, teamData, istNow.year, istNow.month]);

  // Filter targets by year, month, and periodType
  const filteredMyTargets = useMemo(() => {
    return (myTargets ?? []).filter((t: any) => {
      const { year, month } = getTargetYearMonth(t);
      if (selectedYear !== "ALL" && year !== selectedYear) return false;
      if (selectedMonth !== "ALL" && month !== selectedMonth) return false;
      return selectedPeriod === "ALL" || (t.periodType || "MONTHLY") === selectedPeriod;
    });
  }, [myTargets, selectedYear, selectedMonth, selectedPeriod]);

  const activeTarget = useMemo(() => {
    if (filteredMyTargets.length === 0) return null;
    return filteredMyTargets.find((t: any) => t.id === selectedTargetId) || filteredMyTargets[0];
  }, [filteredMyTargets, selectedTargetId]);

  const assignedCompany = activeTarget?.companyName || (myTargets && myTargets[0]?.companyName) || "Realty Smartz";

  const selectedMilestoneItem = useMemo(() => {
    if (!activeTarget?.items || activeTarget.items.length === 0) return null;
    return activeTarget.items.find((it: any) => it.id === selectedItemId) || activeTarget.items[0];
  }, [activeTarget?.items, selectedItemId]);

  // Set default selected target and target item when filtered targets change
  useEffect(() => {
    if (filteredMyTargets.length > 0 && !filteredMyTargets.some((t: any) => t.id === selectedTargetId)) {
      setSelectedTargetId(filteredMyTargets[0].id);
      if (filteredMyTargets[0].items && filteredMyTargets[0].items.length > 0) {
        setSelectedItemId(filteredMyTargets[0].items[0].id);
      }
    }
  }, [filteredMyTargets, selectedTargetId]);

  // Derived KPI metrics
  const kpiData = useMemo(() => {
    if (!activeTarget) {
      return {
        activeCount: 0,
        achievedScore: 0,
        pendingCount: 0,
        achievedRevenue: 0,
        hasRevenueTarget: false,
        itemsCount: 0,
      };
    }

    const items = activeTarget.items || [];
    // Number of goal items + 1 attendance discipline milestone
    const totalGoalsCount = items.length + 1;
    const score = Math.round((activeTarget.totalScore ?? 0) * 10) / 10;

    // Count pending submissions
    const pendingActivities = (activeTarget.activities || []).filter(
      (a: any) => a.status === "PENDING"
    ).length;

    const hasRevenueTarget =
      (activeTarget.targetRevenue || 0) > 0 ||
      items.some((it: any) => (it.unit || "").toUpperCase() === "INR");

    // Calculate achieved revenue from INR milestones or activities
    let revenue = 0;
    items.forEach((it: any) => {
      if ((it.unit || "").toUpperCase() === "INR") {
        revenue += it.achievedValue || 0;
      }
    });
    if (revenue === 0) {
      (activeTarget.activities || []).forEach((act: any) => {
        if (act.status === "APPROVED" && act.revenueAmount) {
          revenue += Number(act.revenueAmount) || 0;
        }
      });
    }

    return {
      activeCount: totalGoalsCount,
      achievedScore: score,
      pendingCount: pendingActivities,
      achievedRevenue: revenue,
      hasRevenueTarget,
      itemsCount: items.length,
    };
  }, [activeTarget]);

  const overallRag = useMemo(() => getRagMeta(kpiData.achievedScore), [kpiData.achievedScore]);

  const attendanceData = useMemo(() => {
    if (!activeTarget?.discipline) {
      return {
        earned: 0,
        expected: 0,
        score: 0,
        pct: 0,
        rag: getRagMeta(0),
      };
    }
    const earned = activeTarget.discipline.earnedCredits ?? 0;
    const expected = activeTarget.discipline.expectedWorkingDays ?? 0;
    const score = activeTarget.discipline.score ?? 0;
    const pct = Math.min(100, Math.round((score / 10) * 100));
    return {
      earned,
      expected,
      score,
      pct,
      rag: getRagMeta(pct),
    };
  }, [activeTarget?.discipline]);

  // Log activity mutation
  const logActivityMutation = trpc.target.logActivity.useMutation({
    onSuccess: () => {
      setShowSubmittedSuccess(true);
      utils.target.myTargets.invalidate();
      utils.target.myTeamPerformance.invalidate();
      utils.employee.notifications.invalidate();
    },
    onError: (err) => {
      setFormError(userFacingErrorMessage(err));
    },
  });

  function applyOptimisticEmpActivityChange(
    ids: string[],
    mode: "DELETE" | "APPROVE" | "REJECT"
  ) {
    const idSet = new Set(ids);
    const nextStatus = mode === "APPROVE" ? "APPROVED" : "REJECTED";
    utils.target.myTargets.setData(undefined, (old: any) => {
      if (!Array.isArray(old)) return old;
      return old.map((t: any) => ({
        ...t,
        activities:
          mode === "DELETE"
            ? (t.activities || []).filter((a: any) => !idSet.has(a.id))
            : (t.activities || []).map((a: any) =>
                idSet.has(a.id) ? { ...a, status: nextStatus } : a
              ),
      }));
    });
    utils.target.myTeamPerformance.setData(teamQueryInput, (old: any) => {
      if (!old) return old;
      return {
        ...old,
        teamPendingActivities: (old.teamPendingActivities || []).filter(
          (a: any) => !idSet.has(a.id)
        ),
        teamAllActivities:
          mode === "DELETE"
            ? (old.teamAllActivities || []).filter((a: any) => !idSet.has(a.id))
            : (old.teamAllActivities || []).map((a: any) =>
                idSet.has(a.id) ? { ...a, status: nextStatus } : a
              ),
      };
    });
  }

  const deleteActivityMutation = trpc.target.deleteActivity.useMutation({
    onMutate: async (vars) => {
      setProcessingActivityIds((prev) => new Set(prev).add(vars.id));
      const prevMy = utils.target.myTargets.getData(undefined);
      const prevTeam = utils.target.myTeamPerformance.getData(teamQueryInput);
      applyOptimisticEmpActivityChange([vars.id], "DELETE");
      return { prevMy, prevTeam };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prevMy) utils.target.myTargets.setData(undefined, ctx.prevMy);
      if (ctx?.prevTeam) utils.target.myTeamPerformance.setData(teamQueryInput, ctx.prevTeam);
    },
    onSettled: (_data, _err, vars) => {
      setProcessingActivityIds((prev) => {
        const next = new Set(prev);
        next.delete(vars.id);
        return next;
      });
      utils.target.myTargets.invalidate();
      utils.target.myTeamPerformance.invalidate();
    },
  });

  const verifyTeamActivityMutation = trpc.target.verifyActivity.useMutation({
    onMutate: async (vars) => {
      setProcessingActivityIds((prev) => new Set(prev).add(vars.activityId));
      const prevMy = utils.target.myTargets.getData(undefined);
      const prevTeam = utils.target.myTeamPerformance.getData(teamQueryInput);
      applyOptimisticEmpActivityChange([vars.activityId], vars.action);
      return { prevMy, prevTeam };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prevMy) utils.target.myTargets.setData(undefined, ctx.prevMy);
      if (ctx?.prevTeam) utils.target.myTeamPerformance.setData(teamQueryInput, ctx.prevTeam);
    },
    onSettled: (_data, _err, vars) => {
      setProcessingActivityIds((prev) => {
        const next = new Set(prev);
        next.delete(vars.activityId);
        return next;
      });
      utils.target.myTeamPerformance.invalidate();
      utils.target.myTargets.invalidate();
      utils.target.listAdmin.invalidate();
      utils.target.listPendingVerifications.invalidate();
      utils.employee.notifications.invalidate();
    },
  });

  const bulkVerifyTeamMutation = trpc.target.bulkVerifyActivities.useMutation({
    onMutate: async (vars) => {
      setProcessingActivityIds((prev) => {
        const next = new Set(prev);
        vars.activityIds.forEach((id) => next.add(id));
        return next;
      });
      const prevMy = utils.target.myTargets.getData(undefined);
      const prevTeam = utils.target.myTeamPerformance.getData(teamQueryInput);
      applyOptimisticEmpActivityChange(vars.activityIds, vars.action);
      return { prevMy, prevTeam };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prevMy) utils.target.myTargets.setData(undefined, ctx.prevMy);
      if (ctx?.prevTeam) utils.target.myTeamPerformance.setData(teamQueryInput, ctx.prevTeam);
    },
    onSettled: (_data, _err, vars) => {
      setProcessingActivityIds((prev) => {
        const next = new Set(prev);
        vars.activityIds.forEach((id) => next.delete(id));
        return next;
      });
      utils.target.myTeamPerformance.invalidate();
      utils.target.myTargets.invalidate();
      utils.target.listAdmin.invalidate();
      utils.target.listPendingVerifications.invalidate();
      utils.employee.notifications.invalidate();
    },
  });

  const syncTeamTargetsMutation = trpc.target.syncTeamTargets.useMutation({
    onSuccess: () => {
      utils.target.myTeamPerformance.invalidate();
      utils.target.myTargets.invalidate();
      utils.target.listAdmin.invalidate();
    },
  });

  function handleSubmitActivity(e: FormEvent) {
    e.preventDefault();
    setFormError("");

    const targetToUse = selectedTargetId || activeTarget?.id;
    if (!targetToUse) {
      setFormError("No active target sheet selected.");
      return;
    }

    const parsedQty = parseFloat(quantity);
    const parsedRev = parseFloat(revenueAmount) || 0;
    const finalQty =
      !isNaN(parsedQty) && parsedQty > 0
        ? parsedQty
        : selectedMilestoneItem?.unit === "INR" && parsedRev > 0
          ? parsedRev
          : 1;

    const addedVal = selectedMilestoneItem?.unit === "INR" ? (parsedRev || finalQty) : finalQty;
    const prevAchieved = selectedMilestoneItem?.achievedValue ?? 0;
    const targetVal = selectedMilestoneItem?.targetValue ?? 0;
    const projectedAchieved = prevAchieved + addedVal;
    const projectedPct =
      targetVal > 0 ? Math.min(100, Math.round((projectedAchieved / targetVal) * 100)) : null;
    const isTargetCompleted = targetVal > 0 && projectedAchieved >= targetVal;
    const quotePool = isTargetCompleted ? ACHIEVED_QUOTES : PROGRESS_QUOTES;
    const quote = quotePool[Math.floor(Math.random() * quotePool.length)];
    const loggedLabel =
      selectedMilestoneItem?.unit === "INR"
        ? `+${formatCurrency(addedVal)}`
        : `+${finalQty} ${selectedMilestoneItem?.unit || "Units"}`;
    const progressLabel =
      selectedMilestoneItem && targetVal > 0
        ? selectedMilestoneItem.unit === "INR"
          ? `${formatCurrency(projectedAchieved)} / ${formatCurrency(targetVal)}`
          : `${projectedAchieved} / ${targetVal} ${selectedMilestoneItem.unit}`
        : null;

    setSubmissionCelebration({
      itemTitle: selectedMilestoneItem?.title || deliverableTitle.trim() || "Work Deliverable",
      loggedLabel,
      progressLabel,
      projectedPct,
      isTargetCompleted,
      quote,
    });

    logActivityMutation.mutate({
      targetId: targetToUse,
      targetItemId: selectedItemId || null,
      activityType,
      title: deliverableTitle.trim() || undefined,
      projectName: projectName.trim() || undefined,
      clientName: clientName.trim() || undefined,
      clientPhone: clientPhone.trim() || undefined,
      unitNumber: unitNumber.trim() || undefined,
      quantity: finalQty,
      revenueAmount: parsedRev,
      activityDate: new Date(activityDate),
      notes: notes.trim() || undefined,
      proofUrl: proofUrl.trim() || undefined,
    });
  }

  function inferActivityTypeForItem(
    targetItem?: { title?: string | null; unit?: string | null; category?: string | null } | null
  ) {
    if (!targetItem) return "TASK_COMPLETION" as const;
    const cat = (targetItem.category || "").toUpperCase();
    const titleLower = (targetItem.title || "").toLowerCase();
    const unitLower = (targetItem.unit || "").toLowerCase();

    if (
      titleLower.includes("joining") ||
      titleLower.includes("hire") ||
      titleLower.includes("onboard") ||
      unitLower.includes("hire") ||
      unitLower.includes("joining")
    ) {
      return "JOINING" as const;
    }
    if (
      titleLower.includes("interview") ||
      titleLower.includes("screen") ||
      unitLower.includes("interview")
    ) {
      return "INTERVIEW" as const;
    }
    if (
      titleLower.includes("booking") ||
      titleLower.includes("closure") ||
      titleLower.includes("revenue") ||
      targetItem.unit === "INR"
    ) {
      return "BOOKING" as const;
    }
    if (titleLower.includes("visit")) return "SITE_VISIT" as const;
    if (cat === "PRESALES" || titleLower.includes("call")) return "CALL_LEAD" as const;
    if (titleLower.includes("lead")) return "QUALIFIED_LEAD" as const;
    return "TASK_COMPLETION" as const;
  }

  function openLogModalForItem(item?: any) {
    const targetItem = item || activeTarget?.items?.[0] || null;
    if (targetItem) {
      setSelectedItemId(targetItem.id);
      setDeliverableTitle(`${targetItem.title} - Update`);
      setActivityType(inferActivityTypeForItem(targetItem));
    } else {
      setSelectedItemId("");
      setActivityType("TASK_COMPLETION");
      setDeliverableTitle("");
    }
    setQuantity(targetItem?.unit === "INR" ? "" : "1");
    setShowSubmittedSuccess(false);
    setShowLogModal(true);
  }

  function handleCloseModal() {
    setShowLogModal(false);
    setShowSubmittedSuccess(false);
    setSubmissionCelebration(null);
    setDeliverableTitle("");
    setProjectName("");
    setClientName("");
    setClientPhone("");
    setUnitNumber("");
    setQuantity("1");
    setRevenueAmount("");
    setNotes("");
    setProofUrl("");
    setFormError("");
  }

  function handleLinkedItemChange(itemId: string) {
    setSelectedItemId(itemId);
    const targetItem = activeTarget?.items?.find((it: any) => it.id === itemId);
    if (targetItem) {
      setDeliverableTitle(`${targetItem.title} - Update`);
      setActivityType(inferActivityTypeForItem(targetItem));
    }
  }

  const hasPersonalTargets = !!myTargets && myTargets.length > 0;
  const hasTeamSection = !!(teamData && teamData.isTeamLeader);

  const mergedTeamActivities = useMemo(() => {
    const byId = new Map<string, any>();
    for (const act of ((teamData as any)?.teamPendingActivities ?? []) as any[]) {
      if (act?.id) byId.set(act.id, act);
    }
    for (const act of ((teamData as any)?.teamAllActivities ?? []) as any[]) {
      if (act?.id && !byId.has(act.id)) byId.set(act.id, act);
    }
    return Array.from(byId.values()).sort((a, b) => {
      const tA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const tB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      return tB - tA;
    });
  }, [teamData]);

  const pendingTeamActivities = useMemo(
    () => mergedTeamActivities.filter((a: any) => a.status === "PENDING"),
    [mergedTeamActivities]
  );

  function renderTeamActivityRow(act: any) {
    const unitLabel = act.targetItem?.unit || "units";
    const qtyLabel =
      unitLabel === "INR"
        ? formatCurrency(act.revenueAmount || act.quantity || 0)
        : `${act.quantity ?? 1} ${unitLabel}`;
    const statusCls =
      act.status === "APPROVED"
        ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
        : act.status === "REJECTED"
          ? "bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30"
          : "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30";

    return (
      <div key={act.id} className="py-3 flex flex-col sm:flex-row sm:items-start justify-between gap-2.5">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs font-extrabold text-[var(--ink)]">
              {act.employee?.firstName} {act.employee?.lastName}
            </span>
            {act.employee?.employeeCode && (
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[var(--card)] border border-[var(--line)] text-[var(--muted)]">
                {act.employee.employeeCode}
              </span>
            )}
            <span className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold border ${statusCls}`}>
              {act.status}
            </span>
            <span className="px-2 py-0.5 rounded-md bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 text-[11px] font-bold">
              {act.targetItem?.title || act.title || act.activityType}: {qtyLabel}
            </span>
            {Number(act.revenueAmount || 0) > 0 && unitLabel !== "INR" && (
              <span className="px-2 py-0.5 rounded-md bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold">
                {formatCurrency(act.revenueAmount)}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--muted)]">
            <span>
              Date:{" "}
              <strong className="text-[var(--ink)]">
                {formatSafeActivityDate(act.activityDate)}
              </strong>
            </span>
            {act.projectName && (
              <span>
                Project: <strong className="text-[var(--ink)]">{act.projectName}</strong>
              </span>
            )}
            {act.clientName && (
              <span>
                Client: <strong className="text-[var(--ink)]">{act.clientName}</strong>
              </span>
            )}
            {act.clientPhone && (
              <span>
                Phone: <strong className="text-[var(--ink)]">{act.clientPhone}</strong>
              </span>
            )}
            {act.unitNumber && (
              <span>
                Unit: <strong className="text-[var(--ink)]">{act.unitNumber}</strong>
              </span>
            )}
            {act.proofUrl && (
              <a
                href={act.proofUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400 font-bold hover:underline"
              >
                Proof <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </div>

          {act.notes && (
            <p className="text-[11px] text-[var(--muted)] bg-[var(--card)] rounded-lg px-2.5 py-1 border border-[var(--line)] break-words">
              {act.notes}
            </p>
          )}
          {act.status === "REJECTED" && act.rejectionReason && (
            <p className="text-[11px] font-semibold text-rose-700 dark:text-rose-300 break-words">
              Rejection Reason: {act.rejectionReason}
            </p>
          )}
        </div>

        {act.status === "PENDING" && (
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={processingActivityIds.has(act.id) || verifyTeamActivityMutation.isLoading}
              onClick={() => verifyTeamActivityMutation.mutate({ activityId: act.id, action: "APPROVE" })}
              className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold disabled:opacity-50"
            >
              {processingActivityIds.has(act.id) ? "..." : "Approve"}
            </button>
            <button
              type="button"
              disabled={processingActivityIds.has(act.id) || verifyTeamActivityMutation.isLoading}
              onClick={() =>
                verifyTeamActivityMutation.mutate({
                  activityId: act.id,
                  action: "REJECT",
                  rejectionReason: "Rejected by Team Leader",
                })
              }
              className="px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-700 text-[11px] font-bold disabled:opacity-50"
            >
              Reject
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--ink)] pb-24 md:pb-12 antialiased selection:bg-indigo-100">
      <div className="mx-auto max-w-7xl px-3 sm:px-6 lg:px-8 pt-4 sm:pt-6 space-y-5">
        {/* CLEAN HEADER & CONTROLS */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-[var(--card)] p-4 sm:p-5 rounded-2xl border border-[var(--line)] shadow-2xs">
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h1 className="text-xl sm:text-2xl font-black text-[var(--ink)] tracking-tight">
                {hasTeamSection && !hasPersonalTargets
                  ? "Team Performance & Approvals"
                  : "My Performance & Targets"}
              </h1>
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-indigo-50 text-indigo-700 border border-indigo-200/80 font-bold text-xs">
                <Building2 className="h-3.5 w-3.5" />
                {teamData?.companyName || assignedCompany}
              </span>
            </div>
            <p className="mt-1 text-xs text-[var(--muted)] font-medium">
              {hasTeamSection && !hasPersonalTargets
                ? "Monitor reporting team progress, verify submitted deliverables, and track hierarchy targets."
                : "Review your assigned deliverables, track RAG progress, and submit work for verification."}
            </p>
          </div>

          {/* Action Row: Year & Month Filters + Period Type & Submit Button */}
          <div className="flex items-center gap-2 flex-wrap w-full md:w-auto md:justify-end">
            {hasAllStaffPerformanceAccess && (
              <Link
                href="/admin-portal/performance"
                className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl border border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 text-xs font-bold whitespace-nowrap transition-colors shrink-0"
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                Track All Staff (Admin)
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            )}

            {/* Year & Month-wise Filter Controls (Always visible for Employees & Team Leaders) */}
            <div className="flex items-center gap-2 w-full sm:w-auto">
              <select
                aria-label="Filter performance by year"
                value={selectedYear === "ALL" ? "ALL" : String(selectedYear)}
                onChange={(e) => {
                  const v = e.target.value;
                  setSelectedYear(v === "ALL" ? "ALL" : parseInt(v, 10));
                }}
                className="h-9 flex-1 sm:flex-none min-w-[100px] rounded-xl border border-[var(--line)] bg-[var(--soft)] px-2.5 text-xs font-bold text-[var(--ink)] outline-none focus:border-indigo-500 cursor-pointer"
              >
                <option value="ALL">All Years</option>
                {availableYears.map((y) => (
                  <option key={y} value={String(y)}>
                    {y}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter performance by month"
                value={selectedMonth === "ALL" ? "ALL" : String(selectedMonth)}
                onChange={(e) => {
                  const v = e.target.value;
                  setSelectedMonth(v === "ALL" ? "ALL" : parseInt(v, 10));
                }}
                className="h-9 flex-1 sm:flex-none min-w-[125px] rounded-xl border border-[var(--line)] bg-[var(--soft)] px-2.5 text-xs font-bold text-[var(--ink)] outline-none focus:border-indigo-500 cursor-pointer"
              >
                <option value="ALL">All Months</option>
                {MONTHS_FULL.map((mName, idx) => (
                  <option key={mName} value={String(idx + 1)}>
                    {mName}
                  </option>
                ))}
              </select>
            </div>

            {hasPersonalTargets && (
              <>
                <div className="flex items-center flex-wrap justify-between sm:justify-start gap-1 p-1 bg-[var(--soft)] rounded-xl border border-[var(--line)] w-full sm:w-auto">
                  {(["ALL", "WEEKLY", "MONTHLY", "QUARTERLY", "YEARLY"] as const).map((period) => (
                    <button
                      key={period}
                      type="button"
                      onClick={() => setSelectedPeriod(period)}
                      className={`px-2 sm:px-3 py-1 rounded-lg text-[11px] sm:text-xs font-bold whitespace-nowrap transition-all ${selectedPeriod === period
                        ? "bg-[var(--card)] text-indigo-600 dark:text-indigo-400 shadow-2xs"
                        : "text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--card)]"
                        }`}
                    >
                      {period === "ALL" ? "All" : period.charAt(0) + period.slice(1).toLowerCase()}
                    </button>
                  ))}
                </div>

                <Button
                  onClick={() => openLogModalForItem()}
                  className="bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-700 hover:to-violet-700 text-white font-bold text-xs rounded-xl shadow-xs gap-1.5 h-9 px-4 shrink-0 transition-all hover:scale-[1.01]"
                >
                  <Plus className="h-4 w-4 shrink-0" />
                  Submit Work
                </Button>
              </>
            )}
          </div>
        </div>

        {/* MONTH-WISE PERFORMANCE SWITCHER BAR */}
        {monthWiseTargetsSummary.length > 0 && (
          <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-3 sm:p-4 shadow-2xs space-y-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <Calendar className="h-4 w-4 text-indigo-600 shrink-0" />
                <span className="text-xs font-extrabold text-[var(--ink)]">
                  Month-Wise History {selectedYear === "ALL" ? "(All Years)" : `(${selectedYear})`}
                </span>
              </div>
              <span className="text-[11px] font-medium text-[var(--muted)]">
                Tap any month to view deliverables &amp; achievements
              </span>
            </div>
            <div className="flex items-center gap-2 overflow-x-auto pb-1">
              <button
                type="button"
                onClick={() => setSelectedMonth("ALL")}
                className={`px-3 py-1.5 rounded-xl border text-xs font-bold whitespace-nowrap transition-all cursor-pointer shrink-0 ${selectedMonth === "ALL"
                  ? "bg-indigo-600 text-white border-indigo-600 shadow-2xs"
                  : "bg-[var(--soft)] text-[var(--muted)] border-[var(--line)] hover:text-[var(--ink)]"
                  }`}
              >
                All Months ({monthWiseTargetsSummary.length})
              </button>
              {monthWiseTargetsSummary.map((m) => {
                const isActive =
                  (selectedYear === "ALL" || selectedYear === m.year) &&
                  selectedMonth === m.month;
                const rag = getRagMeta(m.score);
                return (
                  <button
                    key={m.key}
                    type="button"
                    onClick={() => {
                      setSelectedYear(m.year);
                      setSelectedMonth(m.month);
                      setSelectedTargetId(m.firstTargetId);
                    }}
                    className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs font-bold whitespace-nowrap transition-all cursor-pointer shrink-0 ${isActive
                      ? "bg-indigo-600 text-white border-indigo-600 shadow-xs"
                      : "bg-[var(--field)] text-[var(--ink)] border-[var(--line)] hover:border-indigo-400"
                      }`}
                  >
                    <span>{m.label}</span>
                    <span
                      className={`px-1.5 py-0.5 rounded-full text-[10px] font-black ${isActive
                        ? "bg-white/20 text-white"
                        : rag.badgeClass
                        }`}
                    >
                      {m.score}% · {rag.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* WELCOME SUMMARY STRIP */}
        {(() => {
          const teamAvgScore = Math.round((teamData?.summary?.teamAvgScore ?? 0) * 10) / 10;
          const displayScore = hasTeamSection && !hasPersonalTargets ? teamAvgScore : kpiData.achievedScore;
          const displayRag = getRagMeta(displayScore);
          const activePeriodTag = activeTarget
            ? formatTargetPeriodLabel(activeTarget)
            : selectedMonth !== "ALL"
              ? `${MONTHS_SHORT[selectedMonth - 1]} ${selectedYear === "ALL" ? "" : selectedYear}`.trim()
              : selectedYear === "ALL"
                ? "All Periods"
                : String(selectedYear);
          return (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-2xl bg-gradient-to-br from-indigo-600 via-indigo-700 to-violet-800 text-white shadow-sm">
              <div className="space-y-0.5">
                <h2 className="text-base sm:text-lg font-black tracking-tight flex items-center gap-2 flex-wrap">
                  Hi, {firstName} 👋
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-[10px] font-black border ${displayRag.rag === "GREEN"
                      ? "bg-emerald-500/20 text-emerald-200 border-emerald-400/40"
                      : displayRag.rag === "AMBER"
                        ? "bg-amber-500/20 text-amber-200 border-amber-400/40"
                        : "bg-rose-500/20 text-rose-200 border-rose-400/40"
                      }`}
                  >
                    ● {activePeriodTag} {hasTeamSection && !hasPersonalTargets ? "Team" : ""} Performance: {displayScore}% · {displayRag.label}
                  </span>
                </h2>
                <p className="text-xs text-indigo-100 font-medium">
                  {hasTeamSection && !hasPersonalTargets
                    ? `Managing ${teamData?.memberCount ?? 0} team members across your hierarchy • ${pendingTeamActivities.length} pending approval(s).`
                    : <>Assigned entity: <strong className="text-white">{assignedCompany}</strong> • Log verified activity deliverables below.</>}
                </p>
              </div>
              <div className="text-xs font-bold text-indigo-200 shrink-0">
                {formatDate(new Date())}
              </div>
            </div>
          );
        })()}

        {/* PROMINENT PENDING TEAM TARGET APPROVALS QUEUE (For Managers / Team Leaders) */}
        {hasTeamSection && pendingTeamActivities.length > 0 && (() => {
          const pendingMembersMap = new Map<string, { id: string; name: string }>();
          const pendingMetricsSet = new Set<string>();
          for (const act of pendingTeamActivities) {
            if (act.employee?.id) {
              pendingMembersMap.set(act.employee.id, {
                id: act.employee.id,
                name: `${act.employee.firstName || ""} ${act.employee.lastName || ""}`.trim(),
              });
            }
            const metricLabel = (act.targetItem?.title || act.title || act.activityType || "").trim();
            if (metricLabel) pendingMetricsSet.add(metricLabel);
          }
          const pendingMembers = Array.from(pendingMembersMap.values()).sort((a, b) => a.name.localeCompare(b.name));
          const pendingMetrics = Array.from(pendingMetricsSet).sort();

          const filteredPending = pendingTeamActivities.filter((act: any) => {
            if (teamMemberFilter !== "ALL" && act.employee?.id !== teamMemberFilter) return false;
            if (teamMetricFilter !== "ALL") {
              const m = (act.targetItem?.title || act.title || act.activityType || "").trim();
              if (m !== teamMetricFilter) return false;
            }
            return true;
          });
          const pageSize = 5;
          const totalPages = Math.max(1, Math.ceil(filteredPending.length / pageSize));
          const safePage = Math.min(pendingQueuePage, totalPages);
          const pagedPending = filteredPending.slice((safePage - 1) * pageSize, safePage * pageSize);

          return (
            <div className="rounded-2xl border-2 border-amber-300 dark:border-amber-600/50 bg-[var(--card)] p-3.5 sm:p-5 shadow-xs space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="flex items-start gap-2.5">
                  <div className="flex h-8 w-8 sm:h-9 sm:w-9 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400">
                    <ShieldCheck className="h-4 w-4 sm:h-5 sm:w-5" />
                  </div>
                  <div>
                    <h3 className="text-sm sm:text-base font-black text-[var(--ink)] flex items-center gap-2 flex-wrap">
                      Pending Approvals
                      <span className="px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
                        {filteredPending.length} / {pendingTeamActivities.length}
                      </span>
                    </h3>
                    <p className="text-[11px] text-[var(--muted)] mt-0.5">
                      Filter by team member or deliverable to review quickly
                    </p>
                  </div>
                </div>
                {filteredPending.length > 0 && (
                  <button
                    type="button"
                    disabled={bulkVerifyTeamMutation.isLoading}
                    onClick={() =>
                      bulkVerifyTeamMutation.mutate({
                        activityIds: filteredPending.map((a: any) => a.id),
                        action: "APPROVE",
                      })
                    }
                    className="self-start sm:self-center px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-colors shrink-0 shadow-2xs"
                  >
                    {bulkVerifyTeamMutation.isLoading
                      ? "Approving..."
                      : `Approve Filtered (${filteredPending.length})`}
                  </button>
                )}
              </div>

              {/* Mobile-Friendly Queue Filters */}
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={teamMemberFilter}
                  onChange={(e) => {
                    setTeamMemberFilter(e.target.value);
                    setPendingQueuePage(1);
                    setTeamListPage(1);
                  }}
                  className="h-8 rounded-lg border border-[var(--line)] bg-[var(--field)] px-2 text-xs font-semibold text-[var(--ink)] outline-none truncate"
                >
                  <option value="ALL">All Members ({pendingMembers.length})</option>
                  {pendingMembers.map((m) => (
                    <option key={m.id} value={m.id}>{m.name}</option>
                  ))}
                </select>
                <select
                  value={teamMetricFilter}
                  onChange={(e) => {
                    setTeamMetricFilter(e.target.value);
                    setPendingQueuePage(1);
                    setTeamListPage(1);
                  }}
                  className="h-8 rounded-lg border border-[var(--line)] bg-[var(--field)] px-2 text-xs font-semibold text-[var(--ink)] outline-none truncate"
                >
                  <option value="ALL">All Deliverables ({pendingMetrics.length})</option>
                  {pendingMetrics.map((m) => (
                    <option key={m} value={m}>{m}</option>
                  ))}
                </select>
              </div>

              {pagedPending.length === 0 ? (
                <div className="py-5 text-center text-xs text-[var(--muted)] rounded-xl border border-[var(--line)] bg-[var(--soft)]">
                  No pending items match these filters.
                </div>
              ) : (
                <div className="divide-y divide-[var(--line)] rounded-xl border border-[var(--line)] bg-[var(--soft)] px-3 max-h-[340px] overflow-y-auto">
                  {pagedPending.map((act: any) => renderTeamActivityRow(act))}
                </div>
              )}

              {totalPages > 1 && (
                <div className="flex items-center justify-between text-xs pt-1">
                  <span className="text-[var(--muted)]">
                    Page {safePage} of {totalPages}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={safePage <= 1}
                      onClick={() => setPendingQueuePage((p) => Math.max(1, p - 1))}
                      className="px-2.5 py-1 rounded-lg border border-[var(--line)] bg-[var(--field)] font-semibold disabled:opacity-40"
                    >
                      Prev
                    </button>
                    <button
                      type="button"
                      disabled={safePage >= totalPages}
                      onClick={() => setPendingQueuePage((p) => Math.min(totalPages, p + 1))}
                      className="px-2.5 py-1 rounded-lg border border-[var(--line)] bg-[var(--field)] font-semibold disabled:opacity-40"
                    >
                      Next
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })()}

        {/* 4 PREMIUM KPI CARDS (Team Overview for Leaders without personal sheet, else Personal KPIs) */}
        {hasTeamSection && !hasPersonalTargets ? (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
            <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4 shadow-2xs flex flex-col justify-between">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--muted)]">
                  Team Members
                </span>
                <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
                  <Users className="h-4 w-4" />
                </div>
              </div>
              <div className="mt-2.5 flex items-baseline justify-between">
                <span className="text-2xl sm:text-3xl font-black text-[var(--ink)] tracking-tight">
                  {teamData?.memberCount ?? 0}
                </span>
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-indigo-50 text-indigo-700 border border-indigo-200">
                  {teamData?.directReportCount ?? 0} direct
                </span>
              </div>
              <div className="mt-2 text-[11px] text-[var(--muted)] font-medium">
                Active reporting hierarchy
              </div>
            </div>

            {(() => {
              const tAvg = Math.round((teamData?.summary?.teamAvgScore ?? 0) * 10) / 10;
              const tRag = getRagMeta(tAvg);
              return (
                <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4 shadow-2xs flex flex-col justify-between">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--muted)]">
                      Team Avg Score
                    </span>
                    <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-50 text-amber-600">
                      <Trophy className="h-4 w-4" />
                    </div>
                  </div>
                  <div className="mt-2.5 flex items-baseline justify-between flex-wrap gap-1.5">
                    <span className={`text-2xl sm:text-3xl font-black ${tRag.textClass} tracking-tight`}>
                      {tAvg}%
                    </span>
                    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black border whitespace-nowrap ${tRag.badgeClass}`}>
                      <span className={`h-1.5 w-1.5 rounded-full ${tRag.dotClass}`} />
                      {tRag.label}
                    </span>
                  </div>
                  <div className="mt-2 h-1.5 w-full rounded-full bg-[var(--soft)] overflow-hidden">
                    <div
                      className={`h-full rounded-full ${tRag.barClass} transition-all duration-700`}
                      style={{ width: `${Math.min(100, Math.max(5, tAvg))}%` }}
                    />
                  </div>
                </div>
              );
            })()}

            <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4 shadow-2xs flex flex-col justify-between">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--muted)]">
                  Pending Approvals
                </span>
                <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-50 text-amber-600">
                  <Clock className="h-4 w-4" />
                </div>
              </div>
              <div className="mt-2.5 flex items-baseline justify-between">
                <span className="text-2xl sm:text-3xl font-black text-amber-600 tracking-tight">
                  {pendingTeamActivities.length}
                </span>
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-amber-50 text-amber-700 border border-amber-200">
                  {pendingTeamActivities.length > 0 ? "Action needed" : "All clear"}
                </span>
              </div>
              <div className="mt-2 text-[11px] text-[var(--muted)] font-medium">
                Team deliverables waiting review
              </div>
            </div>

            <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4 shadow-2xs flex flex-col justify-between">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--muted)]">
                  Team Submissions
                </span>
                <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-teal-500/10 text-teal-600 dark:text-teal-400">
                  <FileCheck2 className="h-4 w-4" />
                </div>
              </div>
              <div className="mt-2.5 flex items-baseline justify-between">
                <span className="text-2xl sm:text-3xl font-black text-[var(--ink)] tracking-tight">
                  {mergedTeamActivities.length}
                </span>
              </div>
              <div className="mt-2 text-[11px] text-[var(--muted)] font-medium">
                Total logged team deliverables
              </div>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
            {/* Card 1: My Targets */}
            <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4 shadow-2xs hover:shadow-xs transition-all relative overflow-hidden flex flex-col justify-between">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--muted)]">
                  My Targets
                </span>
                <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
                  <Target className="h-4 w-4" />
                </div>
              </div>
              <div className="mt-2.5 flex items-baseline justify-between">
                <span className="text-2xl sm:text-3xl font-black text-[var(--ink)] tracking-tight">
                  {kpiData.activeCount}
                </span>
                <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-emerald-50 text-emerald-700 border border-emerald-200">
                  <TrendingUp className="h-2.5 w-2.5" />
                  {kpiData.activeCount > 0 ? `${kpiData.activeCount} active` : "None"}
                </span>
              </div>
              <div className="mt-2 text-[11px] text-[var(--muted)] font-medium">
                Active assigned deliverables
              </div>
            </div>

            {/* Card 2: Month Performance % */}
            <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4 shadow-2xs hover:shadow-xs transition-all relative overflow-hidden flex flex-col justify-between">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--muted)] truncate">
                  {activeTarget ? `${formatTargetPeriodLabel(activeTarget)} Score` : "Month Score"}
                </span>
                <div className={`flex h-8 w-8 items-center justify-center rounded-xl shrink-0 ${overallRag.rag === "GREEN"
                      ? "bg-emerald-50 text-emerald-600"
                      : overallRag.rag === "AMBER"
                        ? "bg-amber-50 text-amber-600"
                        : "bg-rose-50 text-rose-600"
                      }`}>
                  <Trophy className="h-4 w-4" />
                </div>
              </div>
              <div className="mt-2.5 flex items-baseline justify-between flex-wrap gap-1.5">
                <span className={`text-2xl sm:text-3xl font-black ${overallRag.textClass} tracking-tight`}>
                  {kpiData.achievedScore}%
                </span>
                <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black border whitespace-nowrap shrink-0 ${overallRag.badgeClass}`}>
                  <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${overallRag.dotClass}`} />
                  {overallRag.label}
                </span>
              </div>
              {/* Progress Accent Bar with strict RAG color */}
              <div className="mt-2 h-1.5 w-full rounded-full bg-[var(--soft)] overflow-hidden">
                <div
                  className={`h-full rounded-full ${overallRag.barClass} transition-all duration-700`}
                  style={{ width: `${Math.min(100, Math.max(5, kpiData.achievedScore))}%` }}
                />
              </div>
            </div>

            {/* Card 3: Pending */}
            <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4 shadow-2xs hover:shadow-xs transition-all relative overflow-hidden flex flex-col justify-between">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--muted)]">
                  Pending
                </span>
                <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-50 text-amber-600">
                  <Clock className="h-4 w-4" />
                </div>
              </div>
              <div className="mt-2.5 flex items-baseline justify-between">
                <span className="text-2xl sm:text-3xl font-black text-amber-600 tracking-tight">
                  {kpiData.pendingCount}
                </span>
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-amber-50 text-amber-700 border border-amber-200">
                  Under review
                </span>
              </div>
              <div className="mt-2 text-[11px] text-[var(--muted)] font-medium">
                Deliverables awaiting TL review
              </div>
            </div>

            {/* Card 4: My Revenue (only if employee has a revenue target) or Attendance Discipline */}
            {kpiData.hasRevenueTarget ? (
              <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4 shadow-2xs hover:shadow-xs transition-all relative overflow-hidden flex flex-col justify-between">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--muted)]">
                    My Revenue
                  </span>
                  <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-teal-500/10 text-teal-600 dark:text-teal-400">
                    <Banknote className="h-4 w-4" />
                  </div>
                </div>
                <div className="mt-2.5 flex items-baseline justify-between">
                  <span className="text-2xl sm:text-3xl font-black text-[var(--ink)] tracking-tight">
                    {formatCurrency(kpiData.achievedRevenue)}
                  </span>
                </div>
                <div className="mt-2 text-[11px] text-teal-600 dark:text-teal-400 font-bold flex items-center gap-1">
                  <TrendingUp className="h-3 w-3" />
                  Verified performance credit
                </div>
              </div>
            ) : (
              <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4 shadow-2xs hover:shadow-xs transition-all relative overflow-hidden flex flex-col justify-between">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--muted)]">
                    Attendance
                  </span>
                  <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-teal-500/10 text-teal-600 dark:text-teal-400">
                    <Clock className="h-4 w-4" />
                  </div>
                </div>
                <div className="mt-2.5 flex items-baseline justify-between">
                  <span className="text-2xl sm:text-3xl font-black text-[var(--ink)] tracking-tight">
                    {attendanceData.pct}%
                  </span>
                </div>
                <div className="mt-2 text-[11px] text-[var(--muted)] font-medium">
                  {attendanceData.earned} / {attendanceData.expected} Days (10% weight)
                </div>
              </div>
            )}
          </div>
        )}

        {(hasPersonalTargets || !hasTeamSection) && (
          <>
            {/* ANALYTICS SECTION: PERFORMANCE OVERVIEW + TARGET DISTRIBUTION */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              {/* Graph A: My Performance Overview Area Chart (2 cols) */}
              <div className="lg:col-span-2">
                <PerformanceOverviewAreaChart
                  currentScore={kpiData.achievedScore}
                  monthlyPoints={
                    selectedMonth === "ALL" && monthWiseTargetsSummary.length > 1
                      ? monthWiseTargetsSummary.map((m) => ({
                        month: m.label,
                        target: 100,
                        achieved: Math.round(m.score),
                      }))
                      : activeTarget?.items && activeTarget.items.length > 0
                        ? activeTarget.items.map((it: any) => ({
                          month: String(it.title || "Item").length > 10 ? `${String(it.title || "Item").slice(0, 9)}…` : String(it.title || "Item"),
                          target: 100,
                          achieved: Math.round(it.completionRate ?? 0),
                        }))
                        : undefined
                  }
                />
              </div>

              {/* Graph B: Target Distribution Donut Chart (1 col) */}
              <div className="lg:col-span-1">
                <TargetDistributionDonutChart
                  achievedPct={Math.min(100, Math.round(kpiData.achievedScore))}
                  pendingPct={Math.max(0, Math.round(100 - kpiData.achievedScore))}
                  missedPct={0}
                />
              </div>
            </div>

            {/* MY TARGET DETAILS (RESPONSIVE: MOBILE CARDS + DESKTOP TABLE WITH STRICT RAG) */}
            <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4 sm:p-6 shadow-2xs space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[var(--line)] pb-4">
                <div className="flex items-center gap-2.5">
                  <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
                    <Layers className="h-4 w-4" />
                  </div>
                  <div>
                    <h3 className="text-base font-black text-[var(--ink)] tracking-tight flex items-center gap-2 flex-wrap">
                      My Target Details
                      {activeTarget && (
                        <span className="px-2 py-0.5 rounded-lg bg-indigo-50 text-indigo-700 border border-indigo-200/80 text-[11px] font-extrabold">
                          {formatTargetPeriodLabel(activeTarget)}
                        </span>
                      )}
                    </h3>
                    <p className="text-xs text-[var(--muted)] font-medium">
                      {assignedCompany} • Strict 90% Deliverables + 10% Attendance Discipline Weightage
                    </p>
                  </div>
                </div>

                {/* RAG Legend & Company Badge */}
                <div className="flex items-center gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5 text-[10px] font-bold">
                    <span className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-50 text-rose-700 border border-rose-200">
                      <span className="h-1.5 w-1.5 rounded-full bg-rose-500" />
                      Red (&lt;50%)
                      Low (≤50%)
                    </span>
                    <span className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200">
                      <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                      Amber (50-99%)
                      On Track (51-99%)
                    </span>
                    <span className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                      Green (100%)
                      Achieved (100%)
                    </span>
                  </div>
                  <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200/70 flex items-center gap-1">
                    <Building2 className="h-3 w-3" />
                    {assignedCompany}
                  </span>
                </div>
              </div>

              {filteredMyTargets.length > 1 && (
                <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                  {filteredMyTargets.map((t: any) => {
                    const isSel = t.id === activeTarget?.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setSelectedTargetId(t.id)}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold whitespace-nowrap border transition-colors cursor-pointer ${isSel
                          ? "bg-indigo-600 text-white border-indigo-600"
                          : "bg-[var(--soft)] text-[var(--muted)] border-[var(--line)] hover:text-[var(--ink)]"
                          }`}
                      >
                        {formatTargetPeriodLabel(t)} · {(t.periodType || "MONTHLY").toLowerCase()} ({Math.round((t.totalScore ?? 0) * 10) / 10}%)
                      </button>
                    );
                  })}
                </div>
              )}

              {isLoading ? (
                <div className="py-12 text-center space-y-2">
                  <Loader2 className="h-7 w-7 text-indigo-600 animate-spin mx-auto" />
                  <p className="text-xs text-[var(--muted)] font-medium">Loading target details...</p>
                </div>
              ) : !activeTarget ? (
                <div className="p-8 text-center bg-[var(--soft)] rounded-2xl border border-[var(--line)] space-y-2">
                  <div className="text-3xl">🎯</div>
                  <h4 className="font-bold text-[var(--ink)] text-sm">No Target Sheet Found for Selected Period</h4>
                  <p className="text-xs text-[var(--muted)] max-w-md mx-auto">
                    No targets found for{" "}
                    {selectedMonth !== "ALL" ? `${MONTHS_FULL[selectedMonth - 1]} ` : ""}
                    {selectedYear === "ALL" ? "selected filters" : selectedYear}
                    {selectedPeriod === "ALL" ? "" : ` (${selectedPeriod.toLowerCase()})`}. Choose another year/month above or view all available history.
                  </p>
                  {(myTargets ?? []).length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedYear("ALL");
                        setSelectedMonth("ALL");
                        setSelectedPeriod("ALL");
                      }}
                      className="mt-1 inline-flex items-center px-3 py-1.5 rounded-xl bg-indigo-600 text-white text-xs font-bold hover:bg-indigo-700 transition-colors cursor-pointer"
                    >
                      Show All Available Months ({(myTargets ?? []).length})
                    </button>
                  )}
                </div>
              ) : (
                <>
                  {/* 1. MOBILE RESPONSIVE CARDS VIEW (md:hidden) */}
                  <div className="block md:hidden space-y-3">
                    {/* Attendance Discipline Mobile Card */}
                    <div className="rounded-xl border border-[var(--line)] bg-[var(--card)] p-3.5 shadow-2xs space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-blue-50 text-blue-600 shrink-0">
                            <Clock className="h-3.5 w-3.5" />
                          </div>
                          <div>
                            <h4 className="font-bold text-[var(--ink)] text-xs">Attendance Discipline</h4>
                            <span className="text-[10px] text-[var(--muted)] font-medium">
                              10% Weightage • Standard Punctuality
                            </span>
                          </div>
                        </div>
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-black border shrink-0 ${attendanceData.rag.badgeClass}`}>
                          {attendanceData.rag.label} ({attendanceData.pct}%)
                        </span>
                      </div>

                      {/* Progress Bar */}
                      <div className="h-2 w-full rounded-full bg-[var(--soft)] overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-500 ${attendanceData.rag.barClass}`}
                          style={{ width: `${Math.max(4, Math.min(100, attendanceData.pct))}%` }}
                        />
                      </div>

                      {/* Metrics & Status */}
                      <div className="flex items-center justify-between text-xs pt-1 border-t border-[var(--line)]">
                        <div>
                          <span className="text-[10px] text-[var(--muted)] block font-bold">WORKING DAYS</span>
                          <span className="font-extrabold text-[var(--ink)]">
                            {attendanceData.earned} / {attendanceData.expected} Days
                          </span>
                        </div>
                        <div className="text-center">
                          <span className="text-[10px] text-[var(--muted)] block font-bold">SCORE</span>
                          <span className="font-extrabold text-indigo-700">
                            {attendanceData.score} / 10 Pts
                          </span>
                        </div>
                        <div className="text-right">
                          <span className="text-[10px] text-[var(--muted)] italic">Auto-calculated</span>
                        </div>
                      </div>
                    </div>

                    {/* Deliverable Items Mobile Cards */}
                    {(activeTarget.items || []).map((item: any) => {
                      const targetVal = Number(item.targetValue) || 1;
                      const achievedVal = Number(item.achievedValue) || 0;
                      const completion = item.completionRate != null
                        ? Math.min(100, Math.round(Number(item.completionRate)))
                        : Math.min(100, Math.round((achievedVal / targetVal) * 100));
                      const rag = getRagMeta(completion);

                      return (
                        <div
                          key={item.id}
                          className="rounded-xl border border-[var(--line)] bg-[var(--card)] p-3.5 shadow-2xs space-y-2.5"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600 shrink-0">
                                <Target className="h-3.5 w-3.5" />
                              </div>
                              <div className="min-w-0">
                                <h4 className="font-bold text-[var(--ink)] text-xs truncate">
                                  {item.title}
                                </h4>
                                <div className="text-[10px] text-[var(--muted)] font-medium">
                                  {item.category || "General"} •{" "}
                                  <span className="font-semibold text-indigo-600">
                                    {item.weightPercent}% Weight
                                  </span>
                                </div>
                              </div>
                            </div>
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-black border shrink-0 ${rag.badgeClass}`}>
                              {rag.label} ({completion}%)
                            </span>
                          </div>

                          {/* Progress Bar */}
                          <div className="h-2 w-full rounded-full bg-[var(--soft)] overflow-hidden">
                            <div
                              className={`h-full rounded-full transition-all duration-500 ${rag.barClass}`}
                              style={{ width: `${Math.max(4, completion)}%` }}
                            />
                          </div>

                          {/* Metrics & Action Row */}
                          <div className="flex items-center justify-between text-xs pt-1 border-t border-[var(--line)]">
                            <div className="space-y-0.5">
                              <div className="text-[10px] text-[var(--muted)] font-semibold">
                                Target:{" "}
                                <span className="text-[var(--ink)] font-bold">
                                  {item.unit === "INR"
                                    ? formatCurrency(item.targetValue)
                                    : `${item.targetValue} ${item.unit}`}
                                </span>
                              </div>
                              <div className="text-[10px] text-[var(--muted)] font-semibold">
                                Achieved:{" "}
                                <span className="text-[var(--ink)] font-extrabold">
                                  {item.unit === "INR"
                                    ? formatCurrency(item.achievedValue)
                                    : `${item.achievedValue} ${item.unit}`}
                                </span>
                              </div>
                            </div>

                            <button
                              type="button"
                              onClick={() => openLogModalForItem(item)}
                              className="px-3.5 py-1.5 rounded-lg text-xs font-extrabold bg-indigo-600 text-white hover:bg-indigo-700 active:scale-95 transition-all shadow-xs flex items-center gap-1"
                            >
                              <Plus className="h-3 w-3" />
                              Log Work
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* 2. DESKTOP TABLE VIEW (hidden md:block) */}
                  <div className="hidden md:block overflow-x-auto">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead>
                        <tr className="border-b border-[var(--line)] text-[11px] font-bold uppercase tracking-wider text-[var(--muted)]">
                          <th className="pb-3 pl-1 font-bold">Goal / Milestone</th>
                          <th className="pb-3 font-bold">Category</th>
                          <th className="pb-3 font-bold">Target</th>
                          <th className="pb-3 font-bold">Achieved</th>
                          <th className="pb-3 font-bold text-center">Completion</th>
                          <th className="pb-3 font-bold text-center">RAG Status</th>
                          <th className="pb-3 pr-1 text-right font-bold">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--line)] font-medium text-[var(--ink)]">
                        {/* 1. Attendance Discipline Row */}
                        <tr className="hover:bg-[var(--soft)] transition-colors">
                          <td className="py-3.5 pl-1">
                            <div className="flex items-center gap-2.5">
                              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-blue-50 text-blue-600 shrink-0">
                                <Clock className="h-3.5 w-3.5" />
                              </div>
                              <div>
                                <div className="font-bold text-[var(--ink)]">Attendance Discipline</div>
                                <div className="text-[10px] text-[var(--muted)]">
                                  Standard Working Days Punctuality
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="py-3.5">
                            <span className="rounded-md bg-[var(--soft)] px-2 py-0.5 text-[10px] font-bold text-[var(--ink)]">
                              Attendance (10%)
                            </span>
                          </td>
                          <td className="py-3.5 font-bold text-[var(--ink)]">
                            {attendanceData.expected} Days (10 Pts)
                          </td>
                          <td className="py-3.5 font-bold text-indigo-600">
                            {attendanceData.earned} Days ({attendanceData.score} Pts)
                          </td>
                          <td className="py-3.5 text-center font-bold">
                            {attendanceData.pct}%
                          </td>
                          <td className="py-3.5 text-center">
                            <span
                              className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-black border ${attendanceData.rag.badgeClass}`}
                            >
                              <span className={`h-1.5 w-1.5 rounded-full ${attendanceData.rag.dotClass}`} />
                              {attendanceData.rag.label}
                            </span>
                          </td>
                          <td className="py-3.5 pr-1 text-right">
                            <span className="text-[10px] text-[var(--muted)] italic">Auto-calculated</span>
                          </td>
                        </tr>

                        {/* 2. Custom Role Deliverable Items */}
                        {(activeTarget.items || []).map((item: any) => {
                          const targetVal = Number(item.targetValue) || 1;
                          const achievedVal = Number(item.achievedValue) || 0;
                          const completion = item.completionRate != null
                            ? Math.min(100, Math.round(Number(item.completionRate)))
                            : Math.min(100, Math.round((achievedVal / targetVal) * 100));
                          const rag = getRagMeta(completion);

                          return (
                            <tr key={item.id} className="hover:bg-[var(--soft)] transition-colors">
                              <td className="py-3.5 pl-1">
                                <div className="flex items-center gap-2.5">
                                  <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600 shrink-0">
                                    <Target className="h-3.5 w-3.5" />
                                  </div>
                                  <div className="min-w-0">
                                    <div className="font-bold text-[var(--ink)] truncate max-w-[200px] sm:max-w-xs">
                                      {item.title}
                                    </div>
                                    <div className="text-[10px] text-[var(--muted)] font-normal">
                                      {item.notes || "Assigned deliverable KPI"}
                                    </div>
                                  </div>
                                </div>
                              </td>
                              <td className="py-3.5">
                                <span className="rounded-md bg-[var(--soft)] px-2 py-0.5 text-[10px] font-bold text-[var(--ink)]">
                                  {item.category || "General"} ({item.weightPercent}%)
                                </span>
                              </td>
                              <td className="py-3.5 font-bold text-[var(--ink)]">
                                {item.unit === "INR"
                                  ? formatCurrency(item.targetValue)
                                  : `${item.targetValue} ${item.unit}`}
                              </td>
                              <td className="py-3.5 font-bold text-[var(--ink)]">
                                {item.unit === "INR"
                                  ? formatCurrency(item.achievedValue)
                                  : `${item.achievedValue} ${item.unit}`}
                              </td>
                              <td className="py-3.5 text-center font-bold">
                                {completion}%
                              </td>
                              <td className="py-3.5 text-center">
                                <span
                                  className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-black border ${rag.badgeClass}`}
                                >
                                  <span className={`h-1.5 w-1.5 rounded-full ${rag.dotClass}`} />
                                  {rag.label}
                                </span>
                              </td>
                              <td className="py-3.5 pr-1 text-right">
                                <button
                                  type="button"
                                  onClick={() => openLogModalForItem(item)}
                                  className="px-3 py-1 rounded-lg text-xs font-bold bg-indigo-50 text-indigo-600 hover:bg-indigo-600 hover:text-white transition-all shadow-2xs"
                                >
                                  + Log
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {/* Big Primary Action: Submit Performance Button */}
                  <div className="pt-3 flex justify-center">
                    <Button
                      onClick={() => openLogModalForItem()}
                      className="w-full sm:w-auto px-8 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-700 hover:to-violet-700 text-white font-extrabold text-sm shadow-sm gap-2 transition-all hover:scale-[1.01]"
                    >
                      <Plus className="h-4 w-4" />
                      Submit Performance
                    </Button>
                  </div>
                </>
              )}
            </div>

            {/* MY SUBMITTED WORK / ACTIVITY LOGS */}
            <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-3.5 sm:p-6 shadow-2xs space-y-4 overflow-hidden">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[var(--line)] pb-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
                    <FileCheck2 className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-sm font-bold text-[var(--ink)] truncate">
                      My Submitted Work ({(activeTarget?.activities || []).length})
                    </h3>
                    <p className="text-[11px] text-[var(--muted)] font-medium leading-snug">
                      Check everything you logged &bull; Delete pending entries if entered by mistake
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-4 sm:flex items-center gap-1.5 w-full sm:w-auto">
                  {(["ALL", "PENDING", "APPROVED", "REJECTED"] as const).map((st) => {
                    const isSelected = submissionFilter === st;
                    const btnClass = isSelected
                      ? "px-2 sm:px-2.5 py-1.5 sm:py-1 rounded-lg text-[11px] font-bold text-center transition-colors bg-indigo-600 text-white"
                      : "px-2 sm:px-2.5 py-1.5 sm:py-1 rounded-lg text-[11px] font-bold text-center transition-colors bg-[var(--soft)] text-[var(--muted)] hover:text-[var(--ink)]";
                    return (
                      <button
                        key={st}
                        type="button"
                        onClick={() => setSubmissionFilter(st)}
                        className={btnClass}
                      >
                        {st === "ALL" ? "All" : st.charAt(0) + st.slice(1).toLowerCase()}
                      </button>
                    );
                  })}
                </div>
              </div>

              {(() => {
                const allActs = activeTarget?.activities || [];
                const filteredActs =
                  submissionFilter === "ALL"
                    ? allActs
                    : allActs.filter((a: any) => a.status === submissionFilter);

                if (filteredActs.length === 0) {
                  return (
                    <div className="py-6 text-center text-xs font-medium text-[var(--muted)]">
                      {allActs.length === 0
                        ? "No work submitted yet for this target. Click 'Submit Performance' above to log your work."
                        : `No ${submissionFilter.toLowerCase()} submissions found.`}
                    </div>
                  );
                }

                return (
                  <div className="divide-y divide-[var(--line)]">
                    {filteredActs.map((act: any) => {
                      const statusBadge =
                        act.status === "APPROVED"
                          ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                          : act.status === "REJECTED"
                            ? "bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30"
                            : "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30";
                      const itemUnit = act.targetItem?.unit;
                      const qtyDisplay =
                        itemUnit === "INR"
                          ? formatCurrency(act.revenueAmount || act.quantity || 0)
                          : `${act.quantity}${itemUnit ? ` ${itemUnit}` : ""}`;

                      return (
                        <div key={act.id} className="py-3.5 first:pt-1 last:pb-1 flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                          <div className="space-y-1.5 min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-xs sm:text-sm font-extrabold text-[var(--ink)]">
                                {act.targetItem?.title || act.title || act.activityType}
                              </span>
                              <span className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold border ${statusBadge}`}>
                                {act.status}
                              </span>
                              <span className="px-2 py-0.5 rounded-md bg-[var(--soft)] text-[var(--ink)] text-[11px] font-bold">
                                {qtyDisplay}
                              </span>
                              {act.revenueAmount > 0 && itemUnit !== "INR" && (
                                <span className="px-2 py-0.5 rounded-md bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold">
                                  {formatCurrency(act.revenueAmount)}
                                </span>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--muted)]">
                              <span>
                                Date:{" "}
                                <strong className="text-[var(--ink)]">
                                  {formatSafeActivityDate(act.activityDate)}
                                </strong>
                              </span>
                              {act.projectName && (
                                <span>
                                  Project: <strong className="text-[var(--ink)]">{act.projectName}</strong>
                                </span>
                              )}
                              {act.clientName && (
                                <span>
                                  Client: <strong className="text-[var(--ink)]">{act.clientName}</strong>
                                </span>
                              )}
                              {act.clientPhone && (
                                <span>
                                  Phone: <strong className="text-[var(--ink)]">{act.clientPhone}</strong>
                                </span>
                              )}
                              {act.unitNumber && (
                                <span>
                                  Unit: <strong className="text-[var(--ink)]">{act.unitNumber}</strong>
                                </span>
                              )}
                              {act.proofUrl && (
                                <a
                                  href={act.proofUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400 font-bold hover:underline"
                                >
                                  Proof <ExternalLink className="h-3 w-3" />
                                </a>
                              )}
                            </div>

                            {act.notes && (
                              <p className="text-[11px] text-[var(--muted)] bg-[var(--soft)] rounded-lg px-2.5 py-1.5 break-words">
                                {act.notes}
                              </p>
                            )}

                            {act.status === "REJECTED" && act.rejectionReason && (
                              <p className="text-[11px] font-semibold text-rose-700 dark:text-rose-300 bg-rose-500/10 border border-rose-500/20 rounded-lg px-2.5 py-1.5 break-words">
                                Rejection Reason: {act.rejectionReason}
                              </p>
                            )}
                          </div>

                          {act.status !== "APPROVED" && (
                            <button
                              type="button"
                              disabled={processingActivityIds.has(act.id) || deleteActivityMutation.isLoading}
                              onClick={() => {
                                if (window.confirm("Delete this submitted entry?")) {
                                  deleteActivityMutation.mutate({ id: act.id });
                                }
                              }}
                              className="w-full sm:w-auto justify-center self-start inline-flex items-center gap-1.5 px-3 py-2 sm:px-2.5 sm:py-1.5 rounded-lg text-[11px] font-bold text-rose-600 bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/20 transition-colors shrink-0 disabled:opacity-50"
                              title="Delete entry"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              {processingActivityIds.has(act.id) ? "Deleting..." : "Delete"}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })()}
            </div>
          </>
        )}

        {/* TEAM LEADER HIERARCHY SECTION (PRESERVED) */}
        {
          hasTeamSection && teamData && (
            <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4 sm:p-6 shadow-2xs space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[var(--line)] pb-3">
                <div className="flex items-center gap-2.5">
                  <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
                    <Users className="h-4 w-4" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-[var(--ink)]">
                      My Team Targets &amp; Hierarchy
                    </h3>
                    <p className="text-[11px] text-[var(--muted)] font-medium">
                      {teamData.leaderName} • {teamData.memberCount} team member(s) •{" "}
                      {selectedMonth !== "ALL" ? `${MONTHS_SHORT[selectedMonth - 1]} ` : ""}
                      {selectedYear === "ALL" ? "All Years" : selectedYear}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 self-start sm:self-center flex-wrap">
                  <button
                    type="button"
                    disabled={syncTeamTargetsMutation.isLoading}
                    onClick={() => syncTeamTargetsMutation.mutate()}
                    className="px-2.5 py-1 rounded-full text-xs font-bold bg-[var(--soft)] text-[var(--ink)] border border-[var(--line)] hover:border-indigo-400 transition-colors"
                  >
                    {syncTeamTargetsMutation.isLoading ? "Syncing..." : "↻ Sync Team Targets"}
                  </button>
                  <span className="px-3 py-1 rounded-full text-xs font-extrabold bg-indigo-50 text-indigo-700 border border-indigo-200/70">
                    Team Avg: {teamData.summary?.teamAvgScore || 0}%
                  </span>
                </div>
              </div>

              <TeamLeaderComparisonChart
                teamTargetVisits={teamData.summary?.teamTargetVisits ?? 0}
                teamAchievedVisits={teamData.summary?.teamAchievedVisits ?? 0}
                teamTargetBookings={teamData.summary?.teamTargetBookings ?? 0}
                teamAchievedBookings={teamData.summary?.teamAchievedBookings ?? 0}
                teamTargetRevenue={teamData.summary?.teamTargetRevenue ?? 0}
                teamAchievedRevenue={teamData.summary?.teamAchievedRevenue ?? 0}
                members={(teamData.hierarchyMembers ?? teamData.directReports ?? []).map((member: any) => {
                  const mTarget = (teamData.teamTargets ?? []).find((t: any) => t.employeeId === member.id);
                  const mItems = mTarget?.items || [];
                  const itemVisitsTarget = mItems.filter((i: any) => (i.title || "").toLowerCase().includes("visit")).reduce((s: number, i: any) => s + (i.targetValue || 0), 0);
                  const itemVisitsAchieved = mItems.filter((i: any) => (i.title || "").toLowerCase().includes("visit")).reduce((s: number, i: any) => s + (i.achievedValue || 0), 0);
                  const itemBookingsTarget = mItems.filter((i: any) => (i.title || "").toLowerCase().includes("booking")).reduce((s: number, i: any) => s + (i.targetValue || 0), 0);
                  const itemBookingsAchieved = mItems.filter((i: any) => (i.title || "").toLowerCase().includes("booking")).reduce((s: number, i: any) => s + (i.achievedValue || 0), 0);
                  const itemRevTarget = mItems.filter((i: any) => (i.unit || "").toUpperCase() === "INR").reduce((s: number, i: any) => s + (i.targetValue || 0), 0);
                  const itemRevAchieved = mItems.filter((i: any) => (i.unit || "").toUpperCase() === "INR").reduce((s: number, i: any) => s + (i.achievedValue || 0), 0);
                  return {
                    id: member.id,
                    name: `${member.firstName} ${member.lastName}`,
                    role: `${member.designation?.title || "Staff"} (${member.employeeCode || "RS"})${member.status && ["RESIGNED", "TERMINATED", "EXIT"].includes(member.status) ? ` • ${member.status}` : ""}`,
                    score: mTarget?.totalScore ?? 0,
                    visits: mTarget?.currentVisits || itemVisitsAchieved || 0,
                    targetVisits: mTarget?.targetVisits || itemVisitsTarget || 0,
                    bookings: mTarget?.currentBookings || itemBookingsAchieved || 0,
                    targetBookings: mTarget?.targetBookings || itemBookingsTarget || 0,
                    revenue: mTarget?.currentRevenue || itemRevAchieved || 0,
                    targetRevenue: mTarget?.targetRevenue || itemRevTarget || 0,
                    items: mItems.map((it: any) => ({
                      id: it.id,
                      title: it.title,
                      unit: it.unit || "units",
                      targetValue: Number(it.targetValue || 0),
                      achievedValue: Number(it.achievedValue || 0),
                    })),
                  };
                })}
              />

              {/* Team Member Submissions & Complete Details (Client Name, Project, Proof, Notes, Status) */}
              {(() => {
                const allTeamActs = mergedTeamActivities;
                const pendingTeamActs = pendingTeamActivities;
                const memberMap = new Map<string, { id: string; name: string }>();
                const metricSet = new Set<string>();
                for (const act of allTeamActs) {
                  if (act.employee?.id) {
                    memberMap.set(act.employee.id, {
                      id: act.employee.id,
                      name: `${act.employee.firstName || ""} ${act.employee.lastName || ""}`.trim(),
                    });
                  }
                  const ml = (act.targetItem?.title || act.title || act.activityType || "").trim();
                  if (ml) metricSet.add(ml);
                }
                const allMemberOptions = Array.from(memberMap.values()).sort((a, b) => a.name.localeCompare(b.name));
                const allMetricOptions = Array.from(metricSet).sort();

                const q = teamActivitySearch.trim().toLowerCase();
                const filteredTeamActs = allTeamActs.filter((act) => {
                  if (teamActivityFilter !== "ALL" && act.status !== teamActivityFilter) return false;
                  if (teamMemberFilter !== "ALL" && act.employee?.id !== teamMemberFilter) return false;
                  if (teamMetricFilter !== "ALL") {
                    const ml = (act.targetItem?.title || act.title || act.activityType || "").trim();
                    if (ml !== teamMetricFilter) return false;
                  }
                  if (!q) return true;
                  const hay = `${act.employee?.firstName || ""} ${act.employee?.lastName || ""} ${act.employee?.employeeCode || ""} ${act.targetItem?.title || ""} ${act.title || ""} ${act.projectName || ""} ${act.clientName || ""} ${act.clientPhone || ""} ${act.unitNumber || ""}`.toLowerCase();
                  return hay.includes(q);
                });
                const listPageSize = 5;
                const listTotalPages = Math.max(1, Math.ceil(filteredTeamActs.length / listPageSize));
                const safeListPage = Math.min(teamListPage, listTotalPages);
                const pagedTeamActs = filteredTeamActs.slice(
                  (safeListPage - 1) * listPageSize,
                  safeListPage * listPageSize
                );

                return (
                  <div className="pt-4 border-t border-[var(--line)] space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                      <div>
                        <h4 className="text-xs font-extrabold text-[var(--ink)] uppercase tracking-wider">
                          Team Member Work &amp; Submissions ({filteredTeamActs.length})
                        </h4>
                        <p className="text-[11px] text-[var(--muted)]">
                          Filter by member or deliverable • Compact view on mobile
                        </p>
                      </div>
                      {pendingTeamActs.length > 0 && (
                        <button
                          type="button"
                          disabled={bulkVerifyTeamMutation.isLoading}
                          onClick={() =>
                            bulkVerifyTeamMutation.mutate({
                              activityIds: pendingTeamActs.map((a: any) => a.id),
                              action: "APPROVE",
                            })
                          }
                          className="self-start sm:self-center px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold transition-colors shrink-0"
                        >
                          Approve All Pending ({pendingTeamActs.length})
                        </button>
                      )}
                    </div>

                    <div className="flex flex-col gap-2">
                      <div className="flex flex-wrap items-center gap-1.5 w-full">
                        {(["ALL", "PENDING", "APPROVED", "REJECTED"] as const).map((tab) => {
                          const active = teamActivityFilter === tab;
                          const btnCls = active
                            ? "px-2.5 py-1 rounded-lg text-[11px] font-bold bg-indigo-600 text-white text-center whitespace-nowrap"
                            : "px-2.5 py-1 rounded-lg text-[11px] font-bold bg-[var(--soft)] text-[var(--muted)] hover:text-[var(--ink)] text-center whitespace-nowrap";
                          return (
                            <button
                              key={tab}
                              type="button"
                              onClick={() => {
                                setTeamActivityFilter(tab);
                                setTeamListPage(1);
                              }}
                              className={btnCls}
                            >
                              {tab === "ALL" ? `All (${allTeamActs.length})` : tab === "PENDING" ? `Pending (${pendingTeamActs.length})` : tab.charAt(0) + tab.slice(1).toLowerCase()}
                            </button>
                          );
                        })}
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                        <input
                          type="text"
                          placeholder="Search member, client..."
                          value={teamActivitySearch}
                          onChange={(e) => {
                            setTeamActivitySearch(e.target.value);
                            setTeamListPage(1);
                          }}
                          className="col-span-2 sm:col-span-1 h-8 w-full rounded-lg border border-[var(--line)] bg-[var(--field)] px-2.5 text-xs text-[var(--ink)] outline-none focus:border-indigo-500"
                        />
                        <select
                          value={teamMemberFilter}
                          onChange={(e) => {
                            setTeamMemberFilter(e.target.value);
                            setTeamListPage(1);
                          }}
                          className="h-8 rounded-lg border border-[var(--line)] bg-[var(--field)] px-2 text-xs font-semibold text-[var(--ink)] outline-none truncate"
                        >
                          <option value="ALL">All Members ({allMemberOptions.length})</option>
                          {allMemberOptions.map((m) => (
                            <option key={m.id} value={m.id}>{m.name}</option>
                          ))}
                        </select>
                        <select
                          value={teamMetricFilter}
                          onChange={(e) => {
                            setTeamMetricFilter(e.target.value);
                            setTeamListPage(1);
                          }}
                          className="h-8 rounded-lg border border-[var(--line)] bg-[var(--field)] px-2 text-xs font-semibold text-[var(--ink)] outline-none truncate"
                        >
                          <option value="ALL">All Deliverables ({allMetricOptions.length})</option>
                          {allMetricOptions.map((m) => (
                            <option key={m} value={m}>{m}</option>
                          ))}
                        </select>
                      </div>
                    </div>

                    {pagedTeamActs.length === 0 ? (
                      <div className="py-6 text-center text-xs text-[var(--muted)] rounded-xl border border-[var(--line)] bg-[var(--soft)]">
                        No team submissions match this filter yet.
                      </div>
                    ) : (
                      <div className="divide-y divide-[var(--line)] rounded-xl border border-[var(--line)] bg-[var(--soft)] px-3.5 max-h-[360px] overflow-y-auto">
                        {pagedTeamActs.map((act: any) => renderTeamActivityRow(act))}
                      </div>
                    )}

                    {listTotalPages > 1 && (
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-[var(--muted)]">
                          Showing {(safeListPage - 1) * listPageSize + 1}–{Math.min(safeListPage * listPageSize, filteredTeamActs.length)} of {filteredTeamActs.length}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={safeListPage <= 1}
                            onClick={() => setTeamListPage((p) => Math.max(1, p - 1))}
                            className="px-2.5 py-1 rounded-lg border border-[var(--line)] bg-[var(--field)] font-semibold disabled:opacity-40"
                          >
                            Prev
                          </button>
                          <button
                            type="button"
                            disabled={safeListPage >= listTotalPages}
                            onClick={() => setTeamListPage((p) => Math.min(listTotalPages, p + 1))}
                            className="px-2.5 py-1 rounded-lg border border-[var(--line)] bg-[var(--field)] font-semibold disabled:opacity-40"
                          >
                            Next
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>
          )
        }
      </div >

      {/* SUBMISSION / PERFORMANCE LOG MODAL (MATCHING MOCKUP SUCCESS SCREEN) */}
      {
        showLogModal && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 sm:p-6 backdrop-blur-xs"
            onClick={handleCloseModal}
          >
            <div
              className="relative w-full max-w-lg max-h-[92vh] flex flex-col rounded-2xl bg-[var(--card)] text-[var(--ink)] border border-[var(--line)] shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Modal Header */}
              <div className="shrink-0 flex items-center justify-between border-b border-[var(--line)] p-4 sm:p-5 bg-[var(--card)]">
                <div className="flex items-center gap-2">
                  <Target className="h-5 w-5 text-indigo-600" />
                  <h3 className="font-extrabold text-[var(--ink)] text-base">
                    {showSubmittedSuccess ? "Submission Status" : "Log Deliverable / Milestone"}
                  </h3>
                </div>
                <button
                  onClick={handleCloseModal}
                  className="text-[var(--muted)] hover:text-[var(--ink)] rounded-lg p-1 transition-colors"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              {/* Modal Body: Celebratory Congratulations Screen OR Input Form */}
              {showSubmittedSuccess ? (
                <div className="p-6 sm:p-8 text-center space-y-4 my-auto overflow-y-auto">
                  {/* Celebratory Badge */}
                  <div className="relative mx-auto w-20 h-20 flex items-center justify-center">
                    <div
                      className={`absolute inset-0 rounded-full animate-ping opacity-30 ${submissionCelebration?.isTargetCompleted ? "bg-amber-200" : "bg-emerald-200"
                        }`}
                    />
                    <div
                      className={`h-16 w-16 rounded-full text-white flex items-center justify-center shadow-lg ${submissionCelebration?.isTargetCompleted
                        ? "bg-gradient-to-br from-amber-400 to-emerald-500 shadow-amber-500/30"
                        : "bg-gradient-to-br from-emerald-500 to-teal-600 shadow-emerald-500/30"
                        }`}
                    >
                      {submissionCelebration?.isTargetCompleted ? (
                        <Trophy className="h-8 w-8 stroke-[2.2]" />
                      ) : (
                        <Sparkles className="h-8 w-8 stroke-[2.2]" />
                      )}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <span
                      className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider ${submissionCelebration?.isTargetCompleted
                        ? "bg-amber-500/15 text-amber-600 dark:text-amber-300 border border-amber-500/30"
                        : "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 border border-emerald-500/30"
                        }`}
                    >
                      {submissionCelebration?.isTargetCompleted
                        ? "100% Target Achieved!"
                        : "Great Progress!"}
                    </span>
                    <h4 className="text-xl font-black text-[var(--ink)] tracking-tight">
                      {submissionCelebration?.isTargetCompleted
                        ? "Congratulations! Target Completed!"
                        : "Congratulations! Work Submitted!"}
                    </h4>
                    <p className="text-xs text-[var(--muted)] font-medium max-w-sm mx-auto">
                      Submitted for <strong className="text-[var(--ink)]">{assignedCompany}</strong> • Sent to your manager for verification.
                    </p>
                  </div>

                  {/* Logged Summary Pill */}
                  {submissionCelebration && (
                    <div className="rounded-xl border border-[var(--line)] bg-[var(--soft)] p-3 max-w-sm mx-auto text-left space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-bold text-[var(--ink)] truncate">
                          {submissionCelebration.itemTitle}
                        </span>
                        <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 font-extrabold shrink-0">
                          {submissionCelebration.loggedLabel}
                        </span>
                      </div>
                      {submissionCelebration.progressLabel && (
                        <div className="flex items-center justify-between text-[11px] text-[var(--muted)]">
                          <span>Projected Progress</span>
                          <span className="font-bold text-[var(--ink)]">
                            {submissionCelebration.progressLabel}
                            {submissionCelebration.projectedPct != null
                              ? ` (${submissionCelebration.projectedPct}%)`
                              : ""}
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Motivational Quote Box */}
                  {submissionCelebration?.quote && (
                    <div className="rounded-xl border border-indigo-500/20 bg-indigo-500/5 px-4 py-3 max-w-sm mx-auto">
                      <p className="text-xs italic font-semibold text-[var(--ink)] leading-relaxed">
                        &ldquo;{submissionCelebration.quote}&rdquo;
                      </p>
                    </div>
                  )}

                  <div className="pt-1">
                    <Button
                      onClick={handleCloseModal}
                      className="w-full sm:w-auto px-6 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-extrabold text-xs shadow-xs"
                    >
                      Keep Going &rarr;
                    </Button>
                  </div>
                </div>
              ) : (
                <form onSubmit={handleSubmitActivity} className="flex-1 flex flex-col min-h-0 overflow-hidden">
                  <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4 text-xs font-semibold">
                    {formError && (
                      <div className="p-3 rounded-xl bg-rose-50 text-rose-700 border border-rose-200 text-xs font-bold">
                        {formError}
                      </div>
                    )}

                    {/* Active Milestone Card */}
                    {selectedMilestoneItem && (
                      <div className="rounded-xl border border-[var(--line)] bg-[var(--soft)] p-3 space-y-1.5">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="text-[10px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                              Selected Deliverable:
                            </span>
                            <span className="text-xs font-black text-[var(--ink)] truncate">
                              {selectedMilestoneItem.title}
                            </span>
                          </div>
                          <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 shrink-0">
                            {selectedMilestoneItem.category} • {selectedMilestoneItem.weightPercent}% Weight
                          </span>
                        </div>
                        <div className="flex items-center justify-between text-xs text-[var(--muted)] pt-1 border-t border-[var(--line)]">
                          <span>Current Achieved / Target:</span>
                          <strong className="text-[var(--ink)]">
                            {selectedMilestoneItem.unit === "INR"
                              ? `${formatCurrency(selectedMilestoneItem.achievedValue)} / ${formatCurrency(selectedMilestoneItem.targetValue)}`
                              : `${selectedMilestoneItem.achievedValue} / ${selectedMilestoneItem.targetValue} ${selectedMilestoneItem.unit}`}
                          </strong>
                        </div>
                      </div>
                    )}

                    {/* Linked Item Dropdown */}
                    {activeTarget?.items && activeTarget.items.length > 0 && (
                      <div className="space-y-1">
                        <Label className="text-xs font-bold text-[var(--ink)]">
                          Target Milestone / Deliverable *
                        </Label>
                        <select
                          value={selectedItemId || activeTarget.items[0]?.id || ""}
                          onChange={(e) => handleLinkedItemChange(e.target.value)}
                          required
                          className="w-full rounded-xl border border-[var(--line)] bg-[var(--soft)] px-3 py-2 text-xs font-bold text-[var(--ink)] focus:bg-[var(--card)] focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                        >
                          {activeTarget.items.map((it: any) => (
                            <option key={it.id} value={it.id}>
                              {it.title} ({it.unit} • Target: {it.targetValue} • {it.weightPercent}% weight)
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    {/* Deliverable Title */}
                    <div className="space-y-1">
                      <Label className="text-xs font-bold text-[var(--ink)]">
                        Deliverable Description / Activity *
                      </Label>
                      <Input
                        placeholder={`e.g. Completed ${selectedMilestoneItem ? selectedMilestoneItem.title : "milestone"}...`}
                        value={deliverableTitle}
                        onChange={(e) => setDeliverableTitle(e.target.value)}
                        required
                        className="rounded-xl border-[var(--line)] text-xs"
                      />
                    </div>

                    {/* Quantity & Revenue Grid */}
                    <div className={`grid gap-3 ${(selectedMilestoneItem?.unit === "INR" || activityType === "BOOKING") ? "grid-cols-2" : "grid-cols-1"}`}>
                      <div className="space-y-1">
                        <Label className="text-xs font-bold text-[var(--ink)]">
                          Quantity / Count ({selectedMilestoneItem?.unit || "units"}) *
                        </Label>
                        <Input
                          type="number"
                          step="any"
                          min="0"
                          placeholder="1"
                          value={quantity}
                          onChange={(e) => setQuantity(e.target.value)}
                          required
                          className="rounded-xl border-[var(--line)] bg-[var(--field)] text-[var(--ink)] text-xs"
                        />
                      </div>
                      {(selectedMilestoneItem?.unit === "INR" || activityType === "BOOKING") && (
                        <div className="space-y-1">
                          <Label className="text-xs font-bold text-[var(--ink)]">
                            Revenue Amount (₹)
                          </Label>
                          <Input
                            type="number"
                            step="any"
                            min="0"
                            placeholder="Optional for INR deals"
                            value={revenueAmount}
                            onChange={(e) => setRevenueAmount(e.target.value)}
                            className="rounded-xl border-[var(--line)] bg-[var(--field)] text-[var(--ink)] text-xs"
                          />
                        </div>
                      )}
                    </div>

                    {(() => {
                      const cat = (selectedMilestoneItem?.category || "").toUpperCase();
                      const isSalesOrPresales =
                        cat === "SALES" ||
                        cat === "PRESALES" ||
                        activityType === "BOOKING" ||
                        activityType === "SITE_VISIT" ||
                        activityType === "CALL_LEAD" ||
                        activityType === "QUALIFIED_LEAD";
                      return (
                        <>
                          {/* Date & (optional Sales/Presales) Project Grid */}
                          <div className={`grid gap-3 ${isSalesOrPresales ? "grid-cols-2" : "grid-cols-1"}`}>
                            <div className="space-y-1">
                              <Label className="text-xs font-bold text-[var(--ink)]">Activity Date *</Label>
                              <Input
                                type="date"
                                value={activityDate}
                                onChange={(e) => setActivityDate(e.target.value)}
                                required
                                className="rounded-xl border-[var(--line)] bg-[var(--field)] text-[var(--ink)] text-xs"
                              />
                            </div>
                            {isSalesOrPresales && (
                              <div className="space-y-1">
                                <Label className="text-xs font-bold text-[var(--ink)]">Project Name</Label>
                                <Input
                                  placeholder="e.g. Omaxe Chowk"
                                  value={projectName}
                                  onChange={(e) => setProjectName(e.target.value)}
                                  className="rounded-xl border-[var(--line)] bg-[var(--field)] text-[var(--ink)] text-xs"
                                />
                              </div>
                            )}
                          </div>

                          {/* Client Name & Phone Grid (only for Sales / Presales) */}
                          {isSalesOrPresales && (
                            <div className="grid grid-cols-2 gap-3">
                              <div className="space-y-1">
                                <Label className="text-xs font-bold text-[var(--ink)]">Client Name</Label>
                                <Input
                                  placeholder="Client name"
                                  value={clientName}
                                  onChange={(e) => setClientName(e.target.value)}
                                  className="rounded-xl border-[var(--line)] bg-[var(--field)] text-[var(--ink)] text-xs"
                                />
                              </div>
                              <div className="space-y-1">
                                <Label className="text-xs font-bold text-[var(--ink)]">Client Contact / Unit</Label>
                                <Input
                                  placeholder="Phone or Unit No"
                                  value={clientPhone}
                                  onChange={(e) => setClientPhone(e.target.value)}
                                  className="rounded-xl border-[var(--line)] bg-[var(--field)] text-[var(--ink)] text-xs"
                                />
                              </div>
                            </div>
                          )}
                        </>
                      );
                    })()}

                    {/* Proof Link / Evidence */}
                    <div className="space-y-1">
                      <Label className="text-xs font-bold text-[var(--ink)]">
                        Proof URL / Drive / CRM Link
                      </Label>
                      <Input
                        type="url"
                        placeholder="https://drive.google.com/..."
                        value={proofUrl}
                        onChange={(e) => setProofUrl(e.target.value)}
                        className="rounded-xl border-[var(--line)] text-xs"
                      />
                    </div>

                    {/* Notes */}
                    <div className="space-y-1">
                      <Label className="text-xs font-bold text-[var(--ink)]">Notes / Remarks</Label>
                      <textarea
                        rows={2}
                        placeholder="Add any context for your manager..."
                        value={notes}
                        onChange={(e) => setNotes(e.target.value)}
                        className="w-full rounded-xl border border-[var(--line)] bg-[var(--card)] p-2.5 text-xs text-[var(--ink)] focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                      />
                    </div>
                  </div>

                  {/* Modal Footer */}
                  <div className="shrink-0 flex items-center justify-end gap-2 border-t border-[var(--line)] p-4 bg-[var(--soft)]">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={handleCloseModal}
                      className="rounded-xl text-xs font-bold"
                    >
                      Cancel
                    </Button>
                    <Button
                      type="submit"
                      disabled={logActivityMutation.isPending}
                      className="rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 text-white text-xs font-bold shadow-xs hover:from-indigo-700 hover:to-violet-700"
                    >
                      {logActivityMutation.isPending ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin mr-1.5" />
                          Submitting...
                        </>
                      ) : (
                        "Submit for Verification"
                      )}
                    </Button>
                  </div>
                </form>
              )}
            </div>
          </div>
        )
      }
    </div >
  );
}
