"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ExternalLink, History, Play, X } from "lucide-react";
import { toast } from "sonner";
import type { UIMessage } from "ai";

import { authorOf, ChatLine, ChatMessages, ChatView, textOf, type ChatParts, type ChatPlace } from "@/components/chat-view";
import { GoalCapDialog, GoalCapForm } from "@/components/goal-dialogs";
import { goalCapped, goalEnded, goalRests, visibleGoalLogLines } from "@/components/goal-parts";
import { Markdown } from "@/components/markdown";
import { PageLoadError } from "@/components/page-header";
import { SideChatShell, useSideChatSplit } from "@/components/side-chat-shell";
import { useCredits } from "@/components/starter-reward";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatGoalSource } from "@/components/unified-goal-shared";
import { useChatColumn } from "@/components/workbench-loading";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { goalRefreshInterval, useGoals, WATCH_GOAL } from "@/hooks/use-goals";
import { useMemberTimeZone } from "@/hooks/use-member-time-zone";
import { useNow } from "@/hooks/use-now";
import { trackProductEvent } from "@/lib/analytics/product-client";
import { changeOrgGoal, type OrgGoalChange } from "@/lib/api/real-client";
import { errorCopyKey } from "@/lib/error-copy";
import { between, dateLabel, dayKey, headline, plain } from "@/lib/goal-days";
import type { GoalDetail } from "@/lib/goals";
import { useLocale } from "@/lib/i18n";
import type { Locale } from "@/lib/locale";
import { LoadError, loadErrorText, orgResources, useOrgResource } from "@/lib/org-data";
import { findWaitingMessageId, isWebOriginatedGoal } from "@/lib/unified-goals";
import { webBatchCard } from "@waka/protocol/batch-selection";
import { asksEveryone, parseApprovalCardContent, webReplyPrefix, type ChatPromptParts, type ResolvedMessagePrompt } from "@waka/protocol/web-chat";

type GoalSideChatContextValue = {
  goal: GoalDetail;
  busy: boolean;
  change: (...inputs: OrgGoalChange[]) => Promise<string | null>;
  refresh: () => Promise<unknown>;
  focusWaiting: boolean;
  focusNonce: number;
  sendingRef: React.RefObject<((kind: "message" | "answer") => void) | null>;
};

const GoalSideChatContext = React.createContext<GoalSideChatContextValue | null>(null);

const NO_POLL = { revalidateOnFocus: false, refreshInterval: 0 };

function promptTitle({ kind, body }: ChatPromptParts, locale: Locale) {
  const batch = webBatchCard(body);
  return batch ? plain(batch.heading) : kind === "choice" ? headline(body.replace(/\\$/gm, ""), locale) : parseApprovalCardContent(body).heading;
}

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

type GoalLine = { at: number; text: string; end?: boolean };

/**
 * Right-side discussion panel for an existing web-initiated goal (PRD C1–C4, C8, C10, C12).
 * Reuses `ChatView` via `ChatPlace` (no duplicated chat logic) and coordinates a single SWR refresh when the
 * Goal Detail Modal is open for the same goal.
 */
export function GoalSideChat({
  goalId,
  focusWaiting,
  focusNonce,
  sameGoalModalOpen,
  onOpenGoalModal,
  onClose,
  onGoalUpdated,
  onReplaced,
}: {
  goalId: string;
  focusWaiting: boolean;
  focusNonce: number;
  /** True only when the Goal Detail Modal is currently open for this exact same `goalId` (avoids duplicate polling). */
  sameGoalModalOpen: boolean;
  onOpenGoalModal: (goalId: string) => void;
  onClose: () => void;
  onGoalUpdated: () => Promise<unknown>;
  onReplaced: (newGoalId: string) => void;
}) {
  const { t, locale } = useLocale();
  const { orgId } = useWorkbenchOrg();

  const { data, error, reload } = useOrgResource(
    orgId ? orgResources.goal(orgId, goalId) : null,
    sameGoalModalOpen ? NO_POLL : WATCH_GOAL,
  );
  const goal = data?.goal as GoalDetail | undefined;

  const replacedBy = goal?.replacedBy && goal.replacedBy !== goalId ? goal.replacedBy : null;
  React.useEffect(() => {
    if (replacedBy) onReplaced(replacedBy);
  }, [onReplaced, replacedBy]);

  const notFound = error instanceof LoadError && error.status === 404;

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

  if (!goal || replacedBy) {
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
  if (!isWebOriginatedGoal(goal)) {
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

  return (
    <SideChatShell
      title={goal.title}
      subtitle={formatSideChatAudience(goal, locale, t)}
      onTitleClick={sameGoalModalOpen ? undefined : () => onOpenGoalModal(goal.id)}
      titleButtonLabel={t("unifiedGoalsSideChatOpenGoal")}
      onClose={onClose}
      closeLabel={t("unifiedGoalsSideChatClose")}
      backLabel={t("unifiedGoalsSideChatBack")}
      ariaLabel={t("unifiedGoalsSideChatRegion")}
    >
      <GoalSideChatTalk
        orgId={orgId!}
        goal={goal}
        focusWaiting={focusWaiting}
        focusNonce={focusNonce}
        reloadGoal={reload}
        onGoalUpdated={onGoalUpdated}
      />
    </SideChatShell>
  );
}

const SideChatConversation = (chat: ChatParts) => <GoalSideChatPane chat={chat} />;

function GoalSideChatTalk({
  orgId,
  goal,
  focusWaiting,
  focusNonce,
  reloadGoal,
  onGoalUpdated,
}: {
  orgId: string;
  goal: GoalDetail;
  focusWaiting: boolean;
  focusNonce: number;
  reloadGoal: () => Promise<unknown>;
  onGoalUpdated: () => Promise<unknown>;
}) {
  const { t } = useLocale();
  const router = useRouter();
  const split = useSideChatSplit();
  const { reload: reloadList } = useGoals();
  const [busy, setBusy] = React.useState(false);
  const sendingRef = React.useRef<GoalSideChatContextValue["sendingRef"]["current"]>(null);

  const guest = !goal.mine;
  const people = goal.people;
  const colleague = React.useCallback(
    (message: UIMessage) => {
      const author = authorOf(message);
      return (
        message.role === "user" &&
        (guest ? !author || Boolean(people?.some(({ memberId }) => memberId === author.memberId)) : Boolean(author))
      );
    },
    [guest, people],
  );

  const refresh = React.useCallback(
    () => Promise.all([reloadGoal().catch(() => undefined), reloadList().catch(() => undefined), onGoalUpdated().catch(() => undefined)]),
    [onGoalUpdated, reloadGoal, reloadList],
  );

  const change = React.useCallback(
    async (...inputs: OrgGoalChange[]): Promise<string | null> => {
      setBusy(true);
      let refused: string | null = null;
      for (const input of inputs) {
        const { status, body } = await changeOrgGoal(orgId, goal.id, input);
        if (status === 200) {
          if (typeof body.goalId === "string") router.push(`/goals/${body.goalId}`);
          continue;
        }
        refused = typeof body.error === "string" ? body.error : `HTTP ${status}`;
        break;
      }
      await refresh();
      setBusy(false);
      return refused;
    },
    [goal.id, orgId, refresh, router],
  );

  const closed = !guest
    ? null
    : goal.takeOver
      ? t("goalsClosedLeft")
      : goalEnded(goal)
        ? t("goalsClosedEnded")
        : goal.access === "team"
          ? t("goalsClosedTeam", { name: goal.owner.name })
          : goal.state === "paused"
            ? t("goalsClosedPaused", { name: goal.owner.name })
            : null;

  const contextValue = React.useMemo<GoalSideChatContextValue>(
    () => ({ goal, busy, change, refresh, focusWaiting, focusNonce, sendingRef }),
    [busy, change, focusNonce, focusWaiting, goal, refresh],
  );

  if (!goal.conversation) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-center text-sm text-muted-foreground">
        {t("unifiedGoalsSideChatEmpty")}
      </div>
    );
  }

  const place: ChatPlace = {
    conversation: goal.conversation,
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
    placeholder: (approval) =>
      t(
        goalEnded(goal)
          ? "goalsEndedPlaceholder"
          : approval && goal.state !== "paused"
            ? "goalsChangePlaceholder"
            : focusWaiting && goal.state === "waiting"
              ? "unifiedGoalsSideChatAnswerPlaceholder"
              : "chatPlaceholder",
      ),
    historyInterval: goalRefreshInterval(goal),
    onRefused: refresh,
    guest,
    colleague,
    closed,
    onSend: (kind) => {
      sendingRef.current?.(kind);
    },
  };

  return (
    <GoalSideChatContext.Provider value={contextValue}>
      <ChatView key={goal.conversation} chatApps={[]} place={place} />
    </GoalSideChatContext.Provider>
  );
}

function SideCapRow({
  credits: { used, cap },
  busy,
  onRaise,
}: {
  credits: { used: number; cap: number };
  busy: boolean;
  onRaise: (cap: number) => Promise<string | null>;
}) {
  const { t } = useLocale();
  const more = (Math.max(cap, used) * 4) / 3;
  const round = 10 ** Math.max(0, Math.floor(Math.log10(more)) - 1);
  return (
    <GoalCapForm
      used={used}
      start={Math.ceil(Math.round(more) / round) * round}
      busy={busy}
      onSave={onRaise}
      fieldClassName="w-28"
    >
      {(field, error) => (
        <>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {field}
            <span className="mr-2 text-muted-foreground">{t("goalsCreditsUnit")}</span>
            <Button type="submit" disabled={busy} focusableWhenDisabled>
              {t("goalsCapRaise")}
            </Button>
          </div>
          {error}
        </>
      )}
    </GoalCapForm>
  );
}

function GoalSideChatPane({ chat }: { chat: ChatParts }) {
  const ctx = React.useContext(GoalSideChatContext)!;
  const { goal, busy, change, focusWaiting, focusNonce, sendingRef } = ctx;
  const { t, locale } = useLocale();
  const { orgId } = useWorkbenchOrg();
  const credits = useCredits();
  const timeZone = useMemberTimeZone();
  const now = useNow();
  const rootRef = React.useRef<HTMLDivElement>(null);
  const [acceptCapOpen, setAcceptCapOpen] = React.useState(false);

  const ended = goalEnded(goal);
  const capped = goalCapped(goal);
  const owner = !goal.mine ? goal.owner.name : null;
  const reader = goal.access === "team" && !goal.takeOver;

  const messages = chat.messages;
  const asksInCheck = (index: number) => messages[index]!.id.startsWith(webReplyPrefix(""));
  const rests = (index: number) => goalRests(goal) && asksInCheck(index);
  const passedBy = (index: number) => {
    const next = asksInCheck(index) && messages.find((message, at) => at > index && message.role === "user" && !chat.aside(at));
    return Boolean(next && messages.some((message) => message.id.startsWith(webReplyPrefix(next.id))));
  };
  const open = (item: ResolvedMessagePrompt | null) => Boolean(item && (!item.disabled || Boolean(item.paused)));
  const prompts = chat.prompts.map((item, index): ResolvedMessagePrompt | null => {
    if (!item) return null;
    const seen = { ...item, ...(owner && { owner }), ...(passedBy(index) && { selectedLabel: null }) };
    if (!open(item) || (!owner && !rests(index))) return seen;
    if (item.prompt.kind === "choice" && !webBatchCard(item.prompt.body)) return null;
    return { ...seen, disabled: true, paused: !(ended && rests(index)), readOnly: true };
  });

  const held =
    owner || goal.state === "paused"
      ? chat.prompts.findLastIndex((item, index) => (owner ? open(item) : Boolean(item && !item.disabled && rests(index))))
      : -1;
  const openPrompt = owner
    ? held >= 0 && !rests(held) && (goal.state === "waiting" || !chat.waiting)
      ? held
      : -1
    : prompts.findLastIndex((item) => Boolean(item && !item.disabled && !item.prompt.goal));
  const working = chat.waiting || Boolean(chat.writing);

  // Refresh the goal detail and list as soon as a turn completes so the Goal Detail Modal updates live (C4).
  const refresh = React.useEffectEvent(ctx.refresh);
  const [turn, setTurn] = React.useState({ working, looking: false });
  if (turn.working !== working) setTurn({ working, looking: !working });
  React.useEffect(() => {
    if (turn.looking) {
      void refresh().finally(() => setTurn((current) => (current === turn ? { ...turn, looking: false } : current)));
    }
  }, [turn]);

  const asked = goal.state === "waiting" && openPrompt < 0 ? goal.waitingFor ?? "" : "";
  const sentAt = (message: UIMessage) => Date.parse((message.metadata as { at?: string } | undefined)?.at ?? "") || now;
  const inWait = (message?: UIMessage) =>
    message?.role === "assistant" && !(sentAt(message) < Date.parse(goal.waitingSince ?? "") - 60_000);
  const askedIn = asked
    ? messages.findLastIndex((message) => inWait(message) && plain(textOf(message)).includes(headline(asked, locale)))
    : -1;
  const last = messages.findLast(({ role }) => role === "assistant");
  const unsaid = Boolean(asked) && askedIn < 0 && !(inWait(last) && /？|\?(?!\S*[\w=])/.test(plain(textOf(last!))));
  const mayAnswer = !owner || (!reader && (openPrompt >= 0 ? asksEveryone({ text: textOf(messages[openPrompt]!) }) : Boolean(asked && !goal.approval)));
  const behind = !mayAnswer && (openPrompt >= 0 || goal.state === "waiting");

  const resultReplies = messages
    .filter((message) => message.id.endsWith(":result"))
    .map((message) => {
      const parsed = Date.parse((message.metadata as { at?: string } | undefined)?.at ?? "");
      return { at: Number.isNaN(parsed) ? null : parsed, text: textOf(message) };
    });
  const written: GoalLine[] = visibleGoalLogLines(goal.log ?? [], resultReplies, goal.result);
  const shown = messages.map((message, index): { message: UIMessage; prompt: ResolvedMessagePrompt | null; at: number } => ({
    message,
    prompt: prompts[index] ?? null,
    at: sentAt(message),
  }));
  const say = (index: number, text: string, at: number) => {
    shown.splice(index, 0, { message: { id: "goal", role: "assistant", parts: [{ type: "text", text }] }, prompt: null, at });
  };
  if (ended) {
    const over = Date.parse(goal.endedAt!);
    const next = shown.findIndex(({ message, at }) => message.role === "user" && at > over);
    let end = next < 0 ? shown.length : next;
    const result = goal.result;
    if (result && !messages.some((message) => message.id.endsWith(":result") || (message.role === "assistant" && plain(textOf(message)).includes(plain(result))))) {
      say(end++, result, over);
    }
    const done = goal.state === "done";
    const time = dateLabel(over, timeZone, locale);
    written.push({
      at: Math.max(over, ...shown.slice(0, end).map(({ at }) => at)),
      end: true,
      text: goal.credits
        ? t(done ? "goalsDoneUsed" : "goalsStoppedUsed", { time, used: credits(goal.credits.used) })
        : t(done ? "goalsDoneOn" : "goalsStoppedOn", { time }),
    });
  } else if (unsaid) {
    const before = working || turn.looking ? messages.findLastIndex(({ role }) => role === "user") : messages.length;
    say(
      messages.findLastIndex(({ role }, index) => role === "assistant" && index < before) + 1,
      asked,
      Math.max(Date.parse(goal.waitingSince ?? "") || 0, written.at(-1)?.at ?? 0) + 1,
    );
  }

  const shownOpenPrompt = openPrompt >= 0 ? shown.findIndex((entry) => entry.message.id === messages[openPrompt]?.id) : -1;
  const waitingMessageId = focusWaiting
    ? findWaitingMessageId({
        messages: shown.map(({ message, at }) => ({ id: message.id, role: message.role, text: textOf(message), at })),
        goal,
        openPromptIndex: shownOpenPrompt,
        locale,
      })
    : null;

  // Focus the composer once when arriving from a waiting prompt (PRD C3, E14).
  const focusedKeyRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!focusWaiting || !waitingMessageId) return;
    const key = `${goal.id}:${waitingMessageId}:${focusNonce}`;
    if (focusedKeyRef.current === key) return;
    const textarea = rootRef.current?.querySelector<HTMLTextAreaElement>('textarea[name="message"]');
    if (!textarea) return;
    focusedKeyRef.current = key;
    window.requestAnimationFrame(() => {
      textarea.focus({ preventScroll: true });
    });
  }, [focusNonce, focusWaiting, goal.id, waitingMessageId]);

  React.useLayoutEffect(() => {
    sendingRef.current = (kind) => {
      if (mayAnswer && (openPrompt >= 0 || asked)) {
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

  const lines = between(shown.map(({ at }) => at), written, now, timeZone);
  const above = (index: number) => {
    const earlier = !index && goal.earlier;
    if (!lines[index]!.length && !earlier) return null;
    return (
      <>
        {earlier ? (
          <ChatLine icon={History} className="mt-0">
            <Link href={`/goals/${earlier}`} className="underline underline-offset-4 hover:text-foreground">
              {t("goalsEarlier")}
            </Link>
          </ChatLine>
        ) : null}
        {lines[index]!.map(({ at, line }, position) => {
          if (!line) {
            return (
              <p key={`day-${at}`} className="text-center text-xs text-muted-foreground">
                {dayKey(at, timeZone) === dayKey(now, timeZone) ? t("goalsToday") : dateLabel(at, timeZone, locale)}
              </p>
            );
          }
          return (
            <ChatLine
              key={`${position}-${at}`}
              icon={line.end && goal.state === "stopped" ? X : undefined}
              className={!index && !position && !earlier ? "mt-0" : undefined}
            >
              {line.end ? line.text : <Markdown source={line.text} className="leading-5 text-inherit [&_p]:my-0" />}
            </ChatLine>
          );
        })}
      </>
    );
  };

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

  const note = ended || goal.takeOver
    ? null
    : capped
      ? t("goalsCapOut", { cap: credits(goal.credits!.cap) })
      : owner
        ? !reader && (openPrompt >= 0 || goal.state === "waiting")
          ? mayAnswer
            ? t("goalsYouCanAnswer")
            : t("goalsWaitsForOwner", { name: owner })
          : null
        : goal.state !== "paused"
          ? null
          : held >= 0
            ? t("goalsPausedHeld", { title: promptTitle(chat.prompts[held]!.prompt, locale) })
            : t("goalsPausedWhy");

  const isEmpty = shown.length === 0 && !working && !note && !goal.offer && !goal.takeOver && written.length === 0;
  const split = useSideChatSplit();
  const mainChatColumn = useChatColumn();
  const columnClass = split ? "px-4" : mainChatColumn;

  return (
    <div ref={rootRef} className="relative flex min-h-0 flex-1 flex-col" {...chat.drop}>
      {chat.dropping}
      {isEmpty ? (
        <div className="flex min-h-0 flex-1 items-center justify-center px-6 text-center">
          <p className="text-sm text-muted-foreground">{t("unifiedGoalsSideChatEmpty")}</p>
        </div>
      ) : (
        <ChatMessages
          {...chat}
          surface="goal"
          column={columnClass}
          label={goal.title}
          messages={shown.map(({ message }) => message)}
          prompts={shown.map(({ prompt }) => prompt)}
          waiting={chat.waiting && !behind}
          before={above}
          highlightedMessageId={waitingMessageId}
          focusMessageNonce={focusNonce}
        >
          {note || goal.offer || goal.takeOver ? (
            <>
              {note ? (
                <div>
                  <p>{note}</p>
                  {owner ? null : capped && goal.credits ? (
                    <div className="mt-3">
                      <SideCapRow credits={goal.credits} busy={busy} onRaise={raise} />
                    </div>
                  ) : goal.state === "paused" ? (
                    <Button disabled={busy} focusableWhenDisabled className="mt-3" onClick={() => void resume()}>
                      <Play fill="currentColor" strokeWidth={0} />
                      {t("remindersActionResume")}
                    </Button>
                  ) : null}
                </div>
              ) : null}
              {goal.offer ? (
                owner ? (
                  <div>
                    <p className="text-pretty">{t("goalsOffer", { name: owner })}</p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button disabled={busy} focusableWhenDisabled onClick={() => void accept()}>
                        {t("goalsOfferAccept")}
                      </Button>
                      <Button variant="outline" disabled={busy} focusableWhenDisabled onClick={() => void act({ action: "offer", memberId: null })}>
                        {t("goalsOfferDecline")}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <p>
                    {t("goalsOffered", { name: goal.offer.name })}{" "}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void act({ action: "offer", memberId: null })}
                      className="rounded-xs text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                    >
                      {t("goalsOfferTakeBack")}
                    </button>
                  </p>
                )
              ) : goal.takeOver ? (
                <div>
                  <p className="text-pretty">
                    {goal.takeOver === "returned" ? t("goalsReturnedDesc") : t("goalsTakeOverDesc", { name: goal.owner.name })}
                  </p>
                  <div className="mt-3">
                    <Button disabled={busy} focusableWhenDisabled onClick={() => void accept()}>
                      {t(goal.takeOver === "returned" ? "remindersActionResume" : "goalsTakeOver")}
                    </Button>
                  </div>
                </div>
              ) : null}
            </>
          ) : null}
        </ChatMessages>
      )}
      <div className={split ? "shrink-0 px-4 pb-4" : `${mainChatColumn} shrink-0 pb-4`}>
        {chat.composer}
      </div>
      {goal.credits ? (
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
