import { NextResponse } from "next/server";
import { prisma } from "@realty-smartz/db";
import { ensureCurrentMonthRolloverIfEnabled } from "@realty-smartz/api";

export const dynamic = "force-dynamic";

/**
 * Cron / scheduled trigger to roll over monthly targets on the 1st of a new month.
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

  let totalCreated = 0;
  for (const org of orgs) {
    const count = await ensureCurrentMonthRolloverIfEnabled(prisma, org.id);
    totalCreated += count;
  }

  return NextResponse.json({
    ok: true,
    organizationsChecked: orgs.length,
    targetsRolledOver: totalCreated,
  });
}
