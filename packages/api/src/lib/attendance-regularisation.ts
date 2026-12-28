import type { PrismaClient } from "@realty-smartz/db";
import { MONTHLY_REGULARISATION_LIMIT } from "@realty-smartz/shared";

let regTableReadyPromise: Promise<void> | null = null;

/**
 * Ensures `attendance_regularisations` exists idempotently so production deploys
 * never fail if migrations haven't been pushed separately.
 */
export async function ensureAttendanceRegularisationTable(
  prisma: PrismaClient
): Promise<void> {
  if (!regTableReadyPromise) {
    regTableReadyPromise = (async () => {
      try {
        await prisma.$executeRawUnsafe(`
          CREATE TABLE IF NOT EXISTS attendance_regularisations (
            id TEXT PRIMARY KEY,
            organization_id TEXT NOT NULL,
            employee_id TEXT NOT NULL,
            attendance_date TEXT NOT NULL,
            req_year INT NOT NULL,
            req_month INT NOT NULL,
            requested_status TEXT NOT NULL DEFAULT 'PRESENT',
            requested_check_in TEXT,
            requested_check_out TEXT,
            reason_category TEXT,
            remarks TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'PENDING',
            reviewed_by_id TEXT,
            reviewed_by_name TEXT,
            reviewer_note TEXT,
            reviewed_at TIMESTAMPTZ,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `);
        await prisma.$executeRawUnsafe(`
          CREATE INDEX IF NOT EXISTS idx_att_reg_emp_period
          ON attendance_regularisations (employee_id, req_year, req_month, created_at DESC)
        `);
        await prisma.$executeRawUnsafe(`
          CREATE INDEX IF NOT EXISTS idx_att_reg_org_status
          ON attendance_regularisations (organization_id, status, created_at DESC)
        `);
        await prisma.$executeRawUnsafe(`
          CREATE UNIQUE INDEX IF NOT EXISTS idx_att_reg_unique_active
          ON attendance_regularisations (employee_id, attendance_date)
          WHERE status IN ('PENDING', 'APPROVED')
        `);
      } catch (err) {
        regTableReadyPromise = null;
        throw err;
      }
    })();
  }
  return regTableReadyPromise;
}

export interface AttendanceRegularisationRow {
  id: string;
  organizationId: string;
  employeeId: string;
  attendanceDate: string;
  year: number;
  month: number;
  requestedStatus: "PRESENT" | "HALF_DAY";
  requestedCheckIn: string | null;
  requestedCheckOut: string | null;
  reasonCategory: string | null;
  remarks: string;
  status: "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED";
  reviewedById: string | null;
  reviewedByName: string | null;
  reviewerNote: string | null;
  reviewedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export function mapRegularisationRow(r: Record<string, unknown>): AttendanceRegularisationRow {
  return {
    id: String(r.id),
    organizationId: String(r.organization_id),
    employeeId: String(r.employee_id),
    attendanceDate: String(r.attendance_date),
    year: Number(r.req_year),
    month: Number(r.req_month),
    requestedStatus: r.requested_status === "HALF_DAY" ? "HALF_DAY" : "PRESENT",
    requestedCheckIn: r.requested_check_in ? String(r.requested_check_in) : null,
    requestedCheckOut: r.requested_check_out ? String(r.requested_check_out) : null,
    reasonCategory: r.reason_category ? String(r.reason_category) : null,
    remarks: String(r.remarks ?? ""),
    status: (String(r.status || "PENDING") as AttendanceRegularisationRow["status"]),
    reviewedById: r.reviewed_by_id ? String(r.reviewed_by_id) : null,
    reviewedByName: r.reviewed_by_name ? String(r.reviewed_by_name) : null,
    reviewerNote: r.reviewer_note ? String(r.reviewer_note) : null,
    reviewedAt: r.reviewed_at ? new Date(String(r.reviewed_at)) : null,
    createdAt: new Date(String(r.created_at)),
    updatedAt: new Date(String(r.updated_at)),
  };
}

/**
 * Counts active (PENDING + APPROVED) regularisation requests for a given employee & calendar month.
 */
export async function getMonthlyRegularisationQuota(
  prisma: PrismaClient,
  employeeId: string,
  year: number,
  month: number
): Promise<{
  limit: number;
  used: number;
  remaining: number;
  pendingCount: number;
  approvedCount: number;
}> {
  await ensureAttendanceRegularisationTable(prisma);
  const rows = await prisma.$queryRaw<Array<{ status: string; cnt: bigint | number }>>`
    SELECT status, COUNT(*)::int AS cnt
    FROM attendance_regularisations
    WHERE employee_id = ${employeeId}
      AND req_year = ${year}
      AND req_month = ${month}
      AND status IN ('PENDING', 'APPROVED')
    GROUP BY status
  `;

  let pendingCount = 0;
  let approvedCount = 0;
  for (const row of rows) {
    const cnt = Number(row.cnt || 0);
    if (row.status === "PENDING") pendingCount = cnt;
    if (row.status === "APPROVED") approvedCount = cnt;
  }

  const used = pendingCount + approvedCount;
  const remaining = Math.max(0, MONTHLY_REGULARISATION_LIMIT - used);

  return {
    limit: MONTHLY_REGULARISATION_LIMIT,
    used,
    remaining,
    pendingCount,
    approvedCount,
  };
}

/**
 * Converts an IST YYYY-MM-DD + HH:MM time string into a UTC Date object.
 */
export function parseISTDateTime(dateStr: string, timeHHMM: string): Date {
  const [y, m, d] = dateStr.split("-").map(Number);
  const [hh, mm] = timeHHMM.split(":").map(Number);
  return new Date(Date.UTC(y, m - 1, d, (hh ?? 0) - 5, (mm ?? 0) - 30, 0, 0));
}
