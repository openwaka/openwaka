"use client";

import * as React from "react";

import type { sendJson } from "@/lib/api/real-client";
import { errorCopyKey } from "@/lib/error-copy";
import type { TranslationKey } from "@/lib/i18n";

/** A team chat app's connection, read once per team. `update` changes what a finished save changed and nothing else. */
export function useTeamConnection<T>(orgId: string | null, read: (orgId: string) => ReturnType<typeof sendJson>, parse: (body: unknown) => T | null) {
  const [loaded, setLoaded] = React.useState<{ orgId: string; connection?: T; error?: TranslationKey }>();
  const [attempt, setAttempt] = React.useState(0);

  React.useEffect(() => {
    if (!orgId) return;
    let cancelled = false;
    void read(orgId).then((result) => {
      if (cancelled) return;
      const connection = result.status === 200 ? parse(result.body) : null;
      setLoaded(connection
        ? { orgId, connection }
        : { orgId, error: errorCopyKey(result.status === 200 ? "invalid_response" : result.body.error ?? { status: result.status }) });
    });
    return () => { cancelled = true; };
  }, [orgId, attempt, read, parse]);

  // State read for another team (after a team switch) is not shown.
  const current = orgId && loaded?.orgId === orgId ? loaded : undefined;
  return {
    connection: current?.connection,
    loadError: current?.error,
    retry: () => {
      setLoaded(undefined);
      setAttempt((value) => value + 1);
    },
    update: (change: Partial<T>) => setLoaded((value) => value?.connection && { ...value, connection: { ...value.connection, ...change } }),
  };
}
