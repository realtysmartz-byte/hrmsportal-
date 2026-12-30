import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  applyLeaveSchema,
  respondLeaveSchema,
  createLeaveTypeSchema,
  updateLeaveTypeSchema,
  countWeekdays,
  listWeekdayDates,
  startOfDayUTC,
  canApproveLeave,
  getISTDateParts,
} from "@realty-smartz/shared";
import type { Role } from "@realty-smartz/shared";
import { hrAdminProcedure, protectedProcedure, router } from "../trpc";
import { assertCanViewSensitive } from "../lib/employee-access";
import { sendEmployeePushNotification } from "../lib/push-notify";

let lastAutoRejectCheckAt = 0;
const ensuredOrgYearBalances = new Map<string, number>();

/**
 * Ensures fresh LeaveBalance rows exist for all active employees in an org for `year`
 * (annual reset on Jan 1 starting at used = 0, allotted = dynamic LeaveType.annualQuota).
 */
export async function ensureYearlyLeaveBalancesForOrg(
  prisma: any,
  organizationId: string,
  year: number
): Promise<void> {
  const orgId = organizationId || "org_default_realty";
  const key = `${orgId}_${year}`;
  const lastMs = ensuredOrgYearBalances.get(key) ?? 0;
  if (Date.now() - lastMs < 5 * 60_000) return;
  ensuredOrgYearBalances.set(key, Date.now());

  try {
    const [employees, leaveTypes] = await Promise.all([
      prisma.employee.findMany({
        where: { organizationId: orgId, status: { in: ["ACTIVE", "ON_LEAVE"] } },
        select: { id: true },
      }),
      prisma.leaveType.findMany({
        where: { organizationId: orgId },
        select: { id: true, annualQuota: true },
      }),
    ]);

    if (!employees.length || !leaveTypes.length) return;

    const existing = await prisma.leaveBalance.findMany({
      where: {
        year,
        employeeId: { in: employees.map((e: any) => e.id) },
      },
      select: { employeeId: true, leaveTypeId: true },
    });

    const existingSet = new Set(existing.map((b: any) => `${b.employeeId}_${b.leaveTypeId}`));
    const missingRows: Array<{
      employeeId: string;
      leaveTypeId: string;
      year: number;
      allotted: number;
      used: number;
      remaining: number;
    }> = [];

    for (const emp of employees) {
      for (const lt of leaveTypes) {
        if (!existingSet.has(`${emp.id}_${lt.id}`)) {
          missingRows.push({
            employeeId: emp.id,
            leaveTypeId: lt.id,
            year,
            allotted: Number(lt.annualQuota || 0),
            used: 0,
            remaining: Number(lt.annualQuota || 0),
          });
        }
      }
    }

    if (missingRows.length > 0) {
      await prisma.leaveBalance.createMany({
        data: missingRows,
        skipDuplicates: true,
      });
    }
  } catch (err) {
    ensuredOrgYearBalances.delete(key);
    console.error("[leave] ensureYearlyLeaveBalancesForOrg failed:", err);
  }
}

async function ensureEmployeeYearLeaveBalances(
  prisma: any,
  employeeId: string,
  organizationId: string,
  year: number
): Promise<void> {
  const orgId = organizationId || "org_default_realty";
  const leaveTypes = await prisma.leaveType.findMany({
    where: { organizationId: orgId },
    select: { id: true, annualQuota: true },
  });
  if (!leaveTypes.length) return;
  await prisma.leaveBalance.createMany({
    data: leaveTypes.map((lt: any) => ({
      employeeId,
      leaveTypeId: lt.id,
      year,
      allotted: Number(lt.annualQuota || 0),
      used: 0,
      remaining: Number(lt.annualQuota || 0),
    })),
    skipDuplicates: true,
  });
}

/**
 * Automatically rejects any leave request that has been pending for more than 24 hours.
 * Atomic conditional update ensures email & push notifications fire strictly ONCE per leave.
 */
export async function autoRejectExpiredLeaves(prisma: any): Promise<number> {
  const nowMs = Date.now();
  if (nowMs - lastAutoRejectCheckAt < 30_000) {
    return 0;
  }
  lastAutoRejectCheckAt = nowMs;

  try {
    const cutoff = new Date(nowMs - 24 * 60 * 60 * 1000); // 24 hours ago
    const expired = await prisma.leaveRequest.findMany({
      where: {
        status: "PENDING",
        appliedAt: { lte: cutoff },
      },
      include: {
        employee: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            manager: { select: { email: true } },
          },
        },
        leaveType: true,
      },
    });

    if (!expired || expired.length === 0) return 0;

    let rejectedCount = 0;
    for (const req of expired) {
      try {
        // Atomic transition from PENDING -> REJECTED so concurrent requests never notify twice
        const claim = await prisma.leaveRequest.updateMany({
          where: { id: req.id, status: "PENDING" },
          data: {
            status: "REJECTED",
            managerStatus: req.managerStatus === "PENDING" ? "REJECTED" : req.managerStatus,
            approverNote: "Auto-rejected: Request was not approved within 24 hours.",
            respondedAt: new Date(),
          },
        });
        if (!claim || claim.count === 0) continue;
        rejectedCount++;

        // 1. Send clean corporate email notification to employee (BCC staff)
        try {
          const { notifyLeaveAutoRejected } = await import("../lib/email");
          await notifyLeaveAutoRejected({
            employeeName: `${req.employee.firstName} ${req.employee.lastName}`,
            employeeEmail: req.employee.email,
            leaveType: req.leaveType.name,
            startDate: req.startDate.toISOString().slice(0, 10),
            endDate: req.endDate.toISOString().slice(0, 10),
            days: req.numberOfDays,
            reason: req.reason,
            managerEmail: req.employee.manager?.email,
          });
        } catch (mailErr) {
          console.error("[leave:autoReject] email error for req", req.id, mailErr);
        }

        // 2. Send push notification to employee (strictly once via dedupeKey)
        try {
          await sendEmployeePushNotification({
            prisma,
            employeeId: req.employee.id,
            title: "Leave Auto-Rejected (24h Expiry)",
            body: `Your leave request for ${req.numberOfDays}d (${req.leaveType.name}) was automatically rejected as it was not approved within 24 hours.`,
            url: "/employee-portal/leave",
            type: "leave",
            tag: `leave-auto-reject-${req.id}`,
            dedupeKey: `leave-auto-reject-${req.id}`,
          });
        } catch (pushErr) {
          console.error("[leave:autoReject] push error for req", req.id, pushErr);
        }
      } catch (itemErr) {
        console.error("[leave:autoReject] failed processing req", req.id, itemErr);
      }
    }

    return rejectedCount;
  } catch (err) {
    console.error("[leave:autoReject] error:", err);
    return 0;
  }
}

export function resolveEmployeeProbationStatus(
  employee: {
    dateOfJoining?: Date | null;
    probationMonths?: number | null;
    probationEndDate?: Date | null;
    createdAt?: Date | null;
  } | null,
  companyDefaultMonths = 6
) {
  const effectiveMonths =
    employee?.probationMonths !== null && employee?.probationMonths !== undefined
      ? employee.probationMonths
      : companyDefaultMonths;

  let isUnderProbation = false;
  let probationEndDate: Date | null = null;

  if (effectiveMonths <= 0) {
    isUnderProbation = false;
    probationEndDate = employee?.probationEndDate ? new Date(employee.probationEndDate) : null;
  } else if (employee?.probationEndDate) {
    probationEndDate = new Date(employee.probationEndDate);
    isUnderProbation = new Date() < probationEndDate;
  } else if (employee?.dateOfJoining) {
    const joiningDate = new Date(employee.dateOfJoining);
    probationEndDate = new Date(joiningDate);
    probationEndDate.setMonth(probationEndDate.getMonth() + effectiveMonths);
    isUnderProbation = new Date() < probationEndDate;
  } else if (employee?.probationMonths && employee.probationMonths > 0 && employee.createdAt) {
    const base = new Date(employee.createdAt);
    probationEndDate = new Date(base);
    probationEndDate.setMonth(probationEndDate.getMonth() + employee.probationMonths);
    isUnderProbation = new Date() < probationEndDate;
  }

  const remainingDays =
    isUnderProbation && probationEndDate
      ? Math.max(0, Math.ceil((probationEndDate.getTime() - Date.now()) / (1000 * 60 * 60 * 24)))
      : 0;

  return {
    isUnderProbation,
    probationMonths: effectiveMonths,
    companyDefaultMonths,
    isCustomOverride:
      (employee?.probationMonths !== null && employee?.probationMonths !== undefined) ||
      Boolean(employee?.probationEndDate),
    probationEndDate,
    remainingDays,
  };
}

export const leaveRouter = router({
  types: protectedProcedure.query(async ({ ctx }) => {
    const orgId = ctx.session.user.organizationId || "org_default_realty";
    return ctx.prisma.leaveType.findMany({
      where: { organizationId: orgId },
      orderBy: { name: "asc" },
    });
  }),

  createType: hrAdminProcedure
    .input(createLeaveTypeSchema)
    .mutation(async ({ ctx, input }) => {
      const orgId = ctx.session.user.organizationId || "org_default_realty";
      const existing = await ctx.prisma.leaveType.findFirst({
        where: { name: input.name, organizationId: orgId },
      });
      if (existing) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "Leave type already exists in this company",
        });
      }

      const leaveType = await ctx.prisma.leaveType.create({
        data: {
          ...input,
          organizationId: orgId,
        },
      });

      const year = new Date().getFullYear();
      const employees = await ctx.prisma.employee.findMany({
        where: { organizationId: orgId, status: { in: ["ACTIVE", "ON_LEAVE"] } },
        select: { id: true, email: true },
      });

      if (employees.length > 0) {
        await ctx.prisma.leaveBalance.createMany({
          data: employees.map((e) => ({
            employeeId: e.id,
            leaveTypeId: leaveType.id,
            year,
            allotted: leaveType.annualQuota,
            used: 0,
            remaining: leaveType.annualQuota,
          })),
          skipDuplicates: true,
        });
      }

      void (async () => {
        try {
          const { notifyPolicyUpdate, getStaffNotifyEmails } = await import("../lib/email");
          const emails: string[] = employees.map((e) => e.email);
          emails.push(...getStaffNotifyEmails());
          await notifyPolicyUpdate({
            title: `New leave type: ${leaveType.name}`,
            summary: `Annual quota: ${leaveType.annualQuota} days. Approval required: ${leaveType.requiresApproval ? "Yes" : "No"}. Carry forward: ${leaveType.carryForwardAllowed ? "Allowed" : "Not allowed"}.`,
            recipientEmails: Array.from(new Set(emails)),
          });
        } catch (err) {
          console.error("[leave] policy email failed:", err);
        }
      })();

      return leaveType;
    }),

  updateType: hrAdminProcedure
    .input(updateLeaveTypeSchema)
    .mutation(async ({ ctx, input }) => {
      const orgId = ctx.session.user.organizationId || "org_default_realty";
      const { id, ...data } = input;
      const existing = await ctx.prisma.leaveType.findFirst({
        where: { id, organizationId: orgId },
      });
      if (!existing) {
        throw new TRPCError({ code: "NOT_FOUND" });
      }
      return ctx.prisma.leaveType.update({ where: { id }, data });
    }),

  deleteType: hrAdminProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const orgId = ctx.session.user.organizationId || "org_default_realty";
      const existing = await ctx.prisma.leaveType.findFirst({
        where: { id: input.id, organizationId: orgId },
      });
      if (!existing) {
        throw new TRPCError({ code: "NOT_FOUND" });
      }
      const pending = await ctx.prisma.leaveRequest.count({
        where: { leaveTypeId: input.id, status: "PENDING" },
      });
      if (pending > 0) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Cannot delete leave type with pending requests",
        });
      }
      await ctx.prisma.leaveBalance.deleteMany({
        where: { leaveTypeId: input.id },
      });
      await ctx.prisma.leaveType.delete({ where: { id: input.id } });
      return { success: true };
    }),

  /**
   * Unified Leave Summary:
   * - 1.5 leaves added every month starting after 6 months probation
   * - Only APPROVED paid leaves deduct from balance
   * - Never goes negative (clamped at >= 0)
   * - Resets Jan 1 (unused leaves lapse at Dec 31)
   */
  mySummary: protectedProcedure.query(async ({ ctx }) => {
    const { year, month } = getISTDateParts(new Date());
    const emp = await ctx.prisma.employee.findUnique({
      where: { id: ctx.session.user.id },
      select: {
        firstName: true,
        lastName: true,
        organizationId: true,
        dateOfJoining: true,
        probationMonths: true,
        probationEndDate: true,
        createdAt: true,
      },
    });
    const orgId = emp?.organizationId || ctx.session.user.organizationId || "org_default_realty";
    await ensureYearlyLeaveBalancesForOrg(ctx.prisma, orgId, year);
    const settings = await ctx.prisma.companySettings.findFirst({
      where: { organizationId: orgId },
      select: { probationMonths: true },
    });
    const probation = resolveEmployeeProbationStatus(emp, settings?.probationMonths ?? 6);

    let eligibleMonths = 0;
    let totalEligibleMonthsInYear = 0;
    if (!probation.isUnderProbation) {
      if (probation.probationEndDate) {
        const probEnd = new Date(probation.probationEndDate);
        const probEndYear = probEnd.getFullYear();
        const probEndMonth = probEnd.getMonth() + 1;
        if (probEndYear < year) {
          eligibleMonths = month;
          totalEligibleMonthsInYear = 12;
        } else if (probEndYear === year) {
          eligibleMonths = Math.max(0, month - probEndMonth + 1);
          totalEligibleMonthsInYear = Math.max(0, 12 - probEndMonth + 1);
        }
      } else {
        eligibleMonths = month;
        totalEligibleMonthsInYear = 12;
      }
    }

    const yearStart = new Date(Date.UTC(year, 0, 1, 0, 0, 0, 0));
    const yearEnd = new Date(Date.UTC(year, 11, 31, 23, 59, 59, 999));
    const [approvedRequests, dbBalances, orgLeaveTypes] = await Promise.all([
      ctx.prisma.leaveRequest.findMany({
        where: {
          employeeId: ctx.session.user.id,
          status: "APPROVED",
          startDate: { gte: yearStart, lte: yearEnd },
        },
        include: { leaveType: { select: { name: true, annualQuota: true } } },
      }),
      ctx.prisma.leaveBalance.findMany({
        where: { employeeId: ctx.session.user.id, year },
        include: { leaveType: { select: { name: true, annualQuota: true } } },
      }),
      ctx.prisma.leaveType.findMany({
        where: { organizationId: orgId },
        select: { name: true, annualQuota: true },
      }),
    ]);

    let requestsUsed = 0;
    let unpaidUsedYear = 0;
    let unpaidUsedMonth = 0;
    for (const r of approvedRequests) {
      const lower = (r.leaveType?.name || "").toLowerCase();
      const isUnpaid =
        (r.leaveType?.annualQuota ?? 0) === 0 ||
        lower.includes("unpaid") ||
        lower.includes("loss of pay") ||
        lower.includes("lop");
      const days = Number(r.numberOfDays || 0);
      if (!isUnpaid) {
        requestsUsed += days;
      } else {
        unpaidUsedYear += days;
        const reqParts = getISTDateParts(new Date(r.startDate));
        if (reqParts.year === year && reqParts.month === month) {
          unpaidUsedMonth += days;
        }
      }
    }

    let balanceUsed = 0;
    let balanceUnpaidUsed = 0;
    for (const b of dbBalances) {
      const lower = (b.leaveType?.name || "").toLowerCase();
      const isUnpaid =
        (b.leaveType?.annualQuota ?? 0) === 0 ||
        lower.includes("unpaid") ||
        lower.includes("loss of pay") ||
        lower.includes("lop");
      if (!isUnpaid) {
        balanceUsed += Number(b.used || 0);
      } else {
        balanceUnpaidUsed += Number(b.used || 0);
      }
    }
    const used = Math.round(Math.max(requestsUsed, balanceUsed) * 10) / 10;
    const unpaidUsed = Math.round(Math.max(unpaidUsedYear, balanceUnpaidUsed) * 10) / 10;
    const unpaidThisMonth = Math.round(unpaidUsedMonth * 10) / 10;

    // Dynamically sum annualQuota across all paid leave types configured in Leave Types settings
    let configuredAnnualQuota = 0;
    for (const lt of orgLeaveTypes) {
      const lower = (lt.name || "").toLowerCase();
      const isUnpaid =
        (lt.annualQuota ?? 0) === 0 ||
        lower.includes("unpaid") ||
        lower.includes("loss of pay") ||
        lower.includes("lop");
      if (!isUnpaid) {
        configuredAnnualQuota += Number(lt.annualQuota || 0);
      }
    }
    const monthlyRate = Math.round((configuredAnnualQuota / 12) * 100) / 100;
    const accrued = Math.round(monthlyRate * eligibleMonths * 10) / 10;
    const annualEntitlement = Math.round(monthlyRate * totalEligibleMonthsInYear * 10) / 10;
    const remaining = Math.max(0, Math.round((accrued - used) * 10) / 10);

    return {
      year,
      month,
      monthlyRate: probation.isUnderProbation ? 0 : monthlyRate,
      probationMonths: probation.probationMonths,
      isUnderProbation: probation.isUnderProbation,
      probationEndDate: probation.probationEndDate,
      eligibleMonths,
      accrued,
      annualEntitlement,
      used,
      remaining,
      unpaidUsed,
      unpaidThisMonth,
    };
  }),

  /**
   * Monthly Leave Policy: 1.5 leaves/month (1.0 Sick + 0.5 Casual),
   * starting after 6 months of joining (probation completion).
   * Unused balances lapse at year-end (Dec 31) and reset fresh on Jan 1.
   */
  myBalances: protectedProcedure.query(async ({ ctx }) => {
    const { year, month } = getISTDateParts(new Date());
    const emp = await ctx.prisma.employee.findUnique({
      where: { id: ctx.session.user.id },
      select: {
        firstName: true,
        lastName: true,
        organizationId: true,
        dateOfJoining: true,
        probationMonths: true,
        probationEndDate: true,
        createdAt: true,
      },
    });
    const orgId = emp?.organizationId || ctx.session.user.organizationId || "org_default_realty";
    await ensureYearlyLeaveBalancesForOrg(ctx.prisma, orgId, year);
    const settings = await ctx.prisma.companySettings.findFirst({
      where: { organizationId: orgId },
      select: { probationMonths: true },
    });
    const probation = resolveEmployeeProbationStatus(emp, settings?.probationMonths ?? 6);
    let eligibleMonths = 0;
    if (!probation.isUnderProbation) {
      if (probation.probationEndDate) {
        const probEnd = new Date(probation.probationEndDate);
        const probEndYear = probEnd.getFullYear();
        const probEndMonth = probEnd.getMonth() + 1;
        if (probEndYear < year) {
          eligibleMonths = month;
        } else if (probEndYear === year) {
          eligibleMonths = Math.max(0, month - probEndMonth + 1);
        }
      } else {
        eligibleMonths = month;
      }
    }

    let balances = await ctx.prisma.leaveBalance.findMany({
      where: { employeeId: ctx.session.user.id, year },
      include: { leaveType: true },
      orderBy: { leaveType: { name: "asc" } },
    });

    // Fallback: auto-initialize fresh dynamic balances if employee missing any row
    if (balances.length === 0) {
        await ensureEmployeeYearLeaveBalances(ctx.prisma, ctx.session.user.id, orgId, year);
        balances = await ctx.prisma.leaveBalance.findMany({
          where: { employeeId: ctx.session.user.id, year },
          include: { leaveType: true },
          orderBy: { leaveType: { name: "asc" } },
        });
        if(leaveTypes.length > 0) {
          await ctx.prisma.leaveBalance.createMany({
            data: leaveTypes.map((lt) => {
              const lower = lt.name.toLowerCase();
              const initialAllotted = lower.includes("sick")
                ? 12
                : lower.includes("casual")
                  ? 6
                  : lt.annualQuota;
              return {
                employeeId: ctx.session.user.id,
                leaveTypeId: lt.id,
                year,
                allotted: initialAllotted,
                used: 0,
                remaining: initialAllotted,
              };
            }),
            skipDuplicates: true,
          });
  balances = await ctx.prisma.leaveBalance.findMany({
    where: { employeeId: ctx.session.user.id, year },
    include: { leaveType: true },
    orderBy: { leaveType: { name: "asc" } },
  });
}
    }

return balances.map((b) => {
  const annualQuota = Number(b.leaveType?.annualQuota || 0);
  const lower = (b.leaveType?.name || "").toLowerCase();
  const isUnpaid =
    annualQuota === 0 ||
    lower.includes("unpaid") ||
    lower.includes("loss of pay") ||
    lower.includes("lop");
  const monthlyRate = isUnpaid || probation.isUnderProbation ? 0 : Math.round((annualQuota / 12) * 100) / 100;
  const accruedAllotted = isUnpaid
    ? 0
    : Math.round((annualQuota / 12) * eligibleMonths * 10) / 10;
  const remaining = Math.max(0, Math.round((accruedAllotted - b.used) * 10) / 10);
  return {
    ...b,
    monthlyRate,
    allotted: accruedAllotted,
    remaining,
  };
});
  }),

/**
 * Returns record of unused / lapsed leave balances from the previous year (Dec 31 reset).
 */
previousYearLapsed: protectedProcedure.query(async ({ ctx }) => {
  const { year } = getISTDateParts(new Date());
  const prevYear = year - 1;
  const prevBalances = await ctx.prisma.leaveBalance.findMany({
    where: { employeeId: ctx.session.user.id, year: prevYear },
    include: { leaveType: true },
    orderBy: { leaveType: { name: "asc" } },
  });

  const records = prevBalances
    .filter((b) => {
      const lower = (b.leaveType?.name || "").toLowerCase();
      const isUnpaid =
        lower.includes("unpaid") || lower.includes("loss of pay") || lower.includes("lop");
      return !isUnpaid && (b.remaining ?? 0) > 0;
    })
    .map((b) => ({
      id: b.id,
      leaveTypeName: b.leaveType.name,
      allotted: b.allotted,
      used: b.used,
      lapsed: Math.max(0, Math.round((b.remaining ?? 0) * 10) / 10),
    }));

  return { prevYear, records };
}),

  myProbationStatus: protectedProcedure.query(async ({ ctx }) => {
    const employee = await ctx.prisma.employee.findUnique({
      where: { id: ctx.session.user.id },
      select: {
        id: true,
        dateOfJoining: true,
        probationMonths: true,
        probationEndDate: true,
        createdAt: true,
        organizationId: true,
      },
    });
    const settings = employee?.organizationId
      ? await ctx.prisma.companySettings.findFirst({ where: { organizationId: employee.organizationId } })
      : null;

    const companyDefaultMonths = settings?.probationMonths ?? 6;
    const sandwichRuleEnabled = settings?.sandwichRuleEnabled ?? true;
    const prob = resolveEmployeeProbationStatus(employee, companyDefaultMonths);

    return {
      ...prob,
      sandwichRuleEnabled,
      lateCheckInTime: settings?.lateCheckInTime ?? "10:30",
      halfDayCheckInTime: settings?.halfDayCheckInTime ?? "11:00",
      latesPerHalfDayCut: settings?.latesPerHalfDayCut ?? 3,
    };
  }),

    myRequests: protectedProcedure.query(async ({ ctx }) => {
      await autoRejectExpiredLeaves(ctx.prisma);
      return ctx.prisma.leaveRequest.findMany({
        where: { employeeId: ctx.session.user.id },
        include: {
          leaveType: true,
          approvedBy: {
            select: { id: true, firstName: true, lastName: true },
          },
          manager: {
            select: { id: true, firstName: true, lastName: true },
          },
        },
        orderBy: { appliedAt: "desc" },
      });
    }),

      apply: protectedProcedure
        .input(applyLeaveSchema)
        .mutation(async ({ ctx, input }) => {
          await autoRejectExpiredLeaves(ctx.prisma);
          const leaveType = await ctx.prisma.leaveType.findUnique({
            where: { id: input.leaveTypeId },
          });
          if (!leaveType) {
            throw new TRPCError({ code: "NOT_FOUND", message: "Leave type not found" });
          }

          const startDate = startOfDayUTC(input.startDate);
          const endDate = startOfDayUTC(input.endDate);
          const istNow = getISTDateParts(new Date());
          const oneMonthAgoIST = new Date(Date.UTC(istNow.year, istNow.month - 2, istNow.day));
          if (startDate.getTime() < oneMonthAgoIST.getTime() || endDate.getTime() < oneMonthAgoIST.getTime()) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "Leave can only be applied up to 1 month in the past.",
            });
          }
          if (input.isHalfDay && startDate.getTime() !== endDate.getTime()) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "Half day can only be applied for a single date",
            });
          }
          const weekdays = countWeekdays(startDate, endDate);
          const numberOfDays = input.isHalfDay && weekdays > 0 ? 0.5 : weekdays;

          if (numberOfDays <= 0) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "Selected range has no working days",
            });
          }

          const year = startDate.getUTCFullYear();

          // Prefer live employee id with organization and joining date
          const actor =
            (await ctx.prisma.employee.findUnique({
              where: { id: ctx.session.user.id },
              select: {
                id: true,
                dateOfJoining: true,
                probationMonths: true,
                probationEndDate: true,
                createdAt: true,
                organizationId: true,
              },
            })) ??
            (await ctx.prisma.employee.findUnique({
              where: { email: ctx.session.user.email.toLowerCase() },
              select: {
                id: true,
                dateOfJoining: true,
                probationMonths: true,
                probationEndDate: true,
                createdAt: true,
                organizationId: true,
              },
            }));

          if (!actor) {
            throw new TRPCError({
              code: "UNAUTHORIZED",
              message:
                "Your session is out of date. Sign out and sign in again, then retry.",
            });
          }

          // Company settings for probation and sandwich rules
          const companySettings = actor?.organizationId
            ? await ctx.prisma.companySettings.findFirst({ where: { organizationId: actor.organizationId } })
            : null;

          const companyDefaultMonths = companySettings?.probationMonths ?? 6;
          const sandwichRuleEnabled = companySettings?.sandwichRuleEnabled ?? true;

          // 1. Enforce probation rule: Employees under probation can strictly apply ONLY for Unpaid Leave
          const probation = resolveEmployeeProbationStatus(actor, companyDefaultMonths);
          const ltLower = leaveType.name.toLowerCase();
          const isUnpaidType =
            ltLower.includes("unpaid") ||
            ltLower.includes("loss of pay") ||
            ltLower.includes("lop");

          if (probation.isUnderProbation && !isUnpaidType) {
            const formattedDate = probation.probationEndDate
              ? probation.probationEndDate.toLocaleDateString("en-GB", {
                day: "numeric",
                month: "short",
                year: "numeric",
              })
              : `${probation.probationMonths} months after joining`;
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: `You are currently on probation (until ${formattedDate}). During probation, only Unpaid Leave (Loss of Pay) is allowed.`,
            });
          }

          // 2. Enforce sandwich rule: If enabled, Tuesday weekly off days spanned or connected to leaves are counted as leave days
          let sandwichDays = 0;
          let sandwichNote = "";

          if (sandwichRuleEnabled && !input.isHalfDay) {
            // Range check: if range spans Tuesday weekly off (day 2)
            const cur = new Date(startDate);
            let hasWorkingDayBefore = false;
            let offDaysInSpan = 0;
            while (cur <= endDate) {
              const d = cur.getUTCDay();
              // Tuesday is weekly off (2); Saturday (6) and Sunday (0) are working days
              if (d !== 2) {
                if (offDaysInSpan > 0) {
                  sandwichDays += offDaysInSpan;
                  offDaysInSpan = 0;
                }
                hasWorkingDayBefore = true;
              } else {
                if (hasWorkingDayBefore) {
                  offDaysInSpan++;
                }
              }
              cur.setUTCDate(cur.getUTCDate() + 1);
            }

            // Check if starts on Wednesday (day 3) and preceding Monday (day 1) was on leave
            if (startDate.getUTCDay() === 3) {
              const prevMonday = new Date(startDate);
              prevMonday.setUTCDate(prevMonday.getUTCDate() - 2);
              const hasPrevMondayLeave = await ctx.prisma.leaveRequest.findFirst({
                where: {
                  employeeId: actor.id,
                  status: { in: ["APPROVED", "PENDING"] },
                  startDate: { lte: prevMonday },
                  endDate: { gte: prevMonday },
                },
              });
              if (hasPrevMondayLeave) {
                sandwichDays += 1;
                sandwichNote += " [Sandwich Rule: Tuesday weekly off added due to leave on preceding Monday]";
              }
            }

            // Check if ends on Monday (day 1) and following Wednesday (day 3) is on leave
            if (endDate.getUTCDay() === 1) {
              const nextWednesday = new Date(endDate);
              nextWednesday.setUTCDate(nextWednesday.getUTCDate() + 2);
              const hasNextWednesdayLeave = await ctx.prisma.leaveRequest.findFirst({
                where: {
                  employeeId: actor.id,
                  status: { in: ["APPROVED", "PENDING"] },
                  startDate: { lte: nextWednesday },
                  endDate: { gte: nextWednesday },
                },
              });
              if (hasNextWednesdayLeave) {
                sandwichDays += 1;
                sandwichNote += " [Sandwich Rule: Tuesday weekly off added due to leave on following Wednesday]";
              }
            }
          }

          const totalLeaveDays = numberOfDays + sandwichDays;

          const empDetails = await ctx.prisma.employee.findUnique({
            where: { id: actor.id },
            select: {
              id: true,
              firstName: true,
              lastName: true,
              managerId: true,
              organizationId: true,
            },
          });

          await ensureEmployeeYearLeaveBalances(
            ctx.prisma,
            actor.id,
            empDetails?.organizationId || ctx.session.user.organizationId || "org_default_realty",
            year
          );

          const balance = await ctx.prisma.leaveBalance.findUnique({
            where: {
              employeeId_leaveTypeId_year: {
                employeeId: actor.id,
                leaveTypeId: input.leaveTypeId,
                year,
              },
            },
          });

          const exceedsBalance = !balance || balance.remaining < totalLeaveDays;

          const empDetails = await ctx.prisma.employee.findUnique({
            where: { id: actor.id },
            select: {
              id: true,
              firstName: true,
              lastName: true,
              managerId: true,
              organizationId: true,
            },
          });

          const hasManager = Boolean(empDetails?.managerId);
          const managerStatus = hasManager ? "PENDING" : "NOT_REQUIRED";

          // Prevent duplicate / overlapping leave requests for the same date(s)
          const overlappingRequest = await ctx.prisma.leaveRequest.findFirst({
            where: {
              employeeId: actor.id,
              status: { in: ["PENDING", "APPROVED"] },
              startDate: { lte: endDate },
              endDate: { gte: startDate },
            },
            include: { leaveType: { select: { name: true } } },
          });

          if (overlappingRequest) {
            throw new TRPCError({
              code: "CONFLICT",
              message: `A ${overlappingRequest.status.toLowerCase()} ${overlappingRequest.leaveType?.name || "leave"} request already exists for this date.`,
            });
          }

          const created = await ctx.prisma.leaveRequest.create({
            data: {
              employeeId: actor.id,
              leaveTypeId: input.leaveTypeId,
              startDate,
              endDate,
              numberOfDays: totalLeaveDays,
              isHalfDay: input.isHalfDay,
              halfDaySlot: input.isHalfDay ? (input.halfDaySlot ?? "FIRST_HALF") : null,
              reason:
                exceedsBalance
                  ? `${input.reason}${sandwichNote}\n\n[Note: Request exceeds available balance]`
                  : `${input.reason}${sandwichNote}`,
              status: leaveType.requiresApproval ? "PENDING" : "APPROVED",
              managerStatus: leaveType.requiresApproval ? managerStatus : "NOT_REQUIRED",
              ...(leaveType.requiresApproval
                ? {}
                : {
                  approvedById: actor.id,
                  respondedAt: new Date(),
                }),
            },
            include: { leaveType: true },
          });

          void (async () => {
            try {
              const { notifyLeaveApplied } = await import("../lib/email");
              const emp = await ctx.prisma.employee.findUnique({
                where: { id: actor.id },
                select: {
                  email: true,
                  firstName: true,
                  lastName: true,
                  manager: { select: { email: true } },
                },
              });
              if (!emp) return;
              await notifyLeaveApplied({
                employeeName: `${emp.firstName} ${emp.lastName}`,
                employeeEmail: emp.email,
                leaveType: leaveType.name,
                startDate: startDate.toISOString().slice(0, 10),
                endDate: endDate.toISOString().slice(0, 10),
                days: numberOfDays,
                reason: input.reason,
                status: created.status,
                managerEmail: emp.manager?.email,
              });

              // Telegram Alert
              const { formatLeaveTelegramMessage, sendTelegramNotification } = await import(
                "../lib/telegram"
              );
              const telegramMsg = formatLeaveTelegramMessage({
                employeeName: `${emp.firstName} ${emp.lastName}`,
                leaveType: leaveType.name,
                startDate: startDate.toLocaleDateString("en-IN", {
                  day: "2-digit",
                  month: "short",
                  year: "numeric",
                  timeZone: "Asia/Kolkata",
                }),
                endDate: endDate.toLocaleDateString("en-IN", {
                  day: "2-digit",
                  month: "short",
                  year: "numeric",
                  timeZone: "Asia/Kolkata",
                }),
                days: numberOfDays,
                reason: input.reason,
                status: created.status,
              });
              await sendTelegramNotification(
                ctx.prisma,
                "ATTENDANCE_LEAVE",
                "notifyLeave",
                telegramMsg
              );

              // Push Notifications to Manager and Applicant (avoid self-duplicate)
              if (hasManager && empDetails?.managerId && empDetails.managerId !== actor.id) {
                void sendEmployeePushNotification({
                  prisma: ctx.prisma,
                  employeeId: empDetails.managerId,
                  title: "Leave Approval Required",
                  body: `${emp.firstName} ${emp.lastName} applied for ${numberOfDays}d ${leaveType.name}. Action required.`,
                  url: "/employee-portal/leave/approvals",
                  type: "leave",
                });
              }
              void sendEmployeePushNotification({
                prisma: ctx.prisma,
                employeeId: actor.id,
                title: "Leave Application Submitted",
                body: hasManager
                  ? `Your ${numberOfDays}d leave application has been submitted to your manager.`
                  : `Your ${numberOfDays}d leave application has been submitted to HR.`,
                url: "/employee-portal/leave",
                type: "leave",
              });
            } catch (err) {
              console.error("[leave] apply alert failed:", err);
            }
          })();

          return created;
        }),

        cancel: protectedProcedure
          .input(z.object({ id: z.string() }))
          .mutation(async ({ ctx, input }) => {
            const req = await ctx.prisma.leaveRequest.findUnique({
              where: { id: input.id },
            });
            if (!req || req.employeeId !== ctx.session.user.id) {
              throw new TRPCError({ code: "NOT_FOUND" });
            }
            if (req.status !== "PENDING") {
              throw new TRPCError({
                code: "BAD_REQUEST",
                message: "Only pending requests can be cancelled",
              });
            }
            const updated = await ctx.prisma.leaveRequest.update({
              where: { id: input.id },
              data: { status: "CANCELLED", respondedAt: new Date() },
              include: { leaveType: true },
            });

            void (async () => {
              try {
                const { notifyLeaveCancelled } = await import("../lib/email");
                const emp = await ctx.prisma.employee.findUnique({
                  where: { id: ctx.session.user.id },
                  select: { email: true, firstName: true, lastName: true },
                });
                if (!emp) return;
                await notifyLeaveCancelled({
                  employeeName: `${emp.firstName} ${emp.lastName}`,
                  employeeEmail: emp.email,
                  leaveType: updated.leaveType.name,
                  startDate: updated.startDate.toISOString().slice(0, 10),
                  endDate: updated.endDate.toISOString().slice(0, 10),
                  days: updated.numberOfDays,
                });
              } catch (err) {
                console.error("[leave] cancel email failed:", err);
              }
            })();

            return updated;
          }),

          listApprovals: protectedProcedure
            .input(
              z
                .object({
                  status: z
                    .enum(["PENDING", "APPROVED", "REJECTED", "ALL"])
                    .optional()
                    .default("PENDING"),
                })
                .optional()
            )
            .query(async ({ ctx, input }) => {
              await autoRejectExpiredLeaves(ctx.prisma);
              const approver = await ctx.prisma.employee.findUnique({
                where: { id: ctx.session.user.id },
                select: { id: true, role: true, directReports: { select: { id: true } } },
              });
              const isManager = approver && (approver.role === "MANAGER" || approver.directReports.length > 0);
              const isHRorAdmin = approver?.role === "ADMIN" || approver?.role === "HR";

              if (!isManager && !isHRorAdmin) {
                throw new TRPCError({ code: "FORBIDDEN", message: "Access denied to leave approvals." });
              }

              const statusFilter = input?.status ?? "PENDING";
              const where: Record<string, unknown> = {};
              if (statusFilter !== "ALL") {
                where.status = statusFilter;
              }
              const orgId = ctx.session.user.organizationId || "org_default_realty";

              if (isManager && !isHRorAdmin) {
                where.employee = {
                  organizationId: orgId,
                  managerId: approver.id,
                };
              } else {
                where.employee = { organizationId: orgId };
              }

              return ctx.prisma.leaveRequest.findMany({
                where,
                include: {
                  leaveType: true,
                  employee: {
                    select: {
                      id: true,
                      firstName: true,
                      lastName: true,
                      employeeCode: true,
                      profilePhotoUrl: true,
                      department: { select: { name: true } },
                      manager: { select: { id: true, firstName: true, lastName: true } },
                    },
                  },
                  approvedBy: {
                    select: {
                      id: true,
                      firstName: true,
                      lastName: true,
                    },
                  },
                  manager: {
                    select: {
                      id: true,
                      firstName: true,
                      lastName: true,
                    },
                  },
                },
                orderBy: { appliedAt: "desc" },
              });
            }),

            pendingApprovals: protectedProcedure.query(async ({ ctx }) => {
              await autoRejectExpiredLeaves(ctx.prisma);
              const approver = await ctx.prisma.employee.findUnique({
                where: { id: ctx.session.user.id },
                select: { id: true, role: true, directReports: { select: { id: true } } },
              });
              const isManager = approver && (approver.role === "MANAGER" || approver.directReports.length > 0);
              const isHRorAdmin = approver?.role === "ADMIN" || approver?.role === "HR";

              if (!isManager && !isHRorAdmin) {
                return [];
              }

              const orgId = ctx.session.user.organizationId || "org_default_realty";

              if (isManager && !isHRorAdmin) {
                return ctx.prisma.leaveRequest.findMany({
                  where: {
                    status: "PENDING",
                    managerStatus: "PENDING",
                    employee: {
                      organizationId: orgId,
                      managerId: approver.id,
                    },
                  },
                  include: {
                    leaveType: true,
                    employee: {
                      select: {
                        id: true,
                        firstName: true,
                        lastName: true,
                        employeeCode: true,
                        profilePhotoUrl: true,
                        department: { select: { name: true } },
                      },
                    },
                  },
                  orderBy: { appliedAt: "asc" },
                });
              }

              return ctx.prisma.leaveRequest.findMany({
                where: {
                  status: "PENDING",
                  employee: { organizationId: orgId },
                },
                include: {
                  leaveType: true,
                  employee: {
                    select: {
                      id: true,
                      firstName: true,
                      lastName: true,
                      employeeCode: true,
                      profilePhotoUrl: true,
                      department: { select: { name: true } },
                      manager: { select: { id: true, firstName: true, lastName: true } },
                    },
                  },
                  manager: {
                    select: { id: true, firstName: true, lastName: true },
                  },
                },
                orderBy: { appliedAt: "asc" },
              });
            }),

              myTeamPendingCount: protectedProcedure.query(async ({ ctx }) => {
                await autoRejectExpiredLeaves(ctx.prisma);
                const approver = await ctx.prisma.employee.findUnique({
                  where: { id: ctx.session.user.id },
                  select: { id: true, role: true, directReports: { select: { id: true } } },
                });
                if (!approver || (approver.role !== "MANAGER" && approver.directReports.length === 0)) {
                  return 0;
                }
                return ctx.prisma.leaveRequest.count({
                  where: {
                    status: "PENDING",
                    managerStatus: "PENDING",
                    employee: { managerId: approver.id },
                  },
                });
              }),

                respond: protectedProcedure
                  .input(respondLeaveSchema)
                  .mutation(async ({ ctx, input }) => {
                    await autoRejectExpiredLeaves(ctx.prisma);
                    const role = ctx.session.user.role as Role;
                    const approver =
                      (await ctx.prisma.employee.findUnique({
                        where: { id: ctx.session.user.id },
                        select: { id: true, firstName: true, lastName: true, role: true, directReports: { select: { id: true } } },
                      })) ??
                      (ctx.session.user.email
                        ? await ctx.prisma.employee.findUnique({
                          where: { email: ctx.session.user.email.toLowerCase() },
                          select: { id: true, firstName: true, lastName: true, role: true, directReports: { select: { id: true } } },
                        })
                        : null);

                    if (!approver) {
                      throw new TRPCError({
                        code: "UNAUTHORIZED",
                        message:
                          "Your session is out of date. Sign out and sign in again, then retry.",
                      });
                    }

                    const isManager = approver.role === "MANAGER" || approver.directReports.length > 0;
                    const isHRorAdmin = approver.role === "ADMIN" || approver.role === "HR" || role === "ADMIN" || role === "HR";

                    if (!isManager && !isHRorAdmin) {
                      throw new TRPCError({ code: "FORBIDDEN", message: "You are not authorized to approve leave requests." });
                    }

                    const req = await ctx.prisma.leaveRequest.findUnique({
                      where: { id: input.id },
                      include: {
                        employee: {
                          select: {
                            id: true,
                            firstName: true,
                            lastName: true,
                            email: true,
                            managerId: true,
                            organizationId: true,
                          },
                        },
                        leaveType: true,
                      },
                    });
                    if (!req) throw new TRPCError({ code: "NOT_FOUND" });

                    const isDirectManager = req.employee.managerId === approver.id;

                    if (!isDirectManager && !isHRorAdmin) {
                      throw new TRPCError({ code: "FORBIDDEN", message: "You can only approve leave requests for your direct reports." });
                    }

                    // Case 1: Direct Manager Responding (Stage 1 Approval)
                    if (isDirectManager && !isHRorAdmin) {
                      if (input.action === "APPROVE") {
                        const updated = await ctx.prisma.leaveRequest.update({
                          where: { id: input.id },
                          data: {
                            managerStatus: "APPROVED",
                            managerId: approver.id,
                            managerNote: input.approverNote || null,
                            managerRespondedAt: new Date(),
                          },
                          include: { leaveType: true, employee: true },
                        });

                        // Send corporate email to employee (BCC staff)
                        void (async () => {
                          try {
                            const { notifyLeaveManagerApproval } = await import("../lib/email");
                            await notifyLeaveManagerApproval({
                              employeeName: `${req.employee.firstName} ${req.employee.lastName}`,
                              employeeEmail: req.employee.email,
                              managerName: `${approver.firstName} ${approver.lastName}`,
                              managerNote: input.approverNote,
                              leaveType: req.leaveType.name,
                              startDate: req.startDate.toISOString().slice(0, 10),
                              endDate: req.endDate.toISOString().slice(0, 10),
                              days: req.numberOfDays,
                            });
                          } catch (err) {
                            console.error("[leave] manager approval email failed:", err);
                          }
                        })();

                        // Push to employee
                        void sendEmployeePushNotification({
                          prisma: ctx.prisma,
                          employeeId: req.employeeId,
                          title: "Leave Approved by Manager",
                          body: `Your leave has been approved by ${approver.firstName} ${approver.lastName} and forwarded to HR for final authorization.`,
                          url: "/employee-portal/leave",
                          type: "leave",
                          tag: `leave-mgr-approve-${req.id}`,
                          dedupeKey: `leave-mgr-approve-${req.id}`,
                        });

                        // Push to HR / Admin team
                        const hrAdmins = await ctx.prisma.employee.findMany({
                          where: {
                            organizationId: req.employee.organizationId || "org_default_realty",
                            role: { in: ["ADMIN", "HR"] },
                            status: { in: ["ACTIVE", "ON_LEAVE"] },
                          },
                          select: { id: true },
                        });
                        if (hrAdmins.length > 0) {
                          void sendEmployeePushNotification({
                            prisma: ctx.prisma,
                            employeeId: hrAdmins.map((h) => h.id),
                            title: "Leave Ready for HR Sign-off",
                            body: `${req.employee.firstName} ${req.employee.lastName}'s leave was approved by manager. Final HR approval pending.`,
                            url: "/admin-portal/leave/approvals",
                            type: "leave",
                            tag: `leave-hr-ready-${req.id}`,
                            dedupeKey: `leave-hr-ready-${req.id}`,
                          });
                        }

                        return updated;
                      } else if (input.action === "REJECT") {
                        const updated = await ctx.prisma.leaveRequest.update({
                          where: { id: input.id },
                          data: {
                            status: "REJECTED",
                            managerStatus: "REJECTED",
                            managerId: approver.id,
                            managerNote: input.approverNote || null,
                            managerRespondedAt: new Date(),
                            respondedAt: new Date(),
                          },
                          include: { leaveType: true, employee: true },
                        });

                        // Send corporate email to employee (BCC staff)
                        void (async () => {
                          try {
                            const { notifyLeaveDecision } = await import("../lib/email");
                            await notifyLeaveDecision({
                              employeeName: `${req.employee.firstName} ${req.employee.lastName}`,
                              employeeEmail: req.employee.email,
                              leaveType: req.leaveType.name,
                              startDate: req.startDate.toISOString().slice(0, 10),
                              endDate: req.endDate.toISOString().slice(0, 10),
                              days: req.numberOfDays,
                              action: "REJECTED",
                              note: input.approverNote || "Rejected by Reporting Manager",
                              decisionBy: `${approver.firstName} ${approver.lastName} (Reporting Manager)`,
                            });
                          } catch (err) {
                            console.error("[leave] manager rejection email failed:", err);
                          }
                        })();

                        void sendEmployeePushNotification({
                          prisma: ctx.prisma,
                          employeeId: req.employeeId,
                          title: "Leave Rejected by Manager",
                          body: `Your leave request was rejected by ${approver.firstName} ${approver.lastName}${input.approverNote ? `: ${input.approverNote}` : "."}`,
                          url: "/employee-portal/leave",
                          type: "leave",
                          tag: `leave-mgr-reject-${req.id}`,
                          dedupeKey: `leave-mgr-reject-${req.id}`,
                        });

                        return updated;
                      }
                    }

                    // Case 2: HR / Admin Responding (Stage 2 / Final Approval)
                    const prevStatus = req.status;
                    const newStatus =
                      input.action === "APPROVE"
                        ? "APPROVED"
                        : input.action === "REJECT"
                          ? "REJECTED"
                          : "PENDING";

                    const updated = await ctx.prisma.$transaction(async (tx) => {
                      // If transitioning AWAY from APPROVED (e.g. APPROVED -> REJECTED or APPROVED -> PENDING)
                      if (prevStatus === "APPROVED" && newStatus !== "APPROVED") {
                        const year = req.startDate.getUTCFullYear();
                        const balance = await tx.leaveBalance.findUnique({
                          where: {
                            employeeId_leaveTypeId_year: {
                              employeeId: req.employeeId,
                              leaveTypeId: req.leaveTypeId,
                              year,
                            },
                          },
                        });
                        if (balance) {
                          const used = Math.max(0, balance.used - req.numberOfDays);
                          await tx.leaveBalance.update({
                            where: { id: balance.id },
                            data: {
                              used,
                              remaining: balance.allotted - used,
                            },
                          });
                        }

                        const days = req.isHalfDay ? [startOfDayUTC(req.startDate)] : listWeekdayDates(req.startDate, req.endDate);
                        if (days.length > 0) {
                          await tx.attendanceLog.deleteMany({
                            where: {
                              employeeId: req.employeeId,
                              date: { in: days },
                              notes: {
                                in: [
                                  "Auto-created from approved leave",
                                  "Auto-created from approved half-day leave",
                                ],
                              },
                            },
                          });
                        }
                      }

                      // If transitioning TO APPROVED (from PENDING or REJECTED)
                      if (prevStatus !== "APPROVED" && newStatus === "APPROVED") {
                        const year = req.startDate.getUTCFullYear();
                        await ensureEmployeeYearLeaveBalances(
                          tx,
                          req.employeeId,
                          req.employee?.organizationId || ctx.session.user.organizationId || "org_default_realty",
                          year
                        );
                        const balance = await tx.leaveBalance.findUnique({
                          where: {
                            employeeId_leaveTypeId_year: {
                              employeeId: req.employeeId,
                              leaveTypeId: req.leaveTypeId,
                              year,
                            },
                          },
                        });
                        if (balance) {
                          const used = balance.used + req.numberOfDays;
                          await tx.leaveBalance.update({
                            where: { id: balance.id },
                            data: {
                              used,
                              remaining: balance.allotted - used,
                            },
                          });
                        }

                        if (req.isHalfDay) {
                          const halfDayDate = startOfDayUTC(req.startDate);
                          const existingLog = await tx.attendanceLog.findUnique({
                            where: {
                              employeeId_date: {
                                employeeId: req.employeeId,
                                date: halfDayDate,
                              },
                            },
                          });
                          if (!existingLog) {
                            await tx.attendanceLog.create({
                              data: {
                                employeeId: req.employeeId,
                                date: halfDayDate,
                                status: "HALF_DAY",
                                withinGeofence: true,
                                notes: "Auto-created from approved half-day leave",
                              },
                            });
                          } else if (existingLog.status === "ABSENT") {
                            await tx.attendanceLog.update({
                              where: { id: existingLog.id },
                              data: {
                                status: "HALF_DAY",
                                notes: existingLog.notes || "Updated from approved half-day leave",
                              },
                            });
                          }
                        } else {
                          const days = listWeekdayDates(req.startDate, req.endDate);
                          for (const day of days) {
                            await tx.attendanceLog.upsert({
                              where: {
                                employeeId_date: {
                                  employeeId: req.employeeId,
                                  date: day,
                                },
                              },
                              create: {
                                employeeId: req.employeeId,
                                date: day,
                                status: "ON_LEAVE",
                                withinGeofence: true,
                                notes: "Auto-created from approved leave",
                              },
                              update: {
                                status: "ON_LEAVE",
                                notes: "Auto-created from approved leave",
                              },
                            });
                          }
                        }
                      }

                      return tx.leaveRequest.update({
                        where: { id: input.id },
                        data: {
                          status: newStatus,
                          managerStatus: req.managerStatus === "PENDING" && newStatus === "APPROVED" ? "APPROVED" : req.managerStatus,
                          approvedById: newStatus === "PENDING" ? null : approver.id,
                          approverNote: input.approverNote || null,
                          respondedAt: newStatus === "PENDING" ? null : new Date(),
                        },
                        include: {
                          leaveType: true,
                          employee: {
                            select: {
                              id: true,
                              email: true,
                              firstName: true,
                              lastName: true,
                              employeeCode: true,
                            },
                          },
                          approvedBy: {
                            select: { id: true, firstName: true, lastName: true },
                          },
                        },
                      });
                    });

                    // Send decision email and push if Approved or Rejected
                    if (newStatus !== "PENDING") {
                      void (async () => {
                        try {
                          const { notifyLeaveDecision } = await import("../lib/email");
                          await notifyLeaveDecision({
                            employeeName: `${updated.employee.firstName} ${updated.employee.lastName}`,
                            employeeEmail: updated.employee.email,
                            leaveType: updated.leaveType.name,
                            startDate: updated.startDate.toISOString().slice(0, 10),
                            endDate: updated.endDate.toISOString().slice(0, 10),
                            days: updated.numberOfDays,
                            action: newStatus,
                            note: input.approverNote,
                            decisionBy: `${approver.firstName} ${approver.lastName} (HR / Admin)`,
                          });
                        } catch (err) {
                          console.error("[leave] decision email failed:", err);
                        }
                      })();

                      void sendEmployeePushNotification({
                        prisma: ctx.prisma,
                        employeeId: req.employeeId,
                        title: newStatus === "APPROVED" ? "Leave Approved by HR" : "Leave Rejected by HR",
                        body: newStatus === "APPROVED"
                          ? `Your ${req.numberOfDays}d leave application has been approved by HR.`
                          : `Your leave application was rejected by HR${input.approverNote ? `: ${input.approverNote}` : "."}`,
                        url: "/employee-portal/leave",
                        type: "leave",
                        tag: `leave-hr-${req.id}-${newStatus}`,
                        dedupeKey: `leave-hr-${req.id}-${newStatus}`,
                      });
                    }

                    return updated;
                  }),

                  forEmployee: protectedProcedure
                    .input(z.object({ employeeId: z.string() }))
                    .query(async ({ ctx, input }) => {
                      await assertCanViewSensitive(ctx, input.employeeId);
                      await autoRejectExpiredLeaves(ctx.prisma);
                      const { year, month } = getISTDateParts(new Date());
                      const prevYear = year - 1;

                      const targetEmpOrg = await ctx.prisma.employee.findUnique({
                        where: { id: input.employeeId },
                        select: { organizationId: true },
                      });
                      if (targetEmpOrg?.organizationId) {
                        await ensureYearlyLeaveBalancesForOrg(ctx.prisma, targetEmpOrg.organizationId, year);
                      }

                      const [balances, prevBalances, requests, targetEmployee] = await Promise.all([
                        ctx.prisma.leaveBalance.findMany({
                          where: { employeeId: input.employeeId, year },
                          include: { leaveType: true },
                          orderBy: { leaveType: { name: "asc" } },
                        }),
                        ctx.prisma.leaveBalance.findMany({
                          where: { employeeId: input.employeeId, year: prevYear },
                          include: { leaveType: true },
                          orderBy: { leaveType: { name: "asc" } },
                        }),
                        ctx.prisma.leaveRequest.findMany({
                          where: { employeeId: input.employeeId },
                          include: {
                            leaveType: true,
                            approvedBy: {
                              select: { id: true, firstName: true, lastName: true },
                            },
                          },
                          orderBy: { appliedAt: "desc" },
                        }),
                        ctx.prisma.employee.findUnique({
                          where: { id: input.employeeId },
                          select: {
                            dateOfJoining: true,
                            probationMonths: true,
                            probationEndDate: true,
                            createdAt: true,
                            organizationId: true,
                          },
                        }),
                      ]);

                      const settings = targetEmployee?.organizationId
                        ? await ctx.prisma.companySettings.findFirst({
                          where: { organizationId: targetEmployee.organizationId },
                        })
                        : null;
                      const probation = resolveEmployeeProbationStatus(targetEmployee, settings?.probationMonths ?? 6);
                      let eligibleMonths = 0;
                      if (!probation.isUnderProbation) {
                        if (probation.probationEndDate) {
                          const probEnd = new Date(probation.probationEndDate);
                          const probEndYear = probEnd.getFullYear();
                          const probEndMonth = probEnd.getMonth() + 1;
                          if (probEndYear < year) eligibleMonths = month;
                          else if (probEndYear === year) eligibleMonths = Math.max(0, month - probEndMonth + 1);
                        } else {
                          eligibleMonths = month;
                        }
                      }

                      const accruedBalances = balances.map((b) => {
                        const annualQuota = Number(b.leaveType?.annualQuota || 0);
                        const lower = (b.leaveType?.name || "").toLowerCase();
                        let accruedAllotted = b.allotted;
                        if (lower.includes("sick")) accruedAllotted = Math.round(1.0 * eligibleMonths * 10) / 10;
                        else if (lower.includes("casual")) accruedAllotted = Math.round(0.5 * eligibleMonths * 10) / 10;
                        const isUnpaid =
                          annualQuota === 0 ||
                          lower.includes("unpaid") ||
                          lower.includes("loss of pay") ||
                          lower.includes("lop");
                        const accruedAllotted = isUnpaid
                          ? 0
                          : Math.round((annualQuota / 12) * eligibleMonths * 10) / 10;
                        return {
                          ...b,
                          allotted: accruedAllotted,
                          remaining: Math.max(0, Math.round((accruedAllotted - b.used) * 10) / 10),
                        };
                      });

                      const previousYearLapsed = prevBalances
                        .filter((b) => {
                          const lower = (b.leaveType?.name || "").toLowerCase();
                          return !lower.includes("unpaid") && !lower.includes("lop") && (b.remaining ?? 0) > 0;
                        })
                        .map((b) => ({
                          id: b.id,
                          leaveTypeName: b.leaveType.name,
                          allotted: b.allotted,
                          used: b.used,
                          lapsed: Math.max(0, Math.round((b.remaining ?? 0) * 10) / 10),
                        }));

                      return { balances: accruedBalances, previousYearLapsed, prevYear, requests, year, probation };
                    }),

                    adjustBalance: hrAdminProcedure
                      .input(
                        z.object({
                          employeeId: z.string().min(1),
                          leaveTypeId: z.string().min(1),
                          year: z.number().int().optional(),
                          allotted: z.number().min(0).max(365),
                          reason: z.string().min(3).max(500),
                        })
                      )
                      .mutation(async ({ ctx, input }) => {
                        const year = input.year ?? new Date().getFullYear();
                        const existing = await ctx.prisma.leaveBalance.findUnique({
                          where: {
                            employeeId_leaveTypeId_year: {
                              employeeId: input.employeeId,
                              leaveTypeId: input.leaveTypeId,
                              year,
                            },
                          },
                        });

                        if (!existing) {
                          return ctx.prisma.leaveBalance.create({
                            data: {
                              employeeId: input.employeeId,
                              leaveTypeId: input.leaveTypeId,
                              year,
                              allotted: input.allotted,
                              used: 0,
                              remaining: input.allotted,
                            },
                            include: { leaveType: true },
                          });
                        }

                        const remaining = Math.max(0, input.allotted - existing.used);
                        return ctx.prisma.leaveBalance.update({
                          where: { id: existing.id },
                          data: {
                            allotted: input.allotted,
                            remaining,
                          },
                          include: { leaveType: true },
                        });
                      }),
});
