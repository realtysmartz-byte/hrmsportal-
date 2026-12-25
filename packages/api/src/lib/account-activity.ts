import crypto from "crypto";
import type { PrismaClient } from "@realty-smartz/db";

export type AccountActivityEventType =
  | "LOGIN_SUCCESS"
  | "LOGIN_GOOGLE"
  | "LOGIN_FAILED"
  | "LOGOUT"
  | "PASSWORD_CHANGED"
  | "PASSWORD_RESET_BY_ADMIN"
  | "STAFF_ACCOUNT_CREATED"
  | "PERMISSIONS_UPDATED";

export type RequestMeta = {
  ipAddress: string;
  userAgent: string;
  deviceLabel: string;
  locationLabel: string | null;
};

type HeaderSource =
  | Headers
  | Record<string, string | string[] | undefined>
  | null
  | undefined;

function readHeader(headers: HeaderSource, name: string): string | null {
  if (!headers) return null;
  if (typeof (headers as Headers).get === "function") {
    return (headers as Headers).get(name);
  }
  const rec = headers as Record<string, string | string[] | undefined>;
  const target = name.toLowerCase();
  for (const key of Object.keys(rec)) {
    if (key.toLowerCase() === target) {
      const val = rec[key];
      if (Array.isArray(val)) return val[0] ?? null;
      return val ?? null;
    }
  }
  return null;
}

function normalizeIp(raw: string | null | undefined): string {
  if (!raw) return "unknown";
  let clean = raw.trim();
  if (!clean) return "unknown";
  if (clean.startsWith("::ffff:")) {
    clean = clean.slice(7);
  }
  if (clean === "::1") return "127.0.0.1";
  return clean.slice(0, 64);
}

export function parseDeviceLabel(userAgent?: string | null): string {
  const ua = (userAgent || "").trim();
  if (!ua) return "Unknown Device";

  const lower = ua.toLowerCase();

  let os = "Unknown OS";
  if (lower.includes("iphone")) os = "iPhone (iOS)";
  else if (lower.includes("ipad")) os = "iPad (iPadOS)";
  else if (lower.includes("android")) os = "Android";
  else if (lower.includes("windows")) os = "Windows";
  else if (lower.includes("macintosh") || lower.includes("mac os")) os = "macOS";
  else if (lower.includes("linux")) os = "Linux";

  let browser = "Browser";
  if (lower.includes("capacitor") || lower.includes("; wv)") || lower.includes("okhttp")) {
    browser = "Mobile App";
  } else if (lower.includes("edg/") || lower.includes("edge/")) {
    browser = "Edge";
  } else if (lower.includes("opr/") || lower.includes("opera")) {
    browser = "Opera";
  } else if (lower.includes("crios")) {
    browser = "Chrome (iOS)";
  } else if (lower.includes("fxios")) {
    browser = "Firefox (iOS)";
  } else if (lower.includes("chrome/") && !lower.includes("chromium")) {
    browser = "Chrome";
  } else if (lower.includes("firefox/")) {
    browser = "Firefox";
  } else if (lower.includes("safari/") && !lower.includes("chrome")) {
    browser = "Safari";
  } else if (lower.includes("curl/")) {
    browser = "cURL";
  } else if (lower.includes("postman")) {
    browser = "Postman";
  }

  return `${os} • ${browser}`;
}

export function extractRequestMeta(headers?: HeaderSource): RequestMeta {
  const cfIp = readHeader(headers, "cf-connecting-ip");
  const vercelForwarded = readHeader(headers, "x-vercel-forwarded-for");
  const realIp = readHeader(headers, "x-real-ip");
  const forwardedFor = readHeader(headers, "x-forwarded-for");
  const firstForwarded = forwardedFor
    ?.split(",")
    .map((s) => s.trim())
    .find(Boolean);

  const ipAddress = normalizeIp(cfIp || vercelForwarded || realIp || firstForwarded);
  const userAgent = (readHeader(headers, "user-agent") || "").slice(0, 500);
  const deviceLabel = parseDeviceLabel(userAgent);

  const rawCity =
    readHeader(headers, "x-vercel-ip-city") || readHeader(headers, "cf-ipcity");
  const rawRegion =
    readHeader(headers, "x-vercel-ip-country-region") ||
    readHeader(headers, "cf-region-code");
  const rawCountry =
    readHeader(headers, "x-vercel-ip-country") ||
    readHeader(headers, "cf-ipcountry");

  const decodePart = (val: string | null) => {
    if (!val) return "";
    try {
      return decodeURIComponent(val).trim();
    } catch {
      return val.trim();
    }
  };

  const parts = [decodePart(rawCity), decodePart(rawRegion), decodePart(rawCountry)].filter(
    (p) => Boolean(p) && p !== "XX" && p !== "T1"
  );
  const locationLabel = parts.length > 0 ? parts.join(", ").slice(0, 160) : null;

  return {
    ipAddress,
    userAgent,
    deviceLabel,
    locationLabel,
  };
}

let tableReadyPromise: Promise<void> | null = null;

export async function ensureAccountActivityTable(prisma: PrismaClient): Promise<void> {
  if (!tableReadyPromise) {
    tableReadyPromise = (async () => {
      try {
        await prisma.$executeRawUnsafe(`
          CREATE TABLE IF NOT EXISTS account_activity_logs (
            id TEXT PRIMARY KEY,
            organization_id TEXT NOT NULL,
            employee_id TEXT,
            email TEXT NOT NULL,
            employee_name TEXT,
            employee_code TEXT,
            role TEXT,
            event_type TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'SUCCESS',
            ip_address TEXT NOT NULL DEFAULT 'unknown',
            user_agent TEXT,
            device_label TEXT,
            location_label TEXT,
            session_id TEXT,
            actor_id TEXT,
            actor_name TEXT,
            details TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            last_seen_at TIMESTAMPTZ
          )
        `);
        await prisma.$executeRawUnsafe(`
          CREATE INDEX IF NOT EXISTS idx_account_activity_org_created
          ON account_activity_logs (organization_id, created_at DESC)
        `);
        await prisma.$executeRawUnsafe(`
          CREATE INDEX IF NOT EXISTS idx_account_activity_emp_created
          ON account_activity_logs (employee_id, created_at DESC)
        `);
        await prisma.$executeRawUnsafe(`
          CREATE INDEX IF NOT EXISTS idx_account_activity_session
          ON account_activity_logs (session_id)
        `);
      } catch (err) {
        tableReadyPromise = null;
        throw err;
      }
    })();
  }
  return tableReadyPromise;
}

export interface LogAccountActivityInput {
  prisma: PrismaClient;
  organizationId?: string | null;
  employeeId?: string | null;
  email: string;
  employeeName?: string | null;
  employeeCode?: string | null;
  role?: string | null;
  eventType: AccountActivityEventType;
  status?: "SUCCESS" | "FAILED";
  ipAddress?: string | null;
  userAgent?: string | null;
  deviceLabel?: string | null;
  locationLabel?: string | null;
  sessionId?: string | null;
  actorId?: string | null;
  actorName?: string | null;
  details?: string | null;
}

export async function logAccountActivity(input: LogAccountActivityInput): Promise<void> {
  try {
    await ensureAccountActivityTable(input.prisma);
    const id = `act_${crypto.randomUUID().replace(/-/g, "")}`;
    const orgId = input.organizationId || "org_default_realty";
    const ip = normalizeIp(input.ipAddress);
    const ua = input.userAgent ? input.userAgent.slice(0, 500) : null;
    const device = input.deviceLabel || parseDeviceLabel(ua);
    const isLogin =
      (input.eventType === "LOGIN_SUCCESS" || input.eventType === "LOGIN_GOOGLE") &&
      (input.status ?? "SUCCESS") === "SUCCESS";

    await input.prisma.$executeRaw`
      INSERT INTO account_activity_logs (
        id, organization_id, employee_id, email, employee_name, employee_code, role,
        event_type, status, ip_address, user_agent, device_label, location_label,
        session_id, actor_id, actor_name, details, created_at, last_seen_at
      )
      VALUES (
        ${id},
        ${orgId},
        ${input.employeeId ?? null},
        ${input.email.toLowerCase().trim()},
        ${input.employeeName ?? null},
        ${input.employeeCode ?? null},
        ${input.role ?? null},
        ${input.eventType},
        ${input.status ?? "SUCCESS"},
        ${ip},
        ${ua},
        ${device},
        ${input.locationLabel ?? null},
        ${input.sessionId ?? null},
        ${input.actorId ?? null},
        ${input.actorName ?? null},
        ${input.details ?? null},
        NOW(),
        ${isLogin ? new Date() : null}
      )
    `;
  } catch (err) {
    console.error("[account-activity] Failed to log account event:", err);
  }
}

const sessionTouchCache = new Map<string, number>();
const SESSION_TOUCH_INTERVAL_MS = 5 * 60_000;

export async function touchAccountSession(
  prisma: PrismaClient,
  sessionId?: string | null,
  ipAddress?: string | null,
  userAgent?: string | null
): Promise<void> {
  if (!sessionId) return;
  const now = Date.now();
  const lastTouched = sessionTouchCache.get(sessionId) ?? 0;
  if (now - lastTouched < SESSION_TOUCH_INTERVAL_MS) return;

  sessionTouchCache.set(sessionId, now);
  if (sessionTouchCache.size > 2000) {
    const cutoff = now - SESSION_TOUCH_INTERVAL_MS * 2;
    for (const [k, ts] of sessionTouchCache.entries()) {
      if (ts < cutoff) sessionTouchCache.delete(k);
    }
  }

  try {
    await ensureAccountActivityTable(prisma);
    const ip = normalizeIp(ipAddress);
    const device = parseDeviceLabel(userAgent);
    await prisma.$executeRaw`
      UPDATE account_activity_logs
      SET last_seen_at = NOW(),
          ip_address = CASE WHEN ${ip} <> 'unknown' THEN ${ip} ELSE ip_address END,
          device_label = CASE WHEN ${Boolean(userAgent)} THEN ${device} ELSE device_label END
      WHERE session_id = ${sessionId}
        AND event_type IN ('LOGIN_SUCCESS', 'LOGIN_GOOGLE')
        AND status = 'SUCCESS'
    `;
  } catch {
    // Non-blocking heartbeat
  }
}
