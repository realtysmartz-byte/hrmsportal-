import { NextResponse } from "next/server";
import { prisma } from "@realty-smartz/db";
import { sendEmployeePushNotification } from "@realty-smartz/api";

export const dynamic = "force-dynamic";

/**
 * Daily cron: sends each active employee with an ongoing target a dynamic summary
 * of how much they achieved vs how many deliverables are pending.
 * GET /api/cron/daily-target-summary
 */
export async function GET(request: Request) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret || request.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  const nowIst = new Date(Date.now() + istOffsetMs);
  const yyyy = nowIst.getUTCFullYear();
  const mm = String(nowIst.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(nowIst.getUTCDate()).padStart(2, "0");
  const todayIstStr = `${yyyy}-${mm}-${dd}`;

  const startOfTodayIst = new Date(Date.UTC(yyyy, nowIst.getUTCMonth(), nowIst.getUTCDate(), 0, 0, 0, 0) - istOffsetMs);
  const endOfTodayIst = new Date(Date.UTC(yyyy, nowIst.getUTCMonth(), nowIst.getUTCDate(), 23, 59, 59, 999) - istOffsetMs);

  const activeTargets = await prisma.employeeTarget.findMany({
    where: {
      status: { notIn: ["COMPLETED", "CANCELLED"] },
      startDate: { lte: endOfTodayIst },
      endDate: { gte: startOfTodayIst },
      employee: {
        status: { in: ["ACTIVE", "ON_LEAVE"] },
        role: { notIn: ["ADMIN", "HR"] },
      },
    },
    include: {
      items: true,
      activities: {
        where: { status: "PENDING" },
        select: { id: true },
      },
    },
  });

  let sentCount = 0;
  for (const target of activeTargets) {
    const items = target.items || [];
    const totalItems = items.length;
    const completedItems = items.filter(
      (it) => (it.targetValue || 0) > 0 && (it.achievedValue || 0) >= (it.targetValue || 0)
    ).length;
    const pendingItems = Math.max(0, totalItems - completedItems);
    const pendingApprovals = target.activities?.length || 0;

    let weightedPct = 0;
    let totalWeight = 0;
    for (const it of items) {
      const w = it.weightPercent || 0;
      totalWeight += w;
      if ((it.targetValue || 0) > 0) {
        weightedPct += ((it.achievedValue || 0) / (it.targetValue || 1)) * w;
      }
    }
    const achievedPct = totalWeight > 0 ? Math.round((weightedPct / totalWeight) * 100) : 0;

    const approvalNote =
      pendingApprovals > 0 ? ` (${pendingApprovals} awaiting approval)` : "";

    const res = await sendEmployeePushNotification({
      prisma,
      employeeId: target.employeeId,
      title: `Daily Target Update: ${achievedPct}% Achieved`,
      body: `Completed ${completedItems}/${totalItems} deliverables, ${pendingItems} pending${approvalNote}.`,
      url: "/employee-portal/performance",
      type: "target",
      tag: `daily-target-${target.id}`,
      dedupeKey: `daily-target:${todayIstStr}:${target.id}`,
    });

    if (res.sent > 0) {
      sentCount += res.sent;
    }
  }

  return NextResponse.json({
    success: true,
    date: todayIstStr,
    targetsProcessed: activeTargets.length,
    notificationsSent: sentCount,
  });
}

export async function POST(request: Request) {
  return GET(request);
}
