"use client";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatCurrency, formatDate } from "@/lib/utils";
import { Check, FileCheck2 } from "lucide-react";

export function normalizeMetricTitle(label?: string | null): string {
  return String(label || "")
    .trim()
    .toLowerCase()
    .replace(/^team\s+/i, "")
    .replace(/\s*-\s*update$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function doesActivityMatchMetricItem(act: any, item: any): boolean {
  if (!act || !item) return true;
  if (act.targetItemId && item.id && act.targetItemId === item.id) return true;

  const targetTitle = normalizeMetricTitle(item.title);
  const actTitle = normalizeMetricTitle(act.targetItem?.title || act.title);

  // When both carry an explicit deliverable title, match dynamically by normalized title
  // so logs from one deliverable never leak into another.
  if (targetTitle && actTitle) {
    return actTitle === targetTitle;
  }

  const itemUnit = String(item.unit || "").trim().toUpperCase();
  const actUnit = String(act.targetItem?.unit || "").trim().toUpperCase();
  if (itemUnit && actUnit && itemUnit !== "INR" && itemUnit !== "UNITS" && itemUnit === actUnit) {
    return true;
  }

  if (itemUnit === "INR" && Number(act.revenueAmount || 0) > 0) {
    return true;
  }

  return false;
}

export interface EditingActivityState {
  id: string;
  title: string;
  quantity: string;
  revenueAmount: string;
  projectName: string;
  clientName: string;
  notes: string;
}

interface AdminSubmittedWorkLogsCardProps {
  activeEmployeeTarget: any;
  selectedMetricItemId: string;
  onSelectMetricItemId: (id: string) => void;
  activitySourceFilter: "ALL" | "SELF" | "TEAM";
  onChangeSourceFilter: (src: "ALL" | "SELF" | "TEAM") => void;
  activityStatusFilter: "ALL" | "PENDING" | "APPROVED" | "REJECTED";
  onChangeStatusFilter: (st: "ALL" | "PENDING" | "APPROVED" | "REJECTED") => void;
  activityLogSearch: string;
  onChangeLogSearch: (q: string) => void;
  editingActivity: EditingActivityState | null;
  onSetEditingActivity: (val: EditingActivityState | null) => void;
  onVerifyActivity: (activityId: string, action: "APPROVE" | "REJECT") => void;
  onBulkApprovePending: (activityIds: string[]) => void;
  onUpdateActivity: (val: EditingActivityState) => void;
  onDeleteActivity: (activityId: string) => void;
  verifyPending: boolean;
  bulkPending: boolean;
  updatePending: boolean;
  deletePending: boolean;
  processingActivityIds?: Set<string>;
  targetLocked?: boolean;
}

export function AdminSubmittedWorkLogsCard({
  activeEmployeeTarget,
  selectedMetricItemId,
  onSelectMetricItemId,
  activitySourceFilter,
  onChangeSourceFilter,
  activityStatusFilter,
  onChangeStatusFilter,
  activityLogSearch,
  onChangeLogSearch,
  editingActivity,
  onSetEditingActivity,
  onVerifyActivity,
  onBulkApprovePending,
  onUpdateActivity,
  onDeleteActivity,
  verifyPending,
  bulkPending,
  updatePending,
  deletePending,
  processingActivityIds,
  targetLocked = false,
}: AdminSubmittedWorkLogsCardProps) {
  const ownActs = (activeEmployeeTarget.activities || []).map((a: any) => ({
    ...a,
    _isTeamSynced: false,
  }));
  const teamActsRaw = ((activeEmployeeTarget as any).teamActivities || []).map((a: any) => ({
    ...a,
    _isTeamSynced: true,
  }));

  const mergedMap = new Map<string, any>();
  for (const a of ownActs) {
    mergedMap.set(a.id, a);
  }
  for (const a of teamActsRaw) {
    if (!mergedMap.has(a.id)) mergedMap.set(a.id, a);
  }
  const allCombinedActs = Array.from(mergedMap.values()).sort((a, b) => {
    const tA = new Date(a.activityDate || a.createdAt || 0).getTime();
    const tB = new Date(b.activityDate || b.createdAt || 0).getTime();
    return tB - tA;
  });

  const metricPills: Array<{ id: string; title: string; unit?: string }> = [];
  const seenMetricTitles = new Set<string>();
  for (const it of activeEmployeeTarget.items || []) {
    const norm = normalizeMetricTitle(it.title);
    if (norm) seenMetricTitles.add(norm);
    metricPills.push({ id: it.id, title: it.title, unit: it.unit });
  }
  for (const act of allCombinedActs) {
    const rawLabel = String(act.targetItem?.title || act.title || "")
      .replace(/\s*-\s*Update$/i, "")
      .trim();
    const norm = normalizeMetricTitle(rawLabel);
    if (norm && !seenMetricTitles.has(norm)) {
      seenMetricTitles.add(norm);
      metricPills.push({
        id: `extra:${norm}`,
        title: rawLabel,
        unit: act.targetItem?.unit || undefined,
      });
    }
  }

  const selectedMetricItem = metricPills.find(
    (it) => it.id === selectedMetricItemId
  );

  const visibleActivities = allCombinedActs.filter((act: any) => {
    if (activitySourceFilter === "SELF" && act._isTeamSynced) return false;
    if (activitySourceFilter === "TEAM" && !act._isTeamSynced) return false;
    if (activityStatusFilter !== "ALL" && act.status !== activityStatusFilter) return false;
    if (selectedMetricItem && !doesActivityMatchMetricItem(act, selectedMetricItem)) return false;
    if (activityLogSearch.trim()) {
      const q = activityLogSearch.trim().toLowerCase();
      const hay = `${act.targetItem?.title || ""} ${act.title || ""} ${act.employee?.firstName || ""} ${act.employee?.lastName || ""} ${act.employee?.employeeCode || ""} ${act.projectName || ""} ${act.clientName || ""} ${act.notes || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const empPendingIds = visibleActivities
    .filter((a: any) => a.status === "PENDING")
    .map((a: any) => a.id);

  return (
    <Card
      id="admin-submitted-work-logs"
      className="rounded-2xl border-neutral-200/80 bg-white shadow-xs overflow-hidden scroll-mt-20"
    >
      <div className="p-4 sm:p-5 border-b border-neutral-100 space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <div className="h-8 w-8 rounded-xl bg-sky-50 flex items-center justify-center text-[#0284C7]">
              <FileCheck2 className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-neutral-900">
                Submitted Work &amp; Activity Logs ({visibleActivities.length}
                {visibleActivities.length !== allCombinedActs.length
                  ? ` of ${allCombinedActs.length}`
                  : ""}
                )
              </h3>
              <p className="text-[11px] text-neutral-500">
                {teamActsRaw.length > 0
                  ? `Own (${ownActs.length}) + Team Synced (${teamActsRaw.length}) entries for ${activeEmployeeTarget.employee?.firstName} • Click any metric above or pill below to filter`
                  : `Everything ${activeEmployeeTarget.employee?.firstName} submitted • Approve, Edit, or Delete entries anytime`}
              </p>
            </div>
          </div>
          {empPendingIds.length > 0 && (
            <Button
              type="button"
              size="sm"
              disabled={bulkPending}
              onClick={() => onBulkApprovePending(empPendingIds)}
              className="bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold h-8 px-3 gap-1.5"
            >
              <Check className="h-3.5 w-3.5" />
              Approve All Pending ({empPendingIds.length})
            </Button>
          )}
        </div>

        {/* Dynamic Metric Click-Filter Chips (Own + Team Deliverables) */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => onSelectMetricItemId("")}
            className={`px-2.5 py-1 rounded-full text-[11px] font-bold border transition-colors ${
              !selectedMetricItemId
                ? "bg-indigo-600 text-white border-indigo-600"
                : "bg-neutral-50 text-neutral-700 border-neutral-200 hover:bg-neutral-100"
            }`}
          >
            All Metrics ({allCombinedActs.length})
          </button>
          {metricPills.map((it) => {
            const matchingActs = allCombinedActs.filter((act: any) =>
              doesActivityMatchMetricItem(act, it)
            );
            const countForItem = matchingActs.length;
            const totalQty = matchingActs.reduce(
              (s: number, a: any) => s + Number(a.quantity || 0),
              0
            );
            const isInr = String(it.unit || "").trim().toUpperCase() === "INR";
            const totalRev = matchingActs.reduce(
              (s: number, a: any) => s + Number(a.revenueAmount || 0),
              0
            );
            const countDisplay =
              countForItem === 0
                ? "0"
                : isInr && totalRev > 0
                  ? `${countForItem} · ${formatCurrency(totalRev)}`
                  : Math.abs(totalQty - countForItem) > 0.01
                    ? `${countForItem} logs · ${Math.round(totalQty * 100) / 100} qty`
                    : `${countForItem}`;
            const isActive = selectedMetricItemId === it.id;
            return (
              <button
                key={it.id}
                type="button"
                onClick={() => onSelectMetricItemId(isActive ? "" : it.id)}
                className={`px-2.5 py-1 rounded-full text-[11px] font-bold border transition-colors ${
                  isActive
                    ? "bg-indigo-600 text-white border-indigo-600"
                    : "bg-indigo-50/60 text-indigo-800 border-indigo-200 hover:bg-indigo-100"
                }`}
              >
                {it.title} ({countDisplay})
              </button>
            );
          })}
        </div>

        {/* Source (Self/Team), Status, and Log Search */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {teamActsRaw.length > 0 && (
              <div className="inline-flex rounded-lg border border-neutral-200 bg-neutral-50 p-0.5 mr-1">
                {(["ALL", "SELF", "TEAM"] as const).map((src) => (
                  <button
                    key={src}
                    type="button"
                    onClick={() => onChangeSourceFilter(src)}
                    className={`px-2 py-0.5 rounded-md text-[11px] font-bold transition-colors ${
                      activitySourceFilter === src
                        ? "bg-white text-indigo-700 shadow-2xs"
                        : "text-neutral-600 hover:text-neutral-900"
                    }`}
                  >
                    {src === "ALL"
                      ? `All (${allCombinedActs.length})`
                      : src === "SELF"
                        ? `Own (${ownActs.length})`
                        : `Team (${teamActsRaw.length})`}
                  </button>
                ))}
              </div>
            )}
            {(["ALL", "PENDING", "APPROVED", "REJECTED"] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => onChangeStatusFilter(st)}
                className={`px-2 py-0.5 rounded-md text-[11px] font-semibold border transition-colors ${
                  activityStatusFilter === st
                    ? "bg-sky-600 text-white border-sky-600"
                    : "bg-white text-neutral-600 border-neutral-200 hover:bg-neutral-50"
                }`}
              >
                {st === "ALL" ? "Any Status" : st}
              </button>
            ))}
          </div>
          <input
            type="text"
            value={activityLogSearch}
            onChange={(e) => onChangeLogSearch(e.target.value)}
            placeholder="Filter logs by staff, project, client, note..."
            className="h-8 w-full sm:w-64 rounded-lg border border-neutral-200 bg-neutral-50 px-2.5 text-xs text-neutral-800 outline-none focus:border-indigo-500 focus:bg-white"
          />
        </div>
      </div>

      {visibleActivities.length === 0 ? (
        <div className="p-8 text-center text-xs text-neutral-400">
          {allCombinedActs.length === 0
            ? `No work entries have been submitted by ${activeEmployeeTarget.employee?.firstName} for this target yet.`
            : "No activity entries match the selected metric or filter."}
        </div>
      ) : (
        <div className="divide-y divide-neutral-100">
          {visibleActivities.map((act: any) => {
            const linkedItem = (activeEmployeeTarget.items || []).find(
              (it: any) => it.id === act.targetItemId
            );
            const effectiveUnit = act.targetItem?.unit || linkedItem?.unit || "units";
            const effectiveTitle =
              act.targetItem?.title ||
              linkedItem?.title ||
              act.title ||
              act.activityType?.replace(/_/g, " ");
            const isEditingThis = editingActivity?.id === act.id;
            const statusBadge =
              act.status === "APPROVED"
                ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                : act.status === "REJECTED"
                  ? "bg-rose-50 text-rose-700 border-rose-200"
                  : "bg-amber-50 text-amber-700 border-amber-200";
            const qtyText =
              effectiveUnit === "INR"
                ? formatCurrency(act.revenueAmount || act.quantity || 0)
                : `${act.quantity ?? 1} ${effectiveUnit}`;

            return (
              <div key={act.id} className="p-4 space-y-2.5 hover:bg-neutral-50/50 transition-colors">
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div className="space-y-1.5 min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs sm:text-sm font-bold text-neutral-900">
                        {effectiveTitle}
                      </span>
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${statusBadge}`}>
                        {act.status}
                      </span>
                      <span className="px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-700 text-[11px] font-bold">
                        {qtyText}
                      </span>
                      {act._isTeamSynced && act.employee && (
                        <span className="px-2 py-0.5 rounded-md bg-violet-50 text-violet-700 border border-violet-200 text-[10px] font-bold">
                          Team: {act.employee.firstName} {act.employee.lastName} (
                          {act.employee.employeeCode})
                        </span>
                      )}
                      {Number(act.revenueAmount || 0) > 0 && effectiveUnit !== "INR" && (
                        <span className="px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 text-[11px] font-bold">
                          {formatCurrency(act.revenueAmount)}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-neutral-600">
                      <span>
                        Date: <strong className="text-neutral-800">{formatDate(act.activityDate)}</strong>
                      </span>
                      {act.projectName && (
                        <span>
                          Project: <strong className="text-neutral-800">{act.projectName}</strong>
                        </span>
                      )}
                      {act.clientName && (
                        <span>
                          Client: <strong className="text-neutral-800">{act.clientName}</strong>
                        </span>
                      )}
                      {(act.clientPhone || act.unitNumber) && (
                        <span>
                          Contact/Unit:{" "}
                          <strong className="text-neutral-800">
                            {act.clientPhone || act.unitNumber}
                          </strong>
                        </span>
                      )}
                      {act.proofUrl && (
                        <a
                          href={act.proofUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-[#0284C7] font-bold hover:underline"
                        >
                          View Proof ↗
                        </a>
                      )}
                    </div>

                    {act.notes && (
                      <p className="text-[11px] text-neutral-500 bg-neutral-50 rounded-lg px-2.5 py-1.5 border border-neutral-100 break-words">
                        <strong className="text-neutral-700">Notes:</strong> {act.notes}
                      </p>
                    )}

                    {act.status === "REJECTED" && act.rejectionReason && (
                      <p className="text-[11px] font-semibold text-rose-700 bg-rose-50 rounded-lg px-2.5 py-1.5 border border-rose-200 break-words">
                        Rejection Reason: {act.rejectionReason}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                    {(() => {
                      const isRowBusy = targetLocked || Boolean(processingActivityIds?.has(act.id));
                      return (
                        <>
                          {act.status === "PENDING" && (
                            <>
                              <Button
                                type="button"
                                size="sm"
                                disabled={isRowBusy || verifyPending}
                                onClick={() => onVerifyActivity(act.id, "APPROVE")}
                                className="bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[11px] font-bold h-7 px-2.5 gap-1 disabled:opacity-50"
                              >
                                <Check className="h-3 w-3" />
                                {isRowBusy ? "..." : "Approve"}
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={isRowBusy || verifyPending}
                                onClick={() => onVerifyActivity(act.id, "REJECT")}
                                className="text-rose-600 hover:bg-rose-50 border-rose-200 rounded-lg text-[11px] font-bold h-7 px-2.5 disabled:opacity-50"
                              >
                                Reject
                              </Button>
                            </>
                          )}
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={isRowBusy}
                            onClick={() =>
                              onSetEditingActivity(
                                isEditingThis
                                  ? null
                                  : {
                                      id: act.id,
                                      title: act.title || linkedItem?.title || "",
                                      quantity: String(act.quantity ?? 1),
                                      revenueAmount: String(act.revenueAmount ?? 0),
                                      projectName: act.projectName || "",
                                      clientName: act.clientName || "",
                                      notes: act.notes || "",
                                    }
                              )
                            }
                            className="rounded-lg text-[11px] font-semibold h-7 px-2.5 disabled:opacity-50"
                          >
                            Edit
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={isRowBusy || deletePending}
                            onClick={() => {
                              if (
                                window.confirm(
                                  "Delete this submission? Approved progress will update automatically."
                                )
                              ) {
                                onDeleteActivity(act.id);
                              }
                            }}
                            className="text-rose-600 hover:bg-rose-50 border-rose-200 rounded-lg text-[11px] font-semibold h-7 px-2.5 disabled:opacity-50"
                          >
                            {isRowBusy ? "Deleting..." : "Delete"}
                          </Button>
                        </>
                      );
                    })()}
                  </div>
                </div>

                {isEditingThis && editingActivity && (
                  <div className="p-3 rounded-xl bg-sky-50/70 border border-sky-200 space-y-2 text-xs">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <div>
                        <Label className="text-[11px] font-bold">Title</Label>
                        <Input
                          value={editingActivity.title}
                          onChange={(e) =>
                            onSetEditingActivity({ ...editingActivity, title: e.target.value })
                          }
                          className="h-8 bg-white text-xs"
                        />
                      </div>
                      <div>
                        <Label className="text-[11px] font-bold">Quantity</Label>
                        <Input
                          type="number"
                          step="0.01"
                          value={editingActivity.quantity}
                          onChange={(e) =>
                            onSetEditingActivity({ ...editingActivity, quantity: e.target.value })
                          }
                          className="h-8 bg-white text-xs"
                        />
                      </div>
                      <div>
                        <Label className="text-[11px] font-bold">Revenue (INR)</Label>
                        <Input
                          type="number"
                          step="1"
                          value={editingActivity.revenueAmount}
                          onChange={(e) =>
                            onSetEditingActivity({
                              ...editingActivity,
                              revenueAmount: e.target.value,
                            })
                          }
                          className="h-8 bg-white text-xs"
                        />
                      </div>
                      <div>
                        <Label className="text-[11px] font-bold">Project</Label>
                        <Input
                          value={editingActivity.projectName}
                          onChange={(e) =>
                            onSetEditingActivity({
                              ...editingActivity,
                              projectName: e.target.value,
                            })
                          }
                          className="h-8 bg-white text-xs"
                        />
                      </div>
                      <div>
                        <Label className="text-[11px] font-bold">Client</Label>
                        <Input
                          value={editingActivity.clientName}
                          onChange={(e) =>
                            onSetEditingActivity({ ...editingActivity, clientName: e.target.value })
                          }
                          className="h-8 bg-white text-xs"
                        />
                      </div>
                      <div>
                        <Label className="text-[11px] font-bold">Notes</Label>
                        <Input
                          value={editingActivity.notes}
                          onChange={(e) =>
                            onSetEditingActivity({ ...editingActivity, notes: e.target.value })
                          }
                          className="h-8 bg-white text-xs"
                        />
                      </div>
                    </div>
                    <div className="flex justify-end gap-2">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => onSetEditingActivity(null)}
                        className="h-7 text-xs"
                      >
                        Cancel
                      </Button>
                      <Button
                        size="sm"
                        disabled={updatePending}
                        onClick={() => onUpdateActivity(editingActivity)}
                        className="bg-[#0284C7] hover:bg-[#0369A1] text-white h-7 text-xs font-bold rounded-lg"
                      >
                        Save Changes
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}
