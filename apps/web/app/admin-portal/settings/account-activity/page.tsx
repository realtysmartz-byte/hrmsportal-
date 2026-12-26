"use client";

import { useState } from "react";
import {
  Activity,
  Copy,
  Check,
  Download,
  Globe,
  KeyRound,
  LogIn,
  LogOut,
  MonitorSmartphone,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  UserCog,
  Loader2,
  AlertTriangle,
} from "lucide-react";
import { trpc } from "@/lib/trpc";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

type EventFilter =
  | "ALL"
  | "LOGIN_SUCCESS"
  | "LOGIN_GOOGLE"
  | "LOGIN_FAILED"
  | "LOGOUT"
  | "PASSWORD_CHANGED"
  | "PASSWORD_RESET_BY_ADMIN"
  | "STAFF_ACCOUNT_CREATED"
  | "PERMISSIONS_UPDATED";

type DateRangeFilter = "24h" | "7d" | "30d" | "ALL";
type ActiveTab = "events" | "locations";

const EVENT_META: Record<
  string,
  { label: string; badgeClass: string; Icon: typeof Activity }
> = {
  LOGIN_SUCCESS: {
    label: "Login (Password)",
    badgeClass: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
    Icon: LogIn,
  },
  LOGIN_GOOGLE: {
    label: "Login (Google)",
    badgeClass: "bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/30",
    Icon: LogIn,
  },
  LOGIN_FAILED: {
    label: "Failed Login",
    badgeClass: "bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/30",
    Icon: ShieldAlert,
  },
  LOGOUT: {
    label: "Signed Out",
    badgeClass: "bg-slate-500/10 text-slate-700 dark:text-slate-300 border-slate-500/30",
    Icon: LogOut,
  },
  PASSWORD_CHANGED: {
    label: "Password Changed",
    badgeClass: "bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/30",
    Icon: KeyRound,
  },
  PASSWORD_RESET_BY_ADMIN: {
    label: "Admin Password Reset",
    badgeClass: "bg-violet-500/15 text-violet-800 dark:text-violet-300 border-violet-500/30",
    Icon: KeyRound,
  },
  STAFF_ACCOUNT_CREATED: {
    label: "Staff Created",
    badgeClass: "bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border-indigo-500/30",
    Icon: UserCog,
  },
  PERMISSIONS_UPDATED: {
    label: "Permissions Updated",
    badgeClass: "bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border-indigo-500/30",
    Icon: ShieldCheck,
  },
};

function formatISTDateTime(value?: string | Date | null): string {
  if (!value) return "—";
  const dt = new Date(value);
  if (isNaN(dt.getTime())) return "—";
  return dt.toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
}

function getEventMeta(eventType: string) {
  return (
    EVENT_META[eventType] || {
      label: eventType.replace(/_/g, " "),
      badgeClass: "bg-[var(--soft)] text-[var(--ink)] border-[var(--line)]",
      Icon: Activity,
    }
  );
}

export default function AccountActivityPage() {
  const [activeTab, setActiveTab] = useState<ActiveTab>("events");
  const [eventType, setEventType] = useState<EventFilter>("ALL");
  const [dateRange, setDateRange] = useState<DateRangeFilter>("7d");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [locationDays, setLocationDays] = useState<7 | 30 | 90>(7);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const {
    data: activityData,
    isLoading: activityLoading,
    isFetching: activityFetching,
    refetch: refetchActivity,
  } = trpc.security.listAccountActivity.useQuery(
    { eventType, dateRange, search, page, pageSize: 25 },
    { staleTime: 10_000, refetchOnWindowFocus: true }
  );

  const {
    data: locationsData,
    isLoading: locationsLoading,
    isFetching: locationsFetching,
    refetch: refetchLocations,
  } = trpc.security.listLoginLocations.useQuery(
    { days: locationDays, search },
    { enabled: activeTab === "locations", staleTime: 15_000 }
  );

  const handleCopy = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1500);
    } catch {
      toast("error", "Could not copy to clipboard");
    }
  };

  const handleExportCsv = () => {
    const logs = activityData?.logs ?? [];
    if (logs.length === 0) {
      toast("error", "No records in current view to export");
      return;
    }
    const headers = [
      "Time (IST)",
      "Employee Name",
      "Employee Code",
      "Email",
      "Role",
      "Event",
      "Status",
      "IP Address",
      "Device / Browser",
      "Location",
      "Performed By",
      "Details",
    ];
    const escapeCell = (v: unknown) => {
      let s = String(v ?? "");
      if (/^[=+\-@\t\r]/.test(s)) {
        s = `'${s}`;
      }
      return `"${s.replace(/"/g, '""')}"`;
    };
    const csvRows = [
      headers.map(escapeCell).join(","),
      ...logs.map((row) =>
        [
          formatISTDateTime(row.createdAt),
          row.employeeName || "Unknown",
          row.employeeCode || "",
          row.email,
          row.role || "",
          getEventMeta(row.eventType).label,
          row.status,
          row.ipAddress,
          row.deviceLabel || "",
          row.locationLabel || "",
          row.actorName || row.employeeName || "",
          row.details || "",
        ]
          .map(escapeCell)
          .join(",")
      ),
    ];
    const blob = new Blob([csvRows.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `account-activity-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const summary = activityData?.summary ?? {
    loginsToday: 0,
    failed24h: 0,
    passwordChanges7d: 0,
    uniqueIpsToday: 0,
  };

  const logs = activityData?.logs ?? [];
  const totalPages = activityData?.totalPages ?? 1;

  return (
    <div className="space-y-5 pb-12 text-[var(--ink)]">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[var(--line)] pb-4">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded bg-[var(--active)] text-[var(--accent)] border border-[var(--line)]">
            <Activity className="h-5 w-5" strokeWidth={1.8} />
          </div>
          <div>
            <h1 className="text-lg sm:text-xl font-bold tracking-tight text-[var(--ink)]">
              Account Activity &amp; Security Audit
            </h1>
            <p className="text-xs text-[var(--muted)] mt-0.5">
              Track every login, failed attempt, password change, IP address, and active device location across your portal.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              void refetchActivity();
              if (activeTab === "locations") void refetchLocations();
            }}
            disabled={activityFetching || locationsFetching}
            className="inline-flex items-center gap-1.5 h-9 px-3 rounded border border-[var(--line)] bg-[var(--card)] hover:bg-[var(--soft)] text-xs font-semibold text-[var(--ink)] transition-colors cursor-pointer disabled:opacity-60"
          >
            <RefreshCw
              className={cn(
                "h-3.5 w-3.5",
                (activityFetching || locationsFetching) && "animate-spin"
              )}
            />
            Refresh
          </button>
          {activeTab === "events" && (
            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 h-9 px-3 rounded bg-[var(--accent)] hover:brightness-95 text-xs font-semibold text-white transition-all cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
              Export CSV
            </button>
          )}
        </div>
      </div>

      {/* 4 Summary KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded border border-[var(--line)] bg-[var(--card)] p-4">
          <div className="flex items-center justify-between text-xs font-semibold text-[var(--muted)]">
            <span>Logins Today</span>
            <LogIn className="h-4 w-4 text-emerald-600" />
          </div>
          <p className="text-2xl font-bold text-[var(--ink)] mt-2">{summary.loginsToday}</p>
          <p className="text-[11px] text-[var(--muted)] mt-0.5">Successful sign-ins today (IST)</p>
        </div>

        <div className="rounded border border-[var(--line)] bg-[var(--card)] p-4">
          <div className="flex items-center justify-between text-xs font-semibold text-[var(--muted)]">
            <span>Failed Logins (24h)</span>
            <ShieldAlert className="h-4 w-4 text-rose-600" />
          </div>
          <p
            className={cn(
              "text-2xl font-bold mt-2",
              summary.failed24h > 0 ? "text-rose-600 dark:text-rose-400" : "text-[var(--ink)]"
            )}
          >
            {summary.failed24h}
          </p>
          <p className="text-[11px] text-[var(--muted)] mt-0.5">Wrong password or blocked attempts</p>
        </div>

        <div className="rounded border border-[var(--line)] bg-[var(--card)] p-4">
          <div className="flex items-center justify-between text-xs font-semibold text-[var(--muted)]">
            <span>Password Changes (7d)</span>
            <KeyRound className="h-4 w-4 text-amber-600" />
          </div>
          <p className="text-2xl font-bold text-[var(--ink)] mt-2">
            {summary.passwordChanges7d}
          </p>
          <p className="text-[11px] text-[var(--muted)] mt-0.5">Self changes &amp; admin resets</p>
        </div>

        <div className="rounded border border-[var(--line)] bg-[var(--card)] p-4">
          <div className="flex items-center justify-between text-xs font-semibold text-[var(--muted)]">
            <span>Unique IPs Today</span>
            <Globe className="h-4 w-4 text-[var(--accent)]" />
          </div>
          <p className="text-2xl font-bold text-[var(--ink)] mt-2">{summary.uniqueIpsToday}</p>
          <p className="text-[11px] text-[var(--muted)] mt-0.5">Distinct network IPs seen today</p>
        </div>
      </div>

      {/* View Switcher Tabs + Search */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 rounded border border-[var(--line)] bg-[var(--card)] p-3">
        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={() => setActiveTab("events")}
            className={cn(
              "inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-semibold transition-colors cursor-pointer",
              activeTab === "events"
                ? "bg-[var(--accent)] text-white"
                : "bg-[var(--soft)] text-[var(--muted)] hover:text-[var(--ink)]"
            )}
          >
            <Activity className="h-3.5 w-3.5" />
            Activity Log ({activityData?.total ?? 0})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("locations")}
            className={cn(
              "inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-semibold transition-colors cursor-pointer",
              activeTab === "locations"
                ? "bg-[var(--accent)] text-white"
                : "bg-[var(--soft)] text-[var(--muted)] hover:text-[var(--ink)]"
            )}
          >
            <MonitorSmartphone className="h-3.5 w-3.5" />
            Where Logged In (IPs &amp; Devices)
            {(locationsData?.multiLocationUsersCount ?? 0) > 0 && (
              <span className="ml-1 px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-amber-500 text-white">
                {locationsData?.multiLocationUsersCount} multi
              </span>
            )}
          </button>
        </div>

        <div className="relative w-full lg:w-72">
          <Search className="h-3.5 w-3.5 text-[var(--muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search name, email, code, IP, device..."
            className="h-9 w-full rounded border border-[var(--line)] bg-[var(--field)] pl-8 pr-3 text-xs text-[var(--ink)] placeholder:text-[var(--muted)] focus:border-[var(--accent)] focus:outline-none"
          />
        </div>
      </div>

      {/* TAB 1: CHRONOLOGICAL AUDIT LOG */}
      {activeTab === "events" && (
        <div className="space-y-3">
          {/* Filters Bar */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="flex items-center gap-1.5 flex-wrap">
              <select
                value={eventType}
                onChange={(e) => {
                  setEventType(e.target.value as EventFilter);
                  setPage(1);
                }}
                className="h-8 rounded border border-[var(--line)] bg-[var(--card)] px-2.5 text-xs font-medium text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none"
              >
                <option value="ALL">All Events</option>
                <option value="LOGIN_SUCCESS">Login (Password)</option>
                <option value="LOGIN_GOOGLE">Login (Google)</option>
                <option value="LOGIN_FAILED">Failed Login</option>
                <option value="PASSWORD_CHANGED">Password Changed</option>
                <option value="PASSWORD_RESET_BY_ADMIN">Admin Password Reset</option>
                <option value="PERMISSIONS_UPDATED">Permissions Updated</option>
                <option value="STAFF_ACCOUNT_CREATED">Staff Account Created</option>
                <option value="LOGOUT">Signed Out</option>
              </select>

              {(["24h", "7d", "30d", "ALL"] as DateRangeFilter[]).map((range) => (
                <button
                  key={range}
                  type="button"
                  onClick={() => {
                    setDateRange(range);
                    setPage(1);
                  }}
                  className={cn(
                    "h-8 px-2.5 rounded text-xs font-semibold border transition-colors cursor-pointer",
                    dateRange === range
                      ? "bg-[var(--active)] text-[var(--accent)] border-[var(--accent)]/40"
                      : "bg-[var(--card)] text-[var(--muted)] border-[var(--line)] hover:text-[var(--ink)]"
                  )}
                >
                  {range === "ALL" ? "All Time" : `Last ${range}`}
                </button>
              ))}
            </div>

            <span className="text-xs text-[var(--muted)]">
              Showing {logs.length} of {activityData?.total ?? 0} event(s)
            </span>
          </div>

          {activityLoading ? (
            <div className="flex items-center justify-center py-16 rounded border border-[var(--line)] bg-[var(--card)]">
              <Loader2 className="h-5 w-5 animate-spin text-[var(--accent)]" />
              <span className="ml-2 text-xs text-[var(--muted)]">Loading security logs...</span>
            </div>
          ) : logs.length === 0 ? (
            <div className="rounded border border-[var(--line)] bg-[var(--card)] py-14 px-4 text-center space-y-2">
              <ShieldCheck className="h-8 w-8 mx-auto text-[var(--muted)]" />
              <p className="text-sm font-semibold text-[var(--ink)]">No account activity recorded yet</p>
              <p className="text-xs text-[var(--muted)] max-w-md mx-auto">
                All new logins, failed login attempts, password changes, admin password resets, IP addresses, and devices will appear here automatically.
              </p>
            </div>
          ) : (
            <>
              {/* Desktop Table */}
              <div className="hidden md:block overflow-x-auto rounded border border-[var(--line)] bg-[var(--card)]">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[var(--line)] bg-[var(--soft)] text-[11px] uppercase tracking-wider text-[var(--muted)]">
                    <tr>
                      <th className="py-2.5 px-3.5 font-semibold">User</th>
                      <th className="py-2.5 px-3.5 font-semibold">Event &amp; Details</th>
                      <th className="py-2.5 px-3.5 font-semibold">IP Address</th>
                      <th className="py-2.5 px-3.5 font-semibold">Device &amp; Location</th>
                      <th className="py-2.5 px-3.5 font-semibold text-right">Time (IST)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--line)]">
                    {logs.map((row) => {
                      const meta = getEventMeta(row.eventType);
                      const EventIcon = meta.Icon;
                      return (
                        <tr key={row.id} className="hover:bg-[var(--soft)]/50 transition-colors">
                          <td className="py-3 px-3.5 align-top">
                            <div className="font-semibold text-[var(--ink)]">
                              {row.employeeName || "Unknown User"}
                              {row.employeeCode && (
                                <span className="ml-1.5 px-1.5 py-0.5 rounded bg-[var(--soft)] border border-[var(--line)] font-mono text-[10px] text-[var(--muted)]">
                                  {row.employeeCode}
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-[var(--muted)] mt-0.5">
                              {row.email}
                              {row.role && (
                                <span className="ml-1.5 font-semibold text-[var(--ink)]">
                                  • {row.role}
                                </span>
                              )}
                            </div>
                          </td>

                          <td className="py-3 px-3.5 align-top">
                            <span
                              className={cn(
                                "inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border",
                                meta.badgeClass
                              )}
                            >
                              <EventIcon className="h-3 w-3" />
                              {meta.label}
                            </span>
                            {row.details && (
                              <p className="text-[11px] text-[var(--muted)] mt-1 max-w-xs break-words">
                                {row.details}
                              </p>
                            )}
                            {row.actorName &&
                              row.actorId &&
                              row.actorId !== row.employeeId && (
                                <p className="text-[10px] text-[var(--muted)] mt-0.5">
                                  By: <strong className="text-[var(--ink)]">{row.actorName}</strong>
                                </p>
                              )}
                          </td>

                          <td className="py-3 px-3.5 align-top">
                            <div className="inline-flex items-center gap-1.5 font-mono text-[11px] px-2 py-1 rounded bg-[var(--soft)] border border-[var(--line)] text-[var(--ink)]">
                              <span>{row.ipAddress}</span>
                              {row.ipAddress !== "unknown" && (
                                <button
                                  type="button"
                                  onClick={() => handleCopy(row.ipAddress, `ip-${row.id}`)}
                                  title="Copy IP"
                                  className="text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
                                >
                                  {copiedKey === `ip-${row.id}` ? (
                                    <Check className="h-3 w-3 text-emerald-600" />
                                  ) : (
                                    <Copy className="h-3 w-3" />
                                  )}
                                </button>
                              )}
                            </div>
                          </td>

                          <td className="py-3 px-3.5 align-top">
                            <div className="font-medium text-[var(--ink)]">
                              {row.deviceLabel || "Unknown Device"}
                            </div>
                            <div className="text-[11px] text-[var(--muted)] mt-0.5">
                              {row.locationLabel || "Direct / CDN location unavailable"}
                            </div>
                          </td>

                          <td className="py-3 px-3.5 align-top text-right whitespace-nowrap text-[11px] text-[var(--muted)]">
                            <div className="font-medium text-[var(--ink)]">
                              {formatISTDateTime(row.createdAt)}
                            </div>
                            {row.lastSeenAt && (
                              <div className="text-[10px] text-[var(--muted)] mt-0.5">
                                Last active: {formatISTDateTime(row.lastSeenAt)}
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Mobile Cards */}
              <div className="md:hidden space-y-2.5">
                {logs.map((row) => {
                  const meta = getEventMeta(row.eventType);
                  const EventIcon = meta.Icon;
                  return (
                    <div
                      key={row.id}
                      className="rounded border border-[var(--line)] bg-[var(--card)] p-3.5 space-y-2 text-xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-bold text-[var(--ink)] truncate">
                            {row.employeeName || "Unknown User"}
                            {row.employeeCode && (
                              <span className="ml-1.5 text-[10px] font-mono text-[var(--muted)]">
                                ({row.employeeCode})
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-[var(--muted)] truncate">{row.email}</div>
                        </div>
                        <span
                          className={cn(
                            "inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border shrink-0",
                            meta.badgeClass
                          )}
                        >
                          <EventIcon className="h-3 w-3" />
                          {meta.label}
                        </span>
                      </div>

                      {row.details && (
                        <p className="text-[11px] text-[var(--muted)] bg-[var(--soft)] rounded px-2.5 py-1.5">
                          {row.details}
                        </p>
                      )}

                      <div className="grid grid-cols-2 gap-2 pt-1 border-t border-[var(--line)] text-[11px]">
                        <div>
                          <span className="text-[10px] text-[var(--muted)] block">IP Address</span>
                          <span className="font-mono font-semibold text-[var(--ink)]">
                            {row.ipAddress}
                          </span>
                        </div>
                        <div>
                          <span className="text-[10px] text-[var(--muted)] block">Device</span>
                          <span className="font-medium text-[var(--ink)] truncate block">
                            {row.deviceLabel || "Unknown"}
                          </span>
                        </div>
                        <div>
                          <span className="text-[10px] text-[var(--muted)] block">Location</span>
                          <span className="text-[var(--ink)]">
                            {row.locationLabel || "—"}
                          </span>
                        </div>
                        <div>
                          <span className="text-[10px] text-[var(--muted)] block">Time (IST)</span>
                          <span className="text-[var(--ink)]">{formatISTDateTime(row.createdAt)}</span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Pagination */}
              {totalPages > 1 && (
                <div className="flex items-center justify-between pt-1 text-xs">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="h-8 px-3 rounded border border-[var(--line)] bg-[var(--card)] font-semibold disabled:opacity-50 cursor-pointer"
                  >
                    Previous
                  </button>
                  <span className="text-[var(--muted)]">
                    Page {page} of {totalPages}
                  </span>
                  <button
                    type="button"
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="h-8 px-3 rounded border border-[var(--line)] bg-[var(--card)] font-semibold disabled:opacity-50 cursor-pointer"
                  >
                    Next
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* TAB 2: WHERE USERS ARE LOGGED IN (PER-USER IPs, DEVICES & LOCATIONS) */}
      {activeTab === "locations" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              {([7, 30, 90] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setLocationDays(d)}
                  className={cn(
                    "h-8 px-3 rounded text-xs font-semibold border transition-colors cursor-pointer",
                    locationDays === d
                      ? "bg-[var(--active)] text-[var(--accent)] border-[var(--accent)]/40"
                      : "bg-[var(--card)] text-[var(--muted)] border-[var(--line)] hover:text-[var(--ink)]"
                  )}
                >
                  Last {d} Days
                </button>
              ))}
            </div>
            <span className="text-xs text-[var(--muted)]">
              {(locationsData?.users ?? []).length} account(s) active in selected window
            </span>
          </div>

          {locationsLoading ? (
            <div className="flex items-center justify-center py-16 rounded border border-[var(--line)] bg-[var(--card)]">
              <Loader2 className="h-5 w-5 animate-spin text-[var(--accent)]" />
              <span className="ml-2 text-xs text-[var(--muted)]">Grouping login IPs &amp; devices...</span>
            </div>
          ) : (locationsData?.users ?? []).length === 0 ? (
            <div className="rounded border border-[var(--line)] bg-[var(--card)] py-14 px-4 text-center space-y-2">
              <Globe className="h-8 w-8 mx-auto text-[var(--muted)]" />
              <p className="text-sm font-semibold text-[var(--ink)]">No login locations found</p>
              <p className="text-xs text-[var(--muted)]">
                Try increasing the time range or wait for users to sign in.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {(locationsData?.users ?? []).map((u) => (
                <div
                  key={u.key}
                  className="rounded border border-[var(--line)] bg-[var(--card)] p-4 space-y-3"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[var(--line)] pb-2.5">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-bold text-[var(--ink)]">
                          {u.employeeName}
                        </span>
                        {u.employeeCode && (
                          <span className="px-1.5 py-0.5 rounded bg-[var(--soft)] border border-[var(--line)] font-mono text-[10px] text-[var(--muted)]">
                            {u.employeeCode}
                          </span>
                        )}
                        {u.role && (
                          <span className="px-2 py-0.5 rounded-full bg-[var(--active)] text-[var(--accent)] text-[10px] font-bold">
                            {u.role}
                          </span>
                        )}
                        {u.hasMultipleLocations && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/30 text-[10px] font-bold">
                            <AlertTriangle className="h-3 w-3" />
                            {u.uniqueIpCount} IPs • {u.uniqueDeviceCount} Devices
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-[var(--muted)] mt-0.5">{u.email}</p>
                    </div>

                    <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--muted)]">
                      <span>
                        Logins: <strong className="text-[var(--ink)]">{u.loginCount}</strong>
                      </span>
                      {u.failedCount > 0 && (
                        <span className="text-rose-600 dark:text-rose-400 font-semibold">
                          Failed: {u.failedCount}
                        </span>
                      )}
                      {u.lastPasswordChangeAt && (
                        <span>
                          Pwd Changed:{" "}
                          <strong className="text-amber-700 dark:text-amber-300">
                            {formatISTDateTime(u.lastPasswordChangeAt)}
                          </strong>
                        </span>
                      )}
                      <span>
                        Last Active:{" "}
                        <strong className="text-[var(--ink)]">
                          {formatISTDateTime(u.lastSeenAt || u.lastLoginAt)}
                        </strong>
                      </span>
                    </div>
                  </div>

                  {u.endpoints.length > 0 ? (
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                      {u.endpoints.map((ep) => (
                        <div
                          key={ep.key}
                          className="rounded border border-[var(--line)] bg-[var(--soft)] p-2.5 text-xs space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono font-bold text-[var(--ink)] truncate">
                              {ep.ipAddress}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleCopy(ep.ipAddress, `loc-${u.key}-${ep.key}`)}
                              className="text-[var(--muted)] hover:text-[var(--ink)] shrink-0 cursor-pointer"
                              title="Copy IP Address"
                            >
                              {copiedKey === `loc-${u.key}-${ep.key}` ? (
                                <Check className="h-3.5 w-3.5 text-emerald-600" />
                              ) : (
                                <Copy className="h-3.5 w-3.5" />
                              )}
                            </button>
                          </div>
                          <div className="text-[11px] font-medium text-[var(--ink)]">
                            {ep.deviceLabel}
                          </div>
                          <div className="flex items-center justify-between text-[10px] text-[var(--muted)]">
                            <span>{ep.locationLabel || "Direct / Local"}</span>
                            <span>
                              {ep.loginCount}x • {formatISTDateTime(ep.lastSeenAt || ep.lastLoginAt)}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-[var(--muted)] italic">
                      No login events yet (only password/security events recorded in this window).
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
