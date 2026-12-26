import { z } from "zod";
import { createModuleProcedure, router } from "../trpc";
import { ensureAccountActivityTable } from "../lib/account-activity";

const settingsSecurityProcedure = createModuleProcedure("settings");

interface RawActivityRow {
  id: string;
  organization_id: string;
  employee_id: string | null;
  email: string;
  employee_name: string | null;
  employee_code: string | null;
  role: string | null;
  event_type: string;
  status: string;
  ip_address: string;
  user_agent: string | null;
  device_label: string | null;
  location_label: string | null;
  session_id: string | null;
  actor_id: string | null;
  actor_name: string | null;
  details: string | null;
  created_at: Date;
  last_seen_at: Date | null;
}

function getDateCutoff(range: "24h" | "7d" | "30d" | "ALL"): Date | null {
  const now = Date.now();
  if (range === "24h") return new Date(now - 24 * 60 * 60 * 1000);
  if (range === "7d") return new Date(now - 7 * 24 * 60 * 60 * 1000);
  if (range === "30d") return new Date(now - 30 * 24 * 60 * 60 * 1000);
  return null;
}

export const securityRouter = router({
  listAccountActivity: settingsSecurityProcedure
    .input(
      z.object({
        eventType: z
          .enum([
            "ALL",
            "LOGIN_SUCCESS",
            "LOGIN_GOOGLE",
            "LOGIN_FAILED",
            "LOGOUT",
            "PASSWORD_CHANGED",
            "PASSWORD_RESET_BY_ADMIN",
            "STAFF_ACCOUNT_CREATED",
            "PERMISSIONS_UPDATED",
          ])
          .default("ALL"),
        dateRange: z.enum(["24h", "7d", "30d", "ALL"]).default("7d"),
        search: z.string().optional().default(""),
        page: z.number().int().min(1).default(1),
        pageSize: z.number().int().min(10).max(100).default(25),
      })
    )
    .query(async ({ ctx, input }) => {
      await ensureAccountActivityTable(ctx.prisma);
      const orgId = ctx.session.user.organizationId || "org_default_realty";
      const cutoff = getDateCutoff(input.dateRange);
      const searchTrim = input.search.trim();
      const likePattern = `%${searchTrim}%`;

      const now = new Date();
      const todayStart = new Date(now);
      todayStart.setUTCHours(0, 0, 0, 0);
      // Adjust to IST start of day cleanly (UTC+5:30)
      const istOffsetMs = 5.5 * 60 * 60 * 1000;
      const istNow = new Date(now.getTime() + istOffsetMs);
      istNow.setUTCHours(0, 0, 0, 0);
      const istTodayStart = new Date(istNow.getTime() - istOffsetMs);
      const last24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);
      const last7d = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

      const offset = (input.page - 1) * input.pageSize;

      const [rows, countRows, summaryRows] = await Promise.all([
        ctx.prisma.$queryRaw<RawActivityRow[]>`
          SELECT id, organization_id, employee_id, email, employee_name, employee_code, role,
                 event_type, status, ip_address, user_agent, device_label, location_label,
                 session_id, actor_id, actor_name, details, created_at, last_seen_at
          FROM account_activity_logs
          WHERE organization_id = ${orgId}
            AND (${input.eventType} = 'ALL' OR event_type = ${input.eventType})
            AND (${cutoff === null} OR created_at >= ${cutoff ?? new Date(0)})
            AND (
              ${searchTrim === ""}
              OR email ILIKE ${likePattern}
              OR COALESCE(employee_name, '') ILIKE ${likePattern}
              OR COALESCE(employee_code, '') ILIKE ${likePattern}
              OR ip_address ILIKE ${likePattern}
              OR COALESCE(device_label, '') ILIKE ${likePattern}
              OR COALESCE(location_label, '') ILIKE ${likePattern}
              OR COALESCE(actor_name, '') ILIKE ${likePattern}
              OR COALESCE(details, '') ILIKE ${likePattern}
            )
          ORDER BY created_at DESC
          LIMIT ${input.pageSize}
          OFFSET ${offset}
        `,
        ctx.prisma.$queryRaw<Array<{ total: bigint }>>`
          SELECT COUNT(*)::bigint AS total
          FROM account_activity_logs
          WHERE organization_id = ${orgId}
            AND (${input.eventType} = 'ALL' OR event_type = ${input.eventType})
            AND (${cutoff === null} OR created_at >= ${cutoff ?? new Date(0)})
            AND (
              ${searchTrim === ""}
              OR email ILIKE ${likePattern}
              OR COALESCE(employee_name, '') ILIKE ${likePattern}
              OR COALESCE(employee_code, '') ILIKE ${likePattern}
              OR ip_address ILIKE ${likePattern}
              OR COALESCE(device_label, '') ILIKE ${likePattern}
              OR COALESCE(location_label, '') ILIKE ${likePattern}
              OR COALESCE(actor_name, '') ILIKE ${likePattern}
              OR COALESCE(details, '') ILIKE ${likePattern}
            )
        `,
        ctx.prisma.$queryRaw<
          Array<{
            logins_today: bigint;
            failed_24h: bigint;
            password_changes_7d: bigint;
            unique_ips_today: bigint;
          }>
        >`
          SELECT
            COUNT(*) FILTER (
              WHERE event_type IN ('LOGIN_SUCCESS', 'LOGIN_GOOGLE')
                AND status = 'SUCCESS'
                AND created_at >= ${istTodayStart}
            )::bigint AS logins_today,
            COUNT(*) FILTER (
              WHERE event_type = 'LOGIN_FAILED'
                AND created_at >= ${last24h}
            )::bigint AS failed_24h,
            COUNT(*) FILTER (
              WHERE event_type IN ('PASSWORD_CHANGED', 'PASSWORD_RESET_BY_ADMIN')
                AND created_at >= ${last7d}
            )::bigint AS password_changes_7d,
            COUNT(DISTINCT CASE
              WHEN event_type IN ('LOGIN_SUCCESS', 'LOGIN_GOOGLE')
                AND status = 'SUCCESS'
                AND created_at >= ${istTodayStart}
                AND ip_address <> 'unknown'
              THEN ip_address
              ELSE NULL
            END)::bigint AS unique_ips_today
          FROM account_activity_logs
          WHERE organization_id = ${orgId}
        `,
      ]);

      const total = Number(countRows?.[0]?.total ?? 0);
      const sum = summaryRows?.[0];

      return {
        logs: rows.map((r) => ({
          id: r.id,
          employeeId: r.employee_id,
          email: r.email,
          employeeName: r.employee_name,
          employeeCode: r.employee_code,
          role: r.role,
          eventType: r.event_type,
          status: r.status,
          ipAddress: r.ip_address,
          userAgent: r.user_agent,
          deviceLabel: r.device_label,
          locationLabel: r.location_label,
          sessionId: r.session_id,
          actorId: r.actor_id,
          actorName: r.actor_name,
          details: r.details,
          createdAt: r.created_at,
          lastSeenAt: r.last_seen_at,
        })),
        total,
        page: input.page,
        pageSize: input.pageSize,
        totalPages: Math.max(1, Math.ceil(total / input.pageSize)),
        summary: {
          loginsToday: Number(sum?.logins_today ?? 0),
          failed24h: Number(sum?.failed_24h ?? 0),
          passwordChanges7d: Number(sum?.password_changes_7d ?? 0),
          uniqueIpsToday: Number(sum?.unique_ips_today ?? 0),
        },
      };
    }),

  listLoginLocations: settingsSecurityProcedure
    .input(
      z.object({
        days: z.number().int().min(1).max(90).default(7),
        search: z.string().optional().default(""),
      })
    )
    .query(async ({ ctx, input }) => {
      await ensureAccountActivityTable(ctx.prisma);
      const orgId = ctx.session.user.organizationId || "org_default_realty";
      const cutoff = new Date(Date.now() - input.days * 24 * 60 * 60 * 1000);
      const searchTrim = input.search.trim().toLowerCase();

      const rows = await ctx.prisma.$queryRaw<RawActivityRow[]>`
        SELECT id, organization_id, employee_id, email, employee_name, employee_code, role,
               event_type, status, ip_address, user_agent, device_label, location_label,
               session_id, actor_id, actor_name, details, created_at, last_seen_at
        FROM account_activity_logs
        WHERE organization_id = ${orgId}
          AND created_at >= ${cutoff}
        ORDER BY created_at DESC
        LIMIT 2000
      `;

      type EndpointStat = {
        key: string;
        ipAddress: string;
        deviceLabel: string;
        locationLabel: string | null;
        loginCount: number;
        lastLoginAt: Date;
        lastSeenAt: Date | null;
      };

      type UserLoginSummary = {
        key: string;
        employeeId: string | null;
        email: string;
        employeeName: string;
        employeeCode: string | null;
        role: string | null;
        loginCount: number;
        failedCount: number;
        passwordChangeCount: number;
        lastLoginAt: Date | null;
        lastSeenAt: Date | null;
        lastPasswordChangeAt: Date | null;
        endpoints: EndpointStat[];
        uniqueIpCount: number;
        uniqueDeviceCount: number;
        hasMultipleLocations: boolean;
      };

      const userMap = new Map<
        string,
        Omit<UserLoginSummary, "endpoints" | "uniqueIpCount" | "uniqueDeviceCount" | "hasMultipleLocations"> & {
          endpointMap: Map<string, EndpointStat>;
          ipSet: Set<string>;
          deviceSet: Set<string>;
        }
      >();

      for (const r of rows) {
        const userKey = r.employee_id || r.email;
        let entry = userMap.get(userKey);
        if (!entry) {
          entry = {
            key: userKey,
            employeeId: r.employee_id,
            email: r.email,
            employeeName: r.employee_name || r.email,
            employeeCode: r.employee_code,
            role: r.role,
            loginCount: 0,
            failedCount: 0,
            passwordChangeCount: 0,
            lastLoginAt: null,
            lastSeenAt: null,
            lastPasswordChangeAt: null,
            endpointMap: new Map(),
            ipSet: new Set(),
            deviceSet: new Set(),
          };
          userMap.set(userKey, entry);
        } else {
          if (!entry.employeeName && r.employee_name) entry.employeeName = r.employee_name;
          if (!entry.employeeCode && r.employee_code) entry.employeeCode = r.employee_code;
          if (!entry.role && r.role) entry.role = r.role;
        }

        if ((r.event_type === "LOGIN_SUCCESS" || r.event_type === "LOGIN_GOOGLE") && r.status === "SUCCESS") {
          entry.loginCount += 1;
          if (!entry.lastLoginAt || r.created_at > entry.lastLoginAt) {
            entry.lastLoginAt = r.created_at;
          }
          const effectiveSeen = r.last_seen_at || r.created_at;
          if (!entry.lastSeenAt || effectiveSeen > entry.lastSeenAt) {
            entry.lastSeenAt = effectiveSeen;
          }
          if (r.ip_address && r.ip_address !== "unknown") {
            entry.ipSet.add(r.ip_address);
          }
          if (r.device_label) {
            entry.deviceSet.add(r.device_label);
          }

          const epKey = `${r.ip_address}__${r.device_label || ""}__${r.location_label || ""}`;
          const existingEp = entry.endpointMap.get(epKey);
          if (!existingEp) {
            entry.endpointMap.set(epKey, {
              key: epKey,
              ipAddress: r.ip_address,
              deviceLabel: r.device_label || "Unknown Device",
              locationLabel: r.location_label,
              loginCount: 1,
              lastLoginAt: r.created_at,
              lastSeenAt: r.last_seen_at || r.created_at,
            });
          } else {
            existingEp.loginCount += 1;
            if (r.created_at > existingEp.lastLoginAt) existingEp.lastLoginAt = r.created_at;
            const seen = r.last_seen_at || r.created_at;
            if (!existingEp.lastSeenAt || seen > existingEp.lastSeenAt) existingEp.lastSeenAt = seen;
          }
        } else if (r.event_type === "LOGIN_FAILED") {
          entry.failedCount += 1;
        } else if (r.event_type === "PASSWORD_CHANGED" || r.event_type === "PASSWORD_RESET_BY_ADMIN") {
          entry.passwordChangeCount += 1;
          if (!entry.lastPasswordChangeAt || r.created_at > entry.lastPasswordChangeAt) {
            entry.lastPasswordChangeAt = r.created_at;
          }
        }
      }

      const result: UserLoginSummary[] = [];
      for (const u of userMap.values()) {
        const endpoints = Array.from(u.endpointMap.values()).sort(
          (a, b) => (b.lastSeenAt?.getTime() ?? b.lastLoginAt.getTime()) - (a.lastSeenAt?.getTime() ?? a.lastLoginAt.getTime())
        );

        if (searchTrim) {
          const matchesUser =
            u.email.toLowerCase().includes(searchTrim) ||
            u.employeeName.toLowerCase().includes(searchTrim) ||
            (u.employeeCode || "").toLowerCase().includes(searchTrim) ||
            endpoints.some(
              (ep) =>
                ep.ipAddress.toLowerCase().includes(searchTrim) ||
                ep.deviceLabel.toLowerCase().includes(searchTrim) ||
                (ep.locationLabel || "").toLowerCase().includes(searchTrim)
            );
          if (!matchesUser) continue;
        }

        const uniqueIpCount = u.ipSet.size;
        const uniqueDeviceCount = u.deviceSet.size;
        result.push({
          key: u.key,
          employeeId: u.employeeId,
          email: u.email,
          employeeName: u.employeeName,
          employeeCode: u.employeeCode,
          role: u.role,
          loginCount: u.loginCount,
          failedCount: u.failedCount,
          passwordChangeCount: u.passwordChangeCount,
          lastLoginAt: u.lastLoginAt,
          lastSeenAt: u.lastSeenAt,
          lastPasswordChangeAt: u.lastPasswordChangeAt,
          endpoints,
          uniqueIpCount,
          uniqueDeviceCount,
          hasMultipleLocations: uniqueIpCount > 1 || uniqueDeviceCount > 1,
        });
      }

      result.sort((a, b) => {
        const ta = a.lastSeenAt?.getTime() ?? a.lastLoginAt?.getTime() ?? a.lastPasswordChangeAt?.getTime() ?? 0;
        const tb = b.lastSeenAt?.getTime() ?? b.lastLoginAt?.getTime() ?? b.lastPasswordChangeAt?.getTime() ?? 0;
        return tb - ta;
      });

      return {
        users: result,
        multiLocationUsersCount: result.filter((u) => u.hasMultipleLocations).length,
      };
    }),
});
