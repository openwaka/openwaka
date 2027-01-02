"use client";

import * as React from "react";
import Link from "next/link";
import { ExternalLink } from "lucide-react";
import { toast } from "sonner";

import { ChatMessages, ChatView, historyUrl, type ChatParts, type ChatPlace } from "@/components/chat-view";
import {
  GoalConversationFooter,
  useGoalChange,
  useGoalChatPolicy,
  useGoalConversation,
  useGoalStartingPoll,
  useNewGoalDraft,
} from "@/components/goal-conversation";
import { GoalHistoryNotice } from "@/components/goal-parts";
import { GoalCapDialog } from "@/components/goal-dialogs";
import { PageLoadError } from "@/components/page-header";
import { SideChatShell, useSideChatSplit } from "@/components/side-chat-shell";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatGoalSource, GoalShareStatus } from "@/components/unified-goal-shared";
import { useChatColumn } from "@/components/workbench-loading";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { goalRefreshInterval, useGoals, WATCH_SHARED_GOAL } from "@/hooks/use-goals";
import { trackProductEvent } from "@/lib/analytics/product-client";
import type { OrgGoalChange } from "@/lib/api/real-client";
import { errorCopyKey } from "@/lib/error-copy";
import type { GoalDetail } from "@/lib/goals";
import { useLocale } from "@/lib/i18n";
import type { Locale } from "@/lib/locale";
import { LoadError, loadErrorText, orgResources, useOrgResource } from "@/lib/org-data";
import { reminderQuestion } from "@/lib/reminder-question";
import { isWebOriginatedGoal } from "@/lib/unified-goals";

type TaskChat = { title: string; reschedule?: () => void };

type GoalSideChatContextValue = {
  task?: TaskChat;
  goal: GoalDetail | null;
  goalId: string | null;
  conversation: string;
  busy: boolean;
  change: (...inputs: OrgGoalChange[]) => Promise<string | null>;
  refresh: () => Promise<unknown>;
  focusWaiting: boolean;
  focusNonce: number;
  autoFocusComposer: boolean;
  sendingRef: React.RefObject<((kind: "message" | "answer") => "reschedule" | void) | null>;
  onCanStartOverChange?: (canStartOver: boolean) => void;
};

const GoalSideChatContext = React.createContext<GoalSideChatContextValue | null>(null);

const NO_POLL = { revalidateOnFocus: false, refreshInterval: 0 };

function formatSideChatAudience(goal: GoalDetail, locale: Locale, t: ReturnType<typeof useLocale>["t"]): string {
  if (goal.visibility === "org") return t("unifiedGoalsSideChatTeam");
  const people = goal.people ?? [];
  if (people.length === 0) return t("unifiedGoalsSideChatOnlyYou");
  const sep = locale === "zh" ? "、" : ", ";
  const list = goal.mine
    ? people.map((p) => p.name)
    : [goal.owner.name, ...people.map((p) => p.name)].filter((name, idx, arr) => Boolean(name) && arr.indexOf(name) === idx);
  if (list.length === 0) return t("unifiedGoalsSideChatOnlyYou");
  const shown = list.slice(0, 3).join(sep);
  const names = list.length > 3 ? `${shown} +${list.length - 3}` : shown;
  return t("unifiedGoalsSideChatPeople", { names });
}

/**
 * Right-side discussion panel for creating a new web goal (`goalId === null`) or discussing an existing
 * web-initiated goal (`goalId !== null`).
 * Reuses `ChatView` via `ChatPlace` and shares conversation & draft lifecycle with `GoalPane` / `NewGoal`
 * via `goal-conversation.tsx`. Keys the inner `ChatView` by `conversation` (not `goalId`) so when a newly
 * approved goal starts and the URL replaces `?chat=new` with `?chat={id}`, `ChatView` never remounts and
 * the streaming reply completes uninterrupted.
 */
export function GoalSideChat({
  goalId,
  linkedTalk = null,
  focusWaiting,
  focusNonce,
  sameGoalModalOpen,
  onClearLinkedTalk,
  onGoalStarted,
  onOpenGoalModal,
  onClose,
  onGoalUpdated,
  onReplaced,
}: {
  /** `null` when creating a new goal (`?chat=new`), or the existing goal ID (`?chat={goalId}`). */
  goalId: string | null;
  linkedTalk?: string | null;
  focusWaiting: boolean;
  focusNonce: number;
  /** True only when the Goal Detail Modal is currently open for this exact same `goalId` (avoids duplicate polling). */
  sameGoalModalOpen: boolean;
  onClearLinkedTalk?: () => void;
  onGoalStarted?: (goalId: string) => void;
  onOpenGoalModal: (goalId: string) => void;
  onClose: () => void;
  onGoalUpdated: () => Promise<unknown>;
  onReplaced: (newGoalId: string) => void;
}) {
  const { t, locale } = useLocale();
  const { orgId } = useWorkbenchOrg();
  const isNewMode = goalId === null;

  // Keeps the active draft conversation alive across the `?chat=new` -> `?chat={newGoalId}` transition
  // while `orgResources.goal(orgId, newGoalId)` fetches, guaranteeing zero ChatView remount.
  const [promoted, setPromoted] = React.useState<{ goalId: string; conversation: string } | null>(null);
  const [canStartOver, setCanStartOver] = React.useState(false);

  const draft = useNewGoalDraft({
    orgId: orgId ?? "",
    linked: isNewMode ? linkedTalk : null,
    onClearLinked: onClearLinkedTalk,
    onStarted: (newGoalId, conv) => {
      setPromoted({ goalId: newGoalId, conversation: conv });
      setCanStartOver(false);
      onGoalStarted?.(newGoalId);
    },
  });

  // Synchronously reconcile draft/promotion state when switching between `new` and existing goals.
  const [prevGoalId, setPrevGoalId] = React.useState(goalId);
  if (prevGoalId !== goalId) {
    setPrevGoalId(goalId);
    if (goalId === null) {
      setPromoted(null);
      setCanStartOver(false);
      draft.reset(linkedTalk);
    } else if (promoted && promoted.goalId !== goalId) {
      setPromoted(null);
      setCanStartOver(false);
    }
  }

  const isPromoted = Boolean(goalId && promoted?.goalId === goalId);
  const fetchGoalId = goalId ?? draft.startedGoalId;

  const { data, error, reload } = useOrgResource(
    orgId && fetchGoalId ? orgResources.goal(orgId, fetchGoalId) : null,
    sameGoalModalOpen ? NO_POLL : WATCH_SHARED_GOAL,
  );
  const goal = (fetchGoalId ? data?.goal : undefined) as GoalDetail | undefined;

  const replacedBy = goal?.replacedBy && goalId && goal.replacedBy !== goalId ? goal.replacedBy : null;
  React.useEffect(() => {
    if (replacedBy) onReplaced(replacedBy);
  }, [onReplaced, replacedBy]);

  const notFound = Boolean(fetchGoalId) && !isNewMode && !isPromoted && error instanceof LoadError && error.status === 404;

  if (notFound) {
    return (
      <SideChatShell
        title={t("goalsNotFoundTitle")}
        onClose={onClose}
        closeLabel={t("unifiedGoalsSideChatClose")}
        backLabel={t("unifiedGoalsSideChatBack")}
        ariaLabel={t("unifiedGoalsSideChatRegion")}
      >
        <div className="p-6">
          <p className="text-sm text-muted-foreground">{t("goalsNotFoundDesc")}</p>
          <div className="mt-4">
            <Button type="button" variant="outline" size="sm" onClick={onClose}>
              {t("close")}
            </Button>
          </div>
        </div>
      </SideChatShell>
    );
  }

  // Only show loading/error fallback when opening an existing goal directly (never during new-goal creation or promotion).
  if (!isNewMode && !isPromoted && (!goal || replacedBy)) {
    if (error) {
      return (
        <SideChatShell
          title={t("navGoals")}
          onClose={onClose}
          closeLabel={t("unifiedGoalsSideChatClose")}
          backLabel={t("unifiedGoalsSideChatBack")}
          ariaLabel={t("unifiedGoalsSideChatRegion")}
        >
          <div className="p-6">
            <PageLoadError error={loadErrorText(error)} onRetry={() => void reload()} />
          </div>
        </SideChatShell>
      );
    }
    return (
      <SideChatShell
        title={<Skeleton className="h-4 w-40" />}
        subtitle={<Skeleton className="mt-1 h-3 w-24" />}
        onClose={onClose}
        closeLabel={t("unifiedGoalsSideChatClose")}
        backLabel={t("unifiedGoalsSideChatBack")}
        ariaLabel={t("unifiedGoalsSideChatRegion")}
      >
        <div aria-busy="true" className="flex flex-1 flex-col gap-4 p-5">
          <Skeleton className="h-12 w-3/4 rounded-xl" />
          <Skeleton className="ml-auto h-10 w-1/2 rounded-xl" />
          <Skeleton className="h-16 w-4/5 rounded-xl" />
        </div>
      </SideChatShell>
    );
  }

  // Non-web goals (Slack / Teams) never open web chat in the right panel; offer their originating link or full page.
  if (goal && !isWebOriginatedGoal(goal)) {
    const sourceLabel = formatGoalSource(goal.source) ?? (goal.app === "slack" ? "Slack" : "Teams");
    return (
      <SideChatShell
        title={goal.title}
        subtitle={t("unifiedGoalsFromSource", { source: sourceLabel })}
        onTitleClick={sameGoalModalOpen ? undefined : () => onOpenGoalModal(goal.id)}
        titleButtonLabel={t("unifiedGoalsSideChatOpenGoal")}
        onClose={onClose}
        closeLabel={t("unifiedGoalsSideChatClose")}
        backLabel={t("unifiedGoalsSideChatBack")}
        ariaLabel={t("unifiedGoalsSideChatRegion")}
      >
        <div className="space-y-4 p-6">
          <p className="text-sm text-muted-foreground">
            {t("unifiedGoalsSideChatExternalNotice", { source: sourceLabel })}
          </p>
          <div className="flex flex-wrap gap-2">
            {goal.app === "slack" && goal.slackUrl ? (
              <a
                href={goal.slackUrl}
                target="_blank"
                rel="noreferrer"
                className={buttonVariants({ variant: "default", size: "sm" })}
              >
                {t("unifiedGoalsActionDiscussSlack")}
                <ExternalLink aria-hidden className="size-3.5" />
              </a>
            ) : (
              <Link
                href={`/goals/${encodeURIComponent(goal.id)}`}
                className={buttonVariants({ variant: "default", size: "sm" })}
              >
                {t("unifiedGoalsActionDiscuss")}
              </Link>
            )}
          </div>
        </div>
      </SideChatShell>
    );
  }

  const activeConversation = isNewMode
    ? draft.conversation
    : isPromoted
      ? (goal?.conversation ?? promoted!.conversation)
      : (goal?.conversation ?? null);

  const effectiveGoalId = fetchGoalId ?? null;
  const shellTitle = goal ? goal.title : t("goalsNewTitle");
  const shellSubtitle = goal ? formatSideChatAudience(goal, locale, t) : undefined;
  const showStartOver = isNewMode && !effectiveGoalId && canStartOver;

  return (
    <SideChatShell
      title={shellTitle}
      subtitle={shellSubtitle}
      onTitleClick={goal && !sameGoalModalOpen ? () => onOpenGoalModal(goal.id) : undefined}
      titleButtonLabel={t("unifiedGoalsSideChatOpenGoal")}
      headerAction={
        showStartOver ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-muted-foreground hover:text-foreground"
            onClick={draft.startAgain}
          >
            {t("goalsStartOver")}
          </Button>
        ) : undefined
      }
      onClose={onClose}
      closeLabel={t("unifiedGoalsSideChatClose")}
      backLabel={t("unifiedGoalsSideChatBack")}
      ariaLabel={t("unifiedGoalsSideChatRegion")}
    >
      {goal?.mine && (goal.historyLost || goal.partialHistory) && !sameGoalModalOpen && <div className="flex items-center gap-2 px-4 py-2">
        <GoalHistoryNotice goal={goal} />
        <Button size="sm" variant="outline" onClick={() => onOpenGoalModal(goal.id)}>{t("unifiedGoalsDeliverables")}</Button>
      </div>}
      {goal?.pendingShare && !sameGoalModalOpen && <GoalShareStatus goal={goal} refresh={reload} onRetry={() => onOpenGoalModal(goal.id)} />}
      {activeConversation && orgId ? (
        <GoalSideChatTalk
          key={activeConversation}
          orgId={orgId}
          conversation={activeConversation}
          goalId={effectiveGoalId}
          goal={goal ?? null}
          focusWaiting={focusWaiting}
          focusNonce={focusNonce}
          autoFocusComposer={isNewMode}
          reloadGoal={reload}
          onGoalUpdated={onGoalUpdated}
          onDraftHistory={isNewMode ? draft.onHistory : undefined}
          onCanStartOverChange={isNewMode ? setCanStartOver : undefined}
        />
      ) : (
        <div className="flex flex-1 items-center justify-center p-6 text-center text-sm text-muted-foreground">
          {t("unifiedGoalsSideChatEmpty")}
        </div>
      )}
    </SideChatShell>
  );
}

export function TaskSideChat({ orgId, conversation, reload, title, reschedule, focusWaiting, focusNonce, onClose, onUpdated }: {
  orgId: string;
  conversation: string;
  reload: () => Promise<unknown>;
  title: string;
  reschedule?: () => void;
  focusWaiting: boolean;
  focusNonce: number;
  onClose: () => void;
  onUpdated: () => Promise<unknown>;
}) {
  const { t } = useLocale();
  return (
    <SideChatShell title={title} subtitle={t("unifiedGoalsSideChatOnlyYou")} onClose={onClose}
      closeLabel={t("unifiedGoalsSideChatClose")} backLabel={t("unifiedGoalsSideChatBack")} ariaLabel={t("unifiedGoalsSideChatRegion")}>
      <GoalSideChatTalk orgId={orgId} conversation={conversation} goalId={null} goal={null}
        task={{ title, reschedule }} focusWaiting={focusWaiting} focusNonce={focusNonce} autoFocusComposer
        reloadGoal={reload} onGoalUpdated={onUpdated} />
    </SideChatShell>
  );
}

const SideChatConversation = (chat: ChatParts) => <GoalSideChatPane chat={chat} />;

function GoalSideChatTalk({
  task,
  orgId,
  conversation,
  goalId,
  goal,
  focusWaiting,
  focusNonce,
  autoFocusComposer,
  reloadGoal,
  onGoalUpdated,
  onDraftHistory,
  onCanStartOverChange,
}: {
  orgId: string;
  conversation: string;
  task?: TaskChat;
  goalId: string | null;
  goal: GoalDetail | null;
  focusWaiting: boolean;
  focusNonce: number;
  autoFocusComposer: boolean;
  reloadGoal: () => Promise<unknown>;
  onGoalUpdated: () => Promise<unknown>;
  onDraftHistory?: (history: { goalId?: string }, messages: number) => void;
  onCanStartOverChange?: (canStartOver: boolean) => void;
}) {
  const { t } = useLocale();
  const split = useSideChatSplit();
  const { reload: reloadList } = useGoals();
  const { busy, change } = useGoalChange(orgId, goalId, reloadGoal, onGoalUpdated);
  const { guest, colleague, closed, placeholder } = useGoalChatPolicy(goal, { focusWaiting });
  const sendingRef = React.useRef<GoalSideChatContextValue["sendingRef"]["current"]>(null);
  const sentRef = React.useRef(false);

  const hereRef = React.useRef(true);
  React.useEffect(() => {
    hereRef.current = true;
    return () => {
      hereRef.current = false;
    };
  }, []);

  function heard(history: { goalId?: string; messages?: unknown[] }) {
    const messages = history.messages?.length ?? 0;
    if (messages) sentRef.current = true;
    onDraftHistory?.(history, messages);
  }

  async function look() {
    const response = await fetch(historyUrl(conversation), { cache: "no-store" }).catch(() => null);
    const history = response?.ok ? (await response.json() as { goalId?: string; messages?: unknown[] }) : null;
    if (history && hereRef.current) heard(history);
    return history?.goalId;
  }

  const refresh = () =>
    Promise.all([
      goalId || task ? reloadGoal().catch(() => undefined) : look(),
      reloadList().catch(() => undefined),
      onGoalUpdated().catch(() => undefined),
    ]);

  async function refused(click?: boolean) {
    const [found] = await refresh();
    if (click && !task && !goalId && !found && hereRef.current) toast.error(t("errorConflict"));
  }

  const contextValue: GoalSideChatContextValue = {
    task,
    goal,
    goalId,
    conversation,
    busy,
    change,
    refresh,
    focusWaiting,
    focusNonce,
    autoFocusComposer,
    sendingRef,
    onCanStartOverChange,
  };

  const place: ChatPlace = {
    conversation,
    docked: split,
    Layout: SideChatConversation,
    loading: (
      <div aria-busy="true" className="flex flex-1 flex-col gap-4 p-5">
        <Skeleton className="h-12 w-3/4 rounded-xl" />
        <Skeleton className="ml-auto h-10 w-1/2 rounded-xl" />
      </div>
    ),
    failed: (retry) => (
      <div className="p-5">
        <PageLoadError message={t("chatLoadError")} onRetry={retry} />
      </div>
    ),
    placeholder: (approval) => (!goalId && !task && !sentRef.current ? t("goalsAskPlaceholder") : placeholder(approval)),
    onHistory: heard,
    historyInterval: goal ? goalRefreshInterval(goal) : undefined,
    onRefused: refused,
    guest,
    colleague,
    closed,
    onSend: (kind) => {
      if (sendingRef.current?.(kind) === "reschedule") return "reschedule";
      if (goalId || task || sentRef.current) return;
      sentRef.current = true;
      trackProductEvent("waka_goal_draft_started", { org_id: orgId });
    },
  };

  return (
    <GoalSideChatContext.Provider value={contextValue}>
      <ChatView key={goal && !goal.mine && goal.protectedHistory ? conversation + ":shared" : conversation} chatApps={[]} place={place} />
    </GoalSideChatContext.Provider>
  );
}

function GoalSideChatPane({ chat }: { chat: ChatParts }) {
  const ctx = React.useContext(GoalSideChatContext)!;
  const { goal, goalId, conversation, busy, change, focusWaiting, focusNonce, autoFocusComposer, sendingRef, onCanStartOverChange } = ctx;
  const { t, locale } = useLocale();
  const { orgId } = useWorkbenchOrg();
  const rootRef = React.useRef<HTMLDivElement>(null);
  const [acceptCapOpen, setAcceptCapOpen] = React.useState(false);
  const [answeredNonce, setAnsweredNonce] = React.useState<number>();

  const {
    capped, owner, prompts, openPrompt, working, turn, asked, mayAnswer, behind, written, shown, above, note, hasFooter, waitingMessageId,
  } = useGoalConversation({ goal, chat, refresh: ctx.refresh });

  const starting = useGoalStartingPoll({ goal, prompts, working, refresh: ctx.refresh });

  const talking = Boolean(goal || goalId || shown.length > 0 || chat.waiting);
  const allowStartOver = !goal && !goalId && talking && !(starting && (working || turn.looking));
  const reportStartOver = React.useEffectEvent((next: boolean) => onCanStartOverChange?.(next));
  React.useEffect(() => {
    reportStartOver(allowStartOver);
  }, [allowStartOver]);

  const highlightedId = focusWaiting ? waitingMessageId : null;

  // Focus the composer when opening a new-goal side chat (C1) or arriving from a waiting prompt (C3, E14).
  const focusedKeyRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    const key = focusWaiting && highlightedId
      ? `wait:${goal?.id ?? conversation}:${highlightedId}:${focusNonce}`
      : autoFocusComposer
        ? `new:${conversation}:${focusNonce}`
        : null;
    if (!key || focusedKeyRef.current === key) return;
    const textarea = rootRef.current?.querySelector<HTMLTextAreaElement>('textarea[name="message"]');
    if (!textarea) return;
    focusedKeyRef.current = key;
    window.requestAnimationFrame(() => {
      textarea.focus({ preventScroll: true });
    });
  }, [autoFocusComposer, conversation, focusNonce, focusWaiting, goal?.id, highlightedId]);

  const question = ctx.task?.reschedule && answeredNonce !== focusNonce && !working && openPrompt < 0;
  React.useLayoutEffect(() => {
    sendingRef.current = (kind) => {
      if (kind === "message" && question && ctx.task?.reschedule) {
        setAnsweredNonce(focusNonce);
        ctx.task.reschedule();
        return "reschedule";
      }
      if (goal && mayAnswer && (openPrompt >= 0 || asked)) {
        const approval = openPrompt >= 0 ? chat.prompts[openPrompt]!.prompt.kind === "approval" : goal.approval;
        trackProductEvent("waka_goal_answered", {
          org_id: orgId,
          kind: approval ? "approval" : "question",
          method: kind === "answer" ? "button" : "message",
          by: owner ? "participant" : "owner",
        });
      }
    };
  });

  const act = async (...inputs: OrgGoalChange[]) => {
    const code = await change(...inputs);
    if (code) toast.error(t(errorCopyKey(code)));
    return code;
  };
  const accept = async () => {
    const code = await change({ action: "accept" });
    if (code === "goal_cap_too_low") setAcceptCapOpen(true);
    else if (code) toast.error(t(errorCopyKey(code)));
  };
  const resume = async () => {
    const code = await change({ action: "resume" });
    if (code) toast.error(t(errorCopyKey(code)));
  };
  const raise = async (capCredits: number) => {
    const code = await change({ action: "cap", capCredits });
    if (code === "not_found") toast.error(t(errorCopyKey(code)));
    return code;
  };

  const isDraftEmpty = !ctx.task && !goal && !goalId && shown.length === 0 && !working;
  const isExistingEmpty = Boolean(goal || ctx.task) && shown.length === 0 && !working && !note && !goal?.offer && !goal?.takeOver && written.length === 0;
  const split = useSideChatSplit();
  const mainChatColumn = useChatColumn();
  const columnClass = split ? "px-6" : mainChatColumn;

  return (
    <div ref={rootRef} className="relative flex min-h-0 flex-1 flex-col" {...chat.drop}>
      {chat.dropping}
      {isDraftEmpty ? (
        <div className="flex min-h-0 flex-1 flex-col justify-center overflow-y-auto">
          <div className={split ? "w-full px-6 py-8" : `${mainChatColumn} py-8`}>
            <h2 className="text-lg leading-snug font-semibold text-foreground">{t("goalsAsk")}</h2>
            <p className="mt-1 text-2sm text-muted-foreground">{t("goalsAskFoot")}</p>
            <ul className="mt-5 divide-y divide-divider-subtle dark:divide-border">
              {(["goalsExampleCalls", "goalsExampleInvoices", "goalsExampleHire"] as const).map((key) => (
                <li key={key}>
                  <button
                    type="button"
                    onClick={() => {
                      chat.setDraft(t(key));
                      rootRef.current?.querySelector<HTMLTextAreaElement>('textarea[name="message"]')?.focus();
                    }}
                    className="w-full rounded-xs py-3 text-left text-sm leading-5 text-pretty text-muted-foreground transition-colors duration-150 hover:text-primary active:text-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  >
                    {t(key)}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : isExistingEmpty && !question ? (
        <div className="flex min-h-0 flex-1 items-center justify-center px-6 text-center">
          <p className="text-sm text-muted-foreground">{t("unifiedGoalsSideChatEmpty")}</p>
        </div>
      ) : (
        <ChatMessages
          {...chat}
          surface="goal"
          column={columnClass}
          label={ctx.task?.title ?? goal?.title ?? t("goalsNewTitle")}
          messages={[...shown.map(({ message }) => message), ...(question ? [{
            id: "reschedule", role: "assistant" as const, parts: [{ type: "text" as const, text: reminderQuestion[locale] }],
          }] : [])]}
          prompts={[...shown.map(({ prompt }) => prompt), ...(question ? [null] : [])]}
          waiting={chat.waiting && !behind}
          before={index => index <= shown.length ? above(index) : null}
          highlightedMessageId={highlightedId}
          focusMessageNonce={focusNonce}
        >
          {hasFooter ? (
            <GoalConversationFooter
              goal={goal}
              note={note}
              owner={owner}
              capped={capped}
              busy={busy}
              onRaise={raise}
              onResume={() => void resume()}
              onAccept={() => void accept()}
              onEndOffer={() => void act({ action: "offer", memberId: null })}
              resumeClassName="mt-3"
            />
          ) : null}
        </ChatMessages>
      )}
      <div className={split ? "shrink-0 px-6 pb-5" : `${mainChatColumn} shrink-0 pb-4`}>
        {chat.composer}
      </div>
      {goal?.credits ? (
        <GoalCapDialog
          open={acceptCapOpen}
          credits={{ used: 0, cap: goal.credits.cap }}
          busy={busy}
          onClose={() => setAcceptCapOpen(false)}
          onSave={(capCredits) => change({ action: "accept", capCredits })}
        />
      ) : null}
    </div>
  );
}
