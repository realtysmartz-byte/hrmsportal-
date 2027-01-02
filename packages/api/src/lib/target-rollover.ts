import type { PrismaClient } from "@realty-smartz/db";
import { getISTDateParts } from "@realty-smartz/shared";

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

let rolloverTablePromise: Promise<void> | null = null;
let exclusionTablePromise: Promise<void> | null = null;
const rolledPeriodMemoryGuard = new Map<string, number>();

export async function ensureRolloverExclusionsTable(
  prisma: PrismaClient
): Promise<void> {
  if (!exclusionTablePromise) {
    exclusionTablePromise = (async () => {
      try {
        await prisma.$executeRawUnsafe(`
          CREATE TABLE IF NOT EXISTS target_rollover_exclusions (
            organization_id TEXT NOT NULL,
            employee_id TEXT NOT NULL,
            year INT NOT NULL,
            month INT NOT NULL,
            deleted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (organization_id, employee_id, year, month)
          )
        `);
      } catch (err) {
        exclusionTablePromise = null;
        throw err;
      }
    })();
  }
  return exclusionTablePromise;
}

export async function markTargetDeletedForPeriod(
  prisma: PrismaClient,
  organizationId: string,
  employeeId: string,
  year: number,
  month: number | null
): Promise<void> {
  if (!month || month < 1 || month > 12) return;
  const orgId = organizationId || "org_default_realty";
  await ensureRolloverExclusionsTable(prisma);
  await prisma.$executeRaw`
    INSERT INTO target_rollover_exclusions (organization_id, employee_id, year, month, deleted_at)
    VALUES (${orgId}, ${employeeId}, ${year}, ${month}, NOW())
    ON CONFLICT (organization_id, employee_id, year, month)
    DO UPDATE SET deleted_at = NOW()
  `;
}

export async function clearTargetDeletedExclusion(
  prisma: PrismaClient,
  organizationId: string,
  employeeId: string,
  year: number,
  month: number | null
): Promise<void> {
  if (!month || month < 1 || month > 12) return;
  const orgId = organizationId || "org_default_realty";
  await ensureRolloverExclusionsTable(prisma);
  await prisma.$executeRaw`
    DELETE FROM target_rollover_exclusions
    WHERE organization_id = ${orgId}
      AND employee_id = ${employeeId}
      AND year = ${year}
      AND month = ${month}
  `;
}

export async function ensureTargetRolloverSettingsTable(
  prisma: PrismaClient
): Promise<void> {
  if (!rolloverTablePromise) {
    rolloverTablePromise = (async () => {
      try {
        await prisma.$executeRawUnsafe(`
          CREATE TABLE IF NOT EXISTS target_rollover_settings (
            organization_id TEXT PRIMARY KEY,
            auto_rollover_enabled BOOLEAN NOT NULL DEFAULT true,
            last_rollover_year INT,
            last_rollover_month INT,
            last_rollover_count INT NOT NULL DEFAULT 0,
            last_rollover_at TIMESTAMPTZ,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `);
      } catch (err) {
        rolloverTablePromise = null;
        throw err;
      }
    })();
  }
  return rolloverTablePromise;
}

export interface TargetRolloverSettingsRow {
  organizationId: string;
  autoRolloverEnabled: boolean;
  lastRolloverYear: number | null;
  lastRolloverMonth: number | null;
  lastRolloverCount: number;
  lastRolloverAt: Date | null;
}

export async function getTargetRolloverSettings(
  prisma: PrismaClient,
  organizationId: string
): Promise<TargetRolloverSettingsRow> {
  const orgId = organizationId || "org_default_realty";
  await ensureTargetRolloverSettingsTable(prisma);

  const rows = await prisma.$queryRaw<Array<Record<string, unknown>>>`
    SELECT * FROM target_rollover_settings WHERE organization_id = ${orgId} LIMIT 1
  `;

  if (rows.length === 0) {
    await prisma.$executeRaw`
      INSERT INTO target_rollover_settings (organization_id, auto_rollover_enabled, last_rollover_count, updated_at)
      VALUES (${orgId}, true, 0, NOW())
      ON CONFLICT (organization_id) DO NOTHING
    `;
    return {
      organizationId: orgId,
      autoRolloverEnabled: true,
      lastRolloverYear: null,
      lastRolloverMonth: null,
      lastRolloverCount: 0,
      lastRolloverAt: null,
    };
  }

  const r = rows[0];
  return {
    organizationId: String(r.organization_id),
    autoRolloverEnabled: r.auto_rollover_enabled !== false,
    lastRolloverYear: r.last_rollover_year != null ? Number(r.last_rollover_year) : null,
    lastRolloverMonth: r.last_rollover_month != null ? Number(r.last_rollover_month) : null,
    lastRolloverCount: Number(r.last_rollover_count || 0),
    lastRolloverAt: r.last_rollover_at ? new Date(String(r.last_rollover_at)) : null,
  };
}

export async function setTargetAutoRollover(
  prisma: PrismaClient,
  organizationId: string,
  enabled: boolean
): Promise<TargetRolloverSettingsRow> {
  const orgId = organizationId || "org_default_realty";
  await ensureTargetRolloverSettingsTable(prisma);

  await prisma.$executeRaw`
    INSERT INTO target_rollover_settings (organization_id, auto_rollover_enabled, updated_at)
    VALUES (${orgId}, ${enabled}, NOW())
    ON CONFLICT (organization_id)
    DO UPDATE SET auto_rollover_enabled = ${enabled}, updated_at = NOW()
  `;

  rolledPeriodMemoryGuard.clear();
  return getTargetRolloverSettings(prisma, orgId);
}

export function getPreviousYearMonth(year: number, month: number): { year: number; month: number } {
  if (month <= 1) {
    return { year: year - 1, month: 12 };
  }
  return { year, month: month - 1 };
}

export function formatTargetTitleForPeriod(
  sourceTitle: string,
  sourceYear: number,
  sourceMonth: number,
  targetYear: number,
  targetMonth: number
): string {
  const srcMonthName = MONTH_NAMES[sourceMonth - 1] || "";
  const tgtMonthName = MONTH_NAMES[targetMonth - 1] || "";
  const trimmed = (sourceTitle || "").trim();
  if (!trimmed) {
    return `${tgtMonthName} ${targetYear} Target`;
  }

  let next = trimmed;
  if (srcMonthName && tgtMonthName) {
    const fullPattern = new RegExp(`\\b${srcMonthName}\\s+${sourceYear}\\b`, "gi");
    if (fullPattern.test(next)) {
      return next.replace(fullPattern, `${tgtMonthName} ${targetYear}`);
    }
    const monthOnlyPattern = new RegExp(`\\b${srcMonthName}\\b`, "gi");
    if (monthOnlyPattern.test(next)) {
      next = next.replace(monthOnlyPattern, tgtMonthName);
      next = next.replace(new RegExp(`\\b${sourceYear}\\b`, "g"), String(targetYear));
      return next;
    }
  }

  return `${trimmed.replace(/\s*\([^)]*\)\s*$/, "")} (${tgtMonthName} ${targetYear})`;
}

export async function rolloverMonthlyTargets(
  prisma: PrismaClient,
  args: {
    organizationId: string;
    sourceYear: number;
    sourceMonth: number;
    targetYear: number;
    targetMonth: number;
    createdById?: string | null;
    employeeIds?: string[];
    respectExclusions?: boolean;
  }
): Promise<{ createdCount: number; skippedCount: number; createdEmployeeIds: string[] }> {
  const orgId = args.organizationId || "org_default_realty";
  const srcStart = new Date(Date.UTC(args.sourceYear, args.sourceMonth - 1, 1, 0, 0, 0, 0));
  const srcEnd = new Date(Date.UTC(args.sourceYear, args.sourceMonth, 0, 23, 59, 59, 999));
  const tgtStart = new Date(Date.UTC(args.targetYear, args.targetMonth - 1, 1, 0, 0, 0, 0));
  const tgtEnd = new Date(Date.UTC(args.targetYear, args.targetMonth, 0, 23, 59, 59, 999));

  if (args.respectExclusions !== false) {
    await ensureRolloverExclusionsTable(prisma);
  }

  const lockKey = `target_rollover:${orgId}:${args.targetYear}-${args.targetMonth}`;

  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;

    const [sourceTargets, existingTargetRows, excludedRows, fallbackCreator] = await Promise.all([
      tx.employeeTarget.findMany({
        where: {
          organizationId: orgId,
          periodType: "MONTHLY",
          ...(args.employeeIds && args.employeeIds.length > 0
            ? { employeeId: { in: args.employeeIds } }
            : {}),
          OR: [
            { year: args.sourceYear, month: args.sourceMonth },
            { startDate: { gte: srcStart, lte: srcEnd } },
          ],
          employee: {
            status: { in: ["ACTIVE", "ON_LEAVE"] },
            role: { notIn: ["ADMIN", "HR"] },
            NOT: [
              { employeeCode: { in: ["RS-0001", "SMA-0001"] } },
              {
                firstName: { equals: "HR", mode: "insensitive" },
                lastName: { equals: "Admin", mode: "insensitive" },
              },
            ],
          },
        },
        include: {
          items: { orderBy: { createdAt: "asc" } },
        },
        orderBy: [{ createdAt: "desc" }],
      }),
      tx.employeeTarget.findMany({
        where: {
          organizationId: orgId,
          OR: [
            { year: args.targetYear, month: args.targetMonth },
            { startDate: { gte: tgtStart, lte: tgtEnd } },
          ],
        },
        select: { employeeId: true },
      }),
      args.respectExclusions !== false
        ? tx.$queryRaw<Array<{ employee_id: string }>>`
            SELECT employee_id FROM target_rollover_exclusions
            WHERE organization_id = ${orgId}
              AND year = ${args.targetYear}
              AND month = ${args.targetMonth}
          `
        : Promise.resolve([]),
      args.createdById
        ? Promise.resolve(null)
        : tx.employee.findFirst({
            where: { organizationId: orgId, role: "ADMIN", status: "ACTIVE" },
            select: { id: true },
          }),
    ]);

    const alreadyAssignedSet = new Set(existingTargetRows.map((r) => r.employeeId));
    const excludedEmpSet = new Set(excludedRows.map((r) => String(r.employee_id)));

    // Deduplicate source targets to 1 latest monthly sheet per employee
    const seenSourceEmp = new Set<string>();
    const toClone: typeof sourceTargets = [];
    let skippedCount = 0;

    for (const src of sourceTargets) {
      if (seenSourceEmp.has(src.employeeId)) continue;
      seenSourceEmp.add(src.employeeId);
      if (alreadyAssignedSet.has(src.employeeId) || excludedEmpSet.has(src.employeeId)) {
        skippedCount++;
        continue;
      }
      toClone.push(src);
    }

    let createdCount = 0;
    const createdEmployeeIds: string[] = [];

    for (const src of toClone) {
      const creatorId = args.createdById || fallbackCreator?.id || src.createdById;
      const newTitle = formatTargetTitleForPeriod(
        src.title,
        args.sourceYear,
        args.sourceMonth,
        args.targetYear,
        args.targetMonth
      );

      await tx.employeeTarget.create({
        data: {
          organizationId: orgId,
          employeeId: src.employeeId,
          title: newTitle,
          companyName: src.companyName || "Realty Smartz",
          periodType: "MONTHLY",
          month: args.targetMonth,
          year: args.targetYear,
          startDate: tgtStart,
          endDate: tgtEnd,
          targetVisits: src.targetVisits,
          currentVisits: 0,
          targetBookings: src.targetBookings,
          currentBookings: 0,
          targetRevenue: src.targetRevenue,
          currentRevenue: 0,
          incentiveAmount: src.incentiveAmount,
          incentivePercent: src.incentivePercent,
          status: "IN_PROGRESS",
          isBonusAwarded: false,
          createdById: creatorId,
          notes: src.notes,
          items:
            src.items && src.items.length > 0
              ? {
                  create: src.items.map((item) => ({
                    title: item.title,
                    category: item.category,
                    targetValue: item.targetValue,
                    achievedValue: 0,
                    unit: item.unit,
                    weightPercent: item.weightPercent,
                    notes: item.notes,
                  })),
                }
              : undefined,
        },
      });
      createdCount++;
      createdEmployeeIds.push(src.employeeId);
    }

    return { createdCount, skippedCount, createdEmployeeIds };
  });
}

/**
 * Automatically clones the previous month's MONTHLY targets into the current IST calendar month
 * once per period when `autoRolloverEnabled` is true and an active employee has no sheet yet.
 */
export async function ensureCurrentMonthRolloverIfEnabled(
  prisma: PrismaClient,
  organizationId: string
): Promise<number> {
  const orgId = organizationId || "org_default_realty";
  const ist = getISTDateParts(new Date());
  const memKey = `${orgId}_${ist.year}_${ist.month}`;
  const lastCheckMs = rolledPeriodMemoryGuard.get(memKey) ?? 0;
  // Re-check at most once every 5 minutes in memory once verified
  if (Date.now() - lastCheckMs < 5 * 60_000) {
    return 0;
  }
  rolledPeriodMemoryGuard.set(memKey, Date.now());

  try {
    const settings = await getTargetRolloverSettings(prisma, orgId);
    if (!settings.autoRolloverEnabled) {
      return 0;
    }

    const prev = getPreviousYearMonth(ist.year, ist.month);
    const result = await rolloverMonthlyTargets(prisma, {
      organizationId: orgId,
      sourceYear: prev.year,
      sourceMonth: prev.month,
      targetYear: ist.year,
      targetMonth: ist.month,
    });

    if (result.createdCount > 0 || settings.lastRolloverYear !== ist.year || settings.lastRolloverMonth !== ist.month) {
      await prisma.$executeRaw`
        UPDATE target_rollover_settings
        SET last_rollover_year = ${ist.year},
            last_rollover_month = ${ist.month},
            last_rollover_count = ${result.createdCount},
            last_rollover_at = NOW(),
            updated_at = NOW()
        WHERE organization_id = ${orgId}
      `;
    }

    return result.createdCount;
  } catch (err) {
    rolledPeriodMemoryGuard.delete(memKey);
    console.error("[target-rollover] auto-rollover failed:", err);
    return 0;
  }
}
