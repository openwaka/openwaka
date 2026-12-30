"use client";

import { useRouter } from "next/navigation";
import { startTransition, useEffect } from "react";
import { scheduleLiveDataRefresh } from "@/lib/live-data-refresh";

/** Runs one visibility-aware `router.refresh()` per server render; unmounts cleanly on navigation or sign-out redirect. */
export function LiveDataRefreshClient({ waitMs, checkedAt }: { waitMs: number; checkedAt: number }) {
  const router = useRouter();

  useEffect(() => {
    return scheduleLiveDataRefresh(
      waitMs,
      () => {
        startTransition(() => {
          router.refresh();
        });
      },
      document,
      undefined,
      {
        get onLine() {
          return navigator.onLine;
        },
        addEventListener: (type, listener) => window.addEventListener(type, listener),
        removeEventListener: (type, listener) => window.removeEventListener(type, listener),
      },
    );
  }, [waitMs, checkedAt, router]);

  return null;
}
