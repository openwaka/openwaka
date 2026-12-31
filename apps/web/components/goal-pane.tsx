"use client";

import * as React from "react";
import Link from "next/link";
import { ChevronDown, ChevronLeft, ChevronRight, Ellipsis, ExternalLink, History, Pause, Play, Square, UserRound, X } from "lucide-react";
import { toast } from "sonner";
import { cn } from "cn";
import type { UIMessage } from "ai";

import { ChatLine, ChatMessages, textOf, type ChatParts } from "@/components/chat-view";
import { GoalCapDialog, GoalCapForm, GoalHandoverDialog, GoalPeopleDialog, GoalPeopleRemoveDialog, GoalShareDialog, GoalStopDialog } from "@/components/goal-dialogs";
import {
  Glide, GOAL_NOW, GoalBadge, GoalCredits, GoalLink, GoalRoute, GoalTrack, GoalWatches, goalCapped, goalEnded, goalRests, useGoalWhen, visibleGoalLogLines,
} from "@/components/goal-parts";
import { Markdown } from "@/components/markdown";
import { PersonAvatar } from "@/components/person-avatar";
import { useCredits } from "@/components/starter-reward";
import { Button, buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { useMemberTimeZone } from "@/hooks/use-member-time-zone";
import { useNow } from "@/hooks/use-now";
import { trackProductEvent } from "@/lib/analytics/product-client";
import { isOrgAdminRole } from "@/lib/api/org-role";
import type { OrgGoalChange } from "@/lib/api/real-client";
import { isTeamPlaceholderEmail } from "@/lib/auth/placeholder-email";
import { webBatchCard } from "@waka/protocol/batch-selection";
import { errorCopyKey } from "@/lib/error-copy";
import { between, dateLabel, dayKey, headline, plain } from "@/lib/goal-days";
import { planAnswer } from "@waka/protocol/goal-plan";
import type { GoalDetail } from "@/lib/goals";
import { useLocale } from "@/lib/i18n";
import type { Locale } from "@/lib/locale";
import { orgResources, useOrgResource } from "@/lib/org-data";
import { asksEveryone, parseApprovalCardContent, webReplyPrefix, type ChatPromptParts, type ResolvedMessagePrompt } from "@waka/protocol/web-chat";

/** What the page around the conversation knows. The conversation itself lays out inside it (ChatPlace). */
export type GoalPageValue = {
  /** Null while its plan is still being worked out. */
  goal: GoalDetail | null;
  busy: boolean;
  /** Makes the changes one after another until one is refused. Returns the error code, or null once the page shows them all. */
  change: (...inputs: OrgGoalChange[]) => Promise<string | null>;
  /** Reads the goal again, or looks whether the conversation has started one. */
  refresh: () => Promise<unknown>;
  /** On the empty list, where the question stands without the page's own header. */
  inline?: boolean;
  /** Drops the talk about a goal that has not started. */
  startOver?: () => void;
  /** Hears what the member sends, before it is sent. */
  sendingRef: React.RefObject<((kind: "message" | "answer") => void) | null>;
};
export const GoalPageContext = React.createContext<GoalPageValue | null>(null);

function useScrolled() {
  return React.useSyncExternalStore(
    (listen) => {
      window.addEventListener("scroll", listen, { passive: true });
      return () => window.removeEventListener("scroll", listen);
    },
    () => window.scrollY > 4,
    () => false,
  );
}

/** What a card or question asks, in one line. */
function promptTitle({ kind, body }: ChatPromptParts, locale: Locale) {
  const batch = webBatchCard(body);
  return batch ? plain(batch.heading) : kind === "choice" ? headline(body.replace(/\\$/gm, ""), locale) : parseApprovalCardContent(body).heading;
}

/** Raises the cap where the goal stopped, and the goal goes on. */
function CapRow({ credits: { used, cap }, busy, onRaise }: { credits: { used: number; cap: number }; busy: boolean; onRaise: (cap: number) => Promise<string | null> }) {
  const { t } = useLocale();
  // A third more, in round numbers.
  const more = Math.max(cap, used) * 4 / 3;
  const round = 10 ** Math.max(0, Math.floor(Math.log10(more)) - 1);
  return (
    <GoalCapForm used={used} start={Math.ceil(Math.round(more) / round) * round} busy={busy} onSave={onRaise} fieldClassName="w-28 @max-[640px]/pane:h-10">
      {(field, error) => (
        <>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {field}
            <span className="mr-2 text-muted-foreground">{t("goalsCreditsUnit")}</span>
            <Button type="submit" disabled={busy} focusableWhenDisabled className="@max-[640px]/pane:h-10">{t("goalsCapRaise")}</Button>
          </div>
          {error}
        </>
      )}
    </GoalCapForm>
  );
}

type Audience = "personal" | "people" | "org";

/** Up to three names, then how many more. */
function shortNames(people: readonly { name: string }[], locale: Locale) {
  const names = people.slice(0, 3).map(({ name }) => name).join(locale === "zh" ? "、" : ", ");
  return people.length > 3 ? `${names} +${people.length - 3}` : names;
}

const SEE = "grid grid-cols-[12px_minmax(0,1fr)] gap-x-4";

/** Who can read the goal. Each choice says what others see. */
function GoalAudience({ goal, busy, onChoose, onPeople }: { goal: GoalDetail; busy: boolean; onChoose: (audience: Audience) => void; onPeople: () => void }) {
  const { t, locale } = useLocale();
  const { orgId, role } = useWorkbenchOrg();
  const name = React.useId();
  const people = goal.people ?? [];
  const { data } = useOrgResource(orgId && !people.length ? orgResources.members(orgId) : null);
  // Nobody to choose yet: whoever may invite gets there from here.
  const alone = !people.length && Array.isArray(data?.members) && (data.members as { user: { email: string } }[]).filter(({ user }) => !isTeamPlaceholderEmail(user.email)).length < 2;
  const value: Audience = goal.visibility === "org" ? "org" : people.length ? "people" : "personal";
  const all = [
    { audience: "personal", title: t("goalsSeeMe"), text: t("goalsSeeMeDesc") },
    { audience: "people", title: t("goalsSeePeople"), text: t(goalEnded(goal) ? "goalsSeePeopleEnded" : "goalsSeePeopleDesc") },
    { audience: "org", title: t("goalsSeeTeam"), text: t("goalsSeeTeamDesc") },
  ] as const;
  const shown = all.filter(({ audience }) => audience !== "people" || !alone || role === "admin");
  const names = people.length ? (
    <p className="col-start-2 mt-1 text-2sm break-words">
      {value === "org" && !goalEnded(goal) ? t("goalsSeePeopleToo", { names: shortNames(people, locale) }) : shortNames(people, locale)}
      {" "}
      <GoalLink disabled={busy} onClick={onPeople}>{t("goalsPeopleChange")}</GoalLink>
    </p>
  ) : null;
  return (
    <fieldset aria-disabled={busy || undefined} className="mt-8 text-sm">
      <legend className="mb-3">{t("goalsSee")}</legend>
      <div className="grid gap-3">
        {shown.map(({ audience, title, text }) => {
          if (audience === "people" && alone) return (
            <div key={audience} className={SEE}>
              <span aria-hidden className="mt-1 size-3 rounded-full border-2 border-input-hover" />
              <span className="min-w-0">
                <span className="block text-muted-foreground">{title}</span>
                <Link href="/members" className="rounded-xs text-2sm text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">{t("goalsSeePeopleNone")}</Link>
              </span>
            </div>
          );
          return (
            <div key={audience}>
              <label className={cn(SEE, "group/see")}>
                <input
                  type="radio"
                  name={name}
                  value={audience}
                  checked={audience === value}
                  // Turned off it would lose the focus while the change is on its way.
                  onChange={() => { if (!busy) onChoose(audience); }}
                  className="mt-1 size-3 appearance-none rounded-full border-2 border-input-hover transition-colors duration-150 group-hover/see:border-subtle-foreground checked:border-4 checked:border-foreground group-hover/see:checked:border-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                />
                <span className="min-w-0">
                  <span className={cn("block", audience === value ? "font-medium" : "text-muted-foreground")}>{title}</span>
                  <span className="block text-2sm text-pretty text-muted-foreground">{text}</span>
                </span>
              </label>
              {audience === value && names ? <div className={SEE}>{names}</div> : null}
            </div>
          );
        })}
      </div>
    </fieldset>
  );
}

/** What someone the owner chose sees there: who else reads along. */
function GoalReaders({ goal }: { goal: GoalDetail }) {
  const { t, locale } = useLocale();
  const id = React.useId();
  return (
    <section aria-labelledby={id} className="mt-8 text-sm">
      <h2 id={id} className="mb-3">{t("goalsSee")}</h2>
      <p className="break-words">{new Intl.ListFormat(locale).format([goal.owner, ...goal.people ?? []].map(({ name }) => name))}</p>
      <p className="text-2sm text-pretty text-muted-foreground">{t(goalEnded(goal) ? "goalsSeePeopleEnded" : "goalsSeePeopleDesc")}</p>
      {goal.visibility === "org" ? <><p className="mt-3">{t("goalsSeeTeam")}</p><p className="text-2sm text-pretty text-muted-foreground">{t("goalsSeeTeamDesc")}</p></> : null}
    </section>
  );
}

/** A finger needs a taller button. */
const ACT = "@max-[640px]/pane:h-10";

/** Something between the messages, at its time. `end` is the line that says how the goal ended. */
type GoalLine = { at: number; text: string; end?: boolean };

/** A goal, or the talk about a new one: the conversation in the middle, its plan and credits beside it. */
export function GoalPane({ chat = null }: { chat?: ChatParts | null }) {
  const page = React.useContext(GoalPageContext)!;
  const { goal, busy, change, sendingRef } = page;
  const { t, locale } = useLocale();
  const { orgId, role } = useWorkbenchOrg();
  const credits = useCredits();
  const when = useGoalWhen();
  const timeZone = useMemberTimeZone();
  const now = useNow();
  const pageScrolled = useScrolled();
  const [scrolled, setScrolled] = React.useState(false);
  const [unfolded, setUnfolded] = React.useState(false);
  const [dialog, setDialog] = React.useState<"stop" | "cap" | "share" | "people" | "alone" | "remove" | "handover" | "handover-people" | "accept" | null>(null);
  const [facts, setFacts] = React.useState(false);
  const root = React.useRef<HTMLDivElement>(null);
  const moveFocus = React.useRef(false);

  const ended = !!goal && goalEnded(goal);
  const capped = !!goal && goalCapped(goal);
  const web = goal ? goal.app === "web" : true;
  /** Whom everything here waits for, on the page of someone else. */
  const owner = goal && !goal.mine ? goal.owner.name : null;
  /** The whole team can read this goal and this reader was not added, so they cannot write or answer. */
  const reader = goal?.access === "team" && !goal.takeOver;
  /** What others see of a goal in Slack: how far it is and what came of it. The conversation is there. */
  const report = reader && !web;

  const messages = chat?.messages ?? [];
  const asksInCheck = (index: number) => messages[index]!.id.startsWith(webReplyPrefix(""));
  /** While the goal is paused or after its end nobody can answer what a check asked. A card the member's own message led to stays open. */
  const rests = (index: number) => !!goal && goalRests(goal) && asksInCheck(index);
  /** Words written while the goal is paused reach Waka as a message with a reply of its own, so "Approve" approved nothing. */
  const passedBy = (index: number) => {
    const next = asksInCheck(index) && messages.find((message, at) => at > index && message.role === "user" && !chat!.aside(at));
    return !!next && messages.some((message) => message.id.startsWith(webReplyPrefix(next.id)));
  };
  const open = (item: ResolvedMessagePrompt | null) => !!item && (!item.disabled || !!item.paused);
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
    ? chat.prompts.findLastIndex((item, index) => owner ? open(item) : item && !item.disabled && rests(index)) : -1;
  // The goal can already go on while the reply to their own message still keeps this page from reading the answer.
  const openPrompt = owner ? held >= 0 && !rests(held) && (goal!.state === "waiting" || !chat!.waiting) ? held : -1
    : prompts.findLastIndex((item) => item && !item.disabled && !item.prompt.goal);
  const working = !!chat && (chat.waiting || !!chat.writing);

  // A turn can change the goal: its plan, its state, or that there is one at all.
  const refresh = React.useEffectEvent(page.refresh);
  const [turn, setTurn] = React.useState({ working, looking: false });
  if (turn.working !== working) setTurn({ working, looking: !working });
  React.useEffect(() => {
    if (turn.looking) void refresh().finally(() => setTurn((current) => current === turn ? { ...turn, looking: false } : current));
  }, [turn]);
  const plans = prompts.filter((item) => item?.prompt.goal);
  const starting = !goal && !!plans.length && !!planAnswer(plans.at(-1)!)?.approved;
  React.useEffect(() => {
    if (!starting || !working) return;
    const timer = window.setInterval(() => refresh(), 1_500);
    return () => window.clearInterval(timer);
  }, [starting, working]);

  /** What the goal waits for, unless its card is open here. */
  const asked = goal?.state === "waiting" && openPrompt < 0 ? goal.waitingFor ?? "" : "";
  const sentAt = (message: UIMessage) => Date.parse((message.metadata as { at?: string } | undefined)?.at ?? "") || now;
  // A goal can ask the same again every week, so only what was said in this wait counts. The two are saved seconds apart.
  const inWait = (message?: UIMessage) => message?.role === "assistant" && !(sentAt(message) < Date.parse(goal?.waitingSince ?? "") - 60_000);
  const askedIn = asked ? messages.findLastIndex((message) => inWait(message) && plain(textOf(message)).includes(headline(asked, locale))) : -1;
  // Waka seldom asks in the words it saved. Any question in its last message stands for them.
  const last = messages.findLast(({ role }) => role === "assistant");
  const unsaid = !!asked && askedIn < 0 && !(inWait(last) && /？|\?(?!\S*[\w=])/.test(plain(textOf(last!))));
  /** Someone the owner chose may answer a question. A card waits for the owner, and Waka reads their words after that. */
  const mayAnswer = !owner || !reader && (openPrompt >= 0 ? asksEveryone({ text: textOf(messages[openPrompt]!) }) : !!asked && !goal!.approval);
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
  const shown = messages.map((message, index): { message: UIMessage; prompt: ResolvedMessagePrompt | null; at: number } => ({ message, prompt: prompts[index] ?? null, at: sentAt(message) }));
  const say = (index: number, text: string, at: number) => {
    shown.splice(index, 0, { message: { id: "goal", role: "assistant", parts: [{ type: "text", text }] }, prompt: null, at });
  };
  if (goal && ended) {
    const over = Date.parse(goal.endedAt!);
    // What anyone writes after the end stands below it.
    const next = shown.findIndex(({ message, at }) => message.role === "user" && at > over);
    let end = next < 0 ? shown.length : next;
    const result = goal.result ?? (report ? goal.progress : null);
    if (result && !messages.some((message) => message.id.endsWith(":result") || message.role === "assistant" && plain(textOf(message)).includes(plain(result)))) say(end++, result, over);
    const done = goal.state === "done", time = dateLabel(over, timeZone, locale);
    written.push({ at: Math.max(over, ...shown.slice(0, end).map(({ at }) => at)), end: true, text: goal.credits
      ? t(done ? "goalsDoneUsed" : "goalsStoppedUsed", { time, used: credits(goal.credits.used) }) : t(done ? "goalsDoneOn" : "goalsStoppedOn", { time }) });
  } else if (unsaid) {
    // Words written since stand under the question, and so does the reply to them until the page knows whether it still waits.
    const before = working || turn.looking ? messages.findLastIndex(({ role }) => role === "user") : messages.length;
    say(messages.findLastIndex(({ role }, index) => role === "assistant" && index < before) + 1, asked, Math.max(Date.parse(goal!.waitingSince ?? "") || 0, written.at(-1)?.at ?? 0) + 1);
  } else if (report && goal.progress) say(0, goal.progress, now);
  const lines = between(shown.map(({ at }) => at), written, now, timeZone);
  const above = (index: number) => {
    const earlier = !index && goal?.earlier;
    if (!lines[index]!.length && !earlier) return null;
    return (
      <>
        {earlier ? <ChatLine icon={History} className="mt-0"><Link href={`/goals/${earlier}`} className="underline underline-offset-4 hover:text-foreground">{t("goalsEarlier")}</Link></ChatLine> : null}
        {lines[index]!.map(({ at, line }, position) => {
          if (!line) return <p key={`day-${at}`} className="text-center text-xs text-muted-foreground">{dayKey(at, timeZone) === dayKey(now, timeZone) ? t("goalsToday") : dateLabel(at, timeZone, locale)}</p>;
          return (
            <ChatLine key={`${position}-${at}`} icon={line.end && goal!.state === "stopped" ? X : undefined} className={!index && !position && !earlier ? "mt-0" : undefined}>
              {line.end ? line.text : <Markdown source={line.text} className="leading-5 text-inherit [&_p]:my-0" />}
            </ChatLine>
          );
        })}
      </>
    );
  };

  React.useLayoutEffect(() => {
    sendingRef.current = (kind) => {
      if (goal && mayAnswer && (openPrompt >= 0 || asked)) {
        const approval = openPrompt >= 0 ? chat!.prompts[openPrompt]!.prompt.kind === "approval" : goal.approval;
        trackProductEvent("waka_goal_answered", { org_id: orgId, kind: approval ? "approval" : "question", method: kind === "answer" ? "button" : "message", by: owner ? "participant" : "owner" });
      }
      if (kind === "answer") moveFocus.current = true;
    };
  });

  // The button someone pressed is gone after it. Go to what the goal says at the end, else to the conversation.
  React.useEffect(() => {
    if (!moveFocus.current || working) return;
    moveFocus.current = false;
    if (document.activeElement !== document.body) return;
    const log = root.current?.querySelector<HTMLElement>("[role=log]");
    (log?.querySelector<HTMLElement>("[data-chat-end]") ?? log)?.focus({ preventScroll: true });
  }, [working, goal?.state, goal?.offer?.name]);

  // The first message opens the conversation, and its message box takes over.
  const talking = !!goal || messages.length > 0 || !!chat?.waiting;
  const started = React.useRef(talking);
  React.useEffect(() => {
    if (talking && !started.current) root.current?.querySelector<HTMLElement>("textarea[name=message]")?.focus({ preventScroll: true });
    started.current = talking;
  }, [talking]);

  // The talk that began on the empty list gets the address of a new goal.
  React.useEffect(() => {
    if (page.inline && !goal && talking) window.history.replaceState(null, "", "/goals/new");
  }, [page.inline, goal, talking]);

  const act = async (...inputs: OrgGoalChange[]) => {
    if (["stop", "pause", "resume", "offer"].includes(inputs[0]!.action)) moveFocus.current = true;
    const code = await change(...inputs);
    if (code) toast.error(t(errorCopyKey(code)));
    return code;
  };
  /** People the owner chose take the place of the whole team. */
  const share = async (memberIds: string[]) => {
    if (!memberIds.length) {
      setDialog("remove");
      return null;
    }
    const replaces = goal!.visibility === "org" && !goal!.people?.length;
    const code = await change({ action: "people", memberIds }, ...(replaces ? [{ action: "visibility", visibility: "personal" } as const] : []));
    if (!code) setDialog(dialog === "handover-people" ? "handover" : null);
    return code;
  };
  const offer = async (memberId: string) => {
    moveFocus.current = true;
    const code = await change({ action: "offer", memberId });
    if (!code) setDialog(null);
    return code;
  };
  /** The page goes on to the new goal. Without credits left it asks for a cap first. */
  const accept = async () => {
    const code = await change({ action: "accept" });
    if (code === "goal_cap_too_low") setDialog("accept");
    else if (code) toast.error(t(errorCopyKey(code)));
  };
  /** Resume a paused goal; if a late charge crossed the cap while paused, open the cap dialog to raise and resume. */
  const resume = async () => {
    moveFocus.current = true;
    const code = await change({ action: "resume" });
    if (code === "goal_cap_too_low") setDialog("cap");
    else if (code) toast.error(t(errorCopyKey(code)));
  };
  const raise = async (capCredits: number) => {
    const code = await change({ action: "cap", capCredits });
    // The page of a goal that is gone takes the form with it.
    if (code === "not_found") toast.error(t(errorCopyKey(code)));
    return code;
  };
  const see = (audience: Audience) => {
    const chosen = goal!.people?.length;
    if (audience === "org") setDialog("share");
    else if (audience === "people" && !chosen) setDialog("people");
    else if (audience === "personal" && chosen) setDialog("alone");
    else void act({ action: "visibility", visibility: "personal" });
  };

  const plan = goal?.plan ?? [];
  const step = plan.findIndex(({ done }) => !done);
  const tick = goal && !ended ? goal.takeOver ? t("goalsPaused") : goal.state === "active" ? <><p className="tabular-nums">{when(goal)}</p>{goal.watches?.length ? <GoalWatches watches={goal.watches} /> : null}</>
    : owner && (capped || goal.state === "waiting") ? mayAnswer && !capped ? t("goalsTickAnswer") : t("goalsTickOwner", { name: owner })
    : t(capped ? "goalsTickCap" : goal.state === "waiting" ? "goalsTickWaiting" : "goalsTickPaused") : null;
  const [reached, ...terms] = (goal?.doneWhen ?? t(goal?.state === "done" ? "goalsDone" : "goalsFinish")).split(/\n+/);
  /** An admin sets the cap of a teammate's goal too, but not of one they may take over. */
  const setsCap = !ended && (!owner || (reader && web && isOrgAdminRole(role)));
  const side = goal ? (
    <>
      <GoalRoute steps={plan} ended={ended} over={goal.state === "done"} tick={tick} end={reached} endNote={terms.join("\n")} unfolded={unfolded} onUnfold={() => setUnfolded(true)} />
      {goal.credits ? <div className="mt-8"><GoalCredits credits={goal.credits} onEdit={setsCap ? () => setDialog("cap") : undefined} /></div> : null}
      {goal.access === "team" && (goal.takeOver || !web) ? null : owner ? <GoalReaders goal={goal} /> : web ? <GoalAudience goal={goal} busy={busy} onChoose={see} onPeople={() => setDialog("people")} /> : null}
    </>
  ) : null;

  /** Why the goal rests or for whom it waits, where the conversation ends. */
  const note = !goal || ended || goal.takeOver ? null
    : capped ? t("goalsCapOut", { cap: credits(goal.credits!.cap) })
    : owner ? chat && !reader && (openPrompt >= 0 || goal.state === "waiting") ? mayAnswer ? t("goalsYouCanAnswer") : t("goalsWaitsForOwner", { name: owner }) : null
    : goal.state !== "paused" ? null
    : held >= 0 ? t("goalsPausedHeld", { title: promptTitle(chat!.prompts[held]!.prompt, locale) }) : t("goalsPausedWhy");
  const scene = JSON.stringify([goal?.id, goal?.state, plan.map(({ done }) => done), talking, unfolded]);
  const waiting = !!goal && (goal.state === "waiting" || capped);

  return (
    <Glide scene={scene} className={cn("@container/pane relative", GOAL_NOW[waiting ? "waiting" : goal?.state ?? "active"])} {...chat?.drop}>
      <div ref={root} className={cn("flex flex-col", talking ? "h-[calc(100svh-var(--above,0px))]" : "min-h-[calc(100svh-var(--above,0px))]")}>
        {chat?.dropping}
        {page.inline && !talking ? null : <GoalHeader
          back={goal?.access === "team" && isOrgAdminRole(role) ? "/goals?tab=team" : undefined}
          title={goal ? goal.title : t("goalsNewTitle")}
          badge={goal ? <><GoalBadge state={goal.state} theirs={!!owner} capped={capped} className="@max-[900px]/pane:hidden" /><span role="status" className="sr-only">{t(capped ? "goalsCapped" : owner && goal.state === "waiting" ? "goalsWaitsFor" : STATUS[goal.state])}</span></> : null}
          scrolled={scrolled || pageScrolled}
          // While Waka starts the approved goal there is no talk left to drop.
          actions={!goal ? page.startOver && talking && !(starting && (working || turn.looking)) ? (
            <Button variant="ghost" size="sm" className="text-muted-foreground hover:text-foreground" onClick={page.startOver}>{t("goalsStartOver")}</Button>
          ) : null : owner ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground @min-[900px]/pane:mr-3">
              <PersonAvatar id={owner} personId={goal.owner.userId ?? ""} label={owner} className="size-6 text-xs" />
              <span className="max-w-56 truncate @max-[900px]/pane:sr-only">{t("goalsOwner", { name: owner })}</span>
            </p>
          ) : ended ? null : (
            <GoalActions
              paused={goal.state === "paused"} busy={busy}
              onPause={() => void act({ action: "pause" })} onResume={capped || goal.takeOver ? undefined : () => void resume()} onStop={() => setDialog("stop")}
              onHandover={web && !goal.offer ? () => setDialog("handover") : undefined}
            />
          )}
        >
          {goal ? (
            <GoalFacts
              open={facts}
              onOpen={setFacts}
              step={ended && step >= 0 ? t("goalsStoppedAt", { step: step + 1 }) : plan[step]?.step ?? t("goalsAllDone")}
              when={capped ? t("goalsCapped") : when(goal)}
              waiting={waiting}
              track={<GoalTrack done={plan.map(({ done }) => done)} />}
            >
              {side}
            </GoalFacts>
          ) : null}
        </GoalHeader>}
        <div className={cn(
          "mx-auto grid min-h-0 w-full max-w-[1104px] flex-1 grid-rows-[minmax(0,1fr)] gap-12 px-8 @max-[900px]/pane:grid-cols-1 @max-[900px]/pane:px-6 @max-[640px]/pane:px-4",
          goal ? "grid-cols-[minmax(0,688px)_280px] justify-between" : "grid-cols-[minmax(0,688px)] justify-center",
        )}>
          <div className="flex min-w-0 flex-col">
            {!talking && chat ? <GoalAsk chat={chat} /> : (
              <>
                <ChatMessages
                  {...chat}
                  surface="goal"
                  label={goal?.title ?? t("goalsNewTitle")}
                  messages={shown.map(({ message }) => message)}
                  prompts={shown.map(({ prompt }) => prompt)}
                  waiting={chat?.waiting && !behind}
                  before={above}
                  onScroll={({ target }) => setScrolled((target as HTMLElement).scrollTop > 4)}
                >
                  {note || (goal && (goal.offer || goal.takeOver)) ? (
                    <>
                      {note ? (
                        <div>
                          <p>{note}</p>
                          {owner ? null : capped ? <div className="mt-3"><CapRow credits={goal!.credits!} busy={busy} onRaise={(capCredits) => { moveFocus.current = true; return raise(capCredits); }} /></div> : (
                            // A wide page has it at the top, where Pause was.
                            <Button disabled={busy} focusableWhenDisabled className={cn("mt-3 @min-[900px]/pane:hidden", ACT)} onClick={() => void resume()}>
                              <Play fill="currentColor" strokeWidth={0} />{t("remindersActionResume")}
                            </Button>
                          )}
                        </div>
                      ) : null}
                      {goal?.offer ? <OfferRow owner={owner} name={goal.offer.name} busy={busy} onAccept={() => void accept()} onEnd={() => void act({ action: "offer", memberId: null })} />
                        : goal?.takeOver ? <TakeOverRow text={goal.takeOver === "returned" ? t("goalsReturnedDesc") : t("goalsTakeOverDesc", { name: goal.owner.name })}><Button disabled={busy} focusableWhenDisabled className={ACT} onClick={() => void accept()}>{t(goal.takeOver === "returned" ? "remindersActionResume" : "goalsTakeOver")}</Button></TakeOverRow> : null}
                    </>
                  ) : null}
                </ChatMessages>
                <div className="pb-6 @max-[640px]/pane:pb-4">
                  {chat ? chat.composer : goal?.slackUrl ? (
                    <a href={goal.slackUrl} target="_blank" rel="noreferrer" className={cn(buttonVariants({ variant: !owner && goal.state === "waiting" ? "default" : "outline" }), "@max-[640px]/pane:h-10 @max-[640px]/pane:w-full")}>
                      <ExternalLink aria-hidden strokeWidth={1.7} />
                      {t(!owner && goal.state === "waiting" ? "goalsAnswer" : "goalsOpenThread")}
                    </a>
                  ) : null}
                </div>
              </>
            )}
          </div>
          {goal ? <aside data-enter aria-label={t("goalsFacts")} className="overflow-y-auto px-1 pt-5 pb-8 @max-[900px]/pane:hidden">{side}</aside> : null}
        </div>
      </div>
      {goal ? (
        <>
          <GoalStopDialog open={dialog === "stop"} title={goal.title} onClose={() => setDialog(null)} onStop={() => { setDialog(null); void act({ action: "stop" }); }} />
          <GoalPeopleDialog open={dialog === "people" || dialog === "handover-people"} ended={ended} people={goal.people ?? []} busy={busy} onClose={() => setDialog(dialog === "handover-people" ? "handover" : null)} onSave={share} />
          <GoalHandoverDialog open={dialog === "handover"} people={goal.people ?? []} busy={busy} onClose={() => setDialog(null)} onAdd={() => setDialog("handover-people")} onOffer={offer} />
          <GoalPeopleRemoveDialog open={dialog === "alone" || dialog === "remove"} stays={dialog === "remove" && goal.visibility === "org"} people={goal.people ?? []} onClose={() => setDialog(null)} onRemove={() => {
            setDialog(null);
            // People first, so that whatever fails after it leaves nobody who can write.
            void act({ action: "people", memberIds: [] }, ...(dialog === "alone" && goal.visibility === "org" ? [{ action: "visibility", visibility: "personal" } as const] : []))
              // The button that opened this is gone. Whoever went on to write keeps the focus. The panel is there twice, and the hidden one takes none.
              .then(() => {
                if (document.activeElement?.matches("body, input[type=radio]")) root.current?.querySelectorAll<HTMLElement>("input[type=radio]:checked").forEach((radio) => radio.focus());
              });
          }} />
          <GoalShareDialog open={dialog === "share"} ended={ended} onClose={() => setDialog(null)} onShare={() => { setDialog(null); void act({ action: "visibility", visibility: "org" }); }} />
          {goal.credits ? <GoalCapDialog open={dialog === "cap"} credits={goal.credits} busy={busy} onClose={() => setDialog(null)} onSave={raise} /> : null}
          {goal.credits ? <GoalCapDialog open={dialog === "accept"} credits={{ used: 0, cap: goal.credits.cap }} busy={busy} onClose={() => setDialog(null)} onSave={(capCredits) => change({ action: "accept", capCredits })} /> : null}
        </>
      ) : null}
    </Glide>
  );
}

const STATUS = { active: "goalsActive", waiting: "goalsWaiting", paused: "goalsPaused", done: "goalsDone", stopped: "goalsStopped" } as const;

/** Where a new goal begins: one question, one message box. */
function GoalAsk({ chat }: { chat: Pick<ChatParts, "draft" | "setDraft" | "send" | "failed" | "attached" | "blocked"> }) {
  const { t } = useLocale();
  const { draft, setDraft, send, failed, attached, blocked } = chat;
  const field = React.useRef<HTMLTextAreaElement>(null);
  const id = React.useId();
  return (
    <div className="w-full max-w-[688px] pt-20 pb-12 @max-[640px]/pane:pt-6 @max-[640px]/pane:pb-8">
      <h1 id={id} className="text-2.5xl leading-9 font-semibold tracking-[-0.01em]">{t("goalsAsk")}</h1>
      <form
        className="mt-5 rounded-2xl border border-input bg-card p-4 transition-colors duration-150 focus-within:border-subtle-foreground dark:bg-input/30"
        onSubmit={(event) => {
          event.preventDefault();
          send();
        }}
      >
        <textarea
          ref={field}
          autoFocus
          aria-labelledby={id}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            send();
          }}
          placeholder={t("goalsAskPlaceholder")}
          className="field-sizing-content block max-h-[50svh] min-h-[78px] w-full resize-none bg-transparent px-1 text-md leading-[26px] outline-none placeholder:text-muted-foreground max-md:[font-size:1rem]"
        />
        <div className="-mx-2">{attached}</div>
        <div className="mt-3 flex items-center justify-between gap-3 pl-1 text-2sm text-muted-foreground">
          <span>{t("goalsAskFoot")}</span>
          <Button type="submit" disabled={!draft.trim() || blocked}>{t("goalsCreate")}</Button>
        </div>
      </form>
      {failed ? <p role="alert" className="mt-2 text-sm text-destructive">{t("chatSendError")}</p> : null}
      <ul className="mt-6 divide-y divide-divider-subtle dark:divide-border">
        {(["goalsExampleCalls", "goalsExampleInvoices", "goalsExampleHire"] as const).map((key) => (
          <li key={key}>
            <button
              type="button"
              onClick={() => {
                setDraft(t(key));
                field.current?.focus();
              }}
              className="w-full rounded-xs py-3 text-left text-sm leading-[22px] text-pretty text-muted-foreground transition-colors duration-150 hover:text-primary active:text-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              {t(key)}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The way back to the list, the goal's name and what can be done with it. */
export function GoalHeader({ back = "/goals", title, badge, actions, scrolled, children }: {
  back?: string; title?: React.ReactNode; badge?: React.ReactNode; actions?: React.ReactNode; scrolled: boolean; children?: React.ReactNode;
}) {
  const { t } = useLocale();
  return (
    <header className="sticky top-0 z-6 bg-background">
      <div className="mx-auto flex h-16 w-full max-w-[1104px] items-center gap-3 px-8 @max-[900px]/pane:h-auto @max-[900px]/pane:min-h-14 @max-[900px]/pane:py-1 @max-[900px]/pane:px-6 @max-[640px]/pane:gap-2 @max-[640px]/pane:px-4">
        <Link href={back} className="-mr-1 flex shrink-0 items-center gap-2 rounded-xs text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring @max-[900px]/pane:hidden">
          {t("navGoals")}
          <ChevronRight aria-hidden className="size-3.5 text-subtle-foreground" strokeWidth={1.7} />
        </Link>
        <Link href={back} aria-label={t("goalsBack")} className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "-ml-2 text-muted-foreground @min-[900px]/pane:hidden")}>
          <ChevronLeft aria-hidden className="size-[18px]" strokeWidth={1.7} />
        </Link>
        <h1 className="line-clamp-2 min-w-0 text-sm font-semibold break-words @max-[900px]/pane:line-clamp-3 @max-[900px]/pane:text-md @max-[900px]/pane:leading-5">{title}</h1>
        {badge}
        {actions ? <div className="ml-auto flex shrink-0 gap-1 @min-[900px]/pane:-mr-3">{actions}</div> : null}
      </div>
      {children}
      <span aria-hidden className={cn("absolute inset-x-0 bottom-0 h-px bg-border transition-opacity duration-150", children ? "@max-[900px]/pane:hidden" : "@max-[900px]/pane:opacity-100", scrolled ? "opacity-100" : "opacity-0")} />
    </header>
  );
}

/** A handover that waits for its answer. The owner can take it back. The person it is offered to reads what changes and decides. */
function OfferRow({ owner, name, busy, onAccept, onEnd }: { owner: string | null; name: string; busy: boolean; onAccept: () => void; onEnd: () => void }) {
  const { t } = useLocale();
  if (!owner) return <p>{t("goalsOffered", { name })} <GoalLink disabled={busy} onClick={onEnd}>{t("goalsOfferTakeBack")}</GoalLink></p>;
  return (
    <TakeOverRow text={t("goalsOffer", { name: owner })}>
      <Button disabled={busy} focusableWhenDisabled className={ACT} onClick={onAccept}>{t("goalsOfferAccept")}</Button>
      <Button variant="outline" disabled={busy} focusableWhenDisabled className={ACT} onClick={onEnd}>{t("goalsOfferDecline")}</Button>
    </TakeOverRow>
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

/** Pause or resume, hand over and stop. */
function GoalActions({ paused, busy, onPause, onResume, onHandover, onStop }: {
  paused: boolean; busy: boolean; onPause: () => void; onResume?: () => void; onHandover?: () => void; onStop: () => void;
}) {
  const { t } = useLocale();
  const actions = [
    // One key for both, so that the button keeps the focus as it turns into the other.
    ...(!paused ? [{ key: "pause", name: t("remindersActionPause"), Icon: Pause, size: "size-4", run: onPause }]
      : onResume ? [{ key: "pause", name: t("remindersActionResume"), Icon: Play, size: "size-4", run: onResume }] : []),
    ...(onHandover ? [{ key: "handover", name: t("goalsHandover"), Icon: UserRound, size: "size-4", run: onHandover }] : []),
    { key: "stop", name: t("goalsStopConfirm"), Icon: Square, size: "size-3.5", run: onStop },
  ];
  return (
    <>
      {actions.map(({ key, name, Icon, size, run }) => (
        <Button key={key} variant="ghost" size="sm" disabled={busy} focusableWhenDisabled onClick={run} className="text-muted-foreground hover:text-foreground @max-[900px]/pane:hidden">
          <Icon fill="currentColor" strokeWidth={0} className={size} />{name}
        </Button>
      ))}
      <div className="@min-[900px]/pane:hidden">
        <DropdownMenu>
          <DropdownMenuTrigger aria-label={t("goalsMore")} className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "-mr-2 text-muted-foreground")}><Ellipsis aria-hidden strokeWidth={2} /></DropdownMenuTrigger>
          <DropdownMenuContent>
            {actions.map(({ key, name, Icon, size, run }) => <DropdownMenuItem key={key} disabled={busy} onClick={run}><Icon fill="currentColor" strokeWidth={0} className={size} />{name}</DropdownMenuItem>)}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </>
  );
}

/** On a narrow page the plan and credits fold into one line, which opens over the conversation. */
function GoalFacts({ open, onOpen, step, when, waiting, track, children }: {
  open: boolean; onOpen: (open: boolean) => void; step: string; when: string; waiting: boolean; track: React.ReactNode; children: React.ReactNode;
}) {
  const box = React.useRef<HTMLDivElement>(null);
  const button = React.useRef<HTMLButtonElement>(null);
  const close = React.useEffectEvent(() => onOpen(false));
  React.useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      // A dialog opened from here stands on its own.
      if (event.target instanceof Node && document.body.contains(event.target) && !box.current?.contains(event.target) && !(event.target as Element).closest?.("[role=dialog], [role=alertdialog], [data-slot$=overlay]")) close();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || document.querySelector("[role=dialog], [role=alertdialog]")) return;
      close();
      button.current?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  const id = React.useId();
  return (
    <div ref={box} className="relative @min-[900px]/pane:hidden">
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => onOpen(!open)}
        className="flex h-11 w-full items-center gap-3 px-6 pb-1 text-left text-2sm text-muted-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring @max-[640px]/pane:px-4"
      >
        <b className="min-w-0 flex-1 truncate font-medium text-foreground">{step}</b>
        <span className={cn("shrink-0 tabular-nums", waiting && "font-medium text-warning")}>{when}</span>
        <ChevronDown aria-hidden className={cn("size-3.5 shrink-0 text-subtle-foreground transition-transform duration-200 motion-reduce:transition-none", open && "rotate-180")} />
      </button>
      <div className="absolute inset-x-0 -bottom-1 z-2">{track}</div>
      <div id={id} hidden={!open} className={cn("absolute inset-x-0 top-full max-h-[calc(100svh-180px)] overflow-y-auto border-b border-border bg-background px-6 pt-8 pb-6 shadow-overlay motion-safe:animate-in motion-safe:duration-180 motion-safe:fade-in-0 motion-safe:slide-in-from-top-3 @max-[640px]/pane:px-4 @max-[640px]/pane:pt-6", !open && "hidden")}>
        <div className="max-w-[420px]">{children}</div>
      </div>
    </div>
  );
}
