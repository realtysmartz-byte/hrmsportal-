"use client";

import { MutationCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SessionProvider } from "next-auth/react";
import { useEffect, useState } from "react";
import { getTRPCClient, trpc } from "@/lib/trpc";
import { toast } from "@/lib/toast";
import { userFacingErrorMessage } from "@/lib/user-facing-error";
import { Toaster } from "@/components/Toaster";
import { AccountStatusGuard } from "@/components/AccountStatusGuard";

const SILENT = new Set([
  "attendance.locationPing",
  "attendance.reportLocationDisabled",
  "attendance.savePushSubscription",
]);

const MESSAGES: Record<string, string> = {
  "attendance.checkIn": "Clocked in successfully",
  "attendance.checkOut": "Clocked out successfully",
  "companySettings.update": "Company settings saved",
  "department.create": "Department added",
  "department.update": "Department updated",
  "department.delete": "Department deleted",
  "designation.create": "Designation added",
  "designation.update": "Designation updated",
  "designation.delete": "Designation deleted",
  "emailSettings.sendTestEmail": "Test email sent",
  "employee.create": "Employee added",
  "employee.importExcel": "Employees imported from Excel",
  "attendance.importExcel": "Attendance imported from Excel",
  "employee.update": "Employee details saved",
  "employee.delete": "Employee deleted",
  "employee.updateMyPhoto": "Profile photo updated",
  "employee.uploadDocument": "Document uploaded",
  "employee.deleteDocument": "Document deleted",
  "googleSheets.syncDailyReport": "Synced to Google Sheets",
  "googleSheets.testConnection": "Google Sheets connected",
  "leave.adjustBalance": "Leave balance updated",
  "leave.apply": "Leave request submitted",
  "leave.cancel": "Leave request cancelled",
  "leave.createType": "Leave type added",
  "leave.updateType": "Leave type updated",
  "leave.deleteType": "Leave type deleted",
  "performance.activateCycle": "Cycle activated",
  "performance.closeCycle": "Cycle closed",
  "performance.createCycle": "Cycle created",
  "performance.createGoal": "Goal added",
  "performance.updateGoal": "Goal updated",
  "performance.deleteGoal": "Goal deleted",
  "performance.updateKeyResult": "Key result updated",
  "performance.submitSelfReview": "Self review submitted",
  "performance.submitManagerReview": "Manager review submitted",
  "recruitment.addNote": "Note added",
  "recruitment.createCandidate": "Candidate added",
  "recruitment.createJob": "Job opening created",
  "recruitment.updateJob": "Job opening updated",
  "recruitment.referCandidate": "Referral submitted",
  "recruitment.scheduleInterview": "Interview scheduled",
  "recruitment.updateStage": "Candidate stage updated",
};

function mutationPath(key: unknown): string {
  return (Array.isArray(key) ? key.flat(2) : [])
    .filter((k): k is string => typeof k === "string")
    .join(".");
}

function successMessage(path: string, variables: unknown): string {
  if (path === "leave.respond") {
    return (variables as { action?: string })?.action === "REJECT"
      ? "Leave rejected"
      : "Leave approved";
  }
  if (MESSAGES[path]) return MESSAGES[path];
  const name = path.split(".").pop() ?? "";
  if (/^(delete|remove)/i.test(name)) return "Deleted successfully";
  if (/^(create|add)/i.test(name)) return "Added successfully";
  if (/^update/i.test(name)) return "Updated successfully";
  return "Saved successfully";
}

function errorMessage(error: unknown): string {
  return userFacingErrorMessage(error);
}

export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 60_000,
            refetchOnWindowFocus: false,
            refetchOnReconnect: true,
          },
        },
        mutationCache: new MutationCache({
          onSuccess: (data: unknown, variables, _context, mutation) => {
            const path = mutationPath(mutation.options.mutationKey);
            if (SILENT.has(path)) return;

            if (path === "attendance.checkIn") {
              const punchData = data as {
                quote?: string;
                punchTiming?: "EARLY" | "ON_TIME" | "LATE";
              } | null;
              const quote = punchData?.quote;
              const timing = punchData?.punchTiming;
              const badge =
                timing === "EARLY"
                  ? "Early Bird"
                  : timing === "LATE"
                    ? "Keep Going"
                    : "On Time";

              toast("success", quote || "Clock in successfully", {
                title: "Clock in successfully",
                quote,
                badge,
                duration: 7000,
              });
              return;
            }

            toast("success", successMessage(path, variables));
          },
          onError: (error, _variables, _context, mutation) => {
            const path = mutationPath(mutation.options.mutationKey);
            if (SILENT.has(path)) return;
            toast("error", errorMessage(error));
          },
        }),
      })
  );
  const [trpcClient] = useState(() => getTRPCClient());

  useEffect(() => {
    if (typeof window === "undefined") return;
    const isChunkMsg = (msg: string) =>
      /ChunkLoadError|Loading chunk|Failed to fetch dynamically imported module|Importing a module script failed/i.test(
        msg
      );
    const recoverOnce = () => {
      try {
        const last = Number(sessionStorage.getItem("rs_chunk_recovery_at") || "0");
        if (Date.now() - last <= 15_000) return;
        sessionStorage.setItem("rs_chunk_recovery_at", String(Date.now()));
      } catch {
        // ignore
      }
      if (typeof caches !== "undefined") {
        void caches
          .keys()
          .then((keys) => Promise.allSettled(keys.map((k) => caches.delete(k))))
          .finally(() => window.location.reload());
      } else {
        window.location.reload();
      }
    };

    const onWinError = (ev: ErrorEvent) => {
      const msg = `${ev.message || ""} ${ev.error?.name || ""} ${ev.error?.message || ""}`;
      if (isChunkMsg(msg)) recoverOnce();
    };
    const onRejection = (ev: PromiseRejectionEvent) => {
      const reason = ev.reason;
      const msg =
        reason instanceof Error
          ? `${reason.name} ${reason.message}`
          : typeof reason === "string"
            ? reason
            : "";
      if (isChunkMsg(msg)) recoverOnce();
    };

    window.addEventListener("error", onWinError);
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      window.removeEventListener("error", onWinError);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, []);

  return (
      <SessionProvider refetchOnWindowFocus={false} refetchInterval={15 * 60} refetchWhenOffline={false}>
        <AccountStatusGuard />
        <trpc.Provider client={trpcClient} queryClient={queryClient}>
          <QueryClientProvider client={queryClient}>
            {children}
            <Toaster />
          </QueryClientProvider>
        </trpc.Provider>
      </SessionProvider>
      );
}
