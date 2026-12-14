import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { protectedProcedure, router } from "../trpc";
import {
  updateCompanySettingsSchema,
  canManageCompanySettings,
} from "@realty-smartz/shared";
import type { Role } from "@realty-smartz/shared";
import { invalidatePunchGeofenceCache } from "../lib/work-location";

async function ensurePopupBannerTable(prisma: any) {
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS dashboard_popup_banners (
      organization_id TEXT PRIMARY KEY,
      is_active BOOLEAN NOT NULL DEFAULT true,
      title TEXT NOT NULL DEFAULT 'Announcement Banner',
      image_url TEXT NOT NULL DEFAULT '',
      start_date TEXT,
      end_date TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}

export const companySettingsRouter = router({
  get: protectedProcedure.query(async ({ ctx }) => {
    const orgId = ctx.session.user.organizationId || "org_default_realty";

    let settings = await ctx.prisma.companySettings.findFirst({
      where: { organizationId: orgId },
    });

    if (!settings && orgId === "org_default_realty") {
      settings = await ctx.prisma.companySettings.findUnique({
        where: { id: "singleton" },
      });
    }

    return settings;
  }),

  update: protectedProcedure
    .input(updateCompanySettingsSchema)
    .mutation(async ({ ctx, input }) => {
      const role = ctx.session.user.role as Role;
      if (!canManageCompanySettings(role)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Admin role required",
        });
      }

      const orgId = ctx.session.user.organizationId || "org_default_realty";

      const existing = await ctx.prisma.companySettings.findFirst({
        where: { organizationId: orgId },
      });

      const targetId = existing?.id || (orgId === "org_default_realty" ? "singleton" : `cs_${orgId}`);

      const settings = await ctx.prisma.companySettings.upsert({
        where: { id: targetId },
        create: {
          id: targetId,
          organizationId: orgId,
          officeName: input.officeName ?? "Realty Smartz Private Limited HQ",
          officeLat: input.officeLat ?? 28.6139,
          officeLng: input.officeLng ?? 77.2090,
          geofenceRadiusM: input.geofenceRadiusM ?? 200,
          weeklyOffDay: input.weeklyOffDay ?? 2,
          lateCheckInTime: input.lateCheckInTime ?? "10:30",
          halfDayCheckInTime: input.halfDayCheckInTime ?? "11:00",
          latesPerHalfDayCut: input.latesPerHalfDayCut ?? 3,
          probationMonths: input.probationMonths ?? 6,
          sandwichRuleEnabled: input.sandwichRuleEnabled ?? true,
        },
        update: {
          organizationId: orgId,
          ...(input.officeName !== undefined ? { officeName: input.officeName } : {}),
          ...(input.officeLat !== undefined ? { officeLat: input.officeLat } : {}),
          ...(input.officeLng !== undefined ? { officeLng: input.officeLng } : {}),
          ...(input.geofenceRadiusM !== undefined ? { geofenceRadiusM: input.geofenceRadiusM } : {}),
          ...(input.weeklyOffDay !== undefined ? { weeklyOffDay: input.weeklyOffDay } : {}),
          ...(input.lateCheckInTime !== undefined ? { lateCheckInTime: input.lateCheckInTime } : {}),
          ...(input.halfDayCheckInTime !== undefined ? { halfDayCheckInTime: input.halfDayCheckInTime } : {}),
          ...(input.latesPerHalfDayCut !== undefined ? { latesPerHalfDayCut: input.latesPerHalfDayCut } : {}),
          ...(input.probationMonths !== undefined ? { probationMonths: input.probationMonths } : {}),
          ...(input.sandwichRuleEnabled !== undefined ? { sandwichRuleEnabled: input.sandwichRuleEnabled } : {}),
        },
      });

      // Synchronize with payroll_settings table so calculation policies stay strictly aligned
      try {
        await ctx.prisma.$executeRawUnsafe(
          `INSERT INTO payroll_settings (
            id, late_after_time, half_day_after_time, lates_per_half_day_cut, weekly_off_day, sandwich_rule_enabled, probation_months, updated_at
          ) VALUES (
            'singleton', $1, $2, $3, $4, $5, $6, NOW()
          ) ON CONFLICT (id) DO UPDATE SET
            late_after_time = EXCLUDED.late_after_time,
            half_day_after_time = EXCLUDED.half_day_after_time,
            lates_per_half_day_cut = EXCLUDED.lates_per_half_day_cut,
            weekly_off_day = EXCLUDED.weekly_off_day,
            sandwich_rule_enabled = EXCLUDED.sandwich_rule_enabled,
            probation_months = EXCLUDED.probation_months,
            updated_at = NOW()`,
          input.lateCheckInTime || settings.lateCheckInTime || "10:30",
          input.halfDayCheckInTime || settings.halfDayCheckInTime || "11:00",
          Number(input.latesPerHalfDayCut ?? settings.latesPerHalfDayCut ?? 3),
          Number(input.weeklyOffDay ?? settings.weeklyOffDay ?? 2),
          Boolean(input.sandwichRuleEnabled ?? settings.sandwichRuleEnabled ?? true),
          Number(input.probationMonths ?? settings.probationMonths ?? 6)
        );
      } catch (err) {
        console.warn("[companySettings] Could not sync payroll_settings:", err);
      }

      await invalidatePunchGeofenceCache();
      return settings;
    }),

  getPopupBanner: protectedProcedure.query(async ({ ctx }) => {
    const orgId = ctx.session.user.organizationId || "org_default_realty";
    await ensurePopupBannerTable(ctx.prisma);

    const rows = await ctx.prisma.$queryRawUnsafe<
      Array<{
        organization_id: string;
        is_active: boolean;
        title: string;
        image_url: string;
        start_date: string | null;
        end_date: string | null;
        updated_at: Date;
      }>
    >(
      `SELECT organization_id, is_active, title, image_url, start_date, end_date, updated_at
       FROM dashboard_popup_banners
       WHERE organization_id = $1
       LIMIT 1`,
      orgId
    );

    if (rows && rows.length > 0) {
      const r = rows[0];
      return {
        organizationId: r.organization_id as string,
        isActive: Boolean(r.is_active),
        title: (r.title as string) || "",
        imageUrl: (r.image_url as string) || "",
        startDate: (r.start_date as string | null) ?? null,
        endDate: (r.end_date as string | null) ?? null,
        updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : new Date().toISOString(),
      };
    }

    // Seed initial default banner on first access so current uploaded banner is visible & editable in Admin
    const defaultTitle = "December Dhamaka Sales Challenge";
    const defaultImage = "/images/december-dhamaka.jpg";
    await ctx.prisma.$executeRawUnsafe(
      `INSERT INTO dashboard_popup_banners (organization_id, is_active, title, image_url, start_date, end_date, updated_at)
       VALUES ($1, true, $2, $3, '2026-12-01', '2026-12-31', NOW())
       ON CONFLICT (organization_id) DO NOTHING`,
      orgId,
      defaultTitle,
      defaultImage
    );

    return {
      organizationId: orgId,
      isActive: true,
      title: defaultTitle,
      imageUrl: defaultImage,
      startDate: "2026-12-01",
      endDate: "2026-12-31",
      updatedAt: new Date().toISOString(),
    };
  }),

  updatePopupBanner: protectedProcedure
    .input(
      z.object({
        isActive: z.boolean(),
        title: z.string().max(200).optional(),
        imageUrl: z.string().max(5_000_000),
        startDate: z.string().nullable().optional(),
        endDate: z.string().nullable().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const role = ctx.session.user.role as Role;
      if (!canManageCompanySettings(role)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Admin role required",
        });
      }

      const orgId = ctx.session.user.organizationId || "org_default_realty";
      await ensurePopupBannerTable(ctx.prisma);

      const cleanTitle = (input.title || "Announcement Banner").trim();
      const cleanImage = input.imageUrl.trim();
      const cleanStart = input.startDate?.trim() || null;
      const cleanEnd = input.endDate?.trim() || null;

      await ctx.prisma.$executeRawUnsafe(
        `INSERT INTO dashboard_popup_banners (organization_id, is_active, title, image_url, start_date, end_date, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, NOW())
         ON CONFLICT (organization_id) DO UPDATE SET
           is_active = EXCLUDED.is_active,
           title = EXCLUDED.title,
           image_url = EXCLUDED.image_url,
           start_date = EXCLUDED.start_date,
           end_date = EXCLUDED.end_date,
           updated_at = NOW()`,
        orgId,
        input.isActive,
        cleanTitle,
        cleanImage,
        cleanStart,
        cleanEnd
      );

      return {
        organizationId: orgId,
        isActive: input.isActive,
        title: cleanTitle,
        imageUrl: cleanImage,
        startDate: cleanStart,
        endDate: cleanEnd,
        updatedAt: new Date().toISOString(),
      };
    }),
});
