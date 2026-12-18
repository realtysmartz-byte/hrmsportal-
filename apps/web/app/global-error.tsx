"use client";

import { useEffect } from "react";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[GlobalError]", error);
    const msg = `${error?.name || ""} ${error?.message || ""}`;
    if (/ChunkLoadError|Loading chunk|Failed to fetch dynamically imported module|Unexpected token '<'/i.test(msg)) {
      try {
        const lastAt = Number(sessionStorage.getItem("rs_global_chunk_reload") || "0");
        if (Date.now() - lastAt > 15_000) {
          sessionStorage.setItem("rs_global_chunk_reload", String(Date.now()));
          window.location.reload();
        }
      } catch {
        window.location.reload();
      }
    }
  }, [error]);

  return (
    <html lang="en">
      <body className="m-0 bg-[#f6f7fb] text-[#111318] font-sans antialiased">
        <div className="min-h-dvh w-full flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-xl border border-[#e3e4e1] bg-white p-6 text-center shadow-sm space-y-4">
            <h2 className="text-base font-bold text-[#111318]">
              Page needs a quick refresh
            </h2>
            <p className="text-xs text-[#6b7078]">
              Please tap refresh below to load the latest update.
            </p>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => reset()}
                className="flex-1 h-10 rounded border border-[#e3e4e1] bg-[#f6f7fb] text-[#111318] text-xs font-semibold cursor-pointer"
              >
                Try Again
              </button>
              <button
                type="button"
                onClick={() => {
                  if (typeof caches !== "undefined") {
                    void caches
                      .keys()
                      .then((keys) => Promise.allSettled(keys.map((k) => caches.delete(k))))
                      .finally(() => window.location.reload());
                  } else {
                    window.location.reload();
                  }
                }}
                className="flex-1 h-10 rounded border-0 bg-[#2B2FD1] text-white text-xs font-semibold cursor-pointer"
              >
                Refresh Page
              </button>
            </div>
          </div>
        </div>
      </body>
    </html>
  );
}
