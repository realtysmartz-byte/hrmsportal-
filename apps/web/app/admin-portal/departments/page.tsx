"use client";

import { userFacingErrorMessage } from "@/lib/user-facing-error";
import { FormEvent, useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { Pencil, Plus, Trash2, Building2, Users, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { trpc } from "@/lib/trpc";
import { canManageOrg } from "@realty-smartz/shared";
import type { Role } from "@realty-smartz/shared";

export default function DepartmentsPage() {
  const router = useRouter();
  const { data: session, status } = useSession();
  const role = (session?.user?.role ?? "EMPLOYEE") as Role;
  const allowed = canManageOrg(role);

  const [name, setName] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [error, setError] = useState("");

  const utils = trpc.useUtils();
  const { data, isLoading } = trpc.department.list.useQuery(undefined, {
    enabled: status === "authenticated" && allowed,
  });

  useEffect(() => {
    if (status === "authenticated" && !allowed) {
      router.replace("/admin-portal/dashboard");
    }
  }, [status, allowed, router]);

  const createMutation = trpc.department.create.useMutation({
    onSuccess: () => {
      setName("");
      setError("");
      void utils.department.list.invalidate();
      void utils.employee.list.invalidate();
    },
    onError: (err) => setError(userFacingErrorMessage(err)),
  });

  const updateMutation = trpc.department.update.useMutation({
    onSuccess: () => {
      setEditingId(null);
      setError("");
      void utils.department.list.invalidate();
      void utils.employee.list.invalidate();
      void utils.employee.byId.invalidate();
      void utils.employee.profileHub.invalidate();
      void utils.target.invalidate();
    },
    onError: (err) => setError(userFacingErrorMessage(err)),
  });

  const deleteMutation = trpc.department.delete.useMutation({
    onSuccess: () => {
      setError("");
      void utils.department.list.invalidate();
      void utils.employee.list.invalidate();
    },
    onError: (err) => setError(userFacingErrorMessage(err)),
  });

  if (status === "loading" || !allowed) {
    return (
      <div className="flex h-48 items-center justify-center text-xs font-semibold text-neutral-400">
        Loading departments...
      </div>
    );
  }

  function onCreate(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    createMutation.mutate({ name: name.trim() });
  }

  return (
    <div className="space-y-6 max-w-[1600px] mx-auto">
      {/* 1. TOP HEADER (Dashboards V3 Style) */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-[26px] font-bold text-[var(--ink)] tracking-tight">
            Departments
          </h1>
          <p className="mt-0.5 text-xs sm:text-sm text-[var(--muted)]">
            Manage corporate divisions, functional teams, and organizational units
          </p>
        </div>

        <div className="flex items-center gap-1.5 rounded border border-[var(--line)] bg-[var(--field)] px-3 py-1.5 text-xs font-semibold text-[var(--muted)]">
          <Building2 className="h-4 w-4 text-[var(--accent)]" />
          <span>{data?.length ?? 0} Active Divisions</span>
        </div>
      </div>

      {/* 2. ADD DEPARTMENT CARD (Sleek Glass Bento Card) */}
      <div className="rounded border border-[var(--line)] bg-[var(--card)] p-4 sm:p-5 text-[var(--ink)]">
        <h2 className="text-xs font-semibold text-[var(--muted)] mb-3">
          Create New Department
        </h2>
        <form onSubmit={onCreate} className="flex flex-wrap items-center gap-3">
          <div className="min-w-0 sm:min-w-[200px] flex-1">
            <Input
              placeholder="e.g. Sales, Legal & Compliance, Technology"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <button
            type="submit"
            disabled={createMutation.isLoading || !name.trim()}
            className="btn-chamfer flex items-center gap-2 bg-[var(--accent)] px-5 h-11 text-xs font-semibold text-white hover:brightness-110 disabled:opacity-50 transition-all"
          >
            <Plus className="h-4 w-4" />
            {createMutation.isLoading ? "Adding..." : "Add Department"}
          </button>
        </form>

        {error && (
          <p className="mt-2 text-xs font-semibold text-rose-600">{error}</p>
        )}
      </div>

      {/* 3. DEPARTMENTS TABLE (Contained & Overflow-Hidden) */}
      <div className="rounded border border-[var(--line)] bg-[var(--card)] overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Department Name</TableHead>
              <TableHead>Assigned Staff</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && (
              <TableRow>
                <TableCell colSpan={3} className="text-center py-8 text-neutral-400">
                  Loading departments...
                </TableCell>
              </TableRow>
            )}

            {data?.map((dept) => (
              <TableRow key={dept.id} className="hover:bg-neutral-50/70 transition-colors">
                <TableCell>
                  {editingId === dept.id ? (
                    <div className="flex items-center gap-2 max-w-sm">
                      <Input
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        className="h-9"
                        autoFocus
                      />
                      <button
                        type="button"
                        disabled={updateMutation.isLoading || !editName.trim()}
                        onClick={() => {
                          if (!editName.trim() || updateMutation.isLoading) return;
                          setError("");
                          updateMutation.mutate({
                            id: dept.id,
                            name: editName.trim(),
                          });
                        }}
                        className="rounded-lg bg-emerald-600 p-2 text-white hover:bg-emerald-700 disabled:opacity-50"
                        title="Save changes"
                      >
                        <Check className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2.5">
                      <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-neutral-100 text-neutral-600">
                        <Building2 className="h-4 w-4" />
                      </div>
                      <span className="font-bold text-neutral-900">{dept.name}</span>
                    </div>
                  )}
                </TableCell>

                <TableCell>
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-neutral-100 px-2.5 py-0.5 text-xs font-semibold text-neutral-700 border border-neutral-200/60">
                    <Users className="h-3 w-3 text-neutral-400" />
                    {dept._count.employees} Employees
                  </span>
                </TableCell>

                <TableCell className="text-right">
                  <div className="inline-flex items-center gap-1.5">
                    {editingId === dept.id ? (
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="rounded-lg border border-neutral-200 px-2.5 py-1 text-xs font-semibold text-neutral-600 hover:bg-neutral-50"
                      >
                        Cancel
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setError("");
                            setEditingId(dept.id);
                            setEditName(dept.name);
                          }}
                          className="flex h-8 w-8 items-center justify-center rounded-xl border border-neutral-200/80 bg-white text-neutral-600 hover:bg-neutral-50 hover:text-neutral-900 transition-colors"
                          title="Edit department name"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (confirm(`Delete department "${dept.name}"?`)) {
                              deleteMutation.mutate({ id: dept.id });
                            }
                          }}
                          className="flex h-8 w-8 items-center justify-center rounded-xl border border-rose-200/60 bg-white text-rose-600 hover:bg-rose-50 transition-colors"
                          title="Delete department"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </TableCell>
              </TableRow>
            ))}
        </TableBody>
      </Table>
    </div>
    </div >
  );
}
