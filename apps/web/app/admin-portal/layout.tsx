import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { AdminPortalShell } from "@/components/AdminPortalShell";
import { PullToRefresh } from "@/components/PullToRefresh";
import { authOptions } from "@/lib/auth";
import { canAccessAdminPortal } from "@realty-smartz/shared";
import { getUserModulePermissions } from "@realty-smartz/api";
import { prisma } from "@realty-smartz/db";
import type { Role } from "@realty-smartz/shared";

export default async function AdminPortalLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) redirect("/login");
  if (session.error === "AccountInactive") {
    redirect("/login?error=AccountInactive");
  }
  if (session.error === "SessionExpired") {
    redirect("/login?error=SessionExpired");
  }

  const role = session.user.role as Role;
  const permSummary = await getUserModulePermissions(prisma, session.user.id, role);

  if (!canAccessAdminPortal(role) && !permSummary.hasAdminAccess) {
    redirect("/employee-portal/dashboard");
  }

  return (
    <PullToRefresh>
      <AdminPortalShell>
        {children}
      </AdminPortalShell>
    </PullToRefresh>
  );
}
