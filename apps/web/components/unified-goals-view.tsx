"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  Ellipsis,
  Pencil,
  Plus,
  TrendingUp,
  User,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "cn";

import { MemberTemplates } from "@/components/automation-templates";
import { eventRoot } from "@/components/event-form-fields";
import { GoalHandoverDialog, GoalPeopleDialog } from "@/components/goal-dialogs";
import { goalEnded } from "@/components/goal-parts";
import { GoalSideChat, TaskSideChat } from "@/components/goal-side-chat";
import { useSideChatSplit } from "@/components/side-chat-shell";
import { useNow } from "@/hooks/use-now";
import { EmptyState } from "@/components/empty-state";
import { PageLoadError, SearchInput } from "@/components/page-header";
import { PersonAvatar } from "@/components/person-avatar";
import { ReminderFormDialog, type ReminderFormMode } from "@/components/reminder-form-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { GoalDetailModal, RecurringTaskModal } from "@/components/unified-goal-modals";
import {
  ActiveWakaIcon,
  GoalCapModalLoader,
  GoalVisibilityDialog,
  useWatchGoalShare,
  type PendingShare,
  formatGoalSource,
  formatVisibilityLabel,
  useEventTriggerLabel,
  useScheduleSummary,
  useTeamBalanceState,
  useWaitingText,
} from "@/components/unified-goal-shared";
import { GoalListSkeleton } from "@/components/workbench-loading";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { useChannelGoals, useGoals } from "@/hooks/use-goals";
import { useMemberTimeZone } from "@/hooks/use-member-time-zone";
import { isOrgAdminRole } from "@/lib/api/org-role";
import { mapApiReminderToDemo } from "@/lib/api/reminder-view-model";
import { changeOrgGoal } from "@/lib/api/real-client";
import { authClient } from "@/lib/auth/client";
import type { AutomationTemplate } from "@/lib/automation-templates";
import { errorCopyKey, loadReasonKey } from "@/lib/error-copy";
import { eventItems, type EventItem } from "@/lib/event-view-model";
import { dateLabel, plain, soon } from "@/lib/goal-days";
import { isGoalConversation } from "@/lib/goal-draft";
import type { GoalDetail, GoalSummary } from "@/lib/goals";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { loadErrorText, orgResources, useOrgResource } from "@/lib/org-data";
import { useDemo, type ReminderItem } from "@/lib/state";
import {
  buildUnifiedGoals,
  evaluateCheckboxClick,
  filterTeamGoals,
  isWebOriginatedGoal,
  taskDiscussion,
  taskSourceUrl,
  onceIsUpcoming,
  resolveModalReturnRowKeys,
  teamOwners,
  type CheckboxClickRecord,
  type UnifiedGoalItem,
  type UnifiedGoalStatus,
} from "@/lib/unified-goals";

const UNDO_TOAST_MS = 6_000;
const NEW_GOAL_HIGHLIGHT_MS = 2_400;

const HELP_CATEGORIES: { id: AutomationTemplate["category"]; labelKey: TranslationKey; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: "sales-growth", labelKey: "unifiedGoalsCatSales", icon: TrendingUp },
  { id: "team-ops", labelKey: "unifiedGoalsCatTeam", icon: Users },
  { id: "engineering", labelKey: "unifiedGoalsCatEngineering", icon: Code2 },
  { id: "personal", labelKey: "unifiedGoalsCatPersonal", icon: User },
];

export function UnifiedGoalsView() {
  return (
    <React.Suspense fallback={<GoalListSkeleton />}>
      <UnifiedGoalsContent />
    </React.Suspense>
  );
}

function UnifiedGoalsContent() {
  const { t, locale } = useLocale();
  const watchShare = useWatchGoalShare();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { orgId, role, billingEnabled } = useWorkbenchOrg();
  const { state, dataSource, syncError, reloadWorkbench, toggleReminderStatus, completeOnce } = useDemo();
  const { data: session } = authClient.useSession();
  const currentUserName = session?.user?.name ?? null;
  const isAdmin = isOrgAdminRole(role);

  const goalsQuery = useGoals();
  const channelGoalsQuery = useChannelGoals(true);
  const eventList = useOrgResource(orgId ? orgResources.eventHandlers(orgId) : null);
  const teamBalance = useTeamBalanceState();

  const activeTab = searchParams.get("tab") === "team" ? "team" : "mine";
  const openGoalId = searchParams.get("goal");
  const openTaskId = searchParams.get("task");
  const openRunId = searchParams.get("run");
  const openChatParam = searchParams.get("chat");
  const rawTalkParam = searchParams.get("talk");
  const linkedTalk = isGoalConversation(rawTalkParam) ? rawTalkParam : null;
  const webGoalsAllowed = goalsQuery.data?.webGoals !== false;
  const isNewGoalChat = openChatParam === "new" && webGoalsAllowed;
  const isDiscussion = openChatParam?.startsWith("discuss-");
  // A direct link can name a completed reminder beyond the list's history window.
  const discussionId = openChatParam?.match(/^discuss-([A-Za-z0-9_-]{1,64})$/)?.[1];
  const detail = useOrgResource(orgId && discussionId
    ? orgResources.reminder(orgId, discussionId, openTaskId === discussionId ? openRunId : null) : null);
  const detailRow = detail.data?.reminder;
  const candidate = React.useMemo(() => detailRow
    ? mapApiReminderToDemo(detailRow as Parameters<typeof mapApiReminderToDemo>[0])
    : state.reminders.find(item => item.id === discussionId), [detailRow, discussionId, state.reminders]);
  const discussion = isDiscussion && taskDiscussion(candidate) === openChatParam ? candidate : undefined;
  const openChatGoalId = openChatParam && openChatParam !== "new" && !isDiscussion ? openChatParam : null;
  const sideChatOpen = isNewGoalChat || Boolean(openChatGoalId || discussion);
  const focusWaiting = searchParams.get("focus") === "waiting";
  const newGoalHighlight = searchParams.get("new");
  const splitSideChat = useSideChatSplit();
  const splitChatOpen = sideChatOpen && splitSideChat;
  const [chatFocusNonce, setChatFocusNonce] = React.useState(0);
  // Newly created goal highlight (~2.4s, L8) and row-1 pinning while on the page.
  const [freshGoalHighlightId, setFreshGoalHighlightId] = React.useState<string | null>(null);
  const [pinnedNewGoalId, setPinnedNewGoalId] = React.useState<string | null>(null);
  const newGoalButtonRef = React.useRef<HTMLButtonElement | null>(null);

  // Track optimistic status overrides (ST5) so checkbox toggles take effect immediately.
  const [statusOverrides, setStatusOverrides] = React.useState<Record<string, UnifiedGoalStatus>>({});
  const [mineCompletedOpen, setMineCompletedOpen] = React.useState(false);
  const [teamCompletedOpen, setTeamCompletedOpen] = React.useState(false);
  const [teamQuery, setTeamQuery] = React.useState("");
  const [selectedOwnerIds, setSelectedOwnerIds] = React.useState<Set<string>>(() => new Set());
  const [ownerMenuOpen, setOwnerMenuOpen] = React.useState(false);
  const ownerMenuRef = React.useRef<HTMLDivElement | null>(null);

  // Sub-dialogs launched from row `···` menus or category rows.
  const [visibilityTarget, setVisibilityTarget] = React.useState<GoalSummary | null>(null);
  const [capTarget, setCapTarget] = React.useState<{ goalId: string; mode: "cap" | "reopen" } | null>(null);
  const [handoverTarget, setHandoverTarget] = React.useState<GoalSummary | null>(null);
  const [handoverPeopleTarget, setHandoverPeopleTarget] = React.useState<GoalSummary | null>(null);
  const [editReminderMode, setEditReminderMode] = React.useState<ReminderFormMode | null>(null);
  const [templateCategory, setTemplateCategory] = React.useState<AutomationTemplate["category"] | null>(null);
  const [handoverBusy, setHandoverBusy] = React.useState(false);

  // Focus restoration when closing a modal or side chat (Esc / click outside / X), including after reload or direct URL open.
  const lastRowRef = React.useRef<HTMLElement | null>(null);
  const lastRowKeyRef = React.useRef<string | null>(null);
  const returnFocusRef = React.useRef<HTMLElement | null>(null);
  const activeTabRef = React.useRef<HTMLButtonElement | null>(null);
  const pendingFocusRef = React.useRef<{ trigger: HTMLElement | null; keys: string[] } | null>(null);
  const wasModalOpenRef = React.useRef(false);
  const lastChatTriggerRef = React.useRef<HTMLElement | null>(null);
  const lastChatRowKeyRef = React.useRef<string | null>(null);
  const pendingChatFocusRef = React.useRef<{ trigger: HTMLElement | null; keys: string[] } | null>(null);
  const wasChatOpenRef = React.useRef(false);
  // Prevent a rapid double-click on a checkbox from also toggling the next row that slides under the cursor.
  const lastCheckboxClickRef = React.useRef<CheckboxClickRecord>(null);
  const inFlightToggleKeysRef = React.useRef<Set<string>>(new Set());

  // Close owner multi-select popover on Esc or outside click.
  React.useEffect(() => {
    if (!ownerMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !ownerMenuRef.current?.contains(event.target)) {
        setOwnerMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOwnerMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [ownerMenuOpen]);

  const rawGoals = React.useMemo(() => {
    const ownSources = channelGoalsQuery.data?.ownSources;
    const own = (goalsQuery.data?.goals ?? []).map((goal) => {
      const extra = ownSources?.[goal.id];
      if (!extra) return goal;
      return {
        ...goal,
        source: { app: extra.app, ...(extra.channelName ? { channelName: extra.channelName } : {}) },
        slackUrl: extra.slackUrl,
      };
    });
    return [...own, ...(channelGoalsQuery.data?.goals ?? [])];
  }, [goalsQuery.data?.goals, channelGoalsQuery.data?.goals, channelGoalsQuery.data?.ownSources]);
  const rawEvents = React.useMemo(() => eventItems(eventList.data), [eventList.data]);

  const lists = React.useMemo(() => {
    const base = buildUnifiedGoals({
      goals: rawGoals,
      reminders: state.reminders,
      events: rawEvents,
      teamBalance,
      pinnedGoalId: pinnedNewGoalId ?? newGoalHighlight,
    });
    if (Object.keys(statusOverrides).length === 0) return base;

    const applyOverrides = (active: UnifiedGoalItem[], completed: UnifiedGoalItem[]) => {
      const nextActive: UnifiedGoalItem[] = [];
      const nextCompleted: UnifiedGoalItem[] = [];
      for (const item of [...active, ...completed]) {
        const override = statusOverrides[item.key];
        const status = override ?? item.status;
        const patched = override
          ? {
              ...item,
              status,
              waiting: status === "completed" ? null : item.waiting,
              canResume: status === "completed" ? false : item.canResume,
              canComplete: status === "active" ? (item.canComplete || item.canReopen) : false,
              canReopen: status === "completed" ? (item.completeViaCancel ? false : (item.canReopen || item.canComplete)) : false,
            }
          : item;
        if (status === "active") nextActive.push(patched);
        else nextCompleted.push(patched);
      }
      return { active: nextActive, completed: nextCompleted };
    };

    return {
      mine: applyOverrides(base.mine.active, base.mine.completed),
      team: applyOverrides(base.team.active, base.team.completed),
    };
  }, [rawGoals, rawEvents, state.reminders, statusOverrides, teamBalance, pinnedNewGoalId, newGoalHighlight]);

  const sending = lists.mine.active.some(item => item.sending) || lists.team.active.some(item => item.sending);
  const refreshSending = React.useEffectEvent(reloadWorkbench);
  React.useEffect(() => {
    if (!sending) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) refreshSending();
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [sending]);

  const reloadAll = React.useCallback(async () => {
    await Promise.all([
      goalsQuery.reload().catch(() => undefined),
      channelGoalsQuery.reload().catch(() => undefined),
      eventList.reload().catch(() => undefined),
    ]);
    reloadWorkbench();
  }, [goalsQuery, channelGoalsQuery, eventList, reloadWorkbench]);

  const setUrlParams = React.useCallback(
    (mutate: (params: URLSearchParams) => void, mode: "push" | "replace" = "push") => {
      const next = new URLSearchParams(searchParams.toString());
      mutate(next);
      const query = next.toString();
      const href = query ? `/goals?${query}` : "/goals";
      if (mode === "push") router.push(href, { scroll: false });
      else router.replace(href, { scroll: false });
    },
    [router, searchParams],
  );

  const allUnifiedItems = React.useMemo(
    () => [...lists.mine.active, ...lists.mine.completed, ...lists.team.active, ...lists.team.completed],
    [lists],
  );

  // The list can answer after the chat has moved on to the new goal, so the highlight is timed from when its row shows.
  const freshRowShown = lists.mine.active.some((item) => item.id === freshGoalHighlightId);
  React.useEffect(() => {
    if (!freshRowShown) return;
    const timer = window.setTimeout(() => setFreshGoalHighlightId(null), NEW_GOAL_HIGHLIGHT_MS);
    return () => window.clearTimeout(timer);
  }, [freshRowShown, freshGoalHighlightId]);

  const resolveFocusElement = React.useCallback(
    (trigger: HTMLElement | null, keys: readonly string[]): HTMLElement | null => {
      if (trigger && document.body.contains(trigger)) return trigger;
      for (const key of keys) {
        const row = document.querySelector<HTMLElement>(`[data-goal-row-key="${CSS.escape(key)}"]`);
        if (row) return row;
      }
      return activeTabRef.current && document.body.contains(activeTabRef.current) ? activeTabRef.current : null;
    },
    [],
  );

  const openModalForItem = (item: UnifiedGoalItem, trigger: HTMLElement | null) => {
    lastRowRef.current = trigger;
    lastRowKeyRef.current = item.key;
    returnFocusRef.current = trigger;
    setUrlParams((params) => {
      params.delete("goal");
      params.delete("task");
      params.delete("run");
      if (item.kind === "goal") params.set("goal", item.id);
      else params.set("task", item.id);
    }, "push");
  };

  const closeModal = React.useCallback(() => {
    const keys = resolveModalReturnRowKeys({
      clickedKey: lastRowKeyRef.current,
      openGoalId,
      openTaskId,
      items: allUnifiedItems,
    });
    const trigger = lastRowRef.current;
    returnFocusRef.current = resolveFocusElement(trigger, keys);
    pendingFocusRef.current = { trigger, keys };
    lastRowRef.current = null;
    lastRowKeyRef.current = null;
    setUrlParams((params) => {
      params.delete("goal");
      params.delete("task");
      params.delete("run");
    }, "replace");
  }, [allUnifiedItems, openGoalId, openTaskId, resolveFocusElement, setUrlParams]);

  // Teams without web-goal permission cannot open `?chat=new`; strip it back to `/goals`.
  React.useEffect(() => {
    if (openChatParam === "new" && goalsQuery.data?.webGoals === false) {
      setUrlParams((params) => {
        params.delete("chat");
        params.delete("talk");
        params.delete("focus");
      }, "replace");
    }
  }, [goalsQuery.data?.webGoals, openChatParam, setUrlParams]);

  const openSideChat = React.useCallback(
    (
      goalId: string,
      options?: { focusWaiting?: boolean; reschedule?: boolean; trigger?: HTMLElement | null; rowKey?: string | null },
    ) => {
      if (options?.trigger !== undefined) lastChatTriggerRef.current = options.trigger;
      if (options?.rowKey !== undefined) lastChatRowKeyRef.current = options.rowKey;
      else lastChatRowKeyRef.current = goalId.startsWith("discuss-") ? null : `goal:${goalId}`;
      if (options?.focusWaiting) setChatFocusNonce((n) => n + 1);
      setUrlParams((params) => {
        params.delete("talk");
        params.set("chat", goalId);
        if (options?.reschedule) params.set("focus", "reschedule");
        else if (options?.focusWaiting) params.set("focus", "waiting");
        else params.delete("focus");
      }, "push");
    },
    [setUrlParams],
  );

  const openNewGoalSideChat = React.useCallback(
    (trigger?: HTMLElement | null) => {
      lastChatTriggerRef.current = trigger ?? newGoalButtonRef.current;
      lastChatRowKeyRef.current = null;
      setChatFocusNonce((n) => n + 1);
      setUrlParams((params) => {
        // From the Team tab, return the list to Mine so the newly created goal highlights at row 1 (L1, L8).
        params.delete("tab");
        params.delete("talk");
        params.delete("focus");
        params.set("chat", "new");
      }, "push");
    },
    [setUrlParams],
  );

  const handleGoalStarted = React.useCallback(
    (newGoalId: string) => {
      setPinnedNewGoalId(newGoalId);
      setFreshGoalHighlightId(newGoalId);
      lastChatTriggerRef.current = null;
      lastChatRowKeyRef.current = `goal:${newGoalId}`;
      void reloadAll();
      setUrlParams((params) => {
        params.delete("tab");
        params.delete("talk");
        params.delete("focus");
        params.set("chat", newGoalId);
      }, "replace");
    },
    [reloadAll, setUrlParams],
  );

  const closeSideChat = React.useCallback(() => {
    const keys = lastChatRowKeyRef.current
      ? [lastChatRowKeyRef.current]
      : openChatGoalId
        ? [`goal:${openChatGoalId}`]
        : discussion ? [`once:${discussion.id}`, `schedule:${discussion.id}`] : [];
    const fallbackTrigger = lastChatTriggerRef.current ?? (isNewGoalChat ? newGoalButtonRef.current : null);
    pendingChatFocusRef.current = { trigger: fallbackTrigger, keys };
    lastChatTriggerRef.current = null;
    lastChatRowKeyRef.current = null;
    setUrlParams((params) => {
      params.delete("chat");
      params.delete("talk");
      params.delete("focus");
    }, "replace");
  }, [discussion, isNewGoalChat, openChatGoalId, setUrlParams]);

  // Keep modal return focus synced while open, and restore focus after the Dialog unmounts and clears inert.
  React.useEffect(() => {
    const isOpen = Boolean(openGoalId || openTaskId);
    if (isOpen) {
      const keys = resolveModalReturnRowKeys({
        clickedKey: lastRowKeyRef.current,
        openGoalId,
        openTaskId,
        items: allUnifiedItems,
      });
      const trigger = lastRowRef.current;
      returnFocusRef.current = resolveFocusElement(trigger, keys);
      pendingFocusRef.current = { trigger, keys };
    } else if (wasModalOpenRef.current) {
      const pending = pendingFocusRef.current;
      pendingFocusRef.current = null;
      lastRowRef.current = null;
      lastRowKeyRef.current = null;
      if (pending) {
        window.requestAnimationFrame(() => {
          resolveFocusElement(pending.trigger, pending.keys)?.focus();
        });
      }
    }
    wasModalOpenRef.current = isOpen;
  }, [allUnifiedItems, openGoalId, openTaskId, resolveFocusElement]);

  // Restore focus when closing the side chat: back into the open detail modal if one sits underneath,
  // otherwise back to the originating goal row or New goal button (C2 / E8).
  React.useEffect(() => {
    const isOpen = sideChatOpen;
    if (isOpen) {
      const keys = lastChatRowKeyRef.current
        ? [lastChatRowKeyRef.current]
        : openChatGoalId
          ? [`goal:${openChatGoalId}`]
          : discussion ? [`once:${discussion.id}`, `schedule:${discussion.id}`] : [];
      const trigger = lastChatTriggerRef.current ?? (isNewGoalChat ? newGoalButtonRef.current : null);
      pendingChatFocusRef.current = { trigger, keys };
    } else if (wasChatOpenRef.current) {
      const pending = pendingChatFocusRef.current;
      pendingChatFocusRef.current = null;
      lastChatTriggerRef.current = null;
      lastChatRowKeyRef.current = null;
      if (openGoalId || openTaskId) {
        const dialog = document.querySelector<HTMLElement>('[data-slot="dialog-content"][data-open]:not([data-side-chat-underlay="true"])');
        const target = dialog?.querySelector<HTMLElement>("[data-goal-discuss-button]") ?? dialog;
        target?.focus({ preventScroll: true });
      } else if (pending) {
        resolveFocusElement(pending.trigger, pending.keys)?.focus();
      }
    }
    wasChatOpenRef.current = isOpen;
  }, [discussion, isNewGoalChat, openChatGoalId, openGoalId, openTaskId, resolveFocusElement, sideChatOpen]);

  const switchTab = (tab: "mine" | "team") => {
    setUrlParams((params) => {
      if (tab === "team") params.set("tab", "team");
      else params.delete("tab");
    }, "replace");
  };

  // ---- Complete / Reopen with immediate effect & 6s Undo toast (ST5) ----

  async function mutateGoalCompletion(goal: Pick<GoalSummary, "id" | "title">, complete: boolean) {
    if (!orgId) return;
    const key = `goal:${goal.id}`;
    const targetStatus: UnifiedGoalStatus = complete ? "completed" : "active";
    setStatusOverrides((prev) => ({ ...prev, [key]: targetStatus }));

    const res = await changeOrgGoal(orgId, goal.id, { action: complete ? "complete" : "reopen" });
    if (res.status !== 200) {
      setStatusOverrides((prev) => {
        const copy = { ...prev };
        delete copy[key];
        return copy;
      });
      const code = typeof res.body.error === "string" ? res.body.error : `HTTP ${res.status}`;
      if (!complete && code === "goal_cap_too_low") {
        // Reopening a credits-capped completed goal requires raising the cap in the same PATCH { action: "reopen", capCredits } call.
        toast.error(t("goalsErrorCap"));
        setCapTarget({ goalId: goal.id, mode: "reopen" });
      } else {
        toast.error(t(errorCopyKey(code)));
      }
      return;
    }

    await goalsQuery.reload().catch(() => undefined);
    setStatusOverrides((prev) => {
      const copy = { ...prev };
      delete copy[key];
      return copy;
    });

    toast(t(complete ? "unifiedGoalsToastCompleted" : "unifiedGoalsToastReopened"), {
      duration: UNDO_TOAST_MS,
      action: {
        label: t("skillsUndo"),
        onClick: () => {
          void mutateGoalCompletion(goal, !complete);
        },
      },
    });
  }

  async function mutateReminderCompletion(reminder: ReminderItem, complete: boolean, viaCancel = false) {
    const isOnce = reminder.schedule?.kind === "once";
    const key = `${isOnce ? "once" : "schedule"}:${reminder.id}`;
    if (!complete && isOnce && !onceIsUpcoming(reminder)) {
      const conversation = taskDiscussion(reminder);
      if (conversation) {
        openSideChat(conversation, { rowKey: key, reschedule: true, focusWaiting: true });
        return;
      }
      toast(t("unifiedGoalsOncePastCannotReopen"));
      reloadWorkbench();
      return;
    }

    const targetStatus: UnifiedGoalStatus = complete ? "completed" : "active";
    if (!(isOnce && complete)) setStatusOverrides((prev) => ({ ...prev, [key]: targetStatus }));

    const res = isOnce && complete
      ? await completeOnce(reminder.id, viaCancel)
      : await toggleReminderStatus(reminder.id, complete ? "paused" : "active");
    if (!res.ok) {
      setStatusOverrides((prev) => {
        const copy = { ...prev };
        delete copy[key];
        return copy;
      });
      toast.error(t(res.error === "reminder_sending" ? "unifiedGoalsReminderSending" : errorCopyKey(res.error)));
      return;
    }

    setStatusOverrides((prev) => {
      const copy = { ...prev };
      delete copy[key];
      return copy;
    });

    if (res.alreadyCompleted) {
      toast(t("unifiedGoalsToastCompleted"));
      return;
    }
    if (complete && viaCancel) {
      // Clearing a failed past one-time reminder cancels it permanently; never offer a fake Undo.
      toast(t("unifiedGoalsToastOnceCompleted"), { duration: UNDO_TOAST_MS });
      return;
    }

    const toastKey = complete
      ? isOnce
        ? "unifiedGoalsToastOnceCompleted"
        : "unifiedGoalsToastCompleted"
      : "unifiedGoalsToastReopened";
    toast(t(toastKey), {
      duration: UNDO_TOAST_MS,
      action: {
        label: t("skillsUndo"),
        onClick: () => {
          void mutateReminderCompletion(reminder, !complete);
        },
      },
    });
  }

  async function mutateReminderResume(reminder: ReminderItem) {
    const res = await toggleReminderStatus(reminder.id, "active");
    if (!res.ok) {
      toast.error(t(errorCopyKey(res.error)));
    }
  }

  async function mutateEventResume(event: EventItem) {
    if (!orgId) return;
    const res = await fetch(`${eventRoot(orgId)}/handlers/${event.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "active" }),
    });
    if (!res.ok) {
      toast.error(t("errorGeneric"));
      return;
    }
    await eventList.reload().catch(() => undefined);
  }

  async function mutateEventCompletion(event: EventItem, complete: boolean) {
    if (!orgId) return;
    const key = `event:${event.id}`;
    const targetStatus: UnifiedGoalStatus = complete ? "completed" : "active";
    setStatusOverrides((prev) => ({ ...prev, [key]: targetStatus }));

    const res = await fetch(`${eventRoot(orgId)}/handlers/${event.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: complete ? "paused" : "active" }),
    });
    if (!res.ok) {
      setStatusOverrides((prev) => {
        const copy = { ...prev };
        delete copy[key];
        return copy;
      });
      toast.error(t("errorGeneric"));
      return;
    }

    await eventList.reload().catch(() => undefined);
    setStatusOverrides((prev) => {
      const copy = { ...prev };
      delete copy[key];
      return copy;
    });

    toast(t(complete ? "unifiedGoalsToastCompleted" : "unifiedGoalsToastReopened"), {
      duration: UNDO_TOAST_MS,
      action: {
        label: t("skillsUndo"),
        onClick: () => {
          void mutateEventCompletion(event, !complete);
        },
      },
    });
  }

  const handleToggleItem = async (item: UnifiedGoalItem, complete: boolean) => {
    if (inFlightToggleKeysRef.current.has(item.key)) return;
    inFlightToggleKeysRef.current.add(item.key);
    try {
      if (item.kind === "goal" && item.goal) await mutateGoalCompletion(item.goal, complete);
      else if ((item.kind === "schedule" || item.kind === "once") && item.reminder) {
        await mutateReminderCompletion(item.reminder, complete, Boolean(complete && item.completeViaCancel));
      } else if (item.kind === "event" && item.event) await mutateEventCompletion(item.event, complete);
    } finally {
      inFlightToggleKeysRef.current.delete(item.key);
    }
  };

  const handleResumeItem = async (item: UnifiedGoalItem) => {
    if (inFlightToggleKeysRef.current.has(item.key)) return;
    inFlightToggleKeysRef.current.add(item.key);
    try {
      if ((item.kind === "schedule" || item.kind === "once") && item.reminder) await mutateReminderResume(item.reminder);
      else if (item.kind === "event" && item.event) await mutateEventResume(item.event);
    } finally {
      inFlightToggleKeysRef.current.delete(item.key);
    }
  };

  const handleRowToggle = (
    item: UnifiedGoalItem,
    complete: boolean,
    event?: React.MouseEvent<HTMLButtonElement>,
  ) => {
    if (event) {
      const decision = evaluateCheckboxClick(lastCheckboxClickRef.current, {
        detail: event.detail,
        x: event.clientX,
        y: event.clientY,
        section: complete ? "active" : "completed",
        now: Date.now(),
      });
      lastCheckboxClickRef.current = decision.next;
      if (decision.ignore) return;
    }
    void handleToggleItem(item, complete);
  };

  // Wait for goals, channel origins, reminders, and event triggers to each either load or fail
  // before rendering the list so items and completed counts never pop in piecemeal.
  const goalsSettled = Boolean(goalsQuery.data || goalsQuery.error);
  const channelGoalsSettled = Boolean(channelGoalsQuery.data || channelGoalsQuery.error);
  const remindersSettled = dataSource === "live" || Boolean(syncError);
  const eventsSettled = Boolean(eventList.data || eventList.error);
  const initialLoading = !goalsSettled || !channelGoalsSettled || !remindersSettled || !eventsSettled;
  if (initialLoading) return <GoalListSkeleton />;

  const pageError = !goalsQuery.data && goalsQuery.error ? loadErrorText(goalsQuery.error)
    : syncError ?? (!channelGoalsQuery.data && channelGoalsQuery.error ? loadErrorText(channelGoalsQuery.error) : null);
  const eventsError = !eventList.data && eventList.error;
  const failed = Boolean(pageError || eventsError);

  // Team filtering (T1–T3)
  const allTeamItems = [...lists.team.active, ...lists.team.completed];
  const owners = teamOwners(allTeamItems);
  const teamFiltering = teamQuery.trim().length > 0 || selectedOwnerIds.size > 0;
  const teamActiveFiltered = filterTeamGoals(lists.team.active, { query: teamQuery, ownerIds: selectedOwnerIds });
  const teamCompletedFiltered = filterTeamGoals(lists.team.completed, { query: teamQuery, ownerIds: selectedOwnerIds });
  const teamFilteredCount = teamActiveFiltered.length + teamCompletedFiltered.length;
  const showTeamCompleted = teamCompletedOpen || teamFiltering;

  const toggleOwnerFilter = (id: string) => {
    setSelectedOwnerIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectedOwnerLabel = () => {
    if (selectedOwnerIds.size === 0) return t("unifiedGoalsOwnerAll");
    const chosen = owners.filter((o) => selectedOwnerIds.has(o.id)).map((o) => o.name);
    const sep = locale === "zh" ? "、" : ", ";
    if (chosen.length <= 2) return chosen.join(sep);
    return `${chosen.slice(0, 2).join(sep)} +${chosen.length - 2}`;
  };

  const handleNewGoal = (event: React.MouseEvent<HTMLButtonElement>) => {
    openNewGoalSideChat(event.currentTarget);
  };

  // Preserve the exact left edge of the content column when the right side chat opens/closes on desktop (C2),
  // while keeping header actions and right-edge tags visible to the left of the panel.
  const splitLeftOffset =
    "max(0px, min(calc((100cqi - 1040px) / 2), calc(100cqi - clamp(400px, 40vw, 680px) - 440px)))";

  return (
    <div className="@container/pane">
      <div
        inert={Boolean(openGoalId && splitChatOpen) || undefined}
        className={cn(
          "w-full px-8 py-12 @max-[640px]/pane:px-4 @max-[640px]/pane:pt-4",
          !splitChatOpen && "mx-auto max-w-[1040px]",
        )}
        style={
          splitChatOpen
            ? {
                marginLeft: splitLeftOffset,
                maxWidth: `min(1040px, calc(100cqi - clamp(400px, 40vw, 680px) - ${splitLeftOffset}))`,
              }
            : undefined
        }
      >
        <div className="relative">
          {/* Header (L1): Title + always-visible New goal button. Where the bar of a phone has the title, the button stands beside the tabs. */}
          <header className="flex items-center justify-between gap-4 max-md:in-data-titled:absolute max-md:in-data-titled:top-0 max-md:in-data-titled:right-0">
            <h1 className="text-2.5xl leading-9 font-semibold tracking-[-0.01em] text-foreground">{t("navGoals")}</h1>
            {webGoalsAllowed ? (
              <Button ref={newGoalButtonRef} type="button" variant="outline" size="sm" onClick={handleNewGoal}>
                <Plus aria-hidden className="size-4" strokeWidth={1.8} />
                {t("goalsNew")}
              </Button>
            ) : null}
          </header>

          {/* Mine / Team pill tabs (G3, G13) */}
          <div role="tablist" aria-label={t("unifiedGoalsTabLabel")} className="mt-4 flex items-center gap-2 max-md:in-data-titled:mt-0">
            {(["mine", "team"] as const).map((tab) => {
              const selected = activeTab === tab;
              return (
                <button
                  key={tab}
                  ref={selected ? activeTabRef : undefined}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => switchTab(tab)}
                  className={cn(
                    "rounded-full px-3 py-1.5 text-sm transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                    selected
                      ? "bg-muted font-semibold text-foreground"
                      : "font-medium text-muted-foreground hover:bg-row-hover hover:text-foreground",
                  )}
                >
                  {t(tab === "mine" ? "goalsMine" : "goalsTeam")}
                </button>
              );
            })}
          </div>
        </div>

        {pageError ? (
          <div className="mt-6">
            <PageLoadError error={pageError} onRetry={() => void reloadAll()} />
          </div>
        ) : eventsError ? (
          <div className="mt-6">
            <PageLoadError message={t("eventLoadError", { reason: t(loadReasonKey(loadErrorText(eventsError))) })} onRetry={() => void eventList.reload()} />
          </div>
        ) : null}

        {/* ---- MINE TAB ---- */}
        {activeTab === "mine" ? (
          <div className="mt-8 space-y-8">
            {/* In progress */}
            {lists.mine.active.length > 0 ? (
              <section aria-labelledby="unified-goals-active-heading" className="space-y-3">
                <h2 id="unified-goals-active-heading" className="flex items-center gap-2 text-2sm font-semibold text-success">
                  <ActiveWakaIcon />
                  {t("unifiedGoalsInProgress")}
                </h2>
                <ul className="space-y-1">
                  {lists.mine.active.map((item) => (
                    <UnifiedGoalRow
                      key={item.key}
                      item={item}
                      teamTab={false}
                      isAdmin={isAdmin}
                      billingEnabled={billingEnabled}
                      currentUserName={currentUserName}
                      highlighted={Boolean(
                        (newGoalHighlight && item.id === newGoalHighlight) ||
                          (freshGoalHighlightId && item.id === freshGoalHighlightId),
                      )}
                      sideChatActive={item.goal ? item.id === openChatGoalId : Boolean(discussion && item.reminder?.id === discussion.id)}
                      onOpen={openModalForItem}
                      onOpenChat={(goalId, options) => openSideChat(goalId, { ...options, rowKey: item.key })}
                      onResume={() => void handleResumeItem(item)}
                      onToggleComplete={(complete, event) => handleRowToggle(item, complete, event)}
                      onVisibility={(goal) => setVisibilityTarget(goal)}
                      onCap={(id) => setCapTarget({ goalId: id, mode: "cap" })}
                      onHandover={(goal) => setHandoverTarget(goal)}
                      onEditReminder={(reminder) => setEditReminderMode({ kind: "edit", item: reminder })}
                    />
                  ))}
                </ul>
              </section>
            ) : null}

            {/* Completed N (collapsed by default, L7) */}
            {lists.mine.completed.length > 0 ? (
              <section className="space-y-2">
                <h2>
                  <button
                    type="button"
                    aria-expanded={mineCompletedOpen}
                    onClick={() => setMineCompletedOpen((prev) => !prev)}
                    className="inline-flex items-center gap-2 rounded-md py-1 text-2sm font-medium text-muted-foreground transition-colors duration-150 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  >
                    <CheckCircle2 aria-hidden className="size-4" strokeWidth={1.8} />
                    <span className="tabular-nums">{t("unifiedGoalsCompletedCount", { count: lists.mine.completed.length })}</span>
                    <ChevronRight
                      aria-hidden
                      className={cn("size-4 transition-transform duration-150 motion-reduce:transition-none", mineCompletedOpen && "rotate-90")}
                    />
                  </button>
                </h2>
                {mineCompletedOpen ? (
                  <ul className="space-y-1">
                    {lists.mine.completed.map((item) => (
                      <UnifiedGoalRow
                        key={item.key}
                        item={item}
                        teamTab={false}
                        isAdmin={isAdmin}
                        billingEnabled={billingEnabled}
                        currentUserName={currentUserName}
                        highlighted={false}
                        sideChatActive={item.goal ? item.id === openChatGoalId : Boolean(discussion && item.reminder?.id === discussion.id)}
                        onOpen={openModalForItem}
                        onOpenChat={(goalId, options) => openSideChat(goalId, { ...options, rowKey: item.key })}
                        onResume={() => void handleResumeItem(item)}
                        onToggleComplete={(complete, event) => handleRowToggle(item, complete, event)}
                        onVisibility={(goal) => setVisibilityTarget(goal)}
                        onCap={(id) => setCapTarget({ goalId: id, mode: "cap" })}
                        onHandover={(goal) => setHandoverTarget(goal)}
                        onEditReminder={(reminder) => setEditReminderMode({ kind: "edit", item: reminder })}
                      />
                    ))}
                  </ul>
                ) : null}
              </section>
            ) : null}

            {/* What I can handle for you (4 categories, R5–R6) */}
            <section aria-labelledby="unified-goals-help-heading" className="space-y-2">
              <h2 id="unified-goals-help-heading" className="text-sm font-semibold text-foreground">
                {t("unifiedGoalsHelpHeading")}
              </h2>
              <div className="space-y-0.5">
                {HELP_CATEGORIES.map(({ id, labelKey, icon: Icon }) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setTemplateCategory(id)}
                    className="-mx-2 flex w-[calc(100%+16px)] items-center gap-3 rounded-lg px-2 py-3 text-left text-sm font-medium text-foreground transition-colors duration-150 hover:bg-row-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                  >
                    <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1">{t(labelKey)}</span>
                    <ChevronRight aria-hidden className="size-4 shrink-0 text-subtle-foreground" />
                  </button>
                ))}
              </div>
            </section>
          </div>
        ) : (
          /* ---- TEAM TAB (T1–T3, 31.png, 32.png, 37.png) ---- */
          <div className="mt-6 space-y-6">
            {allTeamItems.length === 0 ? (
              // An error above says why nothing is here.
              failed ? null : <EmptyState title={t("unifiedGoalsTeamEmpty")} />
            ) : (
              <>
                {/* Search + multi-select owner filter */}
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <SearchInput
                    wrapperClassName="sm:w-auto sm:flex-1"
                    placeholder={t("unifiedGoalsTeamSearch")}
                    value={teamQuery}
                    onChange={(event) => setTeamQuery(event.target.value)}
                  />
                  {owners.length > 0 ? (
                    <div ref={ownerMenuRef} className="relative shrink-0">
                      <button
                        type="button"
                        aria-expanded={ownerMenuOpen}
                        aria-haspopup="listbox"
                        aria-label={t("unifiedGoalsOwnerFilterAria", { value: selectedOwnerLabel() })}
                        onClick={() => setOwnerMenuOpen((prev) => !prev)}
                        className={cn(
                          "inline-flex h-9 w-full items-center justify-between gap-2 rounded-md border px-3 text-sm font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:w-auto sm:min-w-36",
                          selectedOwnerIds.size > 0
                            ? "border-primary bg-primary/5 text-primary"
                            : "border-input bg-card text-foreground hover:bg-row-hover",
                        )}
                      >
                        <span className="truncate">{selectedOwnerLabel()}</span>
                        <ChevronDown aria-hidden className={cn("size-4 shrink-0 transition-transform duration-150", ownerMenuOpen && "rotate-180")} />
                      </button>

                      {ownerMenuOpen ? (
                        <div className="absolute right-0 z-30 mt-2 w-60 rounded-xl border border-border bg-popover p-2 shadow-overlay">
                          <div className="flex items-center justify-between px-2 py-1.5 text-2sm">
                            <span className="font-medium text-muted-foreground">{t("unifiedGoalsOwnerLabel")}</span>
                            {selectedOwnerIds.size > 0 ? (
                              <button
                                type="button"
                                onClick={() => setSelectedOwnerIds(new Set())}
                                className="font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                              >
                                {t("unifiedGoalsOwnerClear")}
                              </button>
                            ) : null}
                          </div>
                          <ul role="listbox" aria-label={t("unifiedGoalsOwnerLabel")} aria-multiselectable="true" className="mt-1 max-h-60 overflow-y-auto">
                            {owners.map((owner) => {
                              const selected = selectedOwnerIds.has(owner.id);
                              return (
                                <li
                                  key={owner.id}
                                  role="option"
                                  aria-selected={selected}
                                  onClick={() => toggleOwnerFilter(owner.id)}
                                  onKeyDown={(event) => {
                                    if (event.key === "Enter" || event.key === " ") {
                                      event.preventDefault();
                                      toggleOwnerFilter(owner.id);
                                    }
                                  }}
                                  tabIndex={0}
                                  className="flex cursor-default items-center gap-2 rounded-md px-2 py-2 text-sm text-foreground transition-colors duration-150 hover:bg-row-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                                >
                                  <span
                                    aria-hidden
                                    className={cn(
                                      "flex size-4 shrink-0 items-center justify-center rounded-xs border",
                                      selected ? "border-primary bg-primary text-primary-foreground" : "border-input bg-card",
                                    )}
                                  >
                                    {selected ? <Check className="size-3" strokeWidth={2.5} /> : null}
                                  </span>
                                  <PersonAvatar id={owner.id} label={owner.name} className="size-6 text-xs" />
                                  <span className="min-w-0 flex-1 truncate">{owner.name}</span>
                                </li>
                              );
                            })}
                          </ul>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                {/* Filtered result count */}
                {teamFiltering ? (
                  <p role="status" className="text-2sm text-muted-foreground tabular-nums">
                    {t(teamFilteredCount === 1 ? "unifiedGoalsResultCountOne" : "unifiedGoalsResultCount", { count: teamFilteredCount })}
                  </p>
                ) : null}

                {teamFilteredCount === 0 ? (
                  <EmptyState title={t("unifiedGoalsTeamNoMatch")} action={<Button variant="outline" onClick={() => { setTeamQuery(""); setSelectedOwnerIds(new Set()); }}>{t("clear")}</Button>} />
                ) : (
                  <div className="space-y-8">
                    {teamActiveFiltered.length > 0 ? (
                      <section aria-labelledby="unified-team-active-heading" className="space-y-3">
                        <h2 id="unified-team-active-heading" className="flex items-center gap-2 text-2sm font-semibold text-success">
                          <ActiveWakaIcon />
                          {t("unifiedGoalsInProgress")}
                        </h2>
                        <ul className="space-y-1">
                          {teamActiveFiltered.map((item) => (
                            <UnifiedGoalRow
                              key={item.key}
                              item={item}
                              teamTab
                              isAdmin={isAdmin}
                              billingEnabled={billingEnabled}
                              currentUserName={currentUserName}
                              highlighted={false}
                              sideChatActive={item.goal ? item.id === openChatGoalId : Boolean(discussion && item.reminder?.id === discussion.id)}
                              onOpen={openModalForItem}
                              onOpenChat={(goalId, options) => openSideChat(goalId, { ...options, rowKey: item.key })}
                              onResume={() => void handleResumeItem(item)}
                              onToggleComplete={(complete, event) => handleRowToggle(item, complete, event)}
                              onVisibility={(goal) => setVisibilityTarget(goal)}
                              onCap={(id) => setCapTarget({ goalId: id, mode: "cap" })}
                              onHandover={(goal) => setHandoverTarget(goal)}
                              onEditReminder={(reminder) => setEditReminderMode({ kind: "edit", item: reminder })}
                            />
                          ))}
                        </ul>
                      </section>
                    ) : null}

                    {teamCompletedFiltered.length > 0 ? (
                      <section className="space-y-2">
                        <h2>
                          <button
                            type="button"
                            aria-expanded={showTeamCompleted}
                            onClick={() => setTeamCompletedOpen((prev) => !prev)}
                            className="inline-flex items-center gap-2 rounded-md py-1 text-2sm font-medium text-muted-foreground transition-colors duration-150 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                          >
                            <CheckCircle2 aria-hidden className="size-4" strokeWidth={1.8} />
                            <span className="tabular-nums">{t("unifiedGoalsCompletedCount", { count: teamCompletedFiltered.length })}</span>
                            <ChevronRight
                              aria-hidden
                              className={cn("size-4 transition-transform duration-150 motion-reduce:transition-none", showTeamCompleted && "rotate-90")}
                            />
                          </button>
                        </h2>
                        {showTeamCompleted ? (
                          <ul className="space-y-1">
                            {teamCompletedFiltered.map((item) => (
                              <UnifiedGoalRow
                                key={item.key}
                                item={item}
                                teamTab
                                isAdmin={isAdmin}
                                billingEnabled={billingEnabled}
                                currentUserName={currentUserName}
                                highlighted={false}
                                sideChatActive={item.goal ? item.id === openChatGoalId : Boolean(discussion && item.reminder?.id === discussion.id)}
                                onOpen={openModalForItem}
                                onOpenChat={(goalId, options) => openSideChat(goalId, { ...options, rowKey: item.key })}
                                onResume={() => void handleResumeItem(item)}
                                onToggleComplete={(complete, event) => handleRowToggle(item, complete, event)}
                                onVisibility={(goal) => setVisibilityTarget(goal)}
                                onCap={(id) => setCapTarget({ goalId: id, mode: "cap" })}
                                onHandover={(goal) => setHandoverTarget(goal)}
                                onEditReminder={(reminder) => setEditReminderMode({ kind: "edit", item: reminder })}
                              />
                            ))}
                          </ul>
                        ) : null}
                      </section>
                    ) : null}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* ---- URL-driven Modals (?goal= / ?task=&run=) ---- */}
      {openGoalId ? (
        <GoalDetailModal
          goalId={openGoalId}
          teamBalance={teamBalance}
          sideChatGoalId={sideChatOpen ? openChatParam : null}
          finalFocus={returnFocusRef}
          onOpenChat={(goalId, options) =>
            openSideChat(goalId, { ...options, rowKey: `goal:${goalId}` })
          }
          onClose={closeModal}
          onListChanged={reloadAll}
          onReplaced={(newId) =>
            setUrlParams((params) => {
              params.set("goal", newId);
              if (params.get("chat") === openGoalId) params.set("chat", newId);
            }, "replace")
          }
          onToggleComplete={async (goal: GoalDetail, complete: boolean) => {
            await mutateGoalCompletion(goal, complete);
          }}
        />
      ) : null}

      {/* ---- URL-driven Right Side Chat (?chat=new[&talk=…] or ?chat={goalId}[&focus=waiting]) ---- */}
      {discussion && openChatParam && orgId ? (
        <TaskSideChat
          key={openChatParam}
          orgId={orgId}
          conversation={openChatParam}
          title={discussion.title}
          reload={detail.reload}
          reschedule={searchParams.get("focus") === "reschedule" && discussion.schedule?.kind === "once" &&
            discussion.status !== "active" && !onceIsUpcoming(discussion)
            ? () => setUrlParams(params => params.delete("focus"), "replace") : undefined}
          focusWaiting={focusWaiting}
          focusNonce={chatFocusNonce}
          onClose={closeSideChat}
          onUpdated={reloadAll}
        />
      ) : sideChatOpen ? (
        <GoalSideChat
          goalId={openChatGoalId}
          linkedTalk={isNewGoalChat ? linkedTalk : null}
          focusWaiting={focusWaiting}
          focusNonce={chatFocusNonce}
          sameGoalModalOpen={Boolean(openGoalId && openChatGoalId && openGoalId === openChatGoalId)}
          onClearLinkedTalk={() =>
            setUrlParams((params) => {
              params.delete("talk");
            }, "replace")
          }
          onGoalStarted={handleGoalStarted}
          onOpenGoalModal={(goalId) => {
            lastRowKeyRef.current = `goal:${goalId}`;
            setUrlParams((params) => {
              params.delete("task");
              params.delete("run");
              params.set("goal", goalId);
              // On narrow/medium screens where the side chat runs full-screen above the modal,
              // clicking the chat title switches to the detail modal so it is visible; Back or Discuss returns to chat.
              if (!splitSideChat) {
                params.delete("chat");
                params.delete("focus");
              }
            }, "push");
          }}
          onClose={closeSideChat}
          onGoalUpdated={reloadAll}
          onReplaced={(newId) =>
            setUrlParams((params) => {
              if (params.get("goal") === openChatGoalId) params.set("goal", newId);
              params.set("chat", newId);
            }, "replace")
          }
        />
      ) : null}

      {!openGoalId && openTaskId ? (
        <RecurringTaskModal
          taskId={openTaskId}
          sideChatOpen={sideChatOpen}
          currentChat={openChatParam}
          onDiscuss={openSideChat}
          selectedRunId={openRunId}
          events={rawEvents}
          eventsLoading={!orgId || (!eventList.data && !eventList.error)}
          eventsError={eventList.error}
          onRetryEvents={() => eventList.reload()}
          finalFocus={returnFocusRef}
          onClose={closeModal}
          onEventChanged={() => eventList.reload()}
          onResumeReminder={mutateReminderResume}
          onResumeEvent={mutateEventResume}
          onToggleReminder={mutateReminderCompletion}
          onToggleEvent={mutateEventCompletion}
        />
      ) : null}

      {/* ---- Row Action Sub-dialogs ---- */}
      <GoalVisibilityDialog
        open={visibilityTarget !== null}
        goal={visibilityTarget}
        onClose={() => setVisibilityTarget(null)}
        onChanged={reloadAll}
      />

      <GoalCapModalLoader
        goalId={capTarget?.goalId ?? null}
        mode={capTarget?.mode ?? "cap"}
        onClose={() => setCapTarget(null)}
        onSaved={reloadAll}
      />

      {handoverTarget && orgId ? (
        <GoalHandoverDialog
          open
          people={handoverTarget.people ?? []}
          busy={handoverBusy}
          onClose={() => setHandoverTarget(null)}
          onAdd={() => {
            setHandoverPeopleTarget(handoverTarget);
            setHandoverTarget(null);
          }}
          onOffer={async (memberId) => {
            setHandoverBusy(true);
            const { status, body } = await changeOrgGoal(orgId, handoverTarget.id, { action: "offer", memberId });
            setHandoverBusy(false);
            if (status !== 200) return typeof body.error === "string" ? body.error : `HTTP ${status}`;
            setHandoverTarget(null);
            await reloadAll();
            return null;
          }}
        />
      ) : null}

      {handoverPeopleTarget && orgId ? (
        <GoalPeopleDialog
          open
          people={handoverPeopleTarget.people ?? []}
          protectedHistory={handoverPeopleTarget.protectedHistory || (handoverPeopleTarget.visibility === "personal" && !handoverPeopleTarget.people?.length)}
          ended={goalEnded(handoverPeopleTarget)}
          busy={handoverBusy}
          onClose={() => setHandoverPeopleTarget(null)}
          onSave={async (memberIds) => {
            setHandoverBusy(true);
            const { status, body } = await changeOrgGoal(orgId, handoverPeopleTarget.id, { action: "people", memberIds });
            setHandoverBusy(false);
            if (status === 202 && body.pending) {
              setHandoverPeopleTarget(null);
              if (await watchShare(orgId, handoverPeopleTarget.id, body.pending as PendingShare, reloadAll)) setHandoverTarget(handoverPeopleTarget);
              return null;
            }
            if (status !== 200) return typeof body.error === "string" ? body.error : `HTTP ${status}`;
            const target = handoverPeopleTarget;
            setHandoverPeopleTarget(null);
            await reloadAll();
            setHandoverTarget(target);
            return null;
          }}
        />
      ) : null}

      <ReminderFormDialog
        mode={editReminderMode}
        onClose={() => setEditReminderMode(null)}
        onSaved={() => reloadWorkbench()}
      />

      {/* Category template picker dialog (Transitional rule) */}
      <Dialog open={templateCategory !== null} onOpenChange={(next) => { if (!next) setTemplateCategory(null); }}>
        <DialogContent className="max-h-[88dvh] overflow-y-auto sm:max-w-[560px]">
          <DialogHeader className="pr-8">
            <DialogTitle>
              {templateCategory
                ? t(HELP_CATEGORIES.find((cat) => cat.id === templateCategory)?.labelKey ?? "unifiedGoalsHelpHeading")
                : t("unifiedGoalsHelpHeading")}
            </DialogTitle>
          </DialogHeader>
          {orgId && templateCategory ? (
            <MemberTemplates
              key={templateCategory}
              orgId={orgId}
              locale={locale}
              initialCategory={templateCategory}
              onDone={() => {
                setTemplateCategory(null);
                void reloadAll();
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ---- Individual Row ----

function UnifiedGoalRow({
  item,
  teamTab,
  isAdmin,
  billingEnabled,
  currentUserName,
  highlighted,
  sideChatActive,
  onOpen,
  onOpenChat,
  onResume,
  onToggleComplete,
  onVisibility,
  onCap,
  onHandover,
  onEditReminder,
}: {
  item: UnifiedGoalItem;
  teamTab: boolean;
  isAdmin: boolean;
  billingEnabled: boolean;
  currentUserName: string | null;
  highlighted: boolean;
  sideChatActive: boolean;
  onOpen: (item: UnifiedGoalItem, trigger: HTMLElement | null) => void;
  onOpenChat: (goalId: string, options?: { focusWaiting?: boolean; trigger?: HTMLElement | null }) => void;
  onResume: () => void;
  onToggleComplete: (complete: boolean, event?: React.MouseEvent<HTMLButtonElement>) => void;
  onVisibility: (goal: GoalSummary) => void;
  onCap: (goalId: string) => void;
  onHandover: (goal: GoalSummary) => void;
  onEditReminder: (reminder: ReminderItem) => void;
}) {
  const { t, locale } = useLocale();
  const timeZone = useMemberTimeZone();
  const now = useNow();
  const waitingText = useWaitingText();
  const scheduleSummary = useScheduleSummary();
  const eventTriggerLabel = useEventTriggerLabel();
  const router = useRouter();

  const sendingHintId = React.useId();
  const completed = item.status === "completed";
  const sourceLabel = formatGoalSource(item.source);
  const visibilityText = sourceLabel ? null : formatVisibilityLabel(item, locale, t, { teamTab, currentUserName });
  const rightTag = sourceLabel ?? visibilityText;

  // Single-line description (L3)
  let description = "";
  if (item.kind === "goal" && item.goal) {
    if (completed && item.goal.endedAt) {
      description = dateLabel(item.goal.endedAt, timeZone, locale);
    } else if (item.goal.progress) {
      description = plain(item.goal.progress);
    } else if (item.goal.steps.total > 0) {
      description = t("unifiedGoalsStepProgress", { done: item.goal.steps.done, total: item.goal.steps.total });
    } else if (item.goal.nextCheckAt) {
      description = soon(item.goal.nextCheckAt, now, timeZone, locale);
    }
  } else if ((item.kind === "schedule" || item.kind === "once") && item.reminder) {
    description = scheduleSummary(item.reminder);
  } else if (item.kind === "event" && item.event) {
    description = eventTriggerLabel(item.event.source);
  }

  // Row menu actions — strictly respecting backend permissions & transitional rules
  const goal = item.goal;
  const reminder = item.reminder;
  const isOnce = item.kind === "once";
  const conversation = taskDiscussion(item.reminder);
  const { orgId } = useWorkbenchOrg();
  const [menuOpen, setMenuOpen] = React.useState(false);
  const external = reminder?.mine && (reminder.channel === "slack" || reminder.channel === "teams");
  const canVisibility = Boolean(goal && goal.mine && goal.app === "web");
  const canCap = Boolean(goal && billingEnabled && !completed && (goal.mine || (isAdmin && goal.visibility === "org")));
  const canHandover = Boolean(goal && goal.mine && goal.app === "web" && !goalEnded(goal));
  const canEditSchedule = Boolean(reminder && !isOnce && reminder.canManage && reminder.status !== "cancelled");
  const canResumeAction = Boolean(item.canResume);
  const canCompleteAction = item.canComplete;
  const canReopenAction = item.canReopen || Boolean(completed && conversation && item.reopenBlockedReason);
  const canManage = canCap || canEditSchedule || canResumeAction || canCompleteAction || canReopenAction;
  const source = useOrgResource(orgId && external && menuOpen ? orgResources.reminder(orgId, item.id) : null);
  const sourceUrl = external ? taskSourceUrl(source.data?.reminder) : null;
  const canDiscuss = Boolean((!teamTab && goal) || (conversation && !sideChatActive));
  const showMenu = canDiscuss || canManage || (!teamTab && (canVisibility || canHandover));

  const showCheckbox = !teamTab && (completed ? canReopenAction : item.canComplete);
  const showMutedCheck = !teamTab && completed && !canReopenAction;

  return (
    <li
      data-side-chat-active={sideChatActive ? "true" : undefined}
      data-newly-created={highlighted ? "true" : undefined}
      className={cn(
        "group/row -mx-2 flex items-start gap-3 rounded-lg px-2 py-3 transition-colors duration-300 hover:bg-row-hover",
        highlighted ? "bg-primary/10 ring-1 ring-primary/20" : sideChatActive && "bg-primary/5",
      )}
    >
      {/* Left indicator: checkbox on Mine, owner avatar on Team */}
      {teamTab ? (
        <span className="mt-0.5 shrink-0">
          <PersonAvatar id={item.owner.id} label={item.owner.name} className="size-7 text-xs" />
        </span>
      ) : showCheckbox ? (
        <button
          type="button"
          role="checkbox"
          aria-checked={completed}
          aria-label={t(completed ? "unifiedGoalsReopenAria" : "unifiedGoalsMarkCompleteAria", { title: item.title })}
          aria-disabled={item.sending || undefined}
          aria-describedby={item.sending ? sendingHintId : undefined}
          title={item.sending ? t("unifiedGoalsReminderSending") : undefined}
          onClick={(event) => item.sending ? toast(t("unifiedGoalsReminderSending")) : onToggleComplete(!completed, event)}
          className={cn(
            "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-sm border transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
            completed
              ? "border-primary bg-primary text-primary-foreground hover:bg-primary-hover"
              : item.sending ? "cursor-not-allowed border-input bg-muted opacity-60" : "border-input bg-card hover:border-input-hover",
          )}
        >
          {item.sending ? <span className="sr-only" id={sendingHintId}>{t("unifiedGoalsReminderSending")}</span> : null}
          {completed ? <Check aria-hidden className="size-3.5" strokeWidth={2.5} /> : null}
        </button>
      ) : showMutedCheck ? (
        <span
          aria-hidden
          className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-sm bg-muted text-muted-foreground"
        >
          <Check className="size-3.5" strokeWidth={2.5} />
        </span>
      ) : (
        <span aria-hidden className="mt-0.5 size-5 shrink-0" />
      )}

      {/* Middle: title + description button, plus separate waiting prompt button (L5) */}
      <div className="min-w-0 flex-1">
        <button
          type="button"
          data-goal-row-key={item.key}
          aria-current={sideChatActive ? "true" : undefined}
          onClick={(event) => onOpen(item, event.currentTarget)}
          className="block w-full rounded-xs text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <span className={cn("block text-md leading-snug font-semibold break-words", completed ? "text-muted-foreground" : "text-foreground")}>
            {item.title}
          </span>
          {teamTab ? (
            <span className="mt-0.5 flex flex-wrap items-baseline gap-x-2 text-2sm text-muted-foreground">
              <span className="font-medium">{item.owner.name}</span>
              {description ? <span className="min-w-0 break-words">{description}</span> : null}
              {rightTag ? (
                <span className="text-xs text-subtle-foreground @min-[640px]/pane:hidden">
                  · {rightTag}
                </span>
              ) : null}
            </span>
          ) : description || rightTag ? (
            <span className="mt-0.5 block text-2sm break-words text-muted-foreground">
              {description}
              {rightTag ? (
                <span className="text-xs text-subtle-foreground @min-[640px]/pane:hidden">
                  {description ? ` · ${rightTag}` : rightTag}
                </span>
              ) : null}
            </span>
          ) : null}
        </button>

        {item.waiting ? (
          item.kind === "goal" ? (
            item.waiting.kind === "team_credits_ready" ? (
              item.mine ? (
                <button
                  type="button"
                  onClick={(event) => onOpen(item, event.currentTarget)}
                  className="mt-1 block rounded-xs text-left text-2sm font-medium break-words text-warning hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  {waitingText(item.waiting)}
                </button>
              ) : (
                <p className="mt-1 text-2sm break-words text-muted-foreground">
                  {waitingText(item.waiting)}
                </p>
              )
            ) : item.goal?.app === "slack" && item.sourceUrl && !(item.waiting.kind === "team_credits" && isAdmin) ? (
              <a
                href={item.sourceUrl}
                target="_blank"
                rel="noreferrer"
                className={cn(
                  "mt-1 inline-block rounded-xs text-2sm font-medium break-words hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                  item.waiting.tone === "danger"
                    ? "text-destructive"
                    : item.waiting.tone === "warning"
                      ? "text-warning"
                      : "text-muted-foreground",
                )}
              >
                {waitingText(item.waiting)}
              </a>
            ) : isWebOriginatedGoal(item.goal) && !(item.waiting.kind === "team_credits" && isAdmin) ? (
              <button
                type="button"
                onClick={(event) => onOpenChat(item.id, { focusWaiting: true, trigger: event.currentTarget })}
                className={cn(
                  "mt-1 block rounded-xs text-left text-2sm font-medium break-words hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                  item.waiting.tone === "danger"
                    ? "text-destructive"
                    : item.waiting.tone === "warning"
                      ? "text-warning"
                      : "text-muted-foreground",
                )}
              >
                {waitingText(item.waiting)}
              </button>
            ) : (
              <Link
                href={item.waiting.kind === "team_credits" && isAdmin ? "/billing" : `/goals/${item.id}`}
                className={cn(
                  "mt-1 inline-block rounded-xs text-2sm font-medium break-words hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                  item.waiting.tone === "danger"
                    ? "text-destructive"
                    : item.waiting.tone === "warning"
                      ? "text-warning"
                      : "text-muted-foreground",
                )}
              >
                {waitingText(item.waiting)}
              </Link>
            )
          ) : item.waiting.tone === "muted" ? (
            <p className="mt-1 text-2sm break-words text-muted-foreground">
              {waitingText(item.waiting)}
            </p>
          ) : (
            <button
              type="button"
              onClick={(event) => conversation ? onOpenChat(conversation, { focusWaiting: true, trigger: event.currentTarget }) : onOpen(item, event.currentTarget)}
              className={cn(
                "mt-1 block rounded-xs text-left text-2sm font-medium break-words hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                item.waiting.tone === "danger" ? "text-destructive" : "text-warning",
              )}
            >
              {waitingText(item.waiting)}
            </button>
          )
        ) : null}
      </div>

      {/* Right: source / visibility label (desktop) + hover/focus ··· menu */}
      <div className="flex shrink-0 items-center gap-2 pt-0.5">
        {sourceLabel ? (
          <span className="hidden max-w-36 truncate text-xs text-subtle-foreground @min-[640px]/pane:inline-flex">
            {sourceLabel}
          </span>
        ) : visibilityText ? (
          <span className="hidden items-center gap-1 text-xs text-subtle-foreground @min-[640px]/pane:inline-flex">
            <Users aria-hidden className="size-3.5" strokeWidth={1.7} />
            <span className="max-w-28 truncate">{visibilityText}</span>
          </span>
        ) : null}

        {showMenu ? (
          <DropdownMenu onOpenChange={setMenuOpen}>
            <DropdownMenuTrigger
              aria-label={t("rowActions")}
              className={cn(
                buttonVariants({ variant: "ghost", size: "icon-sm" }),
                "size-7 rounded-full text-muted-foreground opacity-0 transition-opacity duration-150 group-focus-within/row:opacity-100 group-hover/row:opacity-100 hover:text-foreground data-popup-open:opacity-100 pointer-coarse:opacity-100 @max-[640px]/pane:opacity-100",
              )}
            >
              <Ellipsis aria-hidden className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              {sourceUrl ? (
                <DropdownMenuItem onClick={() => window.open(sourceUrl, "_blank", "noopener,noreferrer")}>
                  {t(reminder?.channel === "slack" ? "unifiedGoalsActionDiscussSlack" : "unifiedGoalsActionDiscussTeams")}
                </DropdownMenuItem>
              ) : null}
              {conversation && !sideChatActive ? (
                <DropdownMenuItem onClick={() => onOpenChat(conversation)}>{t("unifiedGoalsActionDiscuss")}</DropdownMenuItem>
              ) : null}
              {!teamTab && canDiscuss && goal ? (
                isWebOriginatedGoal(goal) ? (
                  <DropdownMenuItem onClick={() => onOpenChat(goal.id, { focusWaiting: false })}>
                    {t("unifiedGoalsActionDiscuss")}
                  </DropdownMenuItem>
                ) : goal.app === "slack" && item.sourceUrl ? (
                  <DropdownMenuItem onClick={() => window.open(item.sourceUrl!, "_blank", "noopener,noreferrer")}>
                    {t("unifiedGoalsActionDiscussSlack")}
                  </DropdownMenuItem>
                ) : (
                  <DropdownMenuItem onClick={() => router.push(`/goals/${goal.id}`)}>
                    {t(goal.app === "slack" ? "unifiedGoalsActionDiscussSlack" : "unifiedGoalsActionDiscuss")}
                  </DropdownMenuItem>
                )
              ) : null}
              {!teamTab && canVisibility && goal ? (
                <DropdownMenuItem onClick={() => onVisibility(goal)}>
                  {t("unifiedGoalsActionVisibility")}
                </DropdownMenuItem>
              ) : null}
              {canCap && goal ? (
                <DropdownMenuItem onClick={() => onCap(goal.id)}>
                  {t("goalsCap")}
                </DropdownMenuItem>
              ) : null}
              {!teamTab && canHandover && goal ? (
                <DropdownMenuItem onClick={() => onHandover(goal)}>
                  {t("goalsHandover")}
                </DropdownMenuItem>
              ) : null}
              {canEditSchedule && reminder ? (
                <DropdownMenuItem onClick={() => onEditReminder(reminder)}>
                  <Pencil aria-hidden className="size-4" />
                  {t("remindersActionEdit")}
                </DropdownMenuItem>
              ) : null}
              {(canResumeAction || canCompleteAction || canReopenAction) &&
              (canDiscuss || canVisibility || canCap || canHandover || canEditSchedule) ? (
                <DropdownMenuSeparator />
              ) : null}
              {canResumeAction ? (
                <DropdownMenuItem onClick={() => onResume()}>
                  {t("remindersActionResume")}
                </DropdownMenuItem>
              ) : null}
              {canCompleteAction ? (
                <DropdownMenuItem disabled={item.sending} onClick={() => onToggleComplete(true)}>
                  <span>{t("unifiedGoalsActionMarkComplete")}
                    {item.sending ? <span className="block text-xs">{t("unifiedGoalsReminderSending")}</span> : null}
                  </span>
                </DropdownMenuItem>
              ) : null}
              {canReopenAction ? (
                <DropdownMenuItem onClick={() => onToggleComplete(false)}>
                  {t("unifiedGoalsActionReopen")}
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <span aria-hidden className="size-7 shrink-0" />
        )}
      </div>
    </li>
  );
}
