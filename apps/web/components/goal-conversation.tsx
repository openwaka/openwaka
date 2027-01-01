"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { History, Play, X } from "lucide-react";
import { toast } from "sonner";
import type { UIMessage } from "ai";

import { authorOf, ChatLine, historyUrl, textOf, type ChatParts } from "@/components/chat-view";
import { GoalCapForm } from "@/components/goal-dialogs";
import { GoalLink, goalCapped, goalEnded, goalRests, visibleGoalLogLines } from "@/components/goal-parts";
import { Markdown } from "@/components/markdown";
import { useCredits } from "@/components/starter-reward";
import { Button } from "@/components/ui/button";
import { useGoals } from "@/hooks/use-goals";
import { useMemberTimeZone } from "@/hooks/use-member-time-zone";
import { useNow } from "@/hooks/use-now";
import { trackProductEvent } from "@/lib/analytics/product-client";
import { changeOrgGoal, type OrgGoalChange } from "@/lib/api/real-client";
import { between, dateLabel, dayKey, headline, plain } from "@/lib/goal-days";
import { endGoalDraft, goalDraft, keepDraft, startOver } from "@/lib/goal-draft";
import type { GoalDetail } from "@/lib/goals";
import { useLocale } from "@/lib/i18n";
import type { Locale } from "@/lib/locale";
import { findWaitingMessageId, matchWaitingAssistantMessage } from "@/lib/unified-goals";
import { webBatchCard } from "@waka/protocol/batch-selection";
import { planAnswer } from "@waka/protocol/goal-plan";
import { asksEveryone, parseApprovalCardContent, webReplyPrefix, type ChatPromptParts, type ResolvedMessagePrompt } from "@waka/protocol/web-chat";

/** What a card or question asks, in one line. */
function promptTitle({ kind, body }: ChatPromptParts, locale: Locale) {
  const batch = webBatchCard(body);
  return batch ? plain(batch.heading) : kind === "choice" ? headline(body.replace(/\\$/gm, ""), locale) : parseApprovalCardContent(body).heading;
}

/**
 * Shared draft-conversation lifecycle for creating a new goal (used by both the full-page `/goals/new` view
 * and the right-side new-goal chat). Keeps draft persistence, Start Over + Undo deletion, cross-tab detection,
 * and analytics strictly in one place.
 */
export function useNewGoalDraft({
  orgId,
  linked,
  onClearLinked,
  onStarted,
}: {
  orgId: string;
  linked: string | null;
  /** Called when a linked `?talk=` draft is discarded so the URL stops pointing to it. */
  onClearLinked?: () => void;
  /** Called once when the draft conversation produces a started `goalId`. */
  onStarted: (goalId: string, conversation: string) => void;
}) {
  const { t } = useLocale();
  const [conversation, setConversation] = React.useState(() => linked ?? goalDraft(orgId));
  const [startedGoalId, setStartedGoalId] = React.useState<string | null>(null);
  const [prevLinked, setPrevLinked] = React.useState(linked);
  const openedConversationRef = React.useRef<string | null>(null);

  // The open draft follows the address while nothing has started: a `?talk=` link opens that draft, and without one
  // it is this browser's own, the same one a reload opens.
  if (prevLinked !== linked) {
    setPrevLinked(linked);
    if (!startedGoalId) setConversation(linked ?? goalDraft(orgId));
  }

  const again = () => {
    if (linked) onClearLinked?.();
    setConversation(startOver(orgId));
  };

  /** Reset draft state when re-entering new-goal mode after a previous goal started in the same mounted panel. */
  const reset = (nextLinked: string | null = null) => {
    setStartedGoalId(null);
    setPrevLinked(nextLinked);
    setConversation(nextLinked ?? goalDraft(orgId));
  };

  const startAgain = () => {
    const dropped = conversation;
    let undone = false;
    again();
    // Nobody finds the dropped talk again, so nothing goes on waiting there.
    const drop = () => {
      if (undone) return;
      void fetch(historyUrl(dropped), { method: "DELETE" }).catch(() => undefined);
    };
    toast(t("goalsStartedOver"), {
      action: {
        label: t("skillsUndo"),
        onClick: () => {
          undone = true;
          keepDraft(orgId, dropped);
          openedConversationRef.current = null;
          setConversation(dropped);
        },
      },
      onAutoClose: drop,
      onDismiss: drop,
    });
  };

  const onHistory = (history: { goalId?: string }, messages: number) => {
    const first = openedConversationRef.current !== conversation;
    openedConversationRef.current = conversation;
    // The goal started in another tab or as this page was left, so a new goal is another talk. A link leads to the goal instead.
    if (first && history.goalId && conversation !== linked) return again();
    if (first && !history.goalId) trackProductEvent("waka_goal_draft_opened", { org_id: orgId, resumed: messages > 0 });
    if (!history.goalId || startedGoalId) return;
    endGoalDraft(orgId, conversation);
    setStartedGoalId(history.goalId);
    onStarted(history.goalId, conversation);
  };

  return { conversation, startedGoalId, startAgain, reset, onHistory };
}

/**
 * While an approved goal plan is still starting, poll `refresh` every 1.5s so the UI detects
 * the newly created `goalId` before the streaming reply ends. Shared by `GoalPane` and `GoalSideChatPane`.
 */
export function useGoalStartingPoll({
  goal,
  prompts,
  working,
  refresh,
}: {
  goal: GoalDetail | null;
  prompts: readonly (ResolvedMessagePrompt | null)[];
  working: boolean;
  refresh: () => Promise<unknown>;
}): boolean {
  const refreshEvent = React.useEffectEvent(refresh);
  const plans = prompts.filter((item) => item?.prompt.goal);
  const starting = !goal && plans.length > 0 && Boolean(planAnswer(plans.at(-1)!)?.approved);
  React.useEffect(() => {
    if (!starting || !working) return;
    const timer = window.setInterval(() => {
      void refreshEvent();
    }, 1_500);
    return () => window.clearInterval(timer);
  }, [starting, working]);
  return starting;
}

/** Shared mutation helper for goal changes across full-page and side-chat goal views. */
export function useGoalChange(
  orgId: string,
  goalId: string | null,
  reload: () => Promise<unknown>,
  onChanged?: () => Promise<unknown>,
) {
  const router = useRouter();
  const { reload: reloadList } = useGoals();
  const [busy, setBusy] = React.useState(false);
  const change = React.useCallback(
    async (...inputs: OrgGoalChange[]): Promise<string | null> => {
      setBusy(true);
      let refused: string | null = null;
      for (const input of inputs) {
        const { status, body } = await changeOrgGoal(orgId, goalId!, input);
        if (status === 200) {
          // Whoever takes a goal over goes on in the new one.
          if (typeof body.goalId === "string") router.push(`/goals/${body.goalId}`);
          continue;
        }
        refused = typeof body.error === "string" ? body.error : `HTTP ${status}`;
        break;
      }
      // A refusal means the goal changed elsewhere, so show its state either way.
      await reload().catch(() => undefined);
      void reloadList().catch(() => undefined);
      if (onChanged) void onChanged().catch(() => undefined);
      setBusy(false);
      return refused;
    },
    [goalId, onChanged, orgId, reload, reloadList, router],
  );
  return { busy, change };
}

/** Shared audience, colleague-author, read-only `closed`, and composer placeholder policy for a goal conversation. */
export function useGoalChatPolicy(
  goal: GoalDetail | null,
  options?: { focusWaiting?: boolean },
) {
  const { t } = useLocale();
  const guest = Boolean(goal && !goal.mine);
  const people = goal?.people;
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
  const closed = !guest || !goal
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
  const focusWaiting = options?.focusWaiting === true;
  const placeholder = (approval: boolean) =>
    t(
      goal && goalEnded(goal)
        ? "goalsEndedPlaceholder"
        : approval && goal?.state !== "paused"
          ? "goalsChangePlaceholder"
          : focusWaiting && goal?.state === "waiting"
            ? "unifiedGoalsSideChatAnswerPlaceholder"
            : "chatPlaceholder",
    );
  return { guest, colleague, closed, placeholder };
}

/** Something between the messages, at its time. `end` is the line that says how the goal ended. */
type GoalLine = { at: number; text: string; end?: boolean };

/**
 * Shared state and message-timeline builder for a goal conversation (used by both the full-page `GoalPane`
 * and the docked `GoalSideChatPane`). Keeps prompt permissions, waiting-question detection, log interleaving,
 * turn-end refresh, and status notes strictly in one place.
 */
export function useGoalConversation({
  goal,
  chat,
  refresh,
  report = false,
}: {
  goal: GoalDetail | null;
  chat: ChatParts | null;
  refresh: () => Promise<unknown>;
  /** True for non-web Slack report views on the full goal page. */
  report?: boolean;
}) {
  const { t, locale } = useLocale();
  const credits = useCredits();
  const timeZone = useMemberTimeZone();
  const now = useNow();

  const ended = Boolean(goal && goalEnded(goal));
  const capped = Boolean(goal && goalCapped(goal));
  /** Whom everything here waits for, on the page of someone else. */
  const owner = goal && !goal.mine ? goal.owner.name : null;
  /** The whole team can read this goal and this reader was not added, so they cannot write or answer. */
  const reader = goal?.access === "team" && !goal.takeOver;

  const messages = chat?.messages ?? [];
  const asksInCheck = (index: number) => messages[index]!.id.startsWith(webReplyPrefix(""));
  /** While the goal is paused or after its end nobody can answer what a check asked. A card the member's own message led to stays open. */
  const rests = (index: number) => Boolean(goal && goalRests(goal) && asksInCheck(index));
  /** Words written while the goal is paused reach Waka as a message with a reply of its own, so "Approve" approved nothing. */
  const passedBy = (index: number) => {
    const next = asksInCheck(index) && messages.find((message, at) => at > index && message.role === "user" && !chat!.aside(at));
    return Boolean(next && messages.some((message) => message.id.startsWith(webReplyPrefix(next.id))));
  };
  const open = (item: ResolvedMessagePrompt | null) => Boolean(item && (!item.disabled || Boolean(item.paused)));
  const prompts = (chat?.prompts ?? []).map((item, index): ResolvedMessagePrompt | null => {
    if (!item) return null;
    const seen = { ...item, ...(owner && { owner }), ...(passedBy(index) && { selectedLabel: null }) };
    if (!open(item) || (!owner && !rests(index))) return seen;
    // Nobody here can answer it now: a question reads as words, a card stays without its buttons.
    if (item.prompt.kind === "choice" && !webBatchCard(item.prompt.body)) return null;
    return { ...seen, disabled: true, paused: !(ended && rests(index)), readOnly: true };
  });
  /** What waits for the goal to go on. Until then it can be read, and its buttons come back after that. Whoever cannot answer a card sees it as long as it is open. */
  const held = chat && (owner || goal?.state === "paused")
    ? chat.prompts.findLastIndex((item, index) => (owner ? open(item) : Boolean(item && !item.disabled && rests(index))))
    : -1;
  // The goal can already go on while the reply to their own message still keeps this page from reading the answer.
  const openPrompt = owner
    ? held >= 0 && !rests(held) && (goal!.state === "waiting" || !chat!.waiting)
      ? held
      : -1
    : prompts.findLastIndex((item) => Boolean(item && !item.disabled && !item.prompt.goal));
  const working = Boolean(chat && (chat.waiting || Boolean(chat.writing)));

  // A turn can change the goal: its plan, its state, or that there is one at all.
  const refreshEvent = React.useEffectEvent(refresh);
  const [turn, setTurn] = React.useState({ working, looking: false });
  if (turn.working !== working) setTurn({ working, looking: !working });
  React.useEffect(() => {
    if (turn.looking) {
      void refreshEvent().finally(() => setTurn((current) => (current === turn ? { ...turn, looking: false } : current)));
    }
  }, [turn]);

  /** What the goal waits for, unless its card is open here. */
  const asked = goal?.state === "waiting" && openPrompt < 0 ? goal.waitingFor ?? "" : "";
  const sentAt = (message: UIMessage) => Date.parse((message.metadata as { at?: string } | undefined)?.at ?? "") || now;
  const matchedWait = matchWaitingAssistantMessage({
    messages: messages.map((message, index) => ({ id: message.id, role: message.role, text: textOf(message), at: sentAt(message), plan: Boolean(chat?.prompts[index]?.prompt.goal) })),
    waitingFor: asked,
    waitingSince: goal?.waitingSince,
    locale,
  });
  const unsaid = matchedWait.unsaid;
  /** Someone the owner chose may answer a question. A card waits for the owner, and Waka reads their words after that. */
  const mayAnswer = !owner || (!reader && (openPrompt >= 0 ? asksEveryone({ text: textOf(messages[openPrompt]!) }) : Boolean(asked && !goal!.approval)));
  const behind = !mayAnswer && (openPrompt >= 0 || goal!.state === "waiting");

  // The conversation, with what Waka said in none of its messages.
  // Finishing writes down a short copy of the result in log; hide any copy already shown by a `:result` reply or `goal.result`.
  const resultReplies = messages
    .filter((message) => message.id.endsWith(":result"))
    .map((message) => {
      const parsed = Date.parse((message.metadata as { at?: string } | undefined)?.at ?? "");
      return { at: Number.isNaN(parsed) ? null : parsed, text: textOf(message) };
    });
  const written: GoalLine[] = visibleGoalLogLines(goal?.log ?? [], resultReplies, goal?.result);
  const shown = messages.map((message, index): { message: UIMessage; prompt: ResolvedMessagePrompt | null; at: number } => ({
    message,
    prompt: prompts[index] ?? null,
    at: sentAt(message),
  }));
  const say = (index: number, text: string, at: number) => {
    shown.splice(index, 0, { message: { id: "goal", role: "assistant", parts: [{ type: "text", text }] }, prompt: null, at });
  };
  if (goal && ended) {
    const over = Date.parse(goal.endedAt!);
    // What anyone writes after the end stands below it.
    const next = shown.findIndex(({ message, at }) => message.role === "user" && at > over);
    let end = next < 0 ? shown.length : next;
    const result = goal.result ?? (report ? goal.progress : null);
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
    // Words written since stand under the question, and so does the reply to them until the page knows whether it still waits.
    const before = working || turn.looking ? messages.findLastIndex(({ role }) => role === "user") : messages.length;
    say(
      messages.findLastIndex(({ role }, index) => role === "assistant" && index < before) + 1,
      asked,
      Math.max(Date.parse(goal!.waitingSince ?? "") || 0, written.at(-1)?.at ?? 0) + 1,
    );
  } else if (report && goal?.progress) {
    say(0, goal.progress, now);
  }

  const shownOpenPrompt = openPrompt >= 0 ? shown.findIndex((entry) => entry.message.id === messages[openPrompt]?.id) : -1;
  const waitingMessageId = findWaitingMessageId({
    messages: shown.map(({ message, prompt, at }) => ({ id: message.id, role: message.role, text: textOf(message), at, plan: Boolean(prompt?.prompt.goal) })),
    goal,
    openPromptIndex: shownOpenPrompt,
    locale,
  });

  const lines = between(shown.map(({ at }) => at), written, now, timeZone);
  const above = (index: number) => {
    const earlier = !index && goal?.earlier;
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
              icon={line.end && goal!.state === "stopped" ? X : undefined}
              className={!index && !position && !earlier ? "mt-0" : undefined}
            >
              {line.end ? line.text : <Markdown source={line.text} className="leading-5 text-inherit [&_p]:my-0" />}
            </ChatLine>
          );
        })}
      </>
    );
  };

  /** Why the goal rests or for whom it waits, where the conversation ends. */
  const note = !goal || ended || goal.takeOver
    ? null
    : capped
      ? t("goalsCapOut", { cap: credits(goal.credits!.cap) })
      : owner
        ? chat && !reader && (openPrompt >= 0 || goal.state === "waiting")
          ? mayAnswer
            ? t("goalsYouCanAnswer")
            : t("goalsWaitsForOwner", { name: owner })
          : null
        : goal.state !== "paused"
          ? null
          : held >= 0
            ? t("goalsPausedHeld", { title: promptTitle(chat!.prompts[held]!.prompt, locale) })
            : t("goalsPausedWhy");

  const hasFooter = Boolean(note || (goal && (goal.offer || goal.takeOver)));

  return {
    ended,
    capped,
    owner,
    reader,
    prompts,
    held,
    openPrompt,
    working,
    turn,
    asked,
    mayAnswer,
    behind,
    written,
    shown,
    above,
    note,
    hasFooter,
    waitingMessageId,
  };
}

/** Raises the cap where the goal stopped, and the goal goes on. */
function GoalCapRow({
  credits: { used, cap },
  busy,
  onRaise,
  fieldClassName = "w-28",
  buttonClassName,
}: {
  credits: { used: number; cap: number };
  busy: boolean;
  onRaise: (cap: number) => Promise<string | null>;
  fieldClassName?: string;
  buttonClassName?: string;
}) {
  const { t } = useLocale();
  // A third more, in round numbers.
  const more = (Math.max(cap, used) * 4) / 3;
  const round = 10 ** Math.max(0, Math.floor(Math.log10(more)) - 1);
  return (
    <GoalCapForm used={used} start={Math.ceil(Math.round(more) / round) * round} busy={busy} onSave={onRaise} fieldClassName={fieldClassName}>
      {(field, error) => (
        <>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {field}
            <span className="mr-2 text-muted-foreground">{t("goalsCreditsUnit")}</span>
            <Button type="submit" disabled={busy} focusableWhenDisabled className={buttonClassName}>
              {t("goalsCapRaise")}
            </Button>
          </div>
          {error}
        </>
      )}
    </GoalCapForm>
  );
}

/** What changes for whoever takes the goal over, above the buttons that decide. */
function TakeOverRow({ text, children }: { text: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="text-pretty">{text}</p>
      <div className="mt-3 flex flex-wrap gap-2">{children}</div>
    </div>
  );
}

/** A handover that waits for its answer. The owner can take it back. The person it is offered to reads what changes and decides. */
function OfferRow({
  owner,
  name,
  busy,
  actionClassName,
  onAccept,
  onEnd,
}: {
  owner: string | null;
  name: string;
  busy: boolean;
  actionClassName?: string;
  onAccept: () => void;
  onEnd: () => void;
}) {
  const { t } = useLocale();
  if (!owner) {
    return (
      <p>
        {t("goalsOffered", { name })} <GoalLink disabled={busy} onClick={onEnd}>{t("goalsOfferTakeBack")}</GoalLink>
      </p>
    );
  }
  return (
    <TakeOverRow text={t("goalsOffer", { name: owner })}>
      <Button disabled={busy} focusableWhenDisabled className={actionClassName} onClick={onAccept}>
        {t("goalsOfferAccept")}
      </Button>
      <Button variant="outline" disabled={busy} focusableWhenDisabled className={actionClassName} onClick={onEnd}>
        {t("goalsOfferDecline")}
      </Button>
    </TakeOverRow>
  );
}

/** Shared status note, credit-cap raise form, resume button, and handover/takeover rows at the end of a goal conversation. */
export function GoalConversationFooter({
  goal,
  note,
  owner,
  capped,
  busy,
  onRaise,
  onResume,
  onAccept,
  onEndOffer,
  capFieldClassName,
  actionClassName,
  resumeClassName,
}: {
  goal: GoalDetail | null;
  note: string | null;
  owner: string | null;
  capped: boolean;
  busy: boolean;
  onRaise: (capCredits: number) => Promise<string | null>;
  onResume: () => void;
  onAccept: () => void;
  onEndOffer: () => void;
  capFieldClassName?: string;
  actionClassName?: string;
  resumeClassName?: string;
}) {
  const { t } = useLocale();
  if (!note && !(goal && (goal.offer || goal.takeOver))) return null;
  return (
    <>
      {note ? (
        <div>
          <p>{note}</p>
          {owner ? null : capped && goal?.credits ? (
            <div className="mt-3">
              <GoalCapRow
                credits={goal.credits}
                busy={busy}
                onRaise={onRaise}
                fieldClassName={capFieldClassName}
                buttonClassName={actionClassName}
              />
            </div>
          ) : goal?.state === "paused" ? (
            <Button disabled={busy} focusableWhenDisabled className={resumeClassName} onClick={onResume}>
              <Play fill="currentColor" strokeWidth={0} />
              {t("remindersActionResume")}
            </Button>
          ) : null}
        </div>
      ) : null}
      {goal?.offer ? (
        <OfferRow
          owner={owner}
          name={goal.offer.name}
          busy={busy}
          actionClassName={actionClassName}
          onAccept={onAccept}
          onEnd={onEndOffer}
        />
      ) : goal?.takeOver ? (
        <TakeOverRow text={goal.takeOver === "returned" ? t("goalsReturnedDesc") : t("goalsTakeOverDesc", { name: goal.owner.name })}>
          <Button disabled={busy} focusableWhenDisabled className={actionClassName} onClick={onAccept}>
            {t(goal.takeOver === "returned" ? "remindersActionResume" : "goalsTakeOver")}
          </Button>
        </TakeOverRow>
      ) : null}
    </>
  );
}
