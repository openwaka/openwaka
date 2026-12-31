"use client";

import { useEffect, useState } from "react";

import { fetchMeContext, type MeOrganization } from "@/lib/api/real-client";
import { authClient } from "@/lib/auth/client";

export type MeOrgState =
  | { state: "loading" }
  | { state: "ready"; userId: string; orgId: string; role: string | null; organizations: MeOrganization[]; canCreateTeam: boolean; setupRequired: boolean; goals: boolean; activity: boolean; unifiedGoals: boolean; pluginPreview: boolean }
  | { state: "unavailable"; reason: string };

function asOrganizations(value: unknown): MeOrganization[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as { id?: unknown; name?: unknown; role?: unknown; logo?: unknown; timeZone?: unknown };
    if (typeof row.id !== "string" || typeof row.name !== "string") return [];
    return [
      {
        id: row.id,
        name: row.name,
        role: typeof row.role === "string" && row.role ? row.role : "member",
        logo: typeof row.logo === "string" && row.logo ? row.logo : null,
        timeZone: typeof row.timeZone === "string" && row.timeZone ? row.timeZone : null,
      },
    ];
  });
}

/** A link sent by email or to a chat app names its team, because whoever opens it may have another team open. */
async function openLinkedTeam() {
  const url = new URL(window.location.href), organizationId = url.searchParams.get("org");
  if (!organizationId) return;
  const result = await authClient.organization.setActive({ organizationId }).catch(() => null);
  // Sign-in and a retry come back to this address. Someone who is not in that team stays in theirs, where the page cannot be found.
  if (!result || result.error?.status === 401) return;
  url.searchParams.delete("org");
  window.history.replaceState(window.history.state, "", url);
}

/**
 * Resolve the current team from the server session. Reload when refreshKey changes after a team switch or
 * creation.
 * Keep the previous result while refreshing so signed-in pages stay visible.
 */
export function useMeOrg(enabled: boolean, refreshKey = ""): MeOrgState {
  // The refreshKey each answer was fetched for, so a retry after a failure reads as loading until its answer arrives.
  const [answer, setAnswer] = useState<{ key: string; result: MeOrgState }>({ key: refreshKey, result: { state: "loading" } });
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const setResult = (result: MeOrgState) => setAnswer({ key: refreshKey, result });
    (async () => {
      try {
        await openLinkedTeam();
        const res = await fetchMeContext();
        if (cancelled) return;
        if (res.status === 401) setResult({ state: "unavailable", reason: "not signed in" });
        // sendJson returns status 0 instead of throwing when no response arrives: keep the reason the catch used to
        // give, "unreachable", rather than "HTTP 0".
        else if (res.status === 0) setResult({ state: "unavailable", reason: "unreachable" });
        else if (res.status !== 200) setResult({ state: "unavailable", reason: `HTTP ${res.status}` });
        // A 200 from /api/me/context always carries userId. Without it the body was not ours (a proxy's HTML page reads
        // as {}), and treating it as "no organization" would send a signed-in member to team creation.
        else if (typeof res.body.userId !== "string") setResult({ state: "unavailable", reason: "unreachable" });
        else if (!res.body.orgId) setResult({ state: "unavailable", reason: "no organization" });
        else {
          setResult({
            state: "ready",
            userId: res.body.userId ?? "",
            orgId: res.body.orgId,
            role: res.body.role ?? null,
            organizations: asOrganizations(res.body.organizations),
            canCreateTeam: res.body.canCreateTeam === true,
            setupRequired: res.body.setupRequired === true,
            goals: res.body.goals === true,
            activity: res.body.activity === true,
            unifiedGoals: res.body.unifiedGoals === true,
            pluginPreview: res.body.pluginPreview === true,
          });
        }
      } catch {
        if (!cancelled) setResult({ state: "unavailable", reason: "unreachable" });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled, refreshKey]);
  if (answer.result.state === "unavailable" && answer.key !== refreshKey) return { state: "loading" };
  return answer.result;
}
