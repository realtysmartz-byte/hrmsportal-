import type { PrismaClient } from "@realty-smartz/db";
import type { Role } from "@realty-smartz/shared";

export type SessionUser = {
  id: string;
  email: string;
  name: string;
  role: Role;
  employeeCode: string;
  organizationId?: string;
};

export type Session = {
  user: SessionUser;
} | null;

export type CreateContextOptions = {
  session: Session;
  prisma: PrismaClient;
  /** Client IP for rate limits & audit logs — never logged with secrets */
  ip?: string | null;
  userAgent?: string | null;
  locationLabel?: string | null;
  afterResponse?: (task: () => void | Promise<void>) => void;
};

export function createContext({
  session,
  prisma,
  ip,
  userAgent,
  locationLabel,
  afterResponse,
}: CreateContextOptions) {
  return {
    session,
    prisma,
    ip: ip ?? "unknown",
    userAgent: userAgent ?? null,
    locationLabel: locationLabel ?? null,
    afterResponse,
  };
}

export type Context = ReturnType<typeof createContext>;
