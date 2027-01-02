import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  createTargetSchema,
  updateTargetSchema,
  logTargetActivitySchema,
  verifyTargetActivitySchema,
  syncTargetBonusSchema,
  targetItemSchema,
  getISTDateParts,
  getISTDateString,
} from "@realty-smartz/shared";
import { orgManageProcedure, performanceManageProcedure, protectedProcedure, router } from "../trpc";
import { hasModulePermission } from "../lib/permissions";
import { getHolidaysForOrg } from "./holiday";
import { sendEmployeePushNotification } from "../lib/push-notify";
import { sendMail, notifyTargetAssigned, notifyTargetUpdated } from "../lib/email";
import {
  clearTargetDeletedExclusion,
  ensureCurrentMonthRolloverIfEnabled,
  getTargetRolloverSettings,
  markTargetDeletedForPeriod,
  rolloverMonthlyTargets,
  setTargetAutoRollover,
} from "../lib/target-rollover";

const listAdminLeaderSyncGuard = new Map<string, number>();
function invalidateListAdminSyncCache(orgId: string) {
  for (const key of Array.from(listAdminLeaderSyncGuard.keys())) {
    if (key.startsWith(`${orgId}:`)) listAdminLeaderSyncGuard.delete(key);
  }
}

/**
 * Calculates real-time 10% Discipline (Attendance & Punctuality) Score
 * - Fixed 10% weight of total scorecard
 * - Daily evaluation:
 *   - On-time (before 10:30 AM IST): 1.0 day credit
 *   - Late (10:30 AM - 11:00 AM IST): 0.6 day credit (late cut)
 *   - Late after 11:00 AM / Half Day: 0.5 day credit
 *   - Approved Leave / Holiday: 1.0 credit (neutral, no penalty)
 *   - Unapproved Absent: 0.0 credit
 */
export async function calculateDisciplineScore(
  prisma: any,
  employeeId: string,
  startDate: Date,
  endDate: Date
) {
  // 1. Fetch employee to check joining date and organization
  const employee = await prisma.employee.findUnique({
    where: { id: employeeId },
    select: { organizationId: true, dateOfJoining: true },
  });

  const orgId = employee?.organizationId || "org_default_realty";

  // 2. Fetch company settings for weekly off day
  let weeklyOffDay = 2; // Default Tuesday (2) in Realty Smartz
  try {
    const settings = await prisma.companySettings.findFirst({
      where: { organizationId: orgId },
    });
    if (settings && typeof settings.weeklyOffDay === "number") {
      weeklyOffDay = settings.weeklyOffDay;
    }
  } catch (err) { }

  // 3. Fetch official company holidays for this organization
  const holidayDateMap = new Map<string, string>();
  try {
    const holidays = await getHolidaysForOrg(prisma, orgId);
    if (Array.isArray(holidays)) {
      for (const h of holidays) {
        if (h.date) holidayDateMap.set(h.date, h.name || "Holiday");
      }
    }
  } catch (err) { }

  // 4. Fetch approved leave requests for this employee in date range
  const leaveDateMap = new Map<
    string,
    { isPaid: boolean; isHalfDay: boolean; typeName: string }
  >();
  try {
    const leaveRequests = await prisma.leaveRequest.findMany({
      where: {
        employeeId,
        status: "APPROVED",
        startDate: { lte: endDate },
        endDate: { gte: startDate },
      },
      include: { leaveType: true },
    });

    for (const req of leaveRequests) {
      const typeName = String(req.leaveType?.name || "").toLowerCase();
      const quota = Number(req.leaveType?.annualQuota ?? 0);
      const isPaid = !(
        quota === 0 ||
        typeName.includes("unpaid") ||
        typeName.includes("lwp") ||
        typeName.includes("lop") ||
        typeName.includes("loss of pay")
      );
      const rStart = new Date(req.startDate);
      const rEnd = new Date(req.endDate);
      const rCurr = new Date(rStart);
      while (rCurr <= rEnd) {
        const ds = getISTDateString(rCurr);
        leaveDateMap.set(ds, {
          isPaid,
          isHalfDay: req.isHalfDay,
          typeName: req.leaveType?.name || "Leave",
        });
        rCurr.setDate(rCurr.getDate() + 1);
      }
    }
  } catch (err) { }

  // 5. Fetch attendance logs for this employee in date range
  const logs = await prisma.attendanceLog.findMany({
    where: {
      employeeId,
      date: {
        gte: startDate,
        lte: endDate,
      },
    },
  });

  const logsByDate = new Map<string, any>();
  for (const log of logs) {
    const dStr = getISTDateString(new Date(log.date));
    logsByDate.set(dStr, log);
  }

  // 6. Respect date of joining so employee is not penalized for dates before joining
  const now = new Date();
  const cutoff = endDate < now ? endDate : now;
  let curr = new Date(startDate);
  if (employee?.dateOfJoining) {
    const joiningDate = new Date(employee.dateOfJoining);
    if (joiningDate > curr) {
      curr = new Date(joiningDate);
    }
  }

  let expectedWorkingDays = 0;
  let earnedCredits = 0;
  let onTimeDays = 0;
  let lateMarkOnlyDays = 0; // 10:16 - 10:30 AM IST (Late mark shown, no deduction)
  let lateDays = 0; // 10:31 - 11:00 AM IST (3 days = 1 Half Day)
  let halfDayCutFromLates = 0;
  let halfDays = 0; // > 11:00 AM IST or HALF_DAY status
  let absentDays = 0;
  let paidLeaveDays = 0;
  let unpaidLeaveDays = 0;
  let holidayCount = 0;
  let weeklyOffCount = 0;

  while (curr <= cutoff) {
    const istParts = getISTDateParts(curr);
    const dStr = `${istParts.year}-${String(istParts.month).padStart(2, "0")}-${String(istParts.day).padStart(2, "0")}`;
    const dayOfWeek = new Date(Date.UTC(istParts.year, istParts.month - 1, istParts.day)).getUTCDay();

    // Designated Weekly Off (Tuesday in Realty Smartz, or Sunday)
    if (dayOfWeek === weeklyOffDay || dayOfWeek === 0) {
      weeklyOffCount++;
    } else if (holidayDateMap.has(dStr)) {
      // Official Company Holiday
      holidayCount++;
    } else if (leaveDateMap.has(dStr)) {
      // Approved Leave (Paid vs Unpaid)
      const leave = leaveDateMap.get(dStr)!;
      if (leave.isPaid) {
        const credit = leave.isHalfDay ? 0.5 : 1.0;
        paidLeaveDays += credit;
        earnedCredits += credit;
        expectedWorkingDays += credit;
      } else {
        // Unpaid Leave (LWP)
        const days = leave.isHalfDay ? 0.5 : 1.0;
        unpaidLeaveDays += days;
        expectedWorkingDays += days;
      }
    } else {
      // Normal Expected Working Day
      expectedWorkingDays++;
      const log = logsByDate.get(dStr);

      if (!log) {
        const todayStr = getISTDateString(now);
        if (dStr < todayStr) {
          absentDays++;
        }
      } else {
        if (log.status === "PRESENT") {
          if (log.checkInTime) {
            const ist = getISTDateParts(new Date(log.checkInTime));
            const minutes = ist.hour * 60 + ist.minute;

            if (minutes <= 615) {
              // <= 10:15 AM IST: On-time
              onTimeDays++;
              earnedCredits += 1.0;
            } else if (minutes <= 630) {
              // 10:16 - 10:30 AM IST: Late mark only (no deduction)
              lateMarkOnlyDays++;
              earnedCredits += 1.0;
            } else if (minutes <= 660) {
              // 10:31 - 11:00 AM IST: 3 days = 1 Half Day
              lateDays++;
              if (lateDays % 3 === 0) {
                halfDayCutFromLates++;
                earnedCredits += 0.5;
              } else {
                earnedCredits += 1.0;
              }
            } else {
              // > 11:00 AM IST: Direct Half Day
              halfDays++;
              earnedCredits += 0.5;
            }
          } else {
            onTimeDays++;
            earnedCredits += 1.0;
          }
        } else if (log.status === "LATE") {
          lateDays++;
          if (lateDays % 3 === 0) {
            halfDayCutFromLates++;
            earnedCredits += 0.5;
          } else {
            earnedCredits += 1.0;
          }
        } else if (log.status === "HALF_DAY") {
          halfDays++;
          earnedCredits += 0.5;
        } else if (log.status === "ON_LEAVE") {
          paidLeaveDays++;
          earnedCredits += 1.0;
        } else if (log.status === "HOLIDAY") {
          holidayCount++;
          expectedWorkingDays--;
        } else {
          absentDays++;
        }
      }
    }

    curr.setDate(curr.getDate() + 1);
  }

  const effectiveWorkingDays = Math.max(1, expectedWorkingDays);
  const rawScore = (earnedCredits / effectiveWorkingDays) * 10;
  const score = Math.min(10, Math.max(0, Math.round(rawScore * 10) / 10));

  return {
    score,
    maxScore: 10,
    expectedWorkingDays: Math.round(expectedWorkingDays * 10) / 10,
    earnedCredits: Math.round(earnedCredits * 10) / 10,
    onTimeDays,
    lateMarkOnlyDays,
    lateDays,
    halfDayCutFromLates,
    halfDays,
    absentDays,
    paidLeaveDays: Math.round(paidLeaveDays * 10) / 10,
    unpaidLeaveDays: Math.round(unpaidLeaveDays * 10) / 10,
    holidayCount,
    weeklyOffCount,
  };
}

/**
 * Resolves the effective period month/year/startDate for a target.
 * Handles targets created on the last days of a month (e.g. Nov 30 -> Dec 31)
 * so they cleanly belong to December and start on Dec 1.
 */
function resolveEffectiveTargetPeriod(t: {
  month: number | null;
  year: number;
  startDate: Date;
  endDate: Date;
}) {
  const startD = new Date(t.startDate);
  const endD = new Date(t.endDate);
  const startDay = startD.getUTCDate();
  const useEndMonth =
    (startD.getUTCFullYear() === endD.getUTCFullYear() &&
      startD.getUTCMonth() === endD.getUTCMonth()) ||
    (startDay >= 28 &&
      (endD.getUTCMonth() !== startD.getUTCMonth() ||
        endD.getUTCFullYear() !== startD.getUTCFullYear()));
  const effectiveMonth = useEndMonth ? endD.getUTCMonth() + 1 : t.month;
  const effectiveYear = useEndMonth ? endD.getUTCFullYear() : t.year;
  const effectiveStartDate =
    useEndMonth &&
      effectiveMonth !== null &&
      (startD.getUTCMonth() + 1 !== effectiveMonth || startD.getUTCFullYear() !== effectiveYear)
      ? new Date(Date.UTC(effectiveYear, effectiveMonth - 1, 1, 0, 0, 0, 0))
      : startD;
  return {
    effectiveMonth,
    effectiveYear,
    effectiveStartDate,
    effectiveEndDate: endD,
  };
}

function classifyMetricBucket(title?: string | null, unit?: string | null): string | null {
  const u = (unit || "").trim().toUpperCase();
  const t = (title || "").toLowerCase();
  if (u === "INR" || t.includes("revenue") || t.includes("brokerage") || t.includes("collection")) {
    return "REVENUE";
  }
  if (t.includes("booking") || t.includes("closure") || t.includes("deal")) return "BOOKING";
  if (t.includes("visit")) return "VISIT";
  // Check HR Ops & College metrics before generic "joining" / "onboard" / "call"
  if (t.includes("hr op") || t.includes("compliance")) return "HR_OPS";
  if (t.includes("college") && t.includes("joining")) return "COLLEGE_JOINING";
  if (t.includes("college") || t.includes("campus") || t.includes("drive")) return "COLLEGE_DRIVE";
  if (t.includes("interview") || t.includes("screening") || u === "INTERVIEWS" || u === "INTERVIEW") {
    return "INTERVIEW";
  }
  if (t.includes("joining") || t.includes("hire") || t.includes("onboard") || u === "HIRES" || u === "HIRE") {
    return "JOINING";
  }
  if (t.includes("offer")) return "OFFER";
  if (t.includes("call")) return "CALL";
  if (t.includes("lead")) return "LEAD";
  if (t.includes("meeting")) return "MEETING";
  return null;
}

function classifyActivityBucket(act: {
  title?: string | null;
  activityType?: string | null;
  targetItem?: { title?: string | null; unit?: string | null } | null;
  revenueAmount?: number | null;
}): string | null {
  if (act.targetItem) {
    const itemBucket = classifyMetricBucket(act.targetItem.title, act.targetItem.unit);
    if (itemBucket) return itemBucket;
  }
  const titleBucket = classifyMetricBucket(act.title, null);
  if (titleBucket) return titleBucket;
  const actType = (act.activityType || "").toUpperCase();
  if (actType === "SITE_VISIT") return "VISIT";
  if (actType === "BOOKING") return "BOOKING";
  if (actType === "INTERVIEW") return "INTERVIEW";
  if (actType === "JOINING") return "JOINING";
  if (Number(act.revenueAmount || 0) > 0) return "REVENUE";
  return null;
}

async function replaceTargetItemsPreservingAchievements(
  prisma: any,
  targetId: string,
  itemsToCreate: Array<{
    title: string;
    category: string;
    targetValue: number;
    unit: string;
    weightPercent: number;
    notes?: string | null;
  }>
): Promise<void> {
  const existingItems = await prisma.targetItem.findMany({
    where: { targetId },
    select: { id: true, title: true, unit: true, achievedValue: true },
  });

  if (existingItems.length === 0 && itemsToCreate.length === 0) return;

  const usedExistingIds = new Set<string>();
  await prisma.$transaction(async (tx: any) => {
    for (const item of itemsToCreate) {
      const normTitle = (item.title || "").trim().toLowerCase();
      const normUnit = (item.unit || "").trim().toUpperCase();
      const itemBucket = classifyMetricBucket(item.title, item.unit);

      let matched = existingItems.find(
        (ex: any) =>
          !usedExistingIds.has(ex.id) &&
          (ex.title || "").trim().toLowerCase() === normTitle &&
          (ex.unit || "").trim().toUpperCase() === normUnit
      );
      if (!matched && itemBucket) {
        matched = existingItems.find(
          (ex: any) =>
            !usedExistingIds.has(ex.id) &&
            classifyMetricBucket(ex.title, ex.unit) === itemBucket
        );
      }

      if (matched) usedExistingIds.add(matched.id);

      const created = await tx.targetItem.create({
        data: {
          targetId,
          title: item.title,
          category: item.category,
          targetValue: item.targetValue,
          achievedValue: matched ? Number(matched.achievedValue || 0) : 0,
          unit: item.unit,
          weightPercent: item.weightPercent,
          notes: item.notes,
        },
      });

      if (matched) {
        await tx.targetActivity.updateMany({
          where: { targetId, targetItemId: matched.id },
          data: { targetItemId: created.id },
        });
      }
    }

    if (existingItems.length > 0) {
      await tx.targetItem.deleteMany({
        where: { id: { in: existingItems.map((ex: any) => ex.id) } },
      });
    }
  });
}

async function getTeamHierarchyIds(
  prisma: any,
  leaderId: string,
  organizationId?: string | null
): Promise<string[]> {
  const orgId = organizationId || "org_default_realty";
  // Include all statuses so targets/activities completed in a month stay synced even if a member later resigns/terminates
  const orgStaff = await prisma.employee.findMany({
    where: {
      organizationId: orgId,
    },
    select: { id: true, managerId: true },
  });
  const childrenByMgr = new Map<string, string[]>();
  for (const s of orgStaff) {
    if (s.managerId) {
      const list = childrenByMgr.get(s.managerId) || [];
      list.push(s.id);
      childrenByMgr.set(s.managerId, list);
    }
  }
  const visited = new Set<string>([leaderId]);
  const queue: Array<{ id: string; level: number }> = [];
  for (const cId of childrenByMgr.get(leaderId) || []) {
    if (!visited.has(cId)) {
      visited.add(cId);
      queue.push({ id: cId, level: 1 });
    }
  }
  const ids: string[] = [];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    ids.push(cur.id);
    if (cur.level < 5) {
      for (const subId of childrenByMgr.get(cur.id) || []) {
        if (!visited.has(subId)) {
          visited.add(subId);
          queue.push({ id: subId, level: cur.level + 1 });
        }
      }
    }
  }
  return ids;
}

async function isManagerInHierarchy(
  prisma: any,
  potentialManagerId: string,
  employeeId: string
): Promise<boolean> {
  if (!potentialManagerId || potentialManagerId === employeeId) return false;
  let curId: string | null = employeeId;
  const visited = new Set<string>([employeeId]);
  for (let depth = 0; depth < 6 && curId; depth++) {
    const emp: { managerId: string | null } | null = await prisma.employee.findUnique({
      where: { id: curId },
      select: { managerId: true },
    });
    if (!emp?.managerId) return false;
    if (emp.managerId === potentialManagerId) return true;
    if (visited.has(emp.managerId)) return false;
    visited.add(emp.managerId);
    curId = emp.managerId;
  }
  return false;
}

async function syncSingleLeaderTargets(
  prisma: any,
  leaderId: string,
  organizationId?: string | null,
  periodFilter?: { month?: number | null; year?: number | null }
): Promise<number> {
  const orgId = organizationId || "org_default_realty";
  const subordinateIds = await getTeamHierarchyIds(prisma, leaderId, orgId);
  if (subordinateIds.length === 0) return 0;

  const allLeaderTargets = await prisma.employeeTarget.findMany({
    where: {
      employeeId: leaderId,
      organizationId: orgId,
    },
    include: {
      items: true,
      activities: {
        where: { status: "APPROVED" },
        include: { targetItem: { select: { id: true, title: true, unit: true } } },
      },
    },
  });

  const leaderTargets = allLeaderTargets.filter((lt: any) => {
    const p = resolveEffectiveTargetPeriod(lt);
    if (periodFilter?.year && p.effectiveYear !== periodFilter.year && lt.year !== periodFilter.year) {
      return false;
    }
    if (periodFilter?.month && p.effectiveMonth !== periodFilter.month && lt.month !== periodFilter.month) {
      return false;
    }
    return true;
  });

  if (leaderTargets.length === 0) return 0;

  const allSubordinateTargets = await prisma.employeeTarget.findMany({
    where: {
      employeeId: { in: subordinateIds },
      organizationId: orgId,
    },
    include: {
      items: true,
      activities: {
        where: { status: "APPROVED" },
        include: { targetItem: { select: { id: true, title: true, unit: true } } },
      },
    },
  });

  // Detect mid-level managers among subordinates so we only count their own direct activities
  // (their subordinates are already included via getTeamHierarchyIds, preventing multi-level double-counting).
  const subManagerRows = await prisma.employee.findMany({
    where: {
      organizationId: orgId,
      managerId: { in: subordinateIds },
    },
    select: { managerId: true },
  });
  const midManagerSet = new Set<string>(
    subManagerRows.map((r: any) => r.managerId).filter((id: any): id is string => Boolean(id))
  );

  let syncedCount = 0;
  for (const lt of leaderTargets) {
    const ltPeriod = resolveEffectiveTargetPeriod(lt);
    const memberTargets = allSubordinateTargets.filter((mt: any) => {
      const mtPeriod = resolveEffectiveTargetPeriod(mt);
      if (ltPeriod.effectiveYear && mtPeriod.effectiveYear && ltPeriod.effectiveMonth && mtPeriod.effectiveMonth) {
        return (
          mtPeriod.effectiveYear === ltPeriod.effectiveYear &&
          mtPeriod.effectiveMonth === ltPeriod.effectiveMonth
        );
      }
      return (
        (mt.year === lt.year && mt.month === lt.month) ||
        (new Date(mt.startDate) <= new Date(lt.endDate) && new Date(mt.endDate) >= new Date(lt.startDate))
      );
    });

    const ownApprovedActs = lt.activities || [];

    for (const lItem of lt.items || []) {
      const lBucket = classifyMetricBucket(lItem.title, lItem.unit);
      const lUnit = (lItem.unit || "").trim().toUpperCase();
      const lTitleNorm = (lItem.title || "").toLowerCase().replace(/^team\s+/, "").trim();

      let teamSum = 0;
      for (const mt of memberTargets) {
        if (midManagerSet.has(mt.employeeId)) {
          // Mid-level manager: count only their own directly approved activities
          for (const act of mt.activities || []) {
            const revAmt = Number(act.revenueAmount || 0);
            const actTitleNorm = (act.targetItem?.title || act.title || "")
              .toLowerCase()
              .replace(/^team\s+/, "")
              .replace(/\s*-\s*update$/i, "")
              .trim();
            const actBucket = classifyActivityBucket(act);
            const actUnit = (act.targetItem?.unit || "").trim().toUpperCase();
            if (lUnit === "INR" || lBucket === "REVENUE") {
              if (revAmt > 0) teamSum += revAmt;
              else if (actUnit === "INR") teamSum += Number(act.quantity || 0);
            } else if (
              (actTitleNorm && actTitleNorm === lTitleNorm) ||
              (lBucket && actBucket === lBucket)
            ) {
              teamSum += Number(act.quantity || 0);
            }
          }
          continue;
        }

        const mtItems = mt.items || [];
        let matchedItemSum = 0;
        let matchedAnyItem = false;
        for (const mItem of mtItems) {
          const mBucket = classifyMetricBucket(mItem.title, mItem.unit);
          const mTitleNorm = (mItem.title || "").toLowerCase().replace(/^team\s+/, "").trim();

          const matches =
            mTitleNorm === lTitleNorm ||
            Boolean(lBucket && mBucket && lBucket === mBucket);

          if (matches) {
            matchedAnyItem = true;
            matchedItemSum += Number(mItem.achievedValue || 0);
          }
        }

        if ((lUnit === "INR" || lBucket === "REVENUE") && (!matchedAnyItem || matchedItemSum === 0)) {
          // Fallback to booking/activity revenue on leaf members who don't have a separate INR target item
          const ownRev = Number(mt.currentRevenue || 0);
          if (ownRev > 0) {
            teamSum += ownRev;
            continue;
          }
        }

        teamSum += matchedItemSum;
      }

    // Include leader's own directly approved submissions matching this deliverable
    let ownSum = 0;
    for (const act of ownApprovedActs) {
      const revAmt = Number(act.revenueAmount || 0);
      if (act.targetItemId === lItem.id) {
        ownSum += lUnit === "INR" && revAmt > 0 && Number(act.quantity || 0) <= 1
          ? revAmt
          : Number(act.quantity || 0);
      } else if (!act.targetItemId) {
        const actBucket = classifyActivityBucket(act);
        if (lUnit === "INR" && revAmt > 0) {
          ownSum += revAmt;
        } else if (lBucket && actBucket === lBucket) {
          ownSum += Number(act.quantity || 0);
        }
      }
    }

    const nextAchieved = Math.round((teamSum + ownSum) * 100) / 100;
    if (Math.abs(nextAchieved - Number(lItem.achievedValue || 0)) > 0.001) {
      await prisma.targetItem.update({
        where: { id: lItem.id },
        data: { achievedValue: nextAchieved },
      });
    }
  }

  // Also sync parent currentVisits, currentBookings, currentRevenue without double-counting mid-level leaders
  let sumVisits = 0;
  let sumBookings = 0;
  let sumRevenue = 0;
  for (const mt of memberTargets) {
    if (midManagerSet.has(mt.employeeId)) {
      for (const act of mt.activities || []) {
        if (act.activityType === "SITE_VISIT") sumVisits += Number(act.quantity || 1);
        if (act.activityType === "BOOKING") sumBookings += Number(act.quantity || 1);
        const isInrAct = (act.targetItem?.unit || "").trim().toUpperCase() === "INR";
        const actRev = Number(act.revenueAmount || 0);
        sumRevenue += isInrAct && actRev === 0 ? Number(act.quantity || 0) : actRev;
      }
      continue;
    }

    const mItems = mt.items || [];
    const itemVisits = mItems
      .filter((i: any) => classifyMetricBucket(i.title, i.unit) === "VISIT")
      .reduce((s: number, i: any) => s + Number(i.achievedValue || 0), 0);
    const itemBookings = mItems
      .filter((i: any) => classifyMetricBucket(i.title, i.unit) === "BOOKING")
      .reduce((s: number, i: any) => s + Number(i.achievedValue || 0), 0);
    const itemRev = mItems
      .filter((i: any) => (i.unit || "").trim().toUpperCase() === "INR")
      .reduce((s: number, i: any) => s + Number(i.achievedValue || 0), 0);

    sumVisits += Number(mt.currentVisits || itemVisits || 0);
    sumBookings += Number(mt.currentBookings || itemBookings || 0);
    sumRevenue += Number(mt.currentRevenue || itemRev || 0);
  }
  for (const act of ownApprovedActs) {
    if (act.activityType === "SITE_VISIT") sumVisits += Number(act.quantity || 1);
    if (act.activityType === "BOOKING") sumBookings += Number(act.quantity || 1);
    sumRevenue += Number(act.revenueAmount || 0);
  }

  await prisma.employeeTarget.update({
    where: { id: lt.id },
    data: {
      currentVisits: Math.round(sumVisits),
      currentBookings: Math.round(sumBookings),
      currentRevenue: Math.round(sumRevenue * 100) / 100,
    },
  });
  syncedCount++;
}
return syncedCount;
  }

async function syncTeamLeaderChainFromMember(
  prisma: any,
  memberEmployeeId: string,
  organizationId?: string | null,
  periodFilter?: { month?: number | null; year?: number | null; startDate?: Date; endDate?: Date }
): Promise<void> {
  const orgId = organizationId || "org_default_realty";
  let resolvedFilter: { month?: number | null; year?: number | null } | undefined = periodFilter
    ? { month: periodFilter.month, year: periodFilter.year }
    : undefined;
  if (periodFilter?.startDate && periodFilter?.endDate && periodFilter.year) {
    const eff = resolveEffectiveTargetPeriod({
      month: periodFilter.month ?? null,
      year: periodFilter.year,
      startDate: periodFilter.startDate,
      endDate: periodFilter.endDate,
    });
    resolvedFilter = { month: eff.effectiveMonth, year: eff.effectiveYear };
  }

  let curId: string | null = memberEmployeeId;
  const visited = new Set<string>([memberEmployeeId]);
  for (let depth = 0; depth < 6 && curId; depth++) {
    const emp: { managerId: string | null } | null = await prisma.employee.findUnique({
      where: { id: curId },
      select: { managerId: true },
    });
    const mgrId: string | null | undefined = emp?.managerId;
    if (!mgrId || visited.has(mgrId)) break;
    visited.add(mgrId);
    await syncSingleLeaderTargets(prisma, mgrId, orgId, resolvedFilter);
    curId = mgrId;
  }
}

export const targetRouter = router({
  activeTeamRoster: performanceManageProcedure.query(async ({ ctx }) => {
    const orgId = ctx.session.user.organizationId || "org_default_realty";

    let adminStaffIds = new Set<string>();
    try {
      const permRows = await ctx.prisma.$queryRaw<Array<{ employee_id: string }>>`
        SELECT employee_id FROM admin_user_permissions
      `;
      for (const row of permRows) {
        if (row.employee_id) adminStaffIds.add(row.employee_id);
      }
    } catch {
      // Ignore if table does not exist
    }

    const activeEmployees = await ctx.prisma.employee.findMany({
      where: {
        organizationId: orgId,
        status: { in: ["ACTIVE", "ON_LEAVE"] },
        role: { notIn: ["ADMIN", "HR"] },
        NOT: [
          { employeeCode: { in: ["RS-0001", "SMA-0001"] } },
          { firstName: { equals: "HR", mode: "insensitive" }, lastName: { equals: "Admin", mode: "insensitive" } },
        ],
      },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        employeeCode: true,
        companyName: true,
        managerId: true,
        role: true,
        status: true,
        manager: {
          select: { id: true, firstName: true, lastName: true, employeeCode: true, status: true },
        },
        directReports: {
          where: { status: { in: ["ACTIVE", "ON_LEAVE"] } },
          select: { id: true },
        },
        department: { select: { id: true, name: true } },
        designation: { select: { id: true, title: true } },
      },
      orderBy: [{ firstName: "asc" }, { lastName: "asc" }],
    });
    const isExempt = (emp: any) => {
      if (!emp) return true;
      if (emp.role === "ADMIN" || emp.role === "HR") return true;
      const code = (emp.employeeCode || "").toUpperCase().trim();
      if (["RS-0001", "SMA-0001"].includes(code)) return true;
      const name = `${emp.firstName || ""} ${emp.lastName || ""}`.toLowerCase().trim();
      if (name.includes("hr admin") || name === "admin") return true;
      if (adminStaffIds.has(emp.id)) return true;
      return false;
    };

    return { activeEmployees: activeEmployees.filter((e) => !isExempt(e)), inactiveLeaders: [] };
  }),

  assignEmployeesCompany: performanceManageProcedure
    .input(
      z.object({
        companyName: z.enum(["Realty Smartz", "Smartz Spaces", "EngageXpert", "BuySquad"]),
        employeeIds: z.array(z.string().min(1)).min(1),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const orgId = ctx.session.user.organizationId || "org_default_realty";
      await ctx.prisma.$transaction([
        ctx.prisma.employee.updateMany({
          where: {
            id: { in: input.employeeIds },
            organizationId: orgId,
            status: { in: ["ACTIVE", "ON_LEAVE"] },
          },
          data: { companyName: input.companyName },
        }),
        ctx.prisma.employeeTarget.updateMany({
          where: {
            employeeId: { in: input.employeeIds },
            organizationId: orgId,
          },
          data: { companyName: input.companyName },
        }),
      ]);
      return { success: true, count: input.employeeIds.length, companyName: input.companyName };
    }),

  transferTeamLeader: performanceManageProcedure
    .input(
      z.object({
        fromManagerId: z.string().min(1),
        toManagerId: z.string().min(1),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const orgId = ctx.session.user.organizationId || "org_default_realty";
      if (input.fromManagerId === input.toManagerId) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Source and target Team Leader cannot be the same." });
      }
      const targetTL = await ctx.prisma.employee.findFirst({
        where: { id: input.toManagerId, organizationId: orgId, status: { in: ["ACTIVE", "ON_LEAVE"] } },
        select: { id: true, firstName: true, lastName: true },
      });
      if (!targetTL) {
        throw new TRPCError({ code: "NOT_FOUND", message: "New Team Leader not found or inactive." });
      }
      const res = await ctx.prisma.employee.updateMany({
        where: {
          organizationId: orgId,
          managerId: input.fromManagerId,
          status: { in: ["ACTIVE", "ON_LEAVE"] },
        },
        data: { managerId: input.toManagerId },
      });
      await syncSingleLeaderTargets(ctx.prisma, input.toManagerId, orgId);
      return { success: true, transferredCount: res.count, newLeaderName: `${targetTL.firstName} ${targetTL.lastName}` };
    }),

  setEmployeeManager: performanceManageProcedure
    .input(
      z.object({
        employeeId: z.string().min(1),
        managerId: z.string().nullable(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const orgId = ctx.session.user.organizationId || "org_default_realty";
      if (input.managerId === input.employeeId) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Employee cannot report to themselves." });
      }
      if (input.managerId) {
        const mgr = await ctx.prisma.employee.findFirst({
          where: { id: input.managerId, organizationId: orgId, status: { in: ["ACTIVE", "ON_LEAVE"] } },
          select: { id: true },
        });
        if (!mgr) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Selected Team Leader not found or inactive." });
        }
      }
      const prevEmp = await ctx.prisma.employee.findFirst({
        where: { id: input.employeeId, organizationId: orgId },
        select: { managerId: true },
      });
      const updated = await ctx.prisma.employee.updateMany({
        where: { id: input.employeeId, organizationId: orgId },
        data: { managerId: input.managerId },
      });
      if (updated.count === 0) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Employee not found." });
      }
      if (prevEmp?.managerId && prevEmp.managerId !== input.managerId) {
        await syncSingleLeaderTargets(ctx.prisma, prevEmp.managerId, orgId);
      }
      if (input.managerId) {
        await syncSingleLeaderTargets(ctx.prisma, input.managerId, orgId);
      }
      return { success: true };
    }),

  listAdmin: performanceManageProcedure
    .input(
      z
        .object({
          year: z.number().int().optional(),
          month: z.number().int().optional(),
          employeeId: z.string().optional(),
          departmentId: z.string().optional(),
          companyName: z.string().optional(),
          status: z.string().optional(),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      const orgId = ctx.session.user.organizationId || "org_default_realty";
      const istNow = getISTDateParts(new Date());
      if (!input?.year || (input.year === istNow.year && (!input.month || input.month === istNow.month))) {
        await ensureCurrentMonthRolloverIfEnabled(ctx.prisma, orgId);
      }

      const where: any = {
        organizationId: orgId,
      };

      if (input?.year && input?.month) {
        const monthStart = new Date(Date.UTC(input.year, input.month - 1, 1, 0, 0, 0, 0));
        const monthEnd = new Date(Date.UTC(input.year, input.month, 0, 23, 59, 59, 999));
        where.OR = [
          { year: input.year, month: input.month },
          { startDate: { gte: monthStart, lte: monthEnd } },
          { endDate: { gte: monthStart, lte: monthEnd } },
        ];
      } else {
        if (input?.year) where.year = input.year;
        if (input?.month) where.month = input.month;
      }
      if (input?.employeeId) where.employeeId = input.employeeId;
      if (input?.status) where.status = input.status;
      // Exclude Admin/HR system accounts, but keep employees who already have targets in this period
      // (including RESIGNED/TERMINATED/EXIT staff so completed/updated monthly targets remain visible).
      where.employee = {
        role: { notIn: ["ADMIN", "HR"] },
        NOT: [
          { employeeCode: { in: ["RS-0001", "SMA-0001"] } },
          { firstName: { equals: "HR", mode: "insensitive" }, lastName: { equals: "Admin", mode: "insensitive" } },
        ],
        ...(input?.departmentId ? { departmentId: input.departmentId } : {}),
        ...(input?.companyName && input.companyName !== "ALL"
          ? { companyName: input.companyName }
          : {}),
      };

      if (input?.employeeId) {
        where.employeeId = input.employeeId;
      }
      if (input?.companyName && input.companyName !== "ALL") {
        where.companyName = input.companyName;
      }

      // Keep Team Leader targets freshly synced with all subordinates (debounced 20s to avoid slow refetches)
      const syncKey = `${orgId}:${input?.year ?? "ALL"}:${input?.month ?? "ALL"}`;
      const lastSyncMs = listAdminLeaderSyncGuard.get(syncKey) ?? 0;
      if (Date.now() - lastSyncMs > 20_000) {
        listAdminLeaderSyncGuard.set(syncKey, Date.now());
        const mgrRows = await ctx.prisma.employee.findMany({
          where: { organizationId: orgId, managerId: { not: null } },
          select: { managerId: true },
        });
        const uniqueMgrIds = Array.from(
          new Set(mgrRows.map((m) => m.managerId).filter((id): id is string => Boolean(id)))
        );
        for (const mgrId of uniqueMgrIds) {
          await syncSingleLeaderTargets(ctx.prisma, mgrId, orgId, {
            year: input?.year ?? null,
            month: input?.month ?? null,
          });
        }
      }

        const targets = await ctx.prisma.employeeTarget.findMany({
          where,
          include: {
            employee: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
                email: true,
                status: true,
                employeeCode: true,
                companyName: true,
                managerId: true,
                manager: {
                  select: {
                    id: true,
                    firstName: true,
                    lastName: true,
                    employeeCode: true,
                    designation: { select: { title: true } },
                  },
                },
                directReports: {
                  select: {
                    id: true,
                    firstName: true,
                    lastName: true,
                    status: true,
                    employeeCode: true,
                    companyName: true,
                    designation: { select: { title: true } },
                  },
                },
                department: { select: { id: true, name: true } },
                designation: { select: { id: true, title: true } },
              },
            },
            items: {
              orderBy: { createdAt: "asc" },
            },
            activities: {
              include: {
                targetItem: { select: { id: true, title: true, unit: true } },
              },
              orderBy: [{ activityDate: "desc" }, { createdAt: "desc" }],
            },
          },
          orderBy: [{ year: "desc" }, { month: "desc" }, { createdAt: "desc" }],
        });

        // Compute live scorecard metrics including Discipline 10% for each target
        const rawScorecards = await Promise.all(
          targets.map(async (t) => {
            const {
              effectiveMonth,
              effectiveYear,
              effectiveStartDate,
              effectiveEndDate,
            } = resolveEffectiveTargetPeriod(t);

            // Strictly match resolved period so overlapping start/end boundaries never pull adjacent months twice
            if (input?.year && effectiveYear !== input.year) {
              return null;
            }
            if (
              input?.month &&
              effectiveMonth != null &&
              effectiveMonth !== input.month
            ) {
              return null;
            }

            const discipline = await calculateDisciplineScore(
              ctx.prisma,
              t.employeeId,
              effectiveStartDate,
              effectiveEndDate
            );

            let totalAssignedWeight = 10; // Discipline starts at 10%
            let totalEarnedScore = discipline.score; // Out of 10

            const computedItems = (t.items || []).map((item) => {
              totalAssignedWeight += item.weightPercent || 0;
              const targetVal = item.targetValue || 0;
              const achievedVal = item.achievedValue || 0;

              // Pro-rata achievement percentage for this single item (supports >100% overachievement)
              const itemCompletionRate =
                targetVal > 0 ? achievedVal / targetVal : 0;
              const earnedItemScore =
                Math.round(itemCompletionRate * item.weightPercent * 10) / 10;
              totalEarnedScore += earnedItemScore;

              return {
                ...item,
                itemCompletionRate: Math.round(itemCompletionRate * 100),
                earnedScore: earnedItemScore,
              };
            });

            const finalScore = Math.round(totalEarnedScore * 10) / 10;

            const resolvedCompanyName =
              t.companyName || t.employee?.companyName || "Realty Smartz";

            // For Team Leaders / Managers, also gather team members' synced activities for this period
            // so Admin/Performance viewers can see every single entry that rolled up into the leader's metrics.
            let teamActivities: Array<any> = [];
            if ((t.employee?.directReports?.length ?? 0) > 0) {
              const subordinateIds = await getTeamHierarchyIds(ctx.prisma, t.employeeId, orgId);
              if (subordinateIds.length > 0) {
                const rawSubActs = await ctx.prisma.targetActivity.findMany({
                  where: {
                    employeeId: { in: subordinateIds },
                    target: { organizationId: orgId },
                  },
                  include: {
                    employee: {
                      select: {
                        id: true,
                        firstName: true,
                        lastName: true,
                        status: true,
                        employeeCode: true,
                      },
                    },
                    target: {
                      select: {
                        id: true,
                        month: true,
                        year: true,
                        startDate: true,
                        endDate: true,
                      },
                    },
                    targetItem: { select: { id: true, title: true, unit: true } },
                  },
                  orderBy: [{ activityDate: "desc" }, { createdAt: "desc" }],
                });
                teamActivities = rawSubActs.filter((act) => {
                  if (!act.target) return false;
                  const actP = resolveEffectiveTargetPeriod(act.target);
                  if (effectiveYear && actP.effectiveYear && effectiveMonth && actP.effectiveMonth) {
                    return actP.effectiveYear === effectiveYear && actP.effectiveMonth === effectiveMonth;
                  }
                  return (
                    (act.target.year === t.year && act.target.month === t.month) ||
                    (new Date(act.target.startDate) <= effectiveEndDate &&
                      new Date(act.target.endDate) >= effectiveStartDate)
                  );
                });
              }
            }

            return {
              ...t,
              teamActivities,
              month: effectiveMonth,
              year: effectiveYear,
              companyName: resolvedCompanyName,
              discipline,
              items: computedItems,
              scorecard: {
                disciplineScore: discipline.score,
                maxDiscipline: 10,
                performanceScore: Math.round((finalScore - discipline.score) * 10) / 10,
                totalScore: finalScore,
                totalWeight: totalAssignedWeight,
              },
            };
          })
        );

        // Deduplicate per (employeeId, periodType, year, month) keeping the richest/latest target sheet
        const dedupedScorecardsMap = new Map<
          string,
          NonNullable<(typeof rawScorecards)[number]>
        >();
        for (const sc of rawScorecards) {
          if (!sc) continue;
          const periodKey = `${sc.employeeId}::${sc.periodType || "MONTHLY"}::${sc.year}::${sc.month ?? "ALL"}`;
          const prev = dedupedScorecardsMap.get(periodKey);
          if (!prev) {
            dedupedScorecardsMap.set(periodKey, sc);
          } else {
            const scScore = (sc.activities?.length || 0) * 100 + (sc.items?.length || 0);
            const prevScore = (prev.activities?.length || 0) * 100 + (prev.items?.length || 0);
            if (scScore > prevScore) {
              dedupedScorecardsMap.set(periodKey, sc);
            }
          }
        }
        const targetsWithScorecard = Array.from(dedupedScorecardsMap.values());

        // Pending verification count
        const pendingCount = await ctx.prisma.targetActivity.count({
          where: {
            status: "PENDING",
            target: { organizationId: orgId },
          },
        });

        // Company-wise calculations across the 4 companies
        const TARGET_COMPANIES = [
          "Realty Smartz",
          "Smartz Spaces",
          "EngageXpert",
          "BuySquad",
        ] as const;

        const companyBreakdown = TARGET_COMPANIES.map((company) => {
          const companyTargets = targetsWithScorecard.filter(
            (t) => (t.companyName || "Realty Smartz") === company
          );

          let targetRevenue = 0;
          let achievedRevenue = 0;
          let targetVisits = 0;
          let achievedVisits = 0;
          let targetBookings = 0;
          let achievedBookings = 0;
          let targetCalls = 0;
          let achievedCalls = 0;
          let targetLeads = 0;
          let achievedLeads = 0;
          let scoreSum = 0;

          for (const ct of companyTargets) {
            targetRevenue += ct.targetRevenue || 0;
            achievedRevenue += ct.currentRevenue || 0;
            targetVisits += ct.targetVisits || 0;
            achievedVisits += ct.currentVisits || 0;
            targetBookings += ct.targetBookings || 0;
            achievedBookings += ct.currentBookings || 0;
            scoreSum += ct.scorecard.totalScore || 0;

            for (const it of ct.items || []) {
              const label = ((it.title || "") + " " + (it.category || "")).toLowerCase();
              if (label.includes("call")) {
                targetCalls += it.targetValue || 0;
                achievedCalls += it.achievedValue || 0;
              } else if (label.includes("lead")) {
                targetLeads += it.targetValue || 0;
                achievedLeads += it.achievedValue || 0;
              }
            }
          }

          const avgScore =
            companyTargets.length > 0
              ? Math.round((scoreSum / companyTargets.length) * 10) / 10
              : 0;

          const revenueProgressPct =
            targetRevenue > 0
              ? Math.min(100, Math.round((achievedRevenue / targetRevenue) * 100))
              : 0;

          return {
            companyName: company,
            targetsCount: companyTargets.length,
            targetRevenue,
            achievedRevenue,
            targetVisits,
            achievedVisits,
            targetBookings,
            achievedBookings,
            targetCalls,
            achievedCalls,
            targetLeads,
            achievedLeads,
            avgScore,
            revenueProgressPct,
          };
        });

        // Team Leaders & their team member breakdown
        const targetByEmpId = new Map<string, any>();
        for (const t of targetsWithScorecard) {
          targetByEmpId.set(t.employeeId, t);
        }

        const targetEmployeeIds = Array.from(targetByEmpId.keys());
        const activeOrHasTargetFilter = {
          OR: [
            { status: { in: ["ACTIVE", "ON_LEAVE"] as ("ACTIVE" | "ON_LEAVE")[] } },
            ...(targetEmployeeIds.length > 0 ? [{ id: { in: targetEmployeeIds } }] : []),
          ],
        };

        const allEmployees = await ctx.prisma.employee.findMany({
          where: {
            organizationId: orgId,
            role: { in: ["EMPLOYEE", "MANAGER"] },
            ...activeOrHasTargetFilter,
          },
          select: {
            id: true,
            firstName: true,
            lastName: true,
            status: true,
            employeeCode: true,
            companyName: true,
            managerId: true,
            manager: {
              select: { id: true, firstName: true, lastName: true },
            },
            designation: { select: { title: true } },
            department: { select: { name: true } },
            directReports: {
              where: activeOrHasTargetFilter,
              select: {
                id: true,
                firstName: true,
                lastName: true,
                status: true,
                employeeCode: true,
                companyName: true,
                designation: { select: { title: true } },
              },
            },
          },
        });

        const tlList = allEmployees.filter((emp) => {
          const title = (emp.designation?.title || "").toLowerCase();
          const isTopLeader =
            title.includes("team leader") ||
            title.includes("associate director") ||
            title.includes("dgm") ||
            title.includes("vice president");
          const hasReports = emp.directReports && emp.directReports.length > 0;
          return hasReports || isTopLeader;
        });

        const teamLeaders = tlList.map((tl) => {
          const tlTarget = targetByEmpId.get(tl.id);
          const memberCards = (tl.directReports || []).map((rep) => {
            const repTarget = targetByEmpId.get(rep.id);
            return {
              id: rep.id,
              name: `${rep.firstName} ${rep.lastName}`.trim(),
              status: rep.status,
              employeeCode: rep.employeeCode || "RS",
              companyName: rep.companyName || tl.companyName || "Realty Smartz",
              designation: rep.designation?.title || "Executive",
              hasTarget: !!repTarget,
              targetId: repTarget?.id,
              score: repTarget?.scorecard?.totalScore ?? 0,
              targetRevenue: repTarget?.targetRevenue ?? 0,
              achievedRevenue: repTarget?.currentRevenue ?? 0,
              targetVisits: repTarget?.targetVisits ?? 0,
              achievedVisits: repTarget?.currentVisits ?? 0,
              targetBookings: repTarget?.targetBookings ?? 0,
              achievedBookings: repTarget?.currentBookings ?? 0,
              items: (repTarget?.items ?? []).map((it: any) => ({
                id: it.id,
                title: it.title,
                unit: it.unit || "units",
                targetValue: Number(it.targetValue || 0),
                achievedValue: Number(it.achievedValue || 0),
              })),
            };
          });

          const teamTargetRevenue =
            (tlTarget?.targetRevenue || 0) +
            memberCards.reduce((acc, m) => acc + m.targetRevenue, 0);
          const teamAchievedRevenue =
            (tlTarget?.currentRevenue || 0) +
            memberCards.reduce((acc, m) => acc + m.achievedRevenue, 0);
          const teamTargetVisits =
            (tlTarget?.targetVisits || 0) +
            memberCards.reduce((acc, m) => acc + m.targetVisits, 0);
          const teamAchievedVisits =
            (tlTarget?.currentVisits || 0) +
            memberCards.reduce((acc, m) => acc + m.achievedVisits, 0);
          const teamTargetBookings =
            (tlTarget?.targetBookings || 0) +
            memberCards.reduce((acc, m) => acc + m.targetBookings, 0);
          const teamAchievedBookings =
            (tlTarget?.currentBookings || 0) +
            memberCards.reduce((acc, m) => acc + m.achievedBookings, 0);

          const sumScore =
            (tlTarget?.scorecard?.totalScore || 0) +
            memberCards.reduce((acc, m) => acc + m.score, 0);
          const totalHeadcount = (tlTarget ? 1 : 0) + memberCards.length;
          const teamAvgScore =
            totalHeadcount > 0 ? Math.round((sumScore / totalHeadcount) * 10) / 10 : 0;

          return {
            id: tl.id,
            name: `${tl.firstName} ${tl.lastName}`.trim(),
            employeeCode: tl.employeeCode || "RS",
            companyName: tl.companyName || "Realty Smartz",
            managerId: tl.managerId || null,
            managerName: tl.manager ? `${tl.manager.firstName} ${tl.manager.lastName}`.trim() : null,
            designation: tl.designation?.title || "Team Leader",
            department: tl.department?.name || "Sales",
            memberCount: memberCards.length,
            members: memberCards,
            tlTarget,
            teamStats: {
              teamTargetRevenue,
              teamAchievedRevenue,
              teamTargetVisits,
              teamAchievedVisits,
              teamTargetBookings,
              teamAchievedBookings,
              teamAvgScore,
              progressPct:
                teamTargetRevenue > 0
                  ? Math.min(100, Math.round((teamAchievedRevenue / teamTargetRevenue) * 100))
                  : 0,
            },
          };
        });

        // Overall aggregates
        let totalTargetRevenue = 0;
        let totalAchievedRevenue = 0;
        let totalTargetVisits = 0;
        let totalAchievedVisits = 0;
        let totalTargetBookings = 0;
        let totalAchievedBookings = 0;
        let totalIncentivePaid = 0;
        let sumOfScores = 0;

        for (const t of targetsWithScorecard) {
          totalTargetRevenue += t.targetRevenue || 0;
          totalAchievedRevenue += t.currentRevenue || 0;
          totalTargetVisits += t.targetVisits || 0;
          totalAchievedVisits += t.currentVisits || 0;
          totalTargetBookings += t.targetBookings || 0;
          totalAchievedBookings += t.currentBookings || 0;
          sumOfScores += t.scorecard.totalScore;
          if (t.isBonusAwarded) {
            totalIncentivePaid +=
              (t.incentiveAmount || 0) +
              ((t.incentivePercent || 0) / 100) * (t.currentRevenue || 0);
          }
        }

        const avgScore =
          targetsWithScorecard.length > 0
            ? Math.round((sumOfScores / targetsWithScorecard.length) * 10) / 10
            : 0;

        return {
          targets: targetsWithScorecard,
          pendingVerificationsCount: pendingCount,
          companyBreakdown,
          teamLeaders,
          summary: {
            totalTargetRevenue,
            totalAchievedRevenue,
            totalTargetVisits,
            totalAchievedVisits,
            totalTargetBookings,
            totalAchievedBookings,
            totalIncentivePaid,
            avgScore,
            totalAssigned: targetsWithScorecard.length,
          },
        };
      }),

  getById: protectedProcedure
    .input(z.object({ id: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      const orgId = ctx.session.user.organizationId || "org_default_realty";
      const target = await ctx.prisma.employeeTarget.findFirst({
        where: {
          id: input.id,
          organizationId: orgId,
        },
        include: {
          employee: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
              employeeCode: true,
              department: { select: { id: true, name: true } },
              designation: { select: { id: true, title: true } },
            },
          },
          items: {
            orderBy: { createdAt: "asc" },
          },
          activities: {
            include: { targetItem: true },
            orderBy: { activityDate: "desc" },
          },
        },
      });

      if (!target) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Target not found" });
      }

      const discipline = await calculateDisciplineScore(
        ctx.prisma,
        target.employeeId,
        new Date(target.startDate),
        new Date(target.endDate)
      );

      let totalEarnedScore = discipline.score;
      const computedItems = (target.items || []).map((item) => {
        const targetVal = item.targetValue || 0;
        const achievedVal = item.achievedValue || 0;
        const rate = targetVal > 0 ? achievedVal / targetVal : 0;
        const earned = Math.round(rate * item.weightPercent * 10) / 10;
        totalEarnedScore += earned;
        return {
          ...item,
          completionRate: Math.round(rate * 100),
          earnedScore: earned,
        };
      });

      return {
        ...target,
        discipline,
        items: computedItems,
        totalScore: Math.round(totalEarnedScore * 10) / 10,
      };
    }),

  create: performanceManageProcedure
    .input(createTargetSchema)
    .mutation(async ({ ctx, input }) => {
      const orgId = ctx.session.user.organizationId || "org_default_realty";

      const targetEmployeeIds =
        input.employeeIds && input.employeeIds.length > 0
          ? Array.from(new Set(input.employeeIds))
          : [input.employeeId];

      const createdTargets = [];

      for (const empId of targetEmployeeIds) {
        const employee = await ctx.prisma.employee.findFirst({
          where: { id: empId, organizationId: orgId },
          include: { department: true, designation: true },
        });

        if (!employee) continue;

        const companyName =
          input.companyName || employee.companyName || "Realty Smartz";

        if (!employee.companyName || employee.companyName !== companyName) {
          await ctx.prisma.employee.update({
            where: { id: employee.id },
            data: { companyName },
          });
        }

        const existingTarget = await ctx.prisma.employeeTarget.findFirst({
          where: {
            organizationId: orgId,
            employeeId: empId,
            periodType: input.periodType,
            year: input.year,
            month: input.month || null,
          },
        });

        let target: any;
        let isNew = false;

        if (existingTarget) {
          // Update existing target so there are ZERO duplicate rows or conflicting sheets
          target = await ctx.prisma.employeeTarget.update({
            where: { id: existingTarget.id },
            data: {
              companyName,
              title: input.title,
              startDate: input.startDate,
              endDate: input.endDate,
              targetVisits: input.targetVisits || 0,
              targetBookings: input.targetBookings || 0,
              targetRevenue: input.targetRevenue || 0,
              incentiveAmount: input.incentiveAmount || 0,
              incentivePercent: input.incentivePercent || 0,
              notes: input.notes,
              status: "IN_PROGRESS",
              updatedAt: new Date(),
            },
          });
        } else {
          isNew = true;
          // 1. Create target parent record
          target = await ctx.prisma.employeeTarget.create({
            data: {
              organizationId: orgId,
              employeeId: empId,
              companyName,
              title: input.title,
              periodType: input.periodType,
              month: input.month,
              year: input.year,
              startDate: input.startDate,
              endDate: input.endDate,
              targetVisits: input.targetVisits || 0,
              targetBookings: input.targetBookings || 0,
              targetRevenue: input.targetRevenue || 0,
              incentiveAmount: input.incentiveAmount || 0,
              incentivePercent: input.incentivePercent || 0,
              notes: input.notes,
              createdById: ctx.session.user.id,
              status: "IN_PROGRESS",
            },
          });
        }

        // 2. Prepare items: either user provided or role/department-informed defaults
        let itemsToCreate = input.items || [];

        if (itemsToCreate.length === 0) {
          const deptName = (employee.department?.name || "").toLowerCase();
          const desigName = (employee.designation?.title || "").toLowerCase();
          const titleLower = (input.title || "").toLowerCase();

          if (
            deptName.includes("presales") ||
            desigName.includes("presales") ||
            titleLower.includes("presales")
          ) {
            // Presales Deliverables Preset
            itemsToCreate = [
              {
                title: "Outbound Calling & Prospect Outreach",
                category: "PRESALES",
                targetValue: 500,
                unit: "Calls",
                weightPercent: 30,
                notes: "Direct telephone outreach to prospective buyers",
              },
              {
                title: "Verified Hot & Warm Buyer Leads",
                category: "PRESALES",
                targetValue: 40,
                unit: "Leads",
                weightPercent: 35,
                notes: "Qualified prospective buyers matched with project portfolio",
              },
              {
                title: "Confirmed Site Visits Coordinated",
                category: "PRESALES",
                targetValue: 20,
                unit: "Visits",
                weightPercent: 25,
                notes: "Client site visits scheduled with sales executives",
              },
            ];
          } else if (
            desigName.includes("lead") ||
            desigName.includes("manager") ||
            desigName.includes("tl") ||
            titleLower.includes("team leader")
          ) {
            // Team Leader Deliverables Preset
            itemsToCreate = [
              {
                title: "Team Gross Booked Revenue",
                category: "SALES",
                targetValue: input.targetRevenue || 15000000,
                unit: "INR",
                weightPercent: 40,
                notes: "Total gross deal revenue closed by reporting team",
              },
              {
                title: "Team Confirmed Bookings",
                category: "SALES",
                targetValue: input.targetBookings || 6,
                unit: "Bookings",
                weightPercent: 30,
                notes: "Verified unit bookings closed across the team",
              },
              {
                title: "Team Buyer Site Visits",
                category: "SALES",
                targetValue: input.targetVisits || 40,
                unit: "Visits",
                weightPercent: 20,
                notes: "Total prospective buyer site inspections logged by team",
              },
            ];
          } else if (deptName.includes("hr") || deptName.includes("human")) {
            itemsToCreate = [
              {
                title: "New Candidate Joinings",
                category: "HR",
                targetValue: 3,
                unit: "Hires",
                weightPercent: 40,
                notes: "Verified joining of hired candidates",
              },
              {
                title: "Screenings & Interviews",
                category: "HR",
                targetValue: 25,
                unit: "Interviews",
                weightPercent: 30,
                notes: "Candidate screening and coordination",
              },
              {
                title: "HR Operations & Onboarding",
                category: "HR",
                targetValue: 10,
                unit: "Tasks",
                weightPercent: 20,
                notes: "Documentation and compliance checklists",
              },
            ];
          } else if (
            deptName.includes("it") ||
            deptName.includes("tech") ||
            deptName.includes("develop")
          ) {
            itemsToCreate = [
              {
                title: "Sprint Tasks & Milestones",
                category: "IT",
                targetValue: 8,
                unit: "Tasks",
                weightPercent: 40,
                notes: "Core development tasks shipped",
              },
              {
                title: "Bug Fixes & Maintenance",
                category: "IT",
                targetValue: 12,
                unit: "Fixes",
                weightPercent: 30,
                notes: "Resolution of reported bugs",
              },
              {
                title: "Code Reviews & Documentation",
                category: "IT",
                targetValue: 5,
                unit: "Deliverables",
                weightPercent: 20,
                notes: "Code reviews and architecture docs",
              },
            ];
          } else {
            // Default Sales / Commercial Targets
            itemsToCreate = [
              {
                title: "Site Visits & Client Walkthroughs",
                category: "SALES",
                targetValue: input.targetVisits || 15,
                unit: "Visits",
                weightPercent: 30,
                notes: "Completed prospective buyer site visits",
              },
              {
                title: "Closed Property Deals & Bookings",
                category: "SALES",
                targetValue: input.targetBookings || 2,
                unit: "Bookings",
                weightPercent: 30,
                notes: "Confirmed deals with token / advance",
              },
              {
                title: "Booked Deal Revenue Target",
                category: "SALES",
                targetValue: input.targetRevenue || 5000000,
                unit: "INR",
                weightPercent: 30,
                notes: "Gross sales value closed",
              },
            ];
          }
        }

        // Bulk replace/create items while preserving existing achievedValue & activity links
        if (itemsToCreate.length > 0) {
          await replaceTargetItemsPreservingAchievements(ctx.prisma, target.id, itemsToCreate);
        }

        const targetEff = resolveEffectiveTargetPeriod(target);
        await clearTargetDeletedExclusion(
          ctx.prisma,
          orgId,
          empId,
          targetEff.effectiveYear,
          targetEff.effectiveMonth
        );
        await syncTeamLeaderChainFromMember(ctx.prisma, empId, orgId, {
          month: targetEff.effectiveMonth,
          year: targetEff.effectiveYear,
        });
        await syncSingleLeaderTargets(ctx.prisma, empId, orgId, {
          month: targetEff.effectiveMonth,
          year: targetEff.effectiveYear,
        });
        invalidateListAdminSyncCache(orgId);

        const periodLabel = target.month ? `${target.month}/${target.year}` : `${target.year}`;

        void sendEmployeePushNotification({
          prisma: ctx.prisma,
          employeeId: empId,
          title: isNew ? "🎯 New Targets Assigned" : "🎯 Targets Updated",
          body: `Your performance milestones for ${periodLabel} have been ${isNew ? "assigned" : "updated"}.`,
          url: "/employee-portal/performance",
          type: "target",
        });

        if (employee?.email) {
          const mailFn = isNew ? notifyTargetAssigned : notifyTargetUpdated;
          void mailFn({
            employeeName: `${employee.firstName} ${employee.lastName}`,
            employeeEmail: employee.email,
            employeeCode: employee.employeeCode,
            title: target.title,
            periodText: periodLabel,
            companyName: target.companyName || undefined,
            targetVisits: target.targetVisits,
            targetBookings: target.targetBookings,
            targetRevenue: target.targetRevenue,
            notes: target.notes,
            items: itemsToCreate,
          });
        }

        createdTargets.push(target);
      }

      return createdTargets[0] || null;
    }),

  update: performanceManageProcedure
    .input(updateTargetSchema)
    .mutation(async ({ ctx, input }) => {
      const orgId = ctx.session.user.organizationId || "org_default_realty";

      const existing = await ctx.prisma.employeeTarget.findFirst({
        where: { id: input.id, organizationId: orgId },
      });

      if (!existing) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Target not found" });
      }

      const { id, items, companyName, ...data } = input;
      const updated = await ctx.prisma.employeeTarget.update({
        where: { id },
        data: {
          ...(companyName !== undefined ? { companyName } : {}),
          ...(data.title !== undefined ? { title: data.title } : {}),
          ...(data.periodType !== undefined ? { periodType: data.periodType } : {}),
          ...(data.month !== undefined ? { month: data.month } : {}),
          ...(data.year !== undefined ? { year: data.year } : {}),
          ...(data.startDate !== undefined ? { startDate: data.startDate } : {}),
          ...(data.endDate !== undefined ? { endDate: data.endDate } : {}),
          ...(data.targetVisits !== undefined ? { targetVisits: data.targetVisits } : {}),
          ...(data.targetBookings !== undefined ? { targetBookings: data.targetBookings } : {}),
          ...(data.targetRevenue !== undefined ? { targetRevenue: data.targetRevenue } : {}),
          ...(data.incentiveAmount !== undefined ? { incentiveAmount: data.incentiveAmount } : {}),
          ...(data.incentivePercent !== undefined ? { incentivePercent: data.incentivePercent } : {}),
          ...(data.status !== undefined ? { status: data.status } : {}),
          ...(data.notes !== undefined ? { notes: data.notes } : {}),
          updatedAt: new Date(),
        },
      });

      // Synchronize employee companyName if updated
      if (companyName && existing.employeeId) {
        await ctx.prisma.employee.update({
          where: { id: existing.employeeId },
          data: { companyName },
        });
      }

      // If items provided, synchronize items while preserving existing achievedValue & activity links
      if (items && items.length > 0) {
        await replaceTargetItemsPreservingAchievements(ctx.prisma, id, items);
      }

      const updatedEff = resolveEffectiveTargetPeriod(updated);
      await syncTeamLeaderChainFromMember(ctx.prisma, existing.employeeId, orgId, {
        month: updatedEff.effectiveMonth,
        year: updatedEff.effectiveYear,
      });
      await syncSingleLeaderTargets(ctx.prisma, existing.employeeId, orgId, {
        month: updatedEff.effectiveMonth,
        year: updatedEff.effectiveYear,
      });

      // Notify employee of target updates
      const emp = await ctx.prisma.employee.findUnique({
        where: { id: existing.employeeId },
        select: { email: true, firstName: true, lastName: true, employeeCode: true },
      });

      const periodLabel = updated.month ? `${updated.month}/${updated.year}` : `${updated.year}`;

      void sendEmployeePushNotification({
        prisma: ctx.prisma,
        employeeId: existing.employeeId,
        title: "🎯 Targets Updated",
        body: `Your performance milestones for ${periodLabel} have been updated.`,
        url: "/employee-portal/performance",
        type: "target",
      });

      if (emp?.email) {
        void notifyTargetUpdated({
          employeeName: `${emp.firstName} ${emp.lastName}`,
          employeeEmail: emp.email,
          employeeCode: emp.employeeCode,
          title: updated.title,
          periodText: periodLabel,
          companyName: updated.companyName || undefined,
          targetVisits: updated.targetVisits,
          targetBookings: updated.targetBookings,
          targetRevenue: updated.targetRevenue,
          notes: updated.notes,
          items,
        });
      }

      return updated;
    }),

  bulkUploadSheets: performanceManageProcedure
    .input(
      z.object({
        defaultYear: z.number().int().min(2020).max(2100),
        defaultMonth: z.number().int().min(1).max(12).optional().nullable(),
        sheets: z
          .array(
            z.object({
              employeeIdentifier: z.string().trim().min(1),
              companyName: z
                .enum(["Realty Smartz", "Smartz Spaces", "EngageXpert", "BuySquad"])
                .optional(),
              title: z.string().trim().max(200).optional(),
              periodType: z
                .enum(["WEEKLY", "MONTHLY", "QUARTERLY", "YEARLY"])
                .default("MONTHLY"),
              month: z.number().int().min(1).max(12).optional().nullable(),
              year: z.number().int().min(2020).max(2100).optional(),
              incentiveAmount: z.number().min(0).default(0),
              notes: z.string().trim().max(1000).optional().nullable(),
              items: z
                .array(
                  z.object({
                    title: z.string().trim().min(1).max(200),
                    category: z.string().trim().default("SALES"),
                    targetValue: z.number().min(0),
                    unit: z.string().trim().default("Units"),
                    weightPercent: z.number().min(0).max(100).optional(),
                    notes: z.string().trim().max(500).optional().nullable(),
                  })
                )
                .min(1),
            })
          )
          .min(1)
          .max(250),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const orgId = ctx.session.user.organizationId || "org_default_realty";
      const monthNames = [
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

      const orgEmployees = await ctx.prisma.employee.findMany({
        where: { organizationId: orgId },
        select: {
          id: true,
          employeeCode: true,
          email: true,
          firstName: true,
          lastName: true,
          companyName: true,
          status: true,
        },
      });

      const byCode = new Map<string, (typeof orgEmployees)[number]>();
      const byEmail = new Map<string, (typeof orgEmployees)[number]>();
      const byName = new Map<string, (typeof orgEmployees)[number]>();
      for (const e of orgEmployees) {
        if (e.employeeCode) byCode.set(e.employeeCode.trim().toLowerCase(), e);
        if (e.email) byEmail.set(e.email.trim().toLowerCase(), e);
        const fullName = `${e.firstName || ""} ${e.lastName || ""}`.trim().toLowerCase();
        if (fullName && !byName.has(fullName)) byName.set(fullName, e);
      }

      let createdCount = 0;
      let updatedCount = 0;
      const errors: Array<{ identifier: string; reason: string }> = [];

      for (const sheet of input.sheets) {
        const key = sheet.employeeIdentifier.trim().toLowerCase();
        const emp = byCode.get(key) || byEmail.get(key) || byName.get(key);
        if (!emp) {
          errors.push({
            identifier: sheet.employeeIdentifier,
            reason: "Employee not found by code, email, or full name",
          });
          continue;
        }

        const year = sheet.year ?? input.defaultYear;
        const periodType = sheet.periodType || "MONTHLY";
        const month =
          periodType === "YEARLY"
            ? null
            : (sheet.month ?? input.defaultMonth ?? null);

        if (periodType === "MONTHLY" && !month) {
          errors.push({
            identifier: sheet.employeeIdentifier,
            reason: "Month (1-12) is required for MONTHLY target sheet",
          });
          continue;
        }

        let startDate: Date;
        let endDate: Date;
        if (periodType === "YEARLY") {
          startDate = new Date(Date.UTC(year, 0, 1, 0, 0, 0, 0));
          endDate = new Date(Date.UTC(year, 11, 31, 23, 59, 59, 999));
        } else if (periodType === "QUARTERLY") {
          const qIdx = Math.floor(((month ?? 1) - 1) / 3);
          startDate = new Date(Date.UTC(year, qIdx * 3, 1, 0, 0, 0, 0));
          endDate = new Date(Date.UTC(year, qIdx * 3 + 3, 0, 23, 59, 59, 999));
        } else {
          const mNum = month ?? 1;
          startDate = new Date(Date.UTC(year, mNum - 1, 1, 0, 0, 0, 0));
          endDate = new Date(Date.UTC(year, mNum, 0, 23, 59, 59, 999));
        }

        const companyName = sheet.companyName || emp.companyName || "Realty Smartz";
        if (sheet.companyName && emp.companyName !== sheet.companyName) {
          await ctx.prisma.employee.update({
            where: { id: emp.id },
            data: { companyName: sheet.companyName },
          });
        }

        const hasExplicitWeights = sheet.items.some(
          (it) => typeof it.weightPercent === "number" && it.weightPercent > 0
        );
        const equalBase = Math.floor((90 / sheet.items.length) * 10) / 10;
        const normalizedItems = sheet.items.map((it, idx) => {
          const autoWeight =
            idx === sheet.items.length - 1
              ? Math.round((90 - equalBase * (sheet.items.length - 1)) * 10) / 10
              : equalBase;
          return {
            title: it.title.trim(),
            category: (it.category || "SALES").trim().toUpperCase(),
            targetValue: Number(it.targetValue) || 0,
            unit: (it.unit || "Units").trim(),
            weightPercent: hasExplicitWeights
              ? Math.min(100, Math.max(0, Number(it.weightPercent || 0)))
              : autoWeight,
            notes: it.notes ?? null,
          };
        });

        let targetVisits = 0;
        let targetBookings = 0;
        let targetRevenue = 0;
        for (const it of normalizedItems) {
          const b = classifyMetricBucket(it.title, it.unit);
          if (b === "VISIT") targetVisits += Math.round(it.targetValue);
          else if (b === "BOOKING") targetBookings += Math.round(it.targetValue);
          else if (b === "REVENUE" || it.unit.toUpperCase() === "INR") {
            targetRevenue += it.targetValue;
          }
        }

        const empFullName = `${emp.firstName} ${emp.lastName}`.trim();
        const periodTitle =
          month && month >= 1 && month <= 12
            ? `${monthNames[month - 1]} ${year} Target Sheet - ${empFullName}`
            : `${year} Target Sheet - ${empFullName}`;
        const finalTitle = (sheet.title || periodTitle).slice(0, 200);

        const existingTarget = await ctx.prisma.employeeTarget.findFirst({
          where: {
            organizationId: orgId,
            employeeId: emp.id,
            periodType,
            year,
            month,
          },
        });

        let target: any;
        let isNew = false;
        if (existingTarget) {
          target = await ctx.prisma.employeeTarget.update({
            where: { id: existingTarget.id },
            data: {
              companyName,
              title: finalTitle,
              startDate,
              endDate,
              targetVisits,
              targetBookings,
              targetRevenue,
              incentiveAmount: sheet.incentiveAmount || 0,
              notes: sheet.notes ?? existingTarget.notes,
              status: "IN_PROGRESS",
              updatedAt: new Date(),
            },
          });
          updatedCount++;
        } else {
          isNew = true;
          target = await ctx.prisma.employeeTarget.create({
            data: {
              organizationId: orgId,
              employeeId: emp.id,
              companyName,
              title: finalTitle,
              periodType,
              month,
              year,
              startDate,
              endDate,
              targetVisits,
              targetBookings,
              targetRevenue,
              incentiveAmount: sheet.incentiveAmount || 0,
              incentivePercent: 0,
              notes: sheet.notes ?? null,
              createdById: ctx.session.user.id,
              status: "IN_PROGRESS",
            },
          });
          createdCount++;
        }

        await replaceTargetItemsPreservingAchievements(
          ctx.prisma,
          target.id,
          normalizedItems
        );

        const targetEff = resolveEffectiveTargetPeriod(target);
        await clearTargetDeletedExclusion(
          ctx.prisma,
          orgId,
          emp.id,
          targetEff.effectiveYear,
          targetEff.effectiveMonth
        );
        await syncTeamLeaderChainFromMember(ctx.prisma, emp.id, orgId, {
          month: targetEff.effectiveMonth,
          year: targetEff.effectiveYear,
        });
        await syncSingleLeaderTargets(ctx.prisma, emp.id, orgId, {
          month: targetEff.effectiveMonth,
          year: targetEff.effectiveYear,
        });
        invalidateListAdminSyncCache(orgId);

        const periodText = target.month ? `${target.month}/${target.year}` : `${target.year}`;
        void sendEmployeePushNotification({
          prisma: ctx.prisma,
          employeeId: emp.id,
          title: isNew ? "🎯 New Targets Assigned" : "🎯 Targets Updated",
          body: `Your performance milestones for ${periodText} have been ${isNew ? "assigned" : "updated"}.`,
          url: "/employee-portal/performance",
          type: "target",
        });
      }

      return {
        success: true,
        uploadedCount: createdCount + updatedCount,
        createdCount,
        updatedCount,
        skippedCount: errors.length,
        errors,
      };
    }),

  delete: performanceManageProcedure
    .input(z.object({ id: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const orgId = ctx.session.user.organizationId || "org_default_realty";
      const existing = await ctx.prisma.employeeTarget.findFirst({
        where: { id: input.id, organizationId: orgId },
      });

      if (!existing) {
        return { success: true, alreadyDeleted: true, id: input.id };
      }

      const eff = resolveEffectiveTargetPeriod(existing);
      await markTargetDeletedForPeriod(
        ctx.prisma,
        orgId,
        existing.employeeId,
        eff.effectiveYear,
        eff.effectiveMonth
      );

      await ctx.prisma.employeeTarget.deleteMany({
        where: { id: input.id, organizationId: orgId },
      });

      await syncTeamLeaderChainFromMember(ctx.prisma, existing.employeeId, orgId, {
        month: eff.effectiveMonth,
        year: eff.effectiveYear,
      });
      invalidateListAdminSyncCache(orgId);

      return { success: true, id: input.id };
    }),

  // Logged-in employee's personal targets with scorecard
  myTargets: protectedProcedure.query(async ({ ctx }) => {
    const employeeId = ctx.session.user.id;
    const orgId = ctx.session.user.organizationId || "org_default_realty";
    await ensureCurrentMonthRolloverIfEnabled(ctx.prisma, orgId);
    const directReportsCount = await ctx.prisma.employee.count({
      where: { managerId: employeeId },
    });
    if (directReportsCount > 0) {
      await syncSingleLeaderTargets(ctx.prisma, employeeId, orgId);
    }

    // Only show targets whose startDate has arrived (e.g. a Dec 1 target assigned on Nov 30 shows starting Dec 1)
    const istOffsetMs = 5.5 * 60 * 60 * 1000;
    const nowIst = new Date(Date.now() + istOffsetMs);
    const endOfTodayIst = new Date(
      Date.UTC(nowIst.getUTCFullYear(), nowIst.getUTCMonth(), nowIst.getUTCDate(), 23, 59, 59, 999) - istOffsetMs
    );

    const targets = await ctx.prisma.employeeTarget.findMany({
      where: {
        employeeId,
      },
      include: {
        items: {
          orderBy: { createdAt: "asc" },
        },
        activities: {
          include: { targetItem: true },
          orderBy: { activityDate: "desc" },
        },
      },
      orderBy: [{ year: "desc" }, { month: "desc" }, { createdAt: "desc" }],
    });

    const liveTargets = targets.filter((t) => {
      const { effectiveStartDate } = resolveEffectiveTargetPeriod(t);
      return effectiveStartDate <= endOfTodayIst;
    });

    const enriched = await Promise.all(
      liveTargets.map(async (t) => {
        const {
          effectiveMonth,
          effectiveYear,
          effectiveStartDate,
          effectiveEndDate,
        } = resolveEffectiveTargetPeriod(t);

        const discipline = await calculateDisciplineScore(
          ctx.prisma,
          employeeId,
          effectiveStartDate,
          effectiveEndDate
        );

        let totalEarnedScore = discipline.score;
        const computedItems = (t.items || []).map((item) => {
          const targetVal = item.targetValue || 0;
          const achievedVal = item.achievedValue || 0;
          const rate = targetVal > 0 ? achievedVal / targetVal : 0;
          const earned = Math.round(rate * item.weightPercent * 10) / 10;
          totalEarnedScore += earned;
          return {
            ...item,
            completionRate: Math.round(rate * 100),
            earnedScore: earned,
          };
        });

        return {
          ...t,
          month: effectiveMonth,
          year: effectiveYear,
          companyName: t.companyName || "Realty Smartz",
          discipline,
          items: computedItems,
          totalScore: Math.round(totalEarnedScore * 10) / 10,
        };
      })
    );

    return enriched;
  }),

  // If the logged-in employee is a Team Leader/Manager, get team performance
  myTeamPerformance: protectedProcedure
    .input(
      z
        .object({
          year: z.number().int().optional(),
          month: z.number().int().min(1).max(12).optional(),
          allPeriods: z.boolean().optional(),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      const orgId = ctx.session.user.organizationId || "org_default_realty";
      const employeeId = ctx.session.user.id;
      await ensureCurrentMonthRolloverIfEnabled(ctx.prisma, orgId);

      const me = await ctx.prisma.employee.findUnique({
        where: { id: employeeId },
        include: {
          designation: true,
          department: true,
          directReports: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              status: true,
              employeeCode: true,
              companyName: true,
              designation: { select: { title: true } },
            },
          },
        },
      });

      if (!me) return null;

    const titleLower = (me.designation?.title || "").toLowerCase();
    const isTL =
      (me.directReports && me.directReports.length > 0) ||
      titleLower.includes("lead") ||
      titleLower.includes("manager") ||
      titleLower.includes("head") ||
      titleLower.includes("director") ||
      titleLower.includes("supervisor") ||
      ctx.session.user.role === "HR";

    if (!isTL) return null;

    await syncSingleLeaderTargets(ctx.prisma, employeeId, orgId);

    const orgStaff = await ctx.prisma.employee.findMany({
      where: {
        organizationId: orgId,
      },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        status: true,
        employeeCode: true,
        companyName: true,
        managerId: true,
        designation: { select: { title: true } },
        department: { select: { name: true } },
      },
      orderBy: [{ firstName: "asc" }, { lastName: "asc" }],
    });

    const staffById = new Map(orgStaff.map((s) => [s.id, s]));
    const childrenByMgr = new Map<string, typeof orgStaff>();
    for (const s of orgStaff) {
      if (s.managerId) {
        const list = childrenByMgr.get(s.managerId) || [];
        list.push(s);
        childrenByMgr.set(s.managerId, list);
      }
    }

    // Traverse full reporting hierarchy under `me.id` (BFS, cycle-safe)
    const visited = new Set<string>([me.id]);
    const queue: Array<{ emp: (typeof orgStaff)[number]; level: number }> = [];
    for (const child of childrenByMgr.get(me.id) || []) {
      if (!visited.has(child.id)) {
        visited.add(child.id);
        queue.push({ emp: child, level: 1 });
      }
    }

    const allHierarchyMembers: Array<{
      id: string;
      firstName: string;
      lastName: string;
      status: string;
      employeeCode: string | null;
      companyName: string | null;
      managerId: string | null;
      managerName: string | null;
      level: number;
      directReportsCount: number;
      designation: { title: string } | null;
      department: { name: string } | null;
    }> = [];

    while (queue.length > 0) {
      const current = queue.shift()!;
      const mgr = current.emp.managerId ? staffById.get(current.emp.managerId) : null;
      const subReports = childrenByMgr.get(current.emp.id) || [];
      allHierarchyMembers.push({
        ...current.emp,
        managerName: mgr ? `${mgr.firstName} ${mgr.lastName}`.trim() : null,
        level: current.level,
        directReportsCount: subReports.length,
      });
      if (current.level < 5) {
        for (const sub of subReports) {
          if (!visited.has(sub.id)) {
            visited.add(sub.id);
            queue.push({ emp: sub, level: current.level + 1 });
          }
        }
      }
    }

    const allReportIds = allHierarchyMembers.map((r) => r.id);
    const teamTargetsRaw = allReportIds.length
      ? await ctx.prisma.employeeTarget.findMany({
        where: {
          employeeId: { in: allReportIds },
          organizationId: orgId,
        },
        include: {
          employee: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              status: true,
              employeeCode: true,
              companyName: true,
              designation: { select: { title: true } },
            },
          },
          items: true,
          activities: {
            include: { targetItem: { select: { id: true, title: true, unit: true } } },
            orderBy: { activityDate: "desc" },
          },
        },
        orderBy: [{ year: "desc" }, { month: "desc" }, { createdAt: "desc" }],
      })
      : [];

    const istNow = getISTDateParts(new Date());
    const yearsSet = new Set<number>([istNow.year, istNow.year - 1]);
    const periodsMap = new Map<string, { year: number; month: number; count: number }>();

    for (const t of teamTargetsRaw) {
      const { effectiveYear, effectiveMonth } = resolveEffectiveTargetPeriod(t);
      yearsSet.add(effectiveYear);
      if (effectiveMonth != null) {
        const key = `${effectiveYear}-${String(effectiveMonth).padStart(2, "0")}`;
        const prev = periodsMap.get(key) || { year: effectiveYear, month: effectiveMonth, count: 0 };
        prev.count += 1;
        periodsMap.set(key, prev);
      }
    }

    const availableYears = Array.from(yearsSet).sort((a, b) => b - a);
    const availablePeriods = Array.from(periodsMap.values()).sort(
      (a, b) => b.year - a.year || b.month - a.month
    );

    // Resolve requested period; if omitted (and allPeriods is false), prefer current month when targets exist, else latest available
    let filterYear = input?.year;
    let filterMonth = input?.month;
    if (!input?.allPeriods && filterYear == null && filterMonth == null) {
      const hasCurMonth = availablePeriods.some(
        (p) => p.year === istNow.year && p.month === istNow.month
      );
      if (hasCurMonth) {
        filterYear = istNow.year;
        filterMonth = istNow.month;
      } else if (availablePeriods.length > 0) {
        filterYear = availablePeriods[0].year;
        filterMonth = availablePeriods[0].month;
      }
    }

    // Keep separated members visible if they have a target in the active / selected period
    const curMonthStart = new Date(
      Date.UTC(filterYear ?? istNow.year, (filterMonth ?? istNow.month) - 1, 1, 0, 0, 0, 0)
    );
    const curMonthEnd = new Date(
      Date.UTC(filterYear ?? istNow.year, filterMonth ?? istNow.month, 0, 23, 59, 59, 999)
    );
    const empIdsWithSelectedPeriodTarget = new Set<string>();
    for (const t of teamTargetsRaw) {
      const { effectiveYear, effectiveMonth, effectiveStartDate, effectiveEndDate } =
        resolveEffectiveTargetPeriod(t);
      const matchesPeriod =
        filterYear != null && filterMonth != null
          ? (effectiveYear === filterYear && effectiveMonth === filterMonth) ||
            (effectiveStartDate <= curMonthEnd && effectiveEndDate >= curMonthStart)
          : filterYear != null
            ? effectiveYear === filterYear
            : (effectiveYear === istNow.year && effectiveMonth === istNow.month) ||
              (effectiveStartDate <= curMonthEnd && effectiveEndDate >= curMonthStart);
      if (matchesPeriod) {
        empIdsWithSelectedPeriodTarget.add(t.employeeId);
      }
    }

    const hierarchyMembers = allHierarchyMembers.filter(
      (m) =>
        m.status === "ACTIVE" ||
        m.status === "ON_LEAVE" ||
        empIdsWithSelectedPeriodTarget.has(m.id)
    );
    const visibleDirectReports = (me.directReports || []).filter(
      (d) =>
        d.status === "ACTIVE" ||
        d.status === "ON_LEAVE" ||
        empIdsWithSelectedPeriodTarget.has(d.id)
    );
    const reportIds = hierarchyMembers.map((r) => r.id);
    const reportIdSet = new Set(reportIds);
    const visibleTeamTargetsRaw = teamTargetsRaw.filter((t) => {
      if (!reportIdSet.has(t.employeeId)) return false;
      const { effectiveYear, effectiveMonth } = resolveEffectiveTargetPeriod(t);
      if (filterYear != null && effectiveYear !== filterYear) return false;
      if (filterMonth != null && effectiveMonth !== filterMonth) return false;
      return true;
    });

    const teamTargets = await Promise.all(
      visibleTeamTargetsRaw.map(async (t) => {
        const {
          effectiveMonth,
          effectiveYear,
          effectiveStartDate,
          effectiveEndDate,
        } = resolveEffectiveTargetPeriod(t);
        const discipline = await calculateDisciplineScore(
          ctx.prisma,
          t.employeeId,
          effectiveStartDate,
          effectiveEndDate
        );
        let perfEarned = 0;
        const computedItems = (t.items || []).map((item) => {
          const rate =
            item.targetValue > 0 ? item.achievedValue / item.targetValue : 0;
          const earned = Math.round(rate * item.weightPercent * 10) / 10;
          perfEarned += earned;
          return {
            ...item,
            completionRate: Math.round(rate * 100),
            earnedScore: earned,
          };
        });
        const totalScore = Math.round((perfEarned + discipline.score) * 10) / 10;
        return {
          ...t,
          month: effectiveMonth,
          year: effectiveYear,
          items: computedItems,
          discipline,
          totalScore,
        };
      })
    );

    let teamTargetRevenue = 0;
    let teamAchievedRevenue = 0;
    let teamTargetVisits = 0;
    let teamAchievedVisits = 0;
    let teamTargetBookings = 0;
    let teamAchievedBookings = 0;
    let scoreSum = 0;

    // Aggregate latest target per team member
    const latestTargetByEmp = new Map<string, (typeof teamTargets)[number]>();
    for (const t of teamTargets) {
      if (!latestTargetByEmp.has(t.employeeId)) {
        latestTargetByEmp.set(t.employeeId, t);
      }
    }

    for (const t of latestTargetByEmp.values()) {
      const itemsList = t.items || [];
      const itemVisitsTarget = itemsList
        .filter((i) => i.title.toLowerCase().includes("visit"))
        .reduce((s, i) => s + (i.targetValue || 0), 0);
      const itemVisitsAchieved = itemsList
        .filter((i) => i.title.toLowerCase().includes("visit"))
        .reduce((s, i) => s + (i.achievedValue || 0), 0);
      const itemBookingsTarget = itemsList
        .filter((i) => i.title.toLowerCase().includes("booking"))
        .reduce((s, i) => s + (i.targetValue || 0), 0);
      const itemBookingsAchieved = itemsList
        .filter((i) => i.title.toLowerCase().includes("booking"))
        .reduce((s, i) => s + (i.achievedValue || 0), 0);
      const itemRevTarget = itemsList
        .filter((i) => (i.unit || "").toUpperCase() === "INR")
        .reduce((s, i) => s + (i.targetValue || 0), 0);
      const itemRevAchieved = itemsList
        .filter((i) => (i.unit || "").toUpperCase() === "INR")
        .reduce((s, i) => s + (i.achievedValue || 0), 0);

      teamTargetRevenue += t.targetRevenue || itemRevTarget || 0;
      teamAchievedRevenue += t.currentRevenue || itemRevAchieved || 0;
      teamTargetVisits += t.targetVisits || itemVisitsTarget || 0;
      teamAchievedVisits += t.currentVisits || itemVisitsAchieved || 0;
      teamTargetBookings += t.targetBookings || itemBookingsTarget || 0;
      teamAchievedBookings += t.currentBookings || itemBookingsAchieved || 0;
      scoreSum += t.totalScore || 0;
    }

    const matchingTargetIds = teamTargets.map((t) => t.id);

    const [teamPendingActivities, teamAllActivities] = reportIds.length
      ? await Promise.all([
        ctx.prisma.targetActivity.findMany({
          where: {
            employeeId: { in: reportIds },
            status: "PENDING",
            target: { organizationId: orgId },
          },
          include: {
            employee: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
                employeeCode: true,
              },
            },
            targetItem: { select: { id: true, title: true, unit: true } },
          },
          orderBy: { createdAt: "desc" },
        }),
        ctx.prisma.targetActivity.findMany({
          where: {
            employeeId: { in: reportIds },
            ...(filterYear != null || filterMonth != null
              ? { targetId: { in: matchingTargetIds } }
              : {}),
            target: { organizationId: orgId },
          },
          include: {
            employee: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
                employeeCode: true,
              },
            },
            targetItem: { select: { id: true, title: true, unit: true } },
          },
          orderBy: { createdAt: "desc" },
          take: 150,
        }),
      ])
      : [[], []];

    const teamAvgScore =
      latestTargetByEmp.size > 0
        ? Math.round((scoreSum / latestTargetByEmp.size) * 10) / 10
        : 0;

    return {
      isTeamLeader: true,
      leaderName: `${me.firstName} ${me.lastName}`,
      companyName: me.companyName || "Realty Smartz",
      availableYears,
      availablePeriods,
      appliedYear: filterYear ?? null,
      appliedMonth: filterMonth ?? null,
      memberCount: hierarchyMembers.length,
      directReportCount: visibleDirectReports.length,
      directReports: visibleDirectReports,
      hierarchyMembers,
      teamTargets,
      teamPendingActivities,
      teamAllActivities,
      summary: {
        teamTargetRevenue,
        teamAchievedRevenue,
        teamTargetVisits,
        teamAchievedVisits,
        teamTargetBookings,
        teamAchievedBookings,
        teamAvgScore,
        progressPct:
          teamTargetRevenue > 0
            ? Math.min(100, Math.round((teamAchievedRevenue / teamTargetRevenue) * 100))
            : teamAvgScore,
      },
    };
  }),

  // Employee or Admin logs activity / completion
  logActivity: protectedProcedure
    .input(logTargetActivitySchema)
    .mutation(async ({ ctx, input }) => {
      const target = await ctx.prisma.employeeTarget.findUnique({
        where: { id: input.targetId },
      });

      if (!target) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Target not found" });
      }

      const isOwner = target.employeeId === ctx.session.user.id;
      const isAdmin =
        ctx.session.user.role === "ADMIN" || ctx.session.user.role === "HR";

      if (!isOwner && !isAdmin) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Not permitted to log activity for this target",
        });
      }

      // If Admin logs it, it is automatically APPROVED. If employee submits, it is PENDING verification.
      const initialStatus = isAdmin ? "APPROVED" : "PENDING";

      const activity = await ctx.prisma.targetActivity.create({
        data: {
          targetId: input.targetId,
          targetItemId: input.targetItemId || null,
          employeeId: target.employeeId,
          activityType: input.activityType,
          title: input.title,
          projectName: input.projectName || "",
          clientName: input.clientName || "",
          clientPhone: input.clientPhone,
          unitNumber: input.unitNumber,
          quantity: input.quantity,
          revenueAmount: input.revenueAmount,
          activityDate: input.activityDate,
          notes: input.notes,
          proofUrl: input.proofUrl,
          status: initialStatus,
          verifiedById: isAdmin ? ctx.session.user.id : null,
          verifiedAt: isAdmin ? new Date() : null,
        },
      });

      // If approved immediately (by Admin), update TargetItem and totals right away
      if (initialStatus === "APPROVED") {
        let linkedItemIsInr = false;
        if (input.targetItemId) {
          const linkedItem = await ctx.prisma.targetItem.findUnique({
            where: { id: input.targetItemId },
          });
          linkedItemIsInr = (linkedItem?.unit || "").toUpperCase() === "INR";
          const incrementVal =
            linkedItemIsInr && input.revenueAmount > 0 && input.quantity <= 1
              ? input.revenueAmount
              : input.quantity;
          await ctx.prisma.targetItem.update({
            where: { id: input.targetItemId },
            data: {
              achievedValue: { increment: incrementVal },
            },
          });
        }

        // If revenueAmount > 0 was entered alongside a booking/deal, also credit INR revenue TargetItems
        if (input.revenueAmount > 0 && !linkedItemIsInr) {
          await ctx.prisma.targetItem.updateMany({
            where: {
              targetId: input.targetId,
              unit: "INR",
            },
            data: {
              achievedValue: { increment: input.revenueAmount },
            },
          });
        }

        if (input.activityType === "SITE_VISIT") {
          await ctx.prisma.employeeTarget.update({
            where: { id: input.targetId },
            data: { currentVisits: { increment: input.quantity || 1 } },
          });
        } else if (input.activityType === "BOOKING") {
          await ctx.prisma.employeeTarget.update({
            where: { id: input.targetId },
            data: {
              currentBookings: { increment: input.quantity || 1 },
              currentRevenue: { increment: input.revenueAmount },
            },
          });
        } else if (input.revenueAmount > 0) {
          await ctx.prisma.employeeTarget.update({
            where: { id: input.targetId },
            data: {
              currentRevenue: { increment: input.revenueAmount },
            },
          });
        }
        await syncTeamLeaderChainFromMember(ctx.prisma, target.employeeId, target.organizationId, {
          month: target.month,
          year: target.year,
          startDate: target.startDate,
          endDate: target.endDate,
        });
      } else {
        // Notify direct manager & hierarchical Team Leaders in the upline about the pending approval
        void (async () => {
          try {
            const submitter = await ctx.prisma.employee.findUnique({
              where: { id: target.employeeId },
              select: { firstName: true, lastName: true, managerId: true },
            });
            const submitterName = submitter
              ? `${submitter.firstName} ${submitter.lastName}`.trim()
              : "Team Member";
            const seenManagers = new Set<string>([target.employeeId]);
            let cursorManagerId = submitter?.managerId ?? null;
            let depth = 0;

            while (cursorManagerId && !seenManagers.has(cursorManagerId) && depth < 5) {
              seenManagers.add(cursorManagerId);
              const mgrId: string = cursorManagerId;
              void sendEmployeePushNotification({
                prisma: ctx.prisma,
                employeeId: mgrId,
                title: "🎯 Team Target Approval Needed",
                body: `${submitterName} submitted "${input.title || input.activityType.replace(/_/g, " ")}" for approval.`,
                url: "/employee-portal/performance",
                type: "target",
              });
              const mgr = await ctx.prisma.employee.findUnique({
                where: { id: mgrId },
                select: { managerId: true },
              });
              cursorManagerId = mgr?.managerId ?? null;
              depth++;
            }
          } catch (err) {
            console.warn("[target.logActivity] Failed to notify upline managers:", err);
          }
        })();
      }

      return activity;
    }),

  // Explicit on-demand sync for Team Leaders / Managers
  syncTeamTargets: protectedProcedure.mutation(async ({ ctx }) => {
    const orgId = ctx.session.user.organizationId || "org_default_realty";
    const synced = await syncSingleLeaderTargets(ctx.prisma, ctx.session.user.id, orgId);
    return { success: true, synced };
  }),

  // List all pending activities needing verification (Admin)
  listPendingVerifications: performanceManageProcedure.query(async ({ ctx }) => {
    const orgId = ctx.session.user.organizationId || "org_default_realty";

    return ctx.prisma.targetActivity.findMany({
      where: {
        status: "PENDING",
        target: { organizationId: orgId },
      },
      include: {
        employee: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            employeeCode: true,
            department: { select: { name: true } },
          },
        },
        target: {
          select: {
            id: true,
            title: true,
            month: true,
            year: true,
          },
        },
        targetItem: true,
      },
      orderBy: { createdAt: "desc" },
    });
  }),

  // List all activities (Pending / Approved / Rejected / All) for Admin management
  listActivitiesAdmin: performanceManageProcedure
    .input(
      z
        .object({
          status: z.enum(["ALL", "PENDING", "APPROVED", "REJECTED"]).default("ALL"),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      const orgId = ctx.session.user.organizationId || "org_default_realty";
      const status = input?.status ?? "ALL";

      return ctx.prisma.targetActivity.findMany({
        where: {
          ...(status !== "ALL" ? { status } : {}),
          target: { organizationId: orgId },
        },
        include: {
          employee: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              employeeCode: true,
              department: { select: { name: true } },
            },
          },
          target: {
            select: {
              id: true,
              title: true,
              month: true,
              year: true,
            },
          },
          targetItem: true,
        },
        orderBy: { createdAt: "desc" },
        take: 250,
      });
    }),

  // Bulk approve or reject multiple pending activities in 1 action
  bulkVerifyActivities: protectedProcedure
    .input(
      z.object({
        activityIds: z.array(z.string().min(1)).min(1).max(100),
        action: z.enum(["APPROVE", "REJECT"]),
        rejectionReason: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const orgId = ctx.session.user.organizationId || "org_default_realty";
      const isAdmin = await hasModulePermission(
        ctx.prisma,
        ctx.session.user.id,
        ctx.session.user.role,
        "performance"
      );
      const activities = await ctx.prisma.targetActivity.findMany({
        where: {
          id: { in: input.activityIds },
          status: "PENDING",
          target: { organizationId: orgId },
        },
        include: { target: true, targetItem: true, employee: true },
      });

      let processed = 0;
      const syncedEmpIds = new Set<string>();
      for (const activity of activities) {
        const isManager =
          activity.employee?.managerId === ctx.session.user.id ||
          (await isManagerInHierarchy(ctx.prisma, ctx.session.user.id, activity.employeeId));
        if (!isAdmin && !isManager) continue;

        if (input.action === "APPROVE") {
          await ctx.prisma.targetActivity.update({
            where: { id: activity.id },
            data: {
              status: "APPROVED",
              verifiedById: ctx.session.user.id,
              verifiedAt: new Date(),
            },
          });

          const linkedItemIsInr = (activity.targetItem?.unit || "").toUpperCase() === "INR";
          const revAmt = Number(activity.revenueAmount || 0);
          if (activity.targetItemId) {
            const incrementVal =
              linkedItemIsInr && revAmt > 0 && activity.quantity <= 1
                ? revAmt
                : activity.quantity;
            await ctx.prisma.targetItem.update({
              where: { id: activity.targetItemId },
              data: { achievedValue: { increment: incrementVal } },
            });
          }
          if (revAmt > 0 && !linkedItemIsInr) {
            await ctx.prisma.targetItem.updateMany({
              where: { targetId: activity.targetId, unit: "INR" },
              data: { achievedValue: { increment: revAmt } },
            });
          }
          if (activity.activityType === "SITE_VISIT") {
            await ctx.prisma.employeeTarget.update({
              where: { id: activity.targetId },
              data: { currentVisits: { increment: activity.quantity || 1 } },
            });
          } else if (activity.activityType === "BOOKING") {
            await ctx.prisma.employeeTarget.update({
              where: { id: activity.targetId },
              data: {
                currentBookings: { increment: activity.quantity || 1 },
                currentRevenue: { increment: revAmt },
              },
            });
          } else if (revAmt > 0) {
            await ctx.prisma.employeeTarget.update({
              where: { id: activity.targetId },
              data: { currentRevenue: { increment: revAmt } },
            });
          }
        } else {
          await ctx.prisma.targetActivity.update({
            where: { id: activity.id },
            data: {
              status: "REJECTED",
              verifiedById: ctx.session.user.id,
              verifiedAt: new Date(),
              rejectionReason: input.rejectionReason || "Verification rejected by manager",
            },
          });
        }
        if (input.action === "APPROVE") {
          syncedEmpIds.add(activity.employeeId);
        }
        processed++;
      }

      for (const empId of syncedEmpIds) {
        const sampleAct = activities.find((a) => a.employeeId === empId);
        if (sampleAct?.target) {
          await syncTeamLeaderChainFromMember(
            ctx.prisma,
            empId,
            sampleAct.target.organizationId,
            {
              month: sampleAct.target.month,
              year: sampleAct.target.year,
              startDate: sampleAct.target.startDate,
              endDate: sampleAct.target.endDate,
            }
          );
        }
      }

      return { success: true, processed };
    }),

  // Admin edits any submitted activity (even after approval) and syncs TargetItem totals
  updateActivity: performanceManageProcedure
    .input(
      z.object({
        id: z.string().min(1),
        title: z.string().optional(),
        quantity: z.number().min(0.01).optional(),
        revenueAmount: z.number().min(0).optional(),
        projectName: z.string().optional(),
        clientName: z.string().optional(),
        notes: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const existing = await ctx.prisma.targetActivity.findUnique({
        where: { id: input.id },
        include: { targetItem: true },
      });
      if (!existing) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Activity not found" });
      }

      const nextQty = input.quantity ?? existing.quantity;
      const nextRev = input.revenueAmount ?? Number(existing.revenueAmount || 0);
      const oldRev = Number(existing.revenueAmount || 0);

      const updated = await ctx.prisma.targetActivity.update({
        where: { id: input.id },
        data: {
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.quantity !== undefined ? { quantity: nextQty } : {}),
          ...(input.revenueAmount !== undefined ? { revenueAmount: nextRev } : {}),
          ...(input.projectName !== undefined ? { projectName: input.projectName } : {}),
          ...(input.clientName !== undefined ? { clientName: input.clientName } : {}),
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
        },
      });

      if (existing.status === "APPROVED") {
        const linkedItemIsInr = (existing.targetItem?.unit || "").toUpperCase() === "INR";
        if (existing.targetItemId) {
          const oldVal =
            linkedItemIsInr && oldRev > 0 && existing.quantity <= 1 ? oldRev : existing.quantity;
          const newVal =
            linkedItemIsInr && nextRev > 0 && nextQty <= 1 ? nextRev : nextQty;
          const diff = newVal - oldVal;
          if (diff !== 0) {
            const currentVal = existing.targetItem?.achievedValue ?? 0;
            await ctx.prisma.targetItem.update({
              where: { id: existing.targetItemId },
              data: { achievedValue: Math.max(0, currentVal + diff) },
            });
          }
        }
        const revDiff = nextRev - oldRev;
        if (revDiff !== 0 && !linkedItemIsInr) {
          const inrItems = await ctx.prisma.targetItem.findMany({
            where: { targetId: existing.targetId, unit: "INR" },
          });
          for (const item of inrItems) {
            await ctx.prisma.targetItem.update({
              where: { id: item.id },
              data: { achievedValue: Math.max(0, (item.achievedValue || 0) + revDiff) },
            });
          }
        }

        const remainingApproved = await ctx.prisma.targetActivity.findMany({
          where: { targetId: existing.targetId, status: "APPROVED" },
        });
        let currentVisits = 0;
        let currentBookings = 0;
        let currentRevenue = 0;
        for (const act of remainingApproved) {
          if (act.activityType === "SITE_VISIT") currentVisits += Number(act.quantity || 1);
          if (act.activityType === "BOOKING") {
            currentBookings += Number(act.quantity || 1);
            currentRevenue += Number(act.revenueAmount || 0);
          } else if (Number(act.revenueAmount || 0) > 0) {
            currentRevenue += Number(act.revenueAmount || 0);
          }
        }
        await ctx.prisma.employeeTarget.update({
          where: { id: existing.targetId },
          data: { currentVisits, currentBookings, currentRevenue },
        });
        const parentTarget = await ctx.prisma.employeeTarget.findUnique({
          where: { id: existing.targetId },
          select: { employeeId: true, organizationId: true, month: true, year: true, startDate: true, endDate: true },
        });
        if (parentTarget) {
          await syncTeamLeaderChainFromMember(
            ctx.prisma,
            parentTarget.employeeId,
            parentTarget.organizationId,
            {
              month: parentTarget.month,
              year: parentTarget.year,
              startDate: parentTarget.startDate,
              endDate: parentTarget.endDate,
            }
          );
        }
      }

      return updated;
    }),

  // Admin or Team Leader verifies or rejects an activity
  verifyActivity: protectedProcedure
    .input(verifyTargetActivitySchema)
    .mutation(async ({ ctx, input }) => {
      const orgId = ctx.session.user.organizationId || "org_default_realty";
      const activity = await ctx.prisma.targetActivity.findUnique({
        where: { id: input.activityId },
        include: { target: true, targetItem: true, employee: true },
      });

      if (!activity || activity.target.organizationId !== orgId) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Activity submission not found",
        });
      }

      const isAdmin = await hasModulePermission(
        ctx.prisma,
        ctx.session.user.id,
        ctx.session.user.role,
        "performance"
      );
      const isManager =
        activity.employee?.managerId === ctx.session.user.id ||
        (await isManagerInHierarchy(ctx.prisma, ctx.session.user.id, activity.employeeId));
      if (!isAdmin && !isManager) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Only administrators, performance managers, or Team Leaders in hierarchy can verify or reject submissions.",
        });
      }

      const desiredStatus = input.action === "APPROVE" ? "APPROVED" : "REJECTED";
      if (activity.status === desiredStatus) {
        return { success: true, status: activity.status, activity };
      }
      if (activity.status !== "PENDING") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `This submission has already been ${activity.status.toLowerCase()}.`,
        });
      }

      if (input.action === "APPROVE") {
        // 1. Mark approved
        const updated = await ctx.prisma.targetActivity.update({
          where: { id: input.activityId },
          data: {
            status: "APPROVED",
            verifiedById: ctx.session.user.id,
            verifiedAt: new Date(),
          },
        });

        // 2. Increment achievedValue on the linked TargetItem
        const linkedItemIsInr = (activity.targetItem?.unit || "").toUpperCase() === "INR";
        if (activity.targetItemId) {
          const revAmt = Number(activity.revenueAmount || 0);
          const incrementVal =
            linkedItemIsInr && revAmt > 0 && activity.quantity <= 1
              ? revAmt
              : activity.quantity;
          await ctx.prisma.targetItem.update({
            where: { id: activity.targetItemId },
            data: {
              achievedValue: { increment: incrementVal },
            },
          });
        }

        // If revenueAmount > 0 was entered alongside a booking/deal, also credit INR revenue TargetItems
        const revAmt = Number(activity.revenueAmount || 0);
        if (revAmt > 0 && !linkedItemIsInr) {
          await ctx.prisma.targetItem.updateMany({
            where: {
              targetId: activity.targetId,
              unit: "INR",
            },
            data: {
              achievedValue: { increment: revAmt },
            },
          });
        }

        // 3. Update legacy visits/bookings/revenue on target parent
        if (activity.activityType === "SITE_VISIT") {
          await ctx.prisma.employeeTarget.update({
            where: { id: activity.targetId },
            data: { currentVisits: { increment: activity.quantity || 1 } },
          });
        } else if (activity.activityType === "BOOKING") {
          await ctx.prisma.employeeTarget.update({
            where: { id: activity.targetId },
            data: {
              currentBookings: { increment: activity.quantity || 1 },
              currentRevenue: { increment: revAmt },
            },
          });
        } else if (revAmt > 0) {
          await ctx.prisma.employeeTarget.update({
            where: { id: activity.targetId },
            data: {
              currentRevenue: { increment: revAmt },
            },
          });
        }

        await syncTeamLeaderChainFromMember(
          ctx.prisma,
          activity.target.employeeId,
          activity.target.organizationId,
          {
            month: activity.target.month,
            year: activity.target.year,
            startDate: activity.target.startDate,
            endDate: activity.target.endDate,
          }
        );

        void sendEmployeePushNotification({
          prisma: ctx.prisma,
          employeeId: activity.target.employeeId,
          title: "✅ Activity Submission Approved",
          body: `Your submission for "${activity.activityType.replace(/_/g, " ")}" has been approved.`,
          url: "/employee-portal/performance",
          type: "target",
        });

        return { success: true, status: "APPROVED", activity: updated };
      } else {
        // Reject
        const updated = await ctx.prisma.targetActivity.update({
          where: { id: input.activityId },
          data: {
            status: "REJECTED",
            verifiedById: ctx.session.user.id,
            verifiedAt: new Date(),
            rejectionReason: input.rejectionReason || "Verification rejected by manager",
          },
        });

        void sendEmployeePushNotification({
          prisma: ctx.prisma,
          employeeId: activity.target.employeeId,
          title: "❌ Activity Submission Rejected",
          body: `Your submission for "${activity.activityType.replace(/_/g, " ")}" was rejected: ${input.rejectionReason || "Verification rejected by manager"}`,
          url: "/employee-portal/performance",
          type: "target",
        });

        return { success: true, status: "REJECTED", activity: updated };
      }
    }),

  deleteActivity: protectedProcedure
    .input(z.object({ id: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const orgId = ctx.session.user.organizationId || "org_default_realty";
      const activity = await ctx.prisma.targetActivity.findUnique({
        where: { id: input.id },
        include: { target: true, targetItem: true },
      });

      if (!activity || activity.target.organizationId !== orgId) {
        return { success: true, alreadyDeleted: true };
      }

      const isOwner = activity.employeeId === ctx.session.user.id;
      const isAdmin = await hasModulePermission(
        ctx.prisma,
        ctx.session.user.id,
        ctx.session.user.role,
        "performance"
      );

      if (!isOwner && !isAdmin) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Not permitted to delete this activity",
        });
      }

      // If it was already approved, deduct its quantity/revenue from TargetItem safely (>= 0)
      if (activity.status === "APPROVED" && activity.targetItemId) {
        const linkedItemIsInr = (activity.targetItem?.unit || "").toUpperCase() === "INR";
        const revAmt = Number(activity.revenueAmount || 0);
        const deductVal =
          linkedItemIsInr && revAmt > 0 && activity.quantity <= 1
            ? revAmt
            : activity.quantity;
        const currentVal = activity.targetItem?.achievedValue ?? 0;
        await ctx.prisma.targetItem.update({
          where: { id: activity.targetItemId },
          data: {
            achievedValue: Math.max(0, currentVal - deductVal),
          },
        });
      }

      await ctx.prisma.targetActivity.deleteMany({
        where: { id: input.id },
      });

      // Recalculate parent target totals
      const remainingApproved = await ctx.prisma.targetActivity.findMany({
        where: { targetId: activity.targetId, status: "APPROVED" },
      });

      let currentVisits = 0;
      let currentBookings = 0;
      let currentRevenue = 0;

      for (const act of remainingApproved) {
        if (act.activityType === "SITE_VISIT") currentVisits += Number(act.quantity || 1);
        if (act.activityType === "BOOKING") {
          currentBookings += Number(act.quantity || 1);
          currentRevenue += Number(act.revenueAmount || 0);
        } else if (Number(act.revenueAmount || 0) > 0) {
          currentRevenue += Number(act.revenueAmount || 0);
        }
      }

      await ctx.prisma.employeeTarget.update({
        where: { id: activity.targetId },
        data: {
          currentVisits,
          currentBookings,
          currentRevenue,
        },
      });

      if (activity.status === "APPROVED") {
        await syncTeamLeaderChainFromMember(
          ctx.prisma,
          activity.target.employeeId,
          activity.target.organizationId,
          {
            month: activity.target.month,
            year: activity.target.year,
            startDate: activity.target.startDate,
            endDate: activity.target.endDate,
          }
        );
      }

      return { success: true };
    }),

  syncBonusToPayroll: orgManageProcedure
    .input(syncTargetBonusSchema)
    .mutation(async ({ ctx, input }) => {
      const orgId = ctx.session.user.organizationId || "org_default_realty";
      const target = await ctx.prisma.employeeTarget.findFirst({
        where: { id: input.targetId, organizationId: orgId },
        include: { employee: true },
      });

      if (!target) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Target not found" });
      }

      const calculatedBonus =
        target.incentiveAmount +
        ((target.incentivePercent || 0) / 100) * (target.currentRevenue || 0);
      const bonusAmount =
        input.customBonusAmount !== undefined && input.customBonusAmount !== null
          ? input.customBonusAmount
          : calculatedBonus;

      if (bonusAmount <= 0) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Bonus amount must be greater than zero to sync with payroll.",
        });
      }

      const month = target.month || new Date().getMonth() + 1;
      const year = target.year || new Date().getFullYear();
      const adjustmentId = `tgt_bonus_${target.id}`;

      await ctx.prisma.$executeRawUnsafe(
        `INSERT INTO payroll_adjustments (
          id, employee_id, month, year, type, amount, remark, created_at
        ) VALUES (
          $1, $2, $3, $4, 'bonus', $5, $6, NOW()
        ) ON CONFLICT (id) DO UPDATE SET
          amount = EXCLUDED.amount,
          remark = EXCLUDED.remark`,
        adjustmentId,
        target.employeeId,
        month,
        year,
        bonusAmount,
        `Target Achievement Incentive: ${target.title}`
      );

      await ctx.prisma.employeeTarget.update({
        where: { id: target.id },
        data: { isBonusAwarded: true, status: "COMPLETED" },
      });

      return {
        success: true,
        amount: bonusAmount,
        employeeName: `${target.employee.firstName} ${target.employee.lastName}`,
        month,
        year,
      };
    }),

  getRolloverConfig: performanceManageProcedure.query(async ({ ctx }) => {
    const orgId = ctx.session.user.organizationId || "org_default_realty";
    return getTargetRolloverSettings(ctx.prisma, orgId);
  }),

  setAutoRollover: performanceManageProcedure
    .input(z.object({ enabled: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const orgId = ctx.session.user.organizationId || "org_default_realty";
      return setTargetAutoRollover(ctx.prisma, orgId, input.enabled);
    }),

  cloneTargetsToMonth: performanceManageProcedure
    .input(
      z.object({
        sourceYear: z.number().int().min(2020).max(2100),
        sourceMonth: z.number().int().min(1).max(12),
        targetYear: z.number().int().min(2020).max(2100),
        targetMonth: z.number().int().min(1).max(12),
        employeeIds: z.array(z.string().min(1)).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (input.sourceYear === input.targetYear && input.sourceMonth === input.targetMonth) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Source month and target month must be different.",
        });
      }
      const orgId = ctx.session.user.organizationId || "org_default_realty";
      const result = await rolloverMonthlyTargets(ctx.prisma, {
        organizationId: orgId,
        sourceYear: input.sourceYear,
        sourceMonth: input.sourceMonth,
        targetYear: input.targetYear,
        targetMonth: input.targetMonth,
        createdById: ctx.session.user.id,
        employeeIds: input.employeeIds,
        respectExclusions: false,
      });

      for (const empId of result.createdEmployeeIds) {
        await clearTargetDeletedExclusion(
          ctx.prisma,
          orgId,
          empId,
          input.targetYear,
          input.targetMonth
        );
      }
      invalidateListAdminSyncCache(orgId);

      return {
        success: true,
        ...result,
        message:
          result.createdCount > 0
            ? `Copied ${result.createdCount} target sheet${result.createdCount === 1 ? "" : "s"} (${result.skippedCount} already existed).`
            : `All ${result.skippedCount} active targets already exist for the selected month.`,
      };
    }),

  getCalendarReport: performanceManageProcedure
    .input(
      z.object({
        year: z.number().int().min(2020).max(2100),
        month: z.number().int().min(1).max(12),
        companyName: z.string().optional(),
        departmentId: z.string().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const orgId = ctx.session.user.organizationId || "org_default_realty";
      const monthStart = new Date(Date.UTC(input.year, input.month - 1, 1, 0, 0, 0, 0));
      const monthEnd = new Date(Date.UTC(input.year, input.month, 0, 23, 59, 59, 999));
      const daysInMonth = new Date(Date.UTC(input.year, input.month, 0)).getUTCDate();

      const activities = await ctx.prisma.targetActivity.findMany({
        where: {
          activityDate: { gte: monthStart, lte: monthEnd },
          target: {
            organizationId: orgId,
            ...(input.companyName && input.companyName !== "ALL"
              ? { companyName: input.companyName }
              : {}),
          },
          employee: {
            role: { notIn: ["ADMIN", "HR"] },
            ...(input.departmentId && input.departmentId !== "ALL"
              ? { departmentId: input.departmentId }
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
              companyName: true,
              department: { select: { name: true } },
              designation: { select: { title: true } },
            },
          },
          targetItem: { select: { id: true, title: true, unit: true, category: true } },
          target: { select: { id: true, title: true, companyName: true } },
        },
        orderBy: [{ activityDate: "asc" }, { createdAt: "desc" }],
      });

      const dayBuckets = new Map<
        string,
        {
          date: string;
          day: number;
          totalLogs: number;
          approvedCount: number;
          pendingCount: number;
          rejectedCount: number;
          totalQuantity: number;
          approvedRevenue: number;
          employees: Set<string>;
        }
      >();

      for (let d = 1; d <= daysInMonth; d++) {
        const dateStr = `${input.year}-${String(input.month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
        dayBuckets.set(dateStr, {
          date: dateStr,
          day: d,
          totalLogs: 0,
          approvedCount: 0,
          pendingCount: 0,
          rejectedCount: 0,
          totalQuantity: 0,
          approvedRevenue: 0,
          employees: new Set<string>(),
        });
      }

      for (const act of activities) {
        const dateStr = act.activityDate.toISOString().slice(0, 10);
        const bucket = dayBuckets.get(dateStr);
        if (!bucket) continue;
        bucket.totalLogs++;
        if (act.status === "APPROVED") {
          bucket.approvedCount++;
          bucket.totalQuantity += Number(act.quantity || 0);
          bucket.approvedRevenue += Number(act.revenueAmount || 0);
        } else if (act.status === "PENDING") {
          bucket.pendingCount++;
        } else if (act.status === "REJECTED") {
          bucket.rejectedCount++;
        }
        bucket.employees.add(act.employeeId);
      }

      const days = Array.from(dayBuckets.values()).map((b) => ({
        date: b.date,
        day: b.day,
        totalLogs: b.totalLogs,
        approvedCount: b.approvedCount,
        pendingCount: b.pendingCount,
        rejectedCount: b.rejectedCount,
        totalQuantity: Math.round(b.totalQuantity * 100) / 100,
        approvedRevenue: Math.round(b.approvedRevenue),
        uniqueEmployees: b.employees.size,
      }));

      return {
        year: input.year,
        month: input.month,
        daysInMonth,
        days,
        activities,
      };
    }),
});
