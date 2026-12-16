import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@realty-smartz/db";
import { getTenantFromHost, invalidateTenantCache } from "@/lib/tenant";

export const dynamic = "force-dynamic";

// Device/IP In-Memory Cooldown Store (isolated per deviceId so office Wi-Fi never locks coworkers)
type LockoutRecord = {
  failedAttempts: number;
  lockedUntil: number; // timestamp in ms
};

const companyCodeLockTable = new Map<string, LockoutRecord>();
const WORKSPACE_COOLDOWN_MS = 60 * 1000; // 60 seconds cooldown (prevents annoying 5-min lockouts)

// Periodic cleanup of expired entries (every 60s)
if (typeof setInterval !== "undefined") {
  setInterval(() => {
    const now = Date.now();
    for (const [key, record] of companyCodeLockTable.entries()) {
      if (now > record.lockedUntil && record.lockedUntil > 0) {
        companyCodeLockTable.delete(key);
      }
    }
  }, 60_000).unref?.();
}

function getClientIdentifier(req: NextRequest): { key: string; hasDeviceId: boolean } {
  const forwarded = req.headers.get("x-forwarded-for");
  const ip = forwarded ? forwarded.split(",")[0].trim() : req.headers.get("x-real-ip") || "127.0.0.1";
  const deviceId = (req.headers.get("x-device-id") || req.nextUrl.searchParams.get("deviceId") || "").trim();
  return deviceId
    ? { key: `${ip}:${deviceId}`, hasDeviceId: true }
    : { key: ip, hasDeviceId: false };
}

export async function GET(req: NextRequest) {
  try {
    const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
    const orgParam = req.nextUrl.searchParams.get("org");
    const isFresh = req.nextUrl.searchParams.get("fresh") === "1";
    const isAutoLookup = req.nextUrl.searchParams.get("auto") === "1";

    if (isFresh) {
      invalidateTenantCache(orgParam || undefined);
    }

    // 1. If user is verifying a specific company workspace code
    if (orgParam && orgParam.trim()) {
      const cleanSlug = orgParam.toLowerCase().trim();
      const { key: clientKey, hasDeviceId } = getClientIdentifier(req);
      const maxAttempts = hasDeviceId ? 10 : 30;
      const now = Date.now();

      // Check if this device/IP is currently in cooldown
      const lockRecord = companyCodeLockTable.get(clientKey);
      if (lockRecord && lockRecord.lockedUntil > now && !isAutoLookup) {
        const remainingSeconds = Math.ceil((lockRecord.lockedUntil - now) / 1000);
        return NextResponse.json(
          {
            error: `Too many invalid workspace attempts. Please wait ${remainingSeconds} seconds and try again.`,
            retryAfterSeconds: remainingSeconds,
            locked: true,
          },
          {
            status: 429,
            headers: {
              "Retry-After": String(remainingSeconds),
            },
          }
        );
      }

      // Query database for this company slug
      const org = await prisma.organization.findUnique({
        where: { slug: cleanSlug },
        select: {
          id: true,
          name: true,
          slug: true,
          customDomain: true,
          logoUrl: true,
          brandColor: true,
          supportEmail: true,
          loginHeading: true,
          loginSubheading: true,
          loginBannerUrl: true,
          tagline: true,
          testimonialQuote: true,
          testimonialAuthor: true,
        },
      });

      // If company code is INVALID / NOT FOUND
      if (!org) {
        if (isAutoLookup) {
          return NextResponse.json(
            { error: `Saved company code "${orgParam}" not found.`, notFound: true },
            { status: 404 }
          );
        }

        const currentFailed =
          ((lockRecord && lockRecord.lockedUntil <= now) ? 0 : lockRecord?.failedAttempts || 0) + 1;

        if (currentFailed >= maxAttempts) {
          const lockedUntil = now + WORKSPACE_COOLDOWN_MS;
          companyCodeLockTable.set(clientKey, { failedAttempts: currentFailed, lockedUntil });
          return NextResponse.json(
            {
              error: "Too many invalid workspace attempts. Please wait 60 seconds and try again.",
              retryAfterSeconds: Math.ceil(WORKSPACE_COOLDOWN_MS / 1000),
              locked: true,
            },
            {
              status: 429,
              headers: {
                "Retry-After": String(Math.ceil(WORKSPACE_COOLDOWN_MS / 1000)),
              },
            }
          );
        } else {
          companyCodeLockTable.set(clientKey, { failedAttempts: currentFailed, lockedUntil: 0 });
          const attemptsLeft = maxAttempts - currentFailed;
          return NextResponse.json(
            {
              error: `Company code "${orgParam}" not found. Please verify with HR.`,
              attemptsLeft,
              notFound: true,
            },
            {
              status: 404,
            }
          );
        }
      }

      // If company code is VALID: clear failed attempts and return organization details (HTTP 200)
      companyCodeLockTable.delete(clientKey);

      return NextResponse.json({
        id: org.id,
        name: org.name,
        slug: org.slug,
        customDomain: org.customDomain,
        logoUrl: org.logoUrl,
        brandColor: org.brandColor || "#7c3aed",
        supportEmail: org.supportEmail,
        loginHeading: org.loginHeading,
        loginSubheading: org.loginSubheading,
        loginBannerUrl: org.loginBannerUrl,
        tagline: org.tagline,
        testimonialQuote: org.testimonialQuote,
        testimonialAuthor: org.testimonialAuthor,
      });
    }

    // 2. Fallback: Hostname-based tenant resolution (when no explicit code query is passed)
    const tenant = await getTenantFromHost(host, null);
    return NextResponse.json({
      id: tenant.id,
      name: tenant.name,
      slug: tenant.slug,
      customDomain: tenant.customDomain,
      logoUrl: tenant.logoUrl,
      brandColor: tenant.brandColor,
      supportEmail: tenant.supportEmail,
      loginHeading: tenant.loginHeading,
      loginSubheading: tenant.loginSubheading,
      loginBannerUrl: tenant.loginBannerUrl,
      tagline: tenant.tagline,
      testimonialQuote: tenant.testimonialQuote,
      testimonialAuthor: tenant.testimonialAuthor,
    });
  } catch (error) {
    console.error("[api/tenant] Failed to resolve tenant:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}
