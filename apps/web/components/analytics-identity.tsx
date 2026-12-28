"use client";

import { useEffect } from "react";
import { authClient } from "@/lib/auth/client";
import { identifyAnalyticsUser } from "@/lib/analytics/client";

export function AnalyticsIdentity() {
  const { data: session, isPending } = authClient.useSession();
  const userId = session?.user.id ?? null;
  useEffect(() => {
    if (!isPending) identifyAnalyticsUser(userId ? { id: userId } : null);
  }, [isPending, userId]);
  return null;
}
