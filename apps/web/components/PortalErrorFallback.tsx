"use client";

import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";

const CHUNK_RELOAD_KEY = "rs_chunk_recovery_at";

function isChunkLoadError(error: unknown): boolean {
  const msg =
    error instanceof Error
      ? `${error.name} ${error.message}`
      : typeof error === "string"
        ? error
        : "";
  return /ChunkLoadError|Loading chunk|Failed to fetch dynamically imported module|Importing a module script failed|Unexpected token '<'/i.test(
    msg
  );
}

async function clearStaleCachesAndReload() {
  try {
    if (typeof caches !== "undefined") {
      const keys = await caches.keys();
      await Promise.allSettled(keys.map((k) => caches.delete(k)));
    }
  } catch {
    // ignore cache clear failures
  }
  try {
    if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.allSettled(regs.map((r) => r.update()));
    }
  } catch {
    // ignore sw update failures
  }
  window.location.reload();
}

export function PortalErrorFallback({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const [reloading, setReloading] = useState(false);

  useEffect(() => {
    console.error("[PortalErrorFallback]", error);

    if (isChunkLoadError(error)) {
      try {
        const lastAt = Number(sessionStorage.getItem(CHUNK_RELOAD_KEY) || "0");
        if (Date.now() - lastAt > 15_000) {
          sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
          setReloading(true);
          void clearStaleCachesAndReload();
        }
      } catch {
        setReloading(true);
        void clearStaleCachesAndReload();
      }
    }
  }, [error]);

  const handleReload = () => {
    setReloading(true);
    void clearStaleCachesAndReload();
  };

  return (
    <div className="min-h-[60dvh] w-full flex items-center justify-center p-4 bg-[var(--bg)] text-[var(--ink)]">
      <div className="w-full max-w-sm rounded-xl border border-[var(--line)] bg-[var(--card)] p-6 text-center shadow-sm space-y-4">
        <div className="mx-auto w-11 h-11 rounded-full bg-[var(--active)] text-[var(--accent)] flex items-center justify-center">
          <RefreshCw className={`w-5 h-5 ${reloading ? "animate-spin" : ""}`} />
        </div>
        <div className="space-y-1">
          <h2 className="text-[16px] font-bold text-[var(--ink)]">
            {reloading ? "Updating app..." : "Page needs a quick refresh"}
          </h2>
          <p className="text-[12px] text-[var(--muted)]">
            {reloading
              ? "Loading the latest version cleanly."
              : "Please refresh to continue."}
          </p>
        </div>
        <div className="flex items-center gap-2.5 pt-1">
          <button
            type="button"
            onClick={() => reset()}
            disabled={reloading}
            className="flex-1 h-10 rounded-[4px] border border-[var(--line)] bg-[var(--bg)] hover:bg-[var(--soft)] text-[13px] font-semibold text-[var(--ink)] cursor-pointer disabled:opacity-50"
          >
            Try Again
          </button>
          <button
            type="button"
            onClick={handleReload}
            disabled={reloading}
            className="flex-1 h-10 rounded-[4px] bg-[var(--accent)] hover:brightness-110 text-white text-[13px] font-semibold cursor-pointer disabled:opacity-50"
          >
            {reloading ? "Refreshing…" : "Refresh Page"}
          </button>
        </div>
      </div>
    </div>
  );
}
