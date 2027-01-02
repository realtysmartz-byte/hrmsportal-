"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { trpc } from "@/lib/trpc";
import { useBodyScrollLock } from "@/lib/useBodyScrollLock";
import { userFacingErrorMessage } from "@/lib/user-facing-error";
import { TARGET_COMPANIES, type TargetCompany } from "@realty-smartz/shared";
import { Button } from "@/components/ui/button";
import {
  Upload,
  Download,
  FileSpreadsheet,
  X,
  CheckCircle2,
  AlertTriangle,
  Loader2,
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

type ParsedDeliverableItem = {
  title: string;
  category: string;
  targetValue: number;
  unit: string;
  weightPercent?: number;
  notes?: string | null;
};

type GroupedTargetSheet = {
  key: string;
  employeeIdentifier: string;
  matchedEmployee: {
    id: string;
    name: string;
    employeeCode?: string | null;
    department?: string | null;
  } | null;
  companyName?: TargetCompany;
  title?: string;
  periodType: "WEEKLY" | "MONTHLY" | "QUARTERLY" | "YEARLY";
  month: number | null;
  year: number;
  incentiveAmount: number;
  notes?: string | null;
  items: ParsedDeliverableItem[];
};

interface TargetSheetUploadModalProps {
  open: boolean;
  onClose: () => void;
  defaultYear: number;
  defaultMonth: number;
  currentTargets?: any[];
  employees: Array<{
    id: string;
    firstName: string;
    lastName: string;
    email?: string | null;
    employeeCode?: string | null;
    companyName?: string | null;
    department?: { name?: string | null } | null;
    designation?: { title?: string | null } | null;
  }>;
  onSuccess?: () => void;
}

export async function exportCurrentTargetsWorkbook(args: {
  year: number;
  month: number;
  targets: any[];
  employees?: Array<{
    id: string;
    firstName: string;
    lastName: string;
    employeeCode?: string | null;
    companyName?: string | null;
    department?: { name?: string | null } | null;
    designation?: { title?: string | null } | null;
  }>;
}) {
  const XLSX = await import("xlsx");
  const rows: Array<Record<string, string | number>> = [];
  const assignedEmpIds = new Set<string>();
  const seenSheetKeys = new Set<string>();

  for (const t of args.targets ?? []) {
    const empCode = t.employee?.employeeCode || "";
    const empName = `${t.employee?.firstName || ""} ${t.employee?.lastName || ""}`.trim();
    const company = t.companyName || t.employee?.companyName || "Realty Smartz";
    const department = t.employee?.department?.name || "";
    const designation = t.employee?.designation?.title || "";
    const rowYear = typeof t.year === "number" ? t.year : args.year;
    const rowMonth = typeof t.month === "number" ? t.month : args.month;
    const periodType = t.periodType || "MONTHLY";

    const sheetKey = `${t?.employeeId || empCode || empName}::${periodType}::${rowYear}::${rowMonth}`;
    if (seenSheetKeys.has(sheetKey)) continue;
    seenSheetKeys.add(sheetKey);

    if (t?.employeeId) assignedEmpIds.add(t.employeeId);
    const incentive = Number(t.incentiveAmount || 0);
    const rawItems = (t.items || []) as any[];
    const seenItemKeys = new Set<string>();
    const items = rawItems.filter((it) => {
      const k = `${String(it?.title || "").trim().toLowerCase()}::${String(it?.unit || "Units").trim().toLowerCase()}`;
      if (!it?.title || seenItemKeys.has(k)) return false;
      seenItemKeys.add(k);
      return true;
    });

    if (items.length > 0) {
      items.forEach((it, idx) => {
        rows.push({
          "Employee Code": empCode,
          "Employee Name": empName,
          Company: company,
          Department: department,
          Designation: designation,
          Year: rowYear,
          Month: rowMonth,
          "Period Type": periodType,
          "Metric / Deliverable": it.title || "",
          Category: it.category || "SALES",
          Unit: it.unit || "Units",
          Target: Number(it.targetValue ?? 0),
          Achieved: Number(it.achievedValue ?? 0),
          "Weight %": Number(it.weightPercent ?? 0),
          "Incentive Amount": idx === 0 ? incentive : 0,
          Notes: it.notes || (idx === 0 ? t.notes || "" : ""),
        });
      });
    } else {
      rows.push({
        "Employee Code": empCode,
        "Employee Name": empName,
        Company: company,
        Department: department,
        Designation: designation,
        Year: rowYear,
        Month: rowMonth,
        "Period Type": periodType,
        "Metric / Deliverable": "Booked Deal Revenue Target",
        Category: "SALES",
        Unit: "INR",
        Target: Number(t.targetRevenue ?? 0),
        Achieved: Number(t.currentRevenue ?? 0),
        "Weight %": 90,
        "Incentive Amount": incentive,
        Notes: t.notes || "",
      });
    }
  }

  const unassignedRows: Array<Record<string, string | number>> = [];
  for (const emp of args.employees ?? []) {
    if (assignedEmpIds.has(emp.id)) continue;
    const deptName = (emp.department?.name || "").toLowerCase();
    const isHrDept = deptName.includes("hr") || deptName.includes("human");
    unassignedRows.push({
      "Employee Code": emp.employeeCode || "",
      "Employee Name": `${emp.firstName || ""} ${emp.lastName || ""}`.trim(),
      Company: emp.companyName || "Realty Smartz",
      Department: emp.department?.name || "",
      Designation: emp.designation?.title || "",
      Year: args.year,
      Month: args.month,
      "Period Type": "MONTHLY",
      "Metric / Deliverable": isHrDept ? "New Candidate Joinings" : "Site Visits & Client Walkthroughs",
      Category: isHrDept ? "HR" : "SALES",
      Unit: isHrDept ? "Hires" : "Visits",
      Target: 0,
      Achieved: 0,
      "Weight %": 90,
      "Incentive Amount": 0,
      Notes: "",
    });
  }

  const primaryRows =
    rows.length > 0
      ? rows
      : unassignedRows.length > 0
        ? unassignedRows
        : [
            {
              Info: `No targets found for ${MONTH_NAMES[args.month - 1] || args.month} ${args.year}`,
            },
          ];

  const colWidths = [
    { wch: 15 },
    { wch: 24 },
    { wch: 16 },
    { wch: 18 },
    { wch: 22 },
    { wch: 8 },
    { wch: 8 },
    { wch: 13 },
    { wch: 32 },
    { wch: 12 },
    { wch: 12 },
    { wch: 12 },
    { wch: 12 },
    { wch: 10 },
    { wch: 16 },
    { wch: 28 },
  ];

  const wb = XLSX.utils.book_new();
  const wsCurrent = XLSX.utils.json_to_sheet(primaryRows);
  wsCurrent["!cols"] = colWidths;
  XLSX.utils.book_append_sheet(wb, wsCurrent, "Current Targets");

  if (rows.length > 0 && unassignedRows.length > 0) {
    const wsUnassigned = XLSX.utils.json_to_sheet(unassignedRows);
    wsUnassigned["!cols"] = colWidths;
    XLSX.utils.book_append_sheet(wb, wsUnassigned, "Unassigned Active Staff");
  }

  const monthSlug = MONTH_NAMES[args.month - 1] || String(args.month);
  XLSX.writeFile(wb, `Current-Target-Sheet-${monthSlug}-${args.year}.xlsx`);
}

function normalizeHeader(h: unknown): string {
  return String(h ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function parseMonthValue(raw: unknown, fallbackMonth: number): number | null {
  if (raw == null || String(raw).trim() === "") return fallbackMonth;
  const s = String(raw).trim().toLowerCase();
  const num = Number(s);
  if (!isNaN(num) && num >= 1 && num <= 12) return Math.round(num);
  for (let i = 0; i < MONTH_NAMES.length; i++) {
    const full = MONTH_NAMES[i].toLowerCase();
    if (s.includes(full) || s.includes(full.slice(0, 3))) {
      return i + 1;
    }
  }
  return fallbackMonth;
}

function parsePeriodType(raw: unknown): "WEEKLY" | "MONTHLY" | "QUARTERLY" | "YEARLY" {
  const s = String(raw ?? "").trim().toUpperCase();
  if (s.includes("WEEK")) return "WEEKLY";
  if (s.includes("QUART")) return "QUARTERLY";
  if (s.includes("YEAR")) return "YEARLY";
  return "MONTHLY";
}

function parseCompanyName(raw: unknown): TargetCompany | undefined {
  const s = String(raw ?? "").trim().toLowerCase();
  if (!s) return undefined;
  return TARGET_COMPANIES.find((c) => c.toLowerCase() === s);
}

export function TargetSheetUploadModal({
  open,
  onClose,
  defaultYear,
  defaultMonth,
  currentTargets = [],
  employees,
  onSuccess,
}: TargetSheetUploadModalProps) {
  const utils = trpc.useUtils();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [uploadYear, setUploadYear] = useState<number>(defaultYear);
  const [uploadMonth, setUploadMonth] = useState<number>(defaultMonth);
  const [fileName, setFileName] = useState<string>("");
  const [parseError, setParseError] = useState<string>("");
  const [sheets, setSheets] = useState<GroupedTargetSheet[]>([]);
  const [resultSummary, setResultSummary] = useState<{
    uploadedCount: number;
    createdCount: number;
    updatedCount: number;
    skippedCount: number;
    errors: Array<{ identifier: string; reason: string }>;
  } | null>(null);

  useBodyScrollLock(open);

  useEffect(() => {
    if (!open) return;
    setUploadYear(defaultYear);
    setUploadMonth(defaultMonth);
  }, [open, defaultYear, defaultMonth]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const empLookup = useMemo(() => {
    const byCode = new Map<string, (typeof employees)[number]>();
    const byEmail = new Map<string, (typeof employees)[number]>();
    const byName = new Map<string, (typeof employees)[number]>();
    for (const e of employees) {
      if (e.employeeCode) byCode.set(e.employeeCode.trim().toLowerCase(), e);
      if (e.email) byEmail.set(e.email.trim().toLowerCase(), e);
      const full = `${e.firstName || ""} ${e.lastName || ""}`.trim().toLowerCase();
      if (full && !byName.has(full)) byName.set(full, e);
    }
    return { byCode, byEmail, byName };
  }, [employees]);

  const bulkUploadMutation = trpc.target.bulkUploadSheets.useMutation({
    onSuccess: (res) => {
      setResultSummary(res);
      void utils.target.listAdmin.invalidate();
      void utils.target.activeTeamRoster.invalidate();
      void utils.target.myTargets.invalidate();
      void utils.target.myTeamPerformance.invalidate();
      onSuccess?.();
    },
    onError: (err) => {
      setParseError(userFacingErrorMessage(err));
    },
  });

  function resetState() {
    setFileName("");
    setParseError("");
    setSheets([]);
    setResultSummary(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  async function handleDownloadCurrentSheet() {
    await exportCurrentTargetsWorkbook({
      year: uploadYear,
      month: uploadMonth,
      targets: currentTargets,
      employees,
    });
  }

  async function handleFileSelect(file: File | null) {
    if (!file) return;
    setParseError("");
    setResultSummary(null);
    setFileName(file.name);

    try {
      const XLSX = await import("xlsx");
      const wb = XLSX.read(await file.arrayBuffer(), { cellDates: true });
      const preferredSheet =
        wb.SheetNames.find(
          (n) =>
            n.toLowerCase().includes("current target") ||
            n.toLowerCase().includes("deliverable")
        ) || wb.SheetNames[0];
      if (!preferredSheet) {
        setParseError("Spreadsheet has no readable sheets.");
        return;
      }
      const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(
        wb.Sheets[preferredSheet],
        { defval: "" }
      );
      if (!rawRows || rawRows.length === 0) {
        setParseError("Uploaded file is empty. Please fill in at least one target row.");
        return;
      }

      const grouped = new Map<string, GroupedTargetSheet>();

      for (const row of rawRows) {
        const mapped = new Map<string, unknown>();
        for (const [k, v] of Object.entries(row)) {
          mapped.set(normalizeHeader(k), v);
        }

        const getField = (...keys: string[]) => {
          for (const k of keys) {
            const val = mapped.get(k);
            if (val != null && String(val).trim() !== "") return val;
          }
          return "";
        };

        const empCode = String(
          getField("employeecode", "empcode", "code", "staffcode")
        ).trim();
        const empEmail = String(
          getField("employeeemail", "email")
        ).trim();
        const empName = String(
          getField("employeename", "name", "staffname")
        ).trim();
        const identifier = empCode || empEmail || empName;
        if (!identifier) continue;

        const metricTitle = String(
          getField("metricdeliverable", "metrictitle", "deliverable", "metric", "targetitem", "title")
        ).trim();
        if (!metricTitle) continue;

        const rawYear = Number(getField("year"));
        const rowYear = !isNaN(rawYear) && rawYear >= 2020 && rawYear <= 2100 ? rawYear : uploadYear;
        const periodType = parsePeriodType(getField("periodtype", "period"));
        const rowMonth =
          periodType === "YEARLY"
            ? null
            : parseMonthValue(getField("month", "period"), uploadMonth);

        const targetVal = Number(
          String(getField("targetvalue", "target", "goal")).replace(/[^0-9.-]/g, "")
        );
        const weightRaw = String(getField("weight", "weightpercent")).replace(/[^0-9.]/g, "");
        const weightVal = weightRaw ? Number(weightRaw) : undefined;
        const unit = String(getField("unit") || "Units").trim();
        const category = String(getField("category", "deptcategory") || "SALES")
          .trim()
          .toUpperCase();
        const companyName = parseCompanyName(getField("company", "companyname", "entity"));
        const customTitle = String(getField("targettitle", "sheettitle") || "").trim();
        const incentiveRaw = Number(
          String(getField("incentiveamount", "incentive", "bonus") || "0").replace(/[^0-9.]/g, "")
        );
        const notes = String(getField("notes", "remarks") || "").trim();

        const lookupKey = identifier.toLowerCase();
        const matched =
          empLookup.byCode.get(lookupKey) ||
          empLookup.byEmail.get(lookupKey) ||
          empLookup.byName.get(empName.toLowerCase()) ||
          null;

        const groupKey = `${(matched?.id || lookupKey)}::${rowYear}::${rowMonth ?? "ALL"}::${periodType}`;
        const existingGroup = grouped.get(groupKey);
        const itemObj: ParsedDeliverableItem = {
          title: metricTitle,
          category,
          targetValue: isNaN(targetVal) ? 0 : Math.max(0, targetVal),
          unit,
          weightPercent: weightVal !== undefined && !isNaN(weightVal) ? weightVal : undefined,
          notes: notes || null,
        };

        if (!existingGroup) {
          grouped.set(groupKey, {
            key: groupKey,
            employeeIdentifier: empCode || empEmail || empName,
            matchedEmployee: matched
              ? {
                  id: matched.id,
                  name: `${matched.firstName} ${matched.lastName}`.trim(),
                  employeeCode: matched.employeeCode,
                  department: matched.department?.name || null,
                }
              : null,
            companyName,
            title: customTitle || undefined,
            periodType,
            month: rowMonth,
            year: rowYear,
            incentiveAmount: isNaN(incentiveRaw) ? 0 : incentiveRaw,
            notes: notes || null,
            items: [itemObj],
          });
        } else {
          existingGroup.items.push(itemObj);
          if (!existingGroup.companyName && companyName) existingGroup.companyName = companyName;
          if (!existingGroup.incentiveAmount && incentiveRaw > 0) existingGroup.incentiveAmount = incentiveRaw;
        }
      }

      const list = Array.from(grouped.values());
      if (list.length === 0) {
        setParseError(
          "No valid deliverable rows found. Check that columns include 'Employee Code' (or Name) and 'Metric / Deliverable' + 'Target'."
        );
        return;
      }
      setSheets(list);
    } catch {
      setParseError("Could not read this file. Please upload a valid .xlsx, .xls, or .csv sheet.");
    }
  }

  const matchedSheets = useMemo(
    () => sheets.filter((s) => Boolean(s.matchedEmployee)),
    [sheets]
  );

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/60 p-3 sm:p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-3xl max-h-[90dvh] flex flex-col rounded-2xl bg-white shadow-2xl border border-neutral-200 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="shrink-0 flex items-center justify-between px-4 sm:px-5 py-3.5 border-b border-neutral-100 bg-neutral-50/70">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600/10 text-indigo-600">
              <FileSpreadsheet className="h-4.5 w-4.5" />
            </div>
            <div>
              <h3 className="text-sm sm:text-base font-bold text-neutral-900">
                Upload Target Sheet (Excel / CSV)
              </h3>
              <p className="text-[11px] text-neutral-500">
                Bulk assign or update HR &amp; Sales target deliverables in one upload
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

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {/* Default Period + Sample Template */}
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 rounded-xl border border-neutral-200 bg-neutral-50/70 p-3">
            <div className="grid grid-cols-2 gap-2.5 flex-1">
              <div>
                <label className="block text-[11px] font-bold text-neutral-700 mb-1">
                  Default Year
                </label>
                <select
                  value={uploadYear}
                  onChange={(e) => setUploadYear(parseInt(e.target.value, 10))}
                  className="w-full h-9 rounded-lg border border-neutral-200 bg-white px-2.5 text-xs font-semibold text-neutral-800"
                >
                  {[defaultYear + 1, defaultYear, defaultYear - 1].map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-bold text-neutral-700 mb-1">
                  Default Month
                </label>
                <select
                  value={uploadMonth}
                  onChange={(e) => setUploadMonth(parseInt(e.target.value, 10))}
                  className="w-full h-9 rounded-lg border border-neutral-200 bg-white px-2.5 text-xs font-semibold text-neutral-800"
                >
                  {MONTH_NAMES.map((m, i) => (
                    <option key={m} value={i + 1}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void handleDownloadCurrentSheet()}
              className="h-9 rounded-xl text-xs font-bold gap-1.5 border-indigo-200 bg-white text-indigo-700 hover:bg-indigo-50 shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              Download Current Target Sheet ({currentTargets.length})
            </Button>
          </div>

          {/* File Dropzone */}
          <div className="rounded-xl border-2 border-dashed border-neutral-300 bg-neutral-50/40 p-5 text-center space-y-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx,.xls,.csv"
              onChange={(e) => void handleFileSelect(e.target.files?.[0] || null)}
              className="hidden"
              id="target-sheet-file-input"
            />
            <Upload className="h-7 w-7 text-indigo-600 mx-auto" />
            <div className="space-y-1">
              <p className="text-xs font-bold text-neutral-800">
                {fileName ? `Selected: ${fileName}` : "Choose an Excel (.xlsx / .xls) or CSV target sheet"}
              </p>
              <p className="text-[11px] text-neutral-500">
                Columns: Employee Code, Metric / Deliverable, Category, Unit, Target, Weight % (optional), Month, Year
              </p>
            </div>
            <div className="pt-1 flex items-center justify-center gap-2">
              <label
                htmlFor="target-sheet-file-input"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer transition-colors"
              >
                <Upload className="h-3.5 w-3.5" />
                {fileName ? "Choose Different File" : "Select Target File"}
              </label>
              {fileName && (
                <button
                  type="button"
                  onClick={resetState}
                  className="px-3 py-2 rounded-xl border border-neutral-200 bg-white text-xs font-semibold text-neutral-600 hover:bg-neutral-100"
                >
                  Clear
                </button>
              )}
            </div>
          </div>

          {parseError && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-700 flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{parseError}</span>
            </div>
          )}

          {resultSummary && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 space-y-1.5">
              <div className="flex items-center gap-2 text-xs font-extrabold text-emerald-800">
                <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                <span>
                  Uploaded {resultSummary.uploadedCount} target sheet(s) ({resultSummary.createdCount} created, {resultSummary.updatedCount} updated
                  {resultSummary.skippedCount > 0 ? `, ${resultSummary.skippedCount} skipped` : ""}).
                </span>
              </div>
              {resultSummary.errors.length > 0 && (
                <div className="text-[11px] text-rose-700 space-y-0.5 pl-6">
                  {resultSummary.errors.map((err, i) => (
                    <div key={i}>
                      <strong>{err.identifier}:</strong> {err.reason}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Preview Table */}
          {sheets.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-bold text-neutral-800">
                  Preview ({matchedSheets.length} matched / {sheets.length} total employee sheets)
                </span>
                {sheets.length - matchedSheets.length > 0 && (
                  <span className="text-[11px] font-bold text-rose-600">
                    {sheets.length - matchedSheets.length} unmatched employee(s) will be skipped
                  </span>
                )}
              </div>

              <div className="max-h-60 overflow-y-auto rounded-xl border border-neutral-200 divide-y divide-neutral-100">
                {sheets.map((s) => (
                  <div key={s.key} className="p-3 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-neutral-900">
                          {s.matchedEmployee ? s.matchedEmployee.name : s.employeeIdentifier}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-neutral-100 text-neutral-600 font-mono text-[10px]">
                          {s.matchedEmployee?.employeeCode || s.employeeIdentifier}
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 font-bold text-[10px]">
                          {s.month ? `${MONTH_NAMES[s.month - 1]?.slice(0, 3)} ${s.year}` : s.year} · {s.periodType}
                        </span>
                        {s.matchedEmployee ? (
                          <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 font-bold text-[10px]">
                            Matched ✓
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-full bg-rose-50 text-rose-700 font-bold text-[10px]">
                            Not Found ⚠
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-neutral-600 flex flex-wrap gap-x-3 gap-y-0.5">
                        {s.items.map((it, idx) => (
                          <span key={idx}>
                            <strong>{it.title}:</strong> {it.targetValue} {it.unit}
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="shrink-0 flex items-center justify-between gap-3 px-4 sm:px-5 py-3 border-t border-neutral-100 bg-neutral-50/70">
          <span className="text-[11px] text-neutral-500">
            Existing achieved logs are automatically preserved if updating a month.
          </span>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={onClose} className="rounded-xl text-xs">
              Close
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={matchedSheets.length === 0 || bulkUploadMutation.isPending}
              onClick={() =>
                bulkUploadMutation.mutate({
                  defaultYear: uploadYear,
                  defaultMonth: uploadMonth,
                  sheets: matchedSheets.map((s) => ({
                    employeeIdentifier: s.employeeIdentifier,
                    companyName: s.companyName,
                    title: s.title,
                    periodType: s.periodType,
                    month: s.month,
                    year: s.year,
                    incentiveAmount: s.incentiveAmount,
                    notes: s.notes,
                    items: s.items,
                  })),
                })
              }
              className="rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold gap-1.5"
            >
              {bulkUploadMutation.isPending ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Uploading...
                </>
              ) : (
                <>
                  <Upload className="h-3.5 w-3.5" />
                  Upload &amp; Assign ({matchedSheets.length})
                </>
              )}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
