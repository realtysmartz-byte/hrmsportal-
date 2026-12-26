import type { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import GoogleProvider from "next-auth/providers/google";
import bcrypt from "bcryptjs";
import crypto from "crypto";
import { prisma } from "@realty-smartz/db";
import { extractRequestMeta, logAccountActivity } from "@realty-smartz/api";
import { authRequestStore } from "./auth-request-ctx";
import { getTenantFromHost } from "./tenant";
import {
  canAccessAdminPortal,
  canEmployeeLogin,
  loginSchema,
} from "@realty-smartz/shared";
import type { Role } from "@realty-smartz/shared";

function currentAuthMeta(reqHeaders?: Record<string, string> | Headers | null) {
  const storeMeta = authRequestStore.getStore();
  if (storeMeta && storeMeta.ipAddress !== "unknown") return storeMeta;
  const headerMeta = extractRequestMeta(reqHeaders as Record<string, string> | undefined);
  return {
    ipAddress:
      headerMeta.ipAddress !== "unknown"
        ? headerMeta.ipAddress
        : storeMeta?.ipAddress || "unknown",
    userAgent: headerMeta.userAgent || storeMeta?.userAgent || "",
    deviceLabel:
      headerMeta.userAgent
        ? headerMeta.deviceLabel
        : storeMeta?.deviceLabel || "Unknown Device",
    locationLabel: headerMeta.locationLabel || storeMeta?.locationLabel || null,
  };
}

const googleConfigured = Boolean(
  process.env.GOOGLE_CLIENT_ID &&
  process.env.GOOGLE_CLIENT_SECRET &&
  process.env.GOOGLE_CLIENT_ID.length > 10 &&
  process.env.GOOGLE_CLIENT_SECRET.length > 5
);

const vercelHost = process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL;
if (
  vercelHost &&
  (!process.env.NEXTAUTH_URL || process.env.NEXTAUTH_URL.includes("localhost"))
) {
  process.env.NEXTAUTH_URL = `https://${vercelHost}`;
}

if (process.env.NEXTAUTH_URL) {
  process.env.NEXTAUTH_URL = process.env.NEXTAUTH_URL.replace(/\/+$/, "");
}

import { checkRateLimit, recordFailedAttempt, resetRateLimit, getRateLimitRecord } from "./rate-limit";
/**
 * Never store large data URIs (base64 images) in the JWT token.
 * Browsers and HTTP servers reject Cookie headers larger than 4-8 KB.
 */
function safePicture(url: string | null | undefined): string | null {
  if (!url) return null;
  if (url.startsWith("data:") || url.length > 512) {
    return null;
  }
  return url;
}


const secret = process.env.NEXTAUTH_SECRET;
if (!secret || secret === "generate-a-long-random-secret-here" || secret.length < 32) {
  console.warn(
    "[security:warning] NEXTAUTH_SECRET is absent, weak, or left as a scaffolding default. Set a strong random secret (32+ chars) in production."
  );
}

const useSecure =
  process.env.NODE_ENV === "production" &&
  !process.env.NEXTAUTH_URL?.startsWith("http://localhost");

export const authOptions: NextAuthOptions = {
  useSecureCookies: useSecure,
  cookies: {
    sessionToken: {
      name: useSecure ? "__Secure-next-auth.session-token" : "next-auth.session-token",
      options: {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        secure: useSecure,
      },
    },
    callbackUrl: {
      name: useSecure ? "__Secure-next-auth.callback-url" : "next-auth.callback-url",
      options: {
        sameSite: "lax",
        path: "/",
        secure: useSecure,
      },
    },
    csrfToken: {
      name: useSecure ? "__Secure-next-auth.csrf-token" : "next-auth.csrf-token",
      options: {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        secure: useSecure,
      },
    },
  },
  session: {
    strategy: "jwt",
    maxAge: 7 * 24 * 60 * 60,
  },
  pages: {
    signIn: "/login",
    error: "/login",
  },
  providers: [
    CredentialsProvider({
      name: "credentials",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
        orgSlug: { label: "Workspace", type: "text" },
      },
      async authorize(credentials, req) {
        try {
          const parsed = loginSchema.safeParse({
            email: credentials?.email?.toString().trim().toLowerCase(),
            password: credentials?.password?.toString().trim() ?? "",
          });
          if (!parsed.success) return null;

          const emailKey = parsed.data.email;
          const requestedSlug = credentials?.orgSlug?.toString().trim().toLowerCase() || null;

          const hostHeader =
            (req?.headers as Record<string, string> | undefined)?.["x-forwarded-host"] ||
            (req?.headers as Record<string, string> | undefined)?.["host"];
          const tenant = await getTenantFromHost(
            typeof hostHeader === "string" ? hostHeader : undefined,
            requestedSlug
          );

          let employee = await prisma.employee.findFirst({
            where: { email: emailKey, organizationId: tenant.id },
            select: {
              id: true,
              email: true,
              passwordHash: true,
              status: true,
              role: true,
              employeeCode: true,
              firstName: true,
              lastName: true,
              profilePhotoUrl: true,
              organizationId: true,
              organization: { select: { id: true, slug: true, name: true } },
              updatedAt: true,
            },
          });

          if (!employee && tenant.id === "org_default_realty") {
            employee = await prisma.employee.findFirst({
              where: { email: emailKey },
              select: {
                id: true,
                email: true,
                passwordHash: true,
                status: true,
                role: true,
                employeeCode: true,
                firstName: true,
                lastName: true,
                profilePhotoUrl: true,
                organizationId: true,
                organization: { select: { id: true, slug: true, name: true } },
                updatedAt: true,
              },
            });
          }

          const meta = currentAuthMeta(req?.headers as Record<string, string> | undefined);

          if (!employee) {
            recordFailedAttempt(emailKey);
            console.warn("[auth] no employee for", emailKey);
            await logAccountActivity({
              prisma,
              organizationId: tenant.id,
              email: emailKey,
              eventType: "LOGIN_FAILED",
              status: "FAILED",
              ...meta,
              details: "No matching employee account found",
            });
            return null;
          }

          // If admin updated the employee (e.g. reset password) after previous failed attempts started,
          // automatically clear any active rate limit or lockout for this account.
          const rateRecord = getRateLimitRecord(emailKey);
          if (
            rateRecord &&
            employee.updatedAt &&
            employee.updatedAt.getTime() > rateRecord.firstAttemptAt
          ) {
            console.log(
              `[auth:rate-limit] Clearing lockout for ${emailKey} due to profile update at ${employee.updatedAt.toISOString()}`
            );
            resetRateLimit(emailKey);
          }

          const rateCheck = checkRateLimit(emailKey);
          if (!rateCheck.allowed) {
            console.warn(
              `[auth:rate-limit] Lockout active for ${emailKey} (${rateCheck.retryAfterSeconds}s remaining)`
            );
            await logAccountActivity({
              prisma,
              organizationId: employee.organizationId || tenant.id,
              employeeId: employee.id,
              email: employee.email,
              employeeName: `${employee.firstName} ${employee.lastName}`,
              employeeCode: employee.employeeCode,
              role: employee.role,
              eventType: "LOGIN_FAILED",
              status: "FAILED",
              ...meta,
              details: `Rate limit lockout active (${Math.ceil(rateCheck.retryAfterSeconds / 60)} min remaining)`,
            });
            throw new Error(
              `Too many failed login attempts. Locked out for ${Math.ceil(rateCheck.retryAfterSeconds / 60)} minutes.`
            );
          }

          // EXIT / TERMINATED / RESIGNED — no login until status is ACTIVE (or ON_LEAVE)
          if (!canEmployeeLogin(employee.status)) {
            await logAccountActivity({
              prisma,
              organizationId: employee.organizationId || tenant.id,
              employeeId: employee.id,
              email: employee.email,
              employeeName: `${employee.firstName} ${employee.lastName}`,
              employeeCode: employee.employeeCode,
              role: employee.role,
              eventType: "LOGIN_FAILED",
              status: "FAILED",
              ...meta,
              details: `Blocked login (account status: ${employee.status})`,
            });
            throw new Error("AccountInactive");
          }

          const valid = await bcrypt.compare(
            parsed.data.password,
            employee.passwordHash
          );
          if (!valid) {
            const attempt = recordFailedAttempt(emailKey);
            console.warn(
              `[auth] bad password for ${emailKey} (attempts left: ${attempt.remaining})`
            );
            await logAccountActivity({
              prisma,
              organizationId: employee.organizationId || tenant.id,
              employeeId: employee.id,
              email: employee.email,
              employeeName: `${employee.firstName} ${employee.lastName}`,
              employeeCode: employee.employeeCode,
              role: employee.role,
              eventType: "LOGIN_FAILED",
              status: "FAILED",
              ...meta,
              details: attempt.locked
                ? `Incorrect password — account locked (${Math.ceil(attempt.retryAfterSeconds / 60)} min)`
                : `Incorrect password (${attempt.remaining} attempts remaining)`,
            });
            if (attempt.locked) {
              throw new Error(
                `Too many failed login attempts. Account temporarily locked for ${Math.ceil(attempt.retryAfterSeconds / 60)} minutes.`
              );
            }
            return null;
          }

          resetRateLimit(emailKey);
          const sessionId = crypto.randomUUID();
          await logAccountActivity({
            prisma,
            organizationId: employee.organizationId || "org_default_realty",
            employeeId: employee.id,
            email: employee.email,
            employeeName: `${employee.firstName} ${employee.lastName}`,
            employeeCode: employee.employeeCode,
            role: employee.role,
            eventType: "LOGIN_SUCCESS",
            status: "SUCCESS",
            sessionId,
            ...meta,
            details: "Signed in with email & password",
          });

          return {
            id: employee.id,
            email: employee.email,
            name: `${employee.firstName} ${employee.lastName}`,
            role: employee.role,
            employeeCode: employee.employeeCode,
            organizationId: employee.organizationId || "org_default_realty",
            orgSlug: employee.organization?.slug || tenant.slug || "realty",
            image: safePicture(employee.profilePhotoUrl),
            loginAt: Date.now(),
            sessionId,
          };
        } catch (error) {
          if (
            error instanceof Error &&
            (error.message.includes("Too many failed") ||
              error.message === "AccountInactive")
          ) {
            throw error;
          }
          console.error("[auth] authorize failed:", error);
          const msg =
            error instanceof Error ? error.message : "Internal authentication error";
          throw new Error(msg);
        }
      },
    }),
    ...(googleConfigured
      ? [
        GoogleProvider({
          clientId: process.env.GOOGLE_CLIENT_ID!,
          clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
          allowDangerousEmailAccountLinking: true,
        }),
      ]
      : []),
  ],
  callbacks: {
    async redirect({ url, baseUrl }) {
      const host = process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL;
      const effectiveBaseUrl =
        host && (baseUrl.includes("localhost") || !baseUrl.startsWith("http"))
          ? `https://${host}`
          : baseUrl;

      if (url.startsWith("/")) return `${effectiveBaseUrl}${url}`;
      try {
        const parsedUrl = new URL(url);
        if (parsedUrl.origin === effectiveBaseUrl || parsedUrl.origin === baseUrl) {
          return url;
        }
      } catch { }
      return effectiveBaseUrl;
    },
    async signIn({ user, account }) {
      if (account?.provider === "google") {
        const meta = currentAuthMeta();
        const email = user.email?.toLowerCase().trim();
        if (!email) return false;

        const employee = await prisma.employee.findUnique({
          where: { email },
        });

        if (!employee) {
          await logAccountActivity({
            prisma,
            email,
            eventType: "LOGIN_FAILED",
            status: "FAILED",
            ...meta,
            details: "Google sign-in rejected — email not linked to an employee",
          });
          return "/login?error=GoogleNotLinked";
        }
        if (!canEmployeeLogin(employee.status)) {
          await logAccountActivity({
            prisma,
            organizationId: employee.organizationId,
            employeeId: employee.id,
            email: employee.email,
            employeeName: `${employee.firstName} ${employee.lastName}`,
            employeeCode: employee.employeeCode,
            role: employee.role,
            eventType: "LOGIN_FAILED",
            status: "FAILED",
            ...meta,
            details: `Google sign-in blocked (account status: ${employee.status})`,
          });
          return "/login?error=AccountInactive";
        }
        if (canAccessAdminPortal(employee.role as Role)) {
          await logAccountActivity({
            prisma,
            organizationId: employee.organizationId,
            employeeId: employee.id,
            email: employee.email,
            employeeName: `${employee.firstName} ${employee.lastName}`,
            employeeCode: employee.employeeCode,
            role: employee.role,
            eventType: "LOGIN_FAILED",
            status: "FAILED",
            ...meta,
            details: "Google sign-in blocked — Admin/HR must use email & password",
          });
          return "/login?error=GoogleEmployeeOnly";
        }

        if (user.image && employee.profilePhotoUrl !== user.image) {
          try {
            await prisma.employee.update({
              where: { id: employee.id },
              data: { profilePhotoUrl: user.image },
            });
          } catch (err) {
            console.error("[auth] failed to auto-fetch Google profile photo:", err);
          }
        }

        const googleSessionId = crypto.randomUUID();
        (user as { sessionId?: string }).sessionId = googleSessionId;
        await logAccountActivity({
          prisma,
          organizationId: employee.organizationId,
          employeeId: employee.id,
          email: employee.email,
          employeeName: `${employee.firstName} ${employee.lastName}`,
          employeeCode: employee.employeeCode,
          role: employee.role,
          eventType: "LOGIN_GOOGLE",
          status: "SUCCESS",
          sessionId: googleSessionId,
          ...meta,
          details: "Signed in via Google OAuth",
        });

        return true;
      }
      return true;
    },
    async jwt({ token, user, account }) {
      const STATUS_RECHECK_MS = 2000;

      if (user) {
        if (account?.provider === "google" && user.email) {
          const employee = await prisma.employee.findUnique({
            where: { email: user.email.toLowerCase().trim() },
            select: {
              id: true,
              role: true,
              employeeCode: true,
              email: true,
              status: true,
              profilePhotoUrl: true,
              organizationId: true,
            },
          });
          if (employee) {
            if (!canEmployeeLogin(employee.status)) {
              return { error: "AccountInactive" };
            }
            token.id = employee.id;
            token.role = employee.role;
            token.employeeCode = employee.employeeCode;
            token.email = employee.email;
            token.status = employee.status;
            token.picture = safePicture(employee.profilePhotoUrl || user.image);
            token.statusCheckedAt = Date.now();
            token.loginAt = Date.now();
            token.sessionId = (user as { sessionId?: string }).sessionId || crypto.randomUUID();
          }
        } else {
          token.id = user.id;
          token.role = (user as { role: string }).role;
          token.employeeCode = (user as { employeeCode: string }).employeeCode;
          token.email = user.email;
          token.picture = safePicture((user as { image?: string }).image);
          token.statusCheckedAt = Date.now();
          token.loginAt = (user as { loginAt?: number }).loginAt || Date.now();
          token.sessionId = (user as { sessionId?: string }).sessionId;
        }
        token.organizationId = (user as any)?.organizationId || token.organizationId || "org_default_realty";
        token.orgSlug = (user as any)?.orgSlug || token.orgSlug || "realty";
        delete token.error;
      }

      // Repair incomplete tokens once (not every request)
      if ((!token.id || !token.role) && token.email && !token.error) {
        const employee = await prisma.employee.findUnique({
          where: { email: String(token.email).toLowerCase().trim() },
          select: {
            id: true,
            status: true,
            role: true,
            employeeCode: true,
            profilePhotoUrl: true,
            organizationId: true,
            organization: { select: { slug: true } },
          },
        });
        if (!employee || !canEmployeeLogin(employee.status)) {
          return { error: "AccountInactive" };
        }
        token.id = employee.id;
        token.role = employee.role;
        token.employeeCode = employee.employeeCode;
        token.status = employee.status;
        token.picture = safePicture(employee.profilePhotoUrl || token.picture);
        token.organizationId = employee.organizationId || "org_default_realty";
        token.orgSlug = employee.organization?.slug || "realty";
        token.statusCheckedAt = Date.now();
        token.loginAt = Date.now();
      }

      // REGULAR EMPLOYEES: Never expire on admin password changes, but sync granted Admin module permissions!
      if (token.role === "EMPLOYEE" || token.role === "MANAGER") {
        const empPermCheckedAt = Number(token.statusCheckedAt ?? 0);
        if (token.id && (token.adminPermissions === undefined || Date.now() - empPermCheckedAt > 15_000)) {
          try {
            const permRows = await prisma.$queryRaw<any[]>`
              SELECT permissions FROM admin_user_permissions WHERE employee_id = ${String(token.id)} LIMIT 1
            `.catch(() => []);
            const perms = Array.isArray(permRows?.[0]?.permissions)
              ? permRows[0].permissions.map(String)
              : [];
            token.adminPermissions = perms;
            token.statusCheckedAt = Date.now();
          } catch {
            // non-blocking
          }
        }
        return token;
      }

      // FOR ADMIN & HR ROLES: Detect password change and expire previous sessions
      const checkedAt = Number(token.statusCheckedAt ?? 0);
      if (token.id && !token.error && Date.now() - checkedAt > STATUS_RECHECK_MS) {
        try {
          const [employee, permRows] = await Promise.all([
            prisma.employee.findUnique({
              where: { id: String(token.id) },
              select: {
                status: true,
                role: true,
                employeeCode: true,
                email: true,
                profilePhotoUrl: true,
                organizationId: true,
                organization: { select: { slug: true } },
              },
            }),
            prisma.$queryRaw<any[]>`
              SELECT permissions, password_changed_at FROM admin_user_permissions WHERE employee_id = ${String(token.id)} LIMIT 1
            `.catch(() => []),
          ]);

          token.statusCheckedAt = Date.now();
          if (!employee || !canEmployeeLogin(employee.status)) {
            return { error: "AccountInactive" };
          }

          // If password was changed for this admin, expire sessions created before that change
          const passChangedAt = permRows?.[0]?.password_changed_at;
          if (passChangedAt) {
            const changedTime = new Date(passChangedAt).getTime();
            const tokenLoginTime = Number(token.loginAt || 0);
            if (tokenLoginTime < changedTime) {
              console.log(
                `[auth] Admin session expired for ${token.email}: login time (${tokenLoginTime}) is before password change (${changedTime})`
              );
              return { error: "SessionExpired" };
            }
          }

          token.adminPermissions = Array.isArray(permRows?.[0]?.permissions)
            ? permRows[0].permissions.map(String)
            : undefined;

          token.role = employee.role;
          token.employeeCode = employee.employeeCode;
          token.email = employee.email;
          token.status = employee.status;
          token.picture = safePicture(employee.profilePhotoUrl || token.picture);
          token.organizationId = employee.organizationId || "org_default_realty";
          token.orgSlug = employee.organization?.slug || "realty";
        } catch (err) {
          console.error("[auth] jwt status check failed:", err);
        }
      }

      return token;
    },
    async session({ session, token }) {
      if (token.error === "AccountInactive" || token.error === "SessionExpired" || !token.id) {
        return {
          ...session,
          user: undefined as unknown as typeof session.user,
          error: token.error || "SessionExpired",
        };
      }
      if (session.user && token.id) {
        session.user.id = token.id as string;
        session.user.role = (token.role as string) || "EMPLOYEE";
        session.user.employeeCode = (token.employeeCode as string) || "";
        if (token.email) session.user.email = token.email as string;
        session.user.image = (token.picture as string) || null;
        session.user.organizationId = (token.organizationId as string) || "org_default_realty";
        session.user.orgSlug = (token.orgSlug as string) || "realty";
        session.user.adminPermissions = Array.isArray(token.adminPermissions)
          ? (token.adminPermissions as string[])
          : undefined;
        session.sessionId = token.sessionId as string | undefined;
      }
      return session;
    },
  },
  events: {
    async signOut({ token }) {
      if (token?.id && token?.email) {
        const meta = currentAuthMeta();
        await logAccountActivity({
          prisma,
          organizationId: (token.organizationId as string) || "org_default_realty",
          employeeId: String(token.id),
          email: String(token.email),
          employeeName: (token.name as string) || null,
          employeeCode: (token.employeeCode as string) || null,
          role: (token.role as string) || null,
          eventType: "LOGOUT",
          status: "SUCCESS",
          sessionId: (token.sessionId as string) || null,
          ...meta,
          details: "Signed out of portal",
        });
      }
    },
  },
  secret: process.env.NEXTAUTH_SECRET,
};

export function generateDutyToken(employeeId: string): string {
  const secretKey = process.env.NEXTAUTH_SECRET || "realty-smartz-duty-tracking-secret-2026";
  return crypto.createHmac("sha256", secretKey).update(`duty:${employeeId}`).digest("hex");
}

export function verifyDutyToken(employeeId: string, token: string): boolean {
  if (!employeeId || !token) return false;
  try {
    const expected = generateDutyToken(employeeId);
    return crypto.timingSafeEqual(Buffer.from(token, "hex"), Buffer.from(expected, "hex"));
  } catch {
    return false;
  }
}
