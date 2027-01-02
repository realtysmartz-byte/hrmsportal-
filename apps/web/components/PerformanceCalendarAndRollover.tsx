"use client";

import { useEffect, useMemo, useState } from "react";
import { trpc } from "@/lib/trpc";
import { toast } from "@/lib/toast";
import { userFacingErrorMessage } from "@/lib/user-facing-error";
import { useBodyScrollLock } from "@/lib/useBodyScrollLock";
import { formatCurrency, cn } from "@/lib/utils";
import { TARGET_COMPANIES } from "@realty-smartz/shared";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Calendar,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  FileSpreadsheet,
  Loader2,
  RefreshCw,
  CheckCircle2,
  Clock,
  X,
} from "lucide-react";

const MONTH_NAMES = [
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
];

function getPrevMonth(year: number, month: number) {
  return month <= 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 };
}

function getNextMonth(year: number, month: number) {
  return month >= 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
}

export async function exportPerformanceMonthWorkbook(args: {
  year: number;
  month: number;
  targets: any[];
  activities: any[];
}) {
  const XLSX = await import("xlsx");
  const monthName = MONTH_NAMES[args.month - 1] || String(args.month);
  const label = `${monthName}-${args.year}`;

  const dynamicMetricsMap = new Map<string, { key: string; title: string }>();
  for (const t of args.targets ?? []) {
    for (const it of t?.items ?? []) {
      const title = String(it?.title || "").trim();
      if (!title) continue;
      const key = title.toLowerCase();
      if (!dynamicMetricsMap.has(key)) {
        dynamicMetricsMap.set(key, { key, title });
      }
    }
  }
  const dynamicMetrics = Array.from(dynamicMetricsMap.values());

  const summaryRows = (args.targets ?? []).map((t: any, idx: number) => {
    const score = Math.round((t.scorecard?.totalScore ?? 0) * 10) / 10;
    const status =
      score >= 100
        ? "Achieved (Green)"
        : score >= 50
          ? "On Track (Amber)"
          : "Needs Attention (Red)";
    const metricsText = (t.items || [])
      .map((it: any) => {
        const ach = it.unit === "INR" ? formatCurrency(it.achievedValue) : `${it.achievedValue} ${it.unit}`;
        const tgt = it.unit === "INR" ? formatCurrency(it.targetValue) : `${it.targetValue} ${it.unit}`;
        return `${it.title}: ${ach} / ${tgt} (${Math.min(100, Math.round(it.itemCompletionRate || 0))}%)`;
      })
      .join(" | ");

    const baseRow: Record<string, string | number> = {
      "S.No": idx + 1,
      "Employee Code": t.employee?.employeeCode || "",
      "Employee Name": `${t.employee?.firstName || ""} ${t.employee?.lastName || ""}`.trim(),
      Company: t.companyName || "Realty Smartz",
      Department: t.employee?.department?.name || "",
      Designation: t.employee?.designation?.title || "",
      Period: `${monthName} ${args.year}`,
      "Overall Score %": score,
      "RAG Status": status,
      "Attendance Score % (of 10)": t.discipline?.score ?? 0,
      "Attended / Expected Days": `${t.discipline?.earnedCredits ?? 0} / ${t.discipline?.expectedWorkingDays ?? 0}`,
      "Target Revenue (INR)": t.targetRevenue || 0,
      "Achieved Revenue (INR)": t.currentRevenue || 0,
      "Visits (Ach / Tgt)": `${t.currentVisits || 0} / ${t.targetVisits || 0}`,
      "Bookings (Ach / Tgt)": `${t.currentBookings || 0} / ${t.targetBookings || 0}`,
      "Deliverables Breakdown": metricsText || "Standard KPI",
      "Incentive Bonus Status": t.isBonusAwarded ? "Synced to Payroll" : "Pending",
    };

    for (const metric of dynamicMetrics) {
      const matchedItem = (t.items || []).find(
        (it: any) => String(it?.title || "").trim().toLowerCase() === metric.key
      );
      baseRow[`${metric.title} (Target)`] = matchedItem ? Number(matchedItem.targetValue ?? 0) : "";
      baseRow[`${metric.title} (Achieved)`] = matchedItem ? Number(matchedItem.achievedValue ?? 0) : "";
    }

    return baseRow;
  });

  const deliverableRows: Array<Record<string, string | number>> = [];
  (args.targets ?? []).forEach((t: any) => {
    const empCode = t.employee?.employeeCode || "";
    const empName = `${t.employee?.firstName || ""} ${t.employee?.lastName || ""}`.trim();
    const company = t.companyName || "Realty Smartz";
    const department = t.employee?.department?.name || "";
    const designation = t.employee?.designation?.title || "";

    (t.items || []).forEach((it: any) => {
      const pct =
        it.targetValue > 0
          ? Math.round((Number(it.achievedValue || 0) / Number(it.targetValue)) * 100)
          : 0;
      deliverableRows.push({
        "S.No": deliverableRows.length + 1,
        "Employee Code": empCode,
        "Employee Name": empName,
        Company: company,
        Department: department,
        Designation: designation,
        Period: `${monthName} ${args.year}`,
        "Metric / Deliverable": it.title || "",
        Category: it.category || "KPI",
        Unit: it.unit || "Units",
        Target: Number(it.targetValue ?? 0),
        Achieved: Number(it.achievedValue ?? 0),
        "Completion %": pct,
        Status: pct >= 100 ? "Achieved" : pct >= 50 ? "On Track" : "Below Target",
      });
    });
  });

  const calendarRows = (args.activities ?? []).map((act: any) => ({
    Date: new Date(act.activityDate).toISOString().slice(0, 10),
    "Employee Code": act.employee?.employeeCode || "",
    "Employee Name": `${act.employee?.firstName || ""} ${act.employee?.lastName || ""}`.trim(),
    Company: act.target?.companyName || act.employee?.companyName || "Realty Smartz",
    Department: act.employee?.department?.name || "",
    Deliverable: act.targetItem?.title || act.title || act.activityType || "",
    Unit: act.targetItem?.unit || "Units",
    Quantity: Number(act.quantity || 0),
    "Revenue (INR)": Number(act.revenueAmount || 0),
    Project: act.projectName || "",
    Client: act.clientName || "",
    Status: act.status || "PENDING",
    Notes: act.notes || "",
  }));

  const wb = XLSX.utils.book_new();
  const wsSummary = XLSX.utils.json_to_sheet(
    summaryRows.length > 0
      ? summaryRows
      : [{ Info: `No performance targets assigned for ${monthName} ${args.year}` }]
  );
  wsSummary["!cols"] = [
    { wch: 6 },
    { wch: 14 },
    { wch: 24 },
    { wch: 16 },
    { wch: 18 },
    { wch: 22 },
    { wch: 16 },
    { wch: 15 },
    { wch: 22 },
    { wch: 20 },
    { wch: 22 },
    { wch: 18 },
    { wch: 18 },
    { wch: 18 },
    { wch: 18 },
    { wch: 52 },
    { wch: 18 },
    ...dynamicMetrics.flatMap(() => [{ wch: 18 }, { wch: 18 }]),
  ];
  XLSX.utils.book_append_sheet(wb, wsSummary, "Monthly Summary");

  const wsDeliverables = XLSX.utils.json_to_sheet(
    deliverableRows.length > 0
      ? deliverableRows
      : [{ Info: `No deliverable targets found for ${monthName} ${args.year}` }]
  );
  wsDeliverables["!cols"] = [
    { wch: 6 },
    { wch: 14 },
    { wch: 24 },
    { wch: 16 },
    { wch: 18 },
    { wch: 22 },
    { wch: 16 },
    { wch: 30 },
    { wch: 14 },
    { wch: 12 },
    { wch: 12 },
    { wch: 12 },
    { wch: 14 },
    { wch: 16 },
  ];
  XLSX.utils.book_append_sheet(wb, wsDeliverables, "Deliverable-Wise Targets");

  const wsCalendar = XLSX.utils.json_to_sheet(
    calendarRows.length > 0
      ? calendarRows
      : [{ Info: `No submitted activity logs in ${monthName} ${args.year}` }]
  );
  wsCalendar["!cols"] = [
    { wch: 12 },
    { wch: 14 },
    { wch: 22 },
    { wch: 16 },
    { wch: 18 },
    { wch: 28 },
    { wch: 12 },
    { wch: 10 },
    { wch: 14 },
    { wch: 20 },
    { wch: 20 },
    { wch: 12 },
    { wch: 36 },
  ];
  XLSX.utils.book_append_sheet(wb, wsCalendar, "Calendar Daily Log");

  XLSX.writeFile(wb, `Performance-Report-${label}.xlsx`);
}

interface RolloverTargetsModalProps {
  open: boolean;
  onClose: () => void;
  defaultSourceYear: number;
  defaultSourceMonth: number;
  onSuccess?: (targetYear: number, targetMonth: number) => void;
}

export function RolloverTargetsModal({
  open,
  onClose,
  defaultSourceYear,
  defaultSourceMonth,
  onSuccess,
}: RolloverTargetsModalProps) {
  const utils = trpc.useUtils();
  const nextDefault = getNextMonth(defaultSourceYear, defaultSourceMonth);

  const [sourceYear, setSourceYear] = useState(defaultSourceYear);
  const [sourceMonth, setSourceMonth] = useState(defaultSourceMonth);
  const [targetYear, setTargetYear] = useState(nextDefault.year);
  const [targetMonth, setTargetMonth] = useState(nextDefault.month);
  const [companyFilter, setCompanyFilter] = useState("ALL");
  const [selectedIds, setSelectedIds] = useState<string[] | null>(null);

  useBodyScrollLock(open);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const { data: sourceData, isLoading: loadingSource } = trpc.target.listAdmin.useQuery(
    {
      year: sourceYear,
      month: sourceMonth,
      companyName: companyFilter === "ALL" ? undefined : companyFilter,
    },
    { enabled: open, staleTime: 5_000 }
  );

  const { data: targetExistingData } = trpc.target.listAdmin.useQuery(
    { year: targetYear, month: targetMonth },
    { enabled: open, staleTime: 5_000 }
  );

  const existingSet = useMemo(() => {
    const s = new Set<string>();
    for (const t of targetExistingData?.targets ?? []) {
      s.add(t.employeeId);
    }
    return s;
  }, [targetExistingData?.targets]);

  const sourceList = useMemo(() => {
    const seen = new Set<string>();
    const list: any[] = [];
    for (const t of sourceData?.targets ?? []) {
      if ((t.periodType || "MONTHLY") !== "MONTHLY") continue;
      if (seen.has(t.employeeId)) continue;
      seen.add(t.employeeId);
      list.push(t);
    }
    return list;
  }, [sourceData?.targets]);

  const eligibleIds = useMemo(
    () => sourceList.filter((t) => !existingSet.has(t.employeeId)).map((t) => t.employeeId),
    [sourceList, existingSet]
  );

  const effectiveSelectedIds = useMemo(() => {
    if (selectedIds === null) return eligibleIds;
    const valid = new Set(eligibleIds);
    return selectedIds.filter((id) => valid.has(id));
  }, [selectedIds, eligibleIds]);

  const cloneMutation = trpc.target.cloneTargetsToMonth.useMutation({
    onSuccess: (res) => {
      toast("success", res.message || "Targets copied to next month");
      void utils.target.listAdmin.invalidate();
      void utils.target.getRolloverConfig.invalidate();
      void utils.target.myTargets.invalidate();
      onSuccess?.(targetYear, targetMonth);
      onClose();
    },
    onError: (err) => {
      toast("error", userFacingErrorMessage(err));
    },
  });

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/60 p-3 sm:p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-2xl max-h-[88dvh] flex flex-col rounded-2xl bg-white shadow-2xl border border-neutral-200 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="shrink-0 flex items-center justify-between px-4 sm:px-5 py-3.5 border-b border-neutral-100 bg-neutral-50/70">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-600/10 text-indigo-600">
              <Copy className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm sm:text-base font-bold text-neutral-900">
                Carry Forward / Copy Monthly Targets
              </h3>
              <p className="text-[11px] text-neutral-500">
                Assign the same KPIs & targets cleanly into the next month starting at 0% achieved
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-neutral-50 border border-neutral-200 rounded-xl p-3">
            <div>
              <label className="block text-[11px] font-bold text-neutral-700 mb-1">
                Copy From Month
              </label>
              <input
                type="month"
                value={`${sourceYear}-${String(sourceMonth).padStart(2, "0")}`}
                onChange={(e) => {
                  const [y, m] = e.target.value.split("-").map(Number);
                  if (y && m) {
                    setSourceYear(y);
                    setSourceMonth(m);
                    setSelectedIds(null);
                  }
                }}
                className="w-full h-9 rounded-lg border border-neutral-200 bg-white px-2.5 text-xs font-semibold"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-neutral-700 mb-1">
                Copy To Month
              </label>
              <input
                type="month"
                value={`${targetYear}-${String(targetMonth).padStart(2, "0")}`}
                onChange={(e) => {
                  const [y, m] = e.target.value.split("-").map(Number);
                  if (y && m) {
                    setTargetYear(y);
                    setTargetMonth(m);
                  }
                }}
                className="w-full h-9 rounded-lg border border-indigo-300 bg-white px-2.5 text-xs font-bold text-indigo-950"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-neutral-700 mb-1">
                Company Filter
              </label>
              <select
                value={companyFilter}
                onChange={(e) => {
                  setCompanyFilter(e.target.value);
                  setSelectedIds(null);
                }}
                className="w-full h-9 rounded-lg border border-neutral-200 bg-white px-2.5 text-xs font-semibold"
              >
                <option value="ALL">All Companies</option>
                {TARGET_COMPANIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Employee Preview List */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold text-neutral-800">
                Eligible Employees ({eligibleIds.length} new, {sourceList.length - eligibleIds.length} already assigned)
              </span>
              {eligibleIds.length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    setSelectedIds(
                      effectiveSelectedIds.length === eligibleIds.length ? [] : eligibleIds
                    )
                  }
                  className="text-indigo-600 font-bold hover:underline"
                >
                  {effectiveSelectedIds.length === eligibleIds.length
                    ? "Unselect All"
                    : "Select All Eligible"}
                </button>
              )}
            </div>

            {loadingSource ? (
              <div className="py-8 text-center text-xs text-neutral-500">
                Loading source targets...
              </div>
            ) : sourceList.length === 0 ? (
              <div className="py-8 text-center text-xs text-neutral-500 rounded-xl border border-neutral-200">
                No monthly targets found in {MONTH_NAMES[sourceMonth - 1]} {sourceYear}.
              </div>
            ) : (
              <div className="max-h-60 overflow-y-auto rounded-xl border border-neutral-200 divide-y divide-neutral-100">
                {sourceList.map((t) => {
                  const alreadyExists = existingSet.has(t.employeeId);
                  const checked = !alreadyExists && effectiveSelectedIds.includes(t.employeeId);
                  return (
                    <label
                      key={t.id}
                      className={cn(
                        "flex items-center justify-between gap-2 px-3 py-2 text-xs",
                        alreadyExists ? "bg-neutral-50 opacity-65" : "hover:bg-indigo-50/40 cursor-pointer"
                      )}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <input
                          type="checkbox"
                          disabled={alreadyExists}
                          checked={checked}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedIds([...effectiveSelectedIds, t.employeeId]);
                            } else {
                              setSelectedIds(
                                effectiveSelectedIds.filter((id) => id !== t.employeeId)
                              );
                            }
                          }}
                          className="rounded border-neutral-300"
                        />
                        <div className="min-w-0">
                          <span className="font-bold text-neutral-900 truncate block">
                            {t.employee.firstName} {t.employee.lastName} ({t.employee.employeeCode})
                          </span>
                          <span className="text-[11px] text-neutral-500">
                            {t.companyName || "Realty Smartz"} · {t.items?.length || 0} KPIs
                          </span>
                        </div>
                      </div>
                      {alreadyExists ? (
                        <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold shrink-0">
                          Already Assigned
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 text-[10px] font-bold shrink-0">
                          Ready
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <div className="shrink-0 px-4 sm:px-5 py-3 border-t border-neutral-100 bg-neutral-50 flex items-center justify-end gap-2">
          <Button type="button" variant="outline" size="sm" onClick={onClose} className="rounded-xl text-xs">
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={
              cloneMutation.isPending ||
              effectiveSelectedIds.length === 0 ||
              (sourceYear === targetYear && sourceMonth === targetMonth)
            }
            onClick={() =>
              cloneMutation.mutate({
                sourceYear,
                sourceMonth,
                targetYear,
                targetMonth,
                employeeIds: effectiveSelectedIds,
              })
            }
            className="bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold gap-1.5"
          >
            {cloneMutation.isPending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
            Copy {effectiveSelectedIds.length} Target{effectiveSelectedIds.length === 1 ? "" : "s"}
          </Button>
        </div>
      </div>
    </div>
  );
}

interface PerformanceCalendarAndRolloverProps {
  year: number;
  month: number;
  companyName: string;
  departmentId: string;
  targets: any[];
  onChangeMonthYear: (year: number, month: number) => void;
  onSelectEmployee: (empId: string) => void;
}

export function PerformanceCalendarAndRollover({
  year,
  month,
  companyName,
  departmentId,
  targets,
  onChangeMonthYear,
  onSelectEmployee,
}: PerformanceCalendarAndRolloverProps) {
  const utils = trpc.useUtils();
  const [selectedDayStr, setSelectedDayStr] = useState<string | null>(null);
  const [downloadingMonth, setDownloadingMonth] = useState(false);
  const [downloadingLastMonth, setDownloadingLastMonth] = useState(false);

  const monthLabel = `${MONTH_NAMES[month - 1]} ${year}`;
  const prev = getPrevMonth(year, month);
  const next = getNextMonth(year, month);

  const { data: calData, isLoading: calLoading } = trpc.target.getCalendarReport.useQuery(
    { year, month, companyName, departmentId },
    { staleTime: 10_000 }
  );

  const leadingBlanks = useMemo(() => {
    const firstDow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay(); // 0=Sun..6=Sat
    return Array.from({ length: firstDow });
  }, [year, month]);

  const selectedDayActivities = useMemo(() => {
    if (!selectedDayStr || !calData?.activities) return [];
    return calData.activities.filter(
      (a: any) => new Date(a.activityDate).toISOString().slice(0, 10) === selectedDayStr
    );
  }, [selectedDayStr, calData?.activities]);

  async function handleDownloadSelectedMonth() {
    if (downloadingMonth) return;
    setDownloadingMonth(true);
    try {
      await exportPerformanceMonthWorkbook({
        year,
        month,
        targets,
        activities: calData?.activities ?? [],
      });
      toast("success", `Downloaded ${monthLabel} Excel report.`);
    } catch (err) {
      toast("error", userFacingErrorMessage(err));
    } finally {
      setDownloadingMonth(false);
    }
  }

  async function handleDownloadLastMonth() {
    setDownloadingLastMonth(true);
    try {
      const now = new Date();
      const lastM = getPrevMonth(now.getFullYear(), now.getMonth() + 1);
      const [prevTargets, prevCal] = await Promise.all([
        utils.target.listAdmin.fetch({
          year: lastM.year,
          month: lastM.month,
          companyName: companyName === "ALL" ? undefined : companyName,
          departmentId: departmentId === "ALL" ? undefined : departmentId,
        }),
        utils.target.getCalendarReport.fetch({
          year: lastM.year,
          month: lastM.month,
          companyName,
          departmentId,
        }),
      ]);
      await exportPerformanceMonthWorkbook({
        year: lastM.year,
        month: lastM.month,
        targets: prevTargets?.targets ?? [],
        activities: prevCal?.activities ?? [],
      });
      toast("success", `Downloaded ${MONTH_NAMES[lastM.month - 1]} ${lastM.year} Excel report.`);
    } catch (err) {
      toast("error", userFacingErrorMessage(err));
    } finally {
      setDownloadingLastMonth(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* Top Bar: Calendar Controls + Monthly Downloads */}
      <Card className="rounded-2xl border-neutral-200/80 bg-white p-4 shadow-xs space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          {/* Month Switcher */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center rounded-xl border border-neutral-200 bg-neutral-50 p-1">
              <button
                type="button"
                onClick={() => {
                  setSelectedDayStr(null);
                  onChangeMonthYear(prev.year, prev.month);
                }}
                className="p-1.5 rounded-lg hover:bg-white text-neutral-700"
                title="Previous Month"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="px-3 text-xs sm:text-sm font-bold text-neutral-900 min-w-[130px] text-center">
                {monthLabel}
              </span>
              <button
                type="button"
                onClick={() => {
                  setSelectedDayStr(null);
                  onChangeMonthYear(next.year, next.month);
                }}
                className="p-1.5 rounded-lg hover:bg-white text-neutral-700"
                title="Next Month"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>

            <input
              type="month"
              value={`${year}-${String(month).padStart(2, "0")}`}
              onChange={(e) => {
                const [y, m] = e.target.value.split("-").map(Number);
                if (y && m) {
                  setSelectedDayStr(null);
                  onChangeMonthYear(y, m);
                }
              }}
              className="h-9 rounded-xl border border-neutral-200 bg-white px-2.5 text-xs font-semibold text-neutral-700"
            />
          </div>

          {/* Download Buttons */}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={downloadingLastMonth}
              onClick={() => void handleDownloadLastMonth()}
              className="rounded-xl text-xs font-bold gap-1.5 border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100"
            >
              {downloadingLastMonth ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-600" />
              )}
              <span>Download Last Month (.xlsx)</span>
            </Button>

            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={downloadingMonth}
              onClick={() => void handleDownloadSelectedMonth()}
              className="rounded-xl text-xs font-bold gap-1.5 border-indigo-200 bg-indigo-50 text-indigo-800 hover:bg-indigo-100"
            >
              {downloadingMonth ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-600" />
              ) : (
                <Download className="h-3.5 w-3.5 text-indigo-600" />
              )}
              <span>Download {MONTH_NAMES[month - 1]} (.xlsx)</span>
            </Button>
          </div>
        </div>
      </Card>

      {/* Calendar Grid */}
      <Card className="rounded-2xl border-neutral-200/80 bg-white p-4 shadow-xs space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold text-neutral-900 flex items-center gap-1.5">
              <Calendar className="h-4 w-4 text-indigo-600" />
              <span>{monthLabel} — Daily Performance Calendar</span>
            </h3>
            <p className="text-[11px] text-neutral-500">
              Tap any date cell to inspect all deliverables submitted on that day
            </p>
          </div>
          {calData && (
            <span className="text-xs font-bold text-indigo-700 bg-indigo-50 px-2.5 py-1 rounded-lg border border-indigo-200">
              {calData.activities.length} total logs in {MONTH_NAMES[month - 1]}
            </span>
          )}
        </div>

        {calLoading ? (
          <div className="py-12 text-center text-xs text-neutral-500">
            Loading calendar data for {monthLabel}...
          </div>
        ) : (
          <div className="overflow-x-auto">
            <div className="min-w-[540px] grid grid-cols-7 gap-1.5 text-center text-[11px] font-bold text-neutral-500 pb-1.5">
              {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
                <div key={d} className={d === "Tue" ? "text-amber-600" : ""}>
                  {d}
                </div>
              ))}
            </div>
            <div className="min-w-[540px] grid grid-cols-7 gap-1.5">
              {leadingBlanks.map((_, idx) => (
                <div key={`blank-${idx}`} className="h-20 rounded-xl bg-neutral-50/50 border border-neutral-100" />
              ))}
              {(calData?.days ?? []).map((dayObj: any) => {
                const isSelected = selectedDayStr === dayObj.date;
                const hasActivity = dayObj.totalLogs > 0;
                return (
                  <button
                    key={dayObj.date}
                    type="button"
                    onClick={() =>
                      setSelectedDayStr((prev) => (prev === dayObj.date ? null : dayObj.date))
                    }
                    className={cn(
                      "h-20 rounded-xl border p-2 text-left flex flex-col justify-between transition-all cursor-pointer",
                      isSelected
                        ? "border-indigo-600 bg-indigo-50 ring-2 ring-indigo-500/20"
                        : hasActivity
                          ? "border-neutral-200 bg-white hover:border-indigo-300"
                          : "border-neutral-100 bg-neutral-50/60 hover:bg-neutral-100/60"
                    )}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-extrabold text-neutral-900">{dayObj.day}</span>
                      {hasActivity && (
                        <span className="text-[10px] font-bold px-1.5 py-0.2 rounded bg-indigo-100 text-indigo-700">
                          {dayObj.totalLogs}
                        </span>
                      )}
                    </div>
                    {hasActivity ? (
                      <div className="space-y-0.5 text-[10px]">
                        {dayObj.approvedCount > 0 && (
                          <div className="text-emerald-700 font-bold flex items-center gap-1">
                            <CheckCircle2 className="h-2.5 w-2.5" />
                            <span>{dayObj.approvedCount} ok</span>
                          </div>
                        )}
                        {dayObj.pendingCount > 0 && (
                          <div className="text-amber-700 font-bold flex items-center gap-1">
                            <Clock className="h-2.5 w-2.5" />
                            <span>{dayObj.pendingCount} pend</span>
                          </div>
                        )}
                      </div>
                    ) : (
                      <span className="text-[10px] text-neutral-300">—</span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Selected Calendar Date Details */}
        {selectedDayStr && (
          <div className="pt-3 border-t border-neutral-100 space-y-2">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-bold text-neutral-900">
                Submissions on {selectedDayStr} ({selectedDayActivities.length})
              </h4>
              <button
                type="button"
                onClick={() => setSelectedDayStr(null)}
                className="text-[11px] font-semibold text-neutral-500 hover:text-neutral-800"
              >
                Clear date
              </button>
            </div>

            {selectedDayActivities.length === 0 ? (
              <p className="text-xs text-neutral-500 py-3">No submissions logged on this date.</p>
            ) : (
              <div className="divide-y divide-neutral-100 rounded-xl border border-neutral-200 max-h-64 overflow-y-auto">
                {selectedDayActivities.map((act: any) => (
                  <div
                    key={act.id}
                    className="p-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs hover:bg-neutral-50"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <button
                          type="button"
                          onClick={() => onSelectEmployee(act.employeeId)}
                          className="font-bold text-indigo-700 hover:underline"
                        >
                          {act.employee?.firstName} {act.employee?.lastName} ({act.employee?.employeeCode})
                        </button>
                        <span className="font-semibold text-neutral-800">
                          {act.targetItem?.title || act.title || act.activityType}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-neutral-100 font-bold text-[10px]">
                          {act.quantity} {act.targetItem?.unit || "Units"}
                        </span>
                      </div>
                      {(act.clientName || act.projectName) && (
                        <p className="text-[11px] text-neutral-500 mt-0.5">
                          {[act.projectName, act.clientName].filter(Boolean).join(" · ")}
                        </p>
                      )}
                    </div>
                    <span
                      className={cn(
                        "self-start sm:self-center px-2 py-0.5 rounded text-[10px] font-bold uppercase shrink-0",
                        act.status === "APPROVED"
                          ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                          : act.status === "PENDING"
                            ? "bg-amber-50 text-amber-800 border border-amber-200"
                            : "bg-rose-50 text-rose-700 border border-rose-200"
                      )}
                    >
                      {act.status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}
