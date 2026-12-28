"use client";

import { useEffect, useMemo, useState } from "react";
import { trpc } from "@/lib/trpc";
import { toast } from "@/lib/toast";
import { userFacingErrorMessage } from "@/lib/user-facing-error";
import { useBodyScrollLock } from "@/lib/useBodyScrollLock";
import {
  MONTHLY_REGULARISATION_LIMIT,
  REGULARISATION_REASONS,
  getISTDateString,
} from "@realty-smartz/shared";
import { AlertTriangle, Calendar, Clock, FileEdit, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Textarea } from "@/components/ui/textarea";

interface EmployeeRegularisationModalProps {
  open: boolean;
  onClose: () => void;
  initialDate?: string;
  initialStatus?: "PRESENT" | "HALF_DAY";
  initialCheckIn?: string;
  initialCheckOut?: string;
  onSuccess?: () => void;
}

export function EmployeeRegularisationModal({
  open,
  onClose,
  initialDate,
  initialStatus = "PRESENT",
  initialCheckIn = "10:00",
  initialCheckOut = "19:00",
  onSuccess,
}: EmployeeRegularisationModalProps) {
  const utils = trpc.useUtils();
  const todayIST = useMemo(() => getISTDateString(new Date()), []);
  const minDateIST = useMemo(() => {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() - 45);
    return d.toISOString().slice(0, 10);
  }, []);

  const [date, setDate] = useState(initialDate || todayIST);
  const [requestedStatus, setRequestedStatus] = useState<"PRESENT" | "HALF_DAY">(initialStatus);
  const [checkInTime, setCheckInTime] = useState(initialCheckIn);
  const [checkOutTime, setCheckOutTime] = useState(initialCheckOut);
  const [reasonCategory, setReasonCategory] = useState<string>("");
  const [remarks, setRemarks] = useState<string>("");
  const [error, setError] = useState<string>("");

  useEffect(() => {
    if (open) {
      setDate(initialDate || todayIST);
      setRequestedStatus(initialStatus);
      setCheckInTime(initialCheckIn);
      setCheckOutTime(initialCheckOut);
      setReasonCategory("");
      setRemarks("");
      setError("");
    }
  }, [open, initialDate, initialStatus, initialCheckIn, initialCheckOut, todayIST]);

  useBodyScrollLock(open);

  const [pickedYear, pickedMonth] = useMemo(() => {
    const [y, m] = (date || todayIST).split("-").map(Number);
    return [y || new Date().getFullYear(), m || new Date().getMonth() + 1];
  }, [date, todayIST]);

  const monthLabel = useMemo(() => {
    return new Date(Date.UTC(pickedYear, pickedMonth - 1, 1)).toLocaleDateString("en-US", {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    });
  }, [pickedYear, pickedMonth]);

  const { data: regData } = trpc.attendance.myRegularisations.useQuery(
    { year: pickedYear, month: pickedMonth },
    { enabled: open }
  );

  const quota = regData?.quota ?? {
    limit: MONTHLY_REGULARISATION_LIMIT,
    used: 0,
    remaining: MONTHLY_REGULARISATION_LIMIT,
    pendingCount: 0,
    approvedCount: 0,
  };

  const existingActiveForDate = useMemo(() => {
    return regData?.requests?.find(
      (r) => r.attendanceDate === date && (r.status === "PENDING" || r.status === "APPROVED")
    );
  }, [regData?.requests, date]);

  const requestMutation = trpc.attendance.requestRegularisation.useMutation({
    onSuccess: (data) => {
      toast("success", data.message || "Regularisation request submitted");
      void utils.attendance.myRegularisations.invalidate();
      void utils.attendance.myMonth.invalidate();
      void utils.attendance.pendingRegularisationCount.invalidate();
      void utils.employee.notifications.invalidate();
      onSuccess?.();
      onClose();
    },
    onError: (err) => {
      setError(userFacingErrorMessage(err));
    },
  });

  if (!open) return null;

  const handleStatusChange = (nextStatus: "PRESENT" | "HALF_DAY") => {
    setRequestedStatus(nextStatus);
    if (nextStatus === "PRESENT") {
      setCheckInTime("10:00");
      setCheckOutTime("19:00");
    } else {
      setCheckInTime("10:00");
      setCheckOutTime("14:30");
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError("");

    if (!date) {
      setError("Please select the attendance date.");
      return;
    }
    if (date > todayIST) {
      setError("Future dates cannot be regularised.");
      return;
    }
    if (existingActiveForDate) {
      setError(
        `A regularisation request for ${date} is already ${existingActiveForDate.status.toLowerCase()}.`
      );
      return;
    }
    if (quota.remaining <= 0) {
      setError(
        `Monthly limit reached (${quota.used}/${quota.limit}): You have no regularisations left for ${monthLabel}.`
      );
      return;
    }
    if (remarks.trim().length < 5) {
      setError("Remarks are mandatory (please enter at least 5 characters explaining the reason).");
      return;
    }

    requestMutation.mutate({
      date,
      requestedStatus,
      checkInTime,
      checkOutTime,
      reasonCategory: reasonCategory || null,
      remarks: remarks.trim(),
    });
  };

  const isBlocked = quota.remaining <= 0 || Boolean(existingActiveForDate);

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/60 backdrop-blur-xs p-3 sm:p-4 overflow-hidden select-none"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-md sm:max-w-lg max-h-[82dvh] sm:max-h-[88vh] min-w-0 flex flex-col rounded-xl bg-[var(--card)] text-[var(--ink)] shadow-2xl border border-[var(--line)] overflow-hidden animate-in fade-in zoom-in-95 duration-150 select-text"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="shrink-0 flex items-center justify-between gap-2 px-4 py-3 border-b border-[var(--line)] bg-[var(--soft)]/90">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#2B2FD1]/10 text-[#2B2FD1]">
              <FileEdit className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-[var(--ink)] leading-tight truncate">
                Apply Regularisation
              </h2>
              <p className="text-[11px] text-[var(--muted)] mt-0.5 truncate">
                Max {MONTHLY_REGULARISATION_LIMIT} requests per month · Remarks required
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded-lg p-1.5 text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)] transition-colors cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 min-h-0 flex flex-col overflow-hidden">
          <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden p-3.5 sm:p-4 space-y-3.5 overscroll-contain">
            {/* Monthly Quota Banner (Month-wise, no brackets) */}
            <div
              className={cn(
                "rounded-lg border p-3 space-y-2",
                quota.remaining > 0
                  ? "bg-indigo-50/70 border-indigo-200 text-indigo-950"
                  : "bg-rose-50 border-rose-200 text-rose-900"
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold truncate">{monthLabel}</span>
                <span
                  className={cn(
                    "text-[11px] font-bold px-2 py-0.5 rounded border shrink-0",
                    quota.remaining > 0
                      ? "bg-white text-[#2B2FD1] border-indigo-200"
                      : "bg-rose-100 text-rose-700 border-rose-200"
                  )}
                >
                  {quota.remaining} of {quota.limit} left
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                {Array.from({ length: quota.limit }).map((_, i) => (
                  <span
                    key={i}
                    className={cn(
                      "h-1.5 flex-1 rounded-full transition-colors",
                      i < quota.used
                        ? quota.remaining === 0
                          ? "bg-rose-600"
                          : "bg-indigo-600"
                        : "bg-white border border-indigo-300"
                    )}
                  />
                ))}
                <span className="text-[10px] font-semibold opacity-80 shrink-0 ml-1">
                  {quota.used}/{quota.limit} used
                </span>
              </div>
            </div>

            {error && (
              <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
                <span>{error}</span>
              </div>
            )}

            {existingActiveForDate && !error && (
              <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-xs font-semibold flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
                <span>
                  You already have a {existingActiveForDate.status.toLowerCase()} request for {date}.
                </span>
              </div>
            )}

            {/* Attendance Date + Status */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 min-w-0">
              <div className="min-w-0">
                <label className="block text-xs font-bold text-[var(--ink)] mb-1.5">
                  Attendance Date <span className="text-rose-500">*</span>
                </label>
                <div className="relative min-w-0">
                  <Calendar className="h-3.5 w-3.5 text-[var(--muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="date"
                    value={date}
                    min={minDateIST}
                    max={todayIST}
                    onChange={(e) => setDate(e.target.value)}
                    className="w-full min-w-0 max-w-full h-9 pl-9 pr-3 text-xs font-semibold rounded-lg border border-[var(--line)] bg-[var(--field)] text-[var(--ink)] focus:outline-none focus:border-[var(--accent)]"
                    required
                  />
                </div>
              </div>

              <div className="min-w-0">
                <label className="block text-xs font-bold text-[var(--ink)] mb-1.5">
                  Attendance Type <span className="text-rose-500">*</span>
                </label>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleStatusChange("PRESENT")}
                    className={cn(
                      "h-9 px-2 text-xs font-bold rounded-lg border transition-all cursor-pointer",
                      requestedStatus === "PRESENT"
                        ? "bg-[#2B2FD1] text-white border-[#2B2FD1]"
                        : "bg-[var(--field)] text-[var(--ink)] border-[var(--line)] hover:bg-[var(--hover)]"
                    )}
                  >
                    Full Day
                  </button>
                  <button
                    type="button"
                    onClick={() => handleStatusChange("HALF_DAY")}
                    className={cn(
                      "h-9 px-2 text-xs font-bold rounded-lg border transition-all cursor-pointer",
                      requestedStatus === "HALF_DAY"
                        ? "bg-amber-500 text-white border-amber-500"
                        : "bg-[var(--field)] text-[var(--ink)] border-[var(--line)] hover:bg-[var(--hover)]"
                    )}
                  >
                    Half Day
                  </button>
                </div>
              </div>
            </div>

            {/* Check-in / Check-out Timing */}
            <div className="grid grid-cols-2 gap-2.5 p-3 rounded-lg bg-[var(--field)] border border-[var(--line)] min-w-0">
              <div className="min-w-0">
                <label className="flex items-center gap-1 text-[11px] font-bold text-[var(--muted)] mb-1">
                  <Clock className="h-3 w-3 shrink-0" /> Check-In
                </label>
                <input
                  type="time"
                  value={checkInTime}
                  onChange={(e) => setCheckInTime(e.target.value)}
                  className="w-full min-w-0 max-w-full h-9 px-2 text-xs font-semibold rounded-lg border border-[var(--line)] bg-[var(--card)] text-[var(--ink)]"
                  required
                />
              </div>
              <div className="min-w-0">
                <label className="flex items-center gap-1 text-[11px] font-bold text-[var(--muted)] mb-1">
                  <Clock className="h-3 w-3 shrink-0" /> Check-Out
                </label>
                <input
                  type="time"
                  value={checkOutTime}
                  onChange={(e) => setCheckOutTime(e.target.value)}
                  className="w-full min-w-0 max-w-full h-9 px-2 text-xs font-semibold rounded-lg border border-[var(--line)] bg-[var(--card)] text-[var(--ink)]"
                  required
                />
              </div>
            </div>

            {/* Quick Reason Chips */}
            <div className="space-y-1.5 min-w-0">
              <label className="block text-xs font-bold text-[var(--ink)]">
                Reason Category
              </label>
              <div className="flex flex-wrap gap-1.5">
                {REGULARISATION_REASONS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setReasonCategory(preset === reasonCategory ? "" : preset)}
                    className={cn(
                      "text-[11px] font-medium px-2.5 py-1 rounded-md border transition-all cursor-pointer",
                      reasonCategory === preset
                        ? "bg-[#2B2FD1]/10 border-[#2B2FD1] text-[#2B2FD1] font-semibold"
                        : "bg-[var(--field)] border-[var(--line)] text-[var(--muted)] hover:text-[var(--ink)]"
                    )}
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>

            {/* Mandatory Remarks (blank textarea, no placeholder example text) */}
            <div className="space-y-1.5 min-w-0">
              <div className="flex items-center justify-between">
                <label className="block text-xs font-bold text-[var(--ink)]">
                  Remarks <span className="text-rose-500">*</span>
                </label>
                <span className="text-[10px] text-[var(--muted)]">
                  {remarks.trim().length}/500
                </span>
              </div>
              <Textarea
                rows={3}
                maxLength={500}
                placeholder=""
                value={remarks}
                onChange={(e) => setRemarks(e.target.value)}
                className="rounded-lg text-xs"
                required
              />
              <p className="text-[10px] text-[var(--muted)]">
                Mandatory (minimum 5 characters)
              </p>
            </div>
          </div>

          {/* Footer */}
          <div className="shrink-0 px-4 py-3 border-t border-[var(--line)] bg-[var(--soft)]/90 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={requestMutation.isPending}
              className="px-3.5 py-2 text-xs font-semibold text-[var(--ink)] hover:bg-[var(--hover)] rounded-lg border border-[var(--line)] transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={requestMutation.isPending || isBlocked}
              className="px-4 py-2 text-xs font-bold text-white bg-[#2B2FD1] hover:bg-[#2326b5] rounded-lg shadow-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              {requestMutation.isPending ? "Submitting..." : "Submit Request"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
