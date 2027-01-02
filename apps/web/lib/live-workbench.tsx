"use client";

import { isRunStatus } from "@waka/db/turn-outcome";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";

import {
  deliverableCatalogIds,
  parseChannelViews,
  type ChannelView,
} from "@/lib/channel-view";
import type { CreditPricing } from "@/lib/aisa-price";
import { MIN_INTERVAL_MINUTES, mapApiReminderToDemo } from "@/lib/api/reminder-view-model";
import {
  createOrgReminder,
  deleteOrgReminder,
  fetchOrgChannels,
  fetchOrgReminders,
  runOrgReminder,
  updateOrgReminder,
} from "@/lib/api/real-client";
import { isOrgAdminRole } from "@/lib/api/org-role";
import { useInvalidateReminder } from "@/lib/org-data";
import {
  DemoContext,
  type ActionResult,
  type DemoState,
  type ReminderDraft,
  type ReminderWriteResult,
} from "@/lib/state";

const EMPTY_STATE: DemoState = {
  reminders: [],
  reminderTargets: ["web"],
  aisaEnabled: false,
  aisaTurnLimitMicros: null,
  minIntervalMinutes: MIN_INTERVAL_MINUTES,
  remindersHasMore: false,
};

type JsonBody = Record<string, unknown> & { items?: unknown[] };

function errorCode(body: JsonBody, status: number) {
  return typeof body.error === "string" ? body.error : `HTTP ${status}`;
}

/** The new reminder's id from a write response. */
function writtenReminder(body: JsonBody): ReminderWriteResult {
  const reminder = body.reminder && typeof body.reminder === "object" ? (body.reminder as { id?: unknown }) : null;
  return { id: typeof reminder?.id === "string" ? reminder.id : null };
}

/**
 * Populate the workbench from the organization API. Keep empty lists empty without reading localStorage.
 */
export function LiveWorkbenchProvider({
  orgId,
  role,
  loading,
  unifiedGoals = false,
  children,
}: {
  orgId: string | null;
  role: string | null;
  loading: boolean;
  unifiedGoals?: boolean;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const canManageOrg = isOrgAdminRole(role);
  const [state, setState] = useState<DemoState>(EMPTY_STATE);
  const [channelViews, setChannelViews] = useState<ChannelView[]>([]);
  const [channelsReady, setChannelsReady] = useState(false);
  const [channelsStaleAt, setChannelsStaleAt] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [tasksVersion, setTasksVersion] = useState(0);
  /** Show skeletons until the first full load succeeds, avoiding premature empty states and zero counts. */
  const [loaded, setLoaded] = useState(false);
  const stateRef = useRef(state);
  const chain = useRef(Promise.resolve());
  const reloadGen = useRef(0);
  const channelsReadyRef = useRef(false);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const applyChannelPayload = useCallback((body: JsonBody) => {
    channelsReadyRef.current = true;
    setChannelViews(parseChannelViews(body));
    setChannelsReady(true);
    setChannelsStaleAt(null);
  }, []);

  const reload = useCallback(async () => {
    if (!orgId) return;
    const gen = ++reloadGen.current;
    const [reminders, channels] = await Promise.all([fetchOrgReminders(orgId), fetchOrgChannels(orgId)]);
    if (gen !== reloadGen.current) return;
    // Every failure must end in syncError, which the pages show with Retry; otherwise the first load stays on
    // skeletons. sendJson reads a body that is not JSON (a proxy's page) as {}: a 200 without its list fails too,
    // instead of showing an empty workbench.
    const remindersOk = reminders.status === 200 && Array.isArray(reminders.body.items);
    const channelsOk = channels.status === 200 && Array.isArray(channels.body.channels);
    if (!remindersOk || !channelsOk) {
      if (!channelsOk && channelsReadyRef.current) {
        setChannelsStaleAt(new Date().toISOString());
      }
      const failed = remindersOk ? channels : reminders;
      setSyncError(errorCode(failed.body, failed.status));
      return;
    }
    applyChannelPayload(channels.body);
    const reminderItems = Array.isArray(reminders.body.items)
      ? (reminders.body.items as Parameters<typeof mapApiReminderToDemo>[0][]).map(mapApiReminderToDemo)
      : [];
    const targets = Array.isArray(reminders.body.targets) ? (reminders.body.targets as Array<{ platform?: unknown }>) : [];
    const reminderTargets = (["web", "whatsapp", "telegram", "imessage"] as const).filter((platform) =>
      platform === "web" || targets.some((target) => target.platform === platform),
    );
    const rawMinInterval = reminders.body.minIntervalMinutes;
    const minIntervalMinutes =
      typeof rawMinInterval === "number" && Number.isInteger(rawMinInterval) && rawMinInterval >= MIN_INTERVAL_MINUTES
        ? rawMinInterval
        : MIN_INTERVAL_MINUTES;
    setState((prev) => ({
      ...prev,
      reminders: reminderItems,
      reminderTargets,
      aisaEnabled: reminders.body.aisaEnabled === true,
      aisaTurnLimitMicros: typeof reminders.body.aisaTurnLimitMicros === "number" ? reminders.body.aisaTurnLimitMicros : null,
      aisaPricing: (reminders.body.aisaPricing as CreditPricing | undefined) ?? null,
      minIntervalMinutes,
      remindersHasMore: reminders.body.hasMore === true,
    }));
    setSyncError(null);
    setLoaded(true);
  }, [applyChannelPayload, orgId]);

  const refreshChannels = useCallback(async () => {
    if (!orgId) return;
    try {
      const channels = await fetchOrgChannels(orgId);
      if (channels.status !== 200) {
        if (channelsReadyRef.current) setChannelsStaleAt(new Date().toISOString());
        return;
      }
      applyChannelPayload(channels.body);
    } catch {
      if (channelsReadyRef.current) setChannelsStaleAt(new Date().toISOString());
    }
  }, [applyChannelPayload, orgId]);

  // Only these pages read the tasks and channels: they are first read when one of them opens, and polled while it is open.
  // Setup reads them for the targets of its first task. Unified Goals also lists recurring tasks alongside goals.
  const usesWorkbenchData =
    pathname === "/chat" || pathname === "/setup" || pathname.startsWith("/channels") || pathname.startsWith("/reminders") || (unifiedGoals && pathname === "/goals");
  const loadedRef = useRef(false);
  useEffect(() => {
    loadedRef.current = loaded;
  }, [loaded]);
  useEffect(() => {
    if (!orgId || !usesWorkbenchData || loadedRef.current) return;
    let cancelled = false;
    void (async () => {
      await Promise.resolve();
      if (cancelled) return;
      await reload();
    })();
    return () => {
      cancelled = true;
    };
  }, [orgId, reload, usesWorkbenchData]);

  // On return to Scheduled tasks (or Unified Goals), refresh tasks and channels in the background while displaying cached data.
  const showsReminders = pathname.startsWith("/reminders") || (unifiedGoals && pathname === "/goals");
  useEffect(() => {
    if (!orgId || !showsReminders || !loadedRef.current) return;
    void reload();
  }, [orgId, pathname, reload, showsReminders]);

  useEffect(() => {
    if (!orgId || !usesWorkbenchData) return;
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      void refreshChannels();
    };
    const timer = window.setInterval(refresh, 15_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [orgId, refreshChannels, usesWorkbenchData]);

  const invalidateReminder = useInvalidateReminder();

  /**
   * Serialize writes and refetch after each success or failure to reconcile optimistic updates with the server.
   * Return the write result to the caller for its toast. Reserve syncError for read failures.
   */
  const sync = useCallback(
    (work: () => Promise<void>): Promise<ActionResult> => {
      if (!orgId) return Promise.resolve({ ok: false, error: "organization not ready" });
      const result = chain.current.then(work).then(
        (): ActionResult => ({ ok: true }),
        (error: unknown): ActionResult => ({
          ok: false,
          error: error instanceof Error && error.message ? error.message : "sync failed",
        }),
      );
      chain.current = result
        .then(() => reload())
        .catch((error: unknown) => {
          setSyncError(error instanceof Error && error.message ? error.message : "sync failed");
        });
      return result;
    },
    [orgId, reload],
  );

  /** Use the same queue as sync. Return the new task ID to the form on success or the error code on failure. */
  const syncWrite = (work: () => Promise<ReminderWriteResult>) =>
    new Promise<ReminderWriteResult>((resolve) => {
      void sync(async () => {
        resolve(await work());
      }).then((result) => {
        if (!result.ok) resolve({ error: result.error });
      });
    });

  /** Return server write errors such as interval_too_short to the form so it stays open and explains the failure. */
  const addReminder = (draft: ReminderDraft) =>
    syncWrite(async () => {
      const res = await createOrgReminder(orgId!, draft);
      if (res.status !== 201 && res.status !== 200) return { error: errorCode(res.body, res.status) };
      return writtenReminder(res.body);
    });

  const updateReminder = (id: string, draft: ReminderDraft) =>
    syncWrite(async () => {
      const res = await updateOrgReminder(orgId!, id, draft);
      if (res.status !== 200) return { error: errorCode(res.body, res.status) };
      void invalidateReminder(orgId!, id);
      return writtenReminder(res.body);
    });

  const toggleReminderStatus = (id: string, targetStatus?: "active" | "paused"): Promise<ActionResult> => {
    const current = stateRef.current.reminders.find((reminder) => reminder.id === id);
    if (!current || current.status === "cancelled") return Promise.resolve({ ok: false, error: "not_found" });
    const status = targetStatus ?? (current.status === "active" ? "paused" : "active");
    setState((prev) => ({
      ...prev,
      reminders: prev.reminders.map((reminder) =>
        reminder.id === id ? { ...reminder, status, pausedFor: null } : reminder,
      ),
    }));
    return sync(async () => {
      const res = await updateOrgReminder(orgId!, id, { status });
      if (res.status !== 200) throw new Error(errorCode(res.body, res.status));
      void invalidateReminder(orgId!, id);
    });
  };

  // A stale checkbox may already refer to a delivered reminder. Wait for the locked result
  // before changing the row or offering Undo.
  const completeOnce = async (id: string, viaCancel: boolean): Promise<ActionResult> => {
    let alreadyCompleted = false;
    const result = await sync(async () => {
      const res = viaCancel ? await deleteOrgReminder(orgId!, id, true)
        : await updateOrgReminder(orgId!, id, { status: "paused" }, true);
      void invalidateReminder(orgId!, id);
      if (res.status !== 200) throw new Error(errorCode(res.body, res.status));
      alreadyCompleted = (res.body.reminder as { status?: string } | undefined)?.status === "completed";
    });
    return result.ok ? { ok: true, alreadyCompleted } : result;
  };

  const cancelReminder = (id: string): Promise<ActionResult> => {
    setState((prev) => ({
      ...prev,
      reminders: prev.reminders.map((reminder) =>
        reminder.id === id ? { ...reminder, status: "cancelled" } : reminder,
      ),
    }));
    return sync(async () => {
      const res = await deleteOrgReminder(orgId!, id);
      if (res.status !== 200) throw new Error(errorCode(res.body, res.status));
      void invalidateReminder(orgId!, id);
    });
  };

  const runReminderNow = async (id: string) => {
    // Older completed tasks may have a detail page without a list entry. Let the server decide in that case.
    const target = stateRef.current.reminders.find((reminder) => reminder.id === id);
    if ((target && target.status !== "active") || !orgId) {
      return { ok: false as const, error: "not_runnable" };
    }
    try {
      const res = await runOrgReminder(orgId, id);
      if (res.status !== 201 && res.status !== 200) {
        return { ok: false as const, error: errorCode(res.body, res.status) };
      }
      const { occurrenceId, status, reused } = res.body;
      if (typeof occurrenceId !== "string" || !isRunStatus(status) || typeof reused !== "boolean") {
        return { ok: false as const, error: "rejected" };
      }
      setTasksVersion((version) => version + 1);
      void reload().catch((error) => {
        setSyncError(error instanceof Error && error.message ? error.message : "sync failed");
      });
      return { ok: true as const, occurrenceId, status, reused };
    } catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : "rejected" };
    }
  };

  const connectedChannels = deliverableCatalogIds(channelViews);
  const providedState = state;

  return (
    <DemoContext.Provider
      value={{
        state: providedState,
        dataSource: loading || !orgId || !loaded ? "loading" : "live",
        canManageOrg,
        syncError,
        tasksVersion,
        connectedChannels,
        channelViews,
        channelsReady,
        channelsStaleAt,
        organizationId: orgId,
        reloadWorkbench: () => {
          void reload();
        },
        refreshChannels,
        addReminder,
        updateReminder,
        toggleReminderStatus,
        completeOnce,
        cancelReminder,
        runReminderNow,
        updateWebBot: () => {},
      }}
    >
      {children}
    </DemoContext.Provider>
  );
}
