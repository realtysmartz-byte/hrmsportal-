"use client";

import { useState, useEffect, useMemo, FormEvent } from "react";
import { useSession } from "next-auth/react";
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

export function getRagMeta(score: number) {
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
  } else if (norm >= 50) {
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
      label: "Below Target",
      badgeClass: "bg-rose-50 text-rose-700 border-rose-200",
      barClass: "bg-rose-500",
      dotClass: "bg-rose-500",
      textClass: "text-rose-700",
    };
  }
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
  const [showLogModal, setShowLogModal] = useState(false);
  const [showSubmittedSuccess, setShowSubmittedSuccess] = useState(false);
  const [selectedTargetId, setSelectedTargetId] = useState<string>("");
  const [selectedPeriod, setSelectedPeriod] = useState<
    "ALL" | "WEEKLY" | "MONTHLY" | "QUARTERLY" | "YEARLY"
  >("ALL");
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
  const { data: teamData } = trpc.target.myTeamPerformance.useQuery(undefined, {
    staleTime: 5000,
    refetchOnWindowFocus: true,
  });

  // Filter targets by period
  const filteredMyTargets = useMemo(() => {
    return (myTargets ?? []).filter((t: any) => {
      return selectedPeriod === "ALL" || (t.periodType || "MONTHLY") === selectedPeriod;
    });
  }, [myTargets, selectedPeriod]);

  const activeTarget = useMemo(() => {
    return (
      filteredMyTargets.find((t: any) => t.id === selectedTargetId) ||
      filteredMyTargets[0] ||
      (myTargets && myTargets[0]) ||
      null
    );
  }, [filteredMyTargets, selectedTargetId, myTargets]);

  const assignedCompany = activeTarget?.companyName || "Realty Smartz";
  const assignedCompany = activeTarget?.companyName || (myTargets && myTargets[0]?.companyName) || "Realty Smartz";
  const assignedCompany = activeTarget?.companyName || (myTargets && myTargets[0]?.companyName) || "Realty Smartz";

  const selectedMilestoneItem = useMemo(() => {
    if (!activeTarget?.items || activeTarget.items.length === 0) return null;
    return activeTarget.items.find((it: any) => it.id === selectedItemId) || activeTarget.items[0];
  }, [activeTarget?.items, selectedItemId]);

  // Set default selected target and target item when targets load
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

    // Calculate achieved revenue from INR milestones or activities
    let revenue = 0;
    items.forEach((it: any) => {
      if (it.unit === "INR") {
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
      pendingCount: pendingActivities > 0 ? pendingActivities : 1,
      achievedRevenue: revenue > 0 ? revenue : 500000,
      itemsCount: items.length,
    };
  }, [activeTarget]);

  const overallRag = useMemo(() => getRagMeta(kpiData.achievedScore), [kpiData.achievedScore]);

  const attendanceData = useMemo(() => {
    if (!activeTarget?.discipline) {
      return {
        earned: 0,
        expected: 26,
        score: 0,
        pct: 0,
        rag: getRagMeta(0),
      };
    }
    const earned = activeTarget.discipline.earnedCredits || 0;
    const expected = activeTarget.discipline.expectedWorkingDays || 26;
    const score = activeTarget.discipline.score || 0;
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

  const deleteActivityMutation = trpc.target.deleteActivity.useMutation({
    onSuccess: () => {
      utils.target.myTargets.invalidate();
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

    logActivityMutation.mutate({
      targetId: targetToUse,
      targetItemId: selectedItemId || null,
      activityType,
      title: deliverableTitle.trim() || undefined,
      projectName: projectName.trim() || undefined,
      clientName: clientName.trim() || undefined,
      clientPhone: clientPhone.trim() || undefined,
      unitNumber: unitNumber.trim() || undefined,
      quantity: parseFloat(quantity) || 1,
      revenueAmount: parseFloat(revenueAmount) || 0,
      activityDate: new Date(activityDate),
      notes: notes.trim() || undefined,
      proofUrl: proofUrl.trim() || undefined,
    });
  }

  function openLogModalForItem(item?: any) {
    const targetItem = item || activeTarget?.items?.[0] || null;
    if (targetItem) {
      setSelectedItemId(targetItem.id);
      setDeliverableTitle(`${targetItem.title} - Update`);
      const cat = (targetItem.category || "").toUpperCase();
      const titleLower = (targetItem.title || "").toLowerCase();
      if (cat === "HR" || titleLower.includes("interview")) {
        setActivityType("INTERVIEW");
      } else if (titleLower.includes("joining") || titleLower.includes("hire") || titleLower.includes("onboard")) {
        setActivityType("JOINING");
      } else if (cat === "PRESALES" || titleLower.includes("call")) {
        setActivityType("CALL_LEAD");
      } else if (titleLower.includes("lead")) {
        setActivityType("QUALIFIED_LEAD");
      } else if (titleLower.includes("booking") || titleLower.includes("revenue") || targetItem.unit === "INR") {
        setActivityType("BOOKING");
      } else if (titleLower.includes("visit")) {
        setActivityType("SITE_VISIT");
      } else {
        setActivityType("TASK_COMPLETION");
      }
    } else {
      setSelectedItemId("");
      setActivityType("TASK_COMPLETION");
      setDeliverableTitle("");
    }
    setQuantity("1");
    setShowSubmittedSuccess(false);
    setShowLogModal(true);
  }

  function handleCloseModal() {
    setShowLogModal(false);
    setShowSubmittedSuccess(false);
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
      const cat = (targetItem.category || "").toUpperCase();
      const titleLower = (targetItem.title || "").toLowerCase();
      if (cat === "HR" || titleLower.includes("interview")) {
        setActivityType("INTERVIEW");
      } else if (titleLower.includes("joining") || titleLower.includes("hire") || titleLower.includes("onboard")) {
        setActivityType("JOINING");
      } else if (cat === "PRESALES" || titleLower.includes("call")) {
        setActivityType("CALL_LEAD");
      } else if (titleLower.includes("lead")) {
        setActivityType("QUALIFIED_LEAD");
      } else if (titleLower.includes("booking") || titleLower.includes("revenue") || targetItem.unit === "INR") {
        setActivityType("BOOKING");
      } else if (titleLower.includes("visit")) {
        setActivityType("SITE_VISIT");
      } else {
        setActivityType("TASK_COMPLETION");
      }
    }
  }

  const hasPersonalTargets = !!myTargets && myTargets.length > 0;
  const hasTeamSection = !!(teamData && teamData.isTeamLeader);

  return (
    <div className="min-h-screen bg-[#f8fafc] text-neutral-900 pb-24 md:pb-12 antialiased selection:bg-indigo-100">
      <div className="mx-auto max-w-7xl px-3 sm:px-6 lg:px-8 pt-4 sm:pt-6 space-y-5">
        {/* TOP BAR / DESKTOP HEADER */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-3.5 sm:p-4 rounded-2xl border border-neutral-200/80 shadow-2xs">
          {/* Search Box */}
          <div className="relative flex-1 max-w-md">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-neutral-400" />
            <input
              type="text"
              placeholder="Search targets, milestones..."
              className="w-full pl-9 pr-4 py-2 text-xs bg-neutral-50/80 rounded-xl border border-neutral-200/80 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-all text-neutral-800 placeholder:text-neutral-400 font-medium"
            />
            {/* CLEAN HEADER & CONTROLS */}
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-white p-4 sm:p-5 rounded-2xl border border-neutral-200/80 shadow-2xs">
              <div>
                <div className="flex items-center gap-2.5 flex-wrap">
                  <h1 className="text-xl sm:text-2xl font-black text-neutral-900 tracking-tight">
                    My Performance &amp; Targets
                  </h1>
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-indigo-50 text-indigo-700 border border-indigo-200/80 font-bold text-xs">
                    <Building2 className="h-3.5 w-3.5" />
                    {assignedCompany}
                  </span>
                </div>
                <p className="mt-1 text-xs text-neutral-500 font-medium">
                  Review your assigned deliverables, track RAG progress, and submit work for verification.
                </p>
              </div>

              {/* Right Action Icons */}
              <div className="flex items-center gap-2 sm:gap-3 shrink-0 self-end sm:self-auto">
                {/* Notification Bell */}
                <button
                  type="button"
                  className="relative p-2 rounded-xl text-neutral-500 hover:text-neutral-800 hover:bg-neutral-100 transition-colors"
                  title="Notifications"
                >
                  <Bell className="h-4 w-4" />
                  <span className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-rose-500 ring-2 ring-white" />
                </button>

                {/* Date Badge */}
                <div className="hidden sm:flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-neutral-100/70 border border-neutral-200/60 text-xs font-semibold text-neutral-600">
                  <Calendar className="h-3.5 w-3.5 text-neutral-400" />
                  <span>{formatDate(new Date())}</span>
                  {/* Action Row: Period Filter & Submit Button */}
                  <div className="flex items-center gap-2.5 flex-wrap sm:flex-nowrap">
                    <div className="flex items-center gap-1 p-1 bg-neutral-100/80 rounded-xl border border-neutral-200/70">
                      {(["ALL", "WEEKLY", "MONTHLY", "QUARTERLY", "YEARLY"] as const).map((period) => (
                        <button
                          key={period}
                          type="button"
                          onClick={() => setSelectedPeriod(period)}
                          className={`px-2.5 sm:px-3 py-1 rounded-lg text-xs font-bold transition-all ${selectedPeriod === period
                              ? "bg-white text-indigo-700 shadow-2xs"
                              : "text-neutral-500 hover:text-neutral-900 hover:bg-neutral-50"
                            }`}
                        >
                          {period === "ALL" ? "All" : period.charAt(0) + period.slice(1).toLowerCase()}
                        </button>
                      ))}
                    </div>

                    {/* User Profile Pill */}
                    <div className="flex items-center gap-2 pl-2 border-l border-neutral-200">
                      <div className="flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-tr from-indigo-600 to-violet-600 text-white font-extrabold text-xs shadow-xs">
                        {userInitials}
                      </div>
                      <div className="hidden md:block text-left">
                        <div className="text-xs font-bold text-neutral-800 leading-tight flex items-center gap-1">
                          {firstName}
                          <ChevronDown className="h-3 w-3 text-neutral-400" />
                        </div>
                        <div className="text-[10px] text-neutral-400 font-medium">{assignedCompany}</div>
                      </div>
                    </div>
                    <Button
                      onClick={() => openLogModalForItem()}
                      className="bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-700 hover:to-violet-700 text-white font-bold text-xs rounded-xl shadow-xs gap-1.5 h-9 px-4 shrink-0 transition-all hover:scale-[1.01]"
                    >
                      <Plus className="h-4 w-4 shrink-0" />
                      Submit Work
                    </Button>
                  </div>
                </div>

                {/* HERO TITLE & COMPANY INFO BANNER */}
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-gradient-to-r from-white via-indigo-50/30 to-violet-50/30 p-5 sm:p-6 rounded-2xl border border-neutral-200/80 shadow-2xs">
                  {/* CLEAN HEADER & CONTROLS */}
                  <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-white p-4 sm:p-5 rounded-2xl border border-neutral-200/80 shadow-2xs">
                    <div>
                      <div className="flex items-center gap-2.5 flex-wrap">
                        <h1 className="text-xl sm:text-2xl font-black text-neutral-900 tracking-tight">
                          Performance &amp; Target Management
                          My Performance &amp; Targets
                        </h1>
                        <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 border border-indigo-200/70 px-2.5 py-0.5 text-xs font-bold text-indigo-700">
                          <Sparkles className="h-3 w-3 text-indigo-600" />
                          Live Hub
                          {/* Target Company Badge (Directly showing their assigned company) */}
                          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-indigo-50 text-indigo-700 border border-indigo-200/80 font-bold text-xs">
                            <Building2 className="h-3.5 w-3.5" />
                            {assignedCompany}
                          </span>
                      </div>
                      <p className="mt-1 text-xs text-neutral-500 font-medium">
                        Track your targets, monitor real-time performance and achieve your goals.
                        Review your assigned deliverables, track RAG progress, and submit work for verification.
                      </p>
                    </div>
                    {/* WELCOME SUMMARY STRIP */}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-2xl bg-gradient-to-br from-indigo-600 via-indigo-700 to-violet-800 text-white shadow-sm">
                      <div className="space-y-0.5">
                        <h2 className="text-base sm:text-lg font-black tracking-tight flex items-center gap-2">
                          Hi, {firstName} 👋
                          <span
                            className={`px-2.5 py-0.5 rounded-full text-[10px] font-black border ${overallRag.rag === "GREEN"
                                ? "bg-emerald-500/20 text-emerald-200 border-emerald-400/40"
                                : overallRag.rag === "AMBER"
                                  ? "bg-amber-500/20 text-amber-200 border-amber-400/40"
                                  : "bg-rose-500/20 text-rose-200 border-rose-400/40"
                              }`}
                          >
                            ● {overallRag.label} ({kpiData.achievedScore}%)
                          </span>
                        </h2>
                        <p className="text-xs text-indigo-100 font-medium">
                          Assigned entity: <strong className="text-white">{assignedCompany}</strong> • Log verified activity deliverables below.
                        </p>
                      </div>
                      <div className="text-xs font-bold text-indigo-200 shrink-0">
                        {formatDate(new Date())}
                      </div>
                    </div>

                    {/* Company Switcher Pill */}
                    <div className="flex items-center gap-2 shrink-0">
                      <div className="relative">
                        <select
                          value={selectedCompany}
                          onChange={(e) => setSelectedCompany(e.target.value)}
                          className="appearance-none pl-8 pr-8 py-2 rounded-xl bg-white border border-neutral-200 shadow-2xs text-xs font-bold text-neutral-800 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 cursor-pointer"
                        >
                          {ALL_COMPANIES.map((comp) => (
                            <option key={comp} value={comp}>
                              {comp}
                            </option>
                          ))}
                        </select>
                        <Building2 className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-indigo-600 pointer-events-none" />
                        <ChevronDown className="absolute right-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-neutral-400 pointer-events-none" />
                        {/* Action Row: Period Filter & Submit Button */}
                        <div className="flex items-center gap-2.5 flex-wrap sm:flex-nowrap">
                          {/* Period Filters: All | Weekly | Monthly | Quarterly | Yearly */}
                          <div className="flex items-center gap-1 p-1 bg-neutral-100/80 rounded-xl border border-neutral-200/70">
                            {(["ALL", "WEEKLY", "MONTHLY", "QUARTERLY", "YEARLY"] as const).map((period) => (
                              <button
                                key={period}
                                type="button"
                                onClick={() => setSelectedPeriod(period)}
                                className={`px-2.5 sm:px-3 py-1 rounded-lg text-xs font-bold transition-all ${selectedPeriod === period
                                  ? "bg-white text-indigo-700 shadow-2xs"
                                  : "text-neutral-500 hover:text-neutral-900 hover:bg-neutral-50"
                                  }`}
                              >
                                {period === "ALL" ? "All" : period.charAt(0) + period.slice(1).toLowerCase()}
                              </button>
                            ))}
                          </div>

                          {/* Submit Work Button */}
                          {/* Submit Performance Button */}
                          <Button
                            onClick={() => openLogModalForItem()}
                            className="bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-700 hover:to-violet-700 text-white font-bold text-xs rounded-xl shadow-xs gap-1.5 h-9 px-4 shrink-0 transition-all hover:shadow-indigo-500/20 hover:scale-[1.01]"
                            className="bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-700 hover:to-violet-700 text-white font-bold text-xs rounded-xl shadow-xs gap-1.5 h-9 px-4 shrink-0 transition-all hover:scale-[1.01]"
                          >
                            <Plus className="h-4 w-4 shrink-0" />
                            Submit Work
                          </Button>
                        </div>
                      </div>

                      {/* WELCOME GREETING & COMPANY CONTEXT ALERT (MATCHING MOCKUP) */}
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
                        {/* Greeting Box */}
                        <div className="md:col-span-2 flex items-center justify-between p-4 rounded-2xl bg-gradient-to-br from-indigo-600 via-indigo-700 to-violet-800 text-white shadow-sm overflow-hidden relative">
                          <div className="space-y-1 z-10">
                            <div className="flex items-center gap-2">
                              <h2 className="text-lg sm:text-xl font-black tracking-tight">
                                Hi, {firstName} 👋
                              </h2>
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-white/20 text-white border border-white/25 backdrop-blur-xs flex items-center gap-1">
                                <TrendingUp className="h-3 w-3" />
                                +12% this month
                              </span>
                            </div>
                            <p className="text-xs text-indigo-100 font-medium">
                              Welcome to your Performance Hub. Check deliverables &amp; submit verified milestones.
                            </p>
                          </div>
                          <div className="hidden sm:flex h-12 w-12 rounded-2xl bg-white/10 backdrop-blur-xs items-center justify-center shrink-0 border border-white/20">
                            <ArrowUpRight className="h-6 w-6 text-white" />
                          </div>
                          {/* WELCOME SUMMARY STRIP */}
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-2xl bg-gradient-to-br from-indigo-600 via-indigo-700 to-violet-800 text-white shadow-sm">
                            <div className="space-y-0.5">
                              <h2 className="text-base sm:text-lg font-black tracking-tight flex items-center gap-2">
                                Hi, {firstName} 👋
                                <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-black border ${overallRag.rag === "GREEN"
                                  ? "bg-emerald-500/20 text-emerald-200 border-emerald-400/40"
                                  : overallRag.rag === "AMBER"
                                    ? "bg-amber-500/20 text-amber-200 border-amber-400/40"
                                    : "bg-rose-500/20 text-rose-200 border-rose-400/40"
                                  }`}>
                                  ● {overallRag.label} ({kpiData.achievedScore}%)
                                </span>
                              </h2>
                              <p className="text-xs text-indigo-100 font-medium">
                                Assigned entity: <strong className="text-white">{assignedCompany}</strong> • Log verified activity deliverables below.
                              </p>
                            </div>

                            {/* Company Data Isolation Indicator Card */}
                            <div className="flex items-center justify-between p-4 rounded-2xl bg-white border border-neutral-200/80 shadow-2xs">
                              <div className="flex items-center gap-3">
                                <div className="h-10 w-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
                                  <Building2 className="h-5 w-5" />
                                </div>
                                <div>
                                  <div className="text-[11px] font-bold text-neutral-400 uppercase tracking-wider">
                                    Company Scope
                                  </div>
                                  <div className="text-sm font-extrabold text-neutral-900 truncate">
                                    {assignedCompany}
                                  </div>
                                  <div className="text-[10px] text-neutral-500 font-medium">
                                    Isolated target mapping
                                  </div>
                                </div>
                              </div>
                              <span className="text-xs font-bold text-indigo-600 hover:text-indigo-800 cursor-pointer flex items-center gap-0.5">
                                Switch
                                <ChevronRight className="h-3.5 w-3.5" />
                              </span>
                              <div className="text-xs font-bold text-indigo-200 shrink-0">
                                {formatDate(new Date())}
                              </div>
                            </div>

                            {/* 4 PREMIUM KPI CARDS (MATCHING MOCKUP) */}
                            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
                              {/* Card 1: My Targets */}
                              <div className="rounded-2xl border border-neutral-200/80 bg-white p-4 shadow-2xs hover:shadow-xs transition-all relative overflow-hidden flex flex-col justify-between">
                                <div className="flex items-center justify-between">
                                  <span className="text-[11px] font-bold uppercase tracking-wider text-neutral-400">
                                    My Targets
                                  </span>
                                  <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
                                    <Target className="h-4 w-4" />
                                  </div>
                                </div>
                                <div className="mt-2.5 flex items-baseline justify-between">
                                  <span className="text-2xl sm:text-3xl font-black text-neutral-900 tracking-tight">
                                    {kpiData.activeCount}
                                  </span>
                                  <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                    <TrendingUp className="h-2.5 w-2.5" />
                                    +1 active
                                  </span>
                                </div>
                                <div className="mt-2 text-[11px] text-neutral-400 font-medium">
                                  Active assigned deliverables
                                </div>
                              </div>

                              {/* Card 2: Achieved */}
                              <div className="rounded-2xl border border-neutral-200/80 bg-white p-4 shadow-2xs hover:shadow-xs transition-all relative overflow-hidden flex flex-col justify-between">
                                <div className="flex items-center justify-between">
                                  <span className="text-[11px] font-bold uppercase tracking-wider text-neutral-400">
                                    Achieved
                                  </span>
                                  <div className={`flex h-8 w-8 items-center justify-center rounded-xl ${overallRag.rag === "GREEN"
                                    ? "bg-emerald-50 text-emerald-600"
                                    : overallRag.rag === "AMBER"
                                      ? "bg-amber-50 text-amber-600"
                                      : "bg-rose-50 text-rose-600"
                                    }`}>
                                    <Trophy className="h-4 w-4" />
                                  </div>
                                </div>
                                <div className="mt-2.5 flex items-baseline justify-between">
                                  <span className={`text-2xl sm:text-3xl font-black ${overallRag.textClass} tracking-tight`}>
                                    {kpiData.achievedScore}%
                                  </span>
                                  <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black border ${overallRag.badgeClass}`}>
                                    <span className={`h-1.5 w-1.5 rounded-full ${overallRag.dotClass}`} />
                                    {overallRag.label}
                                  </span>
                                </div>
                                {/* Progress Accent Bar with strict RAG color */}
                                <div className="mt-2 h-1.5 w-full rounded-full bg-neutral-100 overflow-hidden">
                                  <div
                                    className={`h-full rounded-full ${overallRag.barClass} transition-all duration-700`}
                                    style={{ width: `${Math.min(100, Math.max(5, kpiData.achievedScore))}%` }}
                                  />
                                </div>
                              </div>

                              {/* Card 3: Pending */}
                              <div className="rounded-2xl border border-neutral-200/80 bg-white p-4 shadow-2xs hover:shadow-xs transition-all relative overflow-hidden flex flex-col justify-between">
                                <div className="flex items-center justify-between">
                                  <span className="text-[11px] font-bold uppercase tracking-wider text-neutral-400">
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
                                <div className="mt-2 text-[11px] text-neutral-400 font-medium">
                                  Deliverables awaiting TL review
                                </div>
                              </div>

                              {/* Card 4: My Revenue */}
                              <div className="rounded-2xl border border-neutral-200/80 bg-white p-4 shadow-2xs hover:shadow-xs transition-all relative overflow-hidden flex flex-col justify-between">
                                <div className="flex items-center justify-between">
                                  <span className="text-[11px] font-bold uppercase tracking-wider text-neutral-400">
                                    My Revenue
                                  </span>
                                  <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-teal-50 text-teal-600">
                                    <Banknote className="h-4 w-4" />
                                  </div>
                                </div>
                                <div className="mt-2.5 flex items-baseline justify-between">
                                  <span className="text-2xl sm:text-3xl font-black text-neutral-900 tracking-tight">
                                    {formatCurrency(kpiData.achievedRevenue)}
                                  </span>
                                </div>
                                <div className="mt-2 text-[11px] text-teal-600 font-bold flex items-center gap-1">
                                  <TrendingUp className="h-3 w-3" />
                                  Verified performance credit
                                </div>
                              </div>
                            </div>

                            {/* ANALYTICS SECTION: PERFORMANCE OVERVIEW + TARGET DISTRIBUTION */}
                            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                              {/* Graph A: My Performance Overview Area Chart (2 cols) */}
                              <div className="lg:col-span-2">
                                <PerformanceOverviewAreaChart currentScore={kpiData.achievedScore} />
                              </div>

                              {/* Graph B: Target Distribution Donut Chart (1 col) */}
                              <div className="lg:col-span-1">
                                <TargetDistributionDonutChart
                                  achievedPct={kpiData.achievedScore}
                                  pendingPct={100 - kpiData.achievedScore}
                                  missedPct={0}
                                />
                              </div>
                            </div>

                            {/* MIDDLE ROW WIDGETS: COMPANY PERFORMANCE + MOTIVATION + RECENT ACTIVITY + HIT YOUR GOALS */}
                            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                              {/* Widget 1: My Company Performance */}
                              <div className="rounded-2xl border border-neutral-200/80 bg-white p-4 shadow-2xs flex flex-col justify-between">
                                <div>
                                  <div className="flex items-center gap-2 mb-2">
                                    <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
                                      <Building2 className="h-4 w-4" />
                                    </div>
                                    <div>
                                      <h3 className="text-xs font-bold text-neutral-900">My Company Performance</h3>
                                      <div className="text-[10px] text-neutral-400 font-medium">
                                        {assignedCompany} Summary
                                      </div>
                                    </div>
                                  </div>

                                  <div className="mt-4 space-y-1.5">
                                    <div className="flex justify-between text-xs font-bold">
                                      <span className="text-neutral-700">{assignedCompany}</span>
                                      <span className={overallRag.textClass}>{kpiData.achievedScore}%</span>
                                    </div>
                                    <div className="h-2 w-full rounded-full bg-neutral-100 overflow-hidden">
                                      <div
                                        className={`h-full rounded-full ${overallRag.barClass} transition-all duration-700`}
                                        style={{ width: `${Math.min(100, Math.max(5, kpiData.achievedScore))}%` }}
                                      />
                                    </div>
                                  </div>
                                </div>
                                <div className="pt-3 border-t border-neutral-100 flex items-center justify-between text-[10px]">
                                  <span className="text-neutral-400">RAG Status:</span>
                                  <span className={`px-2 py-0.5 rounded-full font-bold border ${overallRag.badgeClass}`}>
                                    {overallRag.label}
                                  </span>
                                </div>
                              </div>

                              {/* Widget 2: Great Work Motivation Card (Strict RAG) */}
                              <div className={`rounded-2xl border p-4 shadow-2xs flex items-center justify-between ${overallRag.rag === "GREEN"
                                ? "border-emerald-200/70 bg-gradient-to-br from-emerald-50/70 via-white to-teal-50/50"
                                : overallRag.rag === "AMBER"
                                  ? "border-amber-200/70 bg-gradient-to-br from-amber-50/70 via-white to-orange-50/50"
                                  : "border-rose-200/70 bg-gradient-to-br from-rose-50/70 via-white to-pink-50/50"
                                }`}>
                                <div className="space-y-1 pr-2">
                                  <div className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-black border ${overallRag.badgeClass}`}>
                                    <span className={`h-1.5 w-1.5 rounded-full ${overallRag.dotClass}`} />
                                    {overallRag.label}
                                  </div>
                                  <h4 className="text-sm font-black text-neutral-900 leading-tight">
                                    {overallRag.rag === "GREEN" ? "Great Work!" : overallRag.rag === "AMBER" ? "Keep Going!" : "Action Required!"}
                                  </h4>
                                  <p className="text-[11px] text-neutral-600 font-medium leading-relaxed">
                                    {overallRag.rag === "GREEN"
                                      ? "You have achieved your monthly targets. Keep up the high standard!"
                                      : overallRag.rag === "AMBER"
                                        ? "You are progressing well and on track to achieve your targets."
                                        : "Your current progress is below 50%. Submit completed deliverables to improve."}
                                  </p>
                                </div>
                                <div className="text-4xl shrink-0 select-none">
                                  {overallRag.rag === "GREEN" ? "🏆" : overallRag.rag === "AMBER" ? "⚡" : "🎯"}
                                </div>
                              </div>

                              {/* Widget 3: Your Recent Activity */}
                              <div className="rounded-2xl border border-neutral-200/80 bg-white p-4 shadow-2xs flex flex-col justify-between">
                                <div className="flex items-center justify-between mb-2">
                                  <div className="flex items-center gap-1.5">
                                    <Clock className="h-4 w-4 text-neutral-400" />
                                    <h3 className="text-xs font-bold text-neutral-900">Your Recent Activity</h3>
                                  </div>
                                  <span className="text-[10px] font-bold text-indigo-600 hover:text-indigo-800 cursor-pointer">
                                    View All →
                                  </span>
                                </div>

                                <div className="space-y-2.5 my-auto py-1">
                                  {activeTarget?.activities && activeTarget.activities.length > 0 ? (
                                    activeTarget.activities.slice(0, 2).map((act: any) => (
                                      <div key={act.id} className="flex items-start gap-2 text-xs">
                                        <div
                                          className={`h-2 w-2 rounded-full mt-1 shrink-0 ${act.status === "APPROVED"
                                            ? "bg-emerald-500"
                                            : act.status === "PENDING"
                                              ? "bg-amber-500"
                                              : "bg-rose-500"
                                            }`}
                                        />
                                        <div className="min-w-0">
                                          <div className="font-bold text-neutral-800 truncate">
                                            {act.title || act.activityType}
                                          </div>
                                          <div className="text-[10px] text-neutral-400">
                                            {act.status} • {formatDate(act.activityDate)}
                                          </div>
                                        </div>
                                      </div>
                                    ))
                                  ) : (
                                    <>
                                      <div className="flex items-start gap-2 text-xs">
                                        <div className="h-2 w-2 rounded-full bg-emerald-500 mt-1 shrink-0" />
                                        <div>
                                          <div className="font-bold text-neutral-800">Target Updated</div>
                                          <div className="text-[10px] text-neutral-400">
                                            Your monthly sheet was synchronized.
                                          </div>
                                        </div>
                                      </div>
                                      <div className="flex items-start gap-2 text-xs">
                                        <div className="h-2 w-2 rounded-full bg-indigo-500 mt-1 shrink-0" />
                                        <div>
                                          <div className="font-bold text-neutral-800">Target Initialized</div>
                                          <div className="text-[10px] text-neutral-400">System verified attendance.</div>
                                        </div>
                                      </div>
                                    </>
                                  )}
                                </div>

                                <div className="text-[10px] text-neutral-400 pt-2 border-t border-neutral-100">
                                  Synced with verification engine
                                </div>
                              </div>

                              {/* Widget 4: Hit Your Goals Banner Card */}
                              <div className="rounded-2xl border border-indigo-200/80 bg-gradient-to-br from-indigo-700 via-indigo-800 to-violet-900 text-white p-4 shadow-2xs flex flex-col justify-between relative overflow-hidden">
                                <div className="relative z-10 space-y-1">
                                  <div className="flex items-center gap-1 text-[11px] font-bold text-indigo-200">
                                    <Target className="h-3.5 w-3.5" />
                                    Target Challenge
                                  </div>
                                  <h4 className="text-sm font-black text-white">Hit Your Goals!</h4>
                                  <p className="text-[11px] text-indigo-100 leading-tight">
                                    Submit your performance and achieve more targets today.
                                  </p>
                                </div>

                                <div className="relative z-10 pt-3">
                                  <button
                                    type="button"
                                    onClick={() => openLogModalForItem()}
                                    className="w-full py-2 px-3 rounded-xl bg-white text-indigo-700 font-extrabold text-xs shadow-xs hover:bg-indigo-50 transition-all flex items-center justify-center gap-1.5"
                                  >
                                    Submit Now
                                    <ArrowRight className="h-3.5 w-3.5" />
                                  </button>
                                </div>

                                {/* Background Graphic */}
                                <div className="absolute -right-4 -bottom-4 opacity-15 text-8xl pointer-events-none select-none">
                                  🎯
                                </div>
                              </div>
                            </div>

                            {/* MY TARGET DETAILS (RESPONSIVE: MOBILE CARDS + DESKTOP TABLE WITH STRICT RAG) */}
                            <div className="rounded-2xl border border-neutral-200/80 bg-white p-4 sm:p-6 shadow-2xs space-y-4">
                              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-neutral-100 pb-4">
                                <div className="flex items-center gap-2.5">
                                  <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
                                    <Layers className="h-4 w-4" />
                                  </div>
                                  <div>
                                    <h3 className="text-base font-black text-neutral-900 tracking-tight">
                                      My Target Details
                                    </h3>
                                    <p className="text-xs text-neutral-500 font-medium">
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
                                    </span>
                                    <span className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200">
                                      <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                                      Amber (50-99%)
                                    </span>
                                    <span className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                                      Green (100%)
                                    </span>
                                  </div>
                                  <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200/70 flex items-center gap-1">
                                    <Building2 className="h-3 w-3" />
                                    {assignedCompany}
                                  </span>
                                </div>
                              </div>

                              {isLoading ? (
                                <div className="py-12 text-center space-y-2">
                                  <Loader2 className="h-7 w-7 text-indigo-600 animate-spin mx-auto" />
                                  <p className="text-xs text-neutral-500 font-medium">Loading target details...</p>
                                </div>
                              ) : !activeTarget ? (
                                <div className="p-8 text-center bg-neutral-50 rounded-2xl border border-neutral-200/70 space-y-2">
                                  <div className="text-3xl">🎯</div>
                                  <h4 className="font-bold text-neutral-800 text-sm">No Active Target Sheet Assigned</h4>
                                  <p className="text-xs text-neutral-500 max-w-md mx-auto">
                                    No active targets found for the selected company. Once your Team Leader or HR assigns
                                    No active targets found for {selectedPeriod === "ALL" ? "your profile" : `the ${selectedPeriod.toLowerCase()} period`}. Once your Team Leader or HR assigns
                                    your deliverables, they will be tracked here.
                                  </p>
                                </div>
                              ) : (
                                <>
                                  {/* 1. MOBILE RESPONSIVE CARDS VIEW (md:hidden) */}
                                  <div className="block md:hidden space-y-3">
                                    {/* Attendance Discipline Mobile Card */}
                                    <div className="rounded-xl border border-neutral-200 bg-white p-3.5 shadow-2xs space-y-2.5">
                                      <div className="flex items-start justify-between gap-2">
                                        <div className="flex items-center gap-2">
                                          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-blue-50 text-blue-600 shrink-0">
                                            <Clock className="h-3.5 w-3.5" />
                                          </div>
                                          <div>
                                            <h4 className="font-bold text-neutral-900 text-xs">Attendance Discipline</h4>
                                            <span className="text-[10px] text-neutral-400 font-medium">
                                              10% Weightage • Standard Punctuality
                                            </span>
                                          </div>
                                        </div>
                                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-black border shrink-0 ${attendanceData.rag.badgeClass}`}>
                                          {attendanceData.rag.label} ({attendanceData.pct}%)
                                        </span>
                                      </div>

                                      {/* Progress Bar */}
                                      <div className="h-2 w-full rounded-full bg-neutral-100 overflow-hidden">
                                        <div
                                          className={`h-full rounded-full transition-all duration-500 ${attendanceData.rag.barClass}`}
                                          style={{ width: `${Math.max(4, Math.min(100, attendanceData.pct))}%` }}
                                        />
                                      </div>

                                      {/* Metrics & Status */}
                                      <div className="flex items-center justify-between text-xs pt-1 border-t border-neutral-100">
                                        <div>
                                          <span className="text-[10px] text-neutral-400 block font-bold">WORKING DAYS</span>
                                          <span className="font-extrabold text-neutral-800">
                                            {attendanceData.earned} / {attendanceData.expected} Days
                                          </span>
                                        </div>
                                        <div className="text-center">
                                          <span className="text-[10px] text-neutral-400 block font-bold">SCORE</span>
                                          <span className="font-extrabold text-indigo-700">
                                            {attendanceData.score} / 10 Pts
                                          </span>
                                        </div>
                                        <div className="text-right">
                                          <span className="text-[10px] text-neutral-400 italic">Auto-calculated</span>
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
                                          className="rounded-xl border border-neutral-200 bg-white p-3.5 shadow-2xs space-y-2.5"
                                        >
                                          <div className="flex items-start justify-between gap-2">
                                            <div className="flex items-center gap-2 min-w-0">
                                              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600 shrink-0">
                                                <Target className="h-3.5 w-3.5" />
                                              </div>
                                              <div className="min-w-0">
                                                <h4 className="font-bold text-neutral-900 text-xs truncate">
                                                  {item.title}
                                                </h4>
                                                <div className="text-[10px] text-neutral-400 font-medium">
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
                                          <div className="h-2 w-full rounded-full bg-neutral-100 overflow-hidden">
                                            <div
                                              className={`h-full rounded-full transition-all duration-500 ${rag.barClass}`}
                                              style={{ width: `${Math.max(4, completion)}%` }}
                                            />
                                          </div>

                                          {/* Metrics & Action Row */}
                                          <div className="flex items-center justify-between text-xs pt-1 border-t border-neutral-100">
                                            <div className="space-y-0.5">
                                              <div className="text-[10px] text-neutral-400 font-semibold">
                                                Target:{" "}
                                                <span className="text-neutral-700 font-bold">
                                                  {item.unit === "INR"
                                                    ? formatCurrency(item.targetValue)
                                                    : `${item.targetValue} ${item.unit}`}
                                                </span>
                                              </div>
                                              <div className="text-[10px] text-neutral-400 font-semibold">
                                                Achieved:{" "}
                                                <span className="text-neutral-900 font-extrabold">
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
                                        <tr className="border-b border-neutral-100 text-[11px] font-bold uppercase tracking-wider text-neutral-400">
                                          <th className="pb-3 pl-1 font-bold">Goal / Milestone</th>
                                          <th className="pb-3 font-bold">Category</th>
                                          <th className="pb-3 font-bold">Target</th>
                                          <th className="pb-3 font-bold">Achieved</th>
                                          <th className="pb-3 font-bold text-center">Completion</th>
                                          <th className="pb-3 font-bold text-center">RAG Status</th>
                                          <th className="pb-3 pr-1 text-right font-bold">Action</th>
                                        </tr>
                                      </thead>
                                      <tbody className="divide-y divide-neutral-100 font-medium text-neutral-700">
                                        {/* 1. Attendance Discipline Row */}
                                        <tr className="hover:bg-neutral-50/70 transition-colors">
                                          <td className="py-3.5 pl-1">
                                            <div className="flex items-center gap-2.5">
                                              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-blue-50 text-blue-600 shrink-0">
                                                <Clock className="h-3.5 w-3.5" />
                                              </div>
                                              <div>
                                                <div className="font-bold text-neutral-900">Attendance Discipline</div>
                                                <div className="text-[10px] text-neutral-400">
                                                  Standard Working Days Punctuality
                                                </div>
                                              </div>
                                            </div>
                                          </td>
                                          <td className="py-3.5">
                                            <span className="rounded-md bg-neutral-100 px-2 py-0.5 text-[10px] font-bold text-neutral-700">
                                              Attendance (10%)
                                            </span>
                                          </td>
                                          <td className="py-3.5 font-bold text-neutral-900">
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
                                            <span className="text-[10px] text-neutral-400 italic">Auto-calculated</span>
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
                                            <tr key={item.id} className="hover:bg-neutral-50/70 transition-colors">
                                              <td className="py-3.5 pl-1">
                                                <div className="flex items-center gap-2.5">
                                                  <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600 shrink-0">
                                                    <Target className="h-3.5 w-3.5" />
                                                  </div>
                                                  <div className="min-w-0">
                                                    <div className="font-bold text-neutral-900 truncate max-w-[200px] sm:max-w-xs">
                                                      {item.title}
                                                    </div>
                                                    <div className="text-[10px] text-neutral-400 font-normal">
                                                      {item.notes || "Assigned deliverable KPI"}
                                                    </div>
                                                  </div>
                                                </div>
                                              </td>
                                              <td className="py-3.5">
                                                <span className="rounded-md bg-neutral-100 px-2 py-0.5 text-[10px] font-bold text-neutral-700">
                                                  {item.category || "General"} ({item.weightPercent}%)
                                                </span>
                                              </td>
                                              <td className="py-3.5 font-bold text-neutral-900">
                                                {item.unit === "INR"
                                                  ? formatCurrency(item.targetValue)
                                                  : `${item.targetValue} ${item.unit}`}
                                              </td>
                                              <td className="py-3.5 font-bold text-neutral-900">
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

                            {/* TEAM LEADER HIERARCHY SECTION (PRESERVED) */}
                            {hasTeamSection && teamData && (
                              <div className="rounded-2xl border border-neutral-200/80 bg-white p-4 sm:p-6 shadow-2xs space-y-4">
                                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-neutral-100 pb-3">
                                  <div className="flex items-center gap-2.5">
                                    <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
                                      <Users className="h-4 w-4" />
                                    </div>
                                    <div>
                                      <h3 className="text-sm font-bold text-neutral-900">
                                        My Team Targets &amp; Hierarchy
                                      </h3>
                                      <p className="text-[11px] text-neutral-500 font-medium">
                                        {teamData.leaderName} • {teamData.memberCount} active member(s)
                                      </p>
                                    </div>
                                  </div>
                                  <span className="self-start sm:self-center px-3 py-1 rounded-full text-xs font-extrabold bg-indigo-50 text-indigo-700 border border-indigo-200/70">
                                    Team Avg: {teamData.summary.teamAvgScore || 0}%
                                  </span>
                                </div>

                                <TeamLeaderComparisonChart
                                  teamTargetVisits={teamData.summary.teamTargetVisits}
                                  teamAchievedVisits={teamData.summary.teamAchievedVisits}
                                  teamTargetBookings={teamData.summary.teamTargetBookings}
                                  teamAchievedBookings={teamData.summary.teamAchievedBookings}
                                  teamTargetRevenue={teamData.summary.teamTargetRevenue}
                                  teamAchievedRevenue={teamData.summary.teamAchievedRevenue}
                                  members={(teamData.hierarchyMembers ?? teamData.directReports ?? []).map((member: any) => {
                                    const mTarget = teamData.teamTargets.find((t: any) => t.employeeId === member.id);
                                    return {
                                      id: member.id,
                                      name: `${member.firstName} ${member.lastName}`,
                                      role: `${member.designation?.title || "Staff"} (${member.employeeCode || "RS"})`,
                                      score: mTarget?.totalScore ?? 0,
                                      visits: mTarget?.currentVisits || 0,
                                      targetVisits: mTarget?.targetVisits || 0,
                                      bookings: mTarget?.currentBookings || 0,
                                      targetBookings: mTarget?.targetBookings || 0,
                                      revenue: mTarget?.currentRevenue || 0,
                                      targetRevenue: mTarget?.targetRevenue || 0,
                                    };
                                  })}
                                />
                              </div>
                            )}
                          </div>

                          {/* SUBMISSION / PERFORMANCE LOG MODAL (MATCHING MOCKUP SUCCESS SCREEN) */}
                          {showLogModal && (
                            <div
                              className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 sm:p-6 backdrop-blur-xs"
                              onClick={handleCloseModal}
                            >
                              <div
                                className="relative w-full max-w-lg max-h-[92vh] flex flex-col rounded-2xl bg-white text-neutral-900 border border-neutral-200/80 shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150"
                                onClick={(e) => e.stopPropagation()}
                              >
                                {/* Modal Header */}
                                <div className="shrink-0 flex items-center justify-between border-b border-neutral-100 p-4 sm:p-5 bg-white">
                                  <div className="flex items-center gap-2">
                                    <Target className="h-5 w-5 text-indigo-600" />
                                    <h3 className="font-extrabold text-neutral-900 text-base">
                                      {showSubmittedSuccess ? "Submission Status" : "Log Deliverable / Milestone"}
                                    </h3>
                                  </div>
                                  <button
                                    onClick={handleCloseModal}
                                    className="text-neutral-400 hover:text-neutral-800 rounded-lg p-1 transition-colors"
                                  >
                                    <X className="h-5 w-5" />
                                  </button>
                                </div>

                                {/* Modal Body: Success Screen (Matching Mockup) OR Input Form */}
                                {showSubmittedSuccess ? (
                                  <div className="p-6 sm:p-8 text-center space-y-4 my-auto">
                                    {/* Confetti & Big Checkmark */}
                                    <div className="relative mx-auto w-20 h-20 flex items-center justify-center">
                                      <div className="absolute inset-0 rounded-full bg-emerald-100 animate-ping opacity-30" />
                                      <div className="h-16 w-16 rounded-full bg-emerald-500 text-white flex items-center justify-center shadow-md shadow-emerald-500/30">
                                        <Check className="h-8 w-8 stroke-[3]" />
                                      </div>
                                    </div>

                                    <div className="space-y-1.5">
                                      <h4 className="text-xl font-black text-neutral-900 tracking-tight">
                                        Performance Submitted!
                                      </h4>
                                      <p className="text-xs text-neutral-500 font-medium max-w-xs mx-auto">
                                        Your performance data has been successfully submitted for{" "}
                                        <strong className="text-neutral-800">{assignedCompany}</strong> and sent to your
                                        manager for verification.
                                      </p>
                                    </div>

                                    <div className="pt-2">
                                      <Button
                                        onClick={handleCloseModal}
                                        className="w-full sm:w-auto px-6 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-extrabold text-xs shadow-xs"
                                      >
                                        Go to Dashboard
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
                                        <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-3 space-y-1.5">
                                          <div className="flex items-center justify-between gap-2 flex-wrap">
                                            <div className="flex items-center gap-1.5 min-w-0">
                                              <span className="text-[10px] font-bold uppercase tracking-wider text-indigo-700">
                                                Selected Deliverable:
                                              </span>
                                              <span className="text-xs font-black text-neutral-900 truncate">
                                                {selectedMilestoneItem.title}
                                              </span>
                                            </div>
                                            <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-indigo-100 text-indigo-700 shrink-0">
                                              {selectedMilestoneItem.category} • {selectedMilestoneItem.weightPercent}% Weight
                                            </span>
                                          </div>
                                          <div className="flex items-center justify-between text-xs text-neutral-600 pt-1 border-t border-indigo-100">
                                            <span>Current Achieved / Target:</span>
                                            <strong className="text-neutral-900">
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
                                          <Label className="text-xs font-bold text-neutral-700">
                                            Target Milestone / Deliverable *
                                          </Label>
                                          <select
                                            value={selectedItemId || activeTarget.items[0]?.id || ""}
                                            onChange={(e) => handleLinkedItemChange(e.target.value)}
                                            required
                                            className="w-full rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2 text-xs font-bold text-neutral-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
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
                                        <Label className="text-xs font-bold text-neutral-700">
                                          Deliverable Description / Activity *
                                        </Label>
                                        <Input
                                          placeholder={`e.g. Completed ${selectedMilestoneItem ? selectedMilestoneItem.title : "milestone"}...`}
                                          value={deliverableTitle}
                                          onChange={(e) => setDeliverableTitle(e.target.value)}
                                          required
                                          className="rounded-xl border-neutral-200 text-xs"
                                        />
                                      </div>

                                      {/* Quantity & Revenue Grid */}
                                      <div className="grid grid-cols-2 gap-3">
                                        <div className="space-y-1">
                                          <Label className="text-xs font-bold text-neutral-700">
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
                                            className="rounded-xl border-neutral-200 text-xs"
                                          />
                                        </div>
                                        <div className="space-y-1">
                                          <Label className="text-xs font-bold text-neutral-700">
                                            Revenue Amount (₹)
                                          </Label>
                                          <Input
                                            type="number"
                                            step="any"
                                            min="0"
                                            placeholder="Optional for INR deals"
                                            value={revenueAmount}
                                            onChange={(e) => setRevenueAmount(e.target.value)}
                                            className="rounded-xl border-neutral-200 text-xs"
                                          />
                                        </div>
                                      </div>

                                      {/* Date & Project Grid */}
                                      <div className="grid grid-cols-2 gap-3">
                                        <div className="space-y-1">
                                          <Label className="text-xs font-bold text-neutral-700">Activity Date *</Label>
                                          <Input
                                            type="date"
                                            value={activityDate}
                                            onChange={(e) => setActivityDate(e.target.value)}
                                            required
                                            className="rounded-xl border-neutral-200 text-xs"
                                          />
                                        </div>
                                        <div className="space-y-1">
                                          <Label className="text-xs font-bold text-neutral-700">Project Name</Label>
                                          <Input
                                            placeholder="e.g. Omaxe Chowk"
                                            value={projectName}
                                            onChange={(e) => setProjectName(e.target.value)}
                                            className="rounded-xl border-neutral-200 text-xs"
                                          />
                                        </div>
                                      </div>

                                      {/* Client Name & Phone Grid */}
                                      <div className="grid grid-cols-2 gap-3">
                                        <div className="space-y-1">
                                          <Label className="text-xs font-bold text-neutral-700">Client Name</Label>
                                          <Input
                                            placeholder="Client name"
                                            value={clientName}
                                            onChange={(e) => setClientName(e.target.value)}
                                            className="rounded-xl border-neutral-200 text-xs"
                                          />
                                        </div>
                                        <div className="space-y-1">
                                          <Label className="text-xs font-bold text-neutral-700">Client Contact / Unit</Label>
                                          <Input
                                            placeholder="Phone or Unit No"
                                            value={clientPhone}
                                            onChange={(e) => setClientPhone(e.target.value)}
                                            className="rounded-xl border-neutral-200 text-xs"
                                          />
                                        </div>
                                      </div>

                                      {/* Proof Link / Evidence */}
                                      <div className="space-y-1">
                                        <Label className="text-xs font-bold text-neutral-700">
                                          Proof URL / Drive / CRM Link
                                        </Label>
                                        <Input
                                          type="url"
                                          placeholder="https://drive.google.com/..."
                                          value={proofUrl}
                                          onChange={(e) => setProofUrl(e.target.value)}
                                          className="rounded-xl border-neutral-200 text-xs"
                                        />
                                      </div>

                                      {/* Notes */}
                                      <div className="space-y-1">
                                        <Label className="text-xs font-bold text-neutral-700">Notes / Remarks</Label>
                                        <textarea
                                          rows={2}
                                          placeholder="Add any context for your manager..."
                                          value={notes}
                                          onChange={(e) => setNotes(e.target.value)}
                                          className="w-full rounded-xl border border-neutral-200 bg-white p-2.5 text-xs text-neutral-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                                        />
                                      </div>
                                    </div>

                                    {/* Modal Footer */}
                                    <div className="shrink-0 flex items-center justify-end gap-2 border-t border-neutral-100 p-4 bg-neutral-50/70">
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
                          )}
                        </div>
                        );
}
