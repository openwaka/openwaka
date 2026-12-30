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
    );
  }, [waitMs, checkedAt, router]);

  return null;
}
