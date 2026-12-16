"use client";

import { useEffect, useMemo } from "react";
import { useParams, useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { EmployeeForm } from "@/components/EmployeeForm";
import { trpc } from "@/lib/trpc";
import { canManageEmployees } from "@realty-smartz/shared";
import type { Role } from "@realty-smartz/shared";

export default function EditEmployeePage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const { data: session, status } = useSession();
  const role = (session?.user?.role ?? "EMPLOYEE") as Role;
  const allowed = canManageEmployees(role);
  const { data: byIdData, isLoading } = trpc.employee.byId.useQuery({
    id: params.id,
  });
  const emp = (byIdData as any)?.employee ?? (byIdData as any);

  useEffect(() => {
    if (status === "authenticated" && !allowed) {
      router.replace("/admin-portal/employees");
    }
  }, [status, allowed, router]);

  const initial = useMemo(() => {
    if (!emp) return undefined;
    return {
      employeeCode: emp.employeeCode,
      firstName: emp.firstName,
      lastName: emp.lastName,
      email: emp.email,
      phone: emp.phone ?? "",
      gender: emp.gender ?? "",
      emergencyContactName: emp.emergencyContactName ?? "",
      emergencyContactPhone: emp.emergencyContactPhone ?? "",
      bloodGroup: emp.bloodGroup ?? "",
      role: emp.role,
      companyName: emp.companyName ?? "Realty Smartz",
      designationId: emp.designationId ?? "",
      departmentId: emp.departmentId ?? "",
      managerId: emp.managerId ?? "",
      dateOfJoining: emp.dateOfJoining,
      dateOfBirth: emp.dateOfBirth,
      address: emp.address ?? "",
      profilePhotoUrl: emp.profilePhotoUrl ?? "",
      status: emp.status,
      statusEffectiveDate: emp.statusEffectiveDate,
      workLocationName: emp.workLocationName ?? "",
      workLocationLat: emp.workLocationLat != null ? String(emp.workLocationLat) : "",
      workLocationLng: emp.workLocationLng != null ? String(emp.workLocationLng) : "",
    };
  }, [emp]);

  if (status === "loading" || isLoading || !allowed) {
    return <p className="text-sm text-muted-foreground">Loading...</p>;
  }

  if (!emp) {
    return <p className="text-brand-maroon">Employee not found.</p>;
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6 overflow-hidden">
      <div>
        <h1 className="text-lg sm:text-xl font-semibold text-neutral-900">
          Edit Employee Profile
        </h1>
        <p className="mt-0.5 text-xs sm:text-sm text-neutral-500">
          Update details for {emp.firstName} {emp.lastName} ({emp.employeeCode})
        </p>
      </div>
      <EmployeeForm
        mode="edit"
        employeeId={emp.id}
        initial={initial}
      />
    </div>
  );
}
