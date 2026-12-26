import type { PrismaClient } from "@realty-smartz/db";

const DEFAULT_HR_PERMISSIONS = [
  "dashboard",
  "employees",
  "attendance",
  "leave",
  "recruitment",
];

export interface ModulePermissionSummary {
  isSuperAdmin: boolean;
  permissions: string[];
  hasAdminAccess: boolean;
}

let permTableReadyPromise: Promise<void> | null = null;

export async function ensureAdminPermissionsTable(prisma: PrismaClient): Promise<void> {
  if (!permTableReadyPromise) {
    permTableReadyPromise = (async () => {
      try {
        await prisma.$executeRawUnsafe(`
          CREATE TABLE IF NOT EXISTS admin_user_permissions (
            employee_id TEXT PRIMARY KEY,
            permissions TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
            password_changed_at TIMESTAMPTZ,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `);
      } catch (err) {
        permTableReadyPromise = null;
        throw err;
      }
    })();
  }
  return permTableReadyPromise;
}

export async function getUserModulePermissions(
  prisma: PrismaClient,
  userId: string,
  role?: string | null
): Promise<ModulePermissionSummary> {
  if (role === "ADMIN") {
    return {
      isSuperAdmin: true,
      permissions: ["*"],
      hasAdminAccess: true,
    };
  }

  try {
    const rows = await prisma.$queryRaw<Array<{ permissions: unknown }>>`
      SELECT permissions FROM admin_user_permissions WHERE employee_id = ${userId} LIMIT 1
    `;
    if (rows.length > 0 && Array.isArray(rows[0].permissions)) {
      const permissions = (rows[0].permissions as unknown[]).map((p) => String(p));
      return {
        isSuperAdmin: false,
        permissions,
        hasAdminAccess: role === "HR" || permissions.length > 0,
      };
    }
  } catch {
    // Ignore if admin_user_permissions does not exist yet
  }

  if (role === "HR") {
    return {
      isSuperAdmin: false,
      permissions: DEFAULT_HR_PERMISSIONS,
      hasAdminAccess: true,
    };
  }

  return {
    isSuperAdmin: false,
    permissions: [],
    hasAdminAccess: false,
  };
}

export async function hasModulePermission(
  prisma: PrismaClient,
  userId: string,
  role: string | null | undefined,
  moduleKey: string
): Promise<boolean> {
  if (role === "ADMIN") return true;
  const { permissions } = await getUserModulePermissions(prisma, userId, role);
  if (permissions.includes("*") || permissions.includes(moduleKey)) {
    return true;
  }
  return role === "HR";
}
