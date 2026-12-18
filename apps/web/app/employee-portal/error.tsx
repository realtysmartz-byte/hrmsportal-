"use client";

import { PortalErrorFallback } from "@/components/PortalErrorFallback";

export default function EmployeePortalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <PortalErrorFallback error={error} reset={reset} />;
}
