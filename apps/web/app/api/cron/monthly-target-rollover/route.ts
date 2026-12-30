import { NextResponse } from "next/server";
import { prisma } from "@realty-smartz/db";
import { getISTDateParts } from "@realty-smartz/shared";
import {
  ensureCurrentMonthRolloverIfEnabled,
  ensureYearlyLeaveBalancesForOrg,
} from "@realty-smartz/api";

export const dynamic = "force-dynamic";

/**
 * Cron / scheduled trigger:
 * - 1st of every month: automatically starts fresh target sheets from previous month's structure (0% achieved)
 * - New calendar year (Jan 1): initializes fresh yearly LeaveBalance rows (0 used) for all active employees
 * GET /api/cron/monthly-target-rollover
 */
export async function GET(request: Request) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret || request.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const orgs = await prisma.organization.findMany({
    where: { isActive: true },
    select: { id: true },
  });

  const { year } = getISTDateParts(new Date());
  let totalCreated = 0;

  for (const org of orgs) {
    const count = await ensureCurrentMonthRolloverIfEnabled(prisma, org.id);
    await ensureYearlyLeaveBalancesForOrg(prisma, org.id, year);
    totalCreated += count;
  }

  return NextResponse.json({
    ok: true,
    year,
    organizationsChecked: orgs.length,
    targetsRolledOver: totalCreated,
  });
}
