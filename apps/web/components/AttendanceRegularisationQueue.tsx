"use client";

import { useMemo, useState } from "react";
import { trpc } from "@/lib/trpc";
import { toast } from "@/lib/toast";
import { userFacingErrorMessage } from "@/lib/user-facing-error";
import { formatDateIST, formatTimeIST } from "@realty-smartz/shared";
import {
  Check,
  Clock,
  FileEdit,
  Search,
  X,
  CheckCircle2,
  AlertCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn, fullName } from "@/lib/utils";

type StatusTab = "PENDING" | "APPROVED" | "REJECTED" | "ALL";

export function AttendanceRegularisationQueue({
  onActionSuccess,
}: {
  onActionSuccess?: () => void;
}) {
  const utils = trpc.useUtils();
  const [statusTab, setStatusTab] = useState<StatusTab>("PENDING");
  const [searchQuery, setSearchQuery] = useState("");
  const [reviewerNotes, setReviewerNotes] = useState<Record<string, string>>({});
  const [overrideStatuses, setOverrideStatuses] = useState<
    Record<string, "PRESENT" | "HALF_DAY">
  >({});

  const { data: requests = [], isLoading, refetch } =
    trpc.attendance.listRegularisationRequests.useQuery(
      { status: statusTab },
      { staleTime: 15_000 }
    );

  const respondMutation = trpc.attendance.respondRegularisationRequest.useMutation({
    onSuccess: (res) => {
      toast("success", res.message || "Regularisation request updated");
      void utils.attendance.listRegularisationRequests.invalidate();
      void utils.attendance.pendingRegularisationCount.invalidate();
      void utils.attendance.team.invalidate();
      void utils.attendance.myMonth.invalidate();
      void utils.attendance.forEmployeeMonth.invalidate();
      void utils.employee.notifications.invalidate();
      onActionSuccess?.();
    },
    onError: (err) => {
      toast("error", userFacingErrorMessage(err));
    },
  });

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return requests;
    return requests.filter((r) => {
      const name = fullName(r.employee.firstName, r.employee.lastName).toLowerCase();
      return (
        name.includes(q) ||
        r.employee.employeeCode.toLowerCase().includes(q) ||
        r.attendanceDate.includes(q) ||
        r.remarks.toLowerCase().includes(q) ||
        (r.reasonCategory || "").toLowerCase().includes(q)
      );
    });
  }, [requests, searchQuery]);

  return (
    <div className="space-y-4">
      {/* Filter Toolbar */}
      <div className="rounded-xl border border-neutral-200/90 bg-white p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="inline-flex rounded-lg border border-neutral-200 p-1 bg-neutral-50 text-xs overflow-x-auto">
          {(["PENDING", "APPROVED", "REJECTED", "ALL"] as StatusTab[]).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setStatusTab(tab)}
              className={cn(
                "px-3 py-1.5 rounded-md font-semibold transition-colors whitespace-nowrap cursor-pointer",
                statusTab === tab
                  ? "bg-white text-neutral-900 shadow-2xs"
                  : "text-neutral-600 hover:text-neutral-900"
              )}
            >
              {tab === "PENDING"
                ? "Pending Review"
                : tab === "APPROVED"
                  ? "Approved"
                  : tab === "REJECTED"
                    ? "Rejected"
                    : "All Requests"}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 flex-1 sm:max-w-xs">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-neutral-400" />
            <Input
              placeholder="Search employee, date, or remarks..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pl-9 h-9 text-xs"
            />
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void refetch()}
            className="h-9 text-xs"
          >
            Refresh
          </Button>
        </div>
      </div>

      {/* Request Cards */}
      {isLoading ? (
        <div className="rounded-xl border border-neutral-200 bg-white p-10 text-center text-xs text-neutral-500">
          Loading regularisation requests...
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-neutral-200 bg-white p-10 text-center space-y-2">
          <CheckCircle2 className="h-9 w-9 text-emerald-500/70 mx-auto" />
          <p className="text-sm font-bold text-neutral-900">
            No {statusTab === "ALL" ? "" : statusTab.toLowerCase()} regularisation requests
          </p>
          <p className="text-xs text-neutral-500">
            Employee requests submitted with mandatory remarks will appear here for approval.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((req) => {
            const empName = fullName(req.employee.firstName, req.employee.lastName);
            const selectedStatus =
              overrideStatuses[req.id] ?? req.requestedStatus;
            const recorded = req.recordedLog;

            return (
              <div
                key={req.id}
                className="rounded-xl border border-neutral-200/90 bg-white p-4 shadow-2xs space-y-3"
              >
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-neutral-900">
                        {empName}
                      </span>
                      <span className="text-xs font-semibold text-neutral-500">
                        {req.employee.employeeCode}
                        {req.employee.department?.name
                          ? ` · ${req.employee.department.name}`
                          : ""}
                      </span>
                      <span
                        className={cn(
                          "text-[10px] font-bold px-2 py-0.5 rounded border",
                          req.monthlyQuotaUsed >= req.monthlyQuotaLimit
                            ? "bg-amber-50 text-amber-800 border-amber-200"
                            : "bg-indigo-50 text-indigo-700 border-indigo-200"
                        )}
                      >
                        Month Quota: {req.monthlyQuotaUsed}/{req.monthlyQuotaLimit}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-bold text-[#2B2FD1] bg-[#ECECFB] px-2 py-0.5 rounded">
                        Date: {formatDateIST(req.attendanceDate)} ({req.attendanceDate})
                      </span>
                      <span className="inline-flex items-center gap-1 font-semibold text-neutral-700 bg-neutral-100 px-2 py-0.5 rounded">
                        <Clock className="h-3 w-3 text-[#2B2FD1]" />
                        Requested: {req.requestedStatus === "HALF_DAY" ? "Half Day" : "Full Day"} ·{" "}
                        {req.requestedCheckIn || "10:00"} – {req.requestedCheckOut || "19:00"}
                      </span>
                      <span
                        className={cn(
                          "text-[10px] font-bold px-2 py-0.5 rounded border uppercase",
                          req.status === "APPROVED" &&
                            "bg-emerald-50 text-emerald-700 border-emerald-200",
                          req.status === "PENDING" &&
                            "bg-amber-50 text-amber-800 border-amber-200",
                          req.status === "REJECTED" &&
                            "bg-rose-50 text-rose-700 border-rose-200",
                          req.status === "CANCELLED" &&
                            "bg-neutral-100 text-neutral-600 border-neutral-200"
                        )}
                      >
                        {req.status}
                      </span>
                    </div>
                  </div>

                  {/* Recorded Attendance Snapshot */}
                  <div className="text-left sm:text-right text-[11px] bg-neutral-50 border border-neutral-200 rounded-lg px-3 py-2 shrink-0">
                    <span className="text-neutral-500 font-semibold block">
                      Existing Log on {req.attendanceDate}
                    </span>
                    {recorded ? (
                      <span className="font-bold text-neutral-900">
                        {recorded.status} ·{" "}
                        {recorded.checkInTime ? formatTimeIST(recorded.checkInTime) : "No In"} →{" "}
                        {recorded.checkOutTime ? formatTimeIST(recorded.checkOutTime) : "No Out"}
                      </span>
                    ) : (
                      <span className="font-bold text-rose-600 flex sm:justify-end items-center gap-1">
                        <AlertCircle className="h-3 w-3" />
                        No Punch Recorded (Absent)
                      </span>
                    )}
                  </div>
                </div>

                {/* Mandatory Employee Remarks */}
                <div className="rounded-lg bg-neutral-50 border border-neutral-200/80 p-3 space-y-1">
                  {req.reasonCategory && (
                    <p className="text-[11px] font-bold text-neutral-800 flex items-center gap-1.5">
                      <FileEdit className="h-3.5 w-3.5 text-[#2B2FD1]" />
                      <span>Category: {req.reasonCategory}</span>
                    </p>
                  )}
                  <p className="text-xs text-neutral-800">
                    <span className="font-bold">Employee Remarks:</span> {req.remarks}
                  </p>
                </div>

                {req.status === "PENDING" ? (
                  <div className="flex flex-col md:flex-row md:items-center gap-2.5 pt-1">
                    <select
                      value={selectedStatus}
                      onChange={(e) =>
                        setOverrideStatuses((prev) => ({
                          ...prev,
                          [req.id]: e.target.value as "PRESENT" | "HALF_DAY",
                        }))
                      }
                      className="h-9 rounded-lg border border-neutral-200 bg-white px-2.5 text-xs font-semibold text-neutral-800 md:w-44"
                      title="Approve as Full Day or Half Day"
                    >
                      <option value="PRESENT">Approve as Full Day</option>
                      <option value="HALF_DAY">Approve as Half Day</option>
                    </select>

                    <Input
                      placeholder="Optional reviewer note / remarks..."
                      value={reviewerNotes[req.id] ?? ""}
                      onChange={(e) =>
                        setReviewerNotes((prev) => ({ ...prev, [req.id]: e.target.value }))
                      }
                      className="h-9 text-xs flex-1"
                    />

                    <div className="flex items-center gap-2 shrink-0">
                      <Button
                        type="button"
                        size="sm"
                        disabled={respondMutation.isPending}
                        onClick={() =>
                          respondMutation.mutate({
                            id: req.id,
                            action: "APPROVE",
                            overrideStatus: selectedStatus,
                            reviewerNote: reviewerNotes[req.id] || null,
                          })
                        }
                        className="h-9 px-3.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold gap-1"
                      >
                        <Check className="h-3.5 w-3.5" />
                        <span>Approve</span>
                      </Button>

                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={respondMutation.isPending}
                        onClick={() =>
                          respondMutation.mutate({
                            id: req.id,
                            action: "REJECT",
                            reviewerNote: reviewerNotes[req.id] || null,
                          })
                        }
                        className="h-9 px-3.5 border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 text-xs font-bold gap-1"
                      >
                        <X className="h-3.5 w-3.5" />
                        <span>Reject</span>
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="text-[11px] text-neutral-500 flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-neutral-100">
                    <span>
                      {req.reviewedByName
                        ? `${req.status === "APPROVED" ? "Approved" : "Reviewed"} by ${req.reviewedByName}`
                        : `Status: ${req.status}`}
                      {req.reviewerNote ? ` · Note: "${req.reviewerNote}"` : ""}
                    </span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
