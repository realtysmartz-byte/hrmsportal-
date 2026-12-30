"use client";

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { trpc } from "@/lib/trpc";
import { toast } from "@/lib/toast";
import { userFacingErrorMessage } from "@/lib/user-facing-error";
import { useBodyScrollLock } from "@/lib/useBodyScrollLock";
import {
  MONTHLY_REGULARISATION_LIMIT,
  REGULARISATION_REASONS,
  getISTDateString,
} from "@realty-smartz/shared";
import { AlertTriangle, FileEdit, X } from "lucide-react";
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
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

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

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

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

  if (!open || !mounted) return null;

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
      setError("Remarks are mandatory (minimum 5 characters).");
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

  const modalContent = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Apply Regularisation"
      className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-4 overflow-hidden select-none"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-[350px] sm:max-w-[420px] max-h-[80dvh] min-w-0 flex flex-col rounded-xl bg-[var(--card)] text-[var(--ink)] shadow-2xl border border-[var(--line)] overflow-hidden animate-in fade-in zoom-in-95 duration-150 select-text"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Compact Header */}
        <div className="shrink-0 flex items-center justify-between gap-2 px-3.5 py-2.5 border-b border-[var(--line)] bg-[var(--soft)]">
          <div className="flex items-center gap-2 min-w-0">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#2B2FD1]/10 text-[#2B2FD1]">
              <FileEdit className="h-3.5 w-3.5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-[13px] font-bold text-[var(--ink)] leading-tight truncate">
                Apply Regularisation
              </h2>
              <p className="text-[10px] text-[var(--muted)] truncate">
                Max {MONTHLY_REGULARISATION_LIMIT} per month · Remarks required
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="shrink-0 rounded-lg p-1 text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)] transition-colors cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 min-h-0 flex flex-col overflow-hidden">
          <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-3.5 py-3 space-y-2.5 overscroll-contain">
            {/* Compact Month Quota Strip */}
            <div
              className={cn(
                "rounded-lg border px-2.5 py-2 flex items-center justify-between gap-2",
                quota.remaining > 0
                  ? "bg-indigo-50/70 border-indigo-200 text-indigo-950"
                  : "bg-rose-50 border-rose-200 text-rose-900"
              )}
            >
              <span className="text-[11px] font-bold truncate">{monthLabel}</span>
              <div className="flex items-center gap-1.5 shrink-0">
                <div className="flex items-center gap-1">
                  {Array.from({ length: quota.limit }).map((_, i) => (
                    <span
                      key={i}
                      className={cn(
                        "h-1.5 w-4 rounded-full",
                        i < quota.used
                          ? quota.remaining === 0
                            ? "bg-rose-600"
                            : "bg-indigo-600"
                          : "bg-white border border-indigo-300"
                      )}
                    />
                  ))}
                </div>
                <span
                  className={cn(
                    "text-[10px] font-bold px-1.5 py-0.5 rounded border",
                    quota.remaining > 0
                      ? "bg-white text-[#2B2FD1] border-indigo-200"
                      : "bg-rose-100 text-rose-700 border-rose-200"
                  )}
                >
                  {quota.remaining}/{quota.limit} left
                </span>
              </div>
            </div>

            {error && (
              <div className="p-2 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-[11px] font-semibold flex items-center gap-1.5">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-600" />
                <span>{error}</span>
              </div>
            )}

            {existingActiveForDate && !error && (
              <div className="p-2 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-semibold flex items-center gap-1.5">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                <span>
                  Already {existingActiveForDate.status.toLowerCase()} for {date}.
                </span>
              </div>
            )}

            {/* Date & Attendance Type */}
            <div className="grid grid-cols-2 gap-2 min-w-0">
              <div className="min-w-0 overflow-hidden">
                <label className="block text-[11px] font-bold text-[var(--ink)] mb-1">
                  Date <span className="text-rose-500">*</span>
                </label>
                <input
                  type="date"
                  value={date}
                  min={minDateIST}
                  max={todayIST}
                  onChange={(e) => setDate(e.target.value)}
                  style={{ WebkitAppearance: "none", minWidth: 0, maxWidth: "100%" }}
                  className="block w-full min-w-0 max-w-full box-border h-8 px-2 text-[11px] font-semibold rounded-md border border-[var(--line)] bg-[var(--field)] text-[var(--ink)] focus:outline-none focus:border-[var(--accent)] appearance-none"
                  required
                />
              </div>

              <div className="min-w-0">
                <label className="block text-[11px] font-bold text-[var(--ink)] mb-1">
                  Type <span className="text-rose-500">*</span>
                </label>
                <div className="grid grid-cols-2 gap-1">
                  <button
                    type="button"
                    onClick={() => handleStatusChange("PRESENT")}
                    className={cn(
                      "h-8 px-1.5 text-[11px] font-bold rounded-md border transition-all cursor-pointer truncate",
                      requestedStatus === "PRESENT"
                        ? "bg-[#2B2FD1] text-white border-[#2B2FD1]"
                        : "bg-[var(--field)] text-[var(--ink)] border-[var(--line)]"
                    )}
                  >
                    Full Day
                  </button>
                  <button
                    type="button"
                    onClick={() => handleStatusChange("HALF_DAY")}
                    className={cn(
                      "h-8 px-1.5 text-[11px] font-bold rounded-md border transition-all cursor-pointer truncate",
                      requestedStatus === "HALF_DAY"
                        ? "bg-amber-500 text-white border-amber-500"
                        : "bg-[var(--field)] text-[var(--ink)] border-[var(--line)]"
                    )}
                  >
                    Half Day
                  </button>
                </div>
              </div>
            </div>

            {/* Check-In & Check-Out Time */}
            <div className="grid grid-cols-2 gap-2 min-w-0">
              <div className="min-w-0 overflow-hidden">
                <label className="block text-[11px] font-bold text-[var(--ink)] mb-1">
                  Check-In
                </label>
                <input
                  type="time"
                  value={checkInTime}
                  onChange={(e) => setCheckInTime(e.target.value)}
                  style={{ WebkitAppearance: "none", minWidth: 0, maxWidth: "100%" }}
                  className="block w-full min-w-0 max-w-full box-border h-8 px-2 text-[11px] font-semibold rounded-md border border-[var(--line)] bg-[var(--field)] text-[var(--ink)] focus:outline-none focus:border-[var(--accent)] appearance-none"
                  required
                />
              </div>
              <div className="min-w-0 overflow-hidden">
                <label className="block text-[11px] font-bold text-[var(--ink)] mb-1">
                  Check-Out
                </label>
                <input
                  type="time"
                  value={checkOutTime}
                  onChange={(e) => setCheckOutTime(e.target.value)}
                  style={{ WebkitAppearance: "none", minWidth: 0, maxWidth: "100%" }}
                  className="block w-full min-w-0 max-w-full box-border h-8 px-2 text-[11px] font-semibold rounded-md border border-[var(--line)] bg-[var(--field)] text-[var(--ink)] focus:outline-none focus:border-[var(--accent)] appearance-none"
                  required
                />
              </div>
            </div>

            {/* Reason Category Dropdown */}
            <div className="min-w-0">
              <label className="block text-[11px] font-bold text-[var(--ink)] mb-1">
                Reason
              </label>
              <select
                value={reasonCategory}
                onChange={(e) => setReasonCategory(e.target.value)}
                className="w-full h-8 px-2 text-[11px] font-semibold rounded-md border border-[var(--line)] bg-[var(--field)] text-[var(--ink)] focus:outline-none focus:border-[var(--accent)]"
              >
                <option value="">Select reason (optional)</option>
                {REGULARISATION_REASONS.map((preset) => (
                  <option key={preset} value={preset}>
                    {preset}
                  </option>
                ))}
              </select>
            </div>

            {/* Mandatory Remarks (completely blank) */}
            <div className="min-w-0 space-y-1">
              <div className="flex items-center justify-between">
                <label className="block text-[11px] font-bold text-[var(--ink)]">
                  Remarks <span className="text-rose-500">*</span>
                </label>
                <span className="text-[10px] text-[var(--muted)]">
                  {remarks.trim().length}/500
                </span>
              </div>
              <Textarea
                rows={2}
                maxLength={500}
                placeholder=""
                value={remarks}
                onChange={(e) => setRemarks(e.target.value)}
                className="min-h-[60px] rounded-md text-xs py-1.5 px-2.5"
                required
              />
            </div>
          </div>

          {/* Compact Footer */}
          <div className="shrink-0 px-3.5 py-2.5 border-t border-[var(--line)] bg-[var(--soft)] flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={requestMutation.isPending}
              className="px-3 py-1.5 text-xs font-semibold text-[var(--ink)] hover:bg-[var(--hover)] rounded-md border border-[var(--line)] transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={requestMutation.isPending || isBlocked}
              className="px-4 py-1.5 text-xs font-bold text-white bg-[#2B2FD1] hover:bg-[#2326b5] rounded-md shadow-xs transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              {requestMutation.isPending ? "Submitting..." : "Submit"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );

  return createPortal(modalContent, document.body);
}
