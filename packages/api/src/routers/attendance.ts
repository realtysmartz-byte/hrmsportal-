import crypto from "crypto";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  checkInOutSchema,
  myAttendanceMonthSchema,
  teamAttendanceSchema,
  employeeAttendanceSchema,
  employeeAttendanceHistorySchema,
  locationPingSchema,
  requestRegularisationSchema,
  respondRegularisationSchema,
  MONTHLY_REGULARISATION_LIMIT,
  startOfDayUTC,
  getISTDateParts,
  getISTDateString,
  isWeeklyOffDay,
  WEEKLY_OFF_DAY,
  LATE_CHECK_IN_HOUR,
  canViewTeamAttendance,
  formatTimeIST,
  getPunchTimingCategory,
  getRandomMotivationalQuote,
  getDailyDeterministicQuote,
} from "@realty-smartz/shared";
import type { Role } from "@realty-smartz/shared";
import type { Context } from "../context";
import { hrAdminProcedure, protectedProcedure, router } from "../trpc";
import { getHolidaysForOrg } from "./holiday";
import { istDateTime, parseExcelDate, parseExcelTime } from "../lib/excel-import";
import { assertCanViewSensitive } from "../lib/employee-access";
import { ensureAutoPunchOut } from "../lib/attendance-auto";
import {
  ensureAttendanceRegularisationTable,
  getMonthlyRegularisationQuota,
  mapRegularisationRow,
  parseISTDateTime,
} from "../lib/attendance-regularisation";
import { hasModulePermission } from "../lib/permissions";
import { sendEmployeePushNotification } from "../lib/push-notify";
import { reverseGeocodePunchAddress } from "../lib/punch-address";
import {
  formatClock,
  getApprovedHalfDaySlot,
  isEarlyCheckOut,
  shiftEndFor,
  statusAfterCheckOut,
  statusFromFirstCheckIn,
} from "../lib/attendance-rules";
import {
  canonicalizeOfficeAttendanceLabels,
  getPunchGeofenceSites,
  resolvePunchGeofence,
} from "../lib/work-location";
import { assertRateLimit } from "../lib/rate-limit";

/** Reject pings whose GPS fix is older than this or stamped in the future. */
const MAX_PING_AGE_MS = 5 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 0;
/** Ignore duplicate tracking pings closer than this (1 hour cadence with debounce). */
const MIN_TRACKING_PING_GAP_MS = 45 * 60 * 1000; // 45 minutes debounce for 1 hour tracking
/** Flag for admin review when GPS accuracy is worse than this (meters). */
const REVIEW_ACCURACY_M = 100;
const PUNCH_RATE_LIMIT = 10;
const PUNCH_IP_RATE_LIMIT = 150;
const PUNCH_RATE_WINDOW_MS = 60_000;

function enforcePunchRateLimit(employeeId: string, ip?: string | null) {
  enforceEmployeeAndIpRateLimit("punch", employeeId, ip);
}

function enforceEmployeeAndIpRateLimit(
  namespace: string,
  employeeId: string,
  ip?: string | null
) {
  const empHit = assertRateLimit(
    `${namespace}:emp:${employeeId}`,
    PUNCH_RATE_LIMIT,
    PUNCH_RATE_WINDOW_MS
  );
  const ipHit = assertRateLimit(
    `${namespace}:ip:${ip || "unknown"}`,
    PUNCH_IP_RATE_LIMIT,
    PUNCH_RATE_WINDOW_MS
  );
  if (!empHit.ok || !ipHit.ok) {
    const retry = Math.max(empHit.ok ? 0 : empHit.retryAfterSec, ipHit.ok ? 0 : ipHit.retryAfterSec);
    throw new TRPCError({
      code: "TOO_MANY_REQUESTS",
      message: `Too many ${namespace === "punch" ? "punch attempts" : "location reports"}. Try again in ${retry}s.`,
    });
  }
}

function scheduleAfterResponse(
  ctx: Context,
  task: () => Promise<void>
) {
  const run = () =>
    task().catch((err: unknown) => {
      console.error(
        "[attendance] post-response task failed:",
        err instanceof Error ? err.name : "Unknown error"
      );
    });
  if (ctx.afterResponse) {
    ctx.afterResponse(run);
  } else {
    setTimeout(() => void run(), 0);
  }
}

function schedulePunchLocationWork(
  ctx: Context,
  input: {
    employeeId: string;
    logId: string;
    lat: number;
    lng: number;
    accuracyM: number;
    withinGeofence: boolean;
    capturedAt: Date;
    direction: "in" | "out";
    checkInTime: Date;
    address: string | null;
  }
) {
  scheduleAfterResponse(ctx, async () => {
    const pingPromise = ctx.prisma.locationPing
      .create({
        data: {
          employeeId: input.employeeId,
          lat: input.lat,
          lng: input.lng,
          address: input.address,
          accuracyM: input.accuracyM,
          withinGeofence: input.withinGeofence,
          capturedAt: input.capturedAt,
        },
      })
      .catch((pingErr: unknown) => {
        console.error(
          `[attendance.check${input.direction === "in" ? "In" : "Out"}] locationPing failed:`,
          pingErr instanceof Error ? pingErr.name : "Unknown error"
        );
        return null;
      });

    let address = input.address;
    if (!address) {
      address = `${input.lat.toFixed(5)}, ${input.lng.toFixed(5)}`;
      try {
        address = await reverseGeocodePunchAddress(input.lat, input.lng);
      } catch (geocodeErr: unknown) {
        console.error(
          `[attendance.check${input.direction === "in" ? "In" : "Out"}] reverse geocoding failed:`,
          geocodeErr instanceof Error ? geocodeErr.name : "Unknown error"
        );
      }
    }

    const addressUpdate =
      input.direction === "in"
        ? Promise.all([
          ctx.prisma.attendanceLog.updateMany({
            where: { id: input.logId, checkInTime: input.capturedAt },
            data: { checkInAddress: address },
          }),
          ctx.prisma.attendancePunch.updateMany({
            where: {
              attendanceLogId: input.logId,
              checkInTime: input.checkInTime,
            },
            data: { checkInAddress: address },
          }),
        ])
        : Promise.all([
          ctx.prisma.attendanceLog.updateMany({
            where: { id: input.logId, checkOutTime: input.capturedAt },
            data: { checkOutAddress: address },
          }),
          ctx.prisma.attendancePunch.updateMany({
            where: {
              attendanceLogId: input.logId,
              checkInTime: input.checkInTime,
              checkOutTime: input.capturedAt,
            },
            data: { checkOutAddress: address },
          }),
        ]);

    await Promise.all([
      addressUpdate,
      pingPromise.then((ping) =>
        ping
          ? ctx.prisma.locationPing.update({
            where: { id: ping.id },
            data: { address },
          })
          : null
      ),
    ]);

    // Send Telegram Notification post-response with lifecycle guarantee
    if (input.direction === "in") {
      try {
        const emp = await ctx.prisma.employee.findUnique({
          where: { id: input.employeeId },
          select: { firstName: true, lastName: true, employeeCode: true },
        });
        if (emp) {
          const timeStr = formatTimeIST(input.capturedAt);
          const dateStr = input.capturedAt.toLocaleDateString("en-IN", {
            day: "2-digit",
            month: "short",
            year: "numeric",
            timeZone: "Asia/Kolkata",
          });
          const locationName =
            address || `${input.lat.toFixed(5)}, ${input.lng.toFixed(5)}`;

          const { formatPunchTelegramMessage, sendTelegramNotification } = await import(
            "../lib/telegram"
          );

          const punchTiming = getPunchTimingCategory(input.capturedAt);
          const quote = getRandomMotivationalQuote(punchTiming);

          const msg = formatPunchTelegramMessage({
            employeeName: `${emp.firstName} ${emp.lastName}`,
            employeeCode: emp.employeeCode,
            timeStr,
            dateStr,
            locationName,
            lat: input.lat,
            lng: input.lng,
            quote,
          });
          await sendTelegramNotification(
            ctx.prisma,
            "ATTENDANCE_LEAVE",
            "notifyPunchIn",
            msg
          );
        }
      } catch (err) {
        console.error("[telegram:punch] alert failed:", err);
      }
    }
  });
}

function reviewNotes(opts: {
  accuracyM: number | null | undefined;
  isMock?: boolean;
  withinGeofence: boolean;
}): string | null {
  const parts: string[] = [];
  if (opts.isMock) parts.push("review:mock-gps");
  if (opts.accuracyM != null && opts.accuracyM > REVIEW_ACCURACY_M) {
    parts.push(`review:low-accuracy(${Math.round(opts.accuracyM)}m)`);
  }
  if (!opts.withinGeofence) parts.push("review:outside-geofence");
  if (opts.accuracyM != null && Number.isFinite(opts.accuracyM)) {
    parts.push(`gps:${Math.round(opts.accuracyM)}m`);
  }
  return parts.length ? parts.join(" · ") : null;
}

let sheetSyncTimer: ReturnType<typeof setTimeout> | null = null;

/** Many punches at once collapse into one Google Sheet sync per minute. */
function scheduleSheetSync(prisma: Context["prisma"], date: Date) {
  if (sheetSyncTimer) return;
  sheetSyncTimer = setTimeout(async () => {
    sheetSyncTimer = null;
    try {
      const { getActiveGoogleSheetConfig, setLastSyncMetadata } = await import("./googleSheets");
      const { generateDailyAttendanceData, syncReportToGoogleSheet } = await import(
        "../lib/google-sheets"
      );
      const sheetConfig = await getActiveGoogleSheetConfig(prisma);
      if (sheetConfig.webhookUrl || sheetConfig.spreadsheetId) {
        const reportData = await generateDailyAttendanceData(prisma, date);
        const res = await syncReportToGoogleSheet(sheetConfig, reportData);
        setLastSyncMetadata({
          date: reportData.dateStr,
          sheetTitle: res.sheetTitle,
          rowCount: res.rowCount,
          syncedAt: new Date().toISOString(),
        });
      }
    } catch (err) {
      console.error(
        "[attendance] Google Sheet sync error:",
        err instanceof Error ? err.name : "Unknown error"
      );
    }
  }, 60_000);
}

function attendanceStatusFromCheckIn(
  checkInTime: Date
): "LATE" | "PRESENT" {
  const ist = getISTDateParts(checkInTime);
  return ist.hour > LATE_CHECK_IN_HOUR || (ist.hour === LATE_CHECK_IN_HOUR && ist.minute > 0)
    ? "LATE"
    : "PRESENT";
}

/** Prefer session user id — no DB round-trip on every attendance call. */
function resolveEmployeeId(ctx: Context) {
  const id = ctx.session?.user?.id;
  if (id) return id;
  throw new TRPCError({
    code: "UNAUTHORIZED",
    message: "Not signed in. Please sign in again.",
  });
}

function summarizeLogs(
  logs: {
    status: string;
    checkInTime: Date | null;
    withinGeofence: boolean;
  }[]
) {
  const present = logs.filter((l) =>
    ["PRESENT", "LATE", "HALF_DAY"].includes(l.status)
  ).length;
  const absent = logs.filter((l) => l.status === "ABSENT").length;
  const outsideGeofence = logs.filter(
    (l) => l.checkInTime && !l.withinGeofence
  ).length;
  const checkIns = logs.filter((l) => l.checkInTime).map((l) => l.checkInTime!);

  let averageCheckIn: string | null = null;
  if (checkIns.length > 0) {
    const avgMs =
      checkIns.reduce((sum, t) => {
        const ist = getISTDateParts(t);
        return (
          sum +
          (ist.hour * 3600 + ist.minute * 60 + ist.second) * 1000
        );
      }, 0) / checkIns.length;
    const totalSec = Math.floor(avgMs / 1000);
    const h = String(Math.floor(totalSec / 3600)).padStart(2, "0");
    const m = String(Math.floor((totalSec % 3600) / 60)).padStart(2, "0");
    averageCheckIn = `${h}:${m}`;
  }

  return {
    present,
    absent,
    onLeave: logs.filter((l) => l.status === "ON_LEAVE").length,
    averageCheckIn,
    outsideGeofence,
  };
}

function isPaidLeaveType(leaveType?: { name?: string | null; annualQuota?: number | null } | null) {
  const typeName = String(leaveType?.name || "").toLowerCase();
  const quota = Number(leaveType?.annualQuota ?? 0);
  return !(
    quota === 0 ||
    typeName.includes("unpaid") ||
    typeName.includes("lwp") ||
    typeName.includes("lop") ||
    typeName.includes("loss of pay")
  );
}

async function buildEmployeeMonthAttendance(
  prisma: Context["prisma"],
  employeeId: string,
  start: Date,
  end: Date
) {
  const [emp, realLogs, leaveRequests] = await Promise.all([
    prisma.employee.findUnique({
      where: { id: employeeId },
      select: {
        organizationId: true,
        dateOfJoining: true,
        status: true,
      },
    }),
    prisma.attendanceLog.findMany({
      where: {
        employeeId,
        date: { gte: start, lte: end },
      },
      include: {
        punches: { orderBy: { checkInTime: "asc" } },
      },
      orderBy: { date: "asc" },
    }),
    prisma.leaveRequest.findMany({
      where: {
        employeeId,
        status: "APPROVED",
        startDate: { lte: end },
        endDate: { gte: start },
      },
      include: { leaveType: true },
    }),
  ]);

  const orgId = emp?.organizationId || "org_default_realty";
  const [compSettings, holidays] = await Promise.all([
    prisma.companySettings.findFirst({
      where: { organizationId: orgId },
      select: { weeklyOffDay: true },
    }),
    getHolidaysForOrg(prisma, orgId).catch(() => []),
  ]);

  const weeklyOffDay =
    typeof compSettings?.weeklyOffDay === "number" ? compSettings.weeklyOffDay : WEEKLY_OFF_DAY;
  const holidaySet = new Set<string>(
    holidays.map((h) => h.date).filter((d): d is string => Boolean(d))
  );

  const canonicalRealLogs = await canonicalizeOfficeAttendanceLabels(prisma, realLogs);
  const realLogByDate = new Map<string, (typeof canonicalRealLogs)[number]>();
  for (const log of canonicalRealLogs) {
    realLogByDate.set(getISTDateString(new Date(log.date)), log);
  }

  const leaveByDate = new Map<
    string,
    { isPaid: boolean; isHalfDay: boolean; typeName: string }
  >();
  for (const req of leaveRequests) {
    const isPaid = isPaidLeaveType(req.leaveType);
    const typeName = req.leaveType?.name || "Approved Leave";
    const rStart = new Date(getISTDateString(new Date(req.startDate)) + "T00:00:00.000Z");
    const rEnd = new Date(getISTDateString(new Date(req.endDate)) + "T00:00:00.000Z");
    const cursor = new Date(rStart);
    while (cursor <= rEnd) {
      const ds = cursor.toISOString().slice(0, 10);
      leaveByDate.set(ds, { isPaid, isHalfDay: Boolean(req.isHalfDay), typeName });
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
  }

  const todayISTStr = getISTDateString(new Date());
  const dojStr = emp?.dateOfJoining ? getISTDateString(new Date(emp.dateOfJoining)) : null;
  const isActiveEmployee = !emp || emp.status === "ACTIVE" || emp.status === "ON_LEAVE";

  type MonthAttendanceRow = (typeof canonicalRealLogs)[number] & {
    leaveTypeName?: string | null;
    leaveIsPaid?: boolean | null;
    leaveIsHalfDay?: boolean | null;
    isVirtual?: boolean;
  };

  const mergedLogs: MonthAttendanceRow[] = [];
  const startDayUTC = new Date(start.toISOString().slice(0, 10) + "T00:00:00.000Z");
  const endDayUTC = new Date(end.toISOString().slice(0, 10) + "T00:00:00.000Z");

  let paidLeaveDays = 0;
  let unpaidLeaveDays = 0;

  const cursor = new Date(startDayUTC);
  while (cursor <= endDayUTC) {
    const dStr = cursor.toISOString().slice(0, 10);
    const dayDate = new Date(dStr + "T00:00:00.000Z");
    const existing = realLogByDate.get(dStr);
    const leaveInfo = leaveByDate.get(dStr);
    const dow = dayDate.getUTCDay();
    const isOffOrHoliday = dow === weeklyOffDay || holidaySet.has(dStr);
    const beforeDoj = dojStr !== null && dStr < dojStr;

    if (existing) {
      if (leaveInfo) {
        const leaveWeight = leaveInfo.isHalfDay ? 0.5 : 1;
        if (leaveInfo.isPaid) paidLeaveDays += leaveWeight;
        else unpaidLeaveDays += leaveWeight;
      } else if (existing.status === "ON_LEAVE") {
        paidLeaveDays += 1;
      }

      const effectiveStatus =
        existing.status === "ABSENT" && leaveInfo ? ("ON_LEAVE" as const) : existing.status;

      mergedLogs.push({
        ...existing,
        status: effectiveStatus,
        leaveTypeName: leaveInfo?.typeName ?? null,
        leaveIsPaid: leaveInfo?.isPaid ?? null,
        leaveIsHalfDay: leaveInfo?.isHalfDay ?? null,
        isVirtual: false,
      });
    } else if (!beforeDoj && leaveInfo && !isOffOrHoliday) {
      const leaveWeight = leaveInfo.isHalfDay ? 0.5 : 1;
      if (leaveInfo.isPaid) paidLeaveDays += leaveWeight;
      else unpaidLeaveDays += leaveWeight;

      mergedLogs.push({
        id: `leave-${employeeId}-${dStr}`,
        employeeId,
        date: dayDate,
        status: "ON_LEAVE",
        checkInTime: null,
        checkOutTime: null,
        checkInLat: null,
        checkInLng: null,
        checkOutLat: null,
        checkOutLng: null,
        checkInAddress: null,
        checkOutAddress: null,
        withinGeofence: false,
        totalHours: null,
        notes: `${leaveInfo.typeName}${leaveInfo.isHalfDay ? " (Half Day)" : ""}${leaveInfo.isPaid ? "" : " · Unpaid"}`,
        createdAt: dayDate,
        punches: [],
        leaveTypeName: leaveInfo.typeName,
        leaveIsPaid: leaveInfo.isPaid,
        leaveIsHalfDay: leaveInfo.isHalfDay,
        isVirtual: true,
      });
    } else if (!beforeDoj && isActiveEmployee && !isOffOrHoliday && dStr < todayISTStr) {
      mergedLogs.push({
        id: `absent-${employeeId}-${dStr}`,
        employeeId,
        date: dayDate,
        status: "ABSENT",
        checkInTime: null,
        checkOutTime: null,
        checkInLat: null,
        checkInLng: null,
        checkOutLat: null,
        checkOutLng: null,
        checkInAddress: null,
        checkOutAddress: null,
        withinGeofence: false,
        totalHours: null,
        notes: "No punch recorded (Absent)",
        createdAt: dayDate,
        punches: [],
        leaveTypeName: null,
        leaveIsPaid: null,
        leaveIsHalfDay: null,
        isVirtual: true,
      });
    }

    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  return {
    logs: mergedLogs,
    summary: {
      ...summarizeLogs(mergedLogs),
      paidLeaveDays,
      unpaidLeaveDays,
      leaveDaysTotal: paidLeaveDays + unpaidLeaveDays,
    },
  };
}

export const attendanceRouter = router({
  today: protectedProcedure.query(async ({ ctx }) => {
    const employeeId = resolveEmployeeId(ctx);
    const today = startOfDayUTC(new Date());
    const punchInclude = {
      punches: { orderBy: { checkInTime: "asc" as const } },
    };

    let log = await ctx.prisma.attendanceLog.findUnique({
      where: {
        employeeId_date: { employeeId, date: today },
      },
      include: punchInclude,
    });

    // After 7 PM: only auto-out if still on duty (cron also runs — no auth/session impact)
    if (
      getISTDateParts(new Date()).hour >= 19 &&
      log?.checkInTime &&
      !log.checkOutTime
    ) {
      await ensureAutoPunchOut(ctx.prisma, employeeId);
      log = await ctx.prisma.attendanceLog.findUnique({
        where: {
          employeeId_date: { employeeId, date: today },
        },
        include: punchInclude,
      });
    }

    if (log) {
      [log] = await canonicalizeOfficeAttendanceLabels(ctx.prisma, [log]);
    }
    const quote = log?.checkInTime
      ? getDailyDeterministicQuote(log.checkInTime, employeeId)
      : null;
    return log ? { ...log, quote } : null;
  }),

  /**
   * Punch geofence sites: office is always allowed; assigned site is also allowed when set.
   * `primary` is for display (assigned if any, else office).
   */
  myWorkLocation: protectedProcedure.query(async ({ ctx }) => {
    const employeeId = resolveEmployeeId(ctx);
    const sites = await getPunchGeofenceSites(ctx.prisma, employeeId);
    const primary = sites.find((s) => s.source === "ASSIGNED") ?? sites[0];
    return {
      ...primary,
      sites,
      office: sites.find((s) => s.source === "OFFICE") ?? null,
      assigned: sites.find((s) => s.source === "ASSIGNED") ?? null,
      serverTime: new Date(),
    };
  }),

  /**
   * Returns past 7 days (1 week) attendance history for current logged-in employee.
   * Auto-punches out past 7:00 PM and gives complete punch-in/out and shift breakdown.
   */
  myRecentWeek: protectedProcedure.query(async ({ ctx }) => {
    const employeeId = resolveEmployeeId(ctx);
    // Auto punch-out runs only on `today` — keep week list fast

    const today = startOfDayUTC(new Date());
    const days: Date[] = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(today);
      d.setUTCDate(d.getUTCDate() - i);
      days.push(d);
    }
    const oldest = days[days.length - 1];

    const logs = await ctx.prisma.attendanceLog.findMany({
      where: {
        employeeId,
        date: { gte: oldest, lte: today },
      },
      include: {
        punches: { orderBy: { checkInTime: "asc" } },
      },
      orderBy: { date: "desc" },
    });
    const displayLogs = await canonicalizeOfficeAttendanceLabels(ctx.prisma, logs);

    const logMap = new Map(
      displayLogs.map((l) => [l.date.toISOString().slice(0, 10), l])
    );

    const result = days.map((d) => {
      const key = d.toISOString().slice(0, 10);
      const log = logMap.get(key) || null;
      const isToday = key === today.toISOString().slice(0, 10);
      const dow = d.getUTCDay();
      const isOff = isWeeklyOffDay(dow);

      return {
        date: d,
        dateStr: key,
        formattedDate: d.toLocaleDateString("en-IN", {
          timeZone: "Asia/Kolkata",
          day: "numeric",
          month: "short",
          year: "numeric",
        }),
        dayName: d.toLocaleDateString("en-IN", {
          timeZone: "Asia/Kolkata",
          weekday: "short",
        }),
        fullDayName: d.toLocaleDateString("en-IN", {
          timeZone: "Asia/Kolkata",
          weekday: "long",
        }),
        isToday,
        isWeeklyOff: isOff,
        log: log
          ? {
            id: log.id,
            status: log.status,
            checkInTime: log.checkInTime,
            checkOutTime: log.checkOutTime,
            checkInAddress: log.checkInAddress,
            checkOutAddress: log.checkOutAddress,
            totalHours: log.totalHours,
            withinGeofence: log.withinGeofence,
            notes: log.notes,
            punches: log.punches ?? [],
            isAutoCheckedOut: Boolean(
              log.checkOutTime && log.notes?.includes("Auto checked out")
            ),
          }
          : null,
      };
    });

    return result;
  }),

  myMonth: protectedProcedure
    .input(myAttendanceMonthSchema)
    .query(async ({ ctx, input }) => {
      const employeeId = resolveEmployeeId(ctx);
      let start: Date;
      let end: Date;
      if (input.days) {
        start = new Date(Date.now() - input.days * 24 * 60 * 60 * 1000);
        end = new Date(Date.now() + 24 * 60 * 60 * 1000);
      } else {
        start = new Date(Date.UTC(input.year, input.month - 1, 1));
        end = new Date(Date.UTC(input.year, input.month, 0, 23, 59, 59, 999));
      }

      return buildEmployeeMonthAttendance(ctx.prisma, employeeId, start, end);
    }),

  forEmployeeMonth: protectedProcedure
    .input(employeeAttendanceSchema)
    .query(async ({ ctx, input }) => {
      await assertCanViewSensitive(ctx, input.employeeId);
      let start: Date;
      let end: Date;
      if (input.days) {
        start = new Date(Date.now() - input.days * 24 * 60 * 60 * 1000);
        end = new Date(Date.now() + 24 * 60 * 60 * 1000);
      } else {
        start = new Date(Date.UTC(input.year, input.month - 1, 1));
        end = new Date(Date.UTC(input.year, input.month, 0, 23, 59, 59, 999));
      }

      return buildEmployeeMonthAttendance(ctx.prisma, input.employeeId, start, end);
    }),

  forEmployeeHistory: protectedProcedure
    .input(employeeAttendanceHistorySchema)
    .query(async ({ ctx, input }) => {
      await assertCanViewSensitive(ctx, input.employeeId);

      const where: {
        employeeId: string;
        date?: { gte: Date; lte: Date };
      } = { employeeId: input.employeeId };

      if (input.year != null && input.month != null) {
        where.date = {
          gte: new Date(Date.UTC(input.year, input.month - 1, 1)),
          lte: new Date(Date.UTC(input.year, input.month, 0)),
        };
      } else if (input.year != null) {
        where.date = {
          gte: new Date(Date.UTC(input.year, 0, 1)),
          lte: new Date(Date.UTC(input.year, 11, 31)),
        };
      }

      const [logs, total, allForStats] = await Promise.all([
        ctx.prisma.attendanceLog.findMany({
          where,
          include: {
            punches: { orderBy: { checkInTime: "asc" } },
          },
          orderBy: { date: "desc" },
          skip: (input.page - 1) * input.pageSize,
          take: input.pageSize,
        }),
        ctx.prisma.attendanceLog.count({ where }),
        ctx.prisma.attendanceLog.findMany({
          where: { employeeId: input.employeeId },
          select: {
            status: true,
            checkInTime: true,
            withinGeofence: true,
          },
        }),
      ]);
      const displayLogs = await canonicalizeOfficeAttendanceLabels(
        ctx.prisma,
        logs
      );

      return {
        logs: displayLogs,
        total,
        page: input.page,
        pageSize: input.pageSize,
        totalPages: Math.ceil(total / input.pageSize),
        allTimeSummary: summarizeLogs(allForStats),
      };
    }),

  checkIn: protectedProcedure
    .input(checkInOutSchema)
    .mutation(async ({ ctx, input }) => {
      // Session employee only — never trust a client-supplied employee id
      const employeeId = resolveEmployeeId(ctx);
      enforcePunchRateLimit(employeeId, ctx.ip);

      if (input.isMockLocation) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Mock location detected. Please turn off fake GPS.",
        });
      }
      if ((input.lat === 0 && input.lng === 0) || Math.abs(input.lat) > 90 || Math.abs(input.lng) > 180) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Invalid GPS location. Please enable GPS and try again.",
        });
      }

      const today = startOfDayUTC(new Date());
      const orgId = ctx.session.user.organizationId || "org_default_realty";
      // Parallel independent reads (geofence uses Haversine + cached office)
      const [existing, geo, firstHalfDaySlot, compSettings] = await Promise.all([
        ctx.prisma.attendanceLog.findUnique({
          where: { employeeId_date: { employeeId, date: today } },
        }),
        resolvePunchGeofence(ctx.prisma, employeeId, input.lat, input.lng, input.accuracyM),
        getApprovedHalfDaySlot(ctx.prisma, employeeId, today),
        ctx.prisma.companySettings.findFirst({
          where: { organizationId: orgId },
        }),
      ]);

      // Idempotent: already on duty → acknowledge the repeated tap.
      if (existing?.checkInTime && !existing.checkOutTime) {
        const punchTiming = getPunchTimingCategory(existing.checkInTime);
        const quote = getRandomMotivationalQuote(punchTiming);
        return {
          success: true,
          punchTiming,
          status: existing.status,
          quote,
        };
      }
      if (existing?.status === "ON_LEAVE") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "You are marked ON_LEAVE for today",
        });
      }

      // Server-computed geofence only — ignore any client withinGeofence/distance/address
      const workLocation = geo.matched;
      const withinGeofence = geo.withinGeofence;

      if (!withinGeofence || !workLocation) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `You are outside the boundary (~${Math.round(geo.distanceM)}m away).`,
        });
      }

      const now = new Date(); // SERVER time
      const istHour = getISTDateParts(now).hour;
      if (istHour >= 19) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Clock-in is not allowed after 7:00 PM. Office shift timing is 10:00 AM to 07:00 PM.",
        });
      }

      const isFirstPunch = !existing?.checkInTime;
      const halfDaySlot = isFirstPunch ? firstHalfDaySlot : null;
      const status =
        !isFirstPunch && existing
          ? existing.status
          : halfDaySlot
            ? "HALF_DAY"
            : statusFromFirstCheckIn(
              now,
              compSettings?.lateCheckInTime,
              compSettings?.halfDayCheckInTime
            );

      const finalAddress = workLocation.name;
      const meta = reviewNotes({
        accuracyM: input.accuracyM,
        isMock: input.isMockLocation,
        withinGeofence,
      });
      let logNotes: string | null =
        workLocation.source === "ASSIGNED"
          ? `Site punch-in: ${workLocation.name}`
          : "Office punch-in";
      if (existing?.checkOutTime) {
        const reNote = `Re-punch in at ${formatTimeIST(now)}`;
        logNotes = existing.notes ? `${existing.notes} · ${reNote}` : reNote;
      }
      if (meta) logNotes = logNotes ? `${logNotes} · ${meta}` : meta;

      const locationData = {
        checkInTime: existing?.checkInTime ?? now,
        checkInLat: existing?.checkInLat ?? input.lat,
        checkInLng: existing?.checkInLng ?? input.lng,
        checkInAddress: existing?.checkInAddress ?? finalAddress,
        checkOutTime: null as Date | null,
        checkOutLat: null as number | null,
        checkOutLng: null as number | null,
        checkOutAddress: null as string | null,
        withinGeofence,
        status,
        notes: logNotes,
      };

      const punchData = {
        checkInTime: now,
        checkInAddress: finalAddress,
      };

      let log: { id: string };
      try {
        if (existing) {
          const claimed = await ctx.prisma.$transaction(async (tx) => {
            const updated = await tx.attendanceLog.updateMany({
              where: { id: existing.id, checkOutTime: existing.checkOutTime },
              data: locationData,
            });
            if (updated.count === 0) return false;
            await tx.attendancePunch.create({
              data: { ...punchData, attendanceLogId: existing.id },
            });
            return true;
          });
          if (!claimed) return { success: true };
          log = { id: existing.id };
        } else {
          log = await ctx.prisma.attendanceLog.create({
            data: {
              employeeId,
              date: today,
              ...locationData,
              punches: { create: punchData },
            },
            select: { id: true },
          });
        }
      } catch (err: unknown) {
        const isUniqueConflict =
          typeof err === "object" &&
          err !== null &&
          "code" in err &&
          err.code === "P2002";
        if (!isUniqueConflict) throw err;
        // Unique employee+date race — re-read and treat as idempotent if already in.
        const again = await ctx.prisma.attendanceLog.findUnique({
          where: { employeeId_date: { employeeId, date: today } },
        });
        if (again?.checkInTime && !again.checkOutTime) return { success: true };
        throw err;
      }

      schedulePunchLocationWork(ctx, {
        employeeId,
        logId: log.id,
        lat: input.lat,
        lng: input.lng,
        accuracyM: input.accuracyM,
        withinGeofence,
        capturedAt: now,
        direction: "in",
        checkInTime: now,
        address: finalAddress,
      });

      scheduleAfterResponse(ctx, async () => {
        try {
          const { notifyPunchDetails, notifyOutsideGeofence } = await import(
            "../lib/email"
          );
          const emp = await ctx.prisma.employee.findUnique({
            where: { id: employeeId },
            select: {
              email: true,
              firstName: true,
              lastName: true,
              employeeCode: true,
              manager: { select: { email: true } },
            },
          });
          if (emp) {
            const name = `${emp.firstName} ${emp.lastName}`;
            await notifyPunchDetails({
              employeeName: name,
              employeeEmail: emp.email,
              employeeCode: emp.employeeCode,
              checkInTime: now,
              status: !isFirstPunch
                ? "RE-PUNCH IN"
                : halfDaySlot
                  ? "HALF DAY (APPROVED LEAVE)"
                  : status,
              address: finalAddress,
              withinGeofence,
              managerEmail: emp.manager?.email,
            });
            if (!withinGeofence) {
              await notifyOutsideGeofence({
                employeeName: name,
                employeeEmail: emp.email,
                employeeCode: emp.employeeCode,
                checkInTime: now,
                address: finalAddress,
                managerEmail: emp.manager?.email,
              });
            }
          }
        } catch (err) {
          console.error(
            "[attendance.checkIn] email notify failed:",
            err instanceof Error ? err.name : "Unknown error"
          );
        }
      });
      scheduleAfterResponse(ctx, async () => scheduleSheetSync(ctx.prisma, today));

      const punchTiming = getPunchTimingCategory(now);
      const quote = getRandomMotivationalQuote(punchTiming);

      return {
        success: true,
        punchTiming,
        status,
        quote,
      };
    }),

  checkOut: protectedProcedure
    .input(checkInOutSchema)
    .mutation(async ({ ctx, input }) => {
      const employeeId = resolveEmployeeId(ctx);
      enforcePunchRateLimit(employeeId, ctx.ip);

      if (input.isMockLocation) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Fake GPS / Mock Location detected! Please disable mock location apps in your device settings to clock out.",
        });
      }
      if ((input.lat === 0 && input.lng === 0) || Math.abs(input.lat) > 90 || Math.abs(input.lng) > 180) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Invalid GPS coordinates detected. Please turn on device GPS for an accurate location fix.",
        });
      }

      const today = startOfDayUTC(new Date());
      const existing = await ctx.prisma.attendanceLog.findUnique({
        where: { employeeId_date: { employeeId, date: today } },
      });

      if (!existing?.checkInTime) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Check in first before checking out",
        });
      }
      // Idempotent: already punched out → acknowledge the repeated tap.
      if (existing.checkOutTime) {
        return { success: true };
      }
      const checkInTime = existing.checkInTime;
      const now = new Date(); // SERVER time

      // Fetch all existing punches to guard against accidental immediate double-tap clock-out
      // and compute accurate total work hours without double counting.
      const existingPunches = await ctx.prisma.attendancePunch.findMany({
        where: { attendanceLogId: existing.id },
        orderBy: { checkInTime: "asc" },
      });

      const latestOpenPunch = existingPunches.filter((p) => !p.checkOutTime).pop();
      const activeSessionStart = latestOpenPunch?.checkInTime ?? checkInTime;
      const elapsedSinceCheckInMs = now.getTime() - activeSessionStart.getTime();
      const MIN_CHECKOUT_AFTER_CHECKIN_MS = 30 * 1000; // 30s server double-tap guard
      if (elapsedSinceCheckInMs < MIN_CHECKOUT_AFTER_CHECKIN_MS) {
        const waitSec = Math.max(
          1,
          Math.ceil((MIN_CHECKOUT_AFTER_CHECKIN_MS - elapsedSinceCheckInMs) / 1000)
        );
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Just clocked in. Please wait ${waitSec}s before clocking out.`,
        });
      }

      let totalWorkMs = 0;
      let hasOpenPunch = false;
      for (const p of existingPunches) {
        const pIn = p.checkInTime.getTime();
        const pOut = p.checkOutTime ? p.checkOutTime.getTime() : now.getTime();
        if (pOut > pIn) {
          totalWorkMs += (pOut - pIn);
        }
        if (!p.checkOutTime) {
          hasOpenPunch = true;
        }
      }
      if (!hasOpenPunch && existingPunches.length === 0) {
        totalWorkMs = Math.max(0, now.getTime() - checkInTime.getTime());
      }

      const cumulativeHours = totalWorkMs / (1000 * 60 * 60);
      const roundedHours = Math.round(cumulativeHours * 100) / 100;

      const orgId = ctx.session.user.organizationId || "org_default_realty";
      const [firstPunch, halfDaySlot, geo, compSettings] = await Promise.all([
        ctx.prisma.attendancePunch.findFirst({
          where: { attendanceLogId: existing.id },
          orderBy: { checkInTime: "asc" },
          select: { checkInTime: true },
        }),
        getApprovedHalfDaySlot(ctx.prisma, employeeId, today),
        resolvePunchGeofence(ctx.prisma, employeeId, input.lat, input.lng, input.accuracyM),
        ctx.prisma.companySettings.findFirst({
          where: { organizationId: orgId },
        }),
      ]);

      const status =
        existing.status === "ON_LEAVE"
          ? existing.status
          : statusAfterCheckOut({
            firstCheckIn: firstPunch?.checkInTime ?? checkInTime,
            cumulativeHours,
            halfDaySlot,
            lateTimeStr: compSettings?.lateCheckInTime,
            halfDayTimeStr: compSettings?.halfDayCheckInTime,
          });
      const earlyCheckOut = isEarlyCheckOut(now, halfDaySlot);

      // Server geofence only — never trust a client-supplied address.
      const outWithinGeofence = geo.withinGeofence;
      const finalOutAddress =
        geo.matched?.name ?? `${input.lat.toFixed(5)}, ${input.lng.toFixed(5)}`;
      const outNote = `Punch out at ${formatTimeIST(now)}`;
      const meta = reviewNotes({
        accuracyM: input.accuracyM,
        isMock: input.isMockLocation,
        withinGeofence: outWithinGeofence,
      });
      let logNotes = existing.notes ? `${existing.notes} · ${outNote}` : outNote;
      if (meta) logNotes = `${logNotes} · ${meta}`;

      const punchedOut = await ctx.prisma.$transaction(async (tx) => {
        const updatedLog = await tx.attendanceLog.updateMany({
          where: { id: existing.id, checkOutTime: null },
          data: {
            checkOutTime: now,
            checkOutLat: input.lat,
            checkOutLng: input.lng,
            checkOutAddress: null,
            totalHours: roundedHours,
            status,
            notes: logNotes,
          },
        });
        if (updatedLog.count === 0) return false;
        const closed = await tx.attendancePunch.updateMany({
          where: { attendanceLogId: existing.id, checkOutTime: null },
          data: {
            checkOutTime: now,
            checkOutAddress: null,
          },
        });
        if (closed.count === 0) {
          await tx.attendancePunch.create({
            data: {
              attendanceLogId: existing.id,
              checkInTime,
              checkInAddress: existing.checkInAddress,
              checkOutTime: now,
              checkOutAddress: null,
            },
          });
        }
        return true;
      });
      if (!punchedOut) return { success: true };

      schedulePunchLocationWork(ctx, {
        employeeId,
        logId: existing.id,
        lat: input.lat,
        lng: input.lng,
        accuracyM: input.accuracyM,
        withinGeofence: outWithinGeofence,
        capturedAt: now,
        direction: "out",
        checkInTime,
        address: geo.matched?.name ?? null,
      });

      scheduleAfterResponse(ctx, async () => {
        try {
          const { notifyCheckOutDetails } = await import("../lib/email");
          const emp = await ctx.prisma.employee.findUnique({
            where: { id: employeeId },
            select: {
              email: true,
              firstName: true,
              lastName: true,
              employeeCode: true,
              manager: { select: { email: true } },
            },
          });
          if (emp) {
            const name = `${emp.firstName} ${emp.lastName}`;
            await notifyCheckOutDetails({
              employeeName: name,
              employeeEmail: emp.email,
              employeeCode: emp.employeeCode,
              checkOutTime: now,
              totalHours: roundedHours,
              address: finalOutAddress,
              managerEmail: emp.manager?.email,
              expectedOutTime: earlyCheckOut
                ? formatClock(shiftEndFor(halfDaySlot))
                : undefined,
            });
          }
        } catch (err) {
          console.error(
            "[attendance.checkOut] email notify failed:",
            err instanceof Error ? err.name : "Unknown error"
          );
        }
      });
      scheduleAfterResponse(ctx, async () => scheduleSheetSync(ctx.prisma, today));

      return { success: true };
    }),

  team: protectedProcedure
    .input(teamAttendanceSchema)
    .query(async ({ ctx, input }) => {
      const role = ctx.session.user.role as Role;
      if (!canViewTeamAttendance(role)) {
        throw new TRPCError({ code: "FORBIDDEN" });
      }

      // Auto clock-out runs via cron — do not block team roster loads

      const orgId = ctx.session.user.organizationId || "org_default_realty";
      const isRange = Boolean(input.startDate && input.endDate);
      const targetDate = startOfDayUTC(input.date ?? new Date());
      const employeeWhere: Record<string, unknown> = {
        organizationId: orgId,
        status: { in: ["ACTIVE", "ON_LEAVE"] },
        role: "EMPLOYEE",
      };

      if (role === "MANAGER") {
        employeeWhere.managerId = resolveEmployeeId(ctx);
      }
      if (input.departmentId) {
        employeeWhere.departmentId = input.departmentId;
      }

      const employees = await ctx.prisma.employee.findMany({
        where: employeeWhere,
        select: {
          id: true,
          firstName: true,
          lastName: true,
          employeeCode: true,
          department: { select: { id: true, name: true } },
          designation: { select: { id: true, title: true } },
        },
        orderBy: { firstName: "asc" },
      });

      // If a date range (e.g. 1 month) is requested, return all attendance logs for that period
      if (isRange) {
        const start = startOfDayUTC(input.startDate!);
        const end = startOfDayUTC(input.endDate!);

        const logs = await ctx.prisma.attendanceLog.findMany({
          where: {
            employeeId: { in: employees.map((e) => e.id) },
            date: { gte: start, lte: end },
            ...(input.outsideGeofenceOnly ? { withinGeofence: false } : {}),
          },
          include: {
            punches: { orderBy: { checkInTime: "asc" } },
          },
          orderBy: [{ date: "desc" }, { checkInTime: "desc" }],
        });

        const displayLogs = await canonicalizeOfficeAttendanceLabels(
          ctx.prisma,
          logs
        );
        const empMap = new Map(employees.map((e) => [e.id, e]));
        const rows = displayLogs
          .map((log) => {
            const employee = empMap.get(log.employeeId);
            if (!employee) return null;
            return {
              employee,
              log,
            };
          })
          .filter((r): r is { employee: (typeof employees)[number]; log: (typeof displayLogs)[number] } => Boolean(r));

        return {
          date: start,
          startDate: input.startDate,
          endDate: input.endDate,
          isRange: true,
          rows,
        };
      }

      const logs = await ctx.prisma.attendanceLog.findMany({
        where: {
          employeeId: { in: employees.map((e) => e.id) },
          date: targetDate,
          ...(input.outsideGeofenceOnly ? { withinGeofence: false } : {}),
        },
        include: {
          punches: { orderBy: { checkInTime: "asc" } },
        },
      });

      const displayLogs = await canonicalizeOfficeAttendanceLabels(
        ctx.prisma,
        logs
      );
      const logByEmployee = new Map(displayLogs.map((l) => [l.employeeId, l]));

      let rows = employees.map((emp) => ({
        employee: emp,
        log: logByEmployee.get(emp.id) ?? null,
      }));

      if (input.outsideGeofenceOnly) {
        rows = rows.filter((r) => r.log && !r.log.withinGeofence);
      }

      return { date: targetDate, isRange: false, rows };
    }),

  /**
   * Returns all attendance entries across employees with date range presets,
   * search query, department filter, status filter, and pagination.
   */
  allEntries: protectedProcedure
    .input(
      z.object({
        range: z
          .enum(["today", "week", "month", "all", "custom"])
          .default("all"),
        startDate: z.coerce.date().optional(),
        endDate: z.coerce.date().optional(),
        departmentId: z.string().optional(),
        status: z
          .enum([
            "PRESENT",
            "LATE",
            "HALF_DAY",
            "ABSENT",
            "ON_LEAVE",
            "HOLIDAY",
          ])
          .optional(),
        outsideGeofenceOnly: z.boolean().optional(),
        search: z.string().optional(),
        page: z.number().int().min(1).default(1),
        pageSize: z.number().int().min(1).max(200).default(50),
      })
    )
    .query(async ({ ctx, input }) => {
      const role = ctx.session.user.role as Role;
      if (!canViewTeamAttendance(role)) {
        throw new TRPCError({ code: "FORBIDDEN" });
      }

      // Auto clock-out runs via cron — do not block allEntries loads

      const today = startOfDayUTC(new Date());

      // Determine date range condition
      let dateFilter: { gte?: Date; lte?: Date } | undefined = undefined;

      if (input.range === "today") {
        dateFilter = { gte: today, lte: today };
      } else if (input.range === "week") {
        const weekAgo = new Date(today);
        weekAgo.setUTCDate(weekAgo.getUTCDate() - 6);
        dateFilter = { gte: weekAgo, lte: today };
      } else if (input.range === "month") {
        const ist = getISTDateParts(today);
        const startOfMonth = new Date(Date.UTC(ist.year, ist.month - 1, 1));
        const endOfMonth = new Date(Date.UTC(ist.year, ist.month, 0));
        dateFilter = { gte: startOfMonth, lte: endOfMonth };
      } else if (input.range === "custom") {
        if (input.startDate || input.endDate) {
          dateFilter = {};
          if (input.startDate) dateFilter.gte = startOfDayUTC(input.startDate);
          if (input.endDate) dateFilter.lte = startOfDayUTC(input.endDate);
        }
      }

      const orgId = ctx.session.user.organizationId || "org_default_realty";
      // Build employee filters - exclude Admin and HR staff
      const employeeWhere: Record<string, unknown> = {
        organizationId: orgId,
        role: "EMPLOYEE",
      };
      if (role === "MANAGER") {
        employeeWhere.managerId = resolveEmployeeId(ctx);
      }
      if (input.departmentId) {
        employeeWhere.departmentId = input.departmentId;
      }
      if (input.search && input.search.trim()) {
        const q = input.search.trim();
        employeeWhere.OR = [
          { firstName: { contains: q, mode: "insensitive" } },
          { lastName: { contains: q, mode: "insensitive" } },
          { employeeCode: { contains: q, mode: "insensitive" } },
        ];
      }

      const logWhere: Record<string, unknown> = {
        employee: employeeWhere,
      };

      if (dateFilter) {
        logWhere.date = dateFilter;
      }
      if (input.status) {
        logWhere.status = input.status;
      }
      if (input.outsideGeofenceOnly) {
        logWhere.withinGeofence = false;
        logWhere.checkInTime = { not: null };
      }

      const [entries, totalCount, statsLogs] = await Promise.all([
        ctx.prisma.attendanceLog.findMany({
          where: logWhere,
          include: {
            employee: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
                employeeCode: true,
                profilePhotoUrl: true,
                department: { select: { id: true, name: true } },
                designation: { select: { id: true, title: true } },
              },
            },
          },
          orderBy: [{ date: "desc" }, { checkInTime: "desc" }],
          skip: (input.page - 1) * input.pageSize,
          take: input.pageSize,
        }),
        ctx.prisma.attendanceLog.count({ where: logWhere }),
        ctx.prisma.attendanceLog.findMany({
          where: logWhere,
          select: {
            status: true,
            checkInTime: true,
            withinGeofence: true,
            totalHours: true,
          },
        }),
      ]);
      const displayEntries = await canonicalizeOfficeAttendanceLabels(
        ctx.prisma,
        entries
      );

      const presentCount = statsLogs.filter((l) =>
        ["PRESENT", "LATE", "HALF_DAY"].includes(l.status)
      ).length;
      const lateCount = statsLogs.filter((l) => l.status === "LATE").length;
      const halfDayCount = statsLogs.filter((l) => l.status === "HALF_DAY").length;
      const absentCount = statsLogs.filter((l) => l.status === "ABSENT").length;
      const outsideCount = statsLogs.filter(
        (l) => l.checkInTime && !l.withinGeofence
      ).length;

      const totalHoursSum = statsLogs.reduce(
        (acc, l) => acc + (l.totalHours || 0),
        0
      );
      const avgHours =
        presentCount > 0 ? Math.round((totalHoursSum / presentCount) * 10) / 10 : 0;

      return {
        entries: displayEntries,
        totalCount,
        page: input.page,
        pageSize: input.pageSize,
        totalPages: Math.max(1, Math.ceil(totalCount / input.pageSize)),
        summary: {
          presentCount,
          lateCount,
          halfDayCount,
          absentCount,
          outsideCount,
          avgHours,
        },
      };
    }),


  locationPing: protectedProcedure
    .input(locationPingSchema)
    .mutation(async ({ ctx, input }) => {
      const employeeId = resolveEmployeeId(ctx);
      enforceEmployeeAndIpRateLimit("location-ping", employeeId, ctx.ip);

      const nowMs = Date.now();
      const capturedMs = input.capturedAt.getTime();
      // Ensure real timestamp: if client clock is drifted or sent invalid fix time, clamp to real current server time
      const realCapturedAt =
        capturedMs > nowMs + MAX_CLOCK_SKEW_MS || nowMs - capturedMs > MAX_PING_AGE_MS
          ? new Date()
          : input.capturedAt;

      const todayLog = await ctx.prisma.attendanceLog.findUnique({
        where: {
          employeeId_date: { employeeId, date: startOfDayUTC(new Date()) },
        },
        select: { checkInTime: true, checkOutTime: true },
      });
      if (!todayLog?.checkInTime || todayLog.checkOutTime) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Location pings are only recorded while punched in",
        });
      }

      const duplicate = await ctx.prisma.locationPing.findFirst({
        where: { employeeId, capturedAt: realCapturedAt },
      });
      if (duplicate) return { success: true };

      // App/browser must not spam — keep ~30 minute spacing between tracking pings
      const recent = await ctx.prisma.locationPing.findFirst({
        where: {
          employeeId,
          capturedAt: { gte: new Date(Date.now() - MIN_TRACKING_PING_GAP_MS) },
        },
        orderBy: { capturedAt: "desc" },
      });
      if (recent) return { success: true };

      const geo = await resolvePunchGeofence(
        ctx.prisma,
        employeeId,
        input.lat,
        input.lng
      );

      let finalAddress = input.address;
      if (!finalAddress || finalAddress.match(/^-?\d+\.\d+,\s*-?\d+\.\d+$/)) {
        try {
          finalAddress = await reverseGeocodePunchAddress(input.lat, input.lng);
        } catch { }
      }
      if (!finalAddress) {
        finalAddress = geo.matched?.name ?? `${input.lat.toFixed(5)}, ${input.lng.toFixed(5)}`;
      }

      await ctx.prisma.locationPing.create({
        data: {
          employeeId,
          lat: input.lat,
          lng: input.lng,
          address: finalAddress,
          accuracyM: input.accuracyM ?? null,
          withinGeofence: geo.withinGeofence,
          capturedAt: realCapturedAt,
        },
      });
      return { success: true };
    }),

  savePushSubscription: protectedProcedure
    .input(
      z.object({
        endpoint: z.string().url().max(2000),
        p256dh: z.string().min(1).max(500),
        auth: z.string().min(1).max(500),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const employeeId = resolveEmployeeId(ctx);
      await ctx.prisma.pushSubscription.upsert({
        where: { endpoint: input.endpoint },
        update: { employeeId, p256dh: input.p256dh, auth: input.auth },
        create: { employeeId, ...input },
      });
      return { ok: true };
    }),

  myLocationPings: protectedProcedure
    .input(
      z.object({
        date: z.coerce.date().optional(),
        limit: z.number().int().min(1).max(100).default(48),
      })
    )
    .query(async ({ ctx, input }) => {
      const employeeId = resolveEmployeeId(ctx);
      const day = input.date ? startOfDayUTC(input.date) : startOfDayUTC(new Date());
      const next = new Date(day);
      next.setUTCDate(next.getUTCDate() + 1);

      return ctx.prisma.locationPing.findMany({
        where: {
          employeeId,
          capturedAt: { gte: day, lt: next },
        },
        orderBy: { capturedAt: "desc" },
        take: input.limit,
      });
    }),

  employeeLocationPings: protectedProcedure
    .input(
      z.object({
        employeeId: z.string(),
        date: z.coerce.date().optional(),
        limit: z.number().int().min(1).max(100).default(48),
      })
    )
    .query(async ({ ctx, input }) => {
      await assertCanViewSensitive(ctx, input.employeeId);
      const day = input.date
        ? startOfDayUTC(input.date)
        : startOfDayUTC(new Date());
      const next = new Date(day);
      next.setUTCDate(next.getUTCDate() + 1);

      return ctx.prisma.locationPing.findMany({
        where: {
          employeeId: input.employeeId,
          capturedAt: { gte: day, lt: next },
        },
        orderBy: { capturedAt: "desc" },
        take: input.limit,
      });
    }),

  allLocationPings: protectedProcedure
    .input(
      z.object({
        date: z.coerce.date().optional(),
        employeeId: z.string().optional(),
        limit: z.number().int().min(1).max(200).default(100),
      })
    )
    .query(async ({ ctx, input }) => {
      const role = (ctx.session!.user.role ?? "EMPLOYEE") as Role;
      if (!canViewTeamAttendance(role)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "You do not have permission to view team location tracking.",
        });
      }

      const day = input.date
        ? startOfDayUTC(input.date)
        : startOfDayUTC(new Date());
      const next = new Date(day);
      next.setUTCDate(next.getUTCDate() + 1);

      const orgId = ctx.session.user.organizationId || "org_default_realty";
      return ctx.prisma.locationPing.findMany({
        where: {
          employeeId: input.employeeId || undefined,
          capturedAt: { gte: day, lt: next },
          employee: {
            organizationId: orgId,
            role: "EMPLOYEE",
            ...(role === "MANAGER"
              ? { managerId: resolveEmployeeId(ctx) }
              : {}),
          },
        },
        include: {
          employee: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              employeeCode: true,
              department: { select: { name: true } },
              designation: { select: { title: true } },
            },
          },
        },
        orderBy: { capturedAt: "desc" },
        take: input.limit,
      });
    }),

  livePersonnelOverview: protectedProcedure
    .input(z.object({ date: z.coerce.date().optional() }).optional())
    .query(async ({ ctx, input }) => {
      const role = (ctx.session!.user.role ?? "EMPLOYEE") as Role;
      if (!canViewTeamAttendance(role)) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Forbidden" });
      }
      const day = input?.date ? startOfDayUTC(input.date) : startOfDayUTC(new Date());
      const next = new Date(day);
      next.setUTCDate(next.getUTCDate() + 1);

      const orgId = ctx.session.user.organizationId || "org_default_realty";
      const employees = await ctx.prisma.employee.findMany({
        where: {
          organizationId: orgId,
          status: "ACTIVE",
          role: "EMPLOYEE",
          ...(role === "MANAGER" ? { managerId: resolveEmployeeId(ctx) } : {}),
        },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          employeeCode: true,
          email: true,
          role: true,
          workLocationName: true,
          workLocationLat: true,
          workLocationLng: true,
          assignedLocations: true,
          department: { select: { name: true } },
          designation: { select: { title: true } },
        },
        orderBy: { firstName: "asc" },
      });

      const empIds = employees.map((e) => e.id);

      const [todayLogs, latestPings] = await Promise.all([
        empIds.length === 0
          ? Promise.resolve([])
          : ctx.prisma.attendanceLog.findMany({
            where: { date: day, employeeId: { in: empIds } },
            select: {
              id: true,
              date: true,
              employeeId: true,
              status: true,
              checkInTime: true,
              checkInLat: true,
              checkInLng: true,
              checkInAddress: true,
              checkOutTime: true,
              checkOutLat: true,
              checkOutLng: true,
              checkOutAddress: true,
              withinGeofence: true,
              totalHours: true,
              punches: {
                select: {
                  id: true,
                  checkInTime: true,
                  checkOutTime: true,
                  checkInAddress: true,
                  checkOutAddress: true,
                },
                orderBy: { checkInTime: "asc" },
              },
            },
          }),
        empIds.length === 0
          ? Promise.resolve([])
          : ctx.prisma.locationPing.findMany({
            where: {
              employeeId: { in: empIds },
              capturedAt: { gte: day, lt: next },
            },
            orderBy: { capturedAt: "desc" },
            distinct: ["employeeId"],
            select: {
              id: true,
              employeeId: true,
              lat: true,
              lng: true,
              address: true,
              capturedAt: true,
              withinGeofence: true,
              accuracyM: true,
            },
          }),
      ]);

      const logMap = new Map(todayLogs.map((l) => [l.employeeId, l]));
      const pingMap = new Map(latestPings.map((p) => [p.employeeId, p]));

      return employees.map((emp) => {
        const log = logMap.get(emp.id) || null;
        let ping = pingMap.get(emp.id) || null;

        if (!ping && log?.checkInTime && log.checkInLat != null && log.checkInLng != null) {
          ping = {
            id: `checkin-${log.employeeId}`,
            employeeId: log.employeeId,
            lat: log.checkInLat,
            lng: log.checkInLng,
            address: log.checkInAddress,
            capturedAt: log.checkInTime,
            withinGeofence: log.withinGeofence,
            accuracyM: null,
          };
        }
        return {
          employee: emp,
          todayAttendance: log,
          latestPing: ping,
        };
      });
    }),

  /**
   * Report that employee disabled GPS location services / denied permission.
   * Sends immediate alert email to HR Admin and Manager.
   */
  reportLocationDisabled: protectedProcedure
    .input(
      z.object({
        reason: z.string().nullable().optional(),
        deviceInfo: z.string().nullable().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const employeeId = resolveEmployeeId(ctx);
      enforceEmployeeAndIpRateLimit("location-off", employeeId, ctx.ip);

      const emp = await ctx.prisma.employee.findUnique({
        where: { id: employeeId },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          employeeCode: true,
          email: true,
          department: { select: { name: true } },
          manager: { select: { email: true } },
        },
      });

      if (!emp) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Employee not found" });
      }

      scheduleAfterResponse(ctx, async () => {
        try {
          const { notifyLocationDisabledAlert } = await import("../lib/email");
          await notifyLocationDisabledAlert({
            employeeName: `${emp.firstName} ${emp.lastName}`,
            employeeEmail: emp.email,
            employeeCode: emp.employeeCode,
            departmentName: emp.department?.name,
            attemptTime: new Date(),
            reason: input.reason || "Device GPS Location Disabled / Permission Denied",
            deviceInfo: input.deviceInfo || null,
            managerEmail: emp.manager?.email,
          });

          // Record null coordinate ping with timestamp
          await ctx.prisma.locationPing.create({
            data: {
              employeeId: emp.id,
              lat: 0.0,
              lng: 0.0,
              address: "Location Services Switched OFF / Disabled",
              accuracyM: null,
              withinGeofence: false,
              capturedAt: new Date(),
            },
          });
        } catch (err) {
          console.error(
            "[attendance.reportLocationDisabled] email send error:",
            err instanceof Error ? err.name : "Unknown error"
          );
        }
      });

      return { success: true, notified: true };
    }),

  /** Bulk import of past attendance (last 6 months) from an Excel sheet */
  importExcel: hrAdminProcedure
    .input(
      z.object({
        rows: z
          .array(
            z.object({
              employeeCode: z.string().optional(),
              email: z.string().optional(),
              date: z.string().optional(),
              checkIn: z.string().optional(),
              checkOut: z.string().optional(),
              status: z.string().optional(),
            })
          )
          .max(20000),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const STATUSES = ["PRESENT", "LATE", "HALF_DAY", "ABSENT", "ON_LEAVE", "HOLIDAY"] as const;
      const today = startOfDayUTC();
      const minDate = new Date(today);
      minDate.setUTCMonth(minDate.getUTCMonth() - 6);

      const orgId = ctx.session.user.organizationId || "org_default_realty";
      const employees = await ctx.prisma.employee.findMany({
        where: { organizationId: orgId },
        select: { id: true, employeeCode: true, email: true },
      });
      const byCode = new Map(employees.map((e) => [e.employeeCode.toUpperCase(), e.id]));
      const byEmail = new Map(employees.map((e) => [e.email.toLowerCase(), e.id]));

      let imported = 0;
      const errors: { row: number; message: string }[] = [];
      const records: {
        employeeId: string;
        date: Date;
        checkInTime: Date | null;
        checkOutTime: Date | null;
        status: (typeof STATUSES)[number];
        totalHours: number | null;
      }[] = [];

      for (const [i, row] of input.rows.entries()) {
        const rowNo = i + 2;
        const employeeId =
          byCode.get(row.employeeCode?.trim().toUpperCase() ?? "") ??
          byEmail.get(row.email?.trim().toLowerCase() ?? "");
        if (!employeeId) {
          errors.push({ row: rowNo, message: "Employee not found (check Employee Code / Email)" });
          continue;
        }

        const isoDate = parseExcelDate(row.date);
        if (!isoDate) {
          errors.push({ row: rowNo, message: `Invalid Date "${row.date ?? ""}"` });
          continue;
        }
        const date = startOfDayUTC(isoDate);
        if (date < minDate || date > today) {
          errors.push({ row: rowNo, message: `Date ${isoDate} is not within the last 6 months` });
          continue;
        }

        const inTime = parseExcelTime(row.checkIn);
        const outTime = parseExcelTime(row.checkOut);
        const checkInTime = inTime ? istDateTime(isoDate, inTime) : null;
        const checkOutTime = outTime ? istDateTime(isoDate, outTime) : null;
        if (checkInTime && checkOutTime && checkOutTime <= checkInTime) {
          errors.push({ row: rowNo, message: "Check Out must be after Check In" });
          continue;
        }

        const statusRaw = row.status?.trim().toUpperCase().replace(/\s+/g, "_");
        if (statusRaw && !STATUSES.includes(statusRaw as (typeof STATUSES)[number])) {
          errors.push({ row: rowNo, message: `Invalid Status "${row.status}"` });
          continue;
        }
        const status =
          (statusRaw as (typeof STATUSES)[number] | undefined) ??
          (checkInTime ? attendanceStatusFromCheckIn(checkInTime) : "ABSENT");

        records.push({
          employeeId,
          date,
          checkInTime,
          checkOutTime,
          status,
          totalHours:
            checkInTime && checkOutTime
              ? Math.round(((checkOutTime.getTime() - checkInTime.getTime()) / 3600000) * 100) / 100
              : null,
        });
      }

      for (let i = 0; i < records.length; i += 100) {
        const batch = records.slice(i, i + 100);
        await ctx.prisma.$transaction(
          batch.map((r) =>
            ctx.prisma.attendanceLog.upsert({
              where: { employeeId_date: { employeeId: r.employeeId, date: r.date } },
              create: r,
              update: {
                checkInTime: r.checkInTime,
                checkOutTime: r.checkOutTime,
                status: r.status,
                totalHours: r.totalHours,
              },
            })
          )
        );
        imported += batch.length;
      }

      return { imported, errors };
    }),

  /**
   * Admin / HR procedure to regularise an employee's attendance record.
   * Converts Half Day / Absent / Late to Full Day (Present) or adjust status and hours.
   * Stores regularisation notes and reason clearly.
   */
  regularise: hrAdminProcedure
    .input(
      z.object({
        employeeId: z.string().min(1),
        date: z.string().min(1), // "YYYY-MM-DD" or ISO string
        status: z.enum(["PRESENT", "HALF_DAY", "LATE", "ABSENT", "ON_LEAVE"]),
        totalHours: z.number().min(0).max(24).optional().nullable(),
        checkInTime: z.string().optional().nullable(),
        checkOutTime: z.string().optional().nullable(),
        reason: z.string().min(2, "Reason for regularisation is required"),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const actor = ctx.session.user;
      const targetDate = startOfDayUTC(input.date);

      // Verify employee exists
      const emp = await ctx.prisma.employee.findUnique({
        where: { id: input.employeeId },
        select: { id: true, firstName: true, lastName: true, employeeCode: true },
      });
      if (!emp) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Employee not found" });
      }

      const adminName = actor.name || "Admin/HR";
      const cleanReason = input.reason.trim();
      const regulariseTag = `[Regularised: ${cleanReason} (by ${adminName} on ${new Date().toISOString().slice(0, 10)})]`;

      // Parse checkIn and checkOut
      const datePart = input.date.slice(0, 10);
      const [y, m, d] = datePart.split("-").map(Number);

      let checkInDate: Date | null = null;
      let checkOutDate: Date | null = null;

      if (input.checkInTime) {
        if (input.checkInTime.includes("T")) {
          checkInDate = new Date(input.checkInTime);
        } else if (input.checkInTime.includes(":")) {
          const [hh, mm] = input.checkInTime.split(":").map(Number);
          // IST is UTC+5:30
          checkInDate = new Date(Date.UTC(y, m - 1, d, hh - 5, mm - 30));
        }
      }

      if (input.checkOutTime) {
        if (input.checkOutTime.includes("T")) {
          checkOutDate = new Date(input.checkOutTime);
        } else if (input.checkOutTime.includes(":")) {
          const [hh, mm] = input.checkOutTime.split(":").map(Number);
          checkOutDate = new Date(Date.UTC(y, m - 1, d, hh - 5, mm - 30));
        }
      }

      // Default times if converting to PRESENT and no punch was recorded
      if (input.status === "PRESENT" || input.status === "LATE" || input.status === "HALF_DAY") {
        if (!checkInDate) {
          // Standard check-in 10:00 AM IST (04:30 UTC)
          checkInDate = new Date(Date.UTC(y, m - 1, d, 4, 30, 0));
        }
        if (!checkOutDate && (input.status === "PRESENT" || input.status === "LATE")) {
          // Standard check-out 07:00 PM IST (13:30 UTC)
          checkOutDate = new Date(Date.UTC(y, m - 1, d, 13, 30, 0));
        } else if (!checkOutDate && input.status === "HALF_DAY") {
          // Half day check-out 02:30 PM IST (09:00 UTC)
          checkOutDate = new Date(Date.UTC(y, m - 1, d, 9, 0, 0));
        }
      }

      const defaultHours =
        input.status === "PRESENT" || input.status === "LATE"
          ? 9.0
          : input.status === "HALF_DAY"
            ? 4.5
            : 0.0;

      const totalHours =
        input.totalHours != null
          ? input.totalHours
          : checkInDate && checkOutDate
            ? Math.round(
              ((checkOutDate.getTime() - checkInDate.getTime()) / (1000 * 60 * 60)) * 10
            ) / 10
            : defaultHours;

      // Find existing log for employee and date
      const existing = await ctx.prisma.attendanceLog.findUnique({
        where: {
          employeeId_date: {
            employeeId: input.employeeId,
            date: targetDate,
          },
        },
      });

      let updatedLog;
      if (existing) {
        const mergedNotes = existing.notes
          ? `${regulariseTag}\n${existing.notes}`
          : regulariseTag;

        updatedLog = await ctx.prisma.attendanceLog.update({
          where: { id: existing.id },
          data: {
            status: input.status,
            totalHours: input.status === "ABSENT" || input.status === "ON_LEAVE" ? 0 : totalHours,
            checkInTime: input.status === "ABSENT" || input.status === "ON_LEAVE" ? null : (checkInDate ?? existing.checkInTime),
            checkOutTime: input.status === "ABSENT" || input.status === "ON_LEAVE" ? null : (checkOutDate ?? existing.checkOutTime),
            withinGeofence: true,
            notes: mergedNotes,
          },
        });
      } else {
        updatedLog = await ctx.prisma.attendanceLog.create({
          data: {
            employeeId: input.employeeId,
            date: targetDate,
            status: input.status,
            totalHours: input.status === "ABSENT" || input.status === "ON_LEAVE" ? 0 : totalHours,
            checkInTime: input.status === "ABSENT" || input.status === "ON_LEAVE" ? null : checkInDate,
            checkOutTime: input.status === "ABSENT" || input.status === "ON_LEAVE" ? null : checkOutDate,
            withinGeofence: true,
            notes: regulariseTag,
          },
        });
      }

      return {
        success: true,
        message: `Attendance regularised to ${input.status} for ${emp.firstName} ${emp.lastName}`,
        log: updatedLog,
      };
    }),

  /**
   * Complete daily location and timestamp breadcrumb trace for an employee.
   * Bundles check-in, check-out, interval pings, and assigned site for full map replay.
   */
  employeeDailyMapTrace: protectedProcedure
    .input(
      z.object({
        employeeId: z.string(),
        date: z.coerce.date().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      await assertCanViewSensitive(ctx, input.employeeId);

      const day = input.date ? startOfDayUTC(input.date) : startOfDayUTC(new Date());
      const next = new Date(day);
      next.setUTCDate(next.getUTCDate() + 1);

      const [emp, settings, log] = await Promise.all([
        ctx.prisma.employee.findUnique({
          where: { id: input.employeeId },
          select: {
            id: true,
            firstName: true,
            lastName: true,
            employeeCode: true,
            email: true,
            workLocationName: true,
            workLocationLat: true,
            workLocationLng: true,
            assignedLocations: true,
            department: { select: { name: true } },
            designation: { select: { title: true } },
          },
        }),
        ctx.prisma.companySettings.findUnique({
          where: { id: "singleton" },
        }),
        ctx.prisma.attendanceLog.findUnique({
          where: {
            employeeId_date: {
              employeeId: input.employeeId,
              date: day,
            },
          },
          include: {
            punches: { orderBy: { checkInTime: "asc" } },
          },
        }),
      ]);

      if (!emp) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Employee not found" });
      }

      const pings = await ctx.prisma.locationPing.findMany({
        where: {
          employeeId: input.employeeId,
          capturedAt: { gte: day, lt: next },
        },
        orderBy: { capturedAt: "asc" },
      });

      type TraceEvent = {
        id: string;
        type: "CHECK_IN" | "PING" | "CHECK_OUT";
        time: Date;
        lat: number;
        lng: number;
        address: string;
        withinGeofence: boolean;
        notes?: string | null;
      };

      const events: TraceEvent[] = [];
      const punchTimesMs: number[] = [];

      // 1. Map all punch-in and punch-out events from punches table
      const punches = log?.punches ?? [];
      if (punches.length > 0) {
        punches.forEach((p, idx) => {
          if (p.checkInTime) {
            punchTimesMs.push(new Date(p.checkInTime).getTime());
            events.push({
              id: `in-${p.id}`,
              type: "CHECK_IN",
              time: p.checkInTime,
              lat: log?.checkInLat ?? emp.workLocationLat ?? settings?.officeLat ?? 0,
              lng: log?.checkInLng ?? emp.workLocationLng ?? settings?.officeLng ?? 0,
              address: p.checkInAddress || log?.checkInAddress || "Punch In Location",
              withinGeofence: log?.withinGeofence ?? true,
              notes: punches.length > 1 ? `Punch #${idx + 1} In` : log?.notes,
            });
          }
          if (p.checkOutTime) {
            punchTimesMs.push(new Date(p.checkOutTime).getTime());
            events.push({
              id: `out-${p.id}`,
              type: "CHECK_OUT",
              time: p.checkOutTime,
              lat: log?.checkOutLat ?? log?.checkInLat ?? emp.workLocationLat ?? settings?.officeLat ?? 0,
              lng: log?.checkOutLng ?? log?.checkInLng ?? emp.workLocationLng ?? settings?.officeLng ?? 0,
              address: p.checkOutAddress || log?.checkOutAddress || "Punch Out Location",
              withinGeofence: log?.withinGeofence ?? true,
              notes: punches.length > 1 ? `Punch #${idx + 1} Out` : log?.notes,
            });
          }
        });
      } else {
        if (log?.checkInTime && log.checkInLat != null && log.checkInLng != null) {
          punchTimesMs.push(new Date(log.checkInTime).getTime());
          events.push({
            id: `in-${log.id}`,
            type: "CHECK_IN",
            time: log.checkInTime,
            lat: log.checkInLat,
            lng: log.checkInLng,
            address: log.checkInAddress || `${log.checkInLat.toFixed(5)}, ${log.checkInLng.toFixed(5)}`,
            withinGeofence: log.withinGeofence,
            notes: log.notes,
          });
        }
        if (log?.checkOutTime && log.checkOutLat != null && log.checkOutLng != null) {
          punchTimesMs.push(new Date(log.checkOutTime).getTime());
          events.push({
            id: `out-${log.id}`,
            type: "CHECK_OUT",
            time: log.checkOutTime,
            lat: log.checkOutLat,
            lng: log.checkOutLng,
            address: log.checkOutAddress || `${log.checkOutLat.toFixed(5)}, ${log.checkOutLng.toFixed(5)}`,
            withinGeofence: log.withinGeofence,
            notes: log.notes,
          });
        }
      }

      // 2. Periodic GPS Tracking Pings (deduplicated against punch-in/out and spam clusters)
      let lastPingTimeMs = 0;
      for (const p of pings) {
        const pingTimeMs = new Date(p.capturedAt).getTime();

        // Skip pings that coincide with any punch-in or punch-out within 60 seconds
        const coincidesWithPunch = punchTimesMs.some((pt) => Math.abs(pingTimeMs - pt) < 60_000);
        if (coincidesWithPunch) continue;

        // Skip rapid clustered pings closer than 10 minutes from each other
        if (lastPingTimeMs > 0 && Math.abs(pingTimeMs - lastPingTimeMs) < 10 * 60_000) continue;

        lastPingTimeMs = pingTimeMs;
        events.push({
          id: `ping-${p.id}`,
          type: "PING",
          time: p.capturedAt,
          lat: p.lat,
          lng: p.lng,
          address: p.address || `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`,
          withinGeofence: p.withinGeofence,
        });
      }

      events.sort((a, b) => new Date(a.time).getTime() - new Date(b.time).getTime());

      return {
        employee: emp,
        settings,
        log,
        events,
      };
    }),

  /**
   * Employee view: monthly regularisation quota (max 3/month) + submitted requests.
   */
  myRegularisations: protectedProcedure
    .input(
      z
        .object({
          year: z.number().int().min(2000).max(2100).optional(),
          month: z.number().int().min(1).max(12).optional(),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      const employeeId = resolveEmployeeId(ctx);
      await ensureAttendanceRegularisationTable(ctx.prisma);

      const ist = getISTDateParts(new Date());
      const year = input?.year ?? ist.year;
      const month = input?.month ?? ist.month;

      const [quota, monthRows, recentRows] = await Promise.all([
        getMonthlyRegularisationQuota(ctx.prisma, employeeId, year, month),
        ctx.prisma.$queryRaw<Array<Record<string, unknown>>>`
          SELECT *
          FROM attendance_regularisations
          WHERE employee_id = ${employeeId}
            AND req_year = ${year}
            AND req_month = ${month}
          ORDER BY created_at DESC
        `,
        ctx.prisma.$queryRaw<Array<Record<string, unknown>>>`
          SELECT *
          FROM attendance_regularisations
          WHERE employee_id = ${employeeId}
          ORDER BY created_at DESC
          LIMIT 30
        `,
      ]);

      return {
        year,
        month,
        quota,
        requests: monthRows.map(mapRegularisationRow),
        recentRequests: recentRows.map(mapRegularisationRow),
      };
    }),

  /**
   * Employee applies for attendance regularisation (max 3 per calendar month, remarks mandatory).
   */
  requestRegularisation: protectedProcedure
    .input(requestRegularisationSchema)
    .mutation(async ({ ctx, input }) => {
      const employeeId = resolveEmployeeId(ctx);
      await ensureAttendanceRegularisationTable(ctx.prisma);

      const todayIST = getISTDateString(new Date());
      if (input.date > todayIST) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Future dates cannot be regularised.",
        });
      }

      const targetUtc = startOfDayUTC(input.date);
      const todayUtc = startOfDayUTC(todayIST);
      const diffDays = Math.round((todayUtc.getTime() - targetUtc.getTime()) / 86_400_000);
      if (diffDays > 45) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Regularisation can only be requested for dates within the last 45 days.",
        });
      }

      const [yearStr, monthStr] = input.date.split("-");
      const reqYear = Number(yearStr);
      const reqMonth = Number(monthStr);

      const emp = await ctx.prisma.employee.findUnique({
        where: { id: employeeId },
        select: {
          id: true,
          organizationId: true,
          firstName: true,
          lastName: true,
          employeeCode: true,
          email: true,
          status: true,
          manager: { select: { email: true } },
        },
      });
      if (!emp || !["ACTIVE", "ON_LEAVE"].includes(emp.status)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Only active employees can submit regularisation requests.",
        });
      }

      const id = `reg_${crypto.randomUUID().replace(/-/g, "")}`;
      const orgId = emp.organizationId || ctx.session.user.organizationId || "org_default_realty";
      const cleanRemarks = input.remarks.trim();
      const cleanCategory = input.reasonCategory?.trim() || null;

      let quotaAfter = MONTHLY_REGULARISATION_LIMIT;
      try {
        const regLockKey = `att_reg:${employeeId}:${reqYear}-${reqMonth}`;
        quotaAfter = await ctx.prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${regLockKey}))`;
          const existingForDate = await tx.$queryRaw<Array<{ id: string; status: string }>>`
            SELECT id, status
            FROM attendance_regularisations
            WHERE employee_id = ${employeeId}
              AND attendance_date = ${input.date}
              AND status IN ('PENDING', 'APPROVED')
            LIMIT 1
          `;
          if (existingForDate.length > 0) {
            const st = existingForDate[0].status === "APPROVED" ? "already approved" : "already pending";
            throw new TRPCError({
              code: "CONFLICT",
              message: `A regularisation request for ${input.date} is ${st}.`,
            });
          }

          const countRows = await tx.$queryRaw<Array<{ cnt: bigint | number }>>`
            SELECT COUNT(*)::int AS cnt
            FROM attendance_regularisations
            WHERE employee_id = ${employeeId}
              AND req_year = ${reqYear}
              AND req_month = ${reqMonth}
              AND status IN ('PENDING', 'APPROVED')
          `;
          const used = Number(countRows[0]?.cnt || 0);
          if (used >= MONTHLY_REGULARISATION_LIMIT) {
            const monthLabel = new Date(Date.UTC(reqYear, reqMonth - 1, 1)).toLocaleDateString(
              "en-US",
              { month: "long", year: "numeric", timeZone: "UTC" }
            );
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: `Monthly limit reached (${used}/${MONTHLY_REGULARISATION_LIMIT}): You have already used all ${MONTHLY_REGULARISATION_LIMIT} regularisations for ${monthLabel}.`,
            });
          }

          await tx.$executeRaw`
            INSERT INTO attendance_regularisations (
              id, organization_id, employee_id, attendance_date, req_year, req_month,
              requested_status, requested_check_in, requested_check_out,
              reason_category, remarks, status, created_at, updated_at
            )
            VALUES (
              ${id},
              ${orgId},
              ${employeeId},
              ${input.date},
              ${reqYear},
              ${reqMonth},
              ${input.requestedStatus},
              ${input.checkInTime},
              ${input.checkOutTime},
              ${cleanCategory},
              ${cleanRemarks},
              'PENDING',
              NOW(),
              NOW()
            )
          `;

          return used + 1;
        });
      } catch (err: unknown) {
        if (err instanceof TRPCError) throw err;
        const msg = err instanceof Error ? err.message : "";
        if (msg.includes("23505") || msg.includes("idx_att_reg_unique_active")) {
          throw new TRPCError({
            code: "CONFLICT",
            message: `A regularisation request for ${input.date} already exists.`,
          });
        }
        throw err;
      }

      const empName = `${emp.firstName} ${emp.lastName}`.trim();
      scheduleAfterResponse(ctx, async () => {
        try {
          const { notifyRegularisationApplied } = await import("../lib/email");
          await notifyRegularisationApplied({
            employeeName: empName,
            employeeEmail: emp.email,
            employeeCode: emp.employeeCode,
            date: input.date,
            requestedStatus: input.requestedStatus,
            checkInTime: input.checkInTime,
            checkOutTime: input.checkOutTime,
            reasonCategory: cleanCategory,
            remarks: cleanRemarks,
            usedQuota: quotaAfter,
            limitQuota: MONTHLY_REGULARISATION_LIMIT,
            managerEmail: emp.manager?.email,
          });
        } catch (mailErr) {
          console.error("[attendance.requestRegularisation] email notify failed:", mailErr);
        }

        try {
          const { sendTelegramNotification } = await import("../lib/telegram");
          const statusLabel = input.requestedStatus === "HALF_DAY" ? "Half Day" : "Full Day (Present)";
          const html = [
            `<b>Attendance Regularisation Request</b>`,
            `Employee: <b>${empName}</b> (${emp.employeeCode})`,
            `Date: ${input.date} (${statusLabel})`,
            `Timing: ${input.checkInTime} - ${input.checkOutTime}`,
            cleanCategory ? `Reason: ${cleanCategory}` : null,
            `Remarks: ${cleanRemarks}`,
            `Quota Used: ${quotaAfter}/${MONTHLY_REGULARISATION_LIMIT}`,
          ]
            .filter(Boolean)
            .join("\n");
          await sendTelegramNotification(ctx.prisma, "ATTENDANCE_LEAVE", "notifyLeave", html, orgId);
        } catch (tgErr) {
          console.error("[attendance.requestRegularisation] telegram notify failed:", tgErr);
        }
      });

      return {
        success: true,
        id,
        usedQuota: quotaAfter,
        remainingQuota: Math.max(0, MONTHLY_REGULARISATION_LIMIT - quotaAfter),
        message: `Regularisation request submitted for ${input.date} (${quotaAfter}/${MONTHLY_REGULARISATION_LIMIT} used this month).`,
      };
    }),

  /**
   * Employee cancels their own PENDING regularisation request, freeing the monthly slot.
   */
  cancelRegularisation: protectedProcedure
    .input(z.object({ id: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const employeeId = resolveEmployeeId(ctx);
      await ensureAttendanceRegularisationTable(ctx.prisma);

      const updated = await ctx.prisma.$executeRaw`
        UPDATE attendance_regularisations
        SET status = 'CANCELLED', updated_at = NOW()
        WHERE id = ${input.id}
          AND employee_id = ${employeeId}
          AND status = 'PENDING'
      `;

      if (updated === 0) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Only pending regularisation requests can be cancelled.",
        });
      }

      return { success: true, message: "Regularisation request cancelled." };
    }),

  /**
   * Admin / HR / Attendance-permitted staff / Manager: list regularisation requests.
   */
  listRegularisationRequests: protectedProcedure
    .input(
      z
        .object({
          status: z.enum(["PENDING", "APPROVED", "REJECTED", "ALL"]).default("PENDING"),
          year: z.number().int().min(2000).max(2100).optional(),
          month: z.number().int().min(1).max(12).optional(),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      await ensureAttendanceRegularisationTable(ctx.prisma);
      const actorId = ctx.session.user.id;
      const role = ctx.session.user.role as Role;
      const orgId = ctx.session.user.organizationId || "org_default_realty";

      const [hasAttendancePerm, directReports] = await Promise.all([
        hasModulePermission(ctx.prisma, actorId, role, "attendance"),
        ctx.prisma.employee.findMany({
          where: { organizationId: orgId, managerId: actorId },
          select: { id: true },
        }),
      ]);

      const isFullAdmin = role === "ADMIN" || role === "HR" || hasAttendancePerm;
      const isManagerLead = role === "MANAGER" || directReports.length > 0;

      if (!isFullAdmin && !isManagerLead) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "You do not have permission to view regularisation approvals.",
        });
      }

      const statusFilter = input?.status ?? "PENDING";
      const rows = await ctx.prisma.$queryRaw<Array<Record<string, unknown>>>`
        SELECT r.*
        FROM attendance_regularisations r
        WHERE r.organization_id = ${orgId}
          AND (${statusFilter === "ALL"} OR r.status = ${statusFilter})
          AND (${input?.year == null} OR r.req_year = ${input?.year ?? 0})
          AND (${input?.month == null} OR r.req_month = ${input?.month ?? 0})
        ORDER BY
          CASE WHEN r.status = 'PENDING' THEN 0 ELSE 1 END,
          r.created_at DESC
        LIMIT 200
      `;

      const mapped = rows.map(mapRegularisationRow);
      const directSet = new Set(directReports.map((d) => d.id));
      const scoped = isFullAdmin ? mapped : mapped.filter((r) => directSet.has(r.employeeId));

      if (scoped.length === 0) return [];

      const empIds = [...new Set(scoped.map((r) => r.employeeId))];
      const uniqueDates = [...new Set(scoped.map((r) => r.attendanceDate))].map((d) =>
        startOfDayUTC(d)
      );

      const [employees, existingLogs, usageRows] = await Promise.all([
        ctx.prisma.employee.findMany({
          where: { id: { in: empIds } },
          select: {
            id: true,
            firstName: true,
            lastName: true,
            employeeCode: true,
            email: true,
            profilePhotoUrl: true,
            department: { select: { name: true } },
            designation: { select: { title: true } },
            manager: { select: { id: true, firstName: true, lastName: true } },
          },
        }),
        ctx.prisma.attendanceLog.findMany({
          where: {
            employeeId: { in: empIds },
            date: { in: uniqueDates },
          },
          select: {
            employeeId: true,
            date: true,
            status: true,
            checkInTime: true,
            checkOutTime: true,
            totalHours: true,
          },
        }),
        ctx.prisma.$queryRaw<
          Array<{ employee_id: string; req_year: number; req_month: number; cnt: bigint | number }>
        >`
          SELECT employee_id, req_year, req_month, COUNT(*)::int AS cnt
          FROM attendance_regularisations
          WHERE organization_id = ${orgId}
            AND status IN ('PENDING', 'APPROVED')
          GROUP BY employee_id, req_year, req_month
        `,
      ]);

      const empMap = new Map(employees.map((e) => [e.id, e]));
      const logMap = new Map(
        existingLogs.map((l) => [`${l.employeeId}_${l.date.toISOString().slice(0, 10)}`, l])
      );
      const usageMap = new Map(
        usageRows.map((u) => [`${u.employee_id}_${u.req_year}_${u.req_month}`, Number(u.cnt || 0)])
      );

      return scoped
        .map((req) => {
          const employee = empMap.get(req.employeeId);
          if (!employee) return null;
          const recordedLog = logMap.get(`${req.employeeId}_${req.attendanceDate}`) ?? null;
          const usedInMonth = usageMap.get(`${req.employeeId}_${req.year}_${req.month}`) ?? 0;
          return {
            ...req,
            employee,
            recordedLog,
            monthlyQuotaUsed: usedInMonth,
            monthlyQuotaLimit: MONTHLY_REGULARISATION_LIMIT,
          };
        })
        .filter((item): item is NonNullable<typeof item> => Boolean(item));
    }),

  pendingRegularisationCount: protectedProcedure.query(async ({ ctx }) => {
    await ensureAttendanceRegularisationTable(ctx.prisma);
    const actorId = ctx.session.user.id;
    const role = ctx.session.user.role as Role;
    const orgId = ctx.session.user.organizationId || "org_default_realty";

    const [hasAttendancePerm, directReports] = await Promise.all([
      hasModulePermission(ctx.prisma, actorId, role, "attendance"),
      ctx.prisma.employee.findMany({
        where: { organizationId: orgId, managerId: actorId },
        select: { id: true },
      }),
    ]);

    const isFullAdmin = role === "ADMIN" || role === "HR" || hasAttendancePerm;
    if (isFullAdmin) {
      const rows = await ctx.prisma.$queryRaw<Array<{ cnt: bigint | number }>>`
        SELECT COUNT(*)::int AS cnt
        FROM attendance_regularisations
        WHERE organization_id = ${orgId}
          AND status = 'PENDING'
      `;
      return Number(rows[0]?.cnt || 0);
    }

    if (role === "MANAGER" || directReports.length > 0) {
      const directIds = directReports.map((d) => d.id);
      if (directIds.length === 0) return 0;
      const rows = await ctx.prisma.$queryRaw<Array<{ employee_id: string }>>`
        SELECT employee_id
        FROM attendance_regularisations
        WHERE organization_id = ${orgId}
          AND status = 'PENDING'
      `;
      const set = new Set(directIds);
      return rows.filter((r) => set.has(r.employee_id)).length;
    }

    return 0;
  }),

  /**
   * Admin / HR / Attendance-permitted staff / Manager approves or rejects a pending request.
   * Approving atomically updates/creates AttendanceLog for that date.
   */
  respondRegularisationRequest: protectedProcedure
    .input(respondRegularisationSchema)
    .mutation(async ({ ctx, input }) => {
      await ensureAttendanceRegularisationTable(ctx.prisma);
      const actorId = ctx.session.user.id;
      const actorName = ctx.session.user.name || "Admin/HR";
      const role = ctx.session.user.role as Role;
      const orgId = ctx.session.user.organizationId || "org_default_realty";

      const hasAttendancePerm = await hasModulePermission(ctx.prisma, actorId, role, "attendance");
      const isFullAdmin = role === "ADMIN" || role === "HR" || hasAttendancePerm;

      const reqRows = await ctx.prisma.$queryRaw<Array<Record<string, unknown>>>`
        SELECT *
        FROM attendance_regularisations
        WHERE id = ${input.id}
          AND organization_id = ${orgId}
        LIMIT 1
      `;
      if (reqRows.length === 0) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Regularisation request not found." });
      }

      const reqItem = mapRegularisationRow(reqRows[0]);
      if (reqItem.status !== "PENDING") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `This request has already been ${reqItem.status.toLowerCase()}.`,
        });
      }

      const targetEmp = await ctx.prisma.employee.findUnique({
        where: { id: reqItem.employeeId },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          employeeCode: true,
          email: true,
          managerId: true,
          manager: { select: { email: true } },
        },
      });
      if (!targetEmp) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Employee not found." });
      }

      if (!isFullAdmin) {
        if (targetEmp.managerId !== actorId) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "You can only review regularisation requests for your direct team members.",
          });
        }
      }

      if (reqItem.employeeId === actorId && role !== "ADMIN") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "You cannot approve or reject your own regularisation request.",
        });
      }

      const cleanNote = input.reviewerNote?.trim() || null;

      if (input.action === "REJECT") {
        const updated = await ctx.prisma.$executeRaw`
          UPDATE attendance_regularisations
          SET status = 'REJECTED',
              reviewed_by_id = ${actorId},
              reviewed_by_name = ${actorName},
              reviewer_note = ${cleanNote},
              reviewed_at = NOW(),
              updated_at = NOW()
          WHERE id = ${reqItem.id}
            AND status = 'PENDING'
        `;
        if (updated === 0) {
          throw new TRPCError({ code: "CONFLICT", message: "Request was already processed." });
        }

        const empName = `${targetEmp.firstName} ${targetEmp.lastName}`.trim();
        scheduleAfterResponse(ctx, async () => {
          try {
            const { notifyRegularisationDecision } = await import("../lib/email");
            await notifyRegularisationDecision({
              employeeName: empName,
              employeeEmail: targetEmp.email,
              employeeCode: targetEmp.employeeCode,
              date: reqItem.attendanceDate,
              requestedStatus: reqItem.requestedStatus,
              remarks: reqItem.remarks,
              action: "REJECTED",
              reviewerNote: cleanNote,
              decisionBy: actorName,
              managerEmail: targetEmp.manager?.email,
            });
          } catch (mailErr) {
            console.error("[attendance.respondRegularisation] email error:", mailErr);
          }

          try {
            await sendEmployeePushNotification({
              prisma: ctx.prisma,
              employeeId: targetEmp.id,
              title: "Attendance Regularisation Rejected",
              body: `Your regularisation request for ${reqItem.attendanceDate} was rejected${cleanNote ? `: ${cleanNote}` : "."}`,
              url: "/employee-portal/attendance",
              type: "attendance",
              tag: `reg-decision-${reqItem.id}`,
              dedupeKey: `reg-reject-${reqItem.id}`,
            });
          } catch (pushErr) {
            console.error("[attendance.respondRegularisation] push error:", pushErr);
          }
        });

        return {
          success: true,
          status: "REJECTED" as const,
          message: `Regularisation request rejected for ${empName}.`,
        };
      }

      // APPROVE: atomically update request status & upsert AttendanceLog
      const finalStatus = input.overrideStatus ?? reqItem.requestedStatus;
      const inHHMM = reqItem.requestedCheckIn || "10:00";
      const outHHMM =
        reqItem.requestedCheckOut || (finalStatus === "HALF_DAY" ? "14:30" : "19:00");
      const checkInDate = parseISTDateTime(reqItem.attendanceDate, inHHMM);
      const checkOutDate = parseISTDateTime(reqItem.attendanceDate, outHHMM);
      const rawHours = (checkOutDate.getTime() - checkInDate.getTime()) / (1000 * 60 * 60);
      const totalHours =
        rawHours > 0
          ? Math.round(rawHours * 10) / 10
          : finalStatus === "HALF_DAY"
            ? 4.5
            : 9.0;

      const reasonSummary = [reqItem.reasonCategory, reqItem.remarks].filter(Boolean).join(" — ");
      const todayIST = getISTDateString(new Date());
      const regulariseTag = `[Regularised: ${reasonSummary} (Approved by ${actorName} on ${todayIST})]`;
      const targetDate = startOfDayUTC(reqItem.attendanceDate);

      await ctx.prisma.$transaction(async (tx) => {
        const claimed = await tx.$executeRaw`
          UPDATE attendance_regularisations
          SET status = 'APPROVED',
              requested_status = ${finalStatus},
              reviewed_by_id = ${actorId},
              reviewed_by_name = ${actorName},
              reviewer_note = ${cleanNote},
              reviewed_at = NOW(),
              updated_at = NOW()
          WHERE id = ${reqItem.id}
            AND status = 'PENDING'
        `;
        if (claimed === 0) {
          throw new TRPCError({ code: "CONFLICT", message: "Request was already processed." });
        }

        const existingLog = await tx.attendanceLog.findUnique({
          where: {
            employeeId_date: {
              employeeId: reqItem.employeeId,
              date: targetDate,
            },
          },
        });

        if (existingLog) {
          const mergedNotes = existingLog.notes
            ? `${regulariseTag}\n${existingLog.notes}`
            : regulariseTag;
          await tx.attendanceLog.update({
            where: { id: existingLog.id },
            data: {
              status: finalStatus,
              checkInTime: checkInDate,
              checkOutTime: checkOutDate,
              totalHours,
              withinGeofence: true,
              notes: mergedNotes,
            },
          });
        } else {
          await tx.attendanceLog.create({
            data: {
              employeeId: reqItem.employeeId,
              date: targetDate,
              status: finalStatus,
              checkInTime: checkInDate,
              checkOutTime: checkOutDate,
              totalHours,
              withinGeofence: true,
              notes: regulariseTag,
            },
          });
        }
      });

      const empName = `${targetEmp.firstName} ${targetEmp.lastName}`.trim();
      scheduleAfterResponse(ctx, async () => {
        try {
          const { notifyRegularisationDecision } = await import("../lib/email");
          await notifyRegularisationDecision({
            employeeName: empName,
            employeeEmail: targetEmp.email,
            employeeCode: targetEmp.employeeCode,
            date: reqItem.attendanceDate,
            requestedStatus: finalStatus,
            remarks: reqItem.remarks,
            action: "APPROVED",
            reviewerNote: cleanNote,
            decisionBy: actorName,
            managerEmail: targetEmp.manager?.email,
          });
        } catch (mailErr) {
          console.error("[attendance.respondRegularisation] email error:", mailErr);
        }

        try {
          await sendEmployeePushNotification({
            prisma: ctx.prisma,
            employeeId: targetEmp.id,
            title: "Attendance Regularisation Approved",
            body: `Your regularisation for ${reqItem.attendanceDate} (${finalStatus === "HALF_DAY" ? "Half Day" : "Present"}) was approved by ${actorName}.`,
            url: "/employee-portal/attendance",
            type: "attendance",
            tag: `reg-decision-${reqItem.id}`,
            dedupeKey: `reg-approve-${reqItem.id}`,
          });
        } catch (pushErr) {
          console.error("[attendance.respondRegularisation] push error:", pushErr);
        }

        if (reqItem.attendanceDate === todayIST) {
          await scheduleSheetSync(ctx.prisma, targetDate);
        }
      });

      return {
        success: true,
        status: "APPROVED" as const,
        message: `Attendance regularised to ${finalStatus} for ${empName} (${reqItem.attendanceDate}).`,
      };
    }),
});
