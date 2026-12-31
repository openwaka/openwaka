"use client";

import * as React from "react";
import useSWR, { SWRConfig, useSWRConfig, type SWRConfiguration } from "swr";

import type { ActivitySource } from "@/lib/activity";
import {
  docRequestUrl,
  fetchActivityHistory,
  fetchActivityRequests,
  fetchBrowserSignIns,
  fetchDevices,
  fetchDocRequest,
  fetchEventDestinations,
  fetchEventHandlers,
  fetchOrgActivity,
  fetchOrgBilling,
  fetchOrgBillingBalance,
  fetchOrgBillingUsage,
  fetchOrgGoal,
  fetchOrgGoals,
  fetchOrgJobs,
  fetchOrgMembers,
  fetchOrgReminder,
  fetchReminderRoom, fetchTaskApprovals,
  reminderDetailUrl,
  reminderRoomUrl,
  fetchOrgSetup,
  fetchMySkillSubmissions,
  fetchOrgSkill,
  fetchOrgSkillCommands,
  fetchSkillSubmission,
  fetchSkillSubmissions,
  fetchOrgSkills,
} from "@/lib/api/real-client";
import type { UsageRange } from "@/lib/billing-model";
import { placeJob } from "@/lib/conversations";
import type { DocRequestNames, DocRequestState } from "@waka/protocol/doc-access-copy";
import { fetchMembers, type MembersData } from "@/lib/members-data";
import type { Job, JobList } from "@waka/protocol/api";
import type { DocAccessRequest } from "@waka/protocol/web-chat";

/**
 * Client-side SWR cache for workbench pages. Show the last data immediately while refreshing it in the background.
 * OrgDataScope clears the cache when the account or team changes. Signing out unmounts the shell and discards it.
 * Keys also include orgId.
 * Each resource has a key (usually the API URL) and a load function that returns the body on 200 and throws
 * LoadError otherwise.
 * Hover prefetch and page mount share the same in-flight request (see shared).
 */

export class LoadError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

/** Reason for the sync error banner: API error code, HTTP status or the original network error text. */
export function loadErrorText(error: Error): string {
  if (error instanceof LoadError) return error.code;
  return error.message || "request_failed";
}

export type OrgResource<T = Record<string, unknown>> = { key: string; load: () => Promise<T> };

type JsonResponse = { status: number; body: Record<string, unknown> | null };

function api(key: string, read: () => Promise<JsonResponse>): OrgResource {
  return {
    key,
    load: async () => {
      const res = await read();
      const body = res.body && typeof res.body === "object" ? res.body : {};
      if (res.status !== 200) throw new LoadError(res.status, typeof body.error === "string" ? body.error : `HTTP ${res.status}`);
      return body;
    },
  };
}

const base = (orgId: string) => `/api/orgs/${orgId}`;

/** Read endpoints for each page, keyed by their API URLs. */
export const orgResources = {
  billing: (orgId: string) => api(`${base(orgId)}/billing`, () => fetchOrgBilling(orgId)),
  billingUsage: (orgId: string, range: UsageRange, admin: boolean) =>
    api(`${base(orgId)}/billing/usage?range=${range}#${admin ? "team" : "self"}`, () => fetchOrgBillingUsage(orgId, range)),
  /** The member's own usage, for their profile. */
  ownUsage: (orgId: string, range: UsageRange) =>
    api(`${base(orgId)}/billing/usage?range=${range}&scope=self`, () => fetchOrgBillingUsage(orgId, range, true)),
  /** The account menu's balance. */
  billingBalance: (orgId: string) => api(`${base(orgId)}/billing?view=balance`, () => fetchOrgBillingBalance(orgId)),
  /** The member's setup progress, for the sidebar's setup card. */
  setup: (orgId: string) => api(`${base(orgId)}/setup`, () => fetchOrgSetup(orgId)),
  /** The websites the member stays signed in to, for their profile. */
  browserSignIns: (orgId: string) => api(`${base(orgId)}/browser-sign-ins`, () => fetchBrowserSignIns(orgId)),
  /** Where the signed-in person is signed in, in any team. */
  devices: api("/api/me/devices", fetchDevices),
  activity: (orgId: string) => api(`${base(orgId)}/activity`, async () => {
    const reply = await fetchOrgActivity(orgId);
    // Counted in the menu of every page, like the goals below.
    return reply.status === 200 && !reply.body.waiting ? { status: 0, body: { error: "NETWORK_ERROR" } } : reply;
  }),
  activityHistory: (orgId: string, source: ActivitySource | null, before: string | null) =>
    api(`${base(orgId)}/activity/history?source=${source ?? ""}&before=${before ?? ""}`, async () => {
      const reply = await fetchActivityHistory(orgId, source, before);
      return reply.status === 200 && !reply.body.items ? { status: 0, body: { error: "NETWORK_ERROR" } } : reply;
    }),
  activityRequests: (orgId: string) =>
    api(`${base(orgId)}/activity/requests`, async () => {
      const reply = await fetchActivityRequests(orgId);
      return reply.status === 200 && (!Array.isArray(reply.body.received) || !Array.isArray(reply.body.sent))
        ? { status: 0, body: { error: "NETWORK_ERROR" } }
        : reply;
    }),
  eventHandlers: (orgId: string) => api(`${base(orgId)}/event-triggers`, () => fetchEventHandlers(orgId)),
  eventTeams: (orgId: string) => api(`${base(orgId)}/event-triggers?view=teams`, () => fetchEventDestinations(orgId, "teams")),
  eventDestinations: (orgId: string) => api(`${base(orgId)}/event-triggers?view=destinations`, () => fetchEventDestinations(orgId)),
  goals: (orgId: string) => api(`${base(orgId)}/goals`, async () => {
    const reply = await fetchOrgGoals(orgId);
    // The menu of every page counts these. A reply that was cut off has no list, so it is a failed read.
    return reply.status === 200 && !reply.body.goals ? { status: 0, body: { error: "NETWORK_ERROR" } } : reply;
  }),
  /** The member's jobs, or with `archived` the conversations they archived. */
  jobs: (orgId: string, archived = false) => api(`${base(orgId)}/jobs${archived ? "?archived=1" : ""}`, async () => {
    const reply = await fetchOrgJobs(orgId, archived);
    return reply.status === 200 && !(Array.isArray(reply.body.mine) && Array.isArray(reply.body.team)) ? { status: 0, body: { error: "NETWORK_ERROR" } } : reply;
  }) as OrgResource<unknown> as OrgResource<JobList>,
  /** The goals others have in Slack channels the member can open. */
  channelGoals: (orgId: string) => api(`${base(orgId)}/goals?scope=channels`, () => fetchOrgGoals(orgId, "channels")),
  /** The team's goals. Admins only. */
  teamGoals: (orgId: string) => api(`${base(orgId)}/goals?scope=team`, () => fetchOrgGoals(orgId, "team")),
  goal: (orgId: string, goalId: string) => api(`${base(orgId)}/goals/${goalId}`, () => fetchOrgGoal(orgId, goalId)),
  members: (orgId: string) => api(`${base(orgId)}/members`, () => fetchOrgMembers(orgId)),
  reminder: (orgId: string, reminderId: string, runId?: string | null) => api(reminderDetailUrl(orgId, reminderId, runId), () => fetchOrgReminder(orgId, reminderId, runId)),
  /** What a task's runs may do without asking. */
  taskApprovals: (orgId: string, reminderId: string) => api(`${base(orgId)}/reminders/${reminderId}/approvals`, () => fetchTaskApprovals(orgId, reminderId)),
  reminderRoom: (orgId: string, reminderId: string) => api(reminderRoomUrl(orgId, reminderId), () => fetchReminderRoom(orgId, reminderId)),
  skills: (orgId: string) => api(`${base(orgId)}/skills`, () => fetchOrgSkills(orgId)),
  /** The slash commands of web chat. */
  skillCommands: (orgId: string) => api(`${base(orgId)}/skill-commands`, () => fetchOrgSkillCommands(orgId)),
  /** Pending copies submitted by the current member. */
  mySkillSubmissions: (orgId: string) => api(`${base(orgId)}/skill-submissions/mine`, () => fetchMySkillSubmissions(orgId)),
  /** The entire review queue. Admins only. */
  skillSubmissions: (orgId: string) => api(`${base(orgId)}/skill-submissions`, () => fetchSkillSubmissions(orgId)),
  skillSubmission: (orgId: string, id: string) => api(`${base(orgId)}/skill-submissions/${encodeURIComponent(id)}`, () => fetchSkillSubmission(orgId, id)),
  skill: (orgId: string, name: string) => api(`${base(orgId)}/skills/${encodeURIComponent(name)}`, () => fetchOrgSkill(orgId, name)),
};

/** Members combines multiple Better Auth calls under its own key. Include the role because admins also fetch pending invitations. */
export function membersResource(orgId: string, isAdmin: boolean): OrgResource<MembersData> {
  return { key: `${base(orgId)}/members#${isAdmin ? "admin" : "member"}`, load: () => fetchMembers(orgId, isAdmin) };
}

/** A teammate's request to open a Doc. It belongs to the Doc's team, whichever team is open. */
export function docRequestResource(request: DocAccessRequest) {
  return api(docRequestUrl(request), () => fetchDocRequest(request)) as OrgResource<DocRequestNames & { state: DocRequestState }>;
}

type Loader = () => Promise<unknown>;

/**
 * Reuse in-flight requests for the same key across hover prefetch, page mounts and concurrent components.
 * Only a hover prefetch result can be reused after completion, once by a mounting page within ten seconds. Discard
 * other completed results.
 */
const PREFETCH_REUSE_MS = 10_000;
type Shared = { promise: Promise<unknown>; at: number; prefetch: boolean; done: boolean };
const inflight = new Map<string, Shared>();

/**
 * Increment on cache invalidation. A hover prefetch records this value at start and skips the cache write if the
 * value has changed.
 * This keeps stale responses from restoring old data, such as a deleted skill. Invalidating any key discards the
 * write; the page can refetch on mount.
 */
let invalidations = 0;
const bumpInvalidations = () => {
  invalidations += 1;
};

function shared(key: string, load: Loader, prefetch = false): Promise<unknown> {
  const hit = inflight.get(key);
  if (hit && (!hit.done || (hit.prefetch && Date.now() - hit.at < PREFETCH_REUSE_MS))) {
    // The page consumed the prefetched result. Later reads start a fresh request.
    if (!prefetch && hit.prefetch) inflight.delete(key);
    return hit.promise;
  }
  const entry: Shared = { promise: load(), at: Date.now(), prefetch, done: false };
  inflight.set(key, entry);
  entry.promise.then(
    () => {
      entry.done = true;
      if (!entry.prefetch && inflight.get(key) === entry) inflight.delete(key);
    },
    () => {
      if (inflight.get(key) === entry) inflight.delete(key);
    },
  );
  return entry.promise;
}

/** Serve cached data immediately and refresh in the background. Call reload after writes. */
export function useOrgResource<T>(resource: OrgResource<T> | null, options?: SWRConfiguration<T, Error>) {
  const key = resource?.key ?? null;
  // SWR calls the latest render's fetcher, so it can capture resource directly.
  const swr = useSWR<T, Error>(key, (k: string) => shared(k, resource!.load) as Promise<T>, options);
  const { mutate } = swr;
  const reload = React.useCallback(() => {
    if (key) inflight.delete(key);
    bumpInvalidations();
    return mutate();
  }, [key, mutate]);
  /** Change the cached answer at once. A read that began before is dropped. */
  const update = React.useCallback((next: (data: T | undefined) => T | undefined) => {
    if (key) inflight.delete(key);
    bumpInvalidations();
    return mutate(next, { revalidate: false });
  }, [key, mutate]);
  return { data: swr.data, error: swr.error, reload, update };
}

/** Puts a job where the server says it is now: in the list, among the archived ones or, with null, in neither. A read of them that began before is dropped. */
export function usePlaceJob() {
  const { cache, mutate } = useSWRConfig();
  return React.useCallback((orgId: string, id: string, job: Job | null) => {
    bumpInvalidations();
    for (const archived of [false, true]) {
      const { key } = orgResources.jobs(orgId, archived);
      inflight.delete(key);
      // One that is still being read for the first time has to be read again.
      void (cache.get(key)?.data ? mutate<JobList>(key, (list) => placeJob(list, id, job, archived), { revalidate: false }) : mutate(key));
    }
  }, [cache, mutate]);
}

/** Refetch only the exact key. */
function useRefreshOrgKey() {
  const { mutate } = useSWRConfig();
  return React.useCallback(
    (key: string, clear = false) => {
      inflight.delete(key);
      bumpInvalidations();
      return clear ? mutate(key, undefined, { revalidate: true }) : mutate(key);
    },
    [mutate],
  );
}

/** Drop cached reminder detail responses (base and `?run=` variants) after a write so reopening a modal fetches fresh state. */
export function useInvalidateReminder() {
  const { mutate } = useSWRConfig();
  return React.useCallback(
    (orgId: string, reminderId: string) => {
      const prefix = `${base(orgId)}/reminders/${reminderId}`;
      const matches = (key: unknown): key is string =>
        typeof key === "string" && (key === prefix || key.startsWith(`${prefix}?`));
      for (const key of inflight.keys()) {
        if (matches(key)) inflight.delete(key);
      }
      bumpInvalidations();
      return mutate(matches, undefined, { revalidate: true });
    },
    [mutate],
  );
}

/**
 * After a skill was saved or imported: reloads the skills list and, with `name`, that skill's page. Only those two keys are
 * refreshed, not the pages of the other skills. Call it as `invalidateSkills(orgId, name)`.
 */
export function useInvalidateSkills() {
  const refresh = useRefreshOrgKey();
  return React.useCallback(
    (orgId: string, name?: string, options?: { clearDetail: boolean }) =>
      Promise.all([
        refresh(orgResources.skills(orgId).key),
        // Without a mounted detail view, a normal refetch leaves the previous text in the cache.
        ...(name ? [refresh(orgResources.skill(orgId, name).key, options?.clearDetail)] : []),
      ]),
    [refresh],
  );
}

/** After an admin decided on a member's draft: the drafts still waiting, that draft, and the team's skills it may have changed. */
export function useInvalidateSkillSubmission() {
  const refresh = useRefreshOrgKey();
  const invalidateSkills = useInvalidateSkills();
  return React.useCallback(
    (orgId: string, submission: { id: string; name: string }) => Promise.all([
      refresh(orgResources.skillSubmission(orgId, submission.id).key), refresh(orgResources.skillSubmissions(orgId).key), invalidateSkills(orgId, submission.name),
    ]),
    [refresh, invalidateSkills],
  );
}

/** Skip prefetching recently fetched keys. Mounting the page already triggers a background refresh. */
const PREFETCH_FRESH_MS = 30_000;
const lastPrefetch = new Map<string, number>();

/**
 * Warm the page data on hover, focus or press. Link prefetch handles the route itself (see useWarmLink in
 * workbench-state.tsx).
 * The page reuses this request on mount.
 */
export function useWarmRoute(orgId: string | null, role: string | null) {
  const { mutate } = useSWRConfig();
  return React.useCallback(
    (href: string) => {
      for (const resource of orgResourcesForHref(href, orgId, role)) {
        const at = lastPrefetch.get(resource.key);
        if (at && Date.now() - at < PREFETCH_FRESH_MS) continue;
        lastPrefetch.set(resource.key, Date.now());
        const startedAt = invalidations;
        void shared(resource.key, resource.load, true).then(
          (data) => {
            if (invalidations === startedAt) void mutate(resource.key, data, { revalidate: false });
            else lastPrefetch.delete(resource.key);
          },
          () => lastPrefetch.delete(resource.key),
        );
      }
    },
    [mutate, orgId, role],
  );
}

/** Hover, keyboard focus and a touch press all signal navigation intent. */
export function warmHandlers(warm: (href: string) => void, href: string) {
  const run = () => warm(href);
  return { onMouseEnter: run, onFocus: run, onTouchStart: run };
}

/** Map the link's href to the page data to fetch on hover. */
function orgResourcesForHref(href: string, orgId: string | null, role: string | null): OrgResource<unknown>[] {
  if (!orgId) return [];
  const path = href.split(/[?#]/)[0];
  if (path === "/members") return [membersResource(orgId, role === "admin")];
  if (path === "/skills") return [orgResources.skills(orgId)];
  if (path === "/activity") return [orgResources.activity(orgId)];
  if (path === "/goals" || path === "/goals/new") return [orgResources.goals(orgId)];
  if (path === "/reminders") return [orgResources.eventHandlers(orgId)];
  const detail = path.match(/^\/(goals|reminders|skills)\/([^/]+)$/);
  if (detail) {
    const id = decodeURIComponent(detail[2]);
    if (detail[1] === "goals") return [orgResources.goal(orgId, id)];
    if (detail[1] === "reminders") return [orgResources.reminder(orgId, id)];
    return [orgResources.skill(orgId, id)];
  }
  return [];
}

/**
 * Wrap the workbench shell (sidebar and page). The account:team scope clears the cache when either changes.
 * Signing out to /login unmounts the shell, so the next mount starts with an empty cache.
 */
export function OrgDataScope({ scope, children }: { scope: string; children: React.ReactNode }) {
  const [cache] = React.useState(() => {
    inflight.clear();
    bumpInvalidations();
    lastPrefetch.clear();
    return new Map();
  });
  const [current, setCurrent] = React.useState(scope);
  if (current !== scope) {
    cache.clear();
    inflight.clear();
    bumpInvalidations();
    lastPrefetch.clear();
    setCurrent(scope);
  }
  const value = React.useMemo<SWRConfiguration>(
    () => ({
      provider: () => cache,
      // Show the sync failure banner with manual retry. Skip automatic retries and refetch on window focus.
      shouldRetryOnError: false,
      revalidateOnFocus: false,
    }),
    [cache],
  );
  return <SWRConfig value={value}>{children}</SWRConfig>;
}
