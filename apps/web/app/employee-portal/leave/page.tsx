"use client";

import { userFacingErrorMessage } from "@/lib/user-facing-error";
import { FormEvent, useEffect, useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { trpc } from "@/lib/trpc";
import { cn, formatDate } from "@/lib/utils";
import { countWeekdays, HALF_DAY_SLOT_LABELS } from "@realty-smartz/shared";

type HalfDaySlot = keyof typeof HALF_DAY_SLOT_LABELS;

function halfDayLabel(slot: string | null) {
  return slot === "SECOND_HALF" ? HALF_DAY_SLOT_LABELS.SECOND_HALF : HALF_DAY_SLOT_LABELS.FIRST_HALF;
}

const STATUS_VARIANT: Record<
  string,
  "warning" | "success" | "danger" | "secondary"
> = {
  PENDING: "warning",
  APPROVED: "success",
  REJECTED: "danger",
  CANCELLED: "secondary",
};

export default function EmployeeLeavePage() {
  const utils = trpc.useUtils();
  const { data: balances } = trpc.leave.myBalances.useQuery();
  const { data: mySummary } = trpc.leave.mySummary.useQuery();
  const { data: lapsedData } = trpc.leave.previousYearLapsed.useQuery();
  const { data: requests } = trpc.leave.myRequests.useQuery();
  const { data: types } = trpc.leave.types.useQuery();
  const { data: probationStatus } = trpc.leave.myProbationStatus.useQuery();

  const [leaveTypeId, setLeaveTypeId] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [reason, setReason] = useState("");
  const [isHalfDay, setIsHalfDay] = useState(false);
  const [halfDaySlot, setHalfDaySlot] = useState<HalfDaySlot>("FIRST_HALF");
  const [error, setError] = useState("");
  const [showForm, setShowForm] = useState(false);

  const applyMutation = trpc.leave.apply.useMutation({
    onSuccess: () => {
      setReason("");
      setStartDate("");
      setEndDate("");
      setIsHalfDay(false);
      setShowForm(false);
      setError("");
      utils.leave.myRequests.invalidate();
      utils.leave.myBalances.invalidate();
      utils.leave.mySummary.invalidate();
    },
    onError: (err) => setError(userFacingErrorMessage(err)),
  });

  const isUnpaidLeaveType = (name: string) => {
    const lower = (name || "").toLowerCase();
    return lower.includes("unpaid") || lower.includes("loss of pay") || lower.includes("lop");
  };

  const isOnProbation = Boolean(probationStatus?.isUnderProbation);
  const eligibleTypes = useMemo(() => {
    const list = types ?? [];
    if (!isOnProbation) return list;
    return list.filter((t) => isUnpaidLeaveType(t.name));
  }, [types, isOnProbation]);

  // Auto-select Unpaid Leave for probation staff so they cannot accidentally submit Casual/Sick
  useEffect(() => {
    if (isOnProbation && eligibleTypes.length > 0) {
      if (!leaveTypeId || !eligibleTypes.some((t) => t.id === leaveTypeId)) {
        setLeaveTypeId(eligibleTypes[0].id);
      }
    }
  }, [isOnProbation, eligibleTypes, leaveTypeId]);

  const cancelMutation = trpc.leave.cancel.useMutation({
    onSuccess: () => utils.leave.myRequests.invalidate(),
  });

  const { minDateIST } = useMemo(() => {
    const now = new Date();
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now).split("-");
    const y = Number(parts[0]);
    const m = Number(parts[1]);
    const d = Number(parts[2]);
    const oneMonthBack = new Date(Date.UTC(y, m - 2, d));
    return {
      minDateIST: oneMonthBack.toISOString().slice(0, 10),
    };
  }, []);

  // Unified Leave Balance (1.5 leaves/month after 6 months probation, never negative)
  const unifiedLeaveSummary = useMemo(() => {
    if (mySummary) {
      return {
        allotted: mySummary.accrued,
        annualEntitlement: mySummary.annualEntitlement,
        used: mySummary.used,
        remaining: mySummary.remaining,
        unpaidUsed: mySummary.unpaidUsed ?? 0,
        unpaidThisMonth: mySummary.unpaidThisMonth ?? 0,
      };
    }
    const list = balances ?? [];
    const paidList = list.filter((b) => !isUnpaidLeaveType(b.leaveType.name));
    const unpaidList = list.filter((b) => isUnpaidLeaveType(b.leaveType.name));
    const allotted = Math.round(paidList.reduce((acc, b) => acc + (b.allotted || 0), 0) * 10) / 10;
    const used = Math.round(paidList.reduce((acc, b) => acc + (b.used || 0), 0) * 10) / 10;
    const unpaidUsed = Math.round(unpaidList.reduce((acc, b) => acc + (b.used || 0), 0) * 10) / 10;
    const remaining = Math.max(0, Math.round((allotted - used) * 10) / 10);
    return { allotted, annualEntitlement: allotted, used, remaining, unpaidUsed, unpaidThisMonth: 0 };
  }, [mySummary, balances]);

  // Collapse paid leave types into a single dynamic "Leave" option in the apply dropdown
  const displayLeaveTypes = useMemo(() => {
    const list = eligibleTypes;
    const paid = list.filter((t) => !isUnpaidLeaveType(t.name));
    const unpaid = list.filter((t) => isUnpaidLeaveType(t.name));
    const totalPaidMonthly =
      Math.round(
        paid.reduce((sum, t) => sum + (Number(t.annualQuota || 0) / 12), 0) * 100
      ) / 100;
    const options: Array<{ id: string; label: string }> = [];
    if (paid.length > 0) {
      options.push({
        id: paid[0].id,
        label: totalPaidMonthly > 0 ? `Leave (${totalPaidMonthly} / month)` : "Leave (Paid)",
      });
    }
    for (const u of unpaid) {
      options.push({ id: u.id, label: u.name });
    }
    return options;
  }, [eligibleTypes]);

  const days = useMemo(() => {
    if (!startDate || !endDate) return 0;
    return countWeekdays(new Date(startDate), new Date(endDate));
  }, [startDate, endDate]);

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!leaveTypeId || !startDate || !endDate || reason.trim().length < 3) {
      setError("Please fill all fields");
      return;
    }
    if (startDate < minDateIST || endDate < minDateIST) {
      setError("Leave can only be applied up to 1 month in the past.");
      return;
    }
    if (endDate < startDate) {
      setError("End date cannot be earlier than start date.");
      return;
    }
    applyMutation.mutate({
      leaveTypeId,
      startDate: new Date(startDate),
      endDate: new Date(endDate),
      isHalfDay,
      halfDaySlot: isHalfDay ? halfDaySlot : null,
      reason: reason.trim(),
    });
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-bold text-[var(--ink)]">Leave</h1>
        <Button
          size="sm"
          onClick={() => setShowForm((v) => !v)}
          className="bg-[var(--accent)] text-[var(--accent-ink)] btn-chamfer font-semibold px-4 hover:opacity-90 transition-opacity"
        >
          {showForm ? "Close" : "Apply"}
        </Button>
      </div>

      {/* Probation Period Banner */}
      {probationStatus?.isUnderProbation && (
        <div className="rounded-[4px] border border-[var(--line)] bg-[var(--card)] p-4 text-xs text-[var(--ink)] space-y-1.5 shadow-xs">
          <div className="flex items-center gap-2 font-bold text-[var(--warn)]">
            <span className="flex h-2 w-2 rounded-full bg-[var(--warn)] animate-pulse" />
            <span>Probation Period Active ({probationStatus.probationMonths} Months)</span>
          </div>
          <p className="text-[11px] text-[var(--muted)] leading-relaxed">
            You are currently in your probation period (active until{' '}
            <strong className="text-[var(--ink)]">
              {probationStatus.probationEndDate
                ? new Date(probationStatus.probationEndDate).toLocaleDateString("en-GB", {
                  day: "numeric",
                  month: "short",
                  year: "numeric",
                })
                : "completion"}
            </strong>
            ). Per corporate policy, employees under probation are strictly limited to{' '}
            <strong className="underline text-[var(--ink)]">Unpaid Leave (Loss of Pay)</strong>. Paid leave quotas will become available once your probation concludes.
          </p>
        </div>
      )}

      <div className="flex gap-2.5 overflow-x-auto pb-1">
        <div
          style={{ backgroundColor: "var(--card)", borderColor: "var(--line)", color: "var(--ink)" }}
          className={cn(
            "min-w-[180px] shrink-0 rounded-[4px] border bg-[var(--card)] p-3.5",
            isOnProbation && "opacity-75"
          )}
        >
          <div className="flex items-center justify-between gap-1">
            <p className="text-[12px] font-[600] text-[var(--muted)]">Leave Balance</p>
            {isOnProbation && (
              <span className="rounded px-1.5 py-0.2 text-[9px] font-bold bg-amber-100 text-amber-800">
                Locked (6m)
              </span>
            )}
          </div>
          <p
            className={cn(
              "text-[30px] font-[700] leading-tight my-1",
              isOnProbation
                ? "text-[var(--muted)]"
                : unifiedLeaveSummary.remaining < 0
                  ? "text-[var(--danger)]"
                  : "text-[var(--ink)]"
            )}
          >
            {isOnProbation ? 0 : unifiedLeaveSummary.remaining}
          </p>
          <p className="text-[11px] text-[var(--muted)]">
            {isOnProbation
              ? "Starts after 6 months"
            : `Used: ${unifiedLeaveSummary.used} • Till Now: ${unifiedLeaveSummary.allotted} / Year: ${unifiedLeaveSummary.annualEntitlement}`}
          </p>
        </div>

        <div
          style={{ backgroundColor: "var(--card)", borderColor: "var(--line)", color: "var(--ink)" }}
          className="min-w-[180px] shrink-0 rounded-[4px] border bg-[var(--card)] p-3.5"
        >
          <div className="flex items-center justify-between gap-1">
            <p className="text-[12px] font-[600] text-[var(--muted)]">Unpaid Leave (LOP)</p>
            {isOnProbation && (
              <span className="rounded px-1.5 py-0.2 text-[9px] font-bold bg-[var(--active)] text-[var(--accent)]">
                Allowed
              </span>
            )}
          </div>
          <p
            className={cn(
              "text-[30px] font-[700] leading-tight my-1",
              unifiedLeaveSummary.unpaidUsed > 0 ? "text-rose-600 dark:text-rose-400" : "text-[var(--ink)]"
            )}
          >
            {unifiedLeaveSummary.unpaidUsed}
          </p>
          <p className="text-[11px] text-[var(--muted)]">
            This Month: {unifiedLeaveSummary.unpaidThisMonth}d • This Year: {unifiedLeaveSummary.unpaidUsed}d
          </p>
        </div>
      </div>

      {/* Monthly Leave Policy & Year-End Lapsed Record */}
      <div className="rounded-[4px] border border-[var(--line)] bg-[var(--soft)] px-3.5 py-2 text-[11px] text-[var(--muted)] flex flex-wrap items-center justify-between gap-2">
        <span>
          <strong className="text-[var(--ink)]">Leave Policy:</strong>{" "}
          {mySummary?.monthlyRate ? `${mySummary.monthlyRate} leaves/month` : "Paid leaves"} (starts after {mySummary?.probationMonths ?? probationStatus?.probationMonths ?? 6} months) • Only approved leaves deduct • Resets Jan 1.
        </span>
      </div>

      {lapsedData && lapsedData.records.length > 0 && (
        <div className="rounded-[4px] border border-[var(--line)] bg-[var(--card)] p-3.5 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-[700] text-[var(--ink)]">
              Previous Year Unused / Lapsed Record ({lapsedData.prevYear})
            </span>
            <span className="text-[10px] font-[600] text-[var(--muted)]">
              Not carried forward
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {lapsedData.records.map((rec) => (
              <div
                key={rec.id}
                className="flex items-center justify-between rounded-[4px] border border-[var(--line)] bg-[var(--soft)] px-3 py-2 text-xs"
              >
                <span className="font-semibold text-[var(--ink)]">{rec.leaveTypeName}</span>
                <span className="text-[var(--muted)]">
                  Used {rec.used}/{rec.allotted} • <strong className="text-[var(--ink)]">{rec.lapsed} Lapsed</strong>
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {showForm && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Apply leave</CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={onSubmit} className="space-y-3">
              <div className="space-y-1">
                <Label>Type</Label>
                <Select
                  value={leaveTypeId}
                  onChange={(e) => setLeaveTypeId(e.target.value)}
                  required
                >
                  {!isOnProbation && <option value="">Select</option>}
                  {displayLeaveTypes.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.label}
                      {!isUnpaidLeaveType(t.label) ? ` (${unifiedLeaveSummary.remaining} left)` : ""}
                    </option>
                  ))}
                </Select>
                {isOnProbation && (
                  <p className="text-[11px] font-semibold text-[var(--warn)]">
                    Probation active: Only Unpaid Leave (Loss of Pay) is allowed.
                  </p>
                )}
              </div>
              <label className="flex items-center gap-2 rounded-[4px] border border-[var(--line)] bg-[var(--field)] px-3 py-2 text-sm text-[var(--ink)]">
                <input
                  type="checkbox"
                  checked={isHalfDay}
                  onChange={(e) => {
                    setIsHalfDay(e.target.checked);
                    if (e.target.checked) setEndDate(startDate);
                  }}
                />
                <span className="font-medium">Half Day</span>
              </label>
              {isHalfDay && (
                <div className="grid grid-cols-2 gap-2">
                  {(Object.keys(HALF_DAY_SLOT_LABELS) as HalfDaySlot[]).map((slot) => (
                    <button
                      key={slot}
                      type="button"
                      onClick={() => setHalfDaySlot(slot)}
                      className={
                        halfDaySlot === slot
                          ? "rounded-[4px] border border-[var(--accent)] bg-[var(--active)] px-2 py-2 text-xs font-semibold text-[var(--accent)]"
                          : "rounded-[4px] border border-[var(--line)] bg-[var(--field)] px-2 py-2 text-xs font-medium text-[var(--muted)] hover:text-[var(--ink)]"
                      }
                    >
                      {HALF_DAY_SLOT_LABELS[slot]}
                    </button>
                  ))}
                </div>
              )}
              <div className="rounded-[4px] border border-[var(--line)] bg-[var(--soft)] px-3 py-1.5 text-[11px] font-medium text-[var(--muted)] flex items-center justify-between">
                <span>📅 Up to 1 Month Back &amp; Upcoming Dates</span>
              </div>
              <div className={isHalfDay ? "space-y-1" : "grid grid-cols-2 gap-2"}>
                <div className="space-y-1">
                  <Label>{isHalfDay ? "Date" : "From"}</Label>
                  <Input
                    type="date"
                    min={minDateIST}
                    value={startDate}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val && val < minDateIST) {
                        setError("Leave can only be applied up to 1 month in the past.");
                        setStartDate(minDateIST);
                        if (isHalfDay || (endDate && endDate < minDateIST)) {
                          setEndDate(minDateIST);
                        }
                        return;
                      }
                      setError("");
                      setStartDate(val);
                      if (isHalfDay || (endDate && val && endDate < val)) {
                        setEndDate(val);
                      }
                    }}
                    required
                  />
                </div>
                {!isHalfDay && (
                  <div className="space-y-1">
                    <Label>To</Label>
                    <Input
                      type="date"
                      min={startDate && startDate > minDateIST ? startDate : minDateIST}
                      value={endDate}
                      onChange={(e) => {
                        const val = e.target.value;
                        const minEnd = startDate && startDate > minDateIST ? startDate : minDateIST;
                        if (val && val < minEnd) {
                          setError("End date cannot be earlier than start date or 1 month ago.");
                          setEndDate(minEnd);
                          return;
                        }
                        setError("");
                        setEndDate(val);
                      }}
                      required
                    />
                  </div>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                Working days: {isHalfDay && days ? "0.5" : days || "—"}
              </p>
              <div className="space-y-1">
                <Label>Reason</Label>
                <Textarea
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  required
                />
              </div>
              {error && <p className="text-sm text-brand-maroon">{error}</p>}
              <Button
                type="submit"
                className="w-full"
                disabled={applyMutation.isPending}
              >
                {applyMutation.isPending ? "Submitting..." : "Submit"}
              </Button>
            </form>
          </CardContent>
        </Card>
      )}

      <div className="space-y-3">
        <h2 className="text-sm font-semibold text-[var(--ink)]">My requests</h2>
        {requests?.map((r) => {
          const statusSentence = r.status.charAt(0).toUpperCase() + r.status.slice(1).toLowerCase();
          const isApproved = r.status === "APPROVED";
          const isPending = r.status === "PENDING";
          const isRejected = r.status === "REJECTED";

          return (
            <div
              key={r.id}
              style={{ backgroundColor: "var(--card)", borderColor: "var(--line)", color: "var(--ink)" }}
              className="rounded-[4px] border bg-[var(--card)] p-3.5 text-sm"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-[15px] font-[600] text-[var(--ink)]">{r.leaveType.name}</p>
                  <p className="text-[13px] text-[var(--muted)] mt-0.5">
                    {r.isHalfDay
                      ? `${formatDate(r.startDate)} · ${halfDayLabel(r.halfDaySlot)}`
                      : `${formatDate(r.startDate)} – ${formatDate(r.endDate)} · ${r.numberOfDays}d`}
                  </p>
                </div>
                <div className="text-right shrink-0">
                  <span
                    className={cn(
                      "inline-block px-2.5 py-0.5 text-xs font-semibold rounded-[2px]",
                      isApproved && "chip-ok",
                      isPending && "chip-warn",
                      isRejected && "chip-danger",
                      !isApproved && !isPending && !isRejected && "bg-[var(--soft)] text-[var(--muted)]"
                    )}
                  >
                    {statusSentence}
                  </span>
                  {(r as any).managerStatus === "APPROVED" && r.status === "PENDING" && (
                    <span className="block text-[10px] font-semibold text-[var(--ok)] mt-1">
                      ✓ Manager Approved (Waiting for HR)
                    </span>
                  )}
                  {(r as any).managerStatus === "PENDING" && (r as any).manager && (
                    <span className="block text-[10px] font-semibold text-[var(--warn)] mt-1">
                      • Waiting for Manager ({(r as any).manager.firstName})
                    </span>
                  )}
                </div>
              </div>
              {r.reason && (
                <p className="mt-2 pt-2 border-t border-[var(--line)]/60 text-[12px] text-[var(--ink)] whitespace-pre-wrap break-words">
                  <span className="text-[var(--muted)] font-medium">Reason: </span>
                  {r.reason}
                </p>
              )}
              {r.approverNote && (
                <p className="mt-1 text-[11px] text-[var(--muted)] italic whitespace-pre-wrap break-words">
                  Note: {r.approverNote}
                </p>
              )}
              {r.status === "PENDING" && (
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-2.5 border-[var(--line)] text-[var(--ink)] hover:bg-[var(--soft)]"
                  onClick={() => cancelMutation.mutate({ id: r.id })}
                >
                  Cancel
                </Button>
              )}
            </div>
          );
        })}
        {!requests?.length && (
          <p className="text-sm text-[var(--muted)]">No leave requests yet.</p>
        )}
      </div>
    </div>
  );
}
