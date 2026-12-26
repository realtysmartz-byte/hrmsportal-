import type { DefaultSession } from "next-auth";

declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      role: string;
      employeeCode: string;
      organizationId?: string;
      orgSlug?: string;
      adminPermissions?: string[];
    } & DefaultSession["user"];
    sessionId?: string;
    error?: "AccountInactive" | "SessionExpired";
  }

  interface User {
    role: string;
    employeeCode: string;
    organizationId?: string;
    orgSlug?: string;
    pwdSig?: string;
    loginAt?: number;
    sessionId?: string;
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    id?: string;
    role?: string;
    employeeCode?: string;
    organizationId?: string;
    orgSlug?: string;
    picture?: string | null;
    status?: string;
    statusCheckedAt?: number;
    pwdSig?: string;
    loginAt?: number;
    sessionId?: string;
    adminPermissions?: string[];
    error?: "AccountInactive" | "SessionExpired";
  }
}
